import {check, encodePath, hash, hex, https, Problem, sleep, utf8, type Http, type StorageProfile} from './model'

interface Credentials { accessKeyId:string; secretAccessKey:string; sessionToken:string }

// Keep the complete set in a single SecretStorage entry so rotations are atomic.
export function storageCredentials(raw:string|Credentials):Credentials {
  let value:Credentials
  try {value=typeof raw==='string'?JSON.parse(raw):raw}
  catch {throw new Problem('请先保存对象存储的访问密钥。')}
  const {accessKeyId,secretAccessKey,sessionToken=''}=value??{}
  check(typeof accessKeyId==='string' && /^[\w.-]+$/.test(accessKeyId)
    && typeof secretAccessKey==='string' && /^[\x21-\x7e]+$/.test(secretAccessKey)
    && typeof sessionToken==='string' && /^[\x21-\x7e]*$/.test(sessionToken),
    '请检查 Access Key ID、Secret Access Key 和可选的 Session Token。')
  return {accessKeyId,secretAccessKey,sessionToken}
}

function storageEndpoint(p:StorageProfile) {
  let address=p.endpoint.trim()
  if(p.type==='r2'){
    if(/^[a-f0-9]{32}$/i.test(address))address='https://'+address+'.r2.cloudflarestorage.com'
    check(/^https:\/\/[a-f0-9]{32}\.(?:[a-z0-9-]+\.)?r2\.cloudflarestorage\.com\/?$/i.test(address),
      '请填写 32 位 Cloudflare 账户 ID 或 R2 S3 API 的 HTTPS 地址，不含桶名。')
    check(p.region==='auto' && p.pathStyle,'R2 使用 auto 区域和路径式寻址。')
  }else{
    check(/^[a-z0-9][a-z0-9-]{0,62}$/.test(p.region),'请检查 S3 区域，例如 us-east-1。')
    if(!address)address='https://s3.'+p.region+'.amazonaws.com'+(p.region.startsWith('cn-')?'.cn':'')
  }
  const url=https(address,true)
  check(/^https:\/\/[^/\\\s]+\/?$/i.test(address),'存储接口只填写 HTTPS 域名和可选端口，桶名与目录单独填。')
  return url
}

export function bucketRoot(p:StorageProfile) {
  const url=storageEndpoint(p)
  check(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(p.bucket) && !/\.\.|^\d+(\.\d+){3}$/.test(p.bucket)
    && (p.type!=='r2'||!p.bucket.includes('.')),'请检查存储桶名称，勿包含路径或域名。')
  if(p.pathStyle)url.pathname='/'+p.bucket+'/'
  else {
    check(!/^\d+\.\d+\.\d+\.\d+$|^\[/.test(url.hostname),'使用 IP 地址时请开启路径式寻址。')
    url.hostname=p.bucket+'.'+url.hostname
  }
  return url
}

const escapePath=(path:string)=>path.replace(/[!'()*[\]|]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())
function publicRoot(p:StorageProfile,root:URL) {
  check(p.type!=='r2'||p.base.trim(),'请填写 R2 公开访问地址，例如绑定到桶的自定义域名。')
  if(!p.base)return root.href
  const base=https(p.base,true)
  check(p.type!=='r2'||!base.hostname.endsWith('.r2.cloudflarestorage.com'),'R2 的 S3 API 地址不能作为公开访问地址。')
  return base.origin+escapePath(base.pathname.replace(/\/+$/,''))+'/'
}

export function validateStorage(p:StorageProfile) {
  publicRoot(p,bucketRoot(p))
}

// Encode each segment once, retaining the slash separators in the canonical S3 path.
export function objectUrls(p:StorageProfile,folder:string,digest:string,ext:string) {
  check(/^[a-f0-9]{64}$/.test(digest) && /^[a-z0-9]+$/.test(ext),'图片哈希或扩展名无效。')
  const key=(folder?folder+'/':'')+digest+'.'+ext
  check(utf8(key).length<=1024,'对象路径超过 1024 字节，请缩短上传目录。')
  const root=bucketRoot(p), path=escapePath(encodePath(key))
  return {put:new URL(root.href+path),url:publicRoot(p,root)+path}
}

async function hmac(key:ArrayBuffer,value:string) {
  const cryptoKey=await crypto.subtle.importKey('raw',key,{name:'HMAC',hash:'SHA-256'},false,['sign'])
  return crypto.subtle.sign('HMAC',cryptoKey,utf8(value))
}

// SigV4 for a single S3 PutObject with no query string. The HTTP client supplies Host.
export async function signedHeaders(put:URL,region:string,keys:Credentials,media:string,digest:string,now=new Date()) {
  const time=now.toISOString().replace(/[-:]|\.\d{3}/g,''), day=time.slice(0,8)
  const headers:Record<string,string>={
    'content-type':media,'if-none-match':'*','x-amz-content-sha256':digest,'x-amz-date':time
  }
  if(keys.sessionToken)headers['x-amz-security-token']=keys.sessionToken
  const signed:Record<string,string>={...headers,host:put.host}
  const names=Object.keys(signed).sort(), list=names.join(';')
  const canonical=names.map(k=>k+':'+signed[k]+'\n').join('')
  const request=['PUT',put.pathname,'',canonical,list,digest].join('\n')
  const scope=[day,region,'s3','aws4_request']
  const toSign=['AWS4-HMAC-SHA256',time,scope.join('/'),await hash(request)].join('\n')
  let key=utf8('AWS4'+keys.secretAccessKey).buffer
  for(const part of scope)key=await hmac(key,part)
  headers.Authorization='AWS4-HMAC-SHA256 Credential='+keys.accessKeyId+'/'+scope.join('/')+
    ', SignedHeaders='+list+', Signature='+hex(await hmac(key,toSign))
  return headers
}

export async function putObject(http:Http,put:URL,region:string,keys:Credentials,media:string,
  digest:string,bytes:ArrayBuffer,timeout:number,retries:number) {
  for(let i=0;;i++){
    const headers=await signedHeaders(put,region,keys,media,digest)
    const {status}=await http({method:'PUT',url:put.href,headers,body:bytes},timeout)
    // A pre-existing object is only reused after the caller checks the public bytes.
    if([200,201,204,412].includes(status))return
    if((status===429||status===503)&&i<retries){
      await sleep(Math.min(8000,800*2**i))
      continue
    }
    throw new Problem('对象存储上传失败（HTTP '+status+'），请检查接口、区域、桶名、写入权限、密钥与系统时间。')
  }
}
