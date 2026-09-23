// dsh-desktop-shell — minimal desktop wrapper plugin.
// The harness (dsh web) is ALREADY running inside the dsh process — this
// plugin's only job is to open a dedicated desktop window that wraps it
// (Edge --app immersive window, zero extra runtime needed).
//
// Run "dsh web" (or your launcher), and a desktop window with the Harness
// UI appears automatically.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import z from '@deepseek-ai/schemastery'

export const name = 'dsh-desktop-shell'
// inject settings（严格模式：ctx.settings 需声明）
export const inject = ['settings']

/**
 * 0.1.7 起的 host 侧设置范式：插件顶层导出 Config，由框架投影成设置表单，
 * 取代 0.1.6 的 ctx.settings.register(ns, schema)。
 *
 * volatile() 是必须的：SettingsForms.describe() 会用 volatileForm() 过滤，
 * 只有标注 volatile 的字段才会进设置页；非 volatile 的 Config 在 0.1.7 下
 * 不会显示任何表单项（官方 dsh-client-ui-theme 也是同样写法）。
 *
 * 注意：volatile() 只在 schemastery 3.18.3+（0.1.7 运行树）存在，0.1.6 树是
 * 3.18.2。这里必须按能力探测后调用，否则老树上会在 import 阶段就抛错。
 */
// volatile() 是 schemastery 3.18.3 才有的 API（0.1.7 运行树），0.1.6 运行树是
// 3.18.2 且没有这个原型方法——直接调用会在 import 阶段抛
// "z.boolean(...).default(...).description(...).volatile is not a function"，
// 把整个插件炸掉。因此按能力探测后再挂，老树上退化为普通 schema。
const autostartField = z
  .boolean()
  .default(false)
  .description('开机自启：登录 Windows 后自动启动 DeepSeek Harness 桌面客户端')
const volatileAutostart = typeof autostartField.volatile === 'function'
  ? autostartField.volatile()
  : autostartField

export const Config = z.object({ autostart: volatileAutostart })

/** 桌面壳自己的设置命名空间（0.1.6 分支用）。 */
const SHELL_NS = 'shell'

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')

// Edge path candidates (Windows) — kept for reference/testing; the main
// path is the dedicated Wails v3 desktop client (findClient).

// 进程内扫描监听端口：dsh web 与插件同 Node 进程，服务器句柄可见
function findListenPorts() {
  const ports = []
  const seen = new Set()
  const handles = (process._getActiveHandles && process._getActiveHandles()) || []
  for (const h of handles) {
    try {
      if (typeof h.address !== 'function') continue
      const a = h.address()
      if (a && typeof a.port === 'number' && !seen.has(a.port)) {
        seen.add(a.port)
        ports.push(a.port)
      }
    } catch { /* ignore */ }
  }
  return ports
}

// 轮询等待 dsh web 监听（插件 apply 早于 web server 启动）
function waitForPort(maxMs = 30000) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const tick = () => {
      const ports = findListenPorts()
      if (ports.length > 0) return resolve(ports)
      if (Date.now() - t0 > maxMs) return resolve(ports)
      setTimeout(tick, 1000)
    }
    tick()
  })
}

