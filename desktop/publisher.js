/**
 * 模拟人自动发布：用 Electron 自带 Chromium 内核 + CDP，把视频真的塞进
 * 抖音/视频号/快手/小红书的创作者后台，走完发布流程。
 *
 * 两件事只有浏览器内核能干，这里必须做对，否则整件事白做：
 *  1) 视频文件塞进 <input type=file>：JS 不能设置 input.files，必须走 CDP 的
 *     DOM.setFileInputFiles（Electron 的 webContents.debugger 就能发，不用 playwright）。
 *  2) 富文本简介是 contenteditable，直接改 innerText 不触发框架 onChange，发出去是空的。
 *     必须 focus + document.execCommand('insertText')。
 * 另外必须伪装 UA：Electron 默认 UA 带 "Electron/xx"，平台风控一看就是脚本。
 *
 * 登录分区复用 main.js 里 openLoginWindow 的 'persist:vsx-login-' + key：
 * 用户登录一次，这里直接能用，不用重登。
 */
const { app, BrowserWindow, session } = require('electron')
const path = require('path')
const fs = require('fs')

/**
 * 发布过程单独记一份日志：userData/publish.log
 *
 * 为什么要单独记：出问题时窗口是白的、页面上只有一句「出错了」，
 * 靠用户描述根本判断不出是加载失败、被拦、还是选择器失效。
 * 有了这份日志，任何人把日志发过来就能直接定位。
 */
function plog(msg) {
  try {
    const p = path.join(app.getPath('userData'), 'publish.log')
    fs.appendFileSync(p, `[${new Date().toISOString()}] ${msg}\n`)
  } catch (e) {}
}

/**
 * 出问题时留一张现场截图。
 *
 * 日志能说明「点了还是没点」「弹窗还在」，但说不清弹窗长什么样、按钮为什么点不动。
 * 一张 PNG 直接省掉来回猜 —— 用户把图发过来，或者我自己 ViewImage 看一眼就明白。
 * 存到 userData/shots/，失败时把路径写进日志。
 */
async function shot(wc, tag) {
  try {
    if (!wc || wc.isDestroyed()) return ''
    const img = await wc.capturePage()
    if (!img || img.isEmpty()) return ''
    const dir = path.join(app.getPath('userData'), 'shots')
    fs.mkdirSync(dir, { recursive: true })
    const f = path.join(dir, `${tag}-${Date.now()}.png`)
    fs.writeFileSync(f, img.toPNG())
    plog('shot: ' + f)
    return f
  } catch (e) { return '' }
}

/* 「描述 + 话题」合计字数上限的兜底。后端 /api/publish/plan 已经按这个数截过一遍，
 * 这里再拦一道是因为发布前用户可能手改文案、老草稿里也存着长文案，
 * 而快手是唯一一个「文案超限整条发不出去」的平台 —— 宁可少几个字。
 */
const DESC_MAX = { douyin: 200, wechat: 200, kuaishou: 150, xhs: 300, tiktok: 150, youtube: 800 }

/** 按整句截到 cap 字以内。切在半句话上比短几个字难看得多。 */
function clipForPlatform(s, cap) {
  const t = String(s || '')
  if (t.length <= cap) return t
  const head = t.slice(0, cap)
  const m = head.match(/[\s\S]*[。！？；!?;\n]/)
  return ((m && m[0].length >= cap * 0.6 ? m[0] : head) || head).trim()
}

/* 平台配置表。选择器给「候选数组」：第一个不行就试下一个，抗改版的关键。 */
const PROFILES = {
  douyin: {
    name: '抖音',
    partition: 'persist:vsx-login-douyin',
    domain: 'douyin.com',
    cookieMark: 'sessionid',
    loginUrl: 'https://creator.douyin.com/',
    publishUrl: 'https://creator.douyin.com/creator-micro/content/upload',
    fileSelectors: ['input[type=file]'],
    titleSelectors: ['input[placeholder*="标题"]', 'input.semi-input'],
    descSelectors: ['.zone-container', 'div[contenteditable="true"]', 'textarea'],
    /* 描述框的实际落点。写进去了但人眼看到还是占位的，就说明选中的是别的
     * 隐藏编辑器 —— 抖音这类富文本最容易出这个问题。 */
    descPlaceholders: ['添加作品描述', '添加描述', '说点什么'],
    /* 封面：点开 → 用推荐帧 → 确认。不点也能发，但封面常常是黑屏或糊帧。 */
    /* ★ 顺序有讲究：页面上「设置封面」只是一个小节标题，点了毫无反应；
     * 真正能打开编辑器的是横向/竖向封面卡里的「选择封面」。
     * 2026-11-13 实测：点「设置封面」后 2 秒内没有任何弹窗，日志只能写「跳过」。 */
    coverTexts: ['选择封面', '设置封面'],
    coverConfirmTexts: ['完成', '确定', '保存', '确认'],
    submitTexts: ['发布', '立即发布'],
    successHints: ['发布成功', '作品管理', 'content/manage'],
  },
  wechat: {
    name: '视频号',
    partition: 'persist:vsx-login-wechat',
    domain: 'channels.weixin.qq.com',
    /* 视频号没有一条「登录了才有」的可信 cookie：未登录时分区里也有
     * sessionid + wxuin（实测）。所以这里留空，登录成功一律靠「打开发布页
     * 看得到上传界面」来确认，见 probeLoggedIn。 */
    cookieMark: '',
    loginUrl: 'https://channels.weixin.qq.com/',
    publishUrl: 'https://channels.weixin.qq.com/platform/post/create',
    /* ★ 视频号的发布页是个「壳」：主文档正文只有 11 个字（「视频号 · 助手」），
     * 没有任何输入框；真正的表单在 iframe /micro/content/post/create 里。
     * 实测（2026-11-12）：主文档 len=11、file=0；iframe 里 len=235、
     * input[type=file]=1、23 个输入框，按钮是「保存草稿 / 手机预览 / 发表」。
     * 之前所有探测和点击都只跑在主文档上，于是「明明登录了却显示未登录」
     * 「上传框永远找不到」全都出在这儿。frameMatch 就是用来定位那个 iframe 的。
     * 这个 iframe 地址不能在地址栏直接打开（返回 Cannot GET /micro/...），
     * 只能由平台页面自己嵌进来，所以必须进 frame 里干活。 */
    frameMatch: '/micro/content/post/create',
    fileSelectors: ['input[type=file]'],
    titleSelectors: ['input[placeholder*="标题"]', 'input[placeholder*="短标题"]'],
    /* ★ 视频号的描述框是 <div class="input-editor" contenteditable="">
     * 注意 contenteditable 是**空字符串**，不是 "true"：
     * div[contenteditable="true"] 一个都匹配不到，于是描述永远填不进去。
     * 描述又是必填项 —— 空着的时候「发表」是 disabled 的，
     * 表现就是「上传完成了却找不到可点的发布键」。第一项按类名精确找。 */
    descSelectors: ['div.input-editor[contenteditable]', 'div[contenteditable]', 'div[contenteditable="true"]', 'textarea'],
    // 提交键是「发表」，不是「发布」—— 之前按「发布」找，永远点空
    submitTexts: ['发表', '发布', '确认发表'],
    /* 点「发表」之后会弹一个模态框：
     *   「声明原创的视频有机会获得广告分成」→【不再提醒】【直接发表】【声明原创】
     * 不处理它就一直卡在「点了发布但没确认到结果」。
     * 这里点「直接发表」：影视解说属于二次创作，冒称原创有被判违规的风险，
     * 而「声明原创」是要承担后果的那一项，自动化不该替用户做这个决定。 */
    confirmTexts: ['直接发表'],
    successHints: ['发布成功', '已发布', '发表成功'],
  },
  kuaishou: {
    name: '快手',
    partition: 'persist:vsx-login-kuaishou',
    domain: 'kuaishou.com',
    /* 实测导出的 cookie 名（2026-11-12）：passToken @id.kuaishou.com、
     * kuaishou.web.cp.api_st、userId。原来写的 passPortCookie 根本不存在，
     * 所以「已经登录」被显示成「未登录」。 */
    cookieMark: 'passToken',
    loginUrl: 'https://cp.kuaishou.com/',
    publishUrl: 'https://cp.kuaishou.com/article/publish/video',
    fileSelectors: ['input[type=file]'],
    /* 上一次没发完的草稿会弹「还有上次未发布的视频，是否继续编辑？」。
     * 不点掉它，整页被遮罩盖住，上传完也点不到发布，表现就是卡在「上传中」。 */
    dismissTexts: ['放弃'],
    titleSelectors: ['input[placeholder*="标题"]', 'input'],
    descSelectors: ['div[contenteditable="true"]', 'textarea'],
    /* 底部红色按钮就是「发布」，点了直接发。注意「立即发布」是发布设置里的
     * 发布时间单选项，点它只是选了个单选框 —— 之前把它放在第一位，点了半天
     * 页面根本不会发出去，日志却显示「已点击发布」。 */
    submitTexts: ['发布', '确认发布'],
    /* 一进页面就有「作品信息 1/4」新手引导挡着，必须先点掉 */
    guideTexts: ['下一步', '知道了', '我知道了', '开始使用', '跳过'],
    successHints: ['发布成功', '已发布', '作品管理'],
  },
  xhs: {
    name: '小红书',
    /* 分区名必须和 main.js 的 LOGIN_SITES.xiaohongshu 一致（那边是完整词，
     * 不是缩写）。不一致的后果很具体：用户在「找片」里登过小红书，来发布
     * 还得再扫一次码，用户会以为是 bug。 */
    partition: 'persist:vsx-login-xiaohongshu',
    domain: 'xiaohongshu.com',
    cookieMark: 'web_session',
    loginUrl: 'https://creator.xiaohongshu.com/',
    publishUrl: 'https://creator.xiaohongshu.com/publish/publish',
    // 发布页要先点「上传视频」tab 才会出 input
    preTexts: ['上传视频'],
    fileSelectors: ['input[type=file]'],
    titleSelectors: ['input[placeholder*="标题"]', 'input[placeholder*="填写标题"]'],
    descSelectors: ['div[contenteditable="true"]', '.ql-editor', 'textarea'],
    /* 提交键是「发布笔记」，而且侧边栏有同名导航 —— 点击必须从后往前找，
     * 见 clickByText 的 opts.last。 */
    submitTexts: ['发布笔记', '发布'],
    /* 本平台的发布键在 closed shadow DOM 里（<xhs-publish-btn>），按文字找不到 */
    submitHost: 'xhs-publish-btn',
    /* 成功时是「发布成功」浮层，随后跳到笔记管理；页面里没有「作品管理」这个词 */
    successHints: ['发布成功', '发布完成', '笔记已发布'],
  },
}

/* ---------------------------------------------------------- 小工具 */
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

/** 随机整数 [a, b]，让延迟不那么机械 */
function jitter(a, b) {
  const lo = Math.min(a, b)
  const hi = Math.max(a, b)
  return lo + Math.floor(Math.random() * (hi - lo + 1))
}

/** 去掉平台不认的字符，截断到 45 字。
 *
 * 以前只处理「把 # 从正文里拿掉」。2026-11-13 补全：视频号会把含 # @ 的标题
 * 判成「特殊字符」直接拒发 —— 但前端已经洗过一遍，这里再兜一道是因为
 * 用户可能在标题框里手打一个 #，或者用老草稿（localStorage 里存着旧标题）。
 * 发布前的最后一道防线，漏了就是白填一小时文案。
 */
