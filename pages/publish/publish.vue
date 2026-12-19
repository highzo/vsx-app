<template>
  <view class="wrap">
    <view v-if="!S.connected" class="banner err">
      <text>{{ S.connectError || '还没连上电脑上的引擎' }}：先到「设置」填地址和口令。</text>
      <view class="mt-s">
        <button class="btn sm" @click="goSettings">去设置</button>
      </view>
    </view>

    <!-- 「我的」页选了某条成片再跳过来时，得让用户看见选的是哪一条，
         否则他以为进来的是上一次做的那条 -->
    <view v-if="pickedFrom" class="banner info">
      <text>已选中的成片：{{ pickedFrom }}</text>
    </view>

    <!-- 成片 -->
    <view class="card">
      <view class="card-head">
        <view><text class="idx">01</text><text class="h2">要发的片子</text></view>
        <text v-if="S.out" class="badge ok">{{ size(S.outSize) }}</text>
      </view>

      <view v-if="S.out">
        <video class="video" :src="fileUrl('/out/' + S.out)" controls></video>
        <view class="kv mt-s">
          <text class="k">文件</text><text class="v">{{ S.out }}</text>
        </view>
        <view class="kv">
          <text class="k">时长</text><text class="v">{{ dur(S.outSeconds) }}</text>
        </view>
        <view class="btn-row mt">
          <button class="btn ghost grow" @click="downloadOut">下载成片</button>
          <button class="btn sm ghost" @click="goWork">重做一条</button>
        </view>
      </view>
      <view v-else class="empty">
        还没有成片。先去「制作」页把片子出出来。
        <view class="mt-s">
          <button class="btn sm" @click="goWork">去制作</button>
        </view>
      </view>
    </view>

    <!-- 平台 -->
    <view class="card">
      <view class="card-head">
        <view><text class="idx">02</text><text class="h2">发到哪</text></view>
        <text class="tiny">点一个平台</text>
      </view>

      <view class="plat">
        <view
          v-for="p in PLATFORMS"
          :key="p.id"
          class="p"
          :class="{ on: platform === p.id }"
          @click="pickPlatform(p.id)"
        >
          <view class="n">{{ p.name }}</view>
          <view class="d">{{ p.desc }}</view>
          <view class="mt-s">
            <text class="badge" :class="p.auto || p.mode === 'direct' ? 'ok' : 'warn'">
              {{ p.auto ? '自动发布' : p.mode === 'direct' ? '有接口' : '手动' }}
            </text>
          </view>
        </view>
      </view>
    </view>

    <!-- 文案 -->
    <view class="card" v-if="platform">
      <view class="card-head">
        <view><text class="idx">03</text><text class="h2">{{ platformName(platform) }} 的文案</text></view>
        <text class="tiny">{{ plan.tags.length }} 个标签</text>
      </view>

      <view v-if="planError" class="banner warn">
        {{ planError }}　下面的标题和文案可以自己写，不影响下载成片。
      </view>

      <label class="field">
        <view class="label">标题 <i>{{ plan.title.length }}/{{ plan.titleMax || 30 }} 字（小红书上限 20）</i></view>
        <input v-model="plan.title" class="input" :maxlength="plan.titleMax || 30" placeholder="片名 01" @blur="onTitleBlur" />
      </label>
      <view class="hint">
        标题只留文字和数字：不带 # @，也不带《》【】、。：；—— 视频号、快手对符号的判定各自不同，
        只要带符号就可能被判「特殊字符」拒发。想加话题请放在下面的「话题标签」，那部分只在文案里出现。
      </view>

      <label class="field">
        <view class="label">文案 / 简介 <i>{{ (plan.desc || '').length }}/{{ plan.descMax || 150 }} 字（含话题要留位）</i></view>
        <textarea
          v-model="plan.desc"
          class="textarea"
          :maxlength="plan.descMax || 150"
          placeholder="文案"
          @blur="saveLocal"
        ></textarea>
      </label>
      <view class="hint">
        各平台对文案长度卡得不一样，快手最紧：描述 + 话题合计别超过 150 字，超了整条发不出去。
        上面这个上限已经把话题标签的字数扣掉了。
      </view>

      <view class="field">
        <view class="label">话题标签</view>
        <view class="row wrap2">
          <text v-for="t in plan.tags" :key="t" class="badge">{{ t }}</text>
        </view>
      </view>

      <view class="btn-row">
        <button class="btn grow" @click="copyAll">复制标题 + 文案</button>
        <button class="btn ghost sm" @click="copyTags">只复制标签</button>
      </view>

      <view class="hint">{{ honest }}</view>
    </view>

    <!-- 封面 -->
    <view class="card" v-if="platform">
      <view class="card-head">
        <view><text class="idx">04</text><text class="h2">封面</text></view>
        <button class="btn sm ghost" :disabled="!S.file || coverBusy" @click="makeCover">
          {{ coverBusy ? '抽帧中…' : '抽一帧当封面' }}
        </button>
      </view>
      <image v-if="coverUrl" class="video" :src="coverUrl" mode="widthFix"></image>
      <view v-else class="empty">还没封面。点右上角从原片里抽一帧。</view>
      <view class="hint">抖音/小红书竖封面是另外的尺寸要求，这里抽的是原片比例，够用但不是最优。</view>
    </view>

    <!-- 自动发布（桌面版）：开真实窗口，模拟人上传 + 填文案 + 点发布 -->
    <view class="card" v-if="platform && isAuto">
      <view class="card-head">
        <view><text class="idx">05</text><text class="h2">自动发布到 {{ platformName(platform) }}</text></view>
        <text class="badge" :class="loginState === 'in' ? 'ok' : 'warn'">{{ loginText }}</text>
      </view>

      <view v-if="!hasDesktop" class="hint">
        自动发布要用电脑上的桌面版（它自带浏览器内核）。手机上现在请复制文案 + 下载成片手动发。
      </view>

      <template v-else>
        <view v-if="pubPct > 0" class="bar">
          <view class="fill" :style="{ width: pubPct + '%' }"></view>
        </view>
        <view v-if="pubMsg" class="hint">{{ pubMsg }}</view>

        <view class="btn-row">
          <button
            v-if="loginState !== 'in'"
            class="btn grow"
            :disabled="pubBusy"
            @click="doLogin"
          >
            {{ pubBusy ? '打开登录窗…' : '先登录' + platformName(platform) }}
          </button>
          <button
            v-else
            class="btn grow"
            :disabled="pubBusy || !S.out"
            @click="doPublish"
          >
            {{ pubBusy ? '发布中…' : '开始发布' }}
          </button>
          <button v-if="pubBusy" class="btn ghost sm" @click="doAbort">中断</button>
        </view>

        <view class="hint">
          会在桌面上开一个真实浏览器窗口：自动上传成片、填标题和文案、点发布。
          第一次要扫码登录，登录状态会记住，下次直接发。
        </view>
        <view v-if="!S.out" class="hint">还没有成片，先去「制作」出一条。</view>
      </template>
    </view>

    <!-- 一键发布：一条片子按顺序发到多个平台 -->
    <view class="card" v-if="hasDesktop && S.out">
      <view class="card-head">
        <view><text class="idx">06</text><text class="h2">一键发布（按顺序）</text></view>
        <text class="tiny">{{ allPicked.length }} 个平台</text>
      </view>
      <text class="sub">
        固定按「抖音 → 视频号 → 快手 → 小红书」的顺序，一个发完再开下一个，每个发完自动关窗。
        中间可以点中断，中断后不再开新平台。
      </text>

      <view class="list mt-s">
        <view
          v-for="(p, i) in autoList"
          :key="p.id"
          class="all-row"
          :class="{ on: allPicked.indexOf(p.id) >= 0 }"
          @click="toggleAll(p.id)"
        >
          <view class="box">{{ allPicked.indexOf(p.id) >= 0 ? '✓' : '' }}</view>
          <text class="nm">{{ p.name }}</text>
          <text class="badge" :class="pubStates[p.id] === 'in' ? 'ok' : 'warn'">
            {{ pubStates[p.id] === 'in' ? '已登录' : (pubStates[p.id] === 'out' ? '未登录' : '待确认') }}
          </text>
          <text class="ord">{{ i + 1 }}</text>
        </view>
      </view>

      <view v-if="allPicked.length === 0" class="hint">
        一个都没勾。默认只勾「已登录」的平台 —— 先到设置页登录，或者直接勾一个，
        发布时会先弹出登录窗让你扫码。
      </view>

      <view v-if="allPct > 0" class="bar mt-s">
        <view class="fill" :style="{ width: allPct + '%' }"></view>
      </view>
      <view v-if="allMsg" class="hint">{{ allMsg }}</view>

      <view class="btn-row mt">
        <button class="btn grow" :disabled="allBusy || !allPicked.length" @click="doPublishAll">
          {{ allBusy ? '正在按顺序发…' : '一键发布到 ' + allPicked.length + ' 个平台' }}
        </button>
        <button v-if="allBusy" class="btn ghost sm" @click="doAbort">中断</button>
      </view>

      <!-- 逐条结果：成功/失败要说清是哪个平台，别只给一句「有失败」 -->
      <view v-if="allResults.length" class="mt">
        <view class="res-row" v-for="r in allResults" :key="'r' + r.platform">
          <text class="nm">{{ r.name }}</text>
          <text class="badge" :class="r.ok ? 'ok' : 'warn'">
            {{ r.ok ? (r.pending ? '已提交' : '成功') : (r.needLogin ? '需登录' : (r.aborted ? '中断' : '失败')) }}
          </text>
          <!-- 抖音这类平台点完发布后会一直转「正在发布」，卡的是它自己的转码/审核。
               这时候报「已发出」是骗人，报「失败」又会让人重复发，所以单独标「已提交」。 -->
          <text class="txt">{{ r.ok ? (r.pending ? (r.note || '已提交，平台还在处理') : '已发出') : (r.error || '') }}</text>
        </view>
      </view>

      <view class="hint">
        用的是当前这条文案（标题 + 简介 + 标签），各平台按自己的字数上限截断。
        想给不同平台写不同的话，用上面那个单选发布。
      </view>
    </view>

    <!-- 直发 -->
    <view class="card" v-if="platform === 'youtube'">
      <view class="card-head">
        <view><text class="idx">07</text><text class="h2">直发</text></view>
      </view>
      <button class="btn block ghost" @click="ytDirect">直发到 YouTube</button>
      <view class="hint">
        YouTube 有开放接口，但要走 OAuth 授权，还没接。现在这一步是复制文案 + 下载成片手动发，
        别指望它自己传上去。
      </view>
    </view>
  </view>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { onShow, onHide, onUnload } from '@dcloudio/uni-app'
