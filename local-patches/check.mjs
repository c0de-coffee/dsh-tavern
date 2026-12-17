// 云端打完补丁后的检查：改过的文件语法正确、开局表单脚本补丁真的起作用、更新地址已经指向我们的仓库。
// 用法：node local-patches/check.mjs <仓库根目录>
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(process.argv[2] || '.')
const fail = message => { console.error('检查失败：' + message); process.exit(1) }

for (const file of ['tavern-plugin/lib/client.js', 'tavern-plugin/lib/application-updater.js', 'bin/launcher-environment.mjs', 'bin/application-update.mjs',
  'tavern-plugin/lib/domain/opening-setup.js', 'tavern-plugin/lib/domain/card-opening-previews.js', 'tavern-plugin/lib/domain/card-opening-runtime.js',
  'tavern-plugin/lib/domain/mvu-background-settlement.js', 'tavern-plugin/lib/domain/tavern-runtime-assets.js', 'tavern-plugin/lib/domain/full-prompt-template-assets.js']) {
  try { execFileSync(process.execPath, ['--check', path.join(root, file)], { stdio: 'pipe' }) } catch (error) { fail(file + ' 语法错误\n' + error.stderr) }
}

const { compileOpeningTemplate } = await import(pathToFileURL(path.join(root, 'tavern-plugin/lib/domain/opening-setup.js')).href)
const spec = { template: '<p>x</p><script>window.ok = 1</script>' }
const scripted = compileOpeningTemplate(spec, { scripts: true }), plain = compileOpeningTemplate(spec)
if (!scripted.includes('<script>window.ok = 1</script>') || !scripted.includes("script-src 'unsafe-inline'")) fail('信任模式下开局表单脚本没有保留')
if (plain.includes('<script') || !plain.includes("script-src 'none'")) fail('非信任模式下开局表单脚本没有删掉')

const client = readFileSync(path.join(root, 'tavern-plugin/lib/client.js'), 'utf8')
for (const needle of ['function dshOpeningBridge(', 'setup.scripted?"allow-scripts allow-same-origin"', 'dshOpeningBridge(doc,fields,latest)', 'dshOpeningNotify(mounted.doc)', 'control,setValue,busy'])
  if (!client.includes(needle)) fail('client.js 缺少 ' + needle)

const updater = readFileSync(path.join(root, 'tavern-plugin/lib/application-updater.js'), 'utf8')
if (/(?:jsdelivr\.net\/gh|githubusercontent\.com|api\.github\.com\/repos)\/flizzywine\/dsh-tavern/.test(updater.replace(/\/\/.*$/gm, ''))) fail('更新检查还指向上游')
console.log('检查通过')
