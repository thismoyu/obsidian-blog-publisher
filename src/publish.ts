import { GitHub } from './github'
import { checkImage, folderOf, validateBed, uploader, verify } from './images'
import { bounded, check, describe, hash, isStorage, Problem, sameNoteTarget, targetKey, validateGit,
  type Asset, type Http, type Job, type Profile, type Save, type Settings, type State } from './model'
import { parseNote, render, type Resolve } from './note'
import { objectUrls } from './storage'

export interface VaultPort {
  read: (path:string)=>Promise<string>
  bytes: (path:string)=>Promise<ArrayBuffer>
  resolver: (note:string)=>Resolve
  replace: (path:string,expected:string,next:string)=>Promise<void>
  // The adapter scans all notes and canvases, then checks for intervening edits before trashing.
  references: (source:string,text:string,paths:string[])=>Promise<Set<string>>
  clean: (source:string,expected:string,assets:Asset[])=>Promise<{removed:number;kept:number;retry:Asset[]}>
}

export interface Services {
  vault:VaultPort
  state:State
  save:Save
  http:Http
  gitToken:()=>Promise<string>
  imageSecret:(p:Profile)=>Promise<string>
  confirm:(message:string)=>Promise<boolean>
  progress:(message:string)=>void
  current:()=>boolean
}

export async function plan(vault:VaultPort,settings:Settings,path:string){
  validateGit(settings)
  const text=await vault.read(path)
  const parsed=parseNote(text,path,settings,vault.resolver(path))
  const target=sameNoteTarget(settings,path)
  const key=targetKey(settings,target)
  const bed=settings.profiles.find(p=>p.id===settings.active)
  const assets:Asset[]=[]
  for(const name of parsed.paths) {
    const bytes=await vault.bytes(name)
    checkImage(bytes)
    assets.push({path:name,hash:await hash(bytes),url:'',exact:false})
  }
  const shared=assets.length?await vault.references(path,'',parsed.paths):new Set<string>()
  let blocker='',destination=''
  if(assets.length) {
    try {
      check(bed,'请选择默认图床。')
      validateBed(bed)
      if(isStorage(bed)){
        const folder=folderOf(bed.folder,parsed)
        const {url}=objectUrls(bed,folder,assets[0].hash,assets[0].path.split('.').pop()!.toLowerCase())
        destination='存储桶 · '+bed.bucket+'　公开目录 · '+url.slice(0,url.lastIndexOf('/')+1)
      }
    }
    catch(e) {blocker=describe(e)}
  }
  return {settings,path,text,parsed,target,key,bed,assets,shared,blocker,destination,initial:await hash(text)}
}
export type Plan=Awaited<ReturnType<typeof plan>>
export type Outcome={title:string;detail:string}

