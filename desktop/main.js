/**
 * 视频剪影解说 Windows 桌面壳
 *
 * 为什么是「壳」：ffmpeg 烧字幕、系统语音合成、读写你的素材，这些本来就
 * 得在电脑上跑，塞进 Electron 只会多一层壳、多一份 bug。
 * 所以桌面版 = 一个正经窗口 + 自动帮你把引擎拉起来。
 *
 * 两件事这里必须做对：
 * 1) 用内置 http 服务加载页面，而不是 file://。file:// 下 uni-app 的绝对路径
 *    资源和 fetch 全都不工作，页面会白屏。
 * 2) 引擎没起来时给出「启动引擎」，而不是让用户对着一句「连不上」发呆。
 */
const { app, BrowserWindow, dialog, shell, Menu, ipcMain, session } = require('electron')
const path = require('path')
const fs = require('fs')
const http = require('http')
const { spawn } = require('child_process')
const { findEngineDir } = require('./find-engine')
const publisher = require('./publisher')

const DIST = path.join(__dirname, '..', 'dist', 'build', 'h5')
const ENGINE_DEFAULT = 'http://127.0.0.1:8787'

/* 主进程绝不能因为一个没接住的异常就整个消失。
 * 之前的现象是「发到小红书整个应用退出」，事件查看器里是 0xc0000005（原生崩溃，
 * 不是 JS 异常）—— 原生崩溃拦不住，但 JS 层的异常必须拦住并留下证据：
 * 一个没人 catch 的 rejected promise 在 Electron 里会直接把窗口带没。 */
function logShell(msg) {
  try {
    fs.appendFileSync(
      path.join(app.getPath('userData'), 'shell.log'),
      `[${new Date().toISOString()}] ${msg}\n`
    )
  } catch (e) {}
}
process.on('uncaughtException', (e) => {
  logShell('uncaughtException: ' + ((e && e.stack) || e))
})
process.on('unhandledRejection', (e) => {
  logShell('unhandledRejection: ' + ((e && (e.stack || e.message)) || e))
})

let win = null
let staticSrv = null
let engineUrl = ENGINE_DEFAULT
/* 我们自己拉起来的那个引擎进程。退出时要收掉 —— 早期版本不管它，
 * 结果引擎一直挂在后台：下次换新版打开时「探到 8787 有响应」就直接复用，
 * 用的是**旧代码**，新接口 404，界面看起来像坏了。 */
let engineChild = null

/* ------------------------------------------------------------------ 配置 */
function cfgPath() {
  return path.join(app.getPath('userData'), 'shell.json')
}
function loadCfg() {
  try {
    return JSON.parse(fs.readFileSync(cfgPath(), 'utf8'))
  } catch (e) {
    return {}
  }
}
function saveCfg(cfg) {
  try {
    fs.mkdirSync(path.dirname(cfgPath()), { recursive: true })
    fs.writeFileSync(cfgPath(), JSON.stringify(cfg, null, 2), 'utf8')
  } catch (e) {
    /* 存不下就算了，不影响启动 */
  }
}

/* ------------------------------------------------------- 本地静态服务 */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.wav': 'audio/wav',
}

function startStatic() {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(path.join(DIST, 'index.html'))) {
      reject(new Error('前端还没构建：先跑 npm run build:h5'))
      return
    }
    const srv = http.createServer((req, res) => {
      let rel = decodeURIComponent((req.url || '/').split('?')[0].split('#')[0])
      if (rel === '/' || rel === '') rel = '/index.html'
      const file = path.join(DIST, rel)
      // 别让 ../ 跳出目录
      if (!file.startsWith(DIST)) {
        res.writeHead(403).end('forbidden')
        return
      }
      fs.readFile(file, (err, buf) => {
        if (err) {
          // hash 路由刷新时路径可能是 /xxx，一律回退到 index.html
          if (!path.extname(rel)) {
            fs.readFile(path.join(DIST, 'index.html'), (e2, b2) => {
              if (e2) res.writeHead(404).end('not found')
              else res.writeHead(200, { 'Content-Type': MIME['.html'] }).end(b2)
            })
            return
          }
          res.writeHead(404).end('not found')
          return
        }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' })
        res.end(buf)
      })
    })
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => resolve(srv))
  })
}