import { S, boot } from '../../common/store.js'
import { api, fileUrl } from '../../common/api.js'
import { dur, size, toast, PLATFORMS, AUTO_PLATFORMS, platformName, filmTitle, cleanTitle, clipDesc, DESC_MAX } from '../../common/fmt.js'

const platform = ref('douyin')
const coverUrl = ref('')
/* 引擎里的相对路径（/frames/c_xxx.jpg）。自动发布时交给主进程下载成磁盘文件，
 * 再塞进平台的上传框 —— 这一步以前根本没有，所以发出去的片子封面是黑屏。 */
const coverRel = ref('')
const coverBusy = ref(false)
const planError = ref('')
const pickedFrom = ref('')

/* ---------------- 自动发布（只有桌面壳有） ---------------- */
const hasDesktop = computed(() => {
  if (typeof window === 'undefined') return false
  const d = window.VSX_DESKTOP
  return !!(d && typeof d.publishRun === 'function')
})

const isAuto = computed(() => AUTO_PLATFORMS.indexOf(platform.value) >= 0)

const loginState = ref('unknown') // unknown | in | out
const loginText = computed(() => (loginState.value === 'in' ? '已登录' : loginState.value === 'out' ? '未登录' : '待确认'))
const pubBusy = ref(false)
const pubPct = ref(0)
const pubMsg = ref('')

