import test from 'node:test'
import assert from 'node:assert/strict'
import { parse } from 'yaml'
import { base64, checkedGitToken, defaults, emptyState, from64, hash, isStorage, profile, utf8, type Http, type HttpRequest, type HttpResponse } from '../src/model'
import { mentions, parseNote, prepareDraft, render, resolveFile } from '../src/note'
import { plan, publish, type Services, type VaultPort } from '../src/publish'
import { bedKey, fields, folderOf, imageUrl, lookup, uploader, validateBed } from '../src/images'
import { objectUrls, signedHeaders, storageCredentials } from '../src/storage'

const file='知识库/文章 1.md'
const image='Attachment/截图 1.png'
const pic=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),c=>c.charCodeAt(0)).buffer
const basic='---\npublish: true\ndraft: false\ntitle: 你好\nslug: my-blog\n---\n'
const simple=basic+'![图](Attachment/截图%201.png "图注")'
const id=(n:number)=>String(n).padStart(40,'0')
const asJson=(data:unknown,status=200):HttpResponse=>({status,bytes:utf8(JSON.stringify(data)).buffer,headers:{}})
const settings=()=>({...structuredClone(defaults),owner:'demo',repo:'blog',branch:'main'})
const keys={accessKeyId:'DEMOACCESS',secretAccessKey:'demo-secret',sessionToken:'demo-session'}
const account='ab'.repeat(16)
const r2=()=>({...profile('r2','direct'),endpoint:account,bucket:'my-bucket',base:'https://img.example.org'})
const s3=()=>({...profile('s3','direct'),bucket:'my-bucket'})

const draftFields={title:'草稿: "笔记"',date:'2026-12-19',slug:'1797659446000'}
test('drafts add missing properties to plain notes and preserve the body on repeated conversions',()=>{
  const body='第一段\n---\n第二段\n![图](a.png)\n'
  const result=prepareDraft(body,draftFields,defaults)
  assert.ok(result.endsWith('\n---\n'+body))
  assert.deepEqual(parse(result.split('\n---\n')[0]),{
    ...draftFields,tags:[],summary:'',categories:['技术'],draft:true,publish:false
  })
  assert.equal(prepareDraft(result,{...draftFields,slug:'later'},defaults),result)
  assert.throws(()=>parseNote(result,file,defaults,()=>null),/publish/)
})
test('drafts preserve existing YAML, comments, CRLF, custom flags and editor progress',()=>{
  const header='---\r\ntitle: 原题\r\nstatus: evergreen\r\ntags: [cpp]\r\nslug: stable\r\ncategories: [编程]\r\nsummary: |\r\n  pending: false\r\n"pending": FALSE # old\r\npublic: false\r\n'
  const flags={draftKey:'pending',publishKey:'public'}
  const result=prepareDraft(header+'---\r\n原文',draftFields,flags)
  assert.equal(result,header.replace('FALSE','true')+'date: 2026-12-19\r\n---\r\n原文')
  assert.throws(()=>prepareDraft(result.replace('public: false','public: true'),draftFields,flags),/public/)
})
test('drafts reject published notes, maps, invalid flags and ambiguous front matter',()=>{
  for(const yaml of ['publish: true','type: map','draft: "false"','publish: null','draft: true\ndraft: false','tags: [','- foo']){
    assert.throws(()=>prepareDraft('---\n'+yaml+'\n---\n正文',draftFields,defaults))
  }
  assert.throws(()=>prepareDraft('---\n未闭合',draftFields,defaults),/分隔线/)
  for(const key of ['','status','title','publish']){
    assert.throws(()=>prepareDraft('正文',draftFields,{draftKey:key,publishKey:'publish'}),/字段/)
  }
})