/* ----------------------------------------------------------- 引擎探测 */
function getJson(url, timeout = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => {
        try {
          resolve({ ok: res.statusCode === 200, body: JSON.parse(body) })
        } catch (e) {
          resolve({ ok: false, body: null })
        }
      })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', () => resolve({ ok: false, body: null }))
  })
}

async function probeEngine() {
  const r = await getJson(engineUrl + '/api/health', 1200)
  return r.ok && r.body && r.body.app === 'VSX' ? r.body : null
}

function findNodeBin() {
  // 引擎是纯 Node，不依赖 Python。打包版优先用包内的 node，
  // 其次是常见安装位置，最后才交回 PATH —— 顺序反过来会出现
  // 「机器上明明装了 Node，壳却报找不到」。
  const exe = process.platform === 'win32' ? 'node.exe' : 'node'
  const cands = [
    path.join(process.resourcesPath || '', 'node', exe),
    path.join(process.env.ProgramFiles || '', 'nodejs', exe),
    path.join(process.env['ProgramFiles(x86)'] || '', 'nodejs', exe),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'nodejs', exe),
  ]
  for (const c of cands) {
    try {
      if (c && fs.existsSync(c)) return c
    } catch (e) {}
  }
  return exe
}

/**
 * 把包里的 ffmpeg 复制到 userData，之后就一直用这份。
 *
 * 便携版（portable target）是自解压到 %TEMP%\<随机>\ 再跑的，启动器退出时会删掉
 * 整个临时目录。而引擎子进程是 detached 的，清理之后它还活着，手里的 ffmpeg 路径
 * 却已经悬空 —— 现象是「生成配音失败」「合成成片失败」，而界面上什么线索都没有。
 * 2026-11-13 就是这么坏的：resources/ffmpeg 整个目录消失。
 * 复制一次（181MB），之后按体积判断是否要更新，比每次去 temp 里赌运气强。
 */
function persistFfmpeg(srcDir) {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  const src = path.join(srcDir, exe)
  if (!fs.existsSync(src)) return ''
  const dstDir = path.join(app.getPath('userData'), 'bin', 'ffmpeg')
  const dst = path.join(dstDir, exe)
  try {
    fs.mkdirSync(dstDir, { recursive: true })
    let names = []
    try {
      names = fs.readdirSync(srcDir)
    } catch (e) {
      names = [exe]
    }
    for (const n of names) {
      const a = path.join(srcDir, n)
      const b = path.join(dstDir, n)
      try {
        if (!fs.statSync(a).isFile()) continue
        if (fs.existsSync(b) && fs.statSync(b).size === fs.statSync(a).size) continue
        fs.copyFileSync(a, b)
      } catch (e) {
        /* 单个 dll 拷不过去不影响 exe 本身，继续 */
      }
    }
    return fs.existsSync(dst) ? dst : ''
  } catch (e) {
    return ''
  }
}

function findFfmpegBin() {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  const kept = path.join(app.getPath('userData'), 'bin', 'ffmpeg', exe)
  try {
    if (fs.existsSync(kept)) return kept
  } catch (e) {}
  const exeDir = path.dirname(app.getPath('exe'))
  const cands = [
    path.join(process.resourcesPath || '', 'ffmpeg', exe),
    path.join(exeDir, 'ffmpeg', exe),
    path.join(exeDir, '..', 'ffmpeg', exe),
  ]
  for (const c of cands) {
    try {
      if (c && fs.existsSync(c)) {
        const p = persistFfmpeg(path.dirname(c))
        return p || c
      }
    } catch (e) {}
  }
  return ''
}