let offProgress = null
let stopConnectedWatch = null

async function refreshLogin() {
  if (!hasDesktop.value || !isAuto.value) return
  loginState.value = 'unknown'
  try {
    const r = await window.VSX_DESKTOP.publishStatus(platform.value)
    loginState.value = r && r.logged ? 'in' : 'out'
  } catch (e) {
    loginState.value = 'out'
  }
}

async function doLogin() {
  if (!hasDesktop.value) return
  pubBusy.value = true
  pubMsg.value = '请在打开的窗口里扫码登录…'
  try {
    const r = await window.VSX_DESKTOP.publishLogin(platform.value)
    loginState.value = r && r.logged ? 'in' : 'out'
    pubMsg.value = r && r.logged ? '登录好了，可以发布' : '还没登录成功，再扫一次'
  } catch (e) {
    pubMsg.value = '打开登录窗失败：' + (e.message || e)
  } finally {
    pubBusy.value = false
  }
}

/* 跨进程传参必须是「纯数据」。
 * plan 是 reactive()，plan.tags 是个 Proxy；contextBridge 内部走结构化克隆，
 * Proxy 克隆不了，会抛 "An object could not be cloned" —— 看着像 Electron 坏了，
 * 其实只是参数里带了响应式对象。所有要过 IPC 的数据都先过这一道。 */
