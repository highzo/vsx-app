/**
 * 引擎接口层。
 *
 * 一条硬规矩：所有网络请求都从这里走，页面里不许出现 uni.request。
 * 换服务器地址、加口令、统一翻译错误这三件事只该改一个地方。
 *
 * 错误统一抛 ApiError：message 给人看，code 给程序判断。
 */

const ENGINE_KEY = 'vsx.engine'
const TOKEN_KEY = 'vsx.token'

let _base = ''
let _token = ''

function guessBase() {
  // #ifdef H5
  // 桌面壳（Electron）里页面跑在随机端口上，必须用它注入的引擎地址，
  // 否则会猜成自己那个端口，永远连不上。
  if (typeof window !== 'undefined' && window.VSX_DESKTOP && window.VSX_DESKTOP.engine) {
    return window.VSX_DESKTOP.engine
  }
  // 网页版和引擎同源，直接用当前地址，用户什么都不用填
  if (typeof location !== 'undefined' && /^https?:/.test(location.origin)) {
    return location.origin
  }
  // #endif
  return ''
}

export class ApiError extends Error {
  constructor(message, opt = {}) {
    super(message)
    this.name = 'ApiError'
    this.code = opt.code || 'ERROR'
    this.needToken = !!opt.needToken
    this.status = opt.status || 0
  }
}

export function engine() {
  if (!_base) _base = String(uni.getStorageSync(ENGINE_KEY) || guessBase() || '').replace(/\/+$/, '')
  if (!_token) _token = String(uni.getStorageSync(TOKEN_KEY) || '')
  return { base: _base, token: _token }
}