// 用 HTTP 探测选出真正的 web 端口（轮询直至就绪：0.1.2-alpha.1 起 listen 早于
// 路由/认证挂载，早期 fetch 会得 404；持续等 200/401——401 是 URL token 认证就绪，
// 200 是旧无认证版本，两者都证明 index 可服务）
async function pickHttpPort(ports) {
  for (const p of [...ports].sort((a, b) => a - b)) {
    const deadline = Date.now() + 20000
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${p}/`, { signal: AbortSignal.timeout(1500) })
        if (res.ok || res.status === 401) return p
      } catch { /* server 未完全就绪，重试 */ }
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  return null
}

// 抓 CLI readiness 行 `dsh web: http://127.0.0.1:PORT/?token=...`：0.1.2-alpha.1 起
// web 认证 token 只随该 URL 暴露，插件需把它带进协议文件，桌面客户端 SetURL 才能免 401。
// 注意：process.stdout 是 WriteStream（Writable），挂 'data' 事件永不触发——必须 hook write
function waitForReadinessUrl(maxMs = 60000) {
  return new Promise((resolve) => {
    const pattern = /dsh web:\s*(https?:\/\/\S+)/
    const orig = process.stdout.write.bind(process.stdout)
    const restore = () => { process.stdout.write = orig }
    const timer = setTimeout(() => { restore(); resolve('') }, maxMs)
    process.stdout.write = (chunk, encoding, cb) => {
      const s = typeof chunk === 'string' ? chunk : String(chunk)
      const m = s.match(pattern)
      if (m) {
        restore()
        clearTimeout(timer)
        resolve(m[1])
      }
      return orig(chunk, encoding, cb)
    }
  })
}

// runtime 树目录（bin.js 上 4 级：lib → dsh → @deepseek-ai → node_modules → 树根）
function inferRuntimeDir() {
  try {
    const bin = process.argv[1] || ''
    return path.join(path.dirname(bin), '..', '..', '..', '..')
  } catch {
    return ''
  }
}

// 读取 harness 官方版本（runtime 树顶层 .dsh-runtime-version，或 @deepseek-ai/dsh package.json）
function readHarnessVersion() {
  try {
    const bin = process.argv[1] || ''
    // bin.js 在 node_modules/@deepseek-ai/dsh/lib/ → 上 4 级 = runtime 树顶层
    const f = path.join(path.dirname(bin), '..', '..', '..', '..', '.dsh-runtime-version')
    if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim()
  } catch {}
  try {
    const p = path.join(path.dirname(bin), '..', 'package.json')
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8')).version
  } catch {}
  return ''
}

// 读取插件自身版本（ESM：用 import.meta.url 定位）
function readPluginVersion() {
  try {
    const p = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json')
    return JSON.parse(fs.readFileSync(p, 'utf8')).version
  } catch {}
  return ''
}
// 客户端产物在 0.6.1 从 dsh-desktop-shell-client.exe 改名为 dsh-desktop-shell.exe。
// 查找时新旧名都试：改名过渡期里，用户可能只升级了插件（包内是新名），
// 而开发机 / 安装版目录里仍留着旧名的 exe；两个都认才不至于"插件装了却拉不起客户端"。
const CLIENT_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin')
const DEV_BIN = 'D:/WorkSpaces/DeepSeekHerness/dsh-desktop-shell-client/bin'

function findClient() {
  const names = ['dsh-desktop-shell.exe', 'dsh-desktop-shell-client.exe']
  // 1) 插件包内置的 exe（npm 安装后随包分发，无需额外安装）
  const bundled = names.map((n) => path.join(CLIENT_BIN, n))
  // 2) 开发机：客户端仓库最新构建
  const devCandidates = names.map((n) => path.join(DEV_BIN, n))
  // 3) 安装版兜底（dsh-desktop 安装器）
  const prodCandidates = []
  for (const dir of ['dsh-desktop-shell', 'DeepSeekHarness']) {
    for (const n of names) prodCandidates.push(path.join(LOCAL, 'Programs', dir, n))
  }
  for (const p of [...bundled, ...devCandidates, ...prodCandidates]) {
    if (p && fs.existsSync(p)) return p
  }
  return null
}

// 卸载清理：删除桌面/开始菜单快捷方式（客户端启动时创建的）+ 协议文件
function cleanupShortcuts() {
  const home = os.homedir()
  const startMenu = process.env.APPDATA
    ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
    : ''
  const targets = [
    path.join(home, 'Desktop', 'DeepSeek Harness.lnk'),
    ...(startMenu ? [path.join(startMenu, 'DeepSeek Harness.lnk')] : []),
  ]
  for (const t of targets) {
    try {
      if (fs.existsSync(t)) {
        fs.unlinkSync(t)
        console.log('[dsh-desktop-shell] 已删除快捷方式: ' + t)
      }
    } catch (e) { /* 单个失败不影响其余 */ }
  }
  // 协议文件 = 插件存活标志；删除后客户端启动时会兜底清理快捷方式。
  // 但只删自己写的那份：独立客户端形态（owner=client）自己拉起 dsh 后也会写
  // 这份文件，插件卸载不该把它的状态一起清掉。
  try {
    const marker = path.join(os.homedir(), '.dsh', 'dsh-web-port.json')
    if (fs.existsSync(marker)) {
      let owner = 'plugin' // 历史文件没有 owner 字段，按插件自己写的处理
      try {
        const parsed = JSON.parse(fs.readFileSync(marker, 'utf8'))
        if (parsed && typeof parsed.owner === 'string' && parsed.owner) owner = parsed.owner
      } catch { /* 内容损坏时按历史行为处理 */ }
      if (owner === 'plugin') {
        fs.unlinkSync(marker)
        console.log('[dsh-desktop-shell] 已删除协议文件（桌面客户端将自动清理快捷方式）')
      } else {
        console.log('[dsh-desktop-shell] 协议文件由 ' + owner + ' 管理，保留不删')
      }
    }
  } catch (e) { /* ignore */ }
}

export function apply(ctx) {
  const logger = ctx.get('logger')
  void (async () => {
    // 尽早挂 stdout 监听：readiness 行（`dsh web: <url>`）在 web server 就绪时打印，
    // 若等 pickHttpPort 轮询完才 attach 会错过（boot 早期 listen→路由→打印时序交错）
    const authUrlP = waitForReadinessUrl()
    const ports = await waitForPort()
    logger?.info('[dsh-desktop-shell] 探测到监听端口: ' + (ports.length ? ports.join(',') : '无'))

    const port = await pickHttpPort(ports)
    if (!port) {
      logger?.warn('[dsh-desktop-shell] 未找到可用的 web 端口')
      return
    }
    const url = `http://127.0.0.1:${port}`

    // 协议文件：供桌面客户端读取（0.1.2-alpha.1 起 url 带 token——客户端 SetURL
    // 即免 401，首次访问自动 303 种 cookie；旧无认证 harness 下依旧是干净 url）
    try {
      const authUrl = await authUrlP
      const marker = path.join(os.homedir(), '.dsh', 'dsh-web-port.json')
      fs.writeFileSync(marker, JSON.stringify({
        // owner 标识写入者：插件卸载时只清理自己写的那份，
        // 独立客户端形态（owner=client）留下的状态不能被误删。
        owner: 'plugin',
        port, url: authUrl || url, pid: process.pid, at: new Date().toISOString(),
        harnessVersion: readHarnessVersion(),
        pluginVersion: readPluginVersion(),
        runtimeDir: inferRuntimeDir(),
      }, null, 2))
    } catch (e) {
      logger?.warn('[dsh-desktop-shell] 写协议文件失败: ' + (e && e.message))
    }

    const client = findClient()
    if (!client) {
      logger?.warn('[dsh-desktop-shell] 未找到桌面客户端 exe，跳过启动窗口')
      console.log('[dsh-desktop-shell] 未找到桌面客户端 exe')
      return
    }
    try {
      const child = spawn(client, [], {
        detached: true,
        stdio: 'ignore',
      })
      child.unref()
      logger?.info(`[dsh-desktop-shell] 已启动桌面客户端 ${url}`)
    } catch (e) {
      console.log('[dsh-desktop-shell] spawn 异常: ' + (e && e.message))
    }
  })()

  // ── 设置页「插件配置」：桌面壳（开机自启开关，官方 settings 机制自动渲染）──
  //
  // 两代 host 契约并存：
  //   0.1.6：ctx.settings.register(ns, schema, opts) 返回带 get()/watch() 的 scope，
  //          开关状态存在 settings.yaml 的 shell.autostart；
  //   0.1.7：SettingsForms 删掉了 register()，改由顶层 export const Config 投影，
  //          值经 ctx.settings.get(ns) 读、ctx.settings.update(ns, patch) 写，
  //          变更通过 'app-boot/config-reload' 事件广播。
  // 用能力探测分流，而不是版本号判断——两版都可能被 backport 调整。
  const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
  const RUN_NAME = 'DeepSeek Harness'
  const applyAutostart = (v) => {
    const exe = findClient()
    const cmd = v && exe
      ? ['add', RUN_KEY, '/v', RUN_NAME, '/t', 'REG_SZ', '/d', `"${exe}"`, '/f']
      : ['delete', RUN_KEY, '/v', RUN_NAME, '/f']
    try {
      // windowsHide: true —— 否则每次插件 apply（dsh 启动、插件重载）都会闪一个
      // reg.exe 控制台窗口。stdio 为 ignore 只吞掉输出，并不阻止 Windows 建控制台。
      spawn('reg.exe', cmd, { stdio: 'ignore', windowsHide: true }).on('error', () => {})
      console.log(`[dsh-desktop-shell] 开机自启 ${v ? '启用' : '禁用'}${exe ? ': ' + exe : ''}`)
    } catch (e) {
      console.log('[dsh-desktop-shell] autostart 应用失败: ' + (e && e.message))
    }
  }
  try {
    const settings = ctx.settings
    if (settings && typeof settings.register === 'function') {
      // ── 0.1.6 分支 ──
      const shellScope = settings.register(
        SHELL_NS,
        z.object({
          autostart: z
            .boolean()
            .description('开机自启：登录 Windows 后自动启动 DeepSeek Harness 桌面客户端'),
        }),
        { applies: 'live' },
      )
      const cur = shellScope.get()
      applyAutostart(cur && cur.autostart)
      shellScope.watch((next) => applyAutostart(next && next.autostart))
    } else {
      // ── 0.1.7+ 分支 ──
      // Config 已由框架投影注册；这里只负责把当前值落到注册表，并跟随变更。
      const readAutostart = () => {
        try {
          const cur = typeof settings.get === 'function' ? settings.get(SHELL_NS) : undefined
          return !!(cur && cur.autostart)
        } catch { return false }
      }
      applyAutostart(readAutostart())
      // config-reload 在设置写入后触发；重新读一次并同步注册表。
      ctx.on('app-boot/config-reload', () => applyAutostart(readAutostart()))
    }
  } catch (e) {
    console.log('[dsh-desktop-shell] settings 注册失败: ' + (e && e.message))
  }

  // cordis 卸载/停用时调用：清理快捷方式
  return cleanupShortcuts
}