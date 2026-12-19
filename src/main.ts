import { MarkdownView, Modal, moment, Notice, Plugin, Setting, TFile, type App } from 'obsidian'
import { GitHub } from './github'
import { bedKey } from './images'
import { check, checkedGitToken, defaults, describe, isStorage, Problem, profile, storedProfile, targetKey, type Profile, type Settings } from './model'
import { prepareDraft } from './note'
import { plan, publish, type Plan } from './publish'
import { PublisherSettings } from './settings'
import { http, Journal, VaultFiles } from './vault'

export class Panel extends Modal {
  constructor(app:App,title:string){
    super(app)
    this.setTitle(title)
    this.contentEl.addClass('bp-panel')
    this.modalEl.addClass('bp-modal')
  }
  onClose(){ this.contentEl.empty() }
}
export function ask(app:App,question:string,action='确认并继续'){
  return new Promise<boolean>(resolve=>{
    const modal=new Panel(app,'Moyu Blog Publisher · 确认操作')
    modal.contentEl.createEl('p',{text:question})
    const bar=new Setting(modal.contentEl)
    bar.addButton(b=>b.setButtonText('取消').onClick(()=>modal.close()))
    bar.addButton(b=>b.setCta().setButtonText(action).onClick(()=>{resolve(true);modal.close()}))
    modal.onClose=()=>resolve(false)
    modal.open()
  })
}
export default class BlogPublisher extends Plugin {
  declare settings:Settings
  files!:VaultFiles
  journal!:Journal
  tab!:PublisherSettings
  running=false
  private alive=false
  private actions=new Map<MarkdownView,HTMLElement>()
  private saving:Promise<void>=Promise.resolve()
  private blocked=''
  private get pluginDir(){return this.manifest.dir||this.app.vault.configDir+'/plugins/'+this.manifest.id}
  private get tokenPath(){return this.pluginDir+'/github-token.json'}
  async onload(){
    this.alive=true
    const stored=await this.loadData()
    this.settings=structuredClone(defaults)
    for(const key of Object.keys(defaults)) {
      if(stored && Object.hasOwn(stored,key))Object.assign(this.settings,{[key]:stored[key]})
    }
    this.settings.profiles=this.settings.profiles.map(p=>({...profile(p.type,p.id),...p}))
    this.files=new VaultFiles(this.app,()=>this.alive)
    this.journal=new Journal(this.app,this.pluginDir)
    try{await this.journal.load()}catch(e){this.blocked=describe(e);new Notice(this.blocked)}
    this.tab=new PublisherSettings(this.app,this)
    this.addSettingTab(this.tab)
    this.addCommand({id:'prepare-draft',name:'转为博客草稿',icon:'file-pen-line',callback:()=>this.prepareCurrentDraft()})
    this.addCommand({id:'publish-current',name:'发布当前文章',icon:'upload-cloud',callback:()=>this.start(this.app.workspace.getActiveFile())})
    this.addCommand({id:'preview-current',name:'预览当前文章（离线）',icon:'eye',callback:()=>this.start(this.app.workspace.getActiveFile(),true)})
    this.addCommand({id:'history',name:'发布记录与继续处理',icon:'history',callback:()=>this.history()})
    const {vault,workspace:w}=this.app
    this.registerEvent(vault.on('create',this.files.changed))
    this.registerEvent(vault.on('modify',this.files.changed))
    this.registerEvent(vault.on('delete',this.files.deleted))
    this.registerEvent(vault.on('rename',this.files.changed))
    this.registerEvent(w.on('editor-change',this.files.changed))
    this.registerEvent(w.on('file-menu',(menu,file)=>{
      if(this.settings.menus && file instanceof TFile && file.extension==='md')
        menu.addItem(i=>i.setTitle('发布这篇文章').setIcon('upload-cloud').onClick(()=>this.start(file)))
    }))
    this.registerEvent(w.on('editor-menu',(menu,_editor,info)=>{
      const file=info.file
      if(this.settings.menus && file)menu.addItem(i=>i.setTitle('预览博客文章').setIcon('eye').onClick(()=>this.start(file,true)))
    }))
    this.registerEvent(w.on('layout-change',()=>this.buttons()))
    w.onLayoutReady(()=>this.buttons())
  }
  onunload(){
    this.alive=false
    for(const el of this.actions.values())el.remove()
    this.actions.clear()
  }
  buttons(){
    if(!this.alive)return
    const views=new Set(this.app.workspace.getLeavesOfType('markdown').map(l=>l.view).filter(v=>v instanceof MarkdownView))
    for(const [v,b] of this.actions) if(!views.has(v)||!this.settings.button || !b.isConnected){
      b.remove();this.actions.delete(v)
    }
    if(this.settings.button) for(const v of views)if(!this.actions.has(v)){
      this.actions.set(v,v.addAction('upload-cloud','Publish · 发布当前文章',()=>this.start(v.file)))
    }
  }
  persist(){
    const data=structuredClone({...this.settings,profiles:this.settings.profiles.map(storedProfile)})
    this.saving=this.saving.catch(()=>{}).then(()=>this.saveData(data))
    void this.saving.catch(()=>new Notice('插件设置保存失败，请检查目录权限。'))
    return this.saving
  }
  hasGitToken(){return this.app.vault.adapter.exists(this.tokenPath)}
  async gitToken() {
    let token:unknown
    try{token=JSON.parse(await this.app.vault.adapter.read(this.tokenPath))?.token}
    catch{throw new Problem('无法读取 GitHub Token，请在「Blog Publisher → 发布与 GitHub」中保存凭据。')}
    return checkedGitToken(token)
  }
  async saveGitToken(value:string){
    check(!this.running,'请等待当前发布任务完成后再更新 Token。')
    const token=checkedGitToken(value)
    try{await this.app.vault.adapter.write(this.tokenPath,JSON.stringify({token})+'\n')}
    catch{throw new Problem('无法保存 GitHub Token，请检查插件目录的写入权限。')}
  }
  async validateGit(){
    const s=structuredClone(this.settings)
    const token=await this.gitToken()
    await new GitHub(http,s,token).validate()
  }
  async imageSecret(p:Profile){
    if(!isStorage(p) && p.auth==='none')return ''
    const value=this.app.secretStorage?.getSecret(await bedKey(p))
    check(value,'请先在当前图床的设置中保存专用凭据。')
    return value
  }
  openSettings(section:'git'|'images'|'local'){
    this.tab.section=section
    const settings=(this.app as App & {setting?:{open():void;openTabById(id:string):void}}).setting
    if(settings?.open && settings.openTabById){settings.open();settings.openTabById(this.manifest.id)}
    else new Notice('请打开「设置 → '+this.manifest.name+'」。')
  }
  private async prepareCurrentDraft(){
    if(this.running){new Notice('请等待当前任务完成后再转为草稿。');return}
    const view=this.app.workspace.getActiveViewOfType(MarkdownView)
    const file=view?.file
    if(!file || file.extension!=='md' || file.path==='Welcome.md' || file.path.startsWith('Templates/')){
      new Notice('请先打开要转为博客草稿的笔记。')
      return
    }
    const {path,basename,stat}=file
    this.running=true
    try{
      await view.save()
      const text=await this.files.read(path)
      check(this.alive && this.files.file(path)===file,'笔记已移动或关闭，请重新打开。')
      const next=prepareDraft(text,{
        title:basename, date:moment(stat.ctime).format('YYYY-MM-DD'), slug:String(Date.now())
      },this.settings)
      if(next!==text)await this.files.replace(path,text,next)
      new Notice(next===text?'已是博客草稿，属性没有变化。':'已转为博客草稿，未发布。请核对文件属性。')
      if(this.app.workspace.getActiveFile()===file){
        const app=this.app as App & {commands?:{executeCommandById(id:string):boolean}}
        app.commands?.executeCommandById('properties:open-local')
      }
    }catch(e){
      new Notice(e instanceof Problem?e.message:'未能转换草稿，请检查笔记属性和保存状态。')
    }finally{this.running=false}
  }
  async start(file:TFile|null,preview=false,resumeKey?:string){
    if(this.running){ new Notice('已有发布任务正在处理。');return }
    this.running=true
    const path=file?.path
    try{
      check(path && file?.extension==='md','请先打开一篇 Markdown 笔记。')
      check(!this.blocked,this.blocked)
      const snapshot=structuredClone(this.settings)
      const p=await plan(this.files,snapshot,path)
      if(!this.alive)return
      check(!resumeKey || resumeKey===p.key,'这条记录的目标与当前设置不同。请切回原仓库、分支和目录后再继续。')
      if(preview || resumeKey || !snapshot.oneClick || p.blocker || p.parsed.warnings.length || !this.journal.data.history[p.key] || this.journal.data.jobs[p.key]?.pending)this.preview(p,preview)
      else await this.execute(p)
    }catch(e){this.message('无法继续发布',describe(e))}
    finally{this.running=false}
  }
  private preview(p:Plan,offline:boolean){
    const modal=new Panel(this.app,'发布预览')
    const el=modal.contentEl
    el.createDiv({cls:'bp-sub',text:offline?'离线预览 · 不联网，不读取密钥，不改动笔记':'确认后才会连接 GitHub 和图床'})
    const target=el.createDiv({cls:'bp-target'})
    target.createEl('strong',{text:p.parsed.title})
    target.createDiv({text:p.settings.owner+'/'+p.settings.repo+'  →  '+p.settings.branch+'  /  '+p.target})
    target.createEl('small',{text:(p.settings.viaPR?'PR 自动合并':'直接提交')+' · '+(p.settings.workflow?'等待指定部署成功':'核对目标分支')})
    const job=this.journal.data.jobs[p.key]
    if(job?.pending)el.createDiv({cls:'bp-info',text:'上次进度 · '+job.step+'。将先核对远程版本。'})
    el.createEl('h4',{text:'图片处理'})
    el.createDiv({cls:'bp-sub',text:p.assets.length+' 张本地图片 · '+p.parsed.remoteCount+' 张已有外链'+(p.assets.length?' · '+(p.bed?.name||'未选图床'):'')})
    if(p.destination)el.createDiv({cls:'bp-sub',text:p.destination})
    for(const a of p.assets){
      const row=el.createDiv({cls:'bp-row'})
      row.createSpan({text:a.path})
      row.createEl('small',{text:!p.settings.cleanup?'保留原图':p.shared.has(a.path)?'有其他引用或索引未就绪，将保留':'核对后回收无引用原图'})
    }
    if(p.parsed.omissions.length)el.createDiv({cls:'bp-info',text:'仅在远端移除属性 · '+p.parsed.omissions.join('、')})
    for (const warning of p.parsed.warnings)el.createDiv({cls:'bp-warn',text:warning})
    if(p.blocker)el.createDiv({cls:'bp-warn',text:p.blocker})
    const bar=new Setting(el)
    bar.addButton(b=>b.setButtonText('关闭').onClick(()=>modal.close()))
    bar.addButton(b=>b.setButtonText('发布设置').onClick(()=>{modal.close();this.openSettings(p.assets.length?'images':'git')}))
    if(!offline && !p.blocker)bar.addButton(b=>b.setCta().setButtonText('确认发布').onClick(async()=>{
      if(!this.alive||this.running)return
      modal.close()
      this.running=true
      try{await this.execute(p)}finally{this.running=false}
    }))
    modal.open()
  }
  private async execute(p:Plan){
    const notice=new Notice('准备发布…',0)
    try{
      const outcome=await publish(p,{
        vault:this.files,state:this.journal.data,save:this.journal.save,http,
        imageSecret:bed=>this.imageSecret(bed),gitToken:()=>this.gitToken(),
        progress:msg=>notice.setMessage(msg),confirm:msg=>ask(this.app,msg),
        current:()=>this.alive && JSON.stringify(p.settings)===JSON.stringify(this.settings)
      })
      new Notice(outcome.title+' · '+outcome.detail,8500)
    }catch(e){
      const job=this.journal.data.jobs[p.key]
      this.message('发布流程已暂停',describe(e)+(job?.pending?'\n当前阶段为「'+job.step+'」。请在发布记录中核对后继续。':''))
    }finally{notice.hide()}
  }
  private message(title:string,message:string){
    const modal=new Panel(this.app,title)
    modal.contentEl.createDiv({cls:'bp-warn',text:message})
    new Setting(modal.contentEl)
      .addButton(b=>b.setButtonText('发布设置').onClick(()=>{modal.close();this.openSettings('git')}))
      .addButton(b=>b.setCta().setButtonText('知道了').onClick(()=>modal.close()))
    modal.open()
  }
  history(){
    const modal=new Panel(this.app,'发布记录')
    const rows=Object.entries(this.journal.data.jobs).sort(([,a],[,b])=>b.updated-a.updated)
    modal.contentEl.createDiv({cls:'bp-sub',text:rows.length?'每个目标保留最近一次记录。继续处理会先重新预览当前版本。':'尚无发布记录。'})
    for(const [key,j] of rows) {
      const row=new Setting(modal.contentEl).setName(j.source).setDesc(j.step+' · '+new Date(j.updated).toLocaleString()+' · '+key+(j.pr?' · PR #'+j.pr:''))
      if(j.pending)row.addButton(b=>b.setButtonText('继续处理').onClick(()=>{
        if(key!==targetKey(this.settings,j.target)){new Notice('请先切回原发布仓库和分支。');return}
        modal.close()
        const f=this.app.vault.getFileByPath(j.source)
        if(f)this.start(f,false,key)
        else new Notice('原文章已移动，请从新位置重新预览。')
      }))
    }
    modal.open()
  }
}