function ffmpegEnv() {
  const f = findFfmpegBin()
  if (!f) return {}
  const probe = f.replace(/ffmpeg(\.exe)?$/i, (m) => (m.toLowerCase().endsWith('.exe') ? 'ffprobe.exe' : 'ffprobe'))
  const env = { FFMPEG: f }
  try {
    if (fs.existsSync(probe)) env.FFPROBE = probe
  } catch (e) {}
  return env
}

function spawnEngine(dir, port) {
  // 引擎是 Node 写的（server.js），不依赖 Python
  const node = findNodeBin()
  const logFile = path.join(app.getPath('userData'), 'engine.log')
  // 日志走文件描述符而不是 pipe：壳退出后 detached 的子进程还在跑，
  // 用 pipe 的话它一写日志就 EPIPE，排查时反而看不到东西。
  let fd = -1
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    fd = fs.openSync(logFile, 'a')
    fs.writeSync(fd, `
[${new Date().toISOString()}] spawn ${node} server.js (cwd=${dir})\n`)
  } catch (e) {
    fd = -1
  }
  const child = spawn(node, ['server.js'], {
    cwd: dir,
    detached: true,
    stdio: ['ignore', fd >= 0 ? fd : 'ignore', fd >= 0 ? fd : 'ignore'],
    env: {
      ...process.env,
      VSX_LAN: '1',
      ...ffmpegEnv(),
      // 只有「端口被旧引擎占着」时才会传 port。不传就是引擎默认的 8787。
      ...(port ? { PORT: String(port) } : {}),
    },
  })
  engineChild = child
  child.on('error', (e) => {
    try {
      fs.appendFileSync(logFile, `[spawn error] ${e && e.message}\n`)
    } catch (_) {}
  })
  // 进程自己退了就把引用清掉，免得退出时去 kill 一个已经死掉的 pid
  child.on('exit', () => {
    if (engineChild === child) engineChild = null
  })
  child.unref()
  return child
}

/**
 * 端口上这个引擎是不是「新的」。
 *
 * 只看 /api/health 不够 —— 老引擎也有这个接口，探到了就复用，于是新版本
 * 加了接口页面却拿不到数据，表现为「我的页成片列表永远是空的」。
 * 所以拿一个只有新引擎才有的接口去问：拿得到 items 数组才算新。
 */
async function engineSupportsOutList() {
  const r = await getJson(engineUrl + '/api/out/list', 2500)
  return !!(r.ok && r.body && r.body.ok && Array.isArray(r.body.items))
}

/** 端口上是不是已经有别人的引擎在跑（用来避开被占的端口） */
async function portHasVsx(port) {
  const r = await getJson(`http://127.0.0.1:${port}/api/health`, 900)
  return !!(r.ok && r.body && r.body.app === 'VSX')
}

async function waitEngine(ms = 12000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await probeEngine()) return true
    await new Promise((r) => setTimeout(r, 600))
  }
  return false
}