function normalizeTitle(s) {
  let t = String(s || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\s]+\n+/g, ' ')
    .replace(/\n+/g, ' ')
    /* 2026-11-18 用户要求「除了文字和数字其他不能有」。
     * 上一版还留着《》【】、。：；这些「平台都认」的符号，结果照样被卡。
     * 发布前最后一道防线，按最保守的来：只留汉字、字母、数字、空格。 */
    .replace(/[^\u4e00-\u9fa5\u3007a-zA-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return t.slice(0, 45)
}

/* 当前发布任务：用来支持 abort */
let currentJob = null

/* 正在跑的批量发布数。给主进程判断「现在能不能退出」用：
 * 一键发布时会连着开关好几个窗口，最后一个窗口关掉时不能让整个应用跟着退出。 */
let manyRunning = 0

/** 有发布任务在跑吗？主进程 window-all-closed 里要问这一句。 */
function isBusy() {
  return !!currentJob || manyRunning > 0
}

/* 顺序发布的「批次令牌」。abort 时把它 +1，正在跑的 publishMany 每一轮开头
 * 比对一次就知道该收手了 —— 光靠关窗口只能停下「当前这一个」，
 * 后面的平台还会接着开窗口，用户点了中断却看见新窗口又冒出来。 */
let manyToken = 0

function abort() {
  manyToken++
  if (currentJob && currentJob.w && !currentJob.w.isDestroyed()) {
    try {
      currentJob.aborted = true
      currentJob.w.close()
    } catch (e) {}
  }
  /* 这里**不能**把 currentJob 置空。publish() 的上传循环每 2 秒读一次
   * currentJob.aborted，置空之后那一句会抛 "Cannot read properties of null"，
   * 用户点「中断」看到的就是这行英文。清引用交给 publish 的 finally。 */
}

/* ---------------------------------------------- 浏览器指纹与加载诊断 */
/**
 * 统一的浏览器指纹。登录窗口和发布窗口**必须用同一个**。
 *
 * 之前登录窗口没设 UA（拿到的是 Electron 默认值，里面带 "Electron/33.x"），
 * 发布窗口却设成了纯 Chrome UA。同一个持久分区里的 cookie，
 * 先在「Electron」指纹下登录、再在「Chrome」指纹下使用，
 * 平台的风控很容易当成会话异常 —— 表现就是登录成功，一打开发布页全白。
 * 顺带：Electron 默认 UA 本身就容易被拦。
 */
function buildUA() {
  const v = process.versions.chrome || '130.0.0.0'
  return (
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
    + `Chrome/${v} Safari/537.36`
  )
}

/** 看页面现在到底是什么状态。白屏不是"没加载完"，多数是加载完但正文是空的。 */
async function pageState(t) {
  const wc = docWc(t)
  const frame = isDoc(t) ? t.frame : (wc.mainFrame || null)
  const js = `(() => {
    const b = document.body;
    const t = b ? (b.innerText || '') : '';
    return {
      url: location.href,
      title: document.title,
      len: t.length,
      text: t.replace(/\\s+/g, ' ').slice(0, 400),
      inputs: document.querySelectorAll('input,textarea,[contenteditable="true"]').length,
      fileInputs: document.querySelectorAll('input[type=file]').length,
      buttons: Array.from(document.querySelectorAll('button,[role="button"]'))
        .filter(x => x.getClientRects().length)
        .map(x => (x.innerText || '').trim())
        .filter(Boolean).slice(0, 10),
    };
  })()`
  /* executeJavaScript 在页面主线程被长任务占住时会一直不返回。
   * 不给超时的话，白屏诊断自己反而成了新的卡死点。 */
  try {
    const r = await Promise.race([
      frame.executeJavaScript(js, true),
      new Promise((_, rej) => setTimeout(() => rej(new Error('页面无响应（取值超时）')), 5000)),
    ])
    /* url 一律给**顶层**地址：登录页判定看的是它（iframe 的地址永远是 /micro/...）。
     * frameUrl 另外带上，排查时能看出来读的是哪个文档。 */
    return Object.assign({}, r, { url: wc.getURL() || r.url, frameUrl: r.url })
  } catch (e) {
    plog('pageState error: ' + String((e && e.message) || e))
    return { url: '', frameUrl: '', title: '', len: 0, inputs: 0, fileInputs: 0, text: '', buttons: [], error: String((e && e.message) || e) }
  }
}

/**
 * iframe 在主文档里的位置。iframe 里的 getBoundingClientRect 是相对它自己的，
 * 真实鼠标事件用的是页面坐标，两者差的就是这个偏移。
 */
async function frameOffset(wc, marker) {
  const off = await evalJs(wc, `(() => {
    const m = ${JSON.stringify(marker)};
    const all = Array.from(document.querySelectorAll('iframe'));
    for (const f of all) {
      const s = String(f.src || '') + ' ' + String(f.getAttribute('data-src') || '');
      if (s.indexOf(m) < 0) continue;
      const r = f.getBoundingClientRect();
      return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
    }
    return { x: 0, y: 0, w: 0, h: 0 };
  })()`)
  return off || { x: 0, y: 0, w: 0, h: 0 }
}

/**
 * 找到真正装着表单的那个文档。
 * 没有 frameMatch 的平台直接返回主文档（一行行为都不变）；
 * 视频号要等 iframe 里出现上传框/正文，才算找到。
 */
async function pickDoc(wc, p, budget) {
  if (!p || !p.frameMatch) return { wc, frame: wc.mainFrame, off: { x: 0, y: 0, w: 0, h: 0 } }

  const end = Date.now() + (budget || 15000)
  while (Date.now() < end) {
    let frames = []
    try { frames = wc.mainFrame.framesInSubtree || [] } catch (e) { frames = [] }
    for (const f of frames) {
      if (!f || f === wc.mainFrame) continue
      if (String(f.url || '').indexOf(p.frameMatch) < 0) continue
      const s = await f.executeJavaScript(`(() => {
        const b = document.body; const t = b ? (b.innerText || '') : '';
        return { len: t.length, files: document.querySelectorAll('input[type=file]').length };
      })()`, true).catch(() => null)
      if (!s) continue
      if (s.files > 0 || s.len > 60) {
        const off = await frameOffset(wc, p.frameMatch)
        plog(`pickDoc frame ok url=${String(f.url).slice(0, 90)} len=${s.len} files=${s.files} off=${off.x},${off.y} ${off.w}x${off.h}`)
        return { wc, frame: f, off }
      }
    }
    await sleep(500)
  }
  plog('pickDoc: 没等到表单 iframe，退回主文档')
  return { wc, frame: wc.mainFrame, off: { x: 0, y: 0, w: 0, h: 0 } }
}

/**
 * 等页面真的渲染出来，而不是「load 完了就当好了」。
 *
 * 抖音实测：loadURL resolve 之后正文只有 6 个字、零个输入框 —— 那是 SPA 的空壳，
 * 前端还在 hydration。老代码固定睡 2.5 秒就读一遍，读到的就是那个空壳，
 * 于是走进「白屏兜底 → 还空 → 判定没登录」，用户看到的是「明明登录了却发不出去」。
 * 这里改成轮询：只要有上传框、或者正文够长、或者已经跳到登录页，就立刻返回。
 */
async function waitReady(wc, p, doc, budget) {
  const end = Date.now() + (budget || 20000)
  let st = null
  while (Date.now() < end) {
    if (p.frameMatch) {
      /* iframe 平台边等边重新定位：表单是在主文档渲染完之后才挂进去的 */
      doc = await pickDoc(wc, p, 2500)
    }
    st = await pageState(doc)
    if (st) {
      if (st.fileInputs > 0) return { doc, st }
      if (loginUrlHit(st.url) || loginTextHit(st.text)) return { doc, st }
      if (st.len > 200) return { doc, st }
    }
    await sleep(700)
  }
  return { doc, st }
}

/**
 * 加载失败时别留一个纯白窗口给用户猜，把原因写在窗口里。
 *
 * ★ 绝对不要在这里用 wc.loadURL(...) 换页面。
 *   实测（2026-11-12 用户一键发布到小红书）：平台 302 到登录页，导航被 abort，
 *   loadPage 抛 ERR_ABORTED (-3)，紧接着这里 loadURL 一个 data: 页面，
 *   Electron 主进程当场访问违例崩溃（事件查看器 0xc0000005，错误模块是 exe 自己），
 *   用户看到的就是「轮到小红书整个应用退出」。
 *   改成在当前文档里直接换掉 DOM —— 一次导航都不发，绕开整条崩溃路径。
 */
async function showDiag(w, lines) {
  const wc = w && w.webContents
  if (!wc) return
  const safe = String(lines)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  const body = `<div style="font:14px/1.7 'Microsoft YaHei',system-ui;padding:28px;color:#333">
    <h2 style="margin:0 0 12px">页面没能正常打开</h2>
    <pre style="white-space:pre-wrap;background:#f6f6f6;padding:14px;border-radius:8px;font-size:13px">${safe}</pre>
    <p style="color:#888;font-size:13px">这个窗口可以直接关掉。处理完再点一次「开始发布」。</p>
    </div>`
  const firstLine = String(lines).split('\n')[0].slice(0, 60)
  try {
    const ok = await Promise.race([
      wc.executeJavaScript(
        `(() => {
          try {
            document.documentElement.innerHTML =
              ${JSON.stringify(`<head><meta charset="utf-8"><title>发布失败</title></head><body style="margin:0;background:#fff">` + body + '</body>')};
            return true;
          } catch (e) { return false }
        })()`,
        true
      ),
      new Promise((r) => setTimeout(() => r('timeout'), 3000)),
    ])
    /* 渲染进程已经没了的话，DOM 注入会失败 —— 那时候至少把原因放在窗口标题上，
     * 别再留一个全白的窗让用户猜。 */
    try { w.setTitle(ok === true ? '发布失败：' + firstLine : '发布失败（详见 publish.log）') } catch (e) {}
    if (ok !== true) plog('showDiag inject not confirmed: ' + String(ok))
  } catch (e) {
    plog('showDiag failed: ' + String((e && e.message) || e))
  }
}

/**
 * 加载页面，带超时和失败捕获。
 * 原来的写法是裸 `await w.loadURL(...)`：加载失败会抛到外层 catch，
 * 但那时窗口已经开出来了，用户看到的是一个永远空白的窗口，
 * 根本不知道是网络、代理还是被拦。
 */
async function loadPage(w, url, timeoutMs = 30000) {
  const wc = w.webContents
  let fail = null
  const onFail = (e, code, desc, u, isMain) => {
    if (isMain !== false) fail = `${code} ${desc || ''}`.trim()
  }
  wc.on('did-fail-load', onFail)
  let timer = null
  try {
    await Promise.race([
      w.loadURL(url),
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(new Error('加载超时')), timeoutMs)
      }),
    ])
    return { ok: true }
  } catch (e) {
    return { ok: false, error: fail || String((e && e.message) || e) }
  } finally {
    clearTimeout(timer)
    wc.removeListener('did-fail-load', onFail)
  }
}

/* ----------------------------------------------------- CDP / JS 封装 */
/** 挂上 CDP。已挂就跳过；失败不抛，返回 false */
async function attachCdp(wc) {
  try {
    wc.debugger.attach('1.3')
  } catch (e) {
    // 已经 attached 会报错，其它也忽略
  }
  /* DOM.enable 之后 querySelector / setFileInputFiles 才在确定的状态下工作。
   * 不 enable 有时候也能跑，但成不成取决于调用顺序 —— 这种「看运气」的写法
   * 在真机上表现为「同一个包有时能发、有时找不到上传框」，最难查。 */
  try { await wc.debugger.sendCommand('DOM.enable', {}) } catch (e) {}
  /* Runtime.enable 会把**每一个 frame（含 iframe）**的默认上下文以事件形式发出来，
   * 收下来才能进 iframe 塞文件。enable 之前就把监听挂好，否则会漏掉先创建的那几个。 */
  try { wc.debugger.removeListener('message', onCdpMessage) } catch (e) {}
  try { wc.debugger.on('message', onCdpMessage) } catch (e) {}
  try { await wc.debugger.sendCommand('Runtime.enable', {}) } catch (e) {}
  try { return !!wc.debugger.isAttached() } catch (e) { return false }
}

async function detachCdp(wc) {
  try { wc.debugger.removeListener('message', onCdpMessage) } catch (e) {}
  try { wc.debugger.detach() } catch (e) {}
  ctxMap.clear()
}

async function cdp(t, method, params) {
  const wc = docWc(t)
  try {
    return await wc.debugger.sendCommand(method, params || {})
  } catch (e) {
    return null
  }
}

/* CDP 的 executionContext 表：iframe 里塞文件要靠它拿到 objectId。
 * DOM.getDocument 只返回**主文档**，进不去 iframe —— 这是视频号那批问题的技术根源。 */
const ctxMap = new Map()

/* 文件选择框的等待器。抖音封面的「上传封面」是个真按钮，点了会弹系统选文件框；
 * 我们不去猜它绑的是哪个隐藏 input，而是让 CDP 截住这次弹框、拿到它对应的
 * backendNodeId，再把文件塞进去 —— 这等于「用户点了上传、选了文件」，
 * React 的 onChange 一定会触发。比起盲塞 input[type=file]，这条路稳得多。 */
let fileChooserWaiter = null

function onCdpMessage(event, method, params) {
  if (method === 'Runtime.executionContextCreated' && params && params.context) {
    ctxMap.set(params.context.id, params.context)
  } else if (method === 'Runtime.executionContextDestroyed' && params) {
    ctxMap.delete(params.executionContextId)
  } else if (method === 'Runtime.executionContextsCleared') {
    ctxMap.clear()
  } else if (method === 'Page.fileChooserOpened' && fileChooserWaiter) {
    const w = fileChooserWaiter
    fileChooserWaiter = null
    w(params || {})
  }
}

/** 等下一次文件选择框被打开。超时返回 null，别把发布流程挂住。 */
function waitFileChooser(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { fileChooserWaiter = null; resolve(null) }, ms)
    fileChooserWaiter = (params) => { clearTimeout(timer); resolve(params) }
  })
}

/**
 * 「在哪个文档里干活」的抽象。
 *
 * 多数平台整页就是一张表单，直接在主文档上操作（doc.wc + 主 frame）。
 * 视频号把表单塞在 iframe 里，主文档是个空壳 —— 这时候必须把 JS 丢进
 * 那个 iframe 执行，鼠标坐标还要补上 iframe 在主文档里的偏移。
 * 下面这些函数统一接受「doc」，doc 就是 { wc, frame, off }。
 */
function isDoc(t) {
  return !!(t && t.frame)
}

/** 同一个报错只记一次，避免 90 秒轮询把日志刷爆 */
const evalErrSeen = new Set()

/** 在指定文档里跑一段 JS，出错返回 null。传 wc 也能用（老调用点） */
async function evalJs(t, code) {
  try {
    const frame = isDoc(t) ? t.frame : t.mainFrame
    if (!frame) return null
    return await frame.executeJavaScript(code, true)
  } catch (e) {
    /* 以前这里是纯 catch 吞咽 —— 结果「视频发出去了但程序说没成功」
     * 这种问题查了一下午。抛错必须留痕，注入代码自身的语法错误尤其隐蔽。 */
    const m = String((e && e.message) || e).slice(0, 160)
    if (!evalErrSeen.has(m) && evalErrSeen.size < 8) {
      evalErrSeen.add(m)
      plog('evalJs error: ' + m)
    }
    return null
  }
}

/** 鼠标事件 / CDP 命令。坐标偏移在调用处补，这里只负责拿到 wc */
function docWc(t) {
  return isDoc(t) ? t.wc : t
}

/**
 * CDP 把本地文件塞进 <input type=file>。
 *
 * 两条路，缺一不可：
 *  ① 按 executionContext 遍历（含 iframe）→ Runtime.evaluate 拿到 input 的
 *     objectId → DOM.setFileInputFiles({objectId})。视频号的表单在 iframe 里，
 *     只有这条能进去；DOM.getDocument 是**看不到 iframe 内容**的。
 *  ② 老路径：DOM.getDocument → querySelector → nodeId。给「表单就在主文档」的
 *     平台兜底，也保证之前调好的三个平台行为不变。
 */
async function setFileInput(t, filePath, selectors) {
  const wc = docWc(t)
  const sels = Array.isArray(selectors) ? selectors : [selectors]

  /* 优先在「目标文档」所在的那个 context 里找，找到就直接用；
   * 找不到再全量扫一遍 —— iframe 有时比主文档晚一点创建。 */
  const ctxs = Array.from(ctxMap.values())
  for (const c of ctxs) {
    for (const sel of sels) {
      const r = await cdp(wc, 'Runtime.evaluate', {
        expression: `document.querySelector(${JSON.stringify(sel)}) || null`,
        contextId: c.id,
      })
      const oid = r && r.result && r.result.objectId
      if (!oid) continue
      const ok = await cdp(wc, 'DOM.setFileInputFiles', { files: [filePath], objectId: oid })
      if (ok !== null && ok !== undefined) {
        plog(`setFileInput ctx=${c.id} frame=${(c.auxData && c.auxData.frameId) || '?'} sel=${sel}`)
        return true
      }
    }
  }

  const doc = await cdp(wc, 'DOM.getDocument')
  if (!doc || !doc.root) return false
  const rootId = doc.root.nodeId

  for (const sel of sels) {
    const q = await cdp(wc, 'DOM.querySelector', { nodeId: rootId, selector: sel })
    if (q && q.nodeId) {
      await cdp(wc, 'DOM.setFileInputFiles', { files: [filePath], nodeId: q.nodeId })
      return true
    }
  }
  // 兜底：先给第一个 input[type=file] 设个 id，再用它查
  await evalJs(
    t,
    `(()=>{const i=document.querySelector('input[type=file]');if(i&&!i.id)i.id='__vsx_file';return !!i})()`
  )
  const q2 = await cdp(wc, 'DOM.querySelector', { nodeId: rootId, selector: '#__vsx_file' })
  if (q2 && q2.nodeId) {
    await cdp(wc, 'DOM.setFileInputFiles', { files: [filePath], nodeId: q2.nodeId })
    return true
  }
  return false
}

/**
 * 填普通 input/textarea。React/Vue 受控组件必须走原生 setter，
 * 直接 el.value= 不生效。
 */
async function fillInput(t, selectors, text) {
  const sels = Array.isArray(selectors) ? selectors : [selectors]
  for (const sel of sels) {
    const ok = await evalJs(
      t,
      `
      (()=>{
        const el=document.querySelector(${JSON.stringify(sel)});
        if(!el) return false;
        /* 兜底选择器 'input' 会命中任意输入框：隐藏的 file input、搜索框、
         * 各种开关。往这些里面写值既没用还可能把页面搞乱（实测小红书
         * 「标题填成功」其实写进了别的东西）。只接受可见的文本类输入框。 */
        if(el.tagName==='INPUT'){
          const t=(el.type||'text').toLowerCase();
          if(t!=='text'&&t!=='search') return false;
          if(el.disabled||el.readOnly) return false;
          if(!el.getClientRects().length) return false;
        }
        const proto = el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto,'value').set.call(el, ${JSON.stringify(text)});
        el.dispatchEvent(new Event('input',{bubbles:true}));
        el.dispatchEvent(new Event('change',{bubbles:true}));
        return true;
      })()
      `
    )
    if (ok) return true
  }
  return false
}

/**
 * 填富文本 / contenteditable。
 *
 * ★ 两条路，而且**必须验证写进去了没有**（2026-11-12 视频号真机教训）：
 *   execCommand('insertText') 在窗口没有焦点时是**静默失效**的 —— 返回 true，
 *   页面一个字都没有。视频号的「视频描述」是必填项，描述空着「发表」按钮
 *   永远是 disabled，表现就是「上传完成了却找不到可点的发布键」。
 *   所以：先走 execCommand，写完读 innerText 校验；空的话改成
 *   「真实鼠标点一下编辑器拿到焦点 → Ctrl+A 全选 → CDP Input.insertText 输入」，
 *   再校验一次。真打字走的是同一条输入法通路，Vue/React 一定收得到。
 */