class Mock {
  remote=''
  head=id(1)
  topic=''
  staged=''
  pull=0
  sends=0
  writes=0
  merges=0
  failMerge=false
  interrupt=false
  badImage=false
  compressed=false
  conflict=false
  authError=false
  deploy=false
  afterWrite=()=>{}
  media=new Map<string,ArrayBuffer>()
  uploaded:HttpRequest[]=[]
  requests:HttpRequest[]=[]
  http:Http=async (r)=>{
    this.requests.push(r)
    const u=new URL(r.url)
    if(u.hostname!=='api.github.com'){
      assert.notEqual(r.headers.Authorization,'Bearer fake-github')
      if(r.method==='GET') {
        assert.equal(r.headers.Authorization,undefined)
        if(this.badImage)return asJson('login')
        return {status:200,bytes:this.compressed?new Uint8Array([...new Uint8Array(pic),1]).buffer:this.media.get(u.pathname)!,headers:{'content-type':'image/png'}}
      }
      this.uploaded.push(r)
      this.sends++
      if(this.interrupt && this.sends===2)return asJson({},400)
      const uri='/file/p'+this.sends+'.png'
      const body=Buffer.from(r.body as ArrayBuffer)
      this.media.set(uri,new Uint8Array(body.subarray(body.indexOf('\r\n\r\n')+4,body.lastIndexOf('\r\n--'))).buffer)
      return asJson([{src:uri}])
    }
    assert.equal(r.headers.Authorization,'Bearer fake-github')
    if(this.authError)return asJson({},401)
    const path=u.pathname.slice('/repos/demo/blog'.length)
    const body=typeof r.body==='string'?JSON.parse(r.body):null
    if(!path)return asJson({full_name:'demo/blog',permissions:{push:true}})
    if(path.startsWith('/git/ref/heads/')){
      const branch=path.slice(15)
      if(branch!=='main' && this.topic!==branch)return asJson({},404)
      return asJson({ref:'refs/heads/'+branch,object:{type:'commit',sha:branch==='main'?this.head:this.staged?id(2):this.head}})
    }
    if(path==='/git/refs'){
      this.staged='';this.topic=body.ref.slice('refs/heads/'.length)
      return asJson({object:{sha:this.head}},201)
    }
    const dest='content/posts/文章 1.md'
    if(path.startsWith('/contents/')){
      assert.equal(decodeURIComponent(path.slice(10)),dest)
      if(r.method==='GET'){
        const data=u.searchParams.get('ref')===id(2)?this.staged:this.remote
        return data?asJson({type:'file',path:dest,sha:id(10),encoding:'base64',content:base64(utf8(data))}):asJson({},404)
      }
      if(this.conflict)return asJson({},409)
      this.writes++
      if(this.remote)assert.equal(body.sha,id(10))
      else assert.equal(body.sha,undefined)
      const direct=body.branch==='main'
      if(direct){this.remote=from64(body.content);this.head=id(3);this.afterWrite()}
      else this.staged=from64(body.content)
      return asJson({commit:{sha:direct?id(3):id(2)}},201)
    }
    if(path.startsWith('/commits/'))return asJson({parents:[{sha:this.head}],files:[{filename:dest,status:'added'}]})
    if(path==='/commits')return asJson([{sha:id(3)}])
    if(path==='/pulls'){
      if(r.method==='POST'){this.pull++;return asJson({number:77},201)}
      return asJson(this.pull?[{number:77}]:[])
    }
    if(path==='/pulls/77')return asJson({head:{ref:this.topic,sha:id(2)},base:{ref:'main'},state:'open',merged:false})
    if(path==='/pulls/77/merge'){
      assert.equal(body.sha,id(2))
      this.merges++
      if(this.failMerge)return asJson({},405)
      this.remote=this.staged;this.head=id(3);this.afterWrite()
      return asJson({merged:true,sha:this.head})
    }
    if(path==='/actions/workflows/deploy.yml')return asJson({id:34})
    if(path.endsWith('/runs'))return asJson({workflow_runs:this.deploy?[{head_sha:this.head,head_branch:'main',conclusion:'success'}]:[]})
    throw Error('Unhandled '+r.method+' '+path)
  }
}
function harness(content=simple) {
  const server=new Mock(),s=settings()
  s.profiles[0].endpoint='https://pics.example.org'
  const ctx={text:content,removed:[] as string[],kept:new Set<string>(),approved:true,asks:0,keys:0,saveCount:0,failClean:false}
  const files=new Map([[image,pic],['Attachment/B.png',pic],['Attachment/C.png',new Uint8Array([...new Uint8Array(pic),1]).buffer]])
  const vault:VaultPort={
    read:async()=>ctx.text,
    bytes:async p=>files.get(p)!,
    resolver:path=>k=>resolveFile(k,path,new Set(files.keys()),()=>null),
    replace:async(_,old,next)=>{assert.equal(old,ctx.text);ctx.text=next},
    references:async()=>ctx.kept,
    clean:async(_,expected,assets)=>{
      assert.equal(ctx.text,expected);assert.ok(server.remote)
      if(ctx.failClean)return {removed:0,kept:0,retry:assets}
      const count=ctx.removed.length
      for(const a of assets)if(!ctx.kept.has(a.path)){ctx.removed.push(a.path);files.delete(a.path)}
      return {removed:ctx.removed.length-count,kept:ctx.kept.size,retry:[]}
    }
  }
  const sv:Services={vault,state:emptyState(),save:async()=>{ctx.saveCount++},http:server.http,
    gitToken:async()=>{ctx.keys++;return 'fake-github'},imageSecret:async p=>isStorage(p)?JSON.stringify(keys):p.auth==='none'?'':'fake-bed',
    confirm:async()=>{ctx.asks++;return ctx.approved},progress:()=>{},current:()=>true}
  const preview=()=>plan(vault,s,file)
  const run=async()=>publish(await preview(),sv)
  return {ctx,s,files,sv,server,run,preview}
}
test('only a single bare GitHub token is accepted',()=>{
  assert.equal(checkedGitToken('  fake-github\r\n'),'fake-github')
  for (const bad of [null,{},'', ' ', 'TOKEN=one','one\ntwo', 'Bearer value']) {
    assert.throws(()=>checkedGitToken(bad),/GitHub Token/)
  }
})
test('strict YAML permission and draft checks',async()=>{
  for(const flag of ['publish: false','publish: "true"','publish: true\ndraft: true','publish: true\ndraft: "false"','publish: true\npublish: false','title: T']){
    const {run,ctx,server}=harness('---\n'+flag+'\n---\n')
    await assert.rejects(run)
    assert.equal(ctx.keys+server.requests.length,0)
  }
})
test('source ranges preserve CRLF, Unicode, descriptions, dimensions, code and comments',()=>{
  const t=('---\npublish: true\ncover: "Attachment/截图%201.png" # extra\nthumbnail: "![[截图 1.png]]"\n---\n'+
    '😄 ![表格|50](<Attachment/截图 1.png> "图注") ![[截图 1.png|640]] ![x](https://old.example.com/a.png)\n'+
    '`![[ignored.png]]`\n~~~md\n![[ignored.png]]\n~~~\n%%\n![[private.png]]\n%%\n<!-- ![[comment.png]] -->').replace(/\n/g,'\r\n')
  const p=parseNote(t,file,settings(),k=>k.endsWith('截图 1.png')?image:null)
  assert.equal(p.edits.length,4);assert.deepEqual(p.paths,[image]);assert.equal(p.remoteCount,1)
  const {local,remote}=render(t,p,new Map([[image,'https://example.org/new']]))
  assert.ok(local.includes('![表格|50](<https://example.org/new> "图注") ![640](https://example.org/new)'))
  assert.ok(local.includes('cover: "https://example.org/new" # extra\r\n'))
  assert.ok(local.includes('![[private.png]]') && !remote.includes('private.png'))
  assert.ok(local.includes('![[ignored.png]]')&&local.includes('https://old.example.com/'))
})
test('ambiguous, missing, malformed, non-image and external-folder attachments stop before transmission',async()=>{
  const h=harness()
  h.files.set('other/截图 1.png',pic)
  for (const x of ['![[截图 1.png]]','![[none.png]]','![[other/截图 1.png]]','![[none.pdf]]','![x][label]','![](file:///x.png)']) {
    h.ctx.text=basic+x;await assert.rejects(h.run)
  }
  assert.equal(h.server.requests.length,0)
})
test('preview is offline; permissions checked before upload',async()=>{
  const h=harness()
  await h.preview();assert.equal(h.ctx.keys+h.server.requests.length+h.ctx.saveCount,0)
  h.server.authError=true;await assert.rejects(h.run,/401/)
  assert.equal(h.server.sends,0)
})
test('blank image host blocks local images and allows external-only notes',async()=>{
  const h=harness()
  h.s.profiles[0].endpoint=''
  await assert.rejects(h.run,/图床管理/)
  assert.equal(h.ctx.keys,0)
  h.ctx.text=basic+'![](https://example.org/foo.jpg)'
  h.s.removeKeys='publish';await h.run()
  assert.ok(!h.server.remote.includes('publish:')&&h.ctx.text.includes('publish: true'))
  assert.equal(h.server.sends,0)
})
test('automatic PR, repeated publish, shared attachment, dedup, no secrets in state',async()=>{
  const h=harness(simple+'\n![[B.png|440]]')
  h.ctx.kept.add(image)
  const bed=h.s.profiles[0]
  assert.ok(!isStorage(bed))
  bed.auth='bearer'
  await h.run();await h.run()
  assert.equal(h.server.pull,1);assert.equal(h.server.writes,1);assert.equal(h.server.sends,1)
  assert.equal(h.ctx.text,h.server.remote);assert.ok(h.ctx.text.includes('![440]'))
  assert.deepEqual(h.ctx.removed,['Attachment/B.png'])
  assert.ok(!/fake-github|fake-bed/.test(JSON.stringify(h.sv.state)))
  assert.equal(h.server.uploaded[0].headers.Authorization,'Bearer fake-bed')
  assert.equal(new URL(h.server.uploaded[0].url).searchParams.get('returnFormat'),'full')
  assert.ok(h.server.uploaded[0].body instanceof ArrayBuffer)
})
test('direct commit, unknown remote conflict and SHA compare',async()=>{
  const h=harness()
  h.s.viaPR=false;h.server.remote='old';h.ctx.approved=false
  await assert.rejects(h.run,/取消/)
  assert.equal(h.server.sends,0)
  h.ctx.approved=true;h.server.conflict=true
  await assert.rejects(h.run,/409/)
  assert.equal(h.ctx.text,simple);assert.deepEqual(h.ctx.removed,[])
  h.server.conflict=false;await h.run()
  assert.equal(h.server.pull,0);assert.equal(h.server.sends,1)
  assert.equal(h.server.remote,h.ctx.text)
})
test('incomplete image upload retains source and resumes with cache',async()=>{
  const h=harness(simple+'\n![[C.png]]')
  h.s.parallel=1;h.server.interrupt=true
  await assert.rejects(h.run,/400/)
  assert.equal(h.server.writes,0);assert.deepEqual(h.ctx.removed,[])
  await h.run();assert.equal(h.server.sends,3);assert.equal(h.ctx.removed.length,2)
})
test('rejected PR merge resumes without duplicate branch, upload or PR',async()=>{
  const h=harness()
  h.server.failMerge=true;await assert.rejects(h.run,/405/)
  assert.equal(h.ctx.text,simple);assert.deepEqual(h.ctx.removed,[])
  h.server.failMerge=false;await h.run()
  assert.equal(h.server.sends,1);assert.equal(h.server.writes,1);assert.equal(h.server.pull,1)
  assert.equal(h.server.merges,2);assert.equal(h.ctx.removed.length,1)
})
test('waiting for deployment and resuming cleanup never recommit',async()=>{
  const h=harness()
  h.s.workflow='deploy.yml';await assert.rejects(h.run,/部署/)
  assert.equal(h.ctx.text,simple);assert.equal(h.ctx.removed.length,0)
  h.server.deploy=true;h.ctx.failClean=true
  await h.run();assert.equal(h.ctx.removed.length,0)
  h.ctx.failClean=false;await h.run()
  assert.equal(h.ctx.removed.length,1);assert.equal(h.server.writes,1)
})
test('after remote write, local edits or image change prevent rollback or cleanup',async()=>{
  for (const type of ['note','image']){
    const h=harness()
    h.server.afterWrite=()=>{if(type==='note')h.ctx.text+='new text';else h.files.set(image,new ArrayBuffer(0))}
    await assert.rejects(h.run,/远程已更新/)
    assert.equal(h.ctx.removed.length,0);assert.ok(h.ctx.text.includes('Attachment'))
  }
})
test('bad public URL blocks publish, compressed remote keeps original',async()=>{
  const h=harness()
  h.server.badImage=true;await assert.rejects(h.run,/验证失败/)
  assert.equal(h.server.writes,0);assert.equal(h.ctx.text,simple)
  h.server.badImage=false;h.server.compressed=true;await h.run()
  assert.equal(h.ctx.removed.length,0);assert.equal(h.server.sends,1)
})
test('different host profiles isolate cache and credential IDs',async()=>{
  const h=harness()
  h.s.cleanup=false
  await h.run()
  const first=h.s.profiles[0]
  const second={...first,id:'other',endpoint:'https://new.example.org'}
  h.s.profiles=[second];h.s.active='other';h.ctx.text=simple
  assert.notEqual(await bedKey(first),await bedKey(second))
  await h.run();assert.equal(h.server.sends,2);assert.ok(h.ctx.text.includes('new.example.org'))
})
test('general HTTP parser, JSON and binary requests',async()=>{
  const p=profile('http','b')
  p.endpoint='https://assets.example.org/api/upload'
  p.base='https://cdn.example.org/'
  p.method='PUT';p.fields='bucket=blog'
  p.successPath='$.ok';p.successValue='1'
  assert.equal(lookup([{src:'url'}],'$[0].src'),'url')
  assert.equal(imageUrl(p,{ok:1,data:{url:'/ok.png'}}),'https://cdn.example.org/ok.png')
  for(const url of ['javascript:void(0)','http://insecure.tld', 'https://a.com/x?token=x'])assert.throws(()=>imageUrl(p,{ok:1,data:{url}}))
  assert.throws(()=>fields('Authorization=123'))
  assert.equal(folderOf('{{year}}/{{month}}/{{slug}}',{date:'2026-12-18',slug:'hello/world',title:''}),'2026/12/hello-world')
  for(const format of ['json','binary','multipart'] as const){
    const http:Http=async r=>{
      if (r.method==='GET')return {status:200,bytes:pic,headers:{'Content-Type':'image/png'}}
      assert.equal(r.method,'PUT')
      if(format==='json')assert.equal(JSON.parse(String(r.body)).bucket,'blog')
      else assert.ok(r.body instanceof ArrayBuffer)
      return asJson({ok:1,data:{url:'/ok.png'}})
    }
    p.format=format
    const result=await uploader(http,settings(),p,'',{title:'',slug:'',date:''},{},async()=>{}).send('f.png',pic,await hash(pic))
    assert.equal(result.exact,true)
  }
})
test('ImgBed template sends channel-specific options and reads both official URL formats',async()=>{
  const p=profile('cf','demo')
  p.endpoint='https://photos.example.org'
  p.folder='posts/{{slug}}'
  p.compress=true
  p.channelName='secondary'
  p.publicUrl=true
  const m=new Mock(), digest=await hash(pic), cache=emptyState().cache
  const run=()=>uploader(m.http,settings(),p,'',{title:'',slug:'article',date:''},cache,async()=>{}).send('example.png',pic,digest)
  for(const channel of ['','telegram','cfr2','s3','discord','webdav','huggingface']){
    p.channel=channel
    await run()
    const request=m.uploaded.at(-1)!,url=new URL(request.url)
    assert.equal(request.method,'POST')
    assert.equal(url.pathname,'/upload')
    assert.match(request.headers['Content-Type'],/^multipart\/form-data/)
    assert.match(Buffer.from(request.body as ArrayBuffer).toString(),/name="file"/)
    assert.equal(url.searchParams.get('uploadChannel'),channel||null)
    assert.equal(url.searchParams.get('channelName'),'secondary')
    assert.equal(url.searchParams.get('uploadFolder'),'posts/article')
    assert.equal(url.searchParams.get('returnFormat'),'full')
    assert.equal(url.searchParams.get('serverCompress'),String(!channel||channel==='telegram'))
  }
  p.compress=false
  await run()
  assert.equal(m.sends,7)
  assert.equal(imageUrl(p,[{src:'/fallback',publicUrl:'https://cdn.example.org/image'}]),'https://cdn.example.org/image')
  assert.equal(imageUrl(p,{src:'/fallback'}),'https://photos.example.org/fallback')
  assert.throws(()=>imageUrl(p,[{src:'/fallback',expiresAt:123}]),/有效期/)
})
test('HTTP binary and plain text ignore irrelevant fields in validation, requests and cache keys',async()=>{
  const p=profile('http','demo')
  p.endpoint='https://upload.example.org/new'
  p.format='binary';p.response='text'
  const cache=emptyState().cache,requests:HttpRequest[]=[],digest=await hash(pic)
  const http:Http=async req=>{
    requests.push(req)
    if(req.method==='GET')return {status:200,bytes:pic,headers:{'content-type':'image/png'}}
    assert.equal(req.body,pic)
    assert.equal(req.url,p.endpoint)
    return {status:201,bytes:utf8('https://cdn.example.org/ok.png').buffer,headers:{'content-type':'text/plain'}}
  }
  const send=()=>uploader(http,settings(),p,'',{title:'',slug:'',date:''},cache,async()=>{}).send(image,pic,digest)
  Object.assign(p,{field:'',fields:'invalid',path:'invalid',successPath:'invalid',folder:'../invalid',channel:'s3',naming:'origin'})
  assert.ok((await send()).exact)
  Object.assign(p,{field:'unused',fields:'unused=value',path:'$.data.url',successPath:'',channel:'',authHeader:'Other'})
  await send()
  assert.deepEqual(requests.map(req=>req.method),['POST','GET','GET'])
  p.format='multipart';p.field=''
  assert.throws(()=>validateBed(p),/文件字段名/)
  p.format='binary';p.response='json';p.path='invalid'
  assert.throws(()=>validateBed(p),/响应路径/)
})
test('references to protect from cleanup include ordinary links and Canvas paths',()=>{
  for (const x of ['[alt](Attachment/截图%201.png)','{"file":"Attachment/截图 1.png"}','![[截图 1.png|300]]','cover: Attachment/截图 1.png']){
    const used=new Set<string>()
    mentions(x,new Map([[image,'截图 1.png']]),used);assert.ok(used.has(image))
  }
})
test('interrupted after local write resumes cleanup without creating a second PR',async()=>{
  const h=harness()
  h.ctx.failClean=true
  await h.run()
  const job=Object.values(h.sv.state.jobs)[0]
  job.step='远程已确认，本地待回写'
  h.ctx.failClean=false
  await h.run()
  assert.equal(h.server.pull,1);assert.equal(h.server.writes,1);assert.equal(h.server.sends,1)
  assert.deepEqual(h.ctx.removed,[image])
})
test('a preview becomes invalid when the original note or image has changed',async()=>{
  const h=harness()
  const p=await h.preview()
  h.ctx.text+='new text'
  await assert.rejects(publish(p,h.sv),/修改/)
  h.ctx.text=simple
  h.files.set(image,new ArrayBuffer(4))
  await assert.rejects(publish(p,h.sv),/图片/)
  assert.equal(h.ctx.keys+h.server.requests.length,0)
})