async function ensureEngine() {
  // 启动链路自己记日志。引擎起不来时用户只能看到一个框，
  // 而「到底卡在哪一步」全在这个文件里 —— 没有它只能靠猜。
  const logFile = path.join(app.getPath('userData'), 'engine.log')
  const log = (m) => {
    try {
      fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${m}\n`)
    } catch (e) {}
  }

  try {
    const cfg = loadCfg()
    const exeDir = path.dirname(app.getPath('exe'))
    const home = app.getPath('home')
    // 先自己找，找不到再问人。「每次打开都要手选一次文件夹」是这套壳最烦的地方：
    // 引擎目录在装完之后基本不会变，没理由每次都让人点。
    const auto = findEngineDir({
      extra: [cfg.engineDir, process.env.VSX_ENGINE_DIR].filter(Boolean),
      portableDir: process.env.PORTABLE_EXECUTABLE_DIR || '',
      exeDir,
      home,
    })
    log(`自动查找：exeDir=${exeDir} home=${home} → ${auto || '(没找到)'}`)

    if (await probeEngine()) {
      if (await engineSupportsOutList()) {
        log('引擎已在运行且是新版，直接用')
        return
      }
      /* 端口上蹲着一个老引擎。不能直接复用它（新接口 404），也最好不要
       * 去杀它 —— 它可能是用户自己双击 run-lan.bat 起的，手机正连着。
       * 换个端口起一个新的，谁都不影响。 */
      log('引擎在跑但是旧版（没有 /api/out/list），换端口起新的')
      if (auto) {
        /* 这里必须把引擎目录存下来。发布时主进程要拿它拼成片的绝对路径
         * （CDP 的 DOM.setFileInputFiles 只认绝对路径），
         * 少了这一句就会走到「还没找到引擎目录，先把引擎跑起来」——
         * 明明引擎正在跑，用户会一头雾水。 */
        cfg.engineDir = auto
        saveCfg(cfg)
        for (const p of [8788, 8789, 8790, 8791, 8792]) {
          if (await portHasVsx(p)) continue
          engineUrl = `http://127.0.0.1:${p}`
          try {
            spawnEngine(auto, p)
            log(`旧引擎占着 8787，改在 ${p} 启动新引擎`)
            if (await waitEngine(20000)) {
              log(`新引擎就绪：${engineUrl}`)
              return
            }
          } catch (e) {
            log(`备用端口 ${p} 启动失败：${(e && e.stack) || e}`)
          }
        }
        engineUrl = ENGINE_DEFAULT
        log('备用端口都没起来，退回用旧引擎（成片列表可能为空）')
        return
      }
      log('发现旧引擎，但没找到引擎目录，没法起新的')
      return
    }

    if (auto) {
      cfg.engineDir = auto
      saveCfg(cfg)
      try {
        spawnEngine(auto)
        log(`已启动引擎，等待 25 秒就绪…`)
        if (await waitEngine(25000)) {
          log('引擎就绪')
          return
        }
        log('等了 25 秒仍无响应，转手动兜底')
      } catch (e) {
        log(`spawn 失败：${(e && e.stack) || e}`)
      }
    }
  } catch (e) {
    log(`ensureEngine 异常：${(e && e.stack) || e}`)
    return
  }

  const guess = loadCfg().engineDir || ''
  const r = await dialog.showMessageBox({
    type: 'question',
    title: '没找到解说引擎',
    message: '桌面版需要电脑上先跑着解说引擎（写词、配音、烧字幕合成都在它那里做）。',
    detail:
      '已经自动找过桌面、文档、下载和程序所在目录，没找到（或者找到但启动后 25 秒仍没响应）。\n\n' +
      '· 点「启动引擎」：手动选一次「视频剪影解说」文件夹（里面有 server.js 的那个），以后就记住了\n' +
      '· 点「先看界面」：界面能打开，但点任何按钮都会提示连不上\n\n' +
      '启动细节记在这个文件里：' + path.join(app.getPath('userData'), 'engine.log'),
    buttons: ['启动引擎', '先看界面'],
    defaultId: 0,
    cancelId: 1,
  })
  if (r.response !== 0) return

  const pick = await dialog.showOpenDialog({
    title: '选「视频剪影解说」文件夹（里面有 server.js）',
    defaultPath: guess || app.getPath('home'),
    properties: ['openDirectory'],
  })
  if (pick.canceled || !pick.filePaths.length) return
  const dir = pick.filePaths[0]
  if (!fs.existsSync(path.join(dir, 'server.js'))) {
    dialog.showErrorBox('这个文件夹里没有 server.js', `选的目录是：\n${dir}\n\n请选「视频剪影解说」项目根目录。`)
    return
  }
  cfg.engineDir = dir
  saveCfg(cfg)
  try {
    spawnEngine(dir)
  } catch (e) {
    dialog.showErrorBox('启动失败', String(e && e.message ? e.message : e))
    return
  }
  const ok = await waitEngine()
  if (!ok) {
    dialog.showMessageBox({
      type: 'warning',
      title: '引擎没起来',
      message: '已经尝试启动，但 12 秒后还是没响应。',
      detail: '常见原因：这台电脑没装 Node，或者 8787 端口被别的程序占着。\n可以手动在项目目录里执行 node server.js 看看报什么错。',
      buttons: ['知道了'],
    })
  }
}