function plainData(v) {
  try {
    return JSON.parse(JSON.stringify(v === undefined ? null : v))
  } catch (e) {
    return null
  }
}

/** 发布前确保有一张封面图。没有就抽一帧 ——
 * 抖音「设置封面」那一栏空着的时候，AI 推荐封面经常十几秒还在转圈，
 * 最后发出去的封面是黑屏。自己带一张过去，这一段就不会再空转。 */
async function ensureCover() {
  if (coverRel.value) return coverRel.value
  if (!S.file) return ''
  await makeCover()
  return coverRel.value
}

async function doPublish() {
  /* 一键发布正在跑的时候不许再点单发：两个 publish 会同时开窗口，
   * 主进程的 currentJob 只记得后一个，中断就中断错对象。 */
  if (allBusy.value) { toast('一键发布正在跑，等它结束'); return }
  if (!hasDesktop.value || pubBusy.value) return
  if (!S.out) {
    toast('还没有成片')
    return
  }
  pubBusy.value = true
  pubPct.value = 5
  pubMsg.value = '准备中…'
  try {
    const payload = plainData({
      platform: platform.value,
      file: S.out,
      title: cleanTitle(plan.title),
      desc: plan.desc,
      tags: plan.tags,
      cover: await ensureCover(),
    })
    const r = await window.VSX_DESKTOP.publishRun(payload)
    if (r && r.ok) {
      pubPct.value = 100
      pubMsg.value = '发布成功'
      toast('发布成功')
      // 记一笔，方便以后回看成片发过哪些平台
      try {
        await api.publishRecord({
          file: S.out,
          platform: platform.value,
          title: plan.title,
          ok: true,
        })
      } catch (e) {
        /* 记账失败不影响发布结果 */
      }
    } else if (r && r.needLogin) {
      loginState.value = 'out'
      pubMsg.value = '需要先登录，点上面那个按钮'
      pubPct.value = 0
    } else {
      pubMsg.value = (r && r.error) || '没发出去，看窗口里的提示'
      pubPct.value = 0
    }
  } catch (e) {
    pubMsg.value = '出错了：' + (e.message || e)
    pubPct.value = 0
  } finally {
    pubBusy.value = false
  }
}

async function doAbort() {
  try {
    await window.VSX_DESKTOP.publishAbort()
  } catch (e) {
    /* ignore */
  }
  pubBusy.value = false
  pubPct.value = 0
  pubMsg.value = '已中断'
  allBusy.value = false
  allPct.value = 0
  allMsg.value = '已中断'
  allResults.value = []
}

/* ---------------- 一键发布（按顺序发多个平台） ----------------
 * 顺序由 PLATFORMS 的排列决定（抖音 → 视频号 → 快手 → 小红书），主进程按这个顺序串行跑。
 * 页面这边只负责：勾哪个平台、把进度显示出来、把逐条结果列出来。
 */