async function fillEditor(t, selectors, text) {
  const sels = Array.isArray(selectors) ? selectors : [selectors]
  const verify = (sel) => evalJs(
    t,
    `(()=>{const el=document.querySelector(${JSON.stringify(sel)});
      if(!el) return 0;
      return ((el.innerText||el.textContent||el.value||'').replace(/\\s+/g,'')).length })()`
  )

  for (const sel of sels) {
    /* 同一个选择器常常命中好几个元素（隐藏的商品链接框、位置搜索框…）。
     * 只认「看得见 + 面积最大」的那个 —— 描述框永远是页面上最大的一块编辑区。
     * 选错元素的后果很隐蔽：往隐藏元素里写，校验也能过，页面上却一个字没有。 */
    const picked = await evalJs(t, `
      (()=>{
        const all=[...document.querySelectorAll(${JSON.stringify(sel)})];
        let best=null, area=0;
        for(const el of all){
          if(!el.getClientRects().length) continue;
          const r=el.getBoundingClientRect();
          const a=r.width*r.height;
          if(a>area){ area=a; best=el }
        }
        if(!best) return 0;
        for(const e of document.querySelectorAll('[data-vsx-ed]')) e.removeAttribute('data-vsx-ed');
        best.setAttribute('data-vsx-ed','1');
        return Math.round(area);
      })()
    `)
    if (!picked) continue
    const tag = '[data-vsx-ed]'

    const ok = await evalJs(
      t,
      `
      (()=>{
        const el=document.querySelector('${tag}');
        if(!el) return false;
        el.focus();
        let done=false;
        try{ done=document.execCommand('insertText', false, ${JSON.stringify(text)}); }catch(_){}
        if(!done){
          el.innerText=${JSON.stringify(text)};
          el.dispatchEvent(new InputEvent('input',{bubbles:true,data:${JSON.stringify(text)}}));
          el.dispatchEvent(new Event('change',{bubbles:true}));
        }
        return true;
      })()
      `
    )
    if (!ok) continue
    if ((await verify(tag)) > 0) return true
    plog(`fillEditor ${sel} execCommand 写了但页面是空的，改用真实输入`)
    if (await typeIntoEditor(t, tag, text)) return true
  }
  return false
}

/** 真实鼠标点一下（页面坐标，iframe 偏移由调用方补好） */
async function mouseClickAt(wc, x, y) {
  const base = { x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 }
  await cdp(wc, 'Input.dispatchMouseEvent', Object.assign({ type: 'mouseMoved' }, base, { button: 'none', clickCount: 0 }))
  await cdp(wc, 'Input.dispatchMouseEvent', Object.assign({ type: 'mousePressed' }, base))
  await sleep(jitter(50, 110))
  await cdp(wc, 'Input.dispatchMouseEvent', Object.assign({ type: 'mouseReleased' }, base))
}

/**
 * 像人一样往编辑器里打字：点进去（拿焦点）→ 全选 → 输入。
 * Input.insertText 不依赖 document.hasFocus()，比 execCommand 稳得多。
 */
async function typeIntoEditor(t, sel, text) {
  const wc = docWc(t)
  const ox = (t && t.off && t.off.x) || 0
  const oy = (t && t.off && t.off.y) || 0
  const box = await evalJs(t, `(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null;
    /* 先把编辑器滚到可见区域：不可见元素的坐标是负的/出屏的，点了没反应 */
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = el.getBoundingClientRect();
    return { x: r.left + Math.min(r.width / 2, 120), y: r.top + Math.min(r.height / 2, 16), w: r.width, h: r.height };
  })()`)
  if (!box || !box.w) return false

  await mouseClickAt(wc, box.x + ox, box.y + oy)
  await sleep(jitter(250, 450))
  /* 编辑器里可能有平台预填的东西，全选覆盖掉，别拼成两段 */
  await cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyDown', windowsVirtualKeyCode: 65, key: 'a', code: 'KeyA', modifiers: 2 })
  await cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 65, key: 'a', code: 'KeyA', modifiers: 2 })
  await sleep(120)
  await cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyDown', windowsVirtualKeyCode: 46, key: 'Delete', code: 'Delete' })
  await cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 46, key: 'Delete', code: 'Delete' })
  await sleep(120)
  /* 换行会让 contenteditable 走不同分支，先拍平成一行 */
  const flat = String(text || '').replace(/\s*\n+\s*/g, ' ').trim()
  await cdp(wc, 'Input.insertText', { text: flat })
  await sleep(400)
  const len = await evalJs(t, `(()=>{const el=document.querySelector(${JSON.stringify(sel)});
    return el ? ((el.innerText||el.textContent||'').replace(/\\s+/g,'')).length : 0 })()`)
  plog(`typeIntoEditor ${sel} len=${len} want=${flat.length}`)
  return typeof len === 'number' && len > 0
}

/**
 * 关掉输入框弹出的联想面板（话题 / 用户 / @）。
 *
 * 小红书在描述里打完 #剪辑 会弹出话题推荐浮层，正好盖住底部发布键。
 * 用户点了发布没反应，看起来像「按钮坏了」，其实是浮层把点击吃掉了。
 * Escape + 主动失焦最稳，不点空白处 —— 免得误触页面上的别的元素。
 */
async function closeDropdown(wc) {
  try {
    await cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyDown', windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' })
    await cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' })
  } catch (e) {}
  try {
    await evalJs(wc, `(()=>{ try{ if(document.activeElement&&document.activeElement.blur) document.activeElement.blur() }catch(e){} return true })()`)
  } catch (e) {}
  await sleep(400)
}

/**
 * 点「提交/发布」。和普通按文字点的区别有两处，都是被真机逼出来的：
 *
 * 1) 只认最内层元素。小红书的发布键外面裹了好几层 div 都带着同样的文字，
 *    el.click() 打到外层容器上，React 的 onClick 根本不触发 —— 按钮是红的、
 *    点下去毫无反应，日志里却写着「已点击发布」。
 * 2) 用真实鼠标事件（CDP Input.dispatchMouseEvent）点在元素中心，而不是
 *    JS 的 el.click()。这样和真人点击走同一条事件链，浮层遮挡、pointer-events
 *    这些情况都能被如实暴露出来，而不是「以为点到了」。
 */
/**
 * 页面上还能看见这些占位文字吗？
 *
 * 只回读元素 innerText 是不够的：有些富文本编辑器把内容写进一个隐藏的
 * 备用节点，读出来是满的，用户看到的却还是「添加作品描述」。
 * 按占位符判断最直接 —— 它还在，就说明人眼看到的还是空的。
 */
async function hasAnyText(t, words) {
  const arr = (words || []).filter(Boolean)
  if (!arr.length) return false
  const hit = await evalJs(t, `(()=>{
    const t=((document.body&&document.body.innerText)||'');
    const want=${JSON.stringify(arr)};
    for(const w of want){ if(t.indexOf(w)>=0) return w }
    return ''
  })()`)
  return hit || ''
}

/** 找出选择器里第一个「真的看得见」的元素选择器，用来做真实点击输入 */
async function firstVisibleSel(t, sels) {
  const arr = Array.isArray(sels) ? sels : [sels]
  for (const sel of arr) {
    const ok = await evalJs(t, `(()=>{
      const el=document.querySelector(${JSON.stringify(sel)});
      if(!el||!el.getClientRects().length) return false;
      const r=el.getBoundingClientRect();
      return r.width>40&&r.height>12;
    })()`)
    if (ok) return sel
  }
  return ''
}

/**
 * 设置封面。
 *
 * 抖音发布页有个「设置封面」，不点也能发（默认用第一帧），但那样出来的
 * 封面经常是一张黑屏或者糊掉的中景 —— 用户的原话是「还有一个设置封面」。
 * 点开以后挑系统给的推荐帧（第一张），确认，收工。
 *
 * 这一步只做「有就点，点完一定关掉」：如果确认键没找到就按 Escape 退出来。
 * 留在模态框里比不设封面糟糕得多 —— 模态框会挡住发布键。
 */
/** 封面编辑器还开着吗？返回它的可见正文（空串=已关）。
 *  判「关没关」不能只看 [role=dialog]：抖音那个编辑器挂在 class 带 coverControl
 *  的容器上，role 都不是，前面因此误判过一次「已打开」。 */
async function coverModalOpen(t) {
  const s = await evalJs(t, `
    (()=>{
      const ds=Array.from(document.querySelectorAll('[role="dialog"],[class*="modal"],[class*="Modal"],[class*="coverControl"],[class*="CoverEditor"],[class*="cover-editor"]'));
      for(const d of ds){
        if(!d.getClientRects().length) continue;
        const r=d.getBoundingClientRect();
        if(r.width<300||r.height<200) continue;
        const tx=(d.innerText||'').replace(/\\s+/g,' ').trim();
        if(/封面|截取/.test(tx)) return tx.slice(0,60);
      }
      return '';
    })()
  `)
  return s || ''
}

/**
 * 设置封面（抖音这类有「设置封面」小节的平台）。
 *
 * ★ 2026-11-13 重写：以前只敢「点平台给的推荐帧」，因为封面编辑器里点「完成」
 * 三次都关不掉，怕弹窗压住发布键。实测把结构看清楚之后发现两件事：
 *   1) 编辑器里真的有「上传封面」入口（input[type=file]，accept=image/*），
 *      DOM.setFileInputFiles 能直接塞本地图片，不用去动那个裁剪画布；
 *   2) 「完成」按钮是真实可点的（.dy-creator-content-modal-wrap 里的 button），
 *      之前点不动是因为 AI 推荐封面一直卡在「生成中」、按钮被这个任务挡住。
 * 现在改成：有我们自己的封面图就上传它 → 点完成 → 确认弹窗真关了；
 * 任何一步不成立就退回原来的「点推荐帧」，再不行就跳过 —— 绝不把弹窗留给发布。
 */
async function coverEditorInfo(t) {
  return await evalJs(
    t,
    `
    (()=>{
      const vis=(el)=>el.getClientRects().length>0;
      let box=null;
      for(const d of document.querySelectorAll('[class*="content-modal-wrap"],[role="dialog"],[class*="modal"],[class*="Modal"]')){
        if(!vis(d)) continue;
        const r=d.getBoundingClientRect();
        if(r.width<320||r.height<220) continue;
        /* 只要「封面」相关的那个：抖音的发布页本身也有 modal 类容器 */
        if(!/封面/.test(d.innerText||'')) continue;
        const area=r.width*r.height;
        if(!box||area>box.area) box={el:d,area,r};
      }
      if(!box) return {open:false};
      const find=(re, wide)=>{
        const pool=box.el.querySelectorAll(wide ? 'button,[role="button"],div,span' : 'button,[role="button"]');
        let best=null;
        for(const el of pool){
          if(!vis(el)) continue;
          const tx=(el.innerText||el.textContent||'').trim();
          if(!re.test(tx)||tx.length>12) continue;
          const q=el.getBoundingClientRect();
          if(q.width<10||q.height<10) continue;
          /* 取面积最小的那个：外层容器也包含这几个字，点它的正中心可能落在
           * 空白处（「上传封面」这个按钮就贴在预览图右下角，容器中心是画面中央） */
          const area=q.width*q.height;
          if(!best||area<best.area) best={x:Math.round(q.left+q.width/2), y:Math.round(q.top+q.height/2), t:tx, dis:!!el.disabled, area};
        }
        return best;
      };
      const files=[...box.el.querySelectorAll('input[type=file]')].filter(f=>/image/i.test(f.accept||''));
      return {
        open:true,
        done:find(/^完成$/),
        upload:find(/上传封面/, true),
        imgFiles:files.length,
        text:(box.el.innerText||'').replace(/\\s+/g,' ').slice(0,140),
      };
    })()
  `)
}

/**
 * 用本地图片当封面。
 *
 * @returns {Promise<boolean>} 真的设上了才 true
 *
 * 为什么先点一次「上传封面」区域：抖音的文件 input 平时是 hidden 的，
 * 只在点开这个区域后才处于「可接收文件」的状态。直接 setFileInputFiles
 * 有时候不触发 React 的 onChange —— 点一下再塞，成功率明显高。
 */
/** 发布页「设置封面」区块的现状：几个「选择封面」占位、有没有真的图。
 *  每个卡片贡献两个占位（外层 div 和里面的 span 都带这三个字），基数通常 6。
 *  设上封面之后占位会减少、背景图变成 url(...) —— 比「弹窗关没关」可靠得多。 */
async function coverCardState(t) {
  const r = await evalJs(
    t,
    `
    (()=>{
      let sec=null;
      for(const el of document.querySelectorAll('div,section')){
        const x=(el.innerText||'').trim();
        if(!x.startsWith('设置封面')) continue;
        const q=el.getBoundingClientRect();
        if(q.width<300) continue;
        if(!sec||q.width<sec.getBoundingClientRect().width) sec=el;
      }
      if(!sec) return null;
      const picks=[...sec.querySelectorAll('div,span')].filter(el=>/^选择封面$/.test((el.innerText||'').trim())).length;
      const imgs=[...sec.querySelectorAll('img')].filter(el=>{const q=el.getBoundingClientRect();return q.width>60&&q.height>40}).length;
      const bgs=[...sec.querySelectorAll('*')].filter(el=>/url\\(/.test(getComputedStyle(el).backgroundImage||'')).length;
      return {picks, imgs, bgs};
    })()
  `
  )
  return r || null
}

/** 只是数量版，给「打开编辑器之前」记基数用 */
async function coverCardPicks(t) {
  const s = await coverCardState(t)
  return s && typeof s.picks === 'number' ? s.picks : -1
}

