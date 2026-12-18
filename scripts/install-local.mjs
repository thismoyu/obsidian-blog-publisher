import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const [vault, ...extra] = process.argv.slice(2)
if (!vault || extra.length) throw new Error('用法为 npm run install:local -- <Obsidian 笔记库路径>')

const config = resolve(vault, '.obsidian')
if (!existsSync(config) || !lstatSync(config).isDirectory()) {
  throw new Error('请指定包含 .obsidian 目录的笔记库根目录。')
}
const plugins = join(config, 'plugins')
const target = join(plugins, 'blog-publisher')
for (const dir of [plugins, target]) {
  if (!existsSync(dir)) mkdirSync(dir)
  if (!lstatSync(dir).isDirectory()) throw new Error('请检查插件目录 ' + dir)
}

// Stage on the destination filesystem so each rename replaces a complete file.
const files = ['styles.css', 'THIRD-PARTY-LICENSES.txt', 'main.js', 'manifest.json']
const temp = mkdtempSync(join(target, '.install-'))
try {
  for (const file of files) copyFileSync(join(root, file), join(temp, file))
  const ignore = join(target, '.gitignore')
  if (!existsSync(ignore)) writeFileSync(ignore, 'github-token.json\nstate*.json\n', { flag: 'wx' })
  for (const file of files) renameSync(join(temp, file), join(target, file))
} finally {
  rmSync(temp, { recursive: true, force: true })
}
console.log('Blog Publisher 已安装到 ' + target + '。请在 Obsidian 里重新加载插件。')