test('S3 SigV4 matches a curl --aws-sigv4 fixture with conditional PUT and temporary credentials',async()=>{
  const put=new URL('https://bucket.s3.us-west-2.amazonaws.com/blog/test.png')
  const headers=await signedHeaders(put,'us-west-2',keys,'image/png',await hash('abc'),new Date('2025-03-04T05:06:07Z'))
  assert.equal(headers.Authorization,'AWS4-HMAC-SHA256 Credential=DEMOACCESS/20250304/us-west-2/s3/aws4_request, '+
    'SignedHeaders=content-type;host;if-none-match;x-amz-content-sha256;x-amz-date;x-amz-security-token, '+
    'Signature=262399b64a5f16e722d31c30a7dc76323f9392ff70d5d9eda731d8dd40c2722c')
  assert.equal(headers['x-amz-security-token'],keys.sessionToken)
  assert.equal(headers['if-none-match'],'*')
  assert.equal(headers.host,undefined)
})

test('R2 account shortcut and jurisdiction endpoints separate public links and escape Unicode paths once',async()=>{
  const p=r2(),digest=await hash(pic)
  const folder=folderOf('文 图 (1)!+*/{{year}}/{{month}}/{{slug}}',{title:'',slug:'ABC',date:'2026-12-18'})
  const path='%E6%96%87%20%E5%9B%BE%20%281%29%21%2B%2A/2026/12/ABC/'+digest+'.png'
  const a=objectUrls(p,folder,digest,'png')
  assert.equal(a.put.href,'https://'+account+'.r2.cloudflarestorage.com/my-bucket/'+path)
  assert.equal(a.url,'https://img.example.org/'+path)
  p.endpoint='https://'+account+'.eu.r2.cloudflarestorage.com/'
  p.base='https://cdn.example.org/blog-images/'
  const b=objectUrls(p,'',digest,'png')
  assert.equal(b.put.host,account+'.eu.r2.cloudflarestorage.com')
  assert.equal(b.url,'https://cdn.example.org/blog-images/'+digest+'.png')
})