/* -------------------------------------------------------------- 窗口 */
async function createWindow() {
  const srv = await startStatic()
  staticSrv = srv
  const port = srv.address().port

  win = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 420,
    minHeight: 560,
    backgroundColor: '#f4f2ec',
    title: '视频剪影解说',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      additionalArguments: [`--vsx-engine=${engineUrl}`],
    },
  })

  win.loadURL(`http://127.0.0.1:${port}/#/pages/work/work`)

  // 自检开关：设了 VSX_SHOT 就把窗口内容存成 png。
  // 打包验证时用得上 —— 机器上没有可交互桌面，截屏工具也常被策略拦。
  if (process.env.VSX_SHOT) {
    win.webContents.on('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const img = await win.webContents.capturePage()
          fs.writeFileSync(process.env.VSX_SHOT, img.toPNG())
          console.log('shot saved', process.env.VSX_SHOT)
        } catch (e) {
          console.log('shot failed', String(e && e.message))
        }
      }, Number(process.env.VSX_SHOT_DELAY || 3500))
    })
  }
  // 自检开关：设了 VSX_CLICK 就等页面起来后执行一段 JS（选填，配合 VSX_SHOT 做交互截图）。
  // 机器上没法手动点，验 UI 时靠它把面板点开、把搜索框填上。
  if (process.env.VSX_CLICK) {
    win.webContents.on('did-finish-load', () => {
      setTimeout(() => {
        win.webContents
          .executeJavaScript(process.env.VSX_CLICK)
          .catch((e) => console.log('click failed', String(e && e.message)))
      }, 1500)
    })
  }
  if (process.env.VSX_LOG) {
    win.webContents.on('console-message', (e, level, message) => {
      try {
        fs.appendFileSync(process.env.VSX_LOG, `[${level}] ${message}\n`)
      } catch (err) {
        /* 记不下就算了 */
      }
    })
  }

  // 站内不开外链，交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
  win.on('closed', () => {
    win = null
  })
}

/* 伪装 UA：Electron 默认 UA 里带 "Electron/xx" 和应用名/xx，平台风控一看就是脚本。
 * 两段都去掉；publisher.js 里真正的发布窗口还会再 setUserAgent 一次。 */
app.userAgentFallback = app.userAgentFallback
  .replace(/\sElectron\/[\d.]+/, '')
  .replace(new RegExp('\\s' + app.getName() + '/[\\d.]+'), '')

/* 每个站点的登录页 + 判断「登录成功」的关键 cookie 名 */
const LOGIN_SITES = {
  bilibili: { url: 'https://passport.bilibili.com/login', domain: 'bilibili.com', mark: 'SESSDATA' },
  douyin: { url: 'https://www.douyin.com/', domain: 'douyin.com', mark: 'sessionid' },
  xiaohongshu: { url: 'https://www.xiaohongshu.com/', domain: 'xiaohongshu.com', mark: 'web_session' },
}

/** 把分区里的 cookie 导出成 yt-dlp 认识的 Netscape 格式 */
async function dumpCookies(ses, domain, outFile) {
  const list = await ses.cookies.get({})
  const lines = ['# Netscape HTTP Cookie File', '# 由视频剪影解说导出，给 yt-dlp 用']
  for (const c of list) {
    if (!String(c.domain || '').includes(domain)) continue
    const exp = Math.floor(c.expirationDate || 0)
    lines.push([c.domain, c.hostOnly ? 'FALSE' : 'TRUE', c.path || '/', c.secure ? 'TRUE' : 'FALSE', exp, c.name, c.value].join('\t'))
  }
  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  fs.writeFileSync(outFile, lines.join('\n') + '\n', 'utf8')
  return lines.length - 2
}