async function setCoverFromFile(t, jpgFile) {
  if (process.env.VSX_SKIP_COVER === '1') { plog('cover: 调试开关跳过'); return false }
  const wc = docWc(t)
  const ox = (t && t.off && t.off.x) || 0
  const oy = (t && t.off && t.off.y) || 0

  /* 打开之前先数一下有几个「选择封面」占位，后面好比较。
   * 已经是 0 说明这条已经设过封面（草稿恢复），不用再来一遍。 */
  const beforePicks = await coverCardPicks(t)
  if (beforePicks === 0) { plog('cover: 卡片上已经有封面了，不动'); return true }

  /* ① 打开编辑器：点卡片里的「选择封面」 */
  const pos = await evalJs(
    t,
    `
    (()=>{
      for(const el of document.querySelectorAll('div,span')){
        if((el.innerText||'').trim()!=='选择封面') continue;
        if(!el.getClientRects().length) continue;
        const r=el.getBoundingClientRect();
        if(r.width<8||r.height<8) continue;
        return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)};
      }
      return null;
    })()
  `
  )
  if (!pos) { plog('cover: 没有「选择封面」，跳过上传'); return false }
  await mouseClickAt(wc, pos.x + ox, pos.y + oy)
  plog(`cover: 打开封面编辑器 @${pos.x},${pos.y}`)
  await sleep(jitter(2200, 3200))

  let info = await coverEditorInfo(t)
  if (!info || !info.open) { plog('cover: 编辑器没打开'); return false }
  plog(`cover: 编辑器已开 imgFiles=${info.imgFiles} text=${String(info.text || '').slice(0, 60)}`)

  /* ② 把文件塞进去。
   *
   * 优先走「点上传封面 → 截住系统文件框」这条路：抖音那个黑色「上传封面」
   * 按钮才是正经入口，它绑定的 input 是动态创建的，直接 querySelector
   * 找到的那几个 hidden input 塞进去，React 根本不认（不报错、也没效果）。
   * 截不到文件框才退回盲塞 —— 至少有种平台是这么工作的。 */
  let set = false
  if (info.upload) {
    await cdp(t, 'Page.enable')
    await cdp(t, 'Page.setInterceptFileChooserDialog', { enabled: true })
    const chooser = waitFileChooser(9000)
    await mouseClickAt(wc, info.upload.x + ox, info.upload.y + oy)
    plog(`cover: 点「上传封面」@${info.upload.x},${info.upload.y}`)
    const ev = await chooser
    await cdp(t, 'Page.setInterceptFileChooserDialog', { enabled: false })
    if (ev && ev.backendNodeId) {
      const r = await cdp(t, 'DOM.setFileInputFiles', { backendNodeId: ev.backendNodeId, files: [jpgFile] })
      set = r !== null && r !== undefined
      plog(`cover: 截住文件框 backendNodeId=${ev.backendNodeId} set=${set}`)
    } else {
      plog('cover: 没等到文件选择框，退回直接塞 hidden input')
    }
  }
  for (let i = 0; i < 2 && !set; i++) {
    set = await setFileInput(t, jpgFile, [
      'input[type=file][accept*="image"]',
      'input[accept*="image"]',
    ])
    if (!set) await sleep(1200)
  }
  if (!set) {
    plog('cover: 找不到图片上传口，退回推荐帧')
    await closeCoverEditor(t)
    return false
  }
  plog('cover: 文件已塞进去，等上传')
  /* 留一张上传后立刻的现场：封面这一套是「点了有反应、但没效果」的重灾区，
   * 光看日志分不清是图没进画布还是按钮没生效。 */
  await sleep(2000)
  await shot(wc, 'cover-uploaded')

  /* ③ 等图片处理完。抖音要把图传到自己的 CDN 再画到预览画布上，
   *    这段时间点「完成」是关不掉的（实测连点三次、每次隔 2 秒都不动）。
   *    判据用「预览画布上出现了新图」，等不到也给足时间再点。 */
  const before = await evalJs(
    t,
    `(()=>[...document.querySelectorAll('[class*="content-modal"] img')].filter(x=>x.getClientRects().length&&x.naturalWidth>60).length)()`
  )
  let ready = false
  for (let i = 0; i < 15; i++) {
    await sleep(1500)
    const n = await evalJs(
      t,
      `(()=>[...document.querySelectorAll('[class*="content-modal"] img')].filter(x=>x.getClientRects().length&&x.naturalWidth>60).length)()`
    )
    if (typeof n === 'number' && n > (before || 0)) { ready = true; break }
  }
  plog(`cover: 预览图 ${ready ? '已出现' : '没等到'}（before=${before}）`)
  /* 图还没上完就点完成 = 白点。多给 3 秒，比失败重来一遍便宜。 */
  if (!ready) await sleep(3000)

  /* ④ 点「完成」并确认弹窗关了 */
  const closed = await finishCoverEditor(t)
  if (!closed) {
    plog('cover: 点了完成但弹窗没关，再试一次')
    await finishCoverEditor(t)
  }
  /* ⑤ 回发布页确认封面真的换了。三种迹象任一成立就算设上：
   *    占位变少 / 卡片里出现缩略图 / 卡片背景图变成 url(...)。
   *    只看弹窗关没关不够 —— 关了也可能是「取消」，封面还是原样。 */
  await sleep(1200)
  /* 收尾再确认一次：引导框要是还挂着，后面点发布会被这层遮罩吃掉。 */
  if (await dismissVerticalGuide(t)) plog('cover: 收尾又关掉一次引导框')

  /* ⑥ 等封面编辑器自己收起来。
   *    点「完成」之后编辑器会先变成全灰（按钮全禁用）保存几秒，再自己消失。
   *    这段时间里它是一层全屏遮罩 —— 不等它走就点发布，等于点了个空气。
   *    等不到就自己关掉，绝不留着。 */
  for (let i = 0; i < 8; i++) {
    const info = await coverEditorInfo(t)
    if (!info || !info.open) break
    await sleep(1200)
  }
  const stillOpen = await coverEditorInfo(t)
  if (stillOpen && stillOpen.open) {
    plog('cover: 编辑器还没收，手动关')
    await closeCoverEditor(t)
  }
  /* 卡片状态放在最后取：编辑器没关时页面还在灰罩里，读到的可能是旧值。 */
  const after = await coverCardState(t)
  const ok = !!after && (
    (beforePicks >= 0 && after.picks >= 0 && after.picks < beforePicks)
    || after.imgs > 0 || after.bgs > 0
  )
  plog(`cover: 发布页卡片 ${JSON.stringify(after)}（之前占位 ${beforePicks}）→ ${ok ? '设上了' : '看起来没换'}`)
  return ok
}

/**
 * 关掉「设置竖封面获更多流量」那个引导框。
 *
 * 这个框只在横封面**设置成功**之后才弹，所以它出现其实是好消息。
 * 但它是一层全屏遮罩，不关掉后面连发布键都点不到 —— 用户看到的现象是
 * 「封面没设上」+「点了发布没反应」，其实是同一个东西。
 *
 * @returns {Promise<boolean>} 真的见到并关掉了才 true
 */
async function dismissVerticalGuide(t) {
  const wc = docWc(t)
  const ox = (t && t.off && t.off.x) || 0
  const oy = (t && t.off && t.off.y) || 0

  const probe = `
    (()=>{
      const vis=(el)=>el.getClientRects().length>0;
      /* 判「引导框在不在」看整页文字就够了。之前是去找「含设置竖封面+更多流量」
       * 的最小容器再在它里面找按钮 —— 结果最小容器恰好只包住标题那行字，
       * 按钮在它外面，于是永远「找不到暂不设置」。 */
      const bodyText=document.body.innerText||'';
      if(!/设置竖封面获更多流量|设置竖封面.{0,6}更多流量/.test(bodyText)) return null;
      /* 「暂不设置」这四个字全站只有这一处，直接全局找，取面积最小的那个 */
      let best=null;
      for(const el of document.querySelectorAll('button,[role="button"],div,span')){
        if(!vis(el)) continue;
        const tx=(el.innerText||'').trim();
        if(!/^(暂不设置|暂不|以后再说|跳过)$/.test(tx)) continue;
        const r=el.getBoundingClientRect();
        if(r.width<10||r.height<10) continue;
        const area=r.width*r.height;
        if(!best||area<best.area) best={x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2), t:tx, area};
      }
      return best || {guide:true};
    })()
  `

  /* 引导框的容器比按钮早渲染出来 —— 实测抓到过「容器在了、按钮还没有」的瞬间。
   * 那时候如果直接按 Escape，框是关不掉的（它不是普通 modal），
   * 却会被上层当成「已关掉」，最后发布键被这层遮罩挡着，点了没反应。
   * 所以看到容器但没按钮就等一等，最多等 4 轮。 */
  let hit = await evalJs(t, probe)
  for (let attempt = 0; attempt < 5; attempt++) {
    if (!hit) return false
    if (hit.x) {
      await mouseClickAt(wc, hit.x + ox, hit.y + oy)
      plog(`cover: 点「${hit.t}」关掉竖封面引导框`)
      await sleep(jitter(1200, 1800))
      return true
    }
    await sleep(1200)
    hit = await evalJs(t, probe)
  }
  plog('cover: 引导框在但找不到「暂不设置」，尝试点右上角关闭')
  const x = await evalJs(
    t,
    `
    (()=>{
      const vis=(el)=>el.getClientRects().length>0;
      for(const el of document.querySelectorAll('[class*="close"],[class*="Close"],button')){
        if(!vis(el)) continue;
        const tx=(el.innerText||'').trim();
        const aria=String(el.getAttribute('aria-label')||'');
        const cls=String(el.className||'');
        if(!(/close|Close/.test(cls)||/关闭/.test(tx)||/close/i.test(aria))) continue;
        const r=el.getBoundingClientRect();
        if(r.width<8||r.height<8) continue;
        if(r.top>420) continue;   /* 只认顶部那一排，别点到正文里的东西 */
        return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)};
      }
      return null;
    })()
  `
  )
  if (x) {
    await mouseClickAt(wc, x.x + ox, x.y + oy)
    await sleep(jitter(1200, 1800))
  }
  return true
}

/** 点「完成」→ 关掉后续引导框 → 确认编辑器收起来了 */
async function finishCoverEditor(t) {
  const wc = docWc(t)
  const ox = (t && t.off && t.off.x) || 0
  const oy = (t && t.off && t.off.y) || 0
  for (let i = 0; i < 10; i++) {
    /* 先看有没有竖封面引导框：它出现 = 横封面已经生效。
     * 放在最前面是因为它会盖住整个编辑器，让 coverEditorInfo 误判成
     * 「编辑器还开着但找不到完成」—— 之前就是在这里白按了一次 Escape。 */
    if (await dismissVerticalGuide(t)) {
      plog('cover: 出现竖封面引导框（说明横封面已生效），已关掉')
      return true
    }
    const info = await coverEditorInfo(t)
    if (!info || !info.open) return true
    if (!info.done) { plog('cover: 没找到「完成」'); break }
    /* 「完成」在上传后有一段时间是禁用的（图还在平台侧处理，按钮灰着）。
     * 实测这时候点它完全没反应，连点三次也白点 —— 必须等它自己亮。
     * 最长等 20 秒；等不来就 Escape 退出，至少别挡住发布键。 */
    if (info.done.dis) {
      plog('cover: 「完成」还是灰的，等它亮')
      await sleep(2000)
      continue
    }
    /* 先用 DOM 的 click()：抖音这几个按钮是 React 合成事件，
     * 坐标点击偶尔打在子元素上（图标 <svg> 盖住文字），点了等于没点。
     * click() 一定派发到按钮本身上，命中率高得多；不行再用坐标。 */
    const byText = await clickByText(t, ['完成'])
    if (!byText) await mouseClickAt(wc, info.done.x + ox, info.done.y + oy)
    plog(`cover: 点完成 ${byText ? 'DOM.click' : '@' + info.done.x + ',' + info.done.y} (第 ${i + 1} 次)`)
    /* 点完要等够：实测第 3 次点完还要 5 秒弹窗才真的收起来，
     * 等 2 秒就判「没关」会白点两次。竖封面引导框也是延迟弹的，
     * 所以这里多给几轮机会，别在它出现之前就急着判定失败。 */
    for (let w = 0; w < 3; w++) {
      await sleep(w === 0 ? jitter(2600, 3800) : 1800)
      if (await dismissVerticalGuide(t)) {
        plog('cover: 出现竖封面引导框（说明横封面已生效），已关掉')
        return true
      }
      const st2 = await coverEditorInfo(t)
      if (!st2 || !st2.open) return true
    }

    /* 有的平台会再弹一个「确定裁切吗」，看到就点 */
    const extra = await evalJs(
      t,
      `
      (()=>{
        for(const el of document.querySelectorAll('button,[role="button"]')){
          if(!el.getClientRects().length||el.disabled) continue;
          const tx=(el.innerText||'').trim();
          if(!/^(确定|确认|继续|保存)$/.test(tx)) continue;
          const r=el.getBoundingClientRect();
          if(r.width<10||r.height<10) continue;
          return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2), t:tx};
        }
        return null;
      })()
    `
    )
    if (extra) {
      await mouseClickAt(wc, extra.x + ox, extra.y + oy)
      plog(`cover: 二次确认「${extra.t}」`)
      await sleep(jitter(1200, 1800))
    }
  }
  const fin = await coverEditorInfo(t)
  if (!fin || !fin.open) return true
  await closeCoverEditor(t)
  return false
}

/** 强行关掉封面编辑器（Escape）。留着弹窗会压住发布键。 */
async function closeCoverEditor(t) {
  const wc = docWc(t)
  for (let i = 0; i < 3; i++) {
    try {
      await cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyDown', windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' })
      await cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' })
    } catch (e) {}
    await sleep(900)
    const info = await coverEditorInfo(t)
    if (!info || !info.open) return true
  }
  plog('cover: Escape 也关不掉')
  return false
}

async function setCoverIfAny(t, p) {
  if (process.env.VSX_SKIP_COVER === '1') { plog('cover: 调试开关跳过'); return false }
  if (!p.coverTexts || !p.coverTexts.length) return false

  const probe = `
    (()=>{
      let sec=null;
      for(const el of document.querySelectorAll('div,section')){
        const x=(el.innerText||'').trim();
        if(!x.startsWith('设置封面')) continue;
        const r=el.getBoundingClientRect();
        if(r.width<300) continue;
        if(!sec||r.width<sec.getBoundingClientRect().width) sec=el;
      }
      if(!sec) return { found:false };
      const picks=[...sec.querySelectorAll('div,span')].filter(el=>/^选择封面$/.test((el.innerText||'').trim())).length;
      const recs=[];
      for(const el of sec.querySelectorAll('img,canvas')){
        const q=el.getBoundingClientRect();
        if(q.width<50||q.height<30) continue;
        if(q.width>420||q.height>260) continue;
        recs.push({ x:Math.round(q.left+q.width/2), y:Math.round(q.top+q.height/2),
                    w:Math.round(q.width), h:Math.round(q.height), tag:el.tagName });
      }
      return { found:true, picks, recs:recs.slice(0,4) };
    })()
  `

  /* 推荐封面是异步生成的：页面先是几个「生成中」占位块，转好才变成 <img>。
   * 2026-11-13 实测抖音这边 AI 封面任务一直卡在「生成中」（等了 60 秒也没动），
   * 所以这里只等 5 秒 —— 有就点一下，没有立刻往下走，别让每次发布白等 15 秒。 */
  let st = null
  for (let i = 0; i < 2; i++) {
    st = await evalJs(t, probe)
    if (st && st.found && st.recs && st.recs.length) break
    await sleep(2500)
  }
  if (!st || !st.found) { plog('cover: 页面上没有设置封面小节，跳过'); return false }
  if (!st.recs || !st.recs.length) {
    plog(`cover: 还没生成出推荐封面（剩 ${st.picks} 个「选择封面」），跳过。少个封面只是少点流量，不拦发布。`)
    return false
  }

  const ox = (t && t.off && t.off.x) || 0
  const oy = (t && t.off && t.off.y) || 0
  const r0 = st.recs[0]
  await mouseClickAt(docWc(t), r0.x + ox, r0.y + oy)
  plog(`cover: 点了推荐封面 ${r0.w}x${r0.h} @${r0.x},${r0.y}`)
  await sleep(jitter(1200, 1900))

  /* 万一这一下把裁剪编辑器打开了，立刻退出去 —— 绝不给发布留弹窗 */
  if (await coverModalOpen(t)) {
    plog('cover: 点缩略图打开了编辑器，按 Escape 退出')
    try {
      const wc = docWc(t)
      await cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyDown', windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' })
      await cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' })
    } catch (e) {}
    await sleep(1200)
    if (await coverModalOpen(t)) { plog('cover: 退不出去，放弃封面'); await shot(docWc(t), 'cover-stuck'); return false }
    plog('cover: 已退出编辑器，放弃封面')
    return false
  }

  /* 设好没有？「选择封面」文案会消失、变成一张大图 */
  const after = await evalJs(t, probe)
  if (after && after.found && typeof after.picks === 'number' && after.picks < st.picks) {
    plog(`cover: 设置成功（选择封面 ${st.picks} → ${after.picks}）`)
    return true
  }
  plog(`cover: 点了但封面没变（选择封面 ${st.picks} → ${after && after.picks}），继续发布`)
  return false
}