const autoList = computed(() => PLATFORMS.filter((p) => p.auto))
/* 每个平台能不能发：'in' 已登录 / 'out' 未登录 / 'unknown' 还没问到 */
const pubStates = reactive({})
const allPicked = ref([])
const allBusy = ref(false)
const allPct = ref(0)
const allMsg = ref('')
const allResults = ref([])
/* 用户手动点过勾选框之后，就别再用「已登录的平台」覆盖他的选择 —— 
 * 否则他刚去掉一个平台，切个页回来又被勾上了。 */
let allTouched = false

async function refreshAllLogin() {
  if (!hasDesktop.value) return
  await Promise.all(autoList.value.map(async (p) => {
    try {
      const r = await window.VSX_DESKTOP.publishStatus(p.id)
      /* ok === false 是「这次探测失败」，不代表没登录，保持「待确认」，
       * 别把一个登着的平台显示成未登录、还被自动排除在勾选之外。 */
      if (r && r.ok === false) pubStates[p.id] = ''
      else pubStates[p.id] = r && r.logged ? 'in' : 'out'
    } catch (e) {
      pubStates[p.id] = ''
    }
  }))
  /* 第一次进来：默认只勾已登录的平台。
   * 这样点「一键发布」发出去的都是真能发的，不会先弹三个登录页。 */
  if (!allTouched) {
    allPicked.value = autoList.value.filter((p) => pubStates[p.id] === 'in').map((p) => p.id)
  }
}

function toggleAll(id) {
  if (allBusy.value) return
  allTouched = true
  const i = allPicked.value.indexOf(id)
  if (i >= 0) allPicked.value = allPicked.value.filter((x) => x !== id)
  else allPicked.value = allPicked.value.concat([id])
}

async function doPublishAll() {
  if (pubBusy.value) { toast('单个平台正在发布，等它结束'); return }
  if (!hasDesktop.value || allBusy.value) return
  if (!S.out) { toast('还没有成片'); return }
  if (!allPicked.value.length) { toast('先勾一个平台'); return }

  allBusy.value = true
  allPct.value = 1
  allMsg.value = '准备中…'
  allResults.value = []
  try {
    /* 按 PLATFORMS 的顺序排，而不是用户点的顺序 —— 顺序发布要可预期 */
    const order = autoList.value.filter((p) => allPicked.value.indexOf(p.id) >= 0).map((p) => p.id)
    const payload = plainData({
      platforms: order,
      file: S.out,
      title: cleanTitle(plan.title),
      desc: plan.desc,
      tags: plan.tags,
      cover: await ensureCover(),
    })
    const r = await window.VSX_DESKTOP.publishAll(payload)
    const results = (r && r.results) || []
    allResults.value = results
    const okCount = results.filter((x) => x.ok).length
    allPct.value = 100
    allMsg.value = (r && r.aborted ? '已中断：' : '全部结束：') + `成功 ${okCount} / ${results.length}`
    if (okCount === 0 && r && r.error) allMsg.value = r.error

    /* 逐条记账，方便「我的」页以后回看这条片子发过哪些平台 */
    for (const x of results) {
      try {
        await api.publishRecord({ file: S.out, platform: x.platform, title: plan.title, ok: !!x.ok })
      } catch (e) { /* 记账失败不影响发布结果 */ }
    }
    /* 中途如果在弹窗里扫码登录了，这里顺手刷新，下次就不用再登 */
    await refreshAllLogin()
  } catch (e) {
    allMsg.value = '出错了：' + (e.message || e)
  } finally {
    allBusy.value = false
  }
}

const plan = reactive({ title: '', desc: '', tags: [], titleMax: 30, descMax: 150 })

const honest = computed(() => {
  const p = PLATFORMS.find((x) => x.id === platform.value)
  if (!p) return ''
  return p.mode === 'direct'
    ? '这个平台有开放接口，但还没接授权。现在请复制文案 + 下载成片手动发。'
    : p.desc + '。个人拿不到接口资质，所以只能给你「标题 + 文案 + 成片」，复制粘贴手动发。'
})

function goSettings() {
  uni.switchTab({ url: '/pages/settings/settings' })
}
function goWork() {
  uni.switchTab({ url: '/pages/work/work' })
}

function saveLocal() {
  try {
    uni.setStorageSync(
      'vsx.publish.' + platform.value,
      JSON.stringify({ title: plan.title, desc: plan.desc, tags: plan.tags })
    )
  } catch (e) {
    /* ignore */
  }
}