test('S3 supports regional, custom virtual host and path-style addresses with a port or CDN',async()=>{
  const p=s3(),digest=await hash(pic)
  const path='/images/'+digest+'.jpg'
  const urls=()=>objectUrls(p,'images',digest,'jpg')
  assert.equal(urls().url,'https://my-bucket.s3.us-east-1.amazonaws.com'+path)
  assert.equal(urls().url,urls().put.href)
  p.region='cn-north-1'
  assert.equal(urls().put.host,'my-bucket.s3.cn-north-1.amazonaws.com.cn')
  p.endpoint='https://storage.example.org:9000'
  assert.equal(urls().put.host,'my-bucket.storage.example.org:9000')
  p.pathStyle=true
  p.base='https://cdn.example.org/assets'
  assert.equal(urls().put.href,'https://storage.example.org:9000/my-bucket'+path)
  assert.equal(urls().url,'https://cdn.example.org/assets'+path)
})

test('invalid storage settings and credentials fail offline without leaking secrets',async()=>{
  for(const p of [
    {...r2(),endpoint:'https://unrelated.example.org'}, {...r2(),base:''},
    {...r2(),base:'https://'+account+'.r2.cloudflarestorage.com'}, {...r2(),bucket:'bad.name'},
    {...s3(),endpoint:'http://storage.example.org'}, {...s3(),endpoint:'https://secret@example.org'},
    {...s3(),endpoint:'https://s3.example.org/bucket'}, {...s3(),base:'https://cdn.example.org/?sig=123'},
    {...s3(),bucket:'../bad'}, {...s3(),region:'xx/../xx'}, {...s3(),enabled:false}
  ])assert.throws(()=>validateBed(p))
  for(const secret of ['', 'broken', '{"accessKeyId":"demo-secret"}',JSON.stringify({...keys,sessionToken:'a\r\nbad'})]){
    assert.throws(()=>storageCredentials(secret),e=>e instanceof Error && !e.message.includes('demo-secret'))
  }
  assert.throws(()=>objectUrls(s3(),'图'.repeat(350), '1'.repeat(64),'png'),/1024/)
  const h=harness()
  h.s.profiles=[r2()];h.s.active='direct'
  h.sv.imageSecret=async()=>'invalid'
  await assert.rejects(h.run,/密钥/)
  assert.equal(h.server.requests.length+h.ctx.keys,0)
})

