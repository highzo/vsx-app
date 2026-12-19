const fs = require('fs')
const path = require('path')

/**
 * 找到「视频剪影解说」引擎目录（含 server.js 的那个）。
 *
 * 设计要点：**一组一组试，命中就返回**。
 * 不能「先把所有候选收集起来，最后统一检查」——home 下两层目录 + 各盘根
 * 那一圈在真实机器上要跑好几秒（AppData 里上千个目录），而 99% 的情况
 * 第一组就命中了。用户看到的是「双击后要愣半天才出窗口」。
 *
 * @param {Object} opts
 * @param {string[]} [opts.extra]     优先查找的目录（shell.json 里记过的、环境变量）
 * @param {string}   [opts.portableDir] 便携版 exe 实际所在目录（PORTABLE_EXECUTABLE_DIR）
 * @param {string}   [opts.exeDir]    exe 所在目录
 * @param {string}   [opts.home]      用户主目录
 * @param {string[]} [opts.drives]    盘符，默认 C~F
 * @returns {string} 命中的绝对路径；找不到返回 ''
 */
function findEngineDir(opts = {}) {
  const {
    extra = [],
    portableDir = '',
    exeDir = '',
    home = '',
    drives = ['C:', 'D:', 'E:', 'F:'],
  } = opts

  const seen = new Set()

  function isEngine(dir) {
    if (!dir) return ''
    let abs
    try {
      abs = path.resolve(dir)
    } catch (e) {
      return ''
    }
    if (seen.has(abs)) return ''
    seen.add(abs)
    try {
      return fs.statSync(path.join(abs, 'server.js')).isFile() ? abs : ''
    } catch (e) {
      return ''
    }
  }

  function firstOf(list) {
    for (const d of list) {
      const hit = isEngine(d)
      if (hit) return hit
    }
    return ''
  }

  // 1) 记过的路径 / 环境变量 —— 命中率最高，几乎总是这一步就结束
  let hit = firstOf([].concat(extra, process.env.VSX_ENGINE_DIR || []))
  if (hit) return hit

  // 2) 便携版所在目录本身和它周围：用户常把 exe 直接丢进项目目录
  if (portableDir) {
    hit = firstOf([
      portableDir,
      path.join(portableDir, '视频剪影解说'),
      path.join(path.dirname(portableDir), '视频剪影解说'),
    ])
    if (hit) return hit
  }

  // 3) exe 同级 / 上一级 / 上两级
  if (exeDir) {
    hit = firstOf([
      path.join(exeDir, '视频剪影解说'),
      path.join(path.dirname(exeDir), '视频剪影解说'),
      path.join(path.dirname(path.dirname(exeDir)), '视频剪影解说'),
    ])
    if (hit) return hit
  }

  // 4) 桌面、文档、下载（含 OneDrive 与中文目录名）
  if (home) {
    const folders = ['Desktop', 'Documents', 'Downloads', 'OneDrive\\Desktop', '桌面', '我的文档']
    hit = firstOf(folders.map((f) => path.join(home, f, '视频剪影解说')))
    if (hit) return hit
  }

  // 5) 下面这条很贵，放到最后。跳过明显不可能装引擎的目录。
  const SKIP = new Set([
    'AppData', 'node_modules', '.git', '.cache', '.vscode', 'Windows',
    'Program Files', 'Program Files (x86)', 'ProgramData', 'OneDrive', 'Dropbox',
  ])
  if (home) {
    try {
      for (const e of fs.readdirSync(home, { withFileTypes: true })) {
        if (!e.isDirectory() || SKIP.has(e.name)) continue
        const sub = path.join(home, e.name)
        const h1 = isEngine(path.join(sub, '视频剪影解说'))
        if (h1) return h1
        let kids = []
        try {
          kids = fs.readdirSync(sub, { withFileTypes: true })
        } catch (err) {
          continue
        }
        for (const e2 of kids) {
          if (!e2.isDirectory() || SKIP.has(e2.name)) continue
          const h2 = isEngine(path.join(sub, e2.name, '视频剪影解说'))
          if (h2) return h2
        }
      }
    } catch (e) {
      /* 读不了 home 就算了，别让启动卡在这儿 */
    }
  }

  // 6) 各盘根
  return firstOf(drives.map((d) => path.join(d, '视频剪影解说')))
}

module.exports = { findEngineDir }