/**
 * 标题失焦时洗一遍。
 *
 * 为什么不在 input 事件里洗：中文输入法正在拼字的时候改 value，
 * 候选词会被打断，打着打着光标跳走。失焦时洗代价最小 ——
 * 用户看到的是「我打了个 #，松手就没了」，比输入框自己吞字友好。
 */
function onTitleBlur() {
  const t = cleanTitle(plan.title)
  if (t !== plan.title) {
    plan.title = t
    if (!t) toast('标题不能全是符号，写点什么')
  }
  saveLocal()
}

function loadLocal() {
  try {
    const raw = uni.getStorageSync('vsx.publish.' + platform.value)
    if (raw) {
      const d = JSON.parse(raw)
      plan.title = cleanTitle(d.title || '')
      /* 草稿里不存上限（换平台就变了），这里按当前平台补上；
       * 旧草稿存的是长文案，顺手按新上限收回，不然一进页面就超限。 */
      plan.descMax = DESC_MAX[platform.value] || 150
      plan.desc = clipDesc(d.desc || '', plan.descMax)
      plan.tags = d.tags || []
      return true
    }
  } catch (e) {
    /* ignore */
  }
  return false
}

async function pickPlatform(id) {
  if (platform.value === id) return
  platform.value = id
  planError.value = ''
  coverUrl.value = ''
  coverRel.value = ''
  plan.title = ''
  plan.desc = ''
  plan.tags = []
  // 换平台要重新问一次登录状态，不然会把上一个平台的「已登录」带过来
  pubMsg.value = ''
  pubPct.value = 0
  refreshLogin()
  if (loadLocal()) return
  await fetchPlan()
}

async function fetchPlan() {
  if (!S.connected) return
  planError.value = ''
  try {
    const script = (S.scenes || []).map((sc) => (sc.lines || []).join('')).join(' ')
    const r = await api.publishPlan({
      platform: platform.value,
      /* 成片名里带「_第03节」，比草稿里的标题更准 —— 一节一条，序号不能都一样 */
      title: filmTitle(S.out || S.title || S.file || '视频'),
      script: script || S.raw || '',
      /* 原剧输出没有稿子：告诉服务端换一组话题和一句如实的简介，
       * 否则会拿到「（还没有解说词，先去制作页生成）」这种半成品文案。 */
      raw: S.style === 'raw',
      outName: S.out || '',
    })
    plan.title = cleanTitle(r.title || '')
    plan.desc = r.desc || ''
    plan.tags = r.tags || []
    /* 各平台标题上限不一样（小红书 20、视频号 16），输入框跟着当前平台变。
     * 文案上限也一样：快手最紧，描述 + 话题合计 150 字以内，超了整条发不出去，
     * 所以输入框也照平台锁住，用户改文案时看得见还剩多少。 */
    plan.titleMax = r.titleMax || 30
    plan.descMax = r.descMax || 150
    saveLocal()
  } catch (e) {
    planError.value = e.message || '文案没生成出来'
  }
}

function copyAll() {
  uni.setClipboardData({ data: plan.title + '\n\n' + plan.desc + '\n\n' + plan.tags.join(' ') })
}

function copyTags() {
  uni.setClipboardData({ data: plan.tags.join(' ') })
}

/* 每个平台要的封面比例不一样。抽帧时就按目标比例裁好，别指望平台自己裁 ——
 * 抖音把 16:9 硬裁成 4:3 时经常切掉半张脸。 */
const coverRatio = computed(() => {
  const id = platform.value
  if (id === 'douyin') return '4:3'
  if (id === 'xhs') return '3:4'
  if (id === 'kuaishou') return '4:3'
  return '16:9'
})

async function makeCover() {
  if (!S.file || coverBusy.value) return
  coverBusy.value = true
  try {
    const r = await api.cover(S.file, Math.max(1, Math.round((S.dur || 4) * 0.2)), coverRatio.value)
    coverUrl.value = fileUrl(r.url)
    /* 自动发布要把这张图塞进平台的上传框，走的是引擎的 /frames 路径 ——
     * 记相对路径，绝对地址由主进程拼（它才知道引擎在哪个端口）。 */
    coverRel.value = r.url
    toast('封面抽好了')
  } catch (e) {
    toast(e.message || '抽帧失败')
  } finally {
    coverBusy.value = false
  }
}

