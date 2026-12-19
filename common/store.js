import { reactive } from 'vue'
import { api, engine, hasEngine } from './api.js'
import { STYLES } from './fmt.js'

/**
 * 全局状态。
 *
 * 为什么这些要放全局：tabBar 切页面会重建页面实例，正在做的那条片子如果只存在
 * 页面里，切去「发布」再切回来就得重做一遍。所以「当前这条片子」的所有进度
 * （视频、解说词、配音、成片）都放这里，并且落一份到本地存储，关掉 App 也不丢。
 */
export const S = reactive({
  ready: false,
  connected: false,
  engine: null, // /api/app/info 的返回
  connectError: '',

  settings: null, // 服务端设置（模型、广告位默认值）
  voices: [],
  voiceRec: {}, // 风格 → 推荐音色，服务端 /api/voices 给的
  /* 音色分类筛选：all / male / female / dialect。默认全部，别替用户预设。 */
  voiceFilter: 'all',

  // 当前这条片子
  file: '', // uploads 里的文件名
  title: '',
  dur: 0,
  w: 0,
  h: 0,
  style: 'plain', // 默认「原剧解说」：只讲画面里的原剧，不加人设
  /* 角色称呼：写解说词时全篇统一这么叫。空着就用默认的「小帅/小美」——
   * 同一个人一会儿叫名字一会儿叫「这个男人」，是解说最容易劝退的地方。 */
  cast: { male: '小帅', female: '小美', other: '' },
  scenes: [], // [{start,end,name,lines[],cue}]
  raw: '', // 模型原始返回，JSON 解析失败时给用户看
  mp3: '', // voice/ 里的文件名
  mp3Seconds: 0,
  mp3Engine: '', // sapi
  voice: '', // 选中的音色 id
  voiceFit: 'gaps', // 解说落点：'gaps'=只填原片人声空隙；'full'=整段铺解说
  out: '', // out/ 里的文件名
  outSize: 0,
  outSeconds: 0,

  job: null, // 合成任务 {id,state,pct,msg}
  styles: [], // 后端 /api/styles；失败时用 fmt.js 的 STYLES
  parts: [], // 当前片子的分节 [{i,start,end,dur,state,scenes,mp3,out}]
  partIndex: 0, // 0=整片模式；1 起=第几节
  batch: null, // 一键生成进度 {running,done,total,current,error}
  videos: [], // 素材库
  motion: 'none', // 运镜模式：'none' | 'kenburns'
  motionInfo: null, // 最近一次画面检测结果（不落盘）
})

const DRAFT_KEY = 'vsx.draft'

const DRAFT_FIELDS = ['file', 'title', 'dur', 'w', 'h', 'style', 'scenes', 'raw', 'mp3', 'mp3Seconds', 'mp3Engine', 'voice', 'voiceFit', 'out', 'outSize', 'outSeconds', 'parts', 'partIndex', 'motion']

export function saveDraft() {
  const d = {}
  DRAFT_FIELDS.forEach((k) => (d[k] = S[k]))
  try {
    uni.setStorageSync(DRAFT_KEY, JSON.stringify(d))
  } catch (e) {
    /* 存不下就算了，不影响当前使用 */
  }
}

export function loadDraft() {
  try {
    const raw = uni.getStorageSync(DRAFT_KEY)
    if (!raw) return
    const d = typeof raw === 'string' ? JSON.parse(raw) : raw
    DRAFT_FIELDS.forEach((k) => {
      if (d[k] !== undefined && d[k] !== null) S[k] = d[k]
    })
  } catch (e) {
    /* 草稿坏了就当没有 */
  }
}

export function clearDraft() {
  DRAFT_FIELDS.forEach((k) => {
    if (k === 'scenes') S[k] = []
    else if (k === 'style') S[k] = 'plain'
    else if (typeof S[k] === 'number') S[k] = 0
    else S[k] = ''
  })
  S.job = null
  saveDraft()
}

export async function boot(force) {
  if (S.ready && !force) return S
  S.ready = true
  if (!hasEngine()) {
    S.connected = false
    S.connectError = '还没有设置服务器地址'
    return S
  }
  try {
    S.engine = await api.info()
    S.connected = true
    S.connectError = ''
  } catch (e) {
    S.connected = false
    S.connectError = e.message
    return S
  }
  loadDraft()
  await Promise.all([
    loadSettings().catch(() => {}),
    loadVideos().catch(() => {}),
    api
      .voices()
      .then((r) => {
        S.voices = r.voices || []
        S.voiceRec = r.recommend || {}
        /* 上次选的音色可能已经不存在了：换了机器、在线音色降级成系统语音、
         * 或者存的是 edge| 开头而这次没有 Python。不校正的话 picker 指向空值，
         * 点合成只会得到一句「音色不存在」，看着就像配音坏了。 */
        const ids = S.voices.map((v) => v.id)
        if (S.voice && ids.indexOf(S.voice) < 0) {
          const rec = (S.voiceRec && S.voiceRec[S.style]) || null
          const hit = rec && rec.id && ids.indexOf(rec.id) >= 0 ? rec.id : ''
          const cn = (S.voices.find((v) => /zh/i.test(v.culture || '')) || {}).id || ''
          S.voice = hit || cn || ''
        }
      })
      .catch(() => {}),
  ])
  if (!S.styles.length) {
    try {
      const r = await api.styles()
      S.styles = (r && r.styles) || []
    } catch (e) {
      S.styles = []
    }
  }
  if (!S.styles.length) S.styles = STYLES
  return S
}

export async function reconnect() {
  S.ready = false
  return boot(true)
}

export async function loadSettings() {
  const r = await api.settings()
  S.settings = r.settings || null
  return S.settings
}

export async function loadVideos() {
  const r = await api.videos()
  S.videos = r.videos || []
  return S.videos
}

/** 拉这部片子的分节记录。没有就返回空数组，不抛错。 */
export async function loadParts(file) {
  if (!file) return []
  const r = await api.parts(file)
  S.parts = ((r && r.project && r.project.parts) || []).map((p) => ({
    i: Number(p.i) || 0,
    start: Number(p.start) || 0,
    end: Number(p.end) || 0,
    dur: Number(p.dur) || 0,
    state: String(p.state || 'pending'),
    scenes: Array.isArray(p.scenes) ? p.scenes : [],
    mp3: String(p.mp3 || ''),
    out: String(p.out || ''),
  }))
  if (S.partIndex > S.parts.length) S.partIndex = S.parts.length ? 1 : 0
  return S.parts
}

export async function loadVoices() {
  const r = await api.voices()
  S.voices = r.voices || []
  return S.voices
}

/** 把一条素材设为当前片子（换片时清掉旧的解说词/配音/成片，免得张冠李戴） */
export function pickVideo(v) {
  S.file = v.file
  S.title = v.file.replace(/\.[^.]+$/, '')
  S.dur = v.dur || 0
  S.w = v.w || 0
  S.h = v.h || 0
  S.scenes = []
  S.raw = ''
  S.mp3 = ''
  S.mp3Seconds = 0
  S.mp3Engine = ''
  S.out = ''
  S.outSize = 0
  S.outSeconds = 0
  S.job = null
  S.parts = []
  S.partIndex = 0
  S.batch = null
  saveDraft()
}

export function resetEngine() {
  S.engine = null
  S.connected = false
  S.settings = null
  S.videos = []
  S.voices = []
}

export { engine }