test('storage credential scopes follow profile, service, endpoint, region, bucket and addressing mode',async()=>{
  const p=s3(),key=await bedKey(p)
  for(const next of [{...p,id:'other'},{...p,bucket:'other'},{...p,region:'us-west-1'},
    {...p,endpoint:'https://storage.example.org'},{...p,pathStyle:true},r2()]){
    assert.notEqual(await bedKey(next),key)
  }
  assert.equal(await bedKey({...p,name:'new name',folder:'media'}),key)
  assert.equal(await bedKey(r2()),await bedKey({...r2(),endpoint:'https://'+account+'.r2.cloudflarestorage.com/'}))
})

test('direct R2 upload, unsigned verification, publish, deduplication and cleanup',async()=>{
  const h=harness(simple+'\n![[B.png]]')
  const p=r2(),digest=await hash(pic),link=p.base+'/blog/'+digest+'.png'
  h.s.profiles=[p];h.s.active=p.id
  const requests:HttpRequest[]=[]
  h.sv.http=async (req,timeout)=>{
    if(new URL(req.url).host==='api.github.com')return h.server.http(req,timeout)
    requests.push(req)
    if(req.method==='PUT')return {status:200,bytes:new ArrayBuffer(0),headers:{}}
    return {status:200,bytes:pic,headers:{'Content-Type':'image/png'}}
  }
  const preview=await h.preview()
  assert.equal(preview.blocker,'')
  assert.equal(requests.length+h.ctx.keys,0)
  await h.run()
  assert.equal(requests.filter(r=>r.method==='PUT').length,1)
  const req=requests[0]
  assert.equal(req.url,'https://'+account+'.r2.cloudflarestorage.com/my-bucket/blog/'+digest+'.png')
  assert.equal(req.headers['content-type'],'image/png')
  assert.equal(req.headers['x-amz-content-sha256'],digest)
  assert.match(req.headers.Authorization,/\/auto\/s3\/aws4_request/)
  assert.equal(req.body,pic)
  for(const r of requests.slice(1)){
    assert.equal(r.method,'GET');assert.equal(r.url,link);assert.deepEqual(r.headers,{Accept:'image/*'})
  }
  assert.equal(h.ctx.text.split(link).length-1,2)
  assert.equal(h.ctx.text,h.server.remote)
  assert.equal(h.ctx.removed.length,2)
  assert.doesNotMatch(JSON.stringify([h.ctx.text,h.s,h.sv.state,h.server.requests]),/DEMOACCESS|demo-session|demo-secret|cloudflarestorage/)
})

