import { base64, bounded, check, csv, decode, effectiveProfile, hash, https, isStorage, json, Problem, sleep, type Http, type HttpProfile, type HttpResponse, type Profile, type Save, type Settings, type State } from './model'
import { bucketRoot, objectUrls, putObject, storageCredentials, validateStorage } from './storage'

export interface Variables { date:string; slug:string; title:string }
export function folderOf(template:string,v:Variables) {
  if(!template.trim())return ''
  const parts=(/^(\d{4})-(\d\d)/.exec(v.date) || /^(\d{4})-(\d\d)/.exec(new Date().toISOString()))!
  const repl:Record<string,string>={year:parts[1],month:parts[2],slug:v.slug||v.title}
  const out=template.replace(/\{\{(year|month|slug)\}\}/g,(_,k)=>repl[k].replace(/[^\p{L}\p{N}_.-]+/gu,'-'))
  check(out.split('/').every(s=>s && s!=='.' && s!=='..' && !/[\\{}:?#\0-\x1f]/.test(s)), '图床目录含无效路径或变量。')
  return out
}
export function endpoint(p:Profile) {
  if(isStorage(p))return bucketRoot(p)
  check(p.endpoint.trim(),'请先在「图床管理」填写上传地址。')
  const u=https(p.endpoint.trim(),true)
  if (p.type==='cf' && !/\/upload\/?$/.test(u.pathname)) u.pathname=u.pathname.replace(/\/$/,'')+'/upload'
  return u
}
export async function bedKey(p:Profile) {
  check(/^[a-z0-9-]+$/.test(p.id),'无效的图床配置 ID。')
  const scope=isStorage(p)?[p.id,p.type,endpoint(p).href,p.region]:[p.id,endpoint(p).origin,p.auth]
  return 'blog-image-'+(await hash(scope.join('\n'))).slice(0,24)
}
const forbidden=/(?:auth|cookie|credential|token|signature|api[._-]?key|secret|password|passwd|^key$)/i
export function fields(input:string) {
  const out:Record<string,string>=Object.create(null)
  for(const row of input.split(/\r?\n/)) {
    if(!row.trim())continue
    const eq=row.indexOf('=')
    check(eq>0,'请按每行 key=value 填写图床参数。')
    const name=row.slice(0,eq).trim(), value=row.slice(eq+1).trim()
    check(/^[\w.-]+$/.test(name) && !forbidden.test(name) && !/^(host|content-type|content-length|__proto__|constructor|prototype)$/i.test(name) && !/[\r\n\0]|(?:gh[pousr]_|github_pat_|imgbed_)[\w-]{8}/i.test(value),'敏感信息请使用图床认证设置，参数名仅允许字母、数字、点、横线和下划线。')
    out[name]=value
  }
  return out
}
export function lookup(value:unknown, key:string):unknown {
  check(/^\$(?:\.[\w-]+|\[\d+\])*$/.test(key),'响应路径仅支持 $.data.url 或 $[0].src 这样的字段与下标。')
  for(const k of key.slice(1).matchAll(/\.([\w-]+)|\[(\d+)\]/g)){
    const prop=k[1]??k[2]
    if(!value||typeof value!=='object'||!Object.hasOwn(value,prop))return undefined
    value=(value as Record<string,unknown>)[prop]
  }
  return value
}

export function validateBed(input:Profile) {
  const p=effectiveProfile(input)
  check(p.enabled,'请启用默认图床或切换到其他图床。')
  if(isStorage(p)){
    validateStorage(p)
    return p
  }
  endpoint(p)
  if(p.base)https(p.base,true)
  fields(p.headers);fields(p.query);fields(p.fields)
  if(p.response==='json') {
    lookup({},p.path)
    if(p.successPath)lookup({},p.successPath)
  }
  check(/^[\w.-]+$/.test(p.field) && !forbidden.test(p.field),'请检查图床文件字段名。')
  check(csv(p.status).length && csv(p.status).every(x=>/^2\d\d$/.test(x)), '请填写成功状态码，例如 200,201。')
  if(p.auth==='key') check(/^[\w-]+$/.test(p.authHeader) && !/^(host|cookie|content-length|content-type)$/i.test(p.authHeader),'请检查 API Key 请求头名称。')
  return p
}
export function imageUrl(p:HttpProfile, data:unknown) {
  let raw:unknown=data
  if (p.response==='json') {
    if (p.successPath) check(String(lookup(data,p.successPath))===p.successValue,'图床返回的业务状态未通过检查。')
    const item=Array.isArray(data)?data[0]:data
    check(!item?.expiresAt,'图床返回了有有效期的图片，请改用永久链接。')
    raw=lookup(data,p.path)
    if(p.type==='cf'){
      if(p.publicUrl && item?.publicUrl)raw=item.publicUrl
      else if(raw==null && p.path==='$[0].src')raw=item?.src
    }
  }
  check(typeof raw==='string' && raw.trim() && !/[\r\n]/.test(raw),'无法从响应中取得图片链接，请检查解析规则。')
  let result:URL
  try { result=new URL(raw.trim(),p.base ? https(p.base,true) : endpoint(p).origin) }
  catch {throw new Problem('图床返回了无效的图片地址。')}
  https(result.href)
  check(!Array.from(result.searchParams.keys()).some(k=>forbidden.test(k)||/^(?:expires?|exp|x-amz-.+|sig|se|x-goog-.+)$/i.test(k)), '图床返回了带凭据或时效参数的链接，请配置永久公开地址。')
  return result.href.replace(/[()'<>[\]|]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())
}
const mime:Record<string,string>={jpg:'jpeg',jpeg:'jpeg',png:'png',webp:'webp',avif:'avif',bmp:'bmp',svg:'svg+xml',gif:'gif'}
export function checkImage(buffer:ArrayBuffer) {
  const b=new Uint8Array(buffer)
  const header=decode(b.subarray(0,1024))
  const ok=(b[0]===137&&header.slice(1,4)==='PNG')||(b[0]===255&&b[1]===216&&b[2]===255)||
    /^GIF8[79]a|^RIFF[\s\S]{4}WEBP|^BM|^....ftypavi[fs]|^\s*(?:<\?xml[^>]+\?>\s*)?<svg[\s>]/i.test(header)
  check(ok,'附件或响应的内容不是支持的图片，请检查文件和图床访问限制。')
}
export async function verify(http:Http,url:string,timeout:number,digest:string) {
  https(url)
  const r=await http({url,method:'GET',headers:{Accept:'image/*'}},timeout)
  const type=Object.entries(r.headers).find(([key])=>key.toLowerCase()==='content-type')?.[1]||''
  check(r.status===200 && /^image\//i.test(type),'图片无法公开读取或返回了非图片内容，已保留原图。')
  checkImage(r.bytes)
  return await hash(r.bytes)===digest
}
async function upload(http:Http,p:HttpProfile,secret:string,folder:string,name:string,media:string,bytes:ArrayBuffer,timeout:number,retries:number) {
  check(!/["\r\n\\]/.test(name),'图片文件名不适合上传。')
  const dest=endpoint(p)
  const headers={...fields(p.headers)}
  const query=fields(p.query)
  const extra=fields(p.fields)
  if(p.type==='cf'){
    Object.assign(query,{returnFormat:'full',serverCompress:String(p.compress),uploadNameType:p.naming})
    if (p.channel) query.uploadChannel=p.channel
    if (p.channelName) query.channelName=p.channelName
    if(folder) query.uploadFolder=folder
  }
  for (const [k,v] of Object.entries(query)) dest.searchParams.set(k,v)
  if(p.auth!=='none'){
    check(secret && !/[\r\n]/.test(secret),'请先在图床设置保存认证信息。')
    if(p.auth==='code') dest.searchParams.set('authCode',secret)
    if(p.auth==='key') headers[p.authHeader]=secret
    if(p.auth==='basic') headers.Authorization='Basic '+base64(new TextEncoder().encode(secret))
    if(p.auth==='bearer') headers.Authorization='Bearer '+secret
  }
  let body:string|ArrayBuffer
  if(p.format==='binary') {
    body=bytes;headers['Content-Type']=media
  } else if(p.format==='json') {
    body=JSON.stringify({...extra,[p.field]:base64(new Uint8Array(bytes))})
    headers['Content-Type']='application/json'
  } else {
    const boundary='----BlogPublisher'+crypto.randomUUID().replaceAll('-','')
    const data:BlobPart[]=[]
    for(const [k,v] of Object.entries(extra)) data.push('--'+boundary+'\r\nContent-Disposition: form-data; name="'+k+'"\r\n\r\n'+v+'\r\n')
    data.push('--'+boundary+'\r\nContent-Disposition: form-data; name="'+p.field+'"; filename="'+name+'"\r\nContent-Type: '+media+'\r\n\r\n',bytes,'\r\n--'+boundary+'--\r\n')
    body=await new Blob(data).arrayBuffer()
    headers['Content-Type']='multipart/form-data; boundary='+boundary
  }
  let r:HttpResponse
  for(let i=0;;i++){
    r=await http({url:dest.href,method:p.method,headers,body},timeout)
    if(r.status!==429 || i>=retries)break
    await sleep(Math.min(8000,800*2**i))
  }
  check(csv(p.status).includes(String(r.status)),'图床上传失败（HTTP '+r.status+'），请检查地址、渠道和认证。')
  const url=imageUrl(p,p.response==='json'?json(r,'图床返回了无效的 JSON。'):decode(r.bytes))
  check(!secret || (!url.includes(secret) && !url.includes(encodeURIComponent(secret))), '图床链接包含认证信息，已阻止写入。')
  return url
}

export interface Uploader {
  send(path:string, bytes:ArrayBuffer, digest:string):Promise<{url:string;exact:boolean}>
}
export function uploader(http:Http, settings:Settings, input:Profile, secret:string, vars:Variables, cache:State['cache'], save:Save):Uploader {
  const p=validateBed(input)
  const keys=isStorage(p)?storageCredentials(secret):null
  check(isStorage(p)||p.auth==='none'||secret,'请先保存图床专用凭据。')
  const folder=folderOf(p.folder,vars)
  const timeout=bounded(settings.timeout,180,5),retries=bounded(settings.retries,5,0)
  const scope=JSON.stringify({...p,folder,name:undefined})
  return {
    async send(path,bytes,digest) {
      checkImage(bytes)
      const name=path.split('/').pop()!,ext=name.split('.').pop()!.toLowerCase()
      check(Object.hasOwn(mime,ext),'图片类型不适合上传。')
      const media='image/'+mime[ext]
      const key=await hash(scope+'\n'+digest)
      if(isStorage(p)){
        const {put,url}=objectUrls(p,folder,digest,ext)
        if(cache[key]!==url)await putObject(http,put,p.region,keys!,media,digest,bytes,timeout,retries)
        let exact=false
        try {exact=await verify(http,url,timeout,digest)}
        catch {throw new Problem('对象已写入或已存在，但无法公开读取图片。请检查公开访问地址及读取权限。')}
        check(exact,'公开图片与原图内容不同。请核对域名、对象路径和 CDN 自动转换设置，已保留原图。')
        if(cache[key]!==url){cache[key]=url;await save()}
        return {url,exact}
      }
      let url=cache[key]
      if(!url){
        url=await upload(http,p,secret,folder,name,media,bytes,timeout,retries)
        cache[key]=url
        await save()
      }
      // On an uncertain response never post the same file again automatically.
      let exact=false
      try { exact=await verify(http,url,timeout,digest) }
      catch { throw new Problem('图片已上传或命中缓存，但公开链接验证失败。请先检查图床访问设置；确认链接失效后可清除缓存重试。') }
      return {url,exact}
    }
  }
}
