import { App, MarkdownView, requestUrl, type TFile } from 'obsidian'
import { check, emptyState, hash, Problem, sleep, type Asset, type Http, type State } from './model'
import { mentions, resolveFile } from './note'
import type { VaultPort } from './publish'

export const http:Http=async (req,seconds)=>{
  let timer:ReturnType<typeof setTimeout>|undefined
  try {
    const resp=await Promise.race([requestUrl({...req,throw:false}),new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(new Problem('请求超时，远端可能已接收。请先核对远端状态再继续。')),seconds*1000)
    })])
    return {status:resp.status,bytes:resp.arrayBuffer,headers:resp.headers}
  }catch(e){
    if(e instanceof Problem)throw e
    throw new Problem('网络连接失败，请检查网络、接口和远端状态。')
  }finally{clearTimeout(timer)}
}

export class Journal {
  data:State=emptyState()
  private tail:Promise<void>=Promise.resolve()
  constructor(private app:App,private dir:string){}
  private name(suffix:string){return this.dir+'/state'+suffix+'.json'}
  async load(){
    const adapter=this.app.vault.adapter
    let found=false
    for(const suffix of ['', '.tmp', '.prev']) {
      const f=this.name(suffix)
      if(!await adapter.exists(f))continue
      found=true
      try{
        const data=JSON.parse(await adapter.read(f))
        if(data.jobs && data.cache && data.history){this.data=data;return}
      }catch{ /* A prior write may have been interrupted. */ }
    }
    check(!found,'发布记录损坏，已暂停发布以防覆盖远端。请先备份并核对 state.json。')
  }
  save=()=>{
    const save=async()=>{
      const a=this.app.vault.adapter, target=this.name(''),tmp=this.name('.tmp'),backup=this.name('.prev')
      await a.write(tmp,JSON.stringify(this.data))
      if(await a.exists(target)){
        if(await a.exists(backup))await a.remove(backup)
        await a.rename(target,backup)
      }
      await a.rename(tmp,target)
    }
    this.tail=this.tail.then(save,save)
    return this.tail.catch(()=>{throw new Problem('无法保存发布记录，请检查插件目录写入权限。')})
  }
}

function normalize(s:string){return s.replace(/\r\n/g,'\n')}
export class VaultFiles implements VaultPort {
  private version=0
  private trashing:TFile|null=null
  constructor(private app:App,private active:()=>boolean){}
  changed=()=>{this.version++}
  deleted=(file:unknown)=>{if(file!==this.trashing)this.changed()}
  file(path:string){
    const f=this.app.vault.getFileByPath(path)
    check(f,'找不到原文件，可能已移动或重命名。')
    return f
  }
  editors(file:TFile) {
    const values:string[]=[]
    for(const leaf of this.app.workspace.getLeavesOfType('markdown')){
      const view=leaf.view
      if(view instanceof MarkdownView && view.file===file && view.getMode()==='source')
        values.push(view.editor.getValue())
    }
    return values
  }
  private consistent(file:TFile,text:string){
    return this.editors(file).every(s=>normalize(s)===normalize(text))
  }
  async read(path:string){
    const file=this.file(path)
    for(let i=0;i<5;i++){
      const text=await this.app.vault.read(file)
      if(this.consistent(file,text))return text
      await sleep(180)
    }
    throw new Problem('笔记仍在编辑或同步，请等保存完成后重新预览。')
  }
  bytes(path:string){return this.app.vault.readBinary(this.file(path))}
  resolver(note:string) {
    const paths=new Set(this.app.vault.getFiles().map(f=>f.path))
    return (link:string)=>resolveFile(link,note,paths,k=>this.app.metadataCache.getFirstLinkpathDest(k,note)?.path??null)
  }
  async replace(path:string,expected:string,next:string) {
    const file=this.file(path)
    await this.app.vault.process(file,current=>{
      check(this.active() && current===expected && file.path===path && this.consistent(file,current),'笔记内容已变化，停止回写。')
      return next
    })
  }
  async references(source:string,text:string,paths:string[]){
    // During preview skip the article itself. During cleanup pass its rewritten, verified text.
    const names=new Map(paths.map(path=>[path,path.split('/').pop()!.normalize().toLowerCase()]))
    const found=new Set<string>()
    const {vault,metadataCache:meta}=this.app
    if(text)mentions(text,names,found)
    for(const file of vault.getFiles()){
      if(file.path===source || !/^(md|canvas|base|excalidraw|markdown)$/i.test(file.extension))continue
      const links=meta.resolvedLinks[file.path]||{}
      for(const path of paths)if(links[path])found.add(path)
      try{
        let body=text ? await vault.read(file) : await vault.cachedRead(file)
        if(file.extension==='md'){
          if(!meta.getFileCache(file))return new Set(paths)
          for(const editor of this.editors(file))mentions(editor,names,found)
        }
        if(file.extension==='canvas')body=JSON.stringify(JSON.parse(body))
        mentions(body,names,found)
      }catch{return new Set(paths)}
      if(found.size===paths.length)break
    }
    return found
  }
  async clean(source:string,expected:string,assets:Asset[]){
    let removed=0,kept=0
    const retry:Asset[]=[]
    const v=this.version
    let current=expected
    for(const a of assets)current=current.replaceAll(a.url,'')
    const used=await this.references(source,current,assets.map(a=>a.path))
    for(const a of assets){
      if(used.has(a.path)) {kept++;continue}
      try{
        const f=this.app.vault.getFileByPath(a.path)
        if(!f)continue
        if(await hash(await this.app.vault.readBinary(f))!==a.hash){kept++;continue}
        check(await this.read(source)===expected && this.active() && this.version===v && f.path===a.path,
          '引用或原文发生变化，附件已保留。')
        this.trashing=f
        try {await this.app.vault.trash(f,false)} finally {this.trashing=null}
        removed++
      }catch{retry.push(a)}
    }
    return {removed,kept,retry}
  }
}