export function setEngine(url, tok) {
  _base = String(url || '').trim().replace(/\/+$/, '')
  if (_base && !/^https?:\/\//i.test(_base)) _base = 'http://' + _base
  _token = String(tok || '').trim()
  uni.setStorageSync(ENGINE_KEY, _base)
  uni.setStorageSync(TOKEN_KEY, _token)
}

export function hasEngine() {
  return !!engine().base
}

// 拼一个能直接塞进 <video>/<image> 的地址（这些标签带不了自定义头，所以视频和图不校验口令）
export function fileUrl(path) {
  const { base } = engine()
  if (!path) return ''
  if (/^https?:\/\//i.test(path)) return path
  return base + (path.charAt(0) === '/' ? path : '/' + path)
}

// 找片用的视频流代理地址：直连 <video> 带不了自定义头，走 fileUrl 拼好的完整地址
export function findStreamUrl(url) {
  return fileUrl('/api/find/stream?url=' + encodeURIComponent(url))
}

function headers() {
  const h = { 'Content-Type': 'application/json' }
  const { token } = engine()
  if (token) h['X-VSX'] = token
  return h
}

function describeNetworkFail(err) {
  const raw = String((err && (err.errMsg || err.message)) || err || '')
  if (/timeout|超时/i.test(raw)) {
    return '连服务器超时。手机和电脑要在同一个 WiFi；电脑上的解说完工台别关。'
  }
  return '连不上服务器。检查三件事：①地址填的是电脑的局域网地址（形如 192.168.x.x:8787）②手机和电脑同一个 WiFi ③电脑上的解说完工台正在运行。'
}

export function request(path, opt = {}) {
  const { base } = engine()
  if (!base) {
    return Promise.reject(new ApiError('还没设置服务器地址。先到「设置」里填电脑的地址和口令。', { code: 'NO_ENGINE' }))
  }
  const method = (opt.method || 'GET').toUpperCase()
  return new Promise((resolve, reject) => {
    uni.request({
      url: base + path,
      method,
      data: opt.data,
      header: headers(),
      timeout: opt.timeout || 30000,
      success: (res) => {
        const body = res.data
        if (res.statusCode === 401) {
          reject(new ApiError((body && body.error) || '访问口令不对。', { code: 'NEED_TOKEN', needToken: true, status: 401 }))
          return
        }
        if (res.statusCode >= 400) {
          reject(new ApiError((body && body.error) || `服务器返回 ${res.statusCode}`, { status: res.statusCode }))
          return
        }
        if (!body || body.ok === false) {
          reject(new ApiError((body && body.error) || '操作没成功，但服务器没给原因'))
          return
        }
        resolve(body)
      },
      fail: (err) => reject(new ApiError(describeNetworkFail(err), { code: 'NETWORK' })),
    })
  })
}

const get = (p, o) => request(p, { ...(o || {}), method: 'GET' })
const post = (p, data, o) => request(p, { ...(o || {}), method: 'POST', data: data || {} })
const del = (p) => request(p, { method: 'DELETE' })

export const api = {
  // 探活与元信息
  health: () => get('/api/health', { timeout: 8000 }),
  info: () => get('/api/app/info', { timeout: 8000 }),

  // 设置
  settings: () => get('/api/settings'),
  saveSettings: (d) => post('/api/settings', d),
  probeKey: (d) => post('/api/probe_key', d, { timeout: 60000 }),
  motionCheck: (name) => get('/api/motion?name=' + encodeURIComponent(name), { timeout: 180000 }),
  // KEY 池（任务 2B：多 key 轮流用，引擎侧 2A 已定契约）
  keys: () => get('/api/keys', { timeout: 8000 }),
  keySave: (d) => post('/api/keys', d),
  keyRemove: (id) => post('/api/keys/remove', { id }),
  keyTest: (d) => post('/api/keys/test', d, { timeout: 45000 }),

  // 素材
  videos: () => get('/api/videos'),
  outList: () => get('/api/out/list', { timeout: 20000 }),
  removeVideo: (file) => post('/api/videos/delete', { file }),
  cover: (file, t, ratio) =>
    get(`/api/cover?file=${encodeURIComponent(file)}&t=${t || 1}${ratio ? '&ratio=' + encodeURIComponent(ratio) : ''}`),

  // 解说词 / 配音 / 合成
  script: (d) => post('/api/script', d, { timeout: 240000 }),
  voices: () => get('/api/voices'),
  tts: (d) => post('/api/tts', d, { timeout: 120000 }),
  compose: (d) => post('/api/compose', d),
  job: (id) => get(`/api/job/${id}`),

  // 网上找片（搜 B 站 → 下载 → 自动进素材库）
  findStatus: () => get('/api/find/status', { timeout: 8000 }),
  findSearch: (q, page) =>
    get('/api/find/search?q=' + encodeURIComponent(q) + '&page=' + (page || 1), { timeout: 40000 }).then((r) => {
      // 封面统一走引擎代取（图床有防盗链），这里补成完整地址，手机上也能显示
      ;(r.items || []).forEach((it) => {
        if (it.cover) it.cover = fileUrl(it.cover)
      })
      return r
    }),
  findDownload: (d) => post('/api/find/download', d),
  findTask: (id) => get('/api/find/task?id=' + encodeURIComponent(id), { timeout: 8000 }),
  findPreview: (url) => get('/api/find/preview?url=' + encodeURIComponent(url), { timeout: 12000 }),
  findTasks: () => get('/api/find/tasks', { timeout: 8000 }),
  // 桌面壳登录完把 cookie 交给引擎存盘（引擎自己决定写哪儿，不依赖 shell 的 engineDir）
  findSaveCookies: (d) => post('/api/find/cookies', d, { timeout: 30000 }),
  findLogout: (site) => post('/api/find/logout', { site }, { timeout: 12000 }),

  // 风格 / 分节
  styles: () => get('/api/styles', { timeout: 8000 }),
  split: (d) => post('/api/split', d, { timeout: 120000 }),
  parts: (uploadName) => get('/api/parts?uploadName=' + encodeURIComponent(uploadName)),
  savePart: (d) => post('/api/parts/save', d),

  // 发布
  publishPlan: (d) => post('/api/publish/plan', d),
  publishRecord: (d) => post('/api/publish/record', d, { timeout: 15000 }),
  publishLog: () => get('/api/publish/log', { timeout: 15000 }),

  // 上传视频：uni.uploadFile 和 uni.request 是两套，单独写
  uploadVideo(filePath, onProgress) {
    const { base, token } = engine()
    if (!base) return Promise.reject(new ApiError('还没设置服务器地址。', { code: 'NO_ENGINE' }))
    return new Promise((resolve, reject) => {
      const task = uni.uploadFile({
        url: base + '/upload',
        filePath,
        name: 'file',
        header: token ? { 'X-VSX': token } : {},
        success: (res) => {
          let body = res.data
          try {
            body = typeof body === 'string' ? JSON.parse(body) : body
          } catch (e) {
            reject(new ApiError('服务器返回的不是 JSON，地址可能填错了'))
            return
          }
          if (res.statusCode === 401) {
            reject(new ApiError(body.error || '访问口令不对。', { code: 'NEED_TOKEN', needToken: true }))
            return
          }
          if (res.statusCode >= 400 || body.ok === false) {
            reject(new ApiError(body.error || '上传失败'))
            return
          }
          resolve(body)
        },
        fail: (err) => reject(new ApiError(describeNetworkFail(err), { code: 'NETWORK' })),
      })
      if (onProgress && task && task.onProgressUpdate) {
        task.onProgressUpdate((e) => onProgress(e.progress || 0))
      }
    })
  },
}