async function clickSubmit(t, texts) {
  const wc = docWc(t)
  /* iframe 里的 getBoundingClientRect 是相对 iframe 视口的，
   * 真实鼠标事件要的是页面坐标，必须把 iframe 的偏移补上 ——
   * 不补的话点到的位置会高出「顶部标题栏」那么多，看起来点了其实落在空白处。 */
  const ox = (t && t.off && t.off.x) || 0
  const oy = (t && t.off && t.off.y) || 0
  const arr = Array.isArray(texts) ? texts : [texts]
  const pos = await evalJs(t, `
    (()=>{
      const want=${JSON.stringify(arr)};
      const inNav=(el)=>!!(el.closest && el.closest('nav,aside,header,[class*=sidebar],[class*=side-bar],[class*=sidemenu]'));
      const txt=(el)=>(el.innerText||el.textContent||'').trim();
      const cands=[];
      const raw=[];
      for(const el of document.querySelectorAll('button,[role="button"],a,div,span')){
        if(!el.getClientRects().length) continue;
        if(!want.includes(txt(el))) continue;
        if(el.disabled) continue;
        if(String(el.getAttribute('aria-disabled')||'')==='true') continue;
        raw.push(el);
        /* 导航区里的同名元素先排除（小红书的侧边栏就叫「发布笔记」）。
         * 但只能是「有别的候选时才排除」—— 视频号的「发表」键正好嵌在
         * 一个类名带 side 的容器里，硬排除的结果是候选池被清空，
         * 日志写「没找到可点的发布按钮」，实际按钮就在那儿亮着。
         * 所以下面 selected 为空时整体回退到 raw。 */
        if(!inNav(el)) cands.push(el);
      }
      const selected = cands.length ? cands : raw;
      if(!selected.length) return null;
      /* 两步，顺序不能反：
       *  ① 先只留「最内层」—— 没有同名子元素的那些。外层容器 .click() 打不出
       *     React 的 onClick，看着点了其实什么都没发生。
       *  ② 再按「越靠页面下方越像提交键」排序取第一个。
       * 之前把 ① 写成「取第一个是叶子的候选」，结果页脚按钮因为内部还有一层
       * span 被排除，反而挑中了左侧侧边栏里同名的「发布笔记」导航 —— 点了以后
       * 页面直接跳回空白上传页，刚传完的视频白传。 */
      const leaves=selected.filter((el)=>![...el.children].some((c)=>want.includes(txt(c))));
      const pool=leaves.length?leaves:selected;
      /* 打分而不是「谁最靠下就是谁」。实测的坑：快手底部真正那个红按钮旁边
       * 还有一堆小字标签，其中就有个 24x19 的 div 写着「发布」——按「最靠下」
       * 排序正好选中它，点完页面毫无反应，用户以为程序没点，就自己上手点了。
       * 真正的提交键有三个特征：够大、够宽、长着按钮的样子（button / role /
       * 类名带 btn/primary/submit/publish）。三个都沾的排前面。 */
      const score=(el)=>{
        const r=el.getBoundingClientRect();
        let s=0;
        if(r.width>=80&&r.height>=28) s+=40;
        else if(r.width>=48) s+=15;
        else s-=25;                                  // 24x19 那种小标签
        const tag=el.tagName;
        if(tag==='BUTTON') s+=30;
        if(String(el.getAttribute('role')||'')==='button') s+=20;
        const cls=String(el.className||'');
        if(/btn|button|primary|submit|publish|confirm/i.test(cls)) s+=25;
        const st=(()=>{try{return getComputedStyle(el)}catch(_){return null}})();
        if(st){
          const bg=st.backgroundColor||'';
          if(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/.test(bg)){
            const m=bg.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
            const lum=(Number(m[1])+Number(m[2])+Number(m[3]))/3;
            if(lum<90||lum>200) s+=12;               // 实色（黑/红/品牌色）更像主按钮
          }
        }
        // 越靠页面下方越像提交键，但只作微调，不能盖过「是不是按钮」这个主信号
        s += Math.min(15, Math.max(0, (r.top+r.height)/120));
        return s;
      };
      pool.sort((a,b)=>score(b)-score(a));
      const pick=pool[0];
      const all=pool.slice(0,8).map((el)=>{
        const q=el.getBoundingClientRect();
        return txt(el)+'@'+Math.round(q.left)+','+Math.round(q.top)+' '+Math.round(q.width)+'x'+Math.round(q.height)+'<'+el.tagName+'>';
      });
      /* 先滚到可见区再量坐标。视频号的表单很长，「发表」在首屏下面，
       * 不滚的话 rect.top 是 900+，鼠标事件点到了窗口外面 —— 看着点了，
       * 页面毫无反应，日志里还写着坐标。 */
      try { pick.scrollIntoView({ block: 'center', inline: 'nearest' }) } catch(_) {}
      const r=pick.getBoundingClientRect();
      return { text: txt(pick), x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2), w: Math.round(r.width), h: Math.round(r.height), all };
    })()
  `)
  if (!pos || !pos.text) return null
  const base = { x: pos.x + ox, y: pos.y + oy, button: 'left', clickCount: 1 }
  try {
    await cdp(wc, 'Input.dispatchMouseEvent', Object.assign({ type: 'mouseMoved' }, base, { button: 'none', clickCount: 0 }))
    await cdp(wc, 'Input.dispatchMouseEvent', Object.assign({ type: 'mousePressed' }, base))
    await sleep(jitter(60, 140))
    await cdp(wc, 'Input.dispatchMouseEvent', Object.assign({ type: 'mouseReleased' }, base))
    plog(`clickSubmit at ${base.x},${base.y} (frame ${pos.x},${pos.y} +${ox},${oy}) text=${pos.text} size=${pos.w}x${pos.h} pool=${JSON.stringify(pos.all)}`)
  } catch (e) {
    plog('clickSubmit mouse failed, fallback el.click: ' + String((e && e.message) || e))
    await evalJs(t, `(()=>{const els=[...document.querySelectorAll('button,[role="button"],a,div,span')];for(const el of els){if(!el.getClientRects().length)continue;const t=(el.innerText||'').trim();if(${JSON.stringify(arr)}.includes(t)){el.click();return true}}return false})()`)
  }
  return pos.text
}

/**
 * 点「关闭的 shadow DOM 组件」里的主按钮 —— 小红书就是这样。
 *
 * 实测：底部发布栏是自定义元素 <xhs-publish-btn>，它的 shadowRoot 是
 * **closed**（host.shadowRoot === null），所以任何按文字找元素的办法都看不见
 * 里面的「发布」按钮：innerText 是空的、querySelector 也进不去。
 * 这也是为什么日志里点的一直是侧边栏那个同名的「发布笔记」导航。
 *
 * 能拿到的信息：宿主元素的属性（submit-text="发布"、submit-disabled、
 * submit-loading）和外框。两个按钮在框内居中等分，主按钮在右侧约 0.6 处。
 * 点完必须验证页面有没有变化；没变就换位置上再点一次，绝不「以为点到了」。
 */
async function clickComponentSubmit(t, hostSel) {
  const wc = docWc(t)
  const ox = (t && t.off && t.off.x) || 0
  const oy = (t && t.off && t.off.y) || 0
  const box = await evalJs(t, `
    (()=>{
      const h=document.querySelector(${JSON.stringify(hostSel)});
      if(!h) return null;
      try{ h.scrollIntoView({block:'center'}) }catch(_){}
      const r=h.getBoundingClientRect();
      return {
        x:r.left, y:r.top, w:r.width, h:r.height,
        disabled: h.getAttribute('submit-disabled'),
        loading: h.getAttribute('submit-loading'),
        text: h.getAttribute('submit-text') || '',
      };
    })()
  `)
  if (!box || !box.w) return null
  if (box.disabled === 'true' || box.loading === 'true') {
    plog(`component submit not ready disabled=${box.disabled} loading=${box.loading}`)
    return null
  }
  const url0 = wc.getURL()
  const y = Math.round(box.y + box.h / 2) + oy
  const before = await evalJs(t, `(document.body&&document.body.innerText||'').length`)
  /* 主按钮在右半边；0.607 是按实测截图量出来的（组件内两个按钮居中等分） */
  for (const ratio of [0.607, 0.66, 0.55]) {
    const x = Math.round(box.x + box.w * ratio) + ox
    const base = { x, y, button: 'left', clickCount: 1 }
    await cdp(wc, 'Input.dispatchMouseEvent', Object.assign({ type: 'mouseMoved' }, base, { button: 'none', clickCount: 0 }))
    await cdp(wc, 'Input.dispatchMouseEvent', Object.assign({ type: 'mousePressed' }, base))
    await sleep(jitter(60, 130))
    await cdp(wc, 'Input.dispatchMouseEvent', Object.assign({ type: 'mouseReleased' }, base))
    plog(`component submit click at ${x},${y} ratio=${ratio}`)
    await sleep(1600)
    const now = await evalJs(t, `(document.body&&document.body.innerText||'').length`)
    if (wc.getURL() !== url0 || (typeof now === 'number' && typeof before === 'number' && Math.abs(now - before) > 30)) {
      return box.text || 'submit'
    }
  }
  return box.text || 'submit'
}

/**
 * 按文字点按钮。要求可见、短于 12 字。返回点到的文本或 null
 *
 * ★ 可见性用 getClientRects().length 判断，**不要用 offsetParent**：
 *   offsetParent 对 position:fixed 的元素恒为 null。小红书的底部「发布」栏正是
 *   fixed，于是它一直被当成不可见过滤掉，候选池里只剩侧边栏那个同名的
 *   「发布笔记」导航 —— 点下去整页跳回空白上传页，视频白传。
 *   这个坑很隐蔽：肉眼看得见的按钮，选择器就是查不到。
 *
 * opts.last：从后往前找。提交按钮必须用它 —— 小红书的侧边栏第一个就是
 * 「发布笔记」导航，从上往下找会点到导航，页面一跳转，刚传完的视频就白传了。
 * 提交按钮永远在正文下方（DOM 里更靠后），所以从后往前找是对的。
 */
async function clickByText(t, texts, opts) {
  const arr = Array.isArray(texts) ? texts : [texts]
  const last = !!(opts && opts.last)
  const hit = await evalJs(
      t,
    `
    (()=>{
      const want=${JSON.stringify(arr)};
      const reverse=${last ? 'true' : 'false'};
      let all=Array.from(document.querySelectorAll('button,[role="button"],a,div,span'));
      if(reverse){
        /* 找提交键时要躲开左侧导航：小红书的导航项就叫「发布笔记」，和提交键同名。
         * 光「从后往前」不够 —— 实测导航在 DOM 里反而更靠后，照样会点错，
         * 页面一跳转刚传完的视频就白传了。所以先剔除导航/侧栏里的元素，
         * 再按「越靠页面下方越像提交键」排序。 */
        const inNav=(el)=>!!(el.closest && el.closest('nav,aside,header,[class*=sidebar],[class*=side-bar],[class*=sidemenu],[class*=menu-container]'));
        all=all.filter((el)=>!inNav(el));
        all.sort((a,b)=>{
          const ra=a.getBoundingClientRect(), rb=b.getBoundingClientRect();
          return (rb.top+rb.height) - (ra.top+ra.height);
        });
      }
      const vis=(el)=>el.getClientRects().length>0 && !el.disabled;
      const txt=(el)=>(el.innerText||el.textContent||'').trim();
      const btnish=(el)=>el.tagName==='BUTTON' || el.getAttribute('role')==='button';
      /* 分三档找，避免点错：① 按钮且文字完全一致（最可靠）
       * ② 任意元素文字完全一致 ③ 文字包含关键词。都要求文字短于 12 字，
       * 否则会点到把整段文字包在一起的外层容器上。 */
      const passes=[
        (el,w)=>btnish(el)&&txt(el)===w,
        (el,w)=>txt(el)===w,
        (el,w)=>txt(el).includes(w),
      ];
      for(const pass of passes){
        for(const el of all){
          if(!vis(el)) continue;
          const t=txt(el);
          if(!t||t.length>12) continue;
          for(const w of want){ if(w&&pass(el,w)){ el.click(); return w } }
        }
      }
      return null;
    })()
    `
  )
  return hit || null
}

/**
 * 关掉「新手引导 / 步骤提示」这类弹窗。
 *
 * 起因（2026-11-12 真机）：快手发布页一进去就浮着一个「作品信息 1/4 下一步」的
 * 引导卡，把整页盖住。视频照样能通过 CDP 塞进去、也能上传完，但页面上什么都
 * 点不到，日志看起来就是「点了发布但没确认到结果」。
 * 这类卡片都是「下一步 → 下一步 → 知道了」，按文字连点几下就没了。
 */
async function dismissGuide(t, texts) {
  const arr = (texts && texts.length) ? texts : ['下一步', '知道了', '我知道了', '开始使用', '跳过']
  let any = false
  /* 同一个文案最多点 3 次。视频号页面上那个「我知道了」是常驻提示，
   * 点完不消失 —— 不设上限就会一直点到 8 次上限，白等 6 秒，
   * 而且这 6 秒正好卡在「点发表」之前，看起来像发布键失灵。 */
  const seen = {}
  for (let i = 0; i < 8; i++) {
    const hit = await clickByText(t, arr)
    if (!hit) break
    any = true
    seen[hit] = (seen[hit] || 0) + 1
    plog('dismiss guide: ' + hit + ' x' + seen[hit])
    if (seen[hit] >= 3) break
    await sleep(jitter(700, 1100))
  }
  return any
}

/** 轮询 code 为真就 true；超时 false。默认间隔 800ms */
async function waitFor(wc, code, timeoutMs, intervalMs) {
  const iv = intervalMs || 800
  const end = Date.now() + (timeoutMs || 30000)
  while (Date.now() < end) {
    if (await evalJs(wc, code)) return true
    await sleep(iv)
  }
  return false
}

/* ----------------------------------------------------- 登录相关 */
/** 地址看起来是登录页？ */
function loginUrlHit(u) {
  return /\/login|passport|redirectreason|sso|signin/i.test(String(u || ''))
}

/** 页面文字看起来是登录页？ */
function loginTextHit(t) {
  const s = String(t || '').replace(/\s+/g, '')
  return /扫码登录|短信登录|验证码登录|密码登录|请先登录|登录后|立即登录|其他登录方式/.test(s)
}

/* 登录态缓存：设置页一次问 5 行、发布页 onShow 又问一遍。
 * 每次都真开窗口探一遍等于每进一次页面加载 4 个网页，既慢又像脚本。
 * 5 分钟内复用；登录、退出、发完一条之后主动清。 */
const statusCache = new Map() // id -> { at, logged, url }
const statusInflight = new Map() // id -> Promise
const STATUS_TTL = 5 * 60 * 1000

function clearStatusCache(platformId) {
  if (platformId) statusCache.delete(platformId)
  else statusCache.clear()
}

/**
 * 真探一次登录态：开一个隐藏窗口打开发布页，看最后落在哪个地址、有没有上传框。
 *
 * ★ 为什么不能只看 cookie（这是 2026-11-12 那批报错的根因）：
 *   四个平台都会给「没登录的访客」发 cookie，实测：
 *     · 视频号 未登录 → 分区里照样有 sessionid + wxuin，页面却只是一个空壳（正文 11 字）
 *     · 小红书 未登录 → 分区里照样有 web_session，服务端直接 302 /login?redirectReason=401
 *   所以「有 cookie」不等于「登录了」；反过来「cookie 名没猜对」也不等于「没登录」
 *   （快手真正的名字是 passToken / kuaishou.web.cp.api_st，不是我先写的 passPortCookie，
 *   结果明明登录了却显示未登录）。
 *   结论：登录态只能以「打开发布页看到什么」为准。
 */