/** 打开登录窗；登录成功（或用户关窗）后把 cookie 写进引擎 */
function openLoginWindow(site) {
  const key = String(site || 'bilibili').toLowerCase()
  /* 不认识的站点要**明确报错**，不能回退成哔哩哔哩登录页。
   * 回退的后果很迷惑：点「登录快手」弹出 B 站二维码，用户以为程序坏了。
   * 视频号/快手没有走这条路（它们由 publisher.openLogin 负责，分区一致），
   * 所以正常不会命中这个分支。 */
  const conf = LOGIN_SITES[key]
  if (!conf) return Promise.resolve({ ok: false, error: '没有这个网站的登录入口：' + key, site: key, cookies: [] })
  const partition = 'persist:vsx-login-' + key
  const ses = session.fromPartition(partition)
  const engineDir = (loadCfg().engineDir || '').trim()

  return new Promise((resolve) => {
    const w = new BrowserWindow({
      width: 1080, height: 780, title: '登录 ' + key, autoHideMenuBar: true,
      webPreferences: { partition, contextIsolation: true, nodeIntegration: false },
    })
    w.loadURL(conf.url)

    let done = false
    const finish = async (why) => {
      if (done) return
      done = true
      /* 把 cookie 原样交回给页面：页面再 POST 给引擎存盘。
       * 不能只依赖 engineDir —— 它只在「引擎没跑、让用户选目录」时才存下来，
       * 引擎在线启动的时候根本不会问，登录成功也导不出东西。
       */
      let list = []
      try {
        const all = await ses.cookies.get({})
        list = all
          .filter((c) => String(c.domain || '').includes(conf.domain))
          .map((c) => ({
            domain: c.domain,
            hostOnly: !!c.hostOnly,
            path: c.path || '/',
            secure: !!c.secure,
            expirationDate: c.expirationDate || 0,
            name: c.name,
            value: c.value,
          }))
      } catch (e) {
        list = []
      }
      // 顺手也落一份到引擎目录（能落就落，落不了不影响主流程）
      let file = ''
      if (engineDir) {
        try {
          file = path.join(engineDir, 'data', 'cookies', key + '.txt')
          await dumpCookies(ses, conf.domain, file)
        } catch (e) {
          file = ''
        }
      }
      const logged = list.some((c) => c.name === conf.mark && c.value)
      try { if (!w.isDestroyed()) w.close() } catch (e) {}
      resolve({ ok: logged, site: key, count: list.length, cookies: list, file, why, engineDir })
    }

    // 关键 cookie 一出现就算登录成功，直接关窗导出
    ses.cookies.on('changed', (e, cookie, cause, removed) => {
      if (removed || !cookie) return
      if (cookie.name === conf.mark && cookie.value) finish('logged-in')
    })
    // 用户自己关窗也算完事（导出现有 cookie）
    w.on('closed', () => { finish('closed') })
    // 兜底：5 分钟没动静自动收
    setTimeout(() => finish('timeout'), 5 * 60 * 1000)
  })
}

ipcMain.handle('vsx:login', (e, site) => openLoginWindow(site))

/* 模拟人自动发布：在创作者后台里真的把视频发出去。
 * 登录窗、cookie 分区都和 openLoginWindow 同一套，用户登录一次就能发。 */
ipcMain.handle('vsx:publish-login', (e, platform) => publisher.openLogin(platform))
ipcMain.handle('vsx:publish-status', (e, platform) => publisher.loginStatus(platform))

/**
 * 页面只知道成片文件名（S.out），不知道引擎装在哪。CDP 的
 * DOM.setFileInputFiles 只认绝对路径，所以在这里补齐。
 * 不补的后果：文件塞不进去，报的是「没找到上传框」—— 症状和选择器失效
 * 一模一样，查起来会跑偏。
 * 单发和批量发都要走这一步，抽出来避免两份逻辑走偏。
 */
