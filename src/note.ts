import { parser } from '@lezer/markdown'
import { isMap, isScalar, parseDocument, stringify } from 'yaml'
import { check, csv, Problem, type Settings, validPath } from './model'

type Edit = { start: number; end: number; path: string; format: (url: string) => string }
export interface Parsed {
  title: string
  slug: string
  date: string
  paths: string[]
  edits: Edit[]
  remoteCount: number
  warnings: string[]
  omissions: string[]
}
export type Resolve = (link: string) => string | null

export function decodeLink(s: string) {
  try { return decodeURIComponent(s) } catch { return s }
}
export function resolveFile(link: string, note: string, files: Set<string>, fallback: Resolve) {
  const parts = note.split('/').slice(0,-1)
  for (const seg of link.split('/')) {
    if (seg === '..') {
      check(parts.length, '图片路径越出了笔记库。')
      parts.pop()
    } else if (seg && seg!=='.') parts.push(seg)
  }
  const relative = parts.join('/')
  if (/^\.\.?\//.test(link)) return files.has(relative) ? relative : null
  const key = link.replace(/^\/+/,'')
  if (link.startsWith('/')) return files.has(key) ? key : null
  if (key.includes('/') && files.has(key)) {
    check(!files.has(relative) || key===relative, '发现同名的相对路径与库内路径，请明确图片路径。')
    return key
  }
  const matches = Array.from(files).filter(p => p===key || p.endsWith('/'+key))
  check(matches.length < 2, '存在同名图片，请使用完整的附件路径。')
  return matches[0] ?? fallback(link)
}
const frontRE = /^(\uFEFF?---[ \t]*\r?\n)([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m
function splitFront(text: string) {
  const m = frontRE.exec(text)
  check(m && m.index===0, '请在笔记开头添加 YAML 属性并允许发布。')
  const doc = parseDocument(m[2], {prettyErrors: false})
  check(!doc.errors.length && isMap(doc.contents), '笔记属性有语法错误或重复键，无法发布。')
  return { doc, map: doc.contents, start: m[1].length, offset: m[0].length }
}

// Keep existing YAML (including comments and quoting) and the entire body intact.
export function prepareDraft(text: string, fields: { title: string; date: string; slug: string },
  {publishKey, draftKey}: Pick<Settings,'publishKey'|'draftKey'>) {
  const fixed = {...fields, tags: [], categories: ['技术'], summary: ''}
  const keys = [publishKey, draftKey]
  check(publishKey !== draftKey && keys.every(k => k && k.trim() === k && !/[\r\n]/.test(k) &&
    !Object.hasOwn(fixed,k) && !['type','status'].includes(k)), '请检查发布许可字段和草稿字段，避免与笔记属性重名。')

  const match = frontRE.exec(text)
  const header = match?.index === 0 ? match : null
  check(header || !/^\uFEFF?[ \t]*---[ \t]*(?:\r?\n|$)/.test(text), '请先检查笔记开头的 YAML 分隔线。')
  let yaml = header?.[2] ?? ''
  const doc = parseDocument(yaml, {prettyErrors: false})
  check(!doc.errors.length && (!doc.contents || isMap(doc.contents)), '请先检查笔记的 YAML 属性和重复键。')
  check(doc.get('type') !== 'map', '知识地图无需转为博客草稿。')
  check(doc.get(publishKey) !== true, '已勾选 '+publishKey+'，保留原有发布设置。')
  for (const key of keys) {
    check(!doc.has(key) || typeof doc.get(key) === 'boolean', '请先将 '+key+' 设为布尔值 true 或 false。')
  }

  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const draft = doc.get(draftKey, true)
  if (isScalar(draft) && draft.value === false) {
    check(draft.range && !draft.anchor, '请先检查草稿字段的格式。')
    yaml = yaml.slice(0,draft.range[0]) + 'true' + yaml.slice(draft.range[1])
  }
  const defaults = {...fixed, [draftKey]: true, [publishKey]: false}
  const missing = Object.entries(defaults).filter(([key]) => !doc.has(key))
  if (missing.length) {
    yaml += stringify(Object.fromEntries(missing), {lineWidth: 0}).replace(/\n/g,eol)
  }
  const result = parseDocument(yaml, {prettyErrors: false})
  check(!result.errors.length && result.get(draftKey) === true && result.get(publishKey) === false &&
    missing.every(([key]) => result.has(key)), '无法安全补充草稿属性，请检查 YAML 格式。')
  if (!header) return '---'+eol+yaml+'---'+eol+text
  const start = header[1].length
  return text.slice(0,start) + yaml + text.slice(start + header[2].length)
}

// Keep source offsets intact even across code fences and multiline Obsidian comments.
function maskComments(body: string) {
  const excluded: [number,number][] = []
  parser.parse(body).iterate({ enter(n) {
    if (['InlineCode','CodeBlock','FencedCode','Comment','CommentBlock','URL'].includes(n.name)) {
      excluded.push([n.from,n.to]); return false
    }
  } })
  let i=0, pos=0, masked=''
  while (pos<body.length) {
    const open = body.indexOf('%%',pos)
    if (open<0) break
    while(i<excluded.length && excluded[i][1]<=open) i++
    if ((excluded[i] && excluded[i][0]<=open) || body[open-1]==='\\') {
      const end=excluded[i]?.[0]<=open ? excluded[i][1] : open+2
      masked+=body.slice(pos,end); pos=end; continue
    }
    const end=body.indexOf('%%',open+2)
    check(end>=0,'存在未闭合的 %% 注释，请检查笔记。')
    masked+=body.slice(pos,open)+body.slice(open,end+2).replace(/[^\n\r]/g,' ')
    pos=end+2
  }
  return masked+body.slice(pos)
}

export function parseNote(text: string, note: string, settings: Settings, resolve: Resolve): Parsed {
  const {doc,map,start,offset} = splitFront(text)
  check(doc.get(settings.publishKey)===true, '请把笔记属性 '+settings.publishKey+' 设为 true 后再发布。')
  check(!doc.has(settings.draftKey) || doc.get(settings.draftKey)===false, '笔记仍是草稿，请把 '+settings.draftKey+' 设为 false。')
  const scalar = (key:string) => {
    const v=doc.get(key)
    return typeof v==='string'||typeof v==='number' ? String(v) : ''
  }
  const title=scalar('title') || note.split('/').pop()!.slice(0,-3)
  const omissions=csv(settings.removeKeys).filter(k=>doc.has(k))
  const edits:Edit[]=[]
  const warnings:string[]=[]
  const folder=settings.attachment.replace(/^\/+|\/+$/g,'')
  const exts=new Set(csv(settings.extensions.toLowerCase()).map(s=>s.replace(/^\./,'')))
  const body=text.slice(offset)
  const masked=maskComments(body)
  let remoteCount=0
  const where=(pos:number)=>'第 '+text.slice(0,pos).split('\n').length+' 行'
  function add(raw:string,from:number,to:number,format:Edit['format']) {
    if (/^(?:https?:)?\/\//i.test(raw)) { remoteCount++; return }
    if (/^data:image\//i.test(raw)) { warnings.push(where(from)+'为内嵌图片，原样发布。'); return }
    const path=decodeLink(raw.replace(/\\([\\()[\] ])/g,'$1')).trim()
    check(path && !/^[\w-]+:|[\r\n]/.test(path), where(from)+'图片地址无效。')
    let resolved: string|null
    try { resolved=resolve(path) } catch(e) {
      throw new Problem(where(from)+(e instanceof Problem ? e.message : '图片路径无法解析。'))
    }
    check(resolved,where(from)+'无法定位附件，请检查文件名或路径。')
    check(folder && validPath(resolved) && resolved.startsWith(folder+'/'),where(from)+'的图片位于允许的附件目录之外。')
    check(exts.has(resolved.split('.').pop()!.toLowerCase()),where(from)+'包含暂不支持的附件类型。')
    edits.push({start:from,end:to,path:resolved,format})
  }

  for(const key of csv(settings.imageKeys)) {
    const node:unknown=map.get(key,true)
    if (!node || (isScalar(node) && (node.value==null || node.value===''))) continue
    check(isScalar(node) && typeof node.value==='string' && node.range && !node.anchor && !node.type?.startsWith('BLOCK'),key+' 需要使用单行图片路径。')
    const link=node.value.trim().replace(/^!?\[\[([^|\]]+)(?:\|[^\]]*)?\]\]$/,'$1')
    if (!link) continue
    check(!omissions.includes(key) || /^(?:https?:)?\/\//i.test(link),key+' 被设为从远程移除，请先检查封面设置。')
    add(link,start+node.range[0],start+node.range[1],url=>JSON.stringify(url))
  }

  parser.parse(masked).iterate({enter(n){
    const raw=body.slice(n.from,n.to)
    const pos=offset+n.from
    if (n.name==='FencedCode') {
      if (/^[~`]{3,}\s*dataview/i.test(raw)) warnings.push(where(pos)+'的 Dataview 代码只按原文发布。')
      return false
    }
    if (['CodeBlock','InlineCode','Comment','CommentBlock'].includes(n.name)) return false
    if (n.name==='HTMLTag'||n.name==='HTMLBlock') {
      for(const m of raw.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']?([^\s"'<>]+)/ig)) {
        check(/^(?:https?:)?\/\//i.test(m[1]),where(pos)+'的本地 HTML 图片请改用 Markdown 语法。')
        remoteCount++
      }
      return false
    }
    if(n.name!=='Image') return
    const url=n.node.getChild('URL')
    if(url) {
      const dest=body.slice(url.from,url.to)
      const angle=dest.startsWith('<') && dest.endsWith('>')
      const trim=angle?1:0
      add(angle?dest.slice(1,-1):dest,offset+url.from+trim,offset+url.to-trim,s=>s)
      return false
    }
    const wiki=raw.match(/^!\[\[([^|\]\n]+?)(?:\\?\|([^\]\n]*))?\]\]$/)
    if(wiki) {
      const label=(wiki[2]||'').replace(/\\\|/g,'|').replace(/[[\]]/g,'\\$&')
      add(wiki[1],pos,pos+raw.length,url=>'!['+label+']('+url+')')
      return false
    }
    // Obsidian also accepts unescaped spaces in an inline destination.
    const tail=body.slice(n.to).match(/^\(([^()\r\n]+)\)/)
    if (tail) {
      const match=tail[1].match(/^\s*(.+?)(?:\s+["'][^"']*["'])?\s*$/)
      check(match,where(pos)+'的图片路径格式无效。')
      const index=offset+n.to+1+tail[1].indexOf(match[1])
      add(match[1],index,index+match[1].length,s=>s)
    } else {
      throw new Problem(where(pos)+'的图片或嵌入语法无法安全转换，请使用行内 Markdown 图片链接。')
    }
    return false
  }})
  if(masked!==body) warnings.push('文中有 %% 注释，发布副本会移除注释，本地保留。')
  edits.sort((a,b)=>b.start-a.start)
  for(let i=1;i<edits.length;i++) check(edits[i].end<=edits[i-1].start,'图片引用重叠，请检查格式。')
  return {title,slug:scalar('slug'),date:scalar('date'),paths:[...new Set(edits.map(e=>e.path))],edits,remoteCount,warnings,omissions}
}

export function render(text: string, parsed: Parsed, urls: Map<string,string>) {
  let local=text
  for(const e of parsed.edits) {
    const url=urls.get(e.path)
    check(url,'存在未完成的图片上传，已停止发布。')
    local=local.slice(0,e.start)+e.format(url)+local.slice(e.end)
  }
  const {doc,offset,start}=splitFront(local)
  let head=local.slice(0,offset)
  if(parsed.omissions.length){
    for(const key of parsed.omissions) doc.delete(key)
    const nl=local.includes('\r\n')?'\r\n':'\n'
    head=local.slice(0,start)+doc.toString().trimEnd().replace(/\r?\n/g,nl)+nl+'---'+nl
  }
  return {local,remote:head+maskComments(local.slice(offset))}
}

// Conservatively keep the image if another document still mentions its file name.
export function mentions(text:string, names:Map<string,string>, used:Set<string>) {
  const plain=decodeLink(text.replace(/\\([()[\] #_!])/g,'$1')).normalize().toLowerCase()
  for (const [path,name] of names) if(plain.includes(name)) used.add(path)
}