async function probeLoggedIn(p) {
  const w = new BrowserWindow({
    width: 1280,
    height: 860,
    show: false,
    webPreferences: {
      partition: p.partition, contextIsolation: true, nodeIntegration: false,
      /* 隐藏窗口默认会被 Chromium 降频：定时器拖到 1s 一次、rAF 基本不跑。
       * 视频号的表单 iframe 是靠前端路由挂上去的，一降频就迟迟不出现，
       * 于是「明明登录了却探测成未登录」。这一行是那个 bug 的真正开关。 */
      backgroundThrottling: false,
    },
  })
  const wc = w.webContents
  try { wc.setUserAgent(buildUA()) } catch (e) {}
  let err = ''
  try {
    await Promise.race([
      w.loadURL(p.publishUrl),
      new Promise((_, rej) => setTimeout(() => rej(new Error('探测超时')), 25000)),
    ])
  } catch (e) {
    /* 302 到登录页时导航会被 abort（ERR_ABORTED -3），这里必然会抛。
     * 不算失败 —— 后面看最终 URL 就知道是不是登录页。 */
    err = String((e && e.message) || e)
  }
  await sleep(1200)

  /* 轮询而不是固定等 3.5 秒：登录着的平台一般 1 秒内就出上传框，固定等待
   * 会让设置页白等 4 秒（四个平台并发也得等最慢的那个）。等到「能判断了」
   * 就立刻返回；最多等 8 秒。 */
  let r = null
  /* 有 iframe 的平台（视频号）表单是异步挂载的，实测要 10 秒上下才出上传框；
   * 8 秒的预算会稳定判成「未登录」。没有 iframe 的平台 8 秒足够，不用等这么久。 */
  const endAt = Date.now() + (p.frameMatch ? 20000 : 8000)
  const readOne = (f) => Promise.race([
    f.executeJavaScript(`(() => {
      const b = document.body;
      const t = b ? (b.innerText || '') : '';
      return {
        url: location.href,
        len: t.length,
        text: t.replace(/\\s+/g, ' ').slice(0, 300),
        fileInputs: document.querySelectorAll('input[type=file]').length,
      };
    })()`, true),
    new Promise((res) => setTimeout(() => res(null), 4000)),
  ]).catch(() => null)

  /* ★ 必须把每个 frame 都读一遍。视频号的发布页主文档是个壳（正文 11 个字、
   * 零个输入框），表单在 iframe /micro/content/post/create 里。
   * 只看主文档的后果就是用户明明登录着，设置页却一直显示「未登录」。 */
  const read = async () => {
    const topUrl = wc.getURL()
    let frames = []
    try { frames = wc.mainFrame.framesInSubtree || [] } catch (e) { frames = [] }
    if (!frames.length) frames = [wc.mainFrame]
    let best = null
    for (const f of frames) {
      const c = await readOne(f)
      if (!c) continue
      if (!best || c.fileInputs > best.fileInputs || (c.fileInputs === best.fileInputs && c.len > best.len)) best = c
    }
    if (!best) return null
    return {
      url: topUrl || best.url,
      frameUrl: best.url,
      title: (() => { try { return wc.getTitle() } catch (e) { return '' } })(),
      len: best.len,
      text: best.text,
      fileInputs: best.fileInputs,
    }
  }

  while (Date.now() < endAt) {
    const cur = await read()
    if (cur) {
      r = cur
      if (cur.fileInputs > 0 || loginUrlHit(cur.url) || loginTextHit(cur.text)) break
    }
    await sleep(500)
  }
  try { w.destroy() } catch (e) {}

  const url = (r && r.url) || ''
  const len = (r && r.len) || 0
  const hasFile = !!(r && r.fileInputs)
  let logged = false
  if (loginUrlHit(url)) logged = false
  else if (hasFile) logged = true
  else if (len > 200 && !loginTextHit(r && r.text)) logged = true
  else logged = false

  return { logged, url, len, hasFile, error: err, title: (r && r.title) || '' }
}

/** 该平台的登录状态。带缓存，同一平台并发只探一次。 */
async function loginStatus(platformId) {
  const p = PROFILES[platformId]
  if (!p) return { ok: false, logged: false, error: '不支持的平台' }

  const hit = statusCache.get(platformId)
  if (hit && Date.now() - hit.at < STATUS_TTL) {
    return { ok: true, logged: hit.logged, cached: true, url: hit.url }
  }
  if (statusInflight.has(platformId)) return statusInflight.get(platformId)

  const task = (async () => {
    try {
      const r = await probeLoggedIn(p)
      statusCache.set(platformId, { at: Date.now(), logged: r.logged, url: r.url })
      plog(`loginStatus probe ${platformId} logged=${r.logged} url=${String(r.url).slice(0, 100)} len=${r.len} file=${r.hasFile} err=${r.error || ''}`)
      return { ok: true, logged: r.logged, url: r.url, len: r.len }
    } catch (e) {
      plog('loginStatus probe failed ' + platformId + ': ' + String((e && e.message) || e))
      /* 探测失败时**不要**回一个「未登录」——用户明明登着，看到未登录会去重登，
       * 反而把好好的会话搞乱。回 ok:false 让页面显示「检测失败，点重试」。 */
      return { ok: false, logged: false, error: String((e && e.message) || e) }
    } finally {
      statusInflight.delete(platformId)
    }
  })()
  statusInflight.set(platformId, task)
  return task
}

/** 绕过缓存重新探一次。登录窗口必须用这个：缓存里的旧结果会把刚登录的状态挡掉。 */
async function loginStatusFresh(platformId) {
  statusCache.delete(platformId)
  return loginStatus(platformId)
}

/** 打开登录窗，等用户扫码。复用和 main.js 同一套分区 */
async function openLogin(platformId) {
  const p = PROFILES[platformId]
  if (!p) return { ok: false, error: '不支持的平台' }
  const ses = session.fromPartition(p.partition)
  const mark = p.cookieMark

  return new Promise((resolve) => {
    const w = new BrowserWindow({
      width: 1080,
      height: 780,
      title: '登录 ' + p.name,
      autoHideMenuBar: true,
      webPreferences: { partition: p.partition, contextIsolation: true, nodeIntegration: false },
    })
    /* 指纹必须和发布窗口一致，否则登进去了也用不了（见 buildUA 的注释）。
     * 之前这里完全没设 UA，登录窗口跑的是 Electron 默认标识。 */
    try { w.webContents.setUserAgent(buildUA()) } catch (e) {}
    loadPage(w, p.loginUrl).then((r) => {
      if (!r.ok && w && !w.isDestroyed()) {
        showDiag(w, `登录页打不开：${p.loginUrl}\n原因：${r.error}`)
      }
    })

    let done = false
    let timer = null
    /* 用一个标志防止「cookie 一变就探一次」把窗口开出十几个 */
    let verifying = false
    let onCookie = null

    const finish = (why, logged) => {
      if (done) return
      done = true
      if (timer) { try { clearInterval(timer) } catch (e) {} }
      /* 监听器必须摘掉：ses 是长期存在的对象，不摘的话每登录一次就往同一个
       * session 上多挂一个监听，登五次之后 cookie 一变就同时跑五个探测。 */
      if (onCookie) { try { ses.cookies.removeListener('changed', onCookie) } catch (e) {} }
      clearStatusCache(platformId) // 状态变了，缓存作废
      try { if (!w.isDestroyed()) w.close() } catch (e) {}
      plog(`openLogin ${platformId} finish why=${why} logged=${logged}`)
      resolve({ ok: true, logged: !!logged, why })
    }

    /* 扫码成功后 cookie 会变，但「变了」不等于「登进去了」（视频号未登录也有
     * sessionid，小红书未登录也有 web_session）。所以不直接回报成功，
     * 而是真打开发布页确认一次 —— 设置页显示的必须是能和发布对上的结果。 */
    const verify = async (why) => {
      if (done || verifying) return
      verifying = true
      try {
        const st = await loginStatusFresh(platformId)
        if (st && st.logged) finish(why, true)
      } catch (e) {
        /* 探测失败就当还没登好，继续等 */
      } finally {
        verifying = false
      }
    }

    if (mark) {
      onCookie = (e, cookie, cause, removed) => {
        if (removed || !cookie) return
        if (cookie.name === mark && cookie.value) verify('logged-in')
      }
      ses.cookies.on('changed', onCookie)
    }
    /* 视频号这类没有可信 cookie 名的：每 7 秒确认一次真实页面。
     * 5 分钟没等到就放弃等，用户可以关窗重来。 */
    timer = setInterval(() => { verify('poll') }, 7000)

    w.on('closed', async () => {
      if (done) return
      /* 关窗后必须回查一次真实状态：用户可能已经登好了才关窗，
       * 也可能什么都没做。直接回报「已登录」会让设置页说谎。 */
      let logged = false
      try {
        const st = await loginStatusFresh(platformId)
        logged = !!(st && st.logged)
      } catch (e) {}
      finish('closed', logged)
    })
    setTimeout(() => finish('timeout', null), 5 * 60 * 1000)
  })
}

/* ----------------------------------------------------- 主发布流程 */
/**
 * @param opts { platform, file, title, desc, tags, onProgress }
 * 全程 try/catch，任何异常都返回 { ok:false, error }，不抛给 IPC。
 */
