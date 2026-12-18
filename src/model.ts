export class Problem extends Error {}
export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Problem(message)
}
export function describe(e: unknown) {
  return e instanceof Problem ? e.message : '操作未完成。请检查文件、网络及配置，重试前先核对远程状态。'
}

interface BaseProfile {
  id: string
  name: string
  enabled: boolean
  endpoint: string
  base: string
  folder: string
}
export interface StorageProfile extends BaseProfile {
  type: 'r2' | 's3'
  bucket: string
  region: string
  pathStyle: boolean
}
export interface HttpProfile extends BaseProfile {
  type: 'cf' | 'http'
  auth: 'none' | 'bearer' | 'basic' | 'key' | 'code'
  authHeader: string
  method: 'POST' | 'PUT'
  format: 'multipart' | 'json' | 'binary'
  field: string
  headers: string
  query: string
  fields: string
  response: 'json' | 'text'
  path: string
  status: string
  successPath: string
  successValue: string
  channel: string
  channelName: string
  naming: string
  publicUrl: boolean
  compress: boolean
}

export type Profile = HttpProfile | StorageProfile
export function isStorage(p:Profile):p is StorageProfile { return p.type==='r2' || p.type==='s3' }
export const profileNames = {cf:'CloudFlare-ImgBed',http:'通用 HTTP',r2:'Cloudflare R2',s3:'S3 兼容存储'}
export function profile(type: HttpProfile['type'], id?: string): HttpProfile
export function profile(type: StorageProfile['type'], id?: string): StorageProfile
export function profile(type: Profile['type'], id?: string): Profile
export function profile(type: Profile['type'], id: string = crypto.randomUUID()): Profile {
  const name=profileNames[type]
  if(type==='r2'||type==='s3')return {
    id,type,name,enabled:true,endpoint:'',bucket:'',base:'',folder:'blog',
    region:type==='r2'?'auto':'us-east-1',pathStyle:type==='r2'
  }
  return {
    id, type, name, enabled: true,
    endpoint: '', auth: 'none', authHeader: 'X-API-Key', method: 'POST',
    format: 'multipart', field: 'file', headers: '', query: '', fields: '',
    response: 'json', path: type === 'cf' ? '$[0].src' : '$.data.url',
    base: '', status: '200,201', successPath: '', successValue: 'true',
    channel: '', channelName: '', folder: '', naming: 'default', publicUrl: false, compress: false
  }
}

export function telegramChannel(p:HttpProfile) {
  return p.type==='cf' && (!p.channel || p.channel==='telegram')
}

// Keep the same key order and defaults as earlier versions for existing upload caches.
// Hidden inputs can stay in the editor when changing formats without affecting a request.
export function effectiveProfile(p:Profile):Profile {
  if(isStorage(p))return p
  const d=profile(p.type,p.id), out={...p}
  if(p.type==='http'){
    out.channel=d.channel
    out.channelName=d.channelName
    out.folder=d.folder
    out.naming=d.naming
    out.publicUrl=d.publicUrl
  }
  if(!telegramChannel(p))out.compress=false
  if(p.auth!=='key')out.authHeader=d.authHeader
  if(p.format==='binary'){
    out.field=d.field
    out.fields=d.fields
  }
  if(p.response==='text'){
    out.path=d.path
    out.successPath=d.successPath
    out.publicUrl=false
  }
  if(!out.successPath)out.successValue=d.successValue
  return out
}

// Store overrides only. The loader restores the built-in template before applying them.
export function storedProfile(p:Profile) {
  const template=profile(p.type,p.id)
  return Object.fromEntries(Object.entries(p).filter(([key,value])=>
    key==='id'||key==='type'||key==='name'||value!==Reflect.get(template,key)))
}