test('a conditional PUT never overwrites, and reuses only an identical publicly readable object',async()=>{
  const p=s3(),digest=await hash(pic),cache=emptyState().cache
  const requests:HttpRequest[]=[]
  let mode='mismatch'
  const http:Http=async req=>{
    requests.push(req)
    if(req.method==='PUT')return asJson({},412)
    if(mode==='private')return asJson({},403)
    return {status:200,bytes:mode==='mismatch'?new Uint8Array([...new Uint8Array(pic),1]).buffer:pic,headers:{'content-type':'image/png'}}
  }
  const send=()=>uploader(http,settings(),p,JSON.stringify({...keys,sessionToken:''}),
    {title:'',slug:'',date:''},cache,async()=>{}).send(image,pic,digest)
  await assert.rejects(send,/不同/)
  mode='private';await assert.rejects(send,/公开读取/)
  assert.deepEqual(cache,{})
  mode='ok'
  assert.equal((await send()).exact,true)
  assert.equal((await send()).exact,true)
  assert.deepEqual(requests.map(r=>r.method),['PUT','GET','PUT','GET','PUT','GET','GET'])
  assert.equal(requests[0].headers['x-amz-security-token'],undefined)
  assert.equal(requests[0].headers['if-none-match'],'*')
  p.bucket='different-bucket'
  await send()
  assert.equal(requests.at(-2)!.method,'PUT')
  assert.ok(requests.at(-1)!.url.startsWith('https://different-bucket.'))
})

test('S3 permission denial and unreadable public images stop the workflow before Git writes',async()=>{
  for(const status of [403,200,412]){
    const h=harness(),p=s3()
    h.s.profiles=[p];h.s.active=p.id
    h.sv.http=async (req,timeout)=>new URL(req.url).host==='api.github.com'?h.server.http(req,timeout):
      req.method==='PUT'?asJson({message:'demo-secret'},status):asJson('access denied',403)
    await assert.rejects(h.run,e=>e instanceof Error && !e.message.includes('demo-secret') && /403|公开读取/.test(e.message))
    assert.equal(h.server.writes,0);assert.equal(h.ctx.text,simple);assert.equal(h.ctx.removed.length,0)
  }
})