async function publish(opts) {
  const p = PROFILES[opts && opts.platform]
  if (!p) return { ok: false, error: '不支持的平台' }

  const prog = (step, pct, msg) => {
    try { if (opts.onProgress) opts.onProgress({ step, pct, msg }) } catch (e) {}
  }

  // 与登录窗口用同一个指纹（原因见 buildUA）
  const ua = buildUA()

  const ses = session.fromPartition(p.partition)
  const w = new BrowserWindow({
    width: 1280,
    height: 860,
    /* 一键发布（autoClose）时连开 4 个窗口：一定要 showInactive —— 用默认的
     * show:true 会每个窗口都抢一次焦点，用户正在打字就被打断；
     * 用 show:false 又会让隐藏窗口被降频，上传进度轮询慢得像卡死。
     * showInactive 两者都避开：看得见、不抢焦点、不降频。 */
    show: !opts.autoClose,
    title: '发布 ' + p.name,
    autoHideMenuBar: true,
    webPreferences: { partition: p.partition, contextIsolation: true, nodeIntegration: false },
  })
  if (opts.autoClose) {
    try { w.showInactive() } catch (e) {}
  }
  const wc = w.webContents
  const job = { w, aborted: false, ok: false, keepOpen: false, needLogin: false }
  currentJob = job
  /* 只给诊断脚本用：把窗口交出去做定时截图，真机排查「点了没反应」时
   * 光看日志分不清是没点到、被弹窗挡住、还是校验没过。产品代码不传就没事。 */
  if (typeof opts.onWindow === 'function') {
    try { opts.onWindow(w) } catch (e) {}
  }

  /* 导航失败和控制台报错全部记进 publish.log —— 窗口白屏的时候，这是唯一证据。 */
  wc.on('did-fail-load', (e, code, desc, url, isMain) => {
    plog(`did-fail-load code=${code} desc=${desc} url=${String(url).slice(0, 120)} main=${isMain}`)
  })
  wc.on('console-message', (...args) => {
    const msg = typeof args[2] === 'string' ? args[2] : (args[0] && args[0].message)
    if (msg) plog('console: ' + String(msg).slice(0, 200))
  })
  plog(`--- publish start platform=${opts.platform} file=${opts.file}`)
  plog(`    ua=${ua}`)

  /* 需要登录时的统一出口：把窗口留在登录页，并且**不自动关**。
   * 用户在那儿扫个码就能接着发，比「关窗→回设置页→点登录→再回来发布」短得多。
   * keepOpen 会在 finally 里阻止 autoClose 把窗口收掉（否则窗口刚跳到登录页就被关掉，
   * 用户啥也来不及做）。 */
  const needLoginNow = async (reason) => {
    job.keepOpen = true
    job.needLogin = true
    plog(`needLogin ${opts.platform}: ${reason}`)
    prog('login', 0, `${p.name} 需要先登录`)
    try {
      if (!w.isDestroyed()) await loadPage(w, p.loginUrl, 20000)
    } catch (e) {
      plog('needLogin nav failed: ' + String((e && e.message) || e))
    }
    return { ok: false, needLogin: true, error: reason }
  }

  try {
    wc.setUserAgent(ua)
    prog('open', 10, '正在打开发布页…')
    /* loadURL 本身就要等页面 load 完才 resolve，这里不能再挂一个 did-finish-load
     * 去等 —— 事件早就过去了，等于白等满 15 秒超时。之前就是这么写的，
     * 每次发布都平白多出 15 秒。 */
    /* 用 loadPage 而不是裸 loadURL：后者失败会抛到最外层，
     * 那时窗口已经开出来了，用户只看到一个永远空白的窗口，
     * 不知道是断网、代理还是被拦。 */
    const loaded = await loadPage(w, p.publishUrl)
    plog(`load ok=${loaded.ok} err=${loaded.error || ''} url=${p.publishUrl}`)

    /* 真正装着表单的文档。视频号是 iframe，其余平台就是主文档。
     * 后面所有的取值/填写/点击都走 doc，不再直接对着 wc 干 —— 对视频号
     * 来说 wc 的主文档是个空壳，对着它查什么都是 0。 */
    let doc = { wc, frame: wc.mainFrame, off: { x: 0, y: 0, w: 0, h: 0 } }
    let st = null
    if (!loaded.ok) {
      /* ERR_ABORTED (-3) 不是「打不开」：服务端 302 到登录页时，原来那次导航
       * 会被 abort，loadURL 就抛这个。等它落稳再看最终地址，才知道是登录页还是
       * 真的失败了。★ 这一段千万不要在抛错后立刻再发起导航（原来就是去 load 一个
       * data: 诊断页），实测会直接把 Electron 主进程打成 0xc0000005 崩溃。 */
      if (/aborted|-3/i.test(loaded.error)) {
        await sleep(jitter(2500, 3500))
        doc = await pickDoc(wc, p, 8000)
        const wa = await waitReady(wc, p, doc, p.frameMatch ? 25000 : 15000)
        doc = wa.doc
        st = wa.st
        plog(`aborted settle url=${st.url} len=${st.len} file=${st.fileInputs} title=${st.title}`)
        if (loginUrlHit(st.url)) return await needLoginNow('平台把页面跳到了登录页，登录态已经失效')
        if (st.len < 40 && st.fileInputs === 0) return await needLoginNow('发布页起来是空壳，多半是没登录')
        // 落在正常页面上，当成已加载继续走
      } else {
        prog('error', 0, '打不开发布页')
        await showDiag(w, `地址：${p.publishUrl}\n原因：${loaded.error}\n\n常见原因：网络或代理不通，或被平台拦截。`)
        return { ok: false, error: '打不开发布页：' + loaded.error }
      }
    } else {
      await sleep(jitter(1200, 1800))
      doc = await pickDoc(wc, p, 15000)
      const w1 = await waitReady(wc, p, doc, p.frameMatch ? 25000 : 20000)
      doc = w1.doc
      st = w1.st
      plog(`pageState1 len=${st.len} inputs=${st.inputs} file=${st.fileInputs} title=${st.title} url=${st.url} frame=${st.frameUrl}`)
      plog(`    buttons=${JSON.stringify(st.buttons || [])}`)

      /* 登录页直判。小红书未登录是 302 /login?redirectReason=401，
       * 有时 loadURL 根本不报错（登录表单正常渲染出来了），只能看落地内容。 */
      if (loginUrlHit(st.url) || (!st.fileInputs && loginTextHit(st.text))) {
        return await needLoginNow('平台要求登录（页面落在登录页）')
      }
    }

    /* 白屏兜底：加载"成功"不代表页面有内容。
     * 登录态失效、指纹被风控、前端资源挂掉，都会得到 load 成功但正文为空。
     * 先自动重载一次（多数是首屏资源偶发失败），还空就按「没登录」处理。 */
    if (st && st.len < 40 && st.inputs === 0) {
      prog('open', 15, '页面是空的，重试一次…')
      /* loadPage 已经把自己的 did-fail-load 监听摘掉了，
       * reload 的失败没人管会静默走到下一次检查，日志里什么都留不下。 */
      const onReloadFail = (e, code, desc) => plog(`reload fail code=${code} desc=${desc}`)
      wc.on('did-fail-load', onReloadFail)
      try { wc.reload() } catch (e) {
        plog('reload threw: ' + String((e && e.message) || e))
      }
      await new Promise((r) => {
        let done = false
        const ok = () => { if (!done) { done = true; r() } }
        wc.once('did-finish-load', ok)
        setTimeout(ok, 10000)
      })
      wc.removeListener('did-fail-load', onReloadFail)
      await sleep(jitter(1200, 1800))
      doc = await pickDoc(wc, p, 10000)
      const w2 = await waitReady(wc, p, doc, p.frameMatch ? 25000 : 20000)
      doc = w2.doc
      st = w2.st
      plog(`pageState2 len=${st.len} inputs=${st.inputs} file=${st.fileInputs} url=${st.url} frame=${st.frameUrl}`)
      if (st.len < 40 && st.inputs === 0) {
        /* 空壳页面最常见的原因就是没登录：视频号未登录时整页只有
         * 「视频号 · 助手 71」，正文 11 个字、零个输入框。
         * 原来这里弹「发布页空白 / 平台改版」，方向完全错了 —— 用户按这个提示
         * 去查网络，永远修不好。 */
        return await needLoginNow('发布页是空壳（正文几乎为空），多半是没登录')
      }
    }

    /* 页面确认有内容之后才挂 CDP。
     * 反过来（先挂再 load）实测出现过 ERR_FAILED (-2)：导航直接失败、窗口全白。
     * 不是每次必现，所以更不能赌。CDP 只有塞文件那一步要用，加载完再挂不影响任何事。 */
    if (!(await attachCdp(wc))) {
      plog('attachCdp FAILED')
      prog('error', 0, '没能接管页面')
      return { ok: false, error: '连不上页面调试通道，没法自动上传（再点一次试试）' }
    }
    plog('attachCdp ok')
    /* 引导卡可能在页面一加载就浮出来。早关一次，免得后面连上传框都点不到。 */
    await dismissGuide(doc, p.guideTexts || null)

    /* 先关掉挡路的东西：
     *  · dismissTexts：快手上次没发完会弹「还有上次未发布的视频，是否继续编辑？」
     *    不点掉它整页有遮罩，视频能传上去但点不到发布 —— 表现就是永久「上传中」。
     *  · preTexts：小红书要先点「上传视频」tab 才会出现 input[type=file]。 */
    if (p.dismissTexts && p.dismissTexts.length) {
      const hit = await clickByText(doc, p.dismissTexts)
      plog(`dismiss dialog hit=${hit}`)
      if (hit) await sleep(jitter(800, 1400))
    }
    if (p.preTexts && p.preTexts.length) {
      const hit = await clickByText(doc, p.preTexts)
      plog(`pre click hit=${hit}`)
      await sleep(jitter(600, 1200))
    }

    // 塞文件。单页应用的上传框常常晚一拍才渲染出来，直接查会扑空，
    // 所以给它 20 秒轮询，而不是查一次就判死。
    prog('upload', 30, '上传中')
    let fileOk = false
    const t0 = Date.now()
    while (Date.now() - t0 < 20000) {
      fileOk = await setFileInput(doc, opts.file, p.fileSelectors)
      if (fileOk) break
      await sleep(1000)
    }
    if (!fileOk) {
      await detachCdp(wc)
      return { ok: false, error: '没找到上传框（页面可能还没加载完，或这个平台改了页面结构）' }
    }
    plog('file set ok')
    /* 选完文件有些平台会再弹一次引导（「小技巧」之类），一并关掉 */
    await dismissGuide(doc, p.guideTexts || null)

    /* 等上传完。判断条件放宽一点，理由都是实测出来的：
     *  · 快手 2026-11-12 那次：控制台已经打出「视频上传-上传成功」，但我们只认
     *    body 里出现「上传成功」这四个字，页面文字里没有，于是一直卡在「上传中」，
     *    用户等了半分钟只能自己关窗。所以补两条：发布按钮出现过、编辑表单出现了。
     *  · 有的平台发布按钮要填完标题/描述才可点，所以「存在但 disabled」也算上传完成，
     *    后面填完再等它变可点，不能在这里干等。 */
    /* 「传完了」的标志之一：平台上那个提交按钮出现了。
     * 文案以平台配置为准（小红书是「发布笔记」）。 */
    const submitWords = Array.from(new Set([].concat(
      p.submitTexts || [],
      ['发布', '发表', '立即发布', '确认发布', '发布笔记']
    )))
    let pct = 30
    let uploadDone = false
    let snap = { hasPub: false, enabledPub: false, form: false }
    const upEnd = Date.now() + 15 * 60 * 1000 // 大文件给 15 分钟
    let tick = 0
    let sawDone = 0
    let snapN = 0
    let formStable = 0
    while (Date.now() < upEnd) {
      if (job.aborted || w.isDestroyed()) {
        try { await detachCdp(wc) } catch (_) {}
        return { ok: false, error: '已中断' }
      }
      const s = await evalJs(
        doc,
        `
        (()=>{
          /* ★ 抖音页面上有一句固定提示：「点击发布后，如作品还在上传中，请勿关闭页面，
           * 等待上传发布完成。」它一直在 DOM 里，用「上传中」判定直接把 uploading 钉成 true，
           * 结果视频 6 秒就传完了、表单都渲染出来了，我们还傻等 15 分钟。
           * 2026-11-13 实测：04:16:07 选文件，04:16:13 表单已出，循环却卡到超时。
           * 先把这类引导话术剔掉，再做关键词判断。 */
          const t=(document.body&&document.body.innerText)||'';
          const tx=t.replace(/点击发布后[^。]{0,40}。/g,'');
          /* ★ 不能只找 <button>：快手整页一个 button 都没有，发布键是
           * <span>立即发布</span> / <div>发布</div>。只认 button 的结果是
           * 「视频早传完了，我们却永远看不到发布键」，用户看到的就是卡在上传中。
           * 所以按钮类元素全部扫一遍，文字短且精确匹配才算。 */
          let hasPub=false, enabledPub=false;
          /* 用平台自己的提交文案 + 通用兜底。之前写死「发布」，小红书的
           * 提交键叫「发布笔记」，于是判定永远是「还没传完」，卡在上传中。 */
          const WANT=${JSON.stringify(submitWords)};
          for(const b of document.querySelectorAll('button,[role="button"],a,span,div')){
            if(!b.getClientRects().length) continue;
            const x=(b.innerText||b.textContent||'').trim();
            if(!WANT.includes(x)) continue;
            hasPub=true;
            if(!b.disabled && String(b.getAttribute('aria-disabled')||'')!=='true') enabledPub=true;
          }
          const seen=[];
          for(const b of document.querySelectorAll('button,[role="button"],a,div,span')){
            if(!b.getClientRects().length) continue;
            const x=(b.innerText||b.textContent||'').trim();
            if(!x||x.length>8) continue;
            if(!/发布|发表|提交|确定|确认/.test(x)) continue;
            seen.push(x + (b.disabled?'(disabled)':'') + (b.tagName==='BUTTON'?'':'@'+b.tagName));
          }
          const um=t.match(/.{0,24}(?:取消上传|上传中|正在上传|上传进度|上传失败|重新上传).{0,60}/);
          return {
            upCtx: um?um[0].replace(/\\s+/g,' '):'',
            textDone: /上传成功|上传完成|上传完毕|100%/.test(t),
            form: /视频封面|作品描述|添加封面|上传封面|作品简介|填写标题|标题/.test(t),
            hasPub, enabledPub, len: t.length,
            redo: /重新上传/.test(tx),
            uploading: /取消上传|上传中|正在上传/.test(tx),
            cand: seen.slice(0,10),
            btns: Array.from(document.querySelectorAll('button')).filter(b=>b.getClientRects().length).map(b=>(b.innerText||'').trim()).filter(Boolean).slice(0,10),
            head: t.replace(/\\s+/g,' ').slice(0,120)
          };
        })()
        `
      )
      if (s && typeof s === 'object') {
        snap = s
        /* 每 3 轮（约 6 秒）记一次现场。快手这种「明明传完了却检测不到」的问题，
         * 没有当时的正文和按钮状态就只能瞎猜。 */
        if (tick % 3 === 0) {
          plog(`uploadSnap len=${s.len} textDone=${s.textDone} hasPub=${s.hasPub} enabledPub=${s.enabledPub} form=${s.form} cand=${JSON.stringify(s.cand)} btns=${JSON.stringify(s.btns)} head=${s.head}`)
        }
        /* ★ 光看「按钮出现」会被侧边栏导航骗到：小红书的左侧导航就叫「发布笔记」，
         * 页面还是空的（视频根本没挂上）它就已经在 DOM 里了。结果我们在空页面上
         * 填了标题、点了一下导航，把整页刷新掉 —— 用户看到的就是「什么都没发出去」。
         * 所以必须等表单真的渲染出来（标题/描述/封面这些字段出现）才算上传完成。 */
        /* 还在传的时候（页面有「取消上传」「上传中」）不能算完成，
         * 否则会一边传一边点发布，平台直接回一句「视频还在上传中」。 */
        if (s.textDone) sawDone++
        if (s.uploading && snapN < 4) {
          snapN++
          plog(`upload-wait tick=${tick} ctx=${JSON.stringify(s.upCtx)}`)
        }
        if (!s.uploading) {
          /* 「上传成功 / 100% / 出现了重新上传」是最硬的信号，见到就走 */
          if (s.textDone || s.redo) { uploadDone = true; break }
          /* 表单渲染出来 + 发布键可点，也算传完。但要连续两轮（约 4 秒）都成立，
           * 单帧可能是骨架屏。大文件传一半时抖音也会先渲染表单，这个防抖就是为它留的。 */
          if (s.form && s.hasPub) {
            formStable++
            if (formStable >= 2) { uploadDone = true; break }
          } else { formStable = 0 }
        }
      }
      await sleep(2000)
      tick++
      pct = Math.min(60, pct + 1)
      prog('upload', pct, '上传中…')
    }
    if (!uploadDone) return { ok: false, error: '上传超时，没等到发布按钮' }
    plog(`upload done sawDone=${sawDone} snap=${JSON.stringify({hasPub:snap.hasPub,enabledPub:snap.enabledPub,form:snap.form,textDone:snap.textDone})}`)

    await sleep(jitter(500, 1200))
    prog('fill', 65, '填写标题简介…')
    const ttl = normalizeTitle(opts.title)
    const ttlOk = await fillInput(doc, p.titleSelectors, ttl)
    await sleep(jitter(400, 900))
    let desc = String(opts.desc || '') + (opts.tags && opts.tags.length ? ' ' + opts.tags.join(' ') : '')
    /* 有的平台没有独立的标题框（快手就只有「作品描述」）。这时候标题不能丢：
     * 用户辛苦写的标题发出去根本没出现，列表里只有一句通用描述。
     * 塞到描述开头，效果和「标题」最接近。 */
    if (!ttlOk && ttl) desc = ttl + '\n' + desc
    /* 长度兜底。注意顺序：必须放在「标题补进描述」之后 ——
     * 平台算的是输入框里的全部文字，标题也占额度。 */
    const descCap = DESC_MAX[opts.platform] || 150
    if (desc.length > descCap) {
      const before = desc.length
      desc = clipForPlatform(desc, descCap)
      plog(`desc 超长 ${before}/${descCap}，已按整句截断`)
    }
    const descOk0 = await fillEditor(doc, p.descSelectors, desc)
    /* 再确认一次「人眼看到的是不是空的」。占位符还在 = 没填进去，
     * 换成真实点击 + 键盘输入再来一次。抖音的作品描述就是这么丢的：
     * fillEditor 回读到了隐藏节点、返回 true，页面却还是「添加作品描述」。 */
    const ph = await hasAnyText(doc, p.descPlaceholders)
    let descOk = descOk0
    if (!descOk0 || ph) {
      const sel = await firstVisibleSel(doc, p.descSelectors)
      plog(`desc 没落地（placeholder=${ph || '无'}），改用真实输入 sel=${sel || '(没有可见的)'}`)
      if (sel) {
        const ok2 = await typeIntoEditor(doc, sel, desc)
        if (ok2) descOk = true
      }
    }
    /* 封面优先用「我们自己抽的那一帧」：抖音的 AI 推荐封面经常十几秒还在
     * 「生成中」，用户等到的成片封面是黑屏。上传失败再退回推荐帧。 */
    let coverOk = false
    if (opts.coverFile && fs.existsSync(opts.coverFile)) {
      prog('cover', 70, '设置封面…')
      try {
        coverOk = await setCoverFromFile(doc, opts.coverFile)
      } catch (e) {
        plog('cover upload 抛错: ' + String((e && e.message) || e))
        await closeCoverEditor(t)
      }
    } else {
      plog('cover: 没有可用的封面图，走推荐帧')
    }
    if (!coverOk) await setCoverIfAny(doc, p)
    plog(`fill title=${ttlOk} desc=${descOk} cover=${coverOk} ttl=${String(ttl).slice(0, 40)}`)
    /* 填完先留一张图：这张能直接看出标题/描述有没有真的落进框、封面区是什么状态、
     * 有没有浮层挡着。真机出问题时，比翻二十行日志快得多。 */
    await shot(wc, 'form-' + p.name)
    await sleep(jitter(500, 1200))
    /* 描述里带 # 话题会弹联想浮层，不关掉会盖住发布键 */
    await closeDropdown(doc)

    /* 填完之后等发布按钮变可点（有些平台要等标题/封面校验通过才 enable）。
     * 最多等 20 秒，等不到就照点一次 —— clickByText 会自己跳过 disabled，
     * 点了没反应再用明确的错误提示告诉用户，比默默超时好。 */
    const canSubmit = await waitFor(
      doc,
      `
      (()=>{
        const WANT=${JSON.stringify(submitWords)};
        for(const b of document.querySelectorAll('button,[role="button"],a,span,div')){
          if(!b.getClientRects().length) continue;
          const x=(b.innerText||b.textContent||'').trim();
          if(!WANT.includes(x)) continue;
          if(b.disabled) continue;
          if(String(b.getAttribute('aria-disabled')||'')==='true') continue;
          return true;
        }
        return false;
      })()
      `, 20000, 1500
    )
    plog('canSubmit=' + canSubmit)
    if (!canSubmit) {
      /* 等不到可点的发布键时，光写一句「没找到」等于让下一个人从头猜。
       * 把按钮的真实状态（disabled / aria / class）和页面上的红色提示都记下来，
       * 一眼就能看出是「没填必填项」还是「视频还在处理」。 */
      const why = await evalJs(doc, `(() => {
        const btns = [];
        for (const b of document.querySelectorAll('button,[role="button"]')) {
          const t = (b.innerText || '').trim();
          if (!t) continue;
          btns.push({ t, dis: !!b.disabled, aria: b.getAttribute('aria-disabled'), cls: String(b.className || '').slice(0, 40) });
        }
        const cks = Array.from(document.querySelectorAll('input[type=checkbox]')).map((c) => ({
          checked: !!c.checked, vis: c.getClientRects().length > 0,
          near: String((c.closest('label') || {}).innerText || '').replace(/\\s+/g, ' ').slice(0, 30),
        }));
        return { btns: btns.slice(0, 12), cks: cks.slice(0, 6) };
      })()`)
      plog('canSubmit=false why=' + JSON.stringify(why).slice(0, 1200))
    }

    await dismissGuide(doc, p.guideTexts || null)
    await closeDropdown(doc)
    prog('submit', 80, '点击发布…')
    const clicked = (p.submitHost ? await clickComponentSubmit(doc, p.submitHost) : null)
      || await clickSubmit(doc, p.submitTexts)
    if (!clicked) return { ok: false, error: '没找到可点的发布按钮（上传可能还没完成，或按钮被弹窗挡住了）' }
    plog('submit clicked=' + clicked)

    prog('wait', 90, '等待发布结果…')
    const hintArr = p.successHints || []
    /* 发出去之后平台一般会跳走（小红书去笔记管理、抖音去内容管理、快手去作品管理）。
     * 只看页面文字会漏判：跳转后的页面不一定写着「发布成功」。 */
    const urlBefore = wc.getURL()
    /* ★ 这里全部用字符串 indexOf，**不要写正则**。
     * 这段代码是塞进页面里执行的模板字符串，正则里的 `\/` 在模板字符串里
     * 就是 `/`，注入后变成 /note-manager|/manage|.../i —— 页面直接
     * 「Invalid regular expression flags」抛错，整段判断从来没生效过。
     * 症状极具欺骗性：视频明明发出去了，日志却写「没确认到结果」，
     * 控制台还每 1.5 秒刷一条正则报错。 */
    const successCode = `
      (()=>{
        const t=(document.body&&document.body.innerText)||'';
        const want=${JSON.stringify(hintArr)};
        if(want.some(w=>w&&t.indexOf(w)>=0)) return true;
        const u=location.href;
        const marks=['note-manager','/manage','content-manage','post/list','publish/success'];
        if(u!==${JSON.stringify(urlBefore)} && marks.some(m=>u.indexOf(m)>=0)) return true;
        /* 小红书发完会**回到空白的上传页**（草稿箱 + 「拖拽视频到此或点击上传」），
         * 页面上没有任何「发布成功」字样，跳转也还是同一路径。实测已发布的笔记
         * 在笔记管理里查得到，所以这个状态就是发布成功的落地页。
         * 失败时页面会留在表单上并弹提示，不会回到这里。 */
        if(u.indexOf('publish/publish')>=0 && t.indexOf('拖拽视频到此或点击上传')>=0 && t.indexOf('视频文件')<0) {
          return 'redirect-back';
        }
        return false;
      })()
    `
    /* 不用 waitFor：等结果的这 90 秒里如果又飘出个引导/确认弹窗，
     * 光等是等不到的，必须边等边清。 */
    let success = false
    /* ★ 原来只等 90 秒，抖音 3 分钟的视频根本发不完。
     * 2026-11-13 真机截图：点完 91 秒时页面右下角还挂着「正在发布」的转圈，
     * 我们的循环已经到点判「没确认到结果」，用户看到的就是「点了没发出去」。
     * 改成：只要页面还在「正在发布」，就一轮一轮往后顺延，硬上限 6 分钟。 */
    const clickAt = Date.now()
    const hardEnd = clickAt + 6 * 60 * 1000
    let waitEnd = clickAt + 90000
    /* 有的平台第一次点击会被「输入框还在失焦/校验中」吃掉，日志写着已点、
     * 页面毫无反应，用户只好自己上去点一下。给一次「看起来没动静就再点一次」，
     * 但只补一次，且必须离上次点击够久（此时确认弹窗还没出来才算真没点上）。 */
    let retried = false
    let sawPublishing = 0
    while (Date.now() < waitEnd) {
      /* 顶层地址跳走是最硬的证据：抖音去内容管理、小红书去笔记管理、
       * 视频号去 /platform/post/list。先查它，不依赖任何页面文字。 */
      const topNow = wc.getURL()
      if (topNow !== urlBefore && /note-manager|\/manage|content-manage|post\/list|publish\/success/i.test(topNow)) {
        plog('success by url: ' + String(topNow).slice(0, 90))
        success = true
        break
      }

      /* 点完提交常常还会弹一层模态框要再确认一次（视频号：「直接发表 / 声明原创」）。
       * 不点这一下，页面会永远停在弹窗上，日志只有「点了发布但没确认到结果」。
       * ★ 这一步必须排在「取值→重新定位 frame」之前：表单 iframe 换页时
       *   evalJs 会抛错返回 null，如果先判 null 就 continue 了，
       *   弹窗永远轮不到被点。 */
      if (p.confirmTexts && p.confirmTexts.length) {
        /* 弹窗可能挂在表单 iframe 里，也可能挂在最外层框架上，两边都试一次 */
        let hit = await clickByText(doc, p.confirmTexts)
        if (!hit) hit = await clickByText(wc, p.confirmTexts)
        if (hit) {
          plog('confirm dialog click: ' + hit)
          await sleep(2500)
          continue
        }
      }

      /* 还在「正在发布」就把期限往后推 —— 这时候页面是忙的，不是没点上去。
       * 顺延的同时不补点，避免把同一件事提交两遍。 */
      const publishing = await evalJs(doc, `
        (()=>{
          const t=(document.body&&document.body.innerText)||'';
          return /正在发布|发布中|作品发布中|视频发布中/.test(t);
        })()
      `)
      if (publishing) {
        sawPublishing++
        retried = true
        const left = waitEnd - Date.now()
        if (left < 30000 && waitEnd < hardEnd) {
          waitEnd = Math.min(hardEnd, waitEnd + 60000)
          plog('页面仍显示正在发布，继续等（+' + Math.round((waitEnd - Date.now()) / 1000) + 's）')
        }
        await sleep(2500)
        continue
      }

      if (!retried && Date.now() - clickAt > 12000) {
        retried = true
        /* ★ 补点前先看一眼：页面是不是正在「发布中」，或者还压着一层弹窗。
         * 2026-11-13 那次抖音，第一下其实已经被提交了（控制台打出
         * post_assistant submit），12 秒后又补点一下，等于在平台干活的时候
         * 又捅了一刀，最后谁也没成。发布中/有弹窗，都不补。 */
        const busy = await evalJs(doc, `
          (()=>{
            const t=(document.body&&document.body.innerText)||'';
            if(/发布中|正在发布|上传发布中|提交中|处理中/.test(t)) return 'publishing';
            for(const d of document.querySelectorAll('[role="dialog"],[class*="modal"],[class*="Modal"]')){
              if(!d.getClientRects().length) continue;
              const r=d.getBoundingClientRect();
              if(r.width>300&&r.height>200) return 'dialog:' + (d.innerText||'').replace(/\\s+/g,' ').trim().slice(0,30);
            }
            return '';
          })()
        `)
        if (busy) {
          plog('12 秒没确认到结果，但页面在忙（' + busy + '），不补点')
          await sleep(3000)
          continue
        }
        const again = await clickSubmit(doc, p.submitTexts)
        plog('12 秒没动静，补点一次发布: ' + (again || '(没找到按钮)'))
        await sleep(1500)
        continue
      }

      const v = await evalJs(doc, successCode)
      if (v === null) {
        /* ★ 取值失败基本等于「iframe 已经换页，手里这个 frame 句柄作废了」。
         * 视频号点完「直接发表」会把表单 iframe 换成视频管理列表，
         * 之后一直对着旧句柄取值永远是 null —— 明明已经发出去，
         * 日志却写「没确认到结果」。所以这里重新定位文档再继续等。 */
        doc = await pickDoc(wc, p, 8000)
        await sleep(1200)
        continue
      }
      /* ★ 成功必须留一行日志。原来这条路径一声不响就 return ok:true，
       * 日志里只有开头和结尾两行 —— 我因此把一次「快手发成功了」看成失败，
       * 白查了一轮。 */
      if (v) { plog('success by page text'); success = true; break }
      await dismissGuide(doc, p.guideTexts || null)
      await sleep(1500)
    }
    if (!success) {
      /* 这一条是用户最容易遇到的「看起来点了，但没说成功」。光记一句
       * 「没确认到结果」等于什么都没说：可能是弹了二次确认框、被校验拦住、
       * 或者其实已经发出去了只是提示文字不在 successHints 里。把落地 URL、
       * 正文、所有发布类候选按钮都记下来，下次照着日志就能改选择器。 */
      const st2 = await pageState(doc)
      const cand = await evalJs(doc, `
        (()=>{
          const out=[];
          for(const b of document.querySelectorAll('button,[role="button"],a,span,div')){
            if(!b.getClientRects().length) continue;
            const x=(b.innerText||b.textContent||'').trim();
            if(!x||x.length>8) continue;
            if(!/发布|发表|提交|确定|确认|取消/.test(x)) continue;
            out.push(x + (b.disabled?'(disabled)':'') + '@' + b.tagName);
          }
          return out.slice(0,20);
        })()
      `)
      /* ★ 抖音这种「点完一直转『正在发布』」的情况，卡的是平台自己的转码/审核，
       * 不是我们没点上。这时候报「没确认到结果」会让用户以为白发了，跑去手动重发，
       * 结果平台上出现两条。所以只要它确实进入过「正在发布」，就按「已提交」回报，
       * 并把话说明白：去作品管理看，别重复发。 */
      if (sawPublishing >= 3) {
        plog(`submitted-pending url=${st2.url} 见到 ${sawPublishing} 次「正在发布」，按已提交处理`)
        await detachCdp(wc)
        return { ok: true, pending: true, note: '已提交，平台还在处理（转码/审核）。过一两分钟到作品管理看一下，别重复发。' }
      }
      plog(`no-success url=${st2.url} len=${st2.len} cand=${JSON.stringify(cand)} text=${String(st2.text).slice(0, 300)}`)
      /* 留张现场图。「点了发布但没确认到结果」这种，日志永远差最后一步：
       * 到底是弹了个校验提示、还是按钮压根没点上。一张图立刻见分晓。 */
      await shot(wc, 'no-success-' + p.name)
      await detachCdp(wc)
      return { ok: false, error: '点了发布但没确认到结果，请看窗口里的提示' }
    }
    prog('done', 100, '发布成功')
    job.ok = true
    await detachCdp(wc)
    // 不自动关窗口：用户可能还要看一眼
    return { ok: true, platform: p.name }
  } catch (e) {
    /* ★ 异常必须落到日志里。快手那次发布明明成功了（视频管理里已经能看到作品），
     * 日志却只有一句「--- publish end」，用户看到的就是「快手失败」。
     * 原因就是中途抛了个异常被这里吞掉，连 message 都没留。 */
    plog('publish error: ' + String((e && e.stack) || e))
    try { await detachCdp(wc) } catch (_) {}
    return { ok: false, error: String((e && e.message) || e) }
  } finally {
    plog('--- publish end')
    /* autoClose（一键发布）时必须自己收窗口：publish() 有七八个提前 return
     * （加载失败、白屏、没找到上传框、上传超时…），每个都去补 close 早晚会漏一个，
     * 漏了就是「发了 4 个平台，桌面上留 4 个窗口」。统一放 finally 里只写一次。 */
    if (opts.autoClose) {
      try { await detachCdp(wc) } catch (_) {}
      if (job.keepOpen) {
        /* 需要登录：窗口已经停在登录页，必须留给用户扫码。
         * 关掉它等于把「唯一的登录入口」关了，用户还得回设置页重来一遍。 */
        plog('keepOpen 窗口留给用户登录')
      } else if (job.ok) {
        try { if (!w.isDestroyed()) w.close() } catch (_) {}
      } else {
        /* 失败时窗口里是一张诊断卡（打不开 / 白屏 / 没找到上传框）。
         * 立刻关掉等于把唯一的原因也关掉了 —— 用户只看到「抖音失败」四个字。
         * 留 8 秒让他看清，然后自己关；不 await，后面平台的节奏不受影响。 */
        try {
          if (!w.isDestroyed()) setTimeout(() => {
            try { if (!w.isDestroyed()) w.close() } catch (_) {}
          }, 8000)
        } catch (_) {}
      }
    }
    if (currentJob === job) currentJob = null
  }
}