export const defaults = {
  owner: '', repo: '', branch: 'main', folder: 'content/posts', message: 'publish: {{title}}',
  viaPR: true, workflow: '', oneClick: false,
  publishKey: 'publish', draftKey: 'draft', removeKeys: '', button: true, menus: true,
  attachment: 'Attachment', extensions: 'png,jpg,jpeg,webp,gif,avif,bmp,svg',
  imageKeys: 'cover,thumbnail', cleanup: true, parallel: 3, timeout: 30, retries: 3,
  active: 'default', profiles: [profile('cf', 'default')] as Profile[]
}
export type Settings = typeof defaults
export interface Asset { path: string; hash: string; url: string; exact: boolean }
export interface Job {
  source: string
  target: string
  initial: string
  after: string
  wanted: string
  assets: Asset[]
  base: string
  old: string
  branch?: string
  pr?: number
  commit?: string
  step: string
  updated: number
  pending: boolean
}
export interface State {
  cache: Record<string, string>
  jobs: Record<string, Job>
  history: Record<string, { blob: string; source: string; after: string }>
}
export function emptyState(): State { return { cache: {}, jobs: {}, history: {} } }
export type Save = () => Promise<void>
export interface HttpRequest {
  url: string
  method: 'GET' | 'POST' | 'PUT'
  headers: Record<string, string>
  body?: string | ArrayBuffer
}
export interface HttpResponse { status: number; bytes: ArrayBuffer; headers: Record<string, string> }
export type Http = (request: HttpRequest, seconds: number) => Promise<HttpResponse>

export const utf8 = (s: string) => new TextEncoder().encode(s)
export const decode = (b: ArrayBuffer | Uint8Array) => new TextDecoder('utf-8',{ignoreBOM:true}).decode(b)
export const csv = (s: string) => s.split(/[,，\n]/).map(t => t.trim()).filter(Boolean)
export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
export const encodePath = (s: string) => s.split('/').map(encodeURIComponent).join('/')
export const bounded = (n: number, max: number, min = 1) => Math.max(min, Math.min(max, Math.floor(Number(n) || 0)))
export const hex = (bytes:ArrayBuffer) => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2,'0')).join('')
export async function hash(input: string | ArrayBuffer) {
  const data = typeof input === 'string' ? utf8(input) : input
  return hex(await crypto.subtle.digest('SHA-256', data))
}
export function https(raw:string, site=false) {
  let u:URL
  try { u=new URL(raw) } catch { throw new Problem('请检查图床 HTTPS 地址。') }
  check(u.protocol==='https:' && !u.username && !u.password && !raw.includes('#'), '图床地址必须为无凭据的 HTTPS 地址。')
  if(site)check(!raw.includes('?'),'图床地址不能包含查询参数。')
  return u
}
export function base64(bytes: Uint8Array) {
  const parts: string[] = []
  for (let i=0; i<bytes.length; i+=16384) parts.push(String.fromCharCode(...bytes.subarray(i,i+16384)))
  return btoa(parts.join(''))
}
export function from64(s: string) {
  return decode(Uint8Array.from(atob(s.replace(/\s/g,'')), c=>c.charCodeAt(0)))
}
export function json(response: HttpResponse, error: string) {
  try { return JSON.parse(decode(response.bytes)) }
  catch { throw new Problem(error) }
}
export function validPath(path: string) {
  return !!path && !/[\\\0-\x1f]/.test(path) && path.split('/').every(p => !!p && p!=='.' && p!=='..')
}
export function sameNoteTarget(s: Settings, path: string) {
  const folder = s.folder.trim().replace(/^\/+|\/+$/g,'')
  const out = [folder, path.split('/').pop()!].filter(Boolean).join('/')
  check(validPath(out) && !/^(?:\.git|\.github)(?:\/|$)/i.test(out) && /\.md$/i.test(out), '发布路径应为仓库内的 Markdown 文件。')
  return out
}
export function targetKey(s: Settings, target: string) {
  return s.owner + '/' + s.repo + '@' + s.branch + ':' + target
}
export function validateGit(s: Settings) {
  check(/^[\w-]+$/.test(s.owner) && /^[\w.-]+$/.test(s.repo) && !/^\.+$/.test(s.repo), '请填写 GitHub 用户名和仓库名。')
  check(validPath(s.branch) && !/[\s~^:?*[\]]|\.\.|@\{|\.lock$|\.$/.test(s.branch), '请检查目标分支名称。')
  check(s.publishKey.trim() && s.draftKey.trim() && s.publishKey !== s.draftKey, '发布与草稿字段必须不同且不能为空。')
}
export function checkedGitToken(value:unknown) {
  check(typeof value==='string' && /^[\w.-]+$/.test(value.trim()), '请在 Blog Publisher 设置中填写有效的 GitHub Token。')
  return value.trim()
}