function resolveOutFile(name) {
  let file = String(name || '')
  if (!file) return { error: '成片文件不存在：(空)' }
  if (!path.isAbsolute(file)) {
    const dir = String(loadCfg().engineDir || '').trim()
    if (!dir) return { error: '还没找到引擎目录，先把引擎跑起来' }
    file = path.join(dir, 'out', file)
  }
  if (!fs.existsSync(file)) return { error: '成片文件不存在：' + file }
  return { file }
}

/**
 * 把页面上那张封面图下载到本地临时文件。
 *
 * 封面是页面上「抽一帧」生成的，路径是引擎的 /frames/xxx.jpg ——
 * CDP 的 DOM.setFileInputFiles 只认磁盘上的绝对路径，喂 URL 进去它不报错、
 * 也不生效，最后表现就是「封面还是没设上」。所以这里先落盘再交给 publisher。
 */
function cacheCoverFile(rel) {
  return new Promise((resolve) => {
    const p = String(rel || '')
    if (!/^\/frames\/[\w.-]+\.(jpg|jpeg|png)$/i.test(p)) return resolve('')
    const dir = path.join(app.getPath('userData'), 'tmp')
    try { fs.mkdirSync(dir, { recursive: true }) } catch (e) { return resolve('') }
    const dest = path.join(dir, 'cover-' + Date.now() + path.extname(p).toLowerCase())
    const req = http.get(engineUrl + p, { timeout: 15000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume()
        logShell('cover download ' + res.statusCode + ' ' + p)
        return resolve('')
      }
      const out = fs.createWriteStream(dest)
      res.pipe(out)
      out.on('finish', () => out.close(() => resolve(dest)))
      out.on('error', (e) => { logShell('cover write ' + e.message); resolve('') })
    })
    req.on('timeout', () => { req.destroy() ; resolve('') })
    req.on('error', (e) => { logShell('cover get ' + e.message); resolve('') })
  })
}

ipcMain.handle('vsx:publish-run', async (e, opts) => {
  const o = Object.assign({}, opts)
  const f = resolveOutFile(o.file)
  if (f.error) return { ok: false, error: f.error }
  o.file = f.file
  if (o.cover) o.coverFile = await cacheCoverFile(o.cover)
  const sender = e.sender
  const r = await publisher.publish(Object.assign(o, {
    onProgress: (p) => { try { sender.send('vsx:publish-progress', p) } catch (_) {} },
  }))
  quitIfNoWindow()
  return r
})

/* 一键发布期间 window-all-closed 是不退出的，所以发完要补一次收尾：
 * 主窗口可能早被用户关掉了，那时候不该留一个没有窗口的进程在后台。
 * 延后 12 秒是因为失败的平台会把诊断窗口再留 8 秒给用户看原因。 */
function quitIfNoWindow() {
  setTimeout(() => {
    try {
      if (!win && BrowserWindow.getAllWindows().length === 0 && !publisher.isBusy()) {
        if (staticSrv) staticSrv.close()
        app.quit()
      }
    } catch (e) {}
  }, 12000)
}

/* 一键发布：按顺序把同一条成片发到多个平台。
 * 串行、每个平台发完自动关窗、失败不中断后面，进度带 index/total/name。 */
ipcMain.handle('vsx:publish-all', async (e, opts) => {
  const o = Object.assign({}, opts)
  const f = resolveOutFile(o.file)
  if (f.error) return { ok: false, error: f.error, results: [] }
  o.file = f.file
  if (o.cover) o.coverFile = await cacheCoverFile(o.cover)
  const sender = e.sender
  const r = await publisher.publishMany(Object.assign(o, {
    onProgress: (p) => { try { sender.send('vsx:publish-progress', p) } catch (_) {} },
  }))
  quitIfNoWindow()
  return r
})

ipcMain.handle('vsx:publish-abort', () => { publisher.abort(); return { ok: true } })

/* 退出某个发布平台的登录。设置页「全部退出」要连发布平台的持久分区一起清，
 * 不然用户以为退干净了，其实抖音创作者中心还是登录态。 */
