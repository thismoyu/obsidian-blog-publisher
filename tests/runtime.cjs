/* Exercise the distributed entry point without opening a real vault or loading any credentials. */
const assert=require('node:assert/strict')
const fs=require('node:fs')
const vm=require('node:vm')
const test=require('node:test')
const manifest=JSON.parse(fs.readFileSync('manifest.json','utf8'))
const data={owner:'demo',repo:'blog'}
let writes=0, secrets=0, network=0
class Element{
  children=[]
  addClass(){}
  toggle(show){this.hidden=!show}
  empty(){this.children=[]}
  append(element){this.children.push(element);return element}
  createEl(name,opt={}){const el=new Element();el.tag=name;el.text=opt.text;if(name==='input'){el.type=opt.type;el.value=''}return this.append(el)}
  createDiv(opt){return this.createEl('div',opt)}
  createSpan(opt){return this.createEl('span',opt)}
}
const props={
  setName(name){this.name=name;return this},setDesc(){return this},setHeading(){return this},
  setValue(value){this.value=value;return this},onChange(fn){this.change=fn;return this},setPlaceholder(){return this},addOptions(options){this.options=options;return this},
  addOption(){return this},setButtonText(t){this.text=t;return this},setCta(){return this},onClick(fn){this.click=fn;return this}
}
class Setting{
  constructor(parent){
    this.settingEl=new Element()
    this.controlEl=parent.append(new Element())
    parent.append(this)
    Object.assign(this,props)
    for(const key of ['addButton','addToggle','addText','addTextArea','addDropdown'])this[key]=fn=>{
      const comp={inputEl:{},...props}
      fn(comp);this.controlEl.append(comp)
      return this
    }
  }
}
function controls(tab){
  function all(root){
    return root.children.flatMap(c=>c.children?[c,...all(c)]:[c])
  }
  const nodes=()=>all(tab.containerEl)
  const row=name=>nodes().find(el=>el.name===name)
  const control=name=>row(name).controlEl.children[0]
  const group=title=>nodes().find(el=>el.tag==='details'&&el.children[0].text===title)
  const button=(text,root=tab.containerEl)=>all(root).find(el=>el.text===text)
  return {row,control,group,button}
}
class Modal{
  modalEl=new Element()
  contentEl=new Element()
  setTitle(s){this.title=s}
  open(){Modal.current=this}
  close(){this.onClose()}
}
class Plugin{
  manifest=manifest
  commands={}
  async loadData(){return data}
  async saveData(value){this.saved=structuredClone(value)}
  addCommand(c){this.commands[c.id]=c.callback}
  registerEvent(){}
  addSettingTab(tab){this.tab=tab}
}
class PluginSettingTab {
  containerEl=new Element()
  constructor(app){this.app=app}
}
class TFile{constructor(path,extension){this.path=path;this.extension=extension}}
class MarkdownView {}
function setup(requestUrl=()=>{network++;throw Error()}){
  const m={exports:{}}
  vm.runInNewContext(fs.readFileSync('main.js','utf8'),{
    module:m,require(name){assert.equal(name,'obsidian')
      return {Plugin,PluginSettingTab,Modal,Setting,TFile,MarkdownView,Notice:class {},requestUrl,
        moment:()=>({format:()=> '2026-12-19'})}
    },
    TextEncoder,TextDecoder,Blob,URL,crypto,structuredClone,setTimeout,clearTimeout,atob,btoa
  })
  const plugin=new m.exports.default()
  const note=new TFile('Draft.md','md'), a=new TFile('Attachment/t.png','png')
  const text='---\npublish: true\ndraft: false\n---\n![test](Attachment/t.png)'
  const bytes=Uint8Array.from([137,80,78,71,13,10,26,10,1]).buffer
  const trash=[]
  const adapter={exists:async()=>false,read(){secrets++;throw Error()},write(){writes++;throw Error()}}
  const files=new Map([[note.path,note],[a.path,a]])
  plugin.app={
    vault:{configDir:'.obsidian',on(){},adapter,getFileByPath:path=>files.get(path),
      getFiles:()=>Array.from(files.values()),read:async f=>f===note?text:(f.content||''),readBinary:async()=>bytes,
      cachedRead:async f=>f.content||'',trash:async (f,system)=>{assert.equal(system,false);trash.push(f.path)}},
    workspace:{on(){},onLayoutReady(fn){fn()},getLeavesOfType(){return []},getActiveFile:()=>note},
    metadataCache:{getFileCache:()=>({}),resolvedLinks:{}},
    secretStorage:{getSecret(){secrets++;throw Error()}}
  }
  return {plugin,note,a,files,bytes,trash,text}
}
test('built plugin registers offline commands and renders all settings sections without secrets or HTTP',async()=>{
  const {plugin}=setup()
  await plugin.onload()
  for(const id of ['publish-current','preview-current','history','prepare-draft'])assert.ok(plugin.commands[id])
  for(const tab of ['git','images','local']){
    plugin.tab.section=tab;plugin.tab.display()
    assert.ok(plugin.tab.containerEl.children.length>5)
  }
  await plugin.commands['preview-current']()
  assert.equal(Modal.current.title,'发布预览')
  assert.match(JSON.stringify(Modal.current.contentEl),/图床管理/)
  await plugin.commands['publish-current']()
  assert.equal(Modal.current.title,'发布预览')
  assert.ok(!JSON.stringify(Modal.current.contentEl).includes('确认发布'))
  assert.equal(writes+secrets+network,0)
  plugin.onunload()
})
test('prepare-draft saves current edits, opens properties, and never publishes or overwrites a concurrent change',async()=>{
  const {plugin,note}=setup()
  await plugin.onload()
  note.stat={ctime:Date.now()}
  note.basename='Draft'
  let text='未保存', saved=false, changes=0, conflict=false
  const opened=[]
  plugin.app.commands={executeCommandById:id=>opened.push(id)}
  plugin.app.workspace.getActiveViewOfType=()=>({file:note,save:async()=>{
    if(!saved)text='---\ntags: [camera]\nstatus: todo\n---\n新内容'
    saved=true
  }})
  plugin.app.vault.read=async()=>text
  plugin.app.vault.process=async(f,update)=>{
    assert.equal(f,note)
    if(conflict)text='并发编辑'
    text=update(text)
    changes++
  }
  const convert=plugin.commands['prepare-draft']
  await convert()
  assert.match(text,/draft: true/)
  assert.match(text,/publish: false/)
  assert.ok(text.startsWith('---\ntags: [camera]\nstatus: todo\n') && text.endsWith('\n---\n新内容'))
  await convert()
  assert.equal(changes,1)
  assert.deepEqual(opened,['properties:open-local','properties:open-local'])
  text='---\npublish: true\n---\n正文'
  await convert()
  assert.equal(text,'---\npublish: true\n---\n正文')
  text='第二次编辑'
  conflict=true
  await convert()
  assert.equal(text,'并发编辑')
  assert.equal(changes,1)
  assert.equal(opened.length,2)
  assert.equal(writes+secrets+network,0)
  assert.equal(plugin.running,false)
  plugin.onunload()
})
test('real cleanup adapter keeps other note and Canvas references, missing index and changed bytes',async()=>{
  const {plugin,note,a,files,bytes,trash,text}=setup()
  await plugin.onload()
  const digest=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex')
  const item={path:a.path,url:'x',hash:digest,exact:true}
  const after='![test](https://cdn.example.org/123.png)'
  plugin.app.vault.read=async f=>f===note?after:f.content||''
  const run=()=>plugin.files.clean(note.path,after,[item])
  const other=new TFile('other.md','md')
  files.set(other.path,other);other.content='![[t.png]]'
  await run()
  other.content='';plugin.app.metadataCache.getFileCache=()=>null
  await run()
  files.delete(other.path)
  const canvas=new TFile('my.canvas','canvas')
  files.set(canvas.path,canvas);canvas.content='{"nodes":[{"file":"Attachment/t.png"}]}'
  await run()
  files.delete(canvas.path)
  await plugin.files.clean(note.path,after,[{...item,hash:'different'}])
  assert.equal(trash.length,0)
  await run()
  assert.deepEqual(trash,[a.path])
  plugin.onunload()
})
test('reads and updates a dedicated plugin-local credential only on request',async()=>{
  const {plugin}=setup()
  const reads=[], disk=new Map()
  const path='.obsidian/plugins/'+manifest.id+'/github-token.json'
  disk.set(path,JSON.stringify({token:'mock-test-value'}))
  plugin.app.vault.adapter={
    exists:async key=>disk.has(key),
    read:async key=>{reads.push(key);return disk.get(key)},
    write:async(key,value)=>disk.set(key,value)
  }
  await plugin.onload()
  plugin.tab.display()
  await plugin.commands['preview-current']()
  assert.ok(await plugin.hasGitToken())
  assert.deepEqual(reads,[])
  assert.equal(await plugin.gitToken(),'mock-test-value')
  assert.deepEqual(reads,[path])
  await assert.rejects(plugin.saveGitToken('  '),/GitHub Token/)
  assert.equal(await plugin.gitToken(),'mock-test-value')
  await plugin.saveGitToken('mock-new-value')
  assert.equal(await plugin.gitToken(),'mock-new-value')
  assert.deepEqual([...disk.keys()],[path])
  assert.ok(!JSON.stringify(plugin.settings).includes('mock-test-value'))
  assert.ok(!JSON.stringify(plugin.settings).includes('mock-new-value'))
  assert.ok(!JSON.stringify(plugin.journal.data).includes('mock-test-value'))
  assert.ok(!JSON.stringify(plugin.tab.containerEl).includes('mock-test-value'))
  plugin.onunload()
})
test('missing or invalid local credentials stop before network access with no fallback',async()=>{
  const {plugin}=setup()
  plugin.manifest={...manifest,dir:'.custom/plugins/'+manifest.id}
  await plugin.onload()
  const paths=[]
  for(const raw of [undefined, '{bad-mock-value', '{"token":""}', '{"token":false}']){
    plugin.app.vault.adapter.read=async path=>{paths.push(path);return raw}
    await assert.rejects(plugin.validateGit(),e=>/GitHub Token/.test(e.message)&&!e.message.includes('bad-mock-value'))
  }
  assert.ok(paths.length===4 && paths.every(p=>p==='.custom/plugins/'+manifest.id+'/github-token.json'))
  assert.equal(network+secrets,0)
  plugin.onunload()
})
test('a concurrent edit during the final scan prevents trash and allows a later retry',async()=>{
  const {plugin,note,a,files,bytes}=setup()
  await plugin.onload()
  const after='![](https://cdn.example.org/media.png)'
  const other=new TFile('writing.md','md')
  files.set(other.path,other)
  plugin.app.vault.read=async f=>{if(f===note)return after;plugin.files.changed();return 'no references'}
  const hash=Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex')
  const result=await plugin.files.clean(note.path,after,[{path:a.path,url:'https://cdn.example.org/media.png',hash,exact:true}])
  assert.equal(result.removed,0);assert.equal(result.retry.length,1)
  plugin.onunload()
})
test('the recovery journal serializes concurrent saves and can recover a previous copy',async()=>{
  const {plugin}=setup()
  const disk=new Map()
  plugin.app.vault.adapter={
    exists:async key=>disk.has(key),
    write:async(key,data)=>disk.set(key,data),
    read:async key=>disk.get(key),
    remove:async key=>disk.delete(key),
    rename:async(a,b)=>{assert.ok(disk.has(a)&&!disk.has(b));disk.set(b,disk.get(a));disk.delete(a)}
  }
  await plugin.onload()
  plugin.journal.data.cache.image='https://example.com/x.png'
  await Promise.all([plugin.journal.save(),plugin.journal.save(),plugin.journal.save()])
  assert.equal(disk.size,2)
  disk.set('.obsidian/plugins/'+manifest.id+'/state.json','{')
  plugin.journal.data.cache={}
  await plugin.journal.load()
  assert.equal(plugin.journal.data.cache.image,'https://example.com/x.png')
  plugin.onunload()
})
test('ImgBed shows the template only, scopes compression to Telegram and round-trips customized options',async()=>{
  const {plugin}=setup()
  await plugin.onload()
  const tab=plugin.tab
  tab.section='images';tab.display()
  const {row,control,group,button}=controls(tab)
  for(const label of ['编辑配置','启用此配置','请求方式','请求格式','文件字段名','附加请求头','查询参数','附加表单字段',
    '成功状态码','响应类型','图片链接路径','业务状态路径','业务成功值','相对链接前缀'])assert.equal(row(label),undefined,label)
  assert.equal(button('本地试解析'),undefined)
  assert.deepEqual(Object.keys(control('认证方式').options),['none','bearer','code'])
  assert.equal(group('更多上传选项').open,false)
  control('图床站点地址').change('https://pics.example.org')
  group('更多上传选项').open=true
  control('允许 Telegram 压缩图片').change(true)
  for(const channel of ['cfr2','s3','webdav','discord','huggingface','telegram','']){
    control('上传渠道').change(channel)
    assert.equal(row('允许 Telegram 压缩图片').settingEl.hidden,!['telegram',''].includes(channel))
  }
  control('指定渠道名称').change('example')
  button('停用').click()
  await plugin.commands['preview-current']()
  assert.match(JSON.stringify(Modal.current.contentEl),/启用默认图床/)
  button('启用').click()
  await plugin.persist()
  const saved=plugin.saved.profiles[0]
  assert.deepEqual(Object.keys(saved).sort(),['channelName','compress','endpoint','id','name','type'])
  const next=setup().plugin
  next.loadData=async()=>plugin.saved
  await next.onload()
  // The instances run in separate JS realms. Compare the entire serialized profile, including key order.
  assert.equal(JSON.stringify(next.settings.profiles[0]),JSON.stringify(plugin.settings.profiles[0]))
  next.tab.section='images';next.tab.display()
  assert.equal(controls(next.tab).group('更多上传选项').open,true)
  assert.equal(network+writes+secrets,0)
  next.onunload();plugin.onunload()
})
test('generic HTTP renders only applicable request, response and auth settings',async()=>{
  const {plugin}=setup()
  await plugin.onload()
  const tab=plugin.tab
  tab.section='images';tab.display()
  const {row,control,group,button}=controls(tab)
  button('+ 通用 HTTP').click()
  assert.ok(row('编辑配置')&&button('设为默认')&&button('本地试解析'))
  assert.ok(!row('上传渠道')&&!row('上传目录')&&!row('指定渠道名称'))
  assert.equal(group('高级请求与响应').open,false)
  assert.deepEqual(Object.keys(control('认证方式').options),['none','bearer','basic','key'])
  assert.equal(row('认证请求头'),undefined)
  control('认证方式').change('key')
  assert.equal(control('认证请求头').value,'X-API-Key')
  assert.ok(row('文件字段名')&&row('附加表单字段'))
  control('请求格式').change('binary')
  assert.ok(!row('文件字段名')&&!row('附加表单字段')&&!row('附加 JSON 字段'))
  control('请求格式').change('json')
  assert.ok(row('文件字段名')&&row('附加 JSON 字段'))
  group('高级请求与响应').open=true
  assert.equal(row('业务成功值').settingEl.hidden,true)
  control('业务状态路径').change('$.success')
  assert.equal(row('业务成功值').settingEl.hidden,false)
  control('业务状态路径').change('  ')
  assert.equal(row('业务成功值').settingEl.hidden,true)
  control('响应类型').change('text')
  assert.ok(!row('图片链接路径')&&!row('业务状态路径')&&!row('业务成功值'))
  assert.ok(row('相对链接前缀')&&row('成功状态码'))
  assert.equal(network+writes+secrets,0)
  plugin.onunload()
})
test('previously customized ImgBed request and response overrides remain visible and editable',async()=>{
  const {plugin}=setup()
  plugin.loadData=async()=>({...data,profiles:[{id:'default',type:'cf',auth:'key',authHeader:'X-Blog-Key',
    headers:'X-Mode=example',path:'$.result.url',status:'201',endpoint:'https://pics.example.org'}]})
  await plugin.onload()
  plugin.tab.section='images';plugin.tab.display()
  const {row,control,group}=controls(plugin.tab)
  assert.ok(row('旧版自定义请求与响应'))
  assert.equal(control('认证请求头').value,'X-Blog-Key')
  assert.equal(control('图片链接路径').value,'$.result.url')
  assert.equal(group('高级请求与响应').open,true)
  assert.equal(control('附加请求头').value,'X-Mode=example')
  control('成功状态码').change('202')
  await plugin.persist()
  assert.equal(plugin.saved.profiles[0].status,'202')
  assert.equal(plugin.saved.profiles[0].headers,'X-Mode=example')
  assert.equal(network+writes+secrets,0)
  plugin.onunload()
})
test('bundled storage profiles save masked credentials separately, preview locally and upload only on consent',async()=>{
  for(const type of ['r2','s3']){
    let body
    const requests=[],disk=new Map(),reads=[]
    const {plugin}=setup(async r=>{
      requests.push(r)
      if(r.method==='PUT')body=r.body
      return {status:200,headers:{'content-type':'image/png'},arrayBuffer:r.method==='GET'?body:new ArrayBuffer(0)}
    })
    plugin.app.secretStorage={
      setSecret:(k,v)=>disk.set(k,v),getSecret:k=>{reads.push(k);return disk.get(k)}
    }
    await plugin.onload()
    const tab=plugin.tab
    tab.section='images'
    tab.display()
    const {control,button,group,row}=controls(tab)
    button(type==='r2'?'+ Cloudflare R2':'+ S3 兼容存储').click()
    const profile=plugin.settings.profiles.at(-1)
    assert.equal(profile.type,type)
    assert.equal(plugin.settings.active,'default')
    assert.ok(!button('本地试解析'))
    assert.equal(group('使用临时凭据').open,false)
    group('使用临时凭据').open=true
    assert.equal(!!row('区域（Region）'),type==='s3')
    assert.equal(!!row('路径式寻址（Path Style）'),type==='s3')
    assert.ok(!row('上传渠道')&&!row('认证方式'))
    if(type==='r2')control('账户 ID 或 R2 Endpoint').change('a'.repeat(32))
    else {
      control('区域（Region）').change('us-west-1')
      control('S3 Endpoint').change('https://objects.example.org:9000')
      control('路径式寻址（Path Style）').change(true)
    }
    control('存储桶（Bucket）').change('demo-bucket')
    control('公开访问地址').change('https://cdn.example.org/')
    control('上传目录').change('posts/{{slug}}')
    await button('预览地址').click()
    assert.equal(Modal.current.title,'测试图地址 · 离线预览')
    assert.match(JSON.stringify(Modal.current.contentEl),/cdn\.example\.org\/posts\/test\//)
    const values={'Access Key ID':'mock-access','Secret Access Key':'mock-secret','Session Token':'mock-session'}
    for(const [label,v] of Object.entries(values)){
      const el=control(label)
      assert.equal(el.type,'password')
      el.value=v
    }
    control('公开访问地址').change('https://cdn.example.org/?token=bad')
    await button('保存凭据').click()
    assert.equal(disk.size,0)
    control('公开访问地址').change('https://cdn.example.org/')
    await button('保存凭据').click()
    for(const label of Object.keys(values))assert.equal(control(label).value,'')
    assert.equal(disk.size,1)
    button('设为默认').click()
    await plugin.persist()
    assert.doesNotMatch(JSON.stringify([plugin.saved,plugin.journal.data,tab.containerEl]),/mock-access|mock-secret|mock-session/)
    assert.equal(plugin.saved.active,profile.id)
    await plugin.commands['preview-current']()
    assert.match(JSON.stringify(Modal.current.contentEl),type==='r2'?/Cloudflare R2/:/S3 兼容存储/)
    assert.match(JSON.stringify(Modal.current.contentEl),/demo-bucket.*https:\/\/cdn\.example\.org\/posts\//)
    const attempt=button('测试上传').click()
    assert.equal(reads.length+requests.length,0)
    button('取消',Modal.current.contentEl).click()
    await attempt
    assert.equal(reads.length+requests.length,0)
    const approved=button('测试上传').click()
    button('上传测试图',Modal.current.contentEl).click()
    await approved
    assert.equal(reads.length,1)
    assert.deepEqual(requests.map(r=>r.method),['PUT','GET'])
    const host=type==='r2'?'a'.repeat(32)+'.r2.cloudflarestorage.com':'objects.example.org:9000'
    assert.ok(requests[0].url.startsWith('https://'+host+'/demo-bucket/posts/test/'))
    assert.match(requests[0].headers.Authorization,/Credential=mock-access\//)
    assert.equal(requests[0].headers['x-amz-security-token'],'mock-session')
    assert.equal(requests[1].url,requests[0].url.replace(host+'/demo-bucket','cdn.example.org'))
    assert.doesNotMatch(JSON.stringify(requests[1]),/mock-|Authorization|x-amz-/)
    button('复制').click()
    await assert.rejects(plugin.imageSecret(plugin.settings.profiles.at(-1)),/专用凭据/)
    const reloaded=setup().plugin
    reloaded.loadData=async()=>plugin.saved
    reloaded.app.secretStorage=plugin.app.secretStorage
    await reloaded.onload()
    const saved=reloaded.settings.profiles.find(p=>p.id===profile.id)
    assert.equal(saved.type,type)
    assert.equal(JSON.parse(await reloaded.imageSecret(saved)).accessKeyId,'mock-access')
    reloaded.onunload()
    plugin.onunload()
  }
  assert.equal(network+writes+secrets,0)
})