export async function publish(p:Plan,sv:Services):Promise<Outcome>{
  const {settings:s,path,key,text,initial,parsed,target}=p
  const {state,save,vault,http,progress}=sv
  check(!p.blocker,p.blocker)
  const active=()=>check(sv.current(),'插件或设置已变化，请重新预览。')
  const guard=async()=>{
    active()
    check((await vault.read(path))===text,'笔记有新修改，已停止并保留本地内容。请重新预览。')
    for(const a of p.assets) check(await hash(await vault.bytes(a.path))===a.hash,'图片在发布过程中发生变化，已停止。')
    active()
  }
  await guard()
  const before=state.jobs[key]
  const prior=state.history[key]
  const other=Object.entries(state.history).find(([id,h])=>id!==key && h.source===path)
  if(!prior && other)check(await sv.confirm('这篇笔记的发布路径已改变。确认发布到新位置并保留旧文章吗？'),'已取消发布。')
  const cleanupOnly=before?.pending && before.source===path && before.after===initial &&
    (before.step==='待清理附件' || before.step==='远程已确认，本地待回写')
  const service=p.assets.length ? uploader(http,s,p.bed!,await sv.imageSecret(p.bed!),parsed,state.cache,save) : null
  progress('检查仓库和目标版本')
  const git=new GitHub(http,s,await sv.gitToken())
  const remote=await git.read(target,await git.validate())
  const noUpload=renderIfPlain(p)
  const already=!!noUpload && remote.digest===await hash(noUpload.remote)
  if(remote.blob && !already && (!prior || prior.blob!==remote.blob || prior.source!==path)
    && !(before?.source===path && before.pending && before.initial===initial && (before.old===remote.blob || before.wanted===remote.digest))){
    check(await sv.confirm('发现未由本插件跟踪或已在远端修改的同名文章。确认用当前内容更新 '+target+' 吗？'),'已取消，不覆盖远端文件。')
  }

  if(cleanupOnly && before && remote.digest===before.wanted) {
    await guard()
    return finish(before,text,sv,s)
  }
  if(before?.pending && before.wanted && (before.initial!==initial || before.source!==path)) {
    check(await sv.confirm('上次发布尚未完成，当前笔记已有变化。请先核对原 PR 和远端内容。确认以当前版本另行发布吗？'),'保留了上次记录。')
  }
  let job:Job={
    source:path,target,initial,after:'',wanted:'',assets:[],base:remote.head,old:remote.blob,
    updated:Date.now(),step:'上传图片',pending:true
  }
  const continuing=before?.pending && before.source===path && before.initial===initial && !!before.wanted
  if(!continuing) {state.jobs[key]=job; await save()}

  if(service){
    const tasks=Array.from(new Map(p.assets.map(a=>[a.hash,a])).values())
    const done=new Map<string,{url:string;exact:boolean}>()
    let error:Problem|undefined
    async function worker(){
      while(tasks.length && !error){
        const a=tasks.shift()!
        try {
          active()
          check(await vault.read(path)===text,'原文已变化，停止后续上传。')
          const bytes=await vault.bytes(a.path)
          check(await hash(bytes)===a.hash,'图片已变化，停止后续上传。')
          progress('上传和验证图片 · '+(done.size+1)+' / '+new Set(p.assets.map(a=>a.hash)).size)
          done.set(a.hash,await service!.send(a.path,bytes,a.hash))
        } catch(e) {error??=new Problem(a.path+' · '+describe(e))}
      }
    }
    await Promise.all(Array.from({length:Math.min(tasks.length,bounded(s.parallel,6))},worker))
    if(error) throw new Problem(error.message+' 本次已验证 '+done.size+' 张，原文和附件均保留。')
    for(const asset of p.assets) Object.assign(asset,done.get(asset.hash))
  }

  const {local,remote:content}=noUpload??render(text,parsed,new Map(p.assets.map(a=>[a.path,a.url])))
  const wanted=await hash(content)
  if(continuing && before.wanted===wanted && (before.old===remote.blob || remote.digest===wanted)) {
    job=before
  } else {
    if(continuing && before.pr && before.wanted!==wanted)
      check(await sv.confirm('上传结果或设置已变化。原 PR 将保留，是否以新内容创建发布记录？'),'已暂停发布。')
    if(s.viaPR && wanted!==remote.digest)job.branch='bp-'+crypto.randomUUID()
  }
  Object.assign(job,{wanted,after:await hash(local),assets:p.assets,step:'提交并验证文章',updated:Date.now()})
  state.jobs[key]=job
  await save()
  await guard()
  progress(remote.digest===wanted?'核对已有文章':'提交并核对目标分支')
  const msg=s.message.replaceAll('{{title}}',()=>parsed.title).replaceAll('{{slug}}',()=>parsed.slug).replace(/[\r\n]+/g,' ').trim()
  const blob=await git.submit(job,remote,content,msg||'Publish article',save,guard)
  state.history[key]={source:path,blob,after:job.after}
  job.step='远程已确认，本地待回写'
  await save()
  try {
    await guard()
    if (text!==local) await vault.replace(path,text,local)
    check(await vault.read(path)===local,'尚未确认本地回写。')
  }catch{
    throw new Problem('远程已更新，本地笔记或附件有变化，已停止清理。请核对差异后重新预览。')
  }
  job.step='待清理附件'
  await save()
  const result=await finish(job,local,sv,s)
  if(remote.digest===wanted && !p.assets.length)result.title='文章已是最新'
  return result
}
function renderIfPlain(p:Plan) {
  return p.assets.length?null:render(p.text,p.parsed,new Map())
}
async function finish(job:Job,expected:string,sv:Services,s:Settings):Promise<Outcome>{
  const total=job.assets.length
  let removed=0
  const retry:Asset[]=[]
  if(s.cleanup && total){
    sv.progress('核对公开图片和本地引用')
    const eligible:Asset[]=[]
    for(const a of job.assets) {
      if(!a.exact || !a.path.startsWith(s.attachment.replace(/\/+$/,'')+'/') || !expected.includes(a.url))continue
      try {
        if(await verify(sv.http,a.url,bounded(s.timeout,180,5),a.hash))eligible.push(a)
      } catch {retry.push(a)}
    }
    if(eligible.length) {
      check(sv.current(),'设置有变化，已停止清理。')
      const result=await sv.vault.clean(job.source,expected,eligible)
      removed=result.removed
      retry.push(...result.retry)
    }
  }
  job.pending=retry.length>0
  job.step=job.pending?'待清理附件':'已完成'
  job.assets=retry
  job.updated=Date.now()
  await sv.save()
  const deployment=s.workflow?'部署已确认。':'目标分支已确认，未检查站点部署。'
  return {title:job.pending?'文章已发布，部分附件待清理':'发布完成',
    detail:deployment+(total?'已回收 '+removed+' 张，保留 '+(total-removed)+' 张。':'')+(retry.length?'可从发布记录重试。':'')}
}