ipcMain.handle('vsx:publish-logout', (e, platform) => publisher.logout(platform))

/* 打开外链。页面自己 window.open 靠不住（uni-app 编译后那层包装在 Electron 里经常
 * 什么都不做），所以给一条明确的通道：页面调 preload 暴露的 openExternal →
 * 这里交给系统浏览器。只放行 http/https，别让某个奇怪的链接把本地程序拉起来。
 */
ipcMain.handle('vsx:open-external', async (e, url) => {
  const u = String(url || '').trim()
  if (!/^https?:\/\//i.test(u)) return { ok: false, error: '只允许 http/https 链接' }
  try {
    await shell.openExternal(u)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
})

function buildMenu() {
  const template = [
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '引擎',
      submenu: [
        {
          label: '打开引擎文件夹',
          click: async () => {
            const cfg = loadCfg()
            if (cfg.engineDir) shell.openPath(cfg.engineDir)
            else dialog.showMessageBox({ message: '还没设置过引擎目录。下次启动时会让你选。', buttons: ['好'] })
          },
        },
        {
          label: '在浏览器里打开引擎页面',
          click: async () => {
            if (await probeEngine()) shell.openExternal(engineUrl)
            else dialog.showMessageBox({ message: `引擎没在运行（${engineUrl}）`, buttons: ['好'] })
          },
        },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '这个软件是干什么的',
          click: () =>
            dialog.showMessageBox({
              type: 'info',
              title: '视频剪影解说',
              message: '视频自动剪切解说',
              detail:
                '上传视频 → AI 写分段解说词 → 配音 → 烧字幕合成成片 → 各平台发布素材。\n\n' +
                '引擎在本机跑（Node + ffmpeg + 语音合成），这个窗口是操作台。\n' +
                '手机端装同一个 App，填电脑的局域网地址就能远程操作。',
              buttons: ['知道了'],
            }),
        },
        { label: `版本 ${app.getVersion()}`, enabled: false },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/* -------------------------------------------------------------- 启动 */
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  app.whenReady().then(async () => {
    buildMenu()
    try {
      await ensureEngine()
    } catch (e) {
      // 引擎起不来不该拦住整个窗口：让用户先进界面、看到素材和设置，
      // 比对着一个「启动失败」的报错框干瞪眼强。
      try {
        fs.appendFileSync(
          path.join(app.getPath('userData'), 'engine.log'),
          `[${new Date().toISOString()}] 启动阶段失败：${(e && e.stack) || e}\n`
        )
      } catch (err) {}
    }
    try {
      await createWindow()
    } catch (e) {
      dialog.showErrorBox('启动失败', String(e && e.message ? e.message : e))
      app.quit()
    }
  })

  app.on('window-all-closed', () => {
    /* 一键发布期间**绝对不能退出**。
     * 发布窗口是一个一个开关的：抖音发完关掉、快手发完关掉…如果这时主窗口被
     * 最小化到托盘/已经关掉，最后一个发布窗口一关就触发「所有窗口都关了」，
     * 应用直接退出 —— 用户看到的就是「发到一半整个程序没了」。
     * 等这批发完再让退出逻辑恢复正常。 */
    if (publisher.isBusy()) return
    if (staticSrv) staticSrv.close()
    app.quit()
  })

  /* 退出时把「我们自己拉起来的」引擎收掉。
   * 不收的后果是具体的：引擎会一直挂在后台，下次打开桌面版探到端口有响应
   * 就直接复用它 —— 换新版之后用的还是旧代码，新接口 404，用户以为坏了。
   * 只杀自己 spawn 的那个：用户手动 run-lan.bat 起的引擎不归我们管。 */
  app.on('before-quit', () => {
    if (engineChild && !engineChild.killed) {
      try {
        engineChild.kill()
      } catch (e) {
        /* 杀不掉就算了，下次启动会走「旧引擎换端口」那条路 */
      }
      engineChild = null
    }
  })
}
