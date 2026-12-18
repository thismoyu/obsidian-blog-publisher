import { base64, bounded, check, encodePath, from64, hash, json, Problem, sleep, utf8, validateGit, type Http, type Job, type Save, type Settings } from './model'

export interface Remote { head: string; blob: string; digest: string }
function oid(x: unknown):string {
  check(typeof x==='string' && /^[\da-f]{40,64}$/i.test(x),'GitHub 返回的版本标识无效。')
  return x
}
export class GitHub {
  private root: string
  constructor(private http:Http, private s:Settings, private token:string){
    validateGit(s)
    check(token && !/[\r\n]/.test(token),'请检查 GitHub 凭据来源。')
    this.root='https://api.github.com/repos/'+s.owner+'/'+s.repo
  }

  private async api(path:string,method:'GET'|'PUT'|'POST'='GET',body?:unknown,missing=false) {
    const res=await this.http({
      url:this.root+path,method,
      headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',
        Authorization:'Bearer '+this.token,'Content-Type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body)
    },bounded(this.s.timeout,180,5))
    if(missing && res.status===404) return null
    const messages:Record<number,string>={
      401:'凭据不可用，请检查 GitHub Token。',403:'权限不足、分支受保护或请求受限。',
      404:'找不到目标仓库、分支或资源，请检查访问权限。',409:'远端版本有冲突，请核对后重试。',
      405:'PR 暂时无法合并，请在 GitHub 检查审核或状态检查。',422:'请求未通过校验，请核对文件版本和 PR 状态。'
    }
    check(res.status>=200 && res.status<300,'GitHub 请求失败（HTTP '+res.status+'）。'+(messages[res.status]||'请先检查远端状态。'))
    return json(res,'无法解析 GitHub 响应。')
  }
  private async ref(branch:string,missing=false) {
    const r=await this.api('/git/ref/heads/'+encodePath(branch),'GET',undefined,missing)
    if(!r && missing)return ''
    check(r?.ref==='refs/heads/'+branch && r?.object?.type==='commit','GitHub 分支信息不匹配。')
    return oid(r.object.sha)
  }
  async validate() {
    const repo=await this.api('')
    check(repo?.full_name?.toLowerCase()===(this.s.owner+'/'+this.s.repo).toLowerCase(),'仓库名称已变化，请重新检查发布目标。')
    check(!repo.archived && !repo.disabled && repo.permissions?.push!==false,'目标仓库不可写，请核对权限。')
    if(this.s.viaPR){
      check(repo.has_pull_requests!==false,'目标仓库未启用 PR。')
      await this.api('/pulls?state=open&per_page=1')
    }
    if(this.s.workflow)await this.api('/actions/workflows/'+encodeURIComponent(this.s.workflow))
    return this.ref(this.s.branch)
  }
  async read(target:string,head?:string):Promise<Remote>{
    head=head||await this.ref(this.s.branch)
    const item=await this.api('/contents/'+encodePath(target)+'?ref='+head,'GET',undefined,true)
    if (item===null)return {head,blob:'',digest:''}
    check(item?.type==='file' && item.path===target && !item.submodule_git_url && item.encoding==='base64' && typeof item.content==='string','远程对象无法作为普通 Markdown 文件读取。')
    return {head,blob:oid(item.sha),digest:await hash(from64(item.content))}
  }
  private async put(job:Job,branch:string,text:string,message:string) {
    const result=await this.api('/contents/'+encodePath(job.target),'PUT',{
      branch,content:base64(utf8(text)),message,...(job.old?{sha:job.old}:{})
    })
    return oid(result?.commit?.sha)
  }
  private async merge(job:Job,text:string,message:string,save:Save,guard:Save) {
    const branch=job.branch!
    check(/^bp-[a-f0-9-]+$/.test(branch) && branch!==this.s.branch,'临时分支信息无效。')
    let head=await this.ref(branch,true)
    if(!head) {
      check(!job.pr,'发布分支已被移除，请先核对原 PR。')
      await guard()
      const created=await this.api('/git/refs','POST',{ref:'refs/heads/'+branch,sha:job.base})
      head=oid(created?.object?.sha)
    }
    if(head===job.base) {
      await guard()
      head=await this.put(job,branch,text,message)
    }
    // A previous PUT might have succeeded before a timeout. Only resume our single-file commit.
    const commit=await this.api('/commits/'+head)
    check(commit?.parents?.length===1 && commit.parents[0].sha===job.base &&
      commit.files?.length===1 && commit.files[0].filename===job.target &&
      ['added','modified'].includes(commit.files[0].status) &&
      (await this.read(job.target,head)).digest===job.wanted,
      '发布分支包含其他更改，请手动核对，已停止自动合并。')
    if(!job.pr) {
      const list=await this.api('/pulls?state=all&head='+encodeURIComponent(this.s.owner+':'+branch)+'&base='+encodeURIComponent(this.s.branch))
      check(Array.isArray(list) && list.length<=1,'远端 PR 状态不明确。')
      const pr=list[0]??await this.api('/pulls','POST',{title:message,head:branch,base:this.s.branch})
      check(Number.isSafeInteger(pr?.number),'GitHub 未返回 PR 编号。')
      job.pr=pr.number
      job.step='等待 PR #'+pr.number+' 合并'
      await save()
    }
    const pr=await this.api('/pulls/'+job.pr)
    check(pr?.head?.sha===head && pr.head.ref===branch && pr.base?.ref===this.s.branch,'PR 目标或内容发生了变化。')
    if(pr.merged) return oid(pr.merge_commit_sha)
    check(pr.state==='open','PR 已关闭且没有合并，请核对远端记录。')
    check((await this.read(job.target)).blob===job.old, '合并前远端文章已变化，已保留原 PR。')
    await guard()
    const result=await this.api('/pulls/'+job.pr+'/merge','PUT',{sha:head})
    check(result?.merged===true,'PR 尚未合并，请稍后继续处理。')
    return oid(result.sha)
  }
  async submit(job:Job,remote:Remote,text:string,message:string,save:Save,guard:Save) {
    if(remote.digest!==job.wanted) {
      check(remote.blob===job.old,'远端版本已变化，请重新预览。')
      await guard()
      job.commit=job.branch ? await this.merge(job,text,message,save,guard)
        :await this.put(job,this.s.branch,text,message)
      job.step='已提交，等待核对目标分支'
      await save()
      for(let i=0;i<3;i++){
        if(i) await sleep(i*400)
        remote=await this.read(job.target)
        if(remote.digest===job.wanted) break
      }
    }
    check(remote.digest===job.wanted,'尚未在目标分支确认内容，本地保持原样。请稍后继续处理。')
    if(!job.commit && this.s.workflow) {
      const commits=await this.api('/commits?sha='+remote.head+'&path='+encodeURIComponent(job.target)+'&per_page=1')
      job.commit=oid(commits?.[0]?.sha)
    }
    if(this.s.workflow) {
      job.step='已提交，等待部署'
      await save()
      const runs=await this.api('/actions/workflows/'+encodeURIComponent(this.s.workflow)+'/runs?head_sha='+job.commit+'&per_page=50')
      const run=runs?.workflow_runs?.find((r:any)=>r.head_sha===job.commit && r.head_branch===this.s.branch)
      check(run?.conclusion==='success',run?.status==='completed'?'指定工作流未成功，请在 GitHub 检查后继续。':'部署尚未确认，请稍后在发布记录中继续。')
    }
    return remote.blob
  }
}
