import { App, Notice, PluginSettingTab, Setting } from 'obsidian'
import type BlogPublisher from './main'
import { ask, Panel } from './main'
import { bedKey, endpoint, fields, folderOf, imageUrl, uploader, validateBed } from './images'
import { bounded, check, describe, hash, https, isStorage, profile, profileNames, telegramChannel, type HttpProfile, type Profile, type StorageProfile } from './model'
import { objectUrls, storageCredentials } from './storage'
import { http } from './vault'

const sampleVars={title:'test',slug:'test',date:''}
const testPng=()=>Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),x=>x.charCodeAt(0)).buffer

export class PublisherSettings extends PluginSettingTab {
  section:'git'|'images'|'local'='git'
  private editId=''
  private verified=''
  private invalid=new Set<Setting>()
  constructor(app:App,private publisher:BlogPublisher){super(app,publisher)}
  display(){
    const root=this.containerEl
    this.invalid.clear()
    root.empty()
    root.addClass('bp-settings')
    const tabs=root.createDiv({cls:'bp-tabs'})
    for(const [id,title] of [['git','发布与 GitHub'],['images','图床管理'],['local','本地附件']] as const) {
      const b=tabs.createEl('button',{text:title,cls:this.section===id?'mod-cta':''})
      b.onclick=()=>{this.section=id;this.display()}
    }
    if(this.section==='git')this.github()
    if(this.section==='images')this.images()
    if(this.section==='local')this.local()
  }
  private save(refresh=false){
    this.verified=''
    void this.publisher.persist()
    if(refresh)this.display()
  }
  private item(name:string,desc='',parent=this.containerEl){return new Setting(parent).setName(name).setDesc(desc)}
  private heading(name:string){new Setting(this.containerEl).setName(name).setHeading()}
  private more(title:string,open=false){
    const group=this.containerEl.createEl('details',{cls:'bp-more'})
    group.createEl('summary',{text:title})
    group.open=open
    return group
  }
  private text<T extends object>(obj:T,key:keyof T,name:string,desc='',options:{parent?:HTMLElement;multi?:boolean;change?:()=>void}={}){
    const {parent,multi,change}=options
    const row=this.item(name,desc,parent)
    const edit=(value:string)=>{
      try{
        if(multi)fields(value)
        const account=key==='endpoint' && 'type' in obj && obj.type==='r2' && /^[0-9a-f]{32}$/i.test(value)
        if((key==='endpoint'||key==='base') && value && !account)https(value,true)
        this.invalid.delete(row)
        row.setDesc(desc)
        obj[key]=value as T[keyof T]
        change?.()
        this.save()
      }catch(e){this.invalid.add(row);row.setDesc(describe(e)+'无效输入不会保存。')}
    }
    if(multi)row.addTextArea(t=>t.setValue(String(obj[key])).setPlaceholder('每行 key=value').onChange(edit))
    else row.addText(t=>t.setValue(String(obj[key])).onChange(v=>edit(v.trim())))
    return row
  }
  private number(key:'parallel'|'timeout'|'retries',title:string,min:number,max:number){
    const s=this.publisher.settings
    this.item(title,min+' – '+max).addText(t=>{
      t.inputEl.type='number';t.inputEl.min=String(min);t.inputEl.max=String(max)
      t.setValue(String(s[key])).onChange(v=>{if(v){s[key]=bounded(+v,max,min);this.save()}})
    })
  }
  private toggle<T extends object>(obj:T,key:keyof T,name:string,desc='',parent=this.containerEl){
    return this.item(name,desc,parent).addToggle(t=>t.setValue(!!obj[key]).onChange(v=>{
      obj[key]=v as T[keyof T];this.save()
      if(key==='button')this.publisher.buttons()
    }))
  }
  private select<T extends object>(obj:T,key:keyof T,name:string,options:Record<string,string>,change?:()=>void,parent=this.containerEl){
    this.item(name,'',parent).addDropdown(d=>d.addOptions(options).setValue(String(obj[key])).onChange(v=>{
      obj[key]=v as T[keyof T];this.save()
      change?.()
    }))
  }
  private validInputs(){check(!this.invalid.size,'请先纠正未保存的图床参数。')}
  private async attempt(task:()=>Promise<void>){
    try{await task()}catch(e){new Notice(describe(e),8500)}
  }
  private github(){
    const s=this.publisher.settings
    const row=this.item('GitHub Token','只在验证或发布时读取。')
    const input=row.controlEl.createEl('input',{type:'password',placeholder:'输入新 Token'})
    input.autocomplete='new-password'
    input.spellcheck=false
    const status=async()=>{
      const installed=await this.publisher.hasGitToken()
      input.placeholder=installed?'已保存，留空不修改':'输入 GitHub Token'
      row.setDesc(installed?(this.verified||'本地凭据文件已就绪，尚未联网验证。'):'请填写并保存 GitHub Token。')
    }
    void this.attempt(status)
    row.addButton(b=>b.setButtonText('保存 Token').onClick(()=>this.attempt(async()=>{
      await this.publisher.saveGitToken(input.value)
      input.value=''
      this.verified=''
      await status()
      new Notice('GitHub Token 已保存到本插件目录。')
    })))
    row.addButton(b=>b.setButtonText('验证连接').onClick(()=>this.attempt(async()=>{
      check(!input.value.trim(),'请先保存新 Token 或清空输入框。')
      const values=JSON.stringify(s)
      this.verified=''
      await status()
      await this.publisher.validateGit()
      check(values===JSON.stringify(s),'配置已变化，请重新验证。')
      this.verified='仓库与分支可访问';await status();new Notice('已确认仓库与分支可访问，未写入远端。')
    })))
    this.heading('博客仓库')
    this.text(s,'owner','GitHub 用户或组织')
    this.text(s,'repo','仓库名称')
    this.text(s,'branch','目标分支')
    this.text(s,'folder','文章目录','使用笔记原文件名，保留 slug 属性。')
    this.toggle(s,'viaPR','创建 PR 并自动合并','关闭后直接提交到目标分支。')
    this.text(s,'message','提交信息','支持 {{title}} 和 {{slug}}。')
    this.text(s,'workflow','等待部署成功','可选，填写工作流文件名或 ID。未完成时从发布记录继续。')
    this.heading('发布条件')
    this.text(s,'publishKey','发布许可字段','必须为布尔值 true。')
    this.text(s,'draftKey','草稿字段','必须为 false 或缺省。')
    this.text(s,'removeKeys','仅从远程移除的属性','用逗号分隔，默认全部保留。')
    this.toggle(s,'oneClick','一键发布已跟踪文章','首次、内容有警告或发现冲突时仍会要求确认。')
    this.toggle(s,'button','原生发布按钮','已使用 Commander 的 Publish 按钮时可关闭，避免重复。')
    this.toggle(s,'menus','显示右键菜单')
    this.item('历史与恢复').addButton(b=>b.setButtonText('查看发布记录').onClick(()=>this.publisher.history()))
  }
  private local(){
    const s=this.publisher.settings
    this.text(s,'attachment','允许上传的附件目录','只处理当前笔记引用的本地图片。')
    this.text(s,'extensions','图片扩展名','逗号分隔。')
    this.text(s,'imageKeys','封面与缩略图属性','填写单行图片属性名，用逗号分隔。')
    this.toggle(s,'cleanup','回收已发布的无引用原图','目标分支核对和本地回写后才清理。图片已改变、缺少索引、远端压缩或有其他引用时保留。')
    this.heading('传输与缓存')
    this.number('parallel','并发上传数量',1,6)
    this.number('timeout','请求超时（秒）',5,180)
    this.number('retries','限流重试次数',0,5)
    this.item('清除上传缓存','不会删除图床图片或发布记录。下次可能重新上传。')
      .addButton(b=>b.setButtonText('清除缓存').onClick(()=>this.attempt(async()=>{
        if(!await ask(this.app,'确认清除所有图床的图片地址缓存吗？','清除缓存'))return
        check(!this.publisher.running,'请等发布完成后再操作。')
        this.publisher.journal.data.cache={}
        await this.publisher.journal.save()
        this.display()
      })))
  }
  private images(){
    const s=this.publisher.settings
    const p=s.profiles.find(x=>x.id===this.editId)??s.profiles.find(x=>x.id===s.active)??s.profiles[0]
    const add=(value:Profile)=>{
      s.profiles.push(value)
      this.editId=value.id
      if(!s.active)s.active=value.id
      this.save(true)
    }
    const create=this.item('新增图床','更换默认图床只影响后续上传，历史外链保持不变。')
    create.controlEl.addClass('bp-providers')
    for(const type of ['cf','http','r2','s3'] as const)
      create.addButton(b=>b.setButtonText('+ '+profileNames[type]).onClick(()=>add(profile(type))))
    if(!p)return
    if(s.profiles.length>1)this.item('编辑配置').addDropdown(d=>{
      for(const it of s.profiles)d.addOption(it.id,(it.id===s.active?'★ ':'')+(it.name||'未命名')+(it.enabled?'':'（停用）'))
      d.setValue(p.id).onChange(id=>{this.editId=id;this.display()})
    })
    const manage=this.item(p.id===s.active?'当前默认图床':'备用图床',profileNames[p.type]+(p.enabled?'':' · 已停用'))
    if(p.id!==s.active)manage.addButton(b=>b.setButtonText('设为默认').onClick(()=>{s.active=p.id;p.enabled=true;this.save(true)}))
    if(p.id===s.active||!p.enabled)manage.addButton(b=>b.setButtonText(p.enabled?'停用':'启用').onClick(()=>{p.enabled=!p.enabled;this.save(true)}))
    manage.addButton(b=>b.setButtonText('复制').onClick(()=>add({...p,name:p.name+' 副本',id:crypto.randomUUID()})))
    manage.addButton(b=>b.setButtonText('删除').onClick(()=>this.attempt(async()=>{
      if(!await ask(this.app,'只删除本地图床配置，保留远程图片和密钥存储中的凭据。确定删除吗？','删除配置'))return
      s.profiles=s.profiles.filter(v=>v.id!==p.id)
      if(s.active===p.id)s.active=''
      this.editId='';this.save(true)
    })))
    this.text(p,'name','配置名称')
    if(isStorage(p))return this.storage(p)
    const cf=p.type==='cf'
    this.text(p,'endpoint',cf?'图床站点地址':'完整上传接口',cf?'填写 HTTPS 站点地址，插件自动补全 /upload。':'仅填写 HTTPS 地址，认证信息单独保存。')
    const auth:Record<string,string>={none:'无认证',bearer:'Bearer Token'}
    if(cf||p.auth==='code')auth.code='上传认证码（authCode）'
    if(!cf||p.auth==='basic')auth.basic='Basic'
    if(!cf||p.auth==='key')auth.key='API Key'
    this.select(p,'auth','认证方式',auth,()=>this.display())
    const credential=p.auth==='none'?null:this.credential(p)
    if(cf)this.cloudflare(p)
    // Older ImgBed profiles could override the protocol. Keep those overrides editable.
    const template=profile(p.type,p.id)
    const customized=!!(p.headers||p.query||p.base||p.status!==template.status||
      (p.format!=='binary'&&p.fields)||(p.response==='json'&&p.successPath))
    const customHttp=!cf||customized||p.response!==template.response||p.path!==template.path
    if(customHttp)this.httpOptions(p,customized)
    const test=this.item('测试配置','测试上传将在图床保留一张 1 像素的 PNG。')
    if(customHttp)test.addButton(b=>b.setButtonText('本地试解析').onClick(()=>this.parseSample(p)))
    test.addButton(b=>b.setCta().setButtonText('测试上传').onClick(()=>this.attempt(async()=>{
      this.validInputs()
      check(!credential?.value,'请先保存新凭据或清空输入框。')
      await this.testUpload(structuredClone(p))
    })))
  }
  private cloudflare(p:HttpProfile){
    const showCompression=()=>compression.settingEl.toggle(telegramChannel(p))
    this.select(p,'channel','上传渠道',{'':'按接口默认值',telegram:'Telegram',cfr2:'Cloudflare R2',s3:'S3',discord:'Discord',webdav:'WebDAV',huggingface:'Hugging Face'},showCompression)
    this.text(p,'folder','上传目录','可选，支持 blog/{{year}}/{{month}}/{{slug}}。')
    const parent=this.more('更多上传选项',!!(p.channelName||p.naming!=='default'||p.publicUrl||telegramChannel(p)&&p.compress))
    this.text(p,'channelName','指定渠道名称','同一渠道有多个配置时填写。',{parent})
    this.select(p,'naming','文件命名',{default:'前缀和原名',index:'仅前缀',origin:'原名',short:'短链接'},undefined,parent)
    if(p.response==='json')this.toggle(p,'publicUrl','优先使用 publicUrl','使用图床配置的公开域名，缺省时采用 src。',parent)
    const compression=this.toggle(p,'compress','允许 Telegram 压缩图片','图片内容变化时将保留本地原图。',parent)
    showCompression()
  }
  private httpOptions(p:HttpProfile,customized:boolean){
    const cf=p.type==='cf'
    if(cf)this.heading('旧版自定义请求与响应')
    else{
      this.select(p,'method','请求方式',{POST:'POST',PUT:'PUT'})
      this.select(p,'format','请求格式',{multipart:'multipart/form-data',json:'JSON · Base64',binary:'二进制'},()=>this.display())
      if(p.format!=='binary')this.text(p,'field','文件字段名')
    }
    this.select(p,'response','响应类型',{json:'JSON',text:'纯文本'},()=>this.display())
    if(p.response==='json')this.text(p,'path','图片链接路径','例如 $[0].src 或 $.data.url。')
    const parent=this.more('高级请求与响应',customized)
    this.text(p,'headers','附加请求头','仅填写非敏感参数。',{parent,multi:true})
    this.text(p,'query','查询参数','仅填写非敏感参数。',{parent,multi:true})
    if(p.format!=='binary')this.text(p,'fields',p.format==='json'?'附加 JSON 字段':'附加表单字段','仅填写非敏感参数。',{parent,multi:true})
    this.text(p,'status','成功状态码','多个状态码用逗号分隔。',{parent})
    if(p.response==='json'){
      const showValue=()=>value.settingEl.toggle(!!p.successPath)
      this.text(p,'successPath','业务状态路径','可选，例如 $.success。',{parent,change:showValue})
      const value=this.text(p,'successValue','业务成功值','',{parent})
      showValue()
    }
    this.text(p,'base','相对链接前缀','仅在返回相对路径时使用，例如 https://cdn.example.com/。',{parent})
  }
  private storage(p:StorageProfile){
    const r2=p.type==='r2'
    this.heading('直传到存储桶')
    if(r2){
      this.text(p,'endpoint','账户 ID 或 R2 Endpoint','填 32 位 Cloudflare 账户 ID。指定管辖区的桶请填完整 S3 API 地址，区域固定为 auto。')
    }else{
      this.text(p,'region','区域（Region）','填写桶所在区域或服务商指定的签名区域。')
      this.text(p,'endpoint','S3 Endpoint','AWS 可留空，自动使用区域接口。其他服务填 HTTPS 地址，可带端口，不含桶名。')
      this.toggle(p,'pathStyle','路径式寻址（Path Style）','默认使用 bucket.host。MinIO 等使用 host/bucket 的服务请开启。')
    }
    this.text(p,'bucket','存储桶（Bucket）','只填桶名。请使用允许写入图片的专用密钥。')
    this.text(p,'base','公开访问地址',r2?'必填。填写指向桶根目录的 HTTPS 自定义域名或开发用 r2.dev 地址。':'填写指向桶根目录的 CDN 地址。若桶支持公开读取，可留空使用原对象地址。')
    this.text(p,'folder','上传目录','支持 blog/{{year}}/{{month}}/{{slug}}，留空使用桶根目录。文件以 SHA-256 命名。')

    this.heading('访问密钥 · AWS Signature V4')
    const password=(label:string,placeholder:string,parent=this.containerEl)=>{
      const input=this.item(label,'',parent).controlEl.createEl('input',{type:'password',placeholder})
      input.autocomplete='new-password'
      input.spellcheck=false
      return input
    }
    const id=password('Access Key ID','访问密钥 ID')
    const secret=password('Secret Access Key','访问密钥')
    const session=password('Session Token','仅临时凭据需要',this.more('使用临时凭据'))
    this.item('保存到 Obsidian 密钥存储','更换接口、存储桶、区域或寻址方式后需重新保存。已保存的值不会回显。')
      .addButton(b=>b.setButtonText('保存凭据').onClick(()=>this.attempt(async()=>{
        this.validInputs()
        const data=storageCredentials({accessKeyId:id.value.trim(),secretAccessKey:secret.value.trim(),sessionToken:session.value.trim()})
        const key=await bedKey(p)
        this.app.secretStorage.setSecret(key,JSON.stringify(data))
        id.value=secret.value=session.value=''
        new Notice('对象存储凭据已保存。')
      })))
    this.item('测试配置','预览地址不联网。测试上传会向桶写入一张测试图片，随后检查公开链接与原图是否一致。')
      .addButton(b=>b.setButtonText('预览地址').onClick(()=>this.attempt(async()=>{
        this.validInputs()
        const {put,url}=objectUrls(p,folderOf(p.folder,sampleVars),await hash(testPng()),'png')
        const panel=new Panel(this.app,'测试图地址 · 离线预览')
        panel.contentEl.createDiv({cls:'bp-sub',text:'上传地址 · PUT'})
        panel.contentEl.createDiv({cls:'bp-info',text:put.href})
        panel.contentEl.createDiv({cls:'bp-sub',text:'写入文章的公开链接'})
        panel.contentEl.createDiv({cls:'bp-info',text:url})
        panel.open()
      })))
      .addButton(b=>b.setCta().setButtonText('测试上传').onClick(()=>this.attempt(async()=>{
        this.validInputs()
        check(!id.value && !secret.value && !session.value,'请先保存新凭据或清空输入框。')
        await this.testUpload(structuredClone(p))
      })))
  }
  private credential(p:HttpProfile){
    if(p.auth==='key')this.text(p,'authHeader','认证请求头')
    const item=this.item('图床专用凭据',p.auth==='basic'?'请输入 用户名:密码。':'保存在本库密钥存储，切换站点或认证方式需重新设置。')
    const input=item.controlEl.createEl('input',{type:'password',placeholder:'输入新值'})
    input.autocomplete='new-password'
    item.addButton(b=>b.setButtonText('保存凭据').onClick(()=>this.attempt(async()=>{
      this.validInputs()
      check(input.value.trim(),'请填写图床凭据。')
      const id=await bedKey(p)
      this.app.secretStorage.setSecret(id,input.value.trim())
      input.value=''
      new Notice('图床凭据已保存。')
    })))
    return input
  }
  private parseSample(p:HttpProfile){
    const dialog=new Panel(this.app,'本地试解析')
    const sample=dialog.contentEl.createEl('textarea',{attr:{rows:'6',placeholder:'粘贴不含凭据的示例响应'}})
    sample.value=p.response==='text'?'https://img.example.com/a.png':p.type==='cf'?'[{"src":"https://img.example.com/a.png"}]':'{"data":{"url":"https://img.example.com/a.png"}}'
    const output=dialog.contentEl.createDiv({cls:'bp-info'})
    new Setting(dialog.contentEl).addButton(b=>b.setButtonText('解析链接').onClick(()=>{
      try{
        const data=p.response==='json'?JSON.parse(sample.value):sample.value
        output.setText(imageUrl({...p,endpoint:p.endpoint||'https://img.example.com'},data))
      }catch(e){output.setText(e instanceof SyntaxError?'请检查示例 JSON。':describe(e))}
    }))
    dialog.open()
  }
  private async testUpload(p:Profile){
    validateBed(p)
    const dest=isStorage(p)?endpoint(p).href:endpoint(p).host
    if(!await ask(this.app,'向 '+dest+' 上传一张 1 像素的 PNG 并验证公开链接吗？图片会留在图床。','上传测试图'))return
    const png=testPng()
    const upload=uploader(http,this.publisher.settings,p,await this.publisher.imageSecret(p),sampleVars,{},async()=>{})
    const result=await upload.send('test-'+Date.now()+'.png',png,await hash(png))
    new Notice('测试通过，公开链接可访问。'+(result.exact?'':'图床修改了图片内容。'))
  }
}
