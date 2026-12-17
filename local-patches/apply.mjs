// 我们对 DSHT（dsh-tavern，上游 flizzywine/dsh-tavern）的修改，以「补丁」形式保存：每项都是「找到上游某段代码 → 换成我们的版本」。
//
// 用法：
// - GitHub 上（主要用法）：仓库 c0de-coffee/dsh-tavern 的工作流 follow-upstream.yml 每 3 小时检查上游，
//   上游有新提交就取最新上游、运行 `node local-patches/apply.mjs . --ci` 打上全部补丁、检查，
//   通过后强推到我们的 main，再发布我们自己的更新包（runtime-archive-main）。本机 DSHT 的更新地址指向我们的仓库，
//   所以本机更新下来的就是已经带着修改的版本，本机不用再打补丁。
//   有补丁打不上或发布失败：不发布（本机停在上一个能用的版本），并在仓库开 issue @ 仓库主人（GitHub 会发邮件）。
// - 本机手动（备用）：`重新打补丁.cmd`，对 G:\DSH-Tavern\app 打补丁，打完重启 DSH 本体。打不上会弹窗。
//
// 每个补丁按标记判断是否已打过，可以重复运行；一个补丁里的几处改动要么全打上，要么都不打。
// optional 的补丁只在文件存在时才打（例如前端源码 src/ 和 .github/，本机安装目录里没有）。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, appendFileSync, copyFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_APP = 'G:/DSH-Tavern/app'
const FORK = 'c0de-coffee/dsh-tavern'

// ── 开局表单（游戏准备）运行卡片脚本 ─────────────────────────────────────────────
// 上游的开局表单模板在只读沙箱里显示、脚本全部删掉。这里改成：「信任人物卡」打开时，模板里的 <script> 保留，
// iframe 允许脚本，并在 iframe 里放一个 window.dshOpening 桥：
//   dshOpening.fields / values / shown / busy   只读
//   dshOpening.set(key, value)                  写字段值（和玩家在 DSHT 控件里填写一样）
//   dshOpening.start()                          开局（走 DSHT 自己的开局流程和校验）
//   事件 dsh-opening-ready（桥装好）、dsh-opening-change（值或状态变了）
// 「信任人物卡」关闭、或补丁没打上时，一切照旧：脚本被删、桥不存在，卡片应自己回退到 <dsh-field> 版本。
const OPENING_BRIDGE = `/* local patch: opening scripts */
function dshOpeningBridge(doc, fields, latest) {
  const win = doc && doc.defaultView
  if (!win) return
  win.dshOpening = Object.freeze({
    fields: JSON.parse(JSON.stringify(latest.current.setup.fields || [])),
    get values() { return JSON.parse(JSON.stringify(latest.current.values || {})) },
    get shown() { return Array.from(latest.current.shown || []) },
    get busy() { return latest.current.busy === true },
    set(key, value) { if (!fields.has(key)) throw new Error('没有这个开局字段：' + key); latest.current.setValue(key, value) },
    start() { latest.current.onStart() }
  })
  win.dispatchEvent(new win.Event('dsh-opening-ready'))
}
function dshOpeningNotify(doc) { const win = doc && doc.defaultView; if (win) win.dispatchEvent(new win.Event('dsh-opening-change')) }
`
const SCRIPTED_SANDBOX = '"allow-scripts allow-same-origin"'

