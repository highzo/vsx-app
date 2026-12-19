/**
 * 桌面壳往页面里塞三件事：引擎地址、平台、以及「打开外链」的通道。
 * 页面在 http://127.0.0.1:<随机端口> 上跑，如果让它自己去猜，
 * 会猜成自己这个端口，永远连不上引擎。
 *
 * 为什么要有 openExternal：
 *   uni-app 编译出来的页面点链接走 window.open，在 Electron 里这条路径时灵时不灵，
 *   用户点了没反应。走 ipc 到主进程的 shell.openExternal 才是确定的。
 */
const { contextBridge, ipcRenderer } = require('electron')

const arg = process.argv.find((a) => a.startsWith('--vsx-engine='))
const engine = arg ? arg.split('=').slice(1).join('=') : 'http://127.0.0.1:8787'

/* ipc 的参数和返回值都要过结构化克隆，函数、Proxy、DOM 对象都克隆不了，
 * 报出来的错是 "An object could not be cloned"，很容易误判成 Electron 坏了。
 * 页面侧已经自己转纯数据了，这里再兜一层：以后别的地方忘了转，
 * 也不会直接炸，最多是那个字段丢了。 */
function plainData(v) {
  if (v === null || typeof v !== 'object') return v
  try {
    return JSON.parse(JSON.stringify(v))
  } catch (e) {
    return null
  }
}

contextBridge.exposeInMainWorld('VSX_DESKTOP', {
  engine,
  platform: process.platform,
  login: (site) => ipcRenderer.invoke('vsx:login', site),
  // 返回 true/false，页面据此决定要不要退回「复制链接」
  openExternal: async (url) => {
    try {
      const r = await ipcRenderer.invoke('vsx:open-external', url)
      return !!(r && r.ok)
    } catch (e) {
      return false
    }
  },

  /* ---- 模拟人自动发布 ----
   * 这几条只在桌面壳里有。网页版/手机版拿到的是 undefined，页面要用
   * 「typeof desk.publishRun === 'function'」判断能力，别直接调。 */
  publishLogin: (platform) => ipcRenderer.invoke('vsx:publish-login', platform),
  publishStatus: (platform) => ipcRenderer.invoke('vsx:publish-status', platform),
  publishRun: (opts) => ipcRenderer.invoke('vsx:publish-run', plainData(opts)),
  // 一键按顺序发多个平台：opts = { platforms:[id...], file, title, desc, tags }
  publishAll: (opts) => ipcRenderer.invoke('vsx:publish-all', plainData(opts)),
  publishLogout: (platform) => ipcRenderer.invoke('vsx:publish-logout', platform),
  publishAbort: () => ipcRenderer.invoke('vsx:publish-abort'),
  // 返回一个「取消监听」的函数，页面 onUnload 时记得调，否则热切换会重复收事件
  onPublishProgress: (cb) => {
    const h = (e, p) => cb(p)
    ipcRenderer.on('vsx:publish-progress', h)
    return () => ipcRenderer.removeListener('vsx:publish-progress', h)
  },
})