function downloadOut() {
  if (!S.out) return
  const url = fileUrl('/out/' + S.out)
  // #ifdef H5
  window.open(url)
  // #endif
  // #ifndef H5
  uni.downloadFile({
    url,
    success: (res) => {
      uni.saveVideoToPhotosAlbum({
        filePath: res.tempFilePath,
        success: () => toast('存到相册了'),
        fail: () => toast('存相册失败，检查权限'),
      })
    },
    fail: () => toast('下载失败'),
  })
  // #endif
}

function ytDirect() {
  toast('直发需要 OAuth，还没接。请复制文案后手动上传。')
}

onShow(async () => {
  try {
    await boot()
  } catch (e) {
    /* ignore */
  }
  // 读「我的」页传来的指定成片，设进 S.out 让 publish 页直接用它
  pickedFrom.value = ''
  try {
    const picked = uni.getStorageSync('vsx.publish.pick')
    if (picked) {
      S.out = picked
      S.outSize = 0
      S.outSeconds = 0
      pickedFrom.value = picked
      uni.removeStorageSync('vsx.publish.pick')
    }
  } catch (e) {
    /* ignore */
  }
  /* 登录状态只依赖桌面壳，**不依赖引擎** —— 所以放在 S.connected 的早退之前。
   * 原来两个 refresh 都写在 `if (!S.connected) return` 后面：冷启动时页面先起来、
   * 引擎慢半拍才连上，那一次 onShow 就整个跳过了，一键发布的四个平台一直显示
   * 「待确认」、一个都不勾，用户只能自己乱点。 */
  await Promise.all([refreshLogin(), refreshAllLogin()])
  ensureConnectedWatch()

  if (!S.connected) return
  if (!loadLocal()) await fetchPlan()
})

/* 引擎晚一点才连上时补一次：文案要等引擎才能生成，登录状态顺手再刷一遍。
 * 没有这个 watch，「S.connected 还是 false 时那次早退」之后就再没人管了。
 * 建在 onShow、清在 onHide，不能写在 setup 顶层 —— tabBar 页面切走触发的是
 * onHide 不是 onUnload，把关窗清理只挂在 onUnload 上等于永远不清。 */
function ensureConnectedWatch() {
  if (stopConnectedWatch) return
  stopConnectedWatch = watch(
    () => S.connected,
    async (v) => {
      if (!v) return
      if (!plan.title) await fetchPlan()
      await Promise.all([refreshLogin(), refreshAllLogin()])
    }
  )
}

onHide(() => {
  if (stopConnectedWatch) {
    try { stopConnectedWatch() } catch (e) { /* ignore */ }
    stopConnectedWatch = null
  }
})


/* 发布进度由主进程推过来。必须留着取消函数，否则每次进这个页面都多挂一个
 * 监听器，点一次发布会收到 N 份进度、进度条来回跳。
 * 一键发布和单选发布走的是同一个通道，靠 p.total 区分（批量才有这个字段），
 * 否则一键发布时进度会同时刷两条不同的进度条。 */
if (hasDesktop.value && window.VSX_DESKTOP.onPublishProgress) {
  offProgress = window.VSX_DESKTOP.onPublishProgress((p) => {
    if (!p) return
    if (p.total) {
      if (typeof p.pct === 'number') allPct.value = Math.max(allPct.value, p.pct)
      if (p.msg) allMsg.value = p.msg
      return
    }
    if (typeof p.pct === 'number') pubPct.value = Math.max(pubPct.value, p.pct)
    if (p.msg) pubMsg.value = p.msg
  })
}

onUnload(() => {
  if (stopConnectedWatch) {
    try { stopConnectedWatch() } catch (e) { /* ignore */ }
    stopConnectedWatch = null
  }
  if (offProgress) {
    try { offProgress() } catch (e) { /* ignore */ }
    offProgress = null
  }
})


</script>