const PATCHES = [
  {
    name: '游戏准备窗口加宽（样式文件）',
    file: 'tavern-plugin/lib/client-assets/tavern.css',
    marker: '/* local patch: opening width */',
    apply: text => text.replace(/\s*$/, '\n') + '/* local patch: opening width */\n'
      + '@media (min-width: 641px) { .dsh-tavern-card-picker:has(.dsh-opening-setup) { width: min(970px, calc(100vw - 48px)); } }\n',
  },
  {
    name: '游戏准备窗口加宽（client.js 内嵌样式）',
    file: 'tavern-plugin/lib/client.js',
    marker: '.dsh-tavern-card-picker:has(.dsh-opening-setup){width',
    apply: text => replaceOnce(text, /\.dsh-tavern-card-picker:has\(\.dsh-tavern-greeting-preview\)\{display:flex[^}]*\}/,
      found => found + '@media(min-width:641px){.dsh-tavern-card-picker:has(.dsh-opening-setup){width:min(970px,calc(100vw - 48px))}}'),
  },
  {
    name: '后台变量结算：value 里多包一层引号的文本去掉引号',
    file: 'tavern-plugin/lib/domain/mvu-background-settlement.js',
    marker: 'local patch: a model that writes value instead of valueJson',
    apply: text => replaceOnce(text, /^([ \t]*)value = operation\.value\r?\n/m, (found, indent) => found
      + indent + '// local patch: a model that writes value instead of valueJson sometimes still JSON-encodes text ("\\"城市街道\\""); drop that one layer.\n'
      + indent + 'if (typeof value === \'string\' && /^\\s*"[\\s\\S]*"\\s*$/.test(value)) { try { const inner = JSON.parse(value); if (typeof inner === \'string\') value = inner } catch {} }\n'),
  },
  {
    name: '开局表单脚本：模板编译保留脚本（服务端）',
    file: 'tavern-plugin/lib/domain/opening-setup.js',
    marker: 'local patch: opening scripts',
    apply: text => chain(text,
      t => replaceLiteral(t, "export function compileOpeningTemplate(spec, { userName = '你', charName = '' } = {}) {",
        "export function compileOpeningTemplate(spec, { userName = '你', charName = '', scripts = false } = {}) {\n"
        + "  // local patch: opening scripts. With 信任人物卡 on, the card's <script> blocks are kept (moved to the end of <body>)\n"
        + "  // and the CSP allows inline script; the client then gives the frame allow-scripts and the dshOpening bridge.\n"
        + "  const keptScripts = []\n"
        + "  if (scripts && typeof spec.template === 'string') spec = { ...spec, template: spec.template.replace(/<script\\b[^>]*>([\\s\\S]*?)<\\/script\\s*>/gi, (all, code) => { keptScripts.push(code.replace(/<\\/script/gi, '<\\\\/script')); return '' }) }"),
      t => replaceLiteral(t, `content="' + OPENING_TEMPLATE_CSP + '">'`,
        `content="' + (keptScripts.length ? OPENING_TEMPLATE_CSP.replace("script-src 'none'", "script-src 'unsafe-inline'") : OPENING_TEMPLATE_CSP) + '">'`),
      t => replaceLiteral(t, `+ '</head><body class="dsh-opening-template">' + html + '</body></html>'`,
        `+ '</head><body class="dsh-opening-template">' + html + keptScripts.map(code => '<script>' + code + '</script>').join('') + '</body></html>'`)),
  },
  {
    name: '开局表单脚本：按「信任人物卡」决定是否保留脚本（预览投影）',
    file: 'tavern-plugin/lib/domain/card-opening-previews.js',
    marker: 'local patch: opening scripts',
    apply: text => chain(text,
      t => replaceLiteral(t, 'function projectOpeningSetup(spec, { userName, charName, personaName }) {',
        'function projectOpeningSetup(spec, { userName, charName, personaName, trustedCardMode }) {\n'
        + '  // local patch: opening scripts — keep the template\'s scripts only for a trusted card (信任人物卡).\n'
        + "  const scripted = trustedCardMode === true && /<script\\b/i.test(typeof spec.template === 'string' ? spec.template : '')"),
      t => replaceLiteral(t, 'template: compileOpeningTemplate(spec, { userName, charName }) }',
        'template: compileOpeningTemplate(spec, { userName, charName, scripts: scripted }), ...(scripted ? { scripted: true } : {}) }'),
      t => replaceLiteral(t, 'personaName: input.personaName })', 'personaName: input.personaName, trustedCardMode: input.trustedCardMode })')),
  },
  {
    name: '开局表单脚本：把「信任人物卡」设置传给预览投影',
    file: 'tavern-plugin/lib/domain/card-opening-runtime.js',
    marker: 'local patch: opening scripts',
    apply: text => replaceOnce(text, /^([ \t]*)personaName: playerPersona\?\.name,\r?\n/m, (found, indent) =>
      found + indent + 'trustedCardMode: settings.trustedCardMode, // local patch: opening scripts\n'),
  },
  {
    name: '开局表单脚本：iframe 允许脚本 + dshOpening 桥（client.js）',
    file: 'tavern-plugin/lib/client.js',
    marker: 'function dshOpeningBridge(',
    apply: text => chain(text,
      t => replaceLiteral(t, 'function OpeningSetupTemplate(props){', OPENING_BRIDGE + 'function OpeningSetupTemplate(props){'),
      t => replaceLiteral(t, 'sandbox:OPENING_TEMPLATE_SANDBOX,', `sandbox:setup.scripted?${SCRIPTED_SANDBOX}:OPENING_TEMPLATE_SANDBOX,`),
      t => replaceLiteral(t, 'setMounted({doc,slots,starts}),measure()}', 'setMounted({doc,slots,starts}),measure(),setup.scripted&&dshOpeningBridge(doc,fields,latest)}'),
      t => replaceLiteral(t, 'button.removeAttribute("aria-disabled");measure()}', 'button.removeAttribute("aria-disabled");measure(),setup.scripted&&dshOpeningNotify(mounted.doc)}'),
      t => replaceLiteral(t, 'h(OpeningSetupTemplate,{setup,values,shown,control,busy:state.busy,onStart:start,', 'h(OpeningSetupTemplate,{setup,values,shown,control,setValue,busy:state.busy,onStart:start,')),
  },
  {
    // 前端源码（只在仓库里有，本机安装目录没有）：和上面 client.js 的改动一致，方便在 GitHub 上看懂改了什么。
    name: '开局表单脚本：前端源码 opening-setup-template.js',
    file: 'tavern-plugin/src/client/features/opening-setup-template.js',
    optional: true,
    marker: 'function dshOpeningBridge(',
    apply: text => chain(text,
      t => replaceLiteral(t, '\t\tfunction OpeningSetupTemplate(props) {', OPENING_BRIDGE.replace(/^/gm, '\t\t').replace(/\t\t$/, '') + '\t\tfunction OpeningSetupTemplate(props) {'),
      t => replaceLiteral(t, 'sandbox: OPENING_TEMPLATE_SANDBOX,', `sandbox: setup.scripted ? ${SCRIPTED_SANDBOX} : OPENING_TEMPLATE_SANDBOX,`),
      t => replaceOnce(t, /(setMounted\(\{ doc: doc, slots: slots, starts: starts \}\);\r?\n([ \t]*)measure\(\);\r?\n)/, (found, all, indent) =>
        found + indent + 'if (setup.scripted) dshOpeningBridge(doc, fields, latest);\n'),
      t => replaceOnce(t, /(button\.removeAttribute\("aria-disabled"\); \}\r?\n([ \t]*)measure\(\);\r?\n)/, (found, all, indent) =>
        found + indent + 'if (setup.scripted) dshOpeningNotify(mounted.doc);\n')),
  },
  {
    name: '开局表单脚本：前端源码 opening-setup-form.js',
    file: 'tavern-plugin/src/client/features/opening-setup-form.js',
    optional: true,
    marker: 'setValue: setValue, busy: state.busy',
    apply: text => replaceLiteral(text, 'h(OpeningSetupTemplate, { setup: setup, values: values, shown: shown, control: control, busy: state.busy,',
      'h(OpeningSetupTemplate, { setup: setup, values: values, shown: shown, control: control, setValue: setValue, busy: state.busy,'),
  },
  {
    // 更新检查、更新包下载、按提交号取的资源文件都改到我们的仓库。只改地址，不改启动器归属判断（git+https://…/flizzywine）。
    name: '更新地址改成我们的仓库',
    files: ['tavern-plugin/lib/application-updater.js', 'install.ps1', 'install.sh', 'bin/launcher-environment.mjs',
      'bin/install-next-plugin.ps1', 'bin/application-update.mjs', 'tavern-plugin/lib/domain/tavern-runtime-assets.js',
      'tavern-plugin/lib/domain/full-prompt-template-assets.js'],
    marker: FORK,
    apply: text => {
      let count = 0
      const next = text.replace(/(api\.github\.com\/repos\/|cdn\.jsdelivr\.net\/gh\/|raw\.githubusercontent\.com\/|DSH_TAVERN_REPOSITORY:-|else \{ '|`)flizzywine\/dsh-tavern(?=[\/@'}`])/g,
        (all, prefix) => { count++; return prefix + FORK })
      return count ? next : null
    },
  },
  {
    // 上游的发布工作流：只在我们的同步工作流推送后触发（或手动）时跑；发布序号 = 上游当前序号 × 1000 + 运行号，
    // 保证比上游的大（DSHT 按序号判断有没有新版）。运行号由同步工作流传入它自己的 run_number，序号才会接着往上涨。
    // 用 workflow_dispatch 而不是 workflow_call：被调用的工作流定义取自同步前的旧提交，检出的却是同步后的新代码，
    // 上游同时改了工作流和依赖版本时两边对不上（2026-12-16 两次因此打 sidebar 补丁失败）。
    // 上游的 publish-dist-pointer 作业（把网站和 dist-latest.json 部署到 GitHub Pages）删掉：本仓库没开 Pages，
    // 这个作业必然失败。DSHT 读不到 c0de-coffee.github.io/dsh-tavern/dist-latest.json 时会退回按分支取清单，更新照常。
    // 上游以后去掉这个作业时这一步什么都不做。
    name: '发布工作流：由同步工作流触发、序号高于上游、不部署 Pages',
    file: '.github/workflows/publish-runtime-manifest.yml',
    optional: true,
    marker: 'local patch: follow-upstream',
    apply: text => chain(text,
      t => replaceOnce(t, /^on:\r?\n[\s\S]*?\r?\n(?=permissions:)/m, () => 'on:\n  # local patch: follow-upstream — 由 follow-upstream.yml 推送后触发，run_number 由它传入\n  workflow_dispatch:\n    inputs:\n      run_number:\n        description: 发布序号用的运行号（跟随上游传入，留空用本次运行号）\n        type: string\n        default: \'\'\n\n'),
      t => replaceOnce(t, /^([ \t]*)node \.github\/scripts\/write-runtime-manifest\.mjs "\$\(git rev-parse HEAD\)" "\$\{\{ github\.run_number \}\}"$/m, (found, indent) =>
        indent + 'upstream_seq=$(curl -fsSL https://raw.githubusercontent.com/flizzywine/dsh-tavern/runtime-archive-main/dsh-tavern-runtime.json | node -pe \'JSON.parse(require("fs").readFileSync(0, "utf8")).releaseSequence\')\n'
        + indent + 'node .github/scripts/write-runtime-manifest.mjs "$(git rev-parse HEAD)" "$(( upstream_seq * 1000 + ${{ inputs.run_number || github.run_number }} % 1000 ))"'),
      t => dropJob(t, 'publish-dist-pointer')),
  },
]

function replaceOnce(text, pattern, replacer) {
  if (text === null) return null
  const matches = text.match(new RegExp(pattern.source, pattern.flags.replace('g', '') + 'g'))
  if (!matches || matches.length !== 1) return null
  return text.replace(pattern, replacer)
}

function replaceLiteral(text, find, replacement) {
  if (text === null) return null
  const first = text.indexOf(find)
  if (first < 0 || text.indexOf(find, first + 1) >= 0) return null
  return text.slice(0, first) + replacement + text.slice(first + find.length)
}

// 一个补丁里的几处改动要么全打上，要么一处都不打。
// 删掉工作流里的一个作业：从「  <name>:」那一行到下一个同级作业（或文件末尾）。没有这个作业时原样返回。
function dropJob(text, name) {
  const lines = text.split(/(?<=\n)/)
  const start = lines.findIndex(line => line.replace(/\r?\n$/, '') === `  ${name}:`)
  if (start < 0) return text
  let end = start + 1
  while (end < lines.length && !/^ {0,2}\S/.test(lines[end])) end++
  const before = lines.slice(0, start).join('')
  return end === lines.length ? before.replace(/\s*$/, '\n') : before + lines.slice(end).join('')
}

function chain(text, ...steps) {
  for (const step of steps) { text = step(text); if (text === null) return null }
  return text
}

function release(appRoot) {
  try {
    const meta = JSON.parse(readFileSync(path.join(appRoot, 'dsh-tavern-runtime.json'), 'utf8'))
    return `${meta.version || 'unknown'}-r${meta.releaseSequence || 'unknown'}`
  } catch { return 'unknown' }
}

// 本机有补丁没打上时弹窗提醒（不阻塞更新，也不等你点确定）。
function notifyFailure(failed) {
  if (process.platform !== 'win32') return
  const message = '下面这些 DSHT 补丁没能打上（上游改了相关代码）：\n\n'
    + failed.map(name => '· ' + name).join('\n')
    + '\n\n其余补丁正常。没打上的那部分功能暂时回到 DSHT 原版的样子，游戏可以照常玩。'
    + '\n详情见 ' + path.join(HERE, 'last-run.log') + '。请让 Claude 按新版代码更新补丁。'
  try {
    spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
      "Add-Type -AssemblyName PresentationFramework; [void][System.Windows.MessageBox]::Show($env:DSHT_PATCH_MESSAGE, 'DSHT 本地补丁', 'OK', 'Warning')"],
    { detached: true, stdio: 'ignore', windowsHide: false, env: { ...process.env, DSHT_PATCH_MESSAGE: message } }).unref()
  } catch {}
}

export async function applyLocalPatches(appRoot = DEFAULT_APP, { reason = 'manual', ci = false, notify = !ci } = {}) {
  const tag = release(appRoot)
  const lines = [`[${new Date().toLocaleString('zh-CN', { hour12: false })}] ${reason} · ${appRoot} · ${tag}`]
  const result = { applied: [], already: [], skipped: [], failed: [] }
  const expanded = PATCHES.flatMap(patch => patch.files ? patch.files.map(file => ({ ...patch, file, name: patch.name + '：' + file })) : [patch])
  for (const patch of expanded) {
    if (ci && patch.localOnly) continue
    const file = path.join(appRoot, patch.file)
    try {
      if (patch.optional && !existsSync(file)) { result.skipped.push(patch.name); lines.push('  跳过  ' + patch.name + '（没有这个文件）'); continue }
      const text = readFileSync(file, 'utf8')
      if (text.includes(patch.marker)) { result.already.push(patch.name); lines.push('  已有  ' + patch.name); continue }
      const next = patch.apply(text)
      if (next === null || !next.includes(patch.marker)) throw new Error('找不到插入位置，上游可能改了这段代码')
      if (!ci) {
        const backupDir = path.join(HERE, 'backups', tag)
        mkdirSync(backupDir, { recursive: true })
        const backup = path.join(backupDir, path.basename(patch.file) + '.orig')
        if (!existsSync(backup)) copyFileSync(file, backup)
      }
      writeFileSync(file + '.local-patch-tmp', next, 'utf8')
      renameSync(file + '.local-patch-tmp', file)
      result.applied.push(patch.name); lines.push('  已打  ' + patch.name)
    } catch (error) {
      result.failed.push(patch.name); lines.push('  失败  ' + patch.name + '：' + (error?.message || error))
    }
  }
  try { appendFileSync(path.join(HERE, 'last-run.log'), lines.join('\n') + '\n', 'utf8') } catch {}
  if (result.failed.length && notify) notifyFailure(result.failed)
  return { ...result, log: lines.join('\n') }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ci = process.argv.includes('--ci')
  const root = process.argv.slice(2).find(arg => !arg.startsWith('--')) || DEFAULT_APP
  const result = await applyLocalPatches(root, { reason: ci ? 'ci' : 'manual', ci })
  console.log(result.log)
  if (result.applied.length && !ci) console.log('\n有补丁刚打上，重启 DSH 本体后生效。')
  if (result.failed.length) { console.log('\n有补丁没打上，见上面的原因。'); process.exitCode = 1 }
}