/**
 * 顺序发到多个平台。抖音 → 视频号 → 快手 → 小红书，一个发完再开下一个。
 *
 * 为什么串行而不是并发：一是同一个账号同时发多条容易被判异常，
 * 二是并发会同时挂 4 个 CDP、4 个上传，机械硬盘那点写带宽直接打满。
 *
 * 任何一个平台失败都不中断后面的 —— 用户要的是「能发几个发几个」，
 * 不是「第一个失败就全废」。结果按平台逐条回给页面。
 */
async function publishMany(opts) {
  const list = (Array.isArray(opts && opts.platforms) ? opts.platforms : []).filter((id) => PROFILES[id])
  if (!list.length) return { ok: false, error: '没有选中任何平台', results: [] }

  const token = ++manyToken
  manyRunning++
  const stopped = () => token !== manyToken
  const results = []
  const emit = (o) => {
    try { if (opts.onProgress) opts.onProgress(o) } catch (e) {}
  }
  /* 每个平台占 1/N 的总进度区间，pp.pct 是这个平台内部的 0-100 */
  const basePct = (i, inner) => {
    const pct = Math.round(((i + Math.min(100, Math.max(0, inner || 0)) / 100) / list.length) * 100)
    return Math.min(99, pct)
  }

  plog(`=== publishMany start total=${list.length} list=${list.join(',')}`)

  for (let i = 0; i < list.length; i++) {
    const id = list[i]
    const p = PROFILES[id]
    const base = { index: i, total: list.length, platform: id, name: p.name }

    if (stopped()) {
      results.push({ platform: id, name: p.name, ok: false, aborted: true, error: '已中断' })
      continue
    }

    /* 平台之间停一下。四个平台秒发会被风控看成脚本；
     * 顺带也让「上一个窗口刚关、下一个窗口就开」不至于看起来像异常。 */
    if (i > 0) await sleep(jitter(3000, 7000))

    /* 睡完必须**再查一次**中断标记。用户点的可能正是这几秒的空档，
     * 只在循环开头查的话，这一觉醒来照样会开下一个窗口 —— 点了「中断」
     * 却看见新窗口又冒出来，最让人火大。 */
    if (stopped()) {
      results.push({ platform: id, name: p.name, ok: false, aborted: true, error: '已中断' })
      continue
    }

    emit(Object.assign({ step: 'one-start', pct: basePct(i, 0), msg: `正在发 ${p.name}（${i + 1}/${list.length}）` }, base))

    let r
    try {
      r = await publish({
        platform: id,
        file: opts.file,
        title: opts.title,
        desc: opts.desc,
        tags: opts.tags,
        coverFile: opts.coverFile,
        autoClose: true,
        onProgress: (pp) => emit(Object.assign({}, pp, base, {
          pct: basePct(i, pp.pct),
          msg: `${p.name}：${(pp && pp.msg) || ''}`,
        })),
      })
    } catch (e) {
      r = { ok: false, error: String((e && e.message) || e) }
    }

    results.push(Object.assign({ platform: id, name: p.name }, r))
    plog(`publishMany ${id} ok=${!!r.ok} err=${r.error || ''}`)

    emit(Object.assign({
      step: r.ok ? 'one-done' : (r.needLogin ? 'one-login' : 'one-fail'),
      pct: Math.min(99, Math.round(((i + 1) / list.length) * 100)),
      msg: r.ok ? (r.pending ? `${p.name} 已提交，平台处理中` : `${p.name} 发布成功`)
        : r.needLogin ? `${p.name} 需要先登录`
        : `${p.name} 失败：${r.error || '未知原因'}`,
    }, base, { result: { ok: !!r.ok, needLogin: !!r.needLogin, error: r.error || '' } }))
  }

  const okCount = results.filter((x) => x.ok).length
  const aborted = stopped()
  const msg = aborted
    ? `已中断：成功 ${okCount} / ${list.length}`
    : `全部结束：成功 ${okCount} / ${list.length}`
  emit({ step: 'all-done', pct: 100, msg, results })
  plog(`=== publishMany end ok=${okCount}/${list.length} aborted=${aborted}`)
  manyRunning--
  return { ok: okCount > 0 && !aborted, results, okCount, total: list.length, aborted }
}

/** 退出某个发布平台的登录（清掉那个持久分区里的 cookie / storage） */
async function logout(platformId) {
  const p = PROFILES[platformId]
  if (!p) return { ok: false, error: '不支持的平台' }
  try {
    clearStatusCache(platformId)
    const ses = session.fromPartition(p.partition)
    await ses.clearStorageData()
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
}

module.exports = {
  PROFILES,
  loginStatus,
  loginStatusFresh,
  clearStatusCache,
  isBusy,
  openLogin,
  publish,
  publishMany,
  logout,
  abort,
  /* 只给 desktop/_verify-publish.mjs 用：那几个底层动作在真实平台上没法反复试
   * （要登录、会真的发出去），只能在本地等价页面上验。不要在产品代码里调。 */
  __test: { attachCdp, detachCdp, setFileInput, fillInput, fillEditor, clickByText, waitFor,
            pickDoc, evalJs, pageState, mouseClickAt, shot,
            /* 封面这一套单独暴露，方便不跑整条发布流程也能验：
             * 一次完整发布会花 4 分钟，调封面选择器时等不起。 */
            setCoverFromFile, coverEditorInfo, finishCoverEditor, closeCoverEditor },
}
