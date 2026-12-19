<template>
  <view class="wrap">
    <!-- 1. 连接 -->
    <view class="card">
      <view class="card-head">
        <text class="idx">1</text>
        <text class="h2">连接电脑引擎</text>
      </view>
      <text class="sub">手机只是遥控器，剪片和配音都在电脑上跑。先连上电脑。</text>

      <view class="field">
        <text class="label">服务器地址</text>
        <input class="input mono" v-model="form.base" placeholder="192.168.1.8:8787" />
        <text class="hint">电脑的局域网地址。不知道就去看电脑上引擎窗口顶上那行</text>
      </view>

      <view class="field">
        <text class="label">访问口令</text>
        <input class="input mono" v-model="form.token" placeholder="6 位数字" maxlength="6" />
        <text class="hint">电脑上 run-lan.bat 窗口里显示的那 6 位</text>
      </view>

      <view class="btn-row">
        <button class="btn" :disabled="testing" @click="onTestSave">{{ testing ? '连接中…' : '测试并保存' }}</button>
        <button class="btn ghost" @click="onUseLocal">用本机地址</button>
        <button class="btn ghost" @click="onReconnect">重新连接</button>
      </view>

      <view v-if="connMsg" class="banner" :class="connOk ? 'info' : 'err'">
        <text>{{ connMsg }}</text>
      </view>

      <!-- 连上后：手机要填的地址 -->
      <view v-if="S.connected && S.engine" class="mt">
        <text class="label">手机要填的地址</text>
        <view class="list">
          <view
            class="item"
            v-for="(a, i) in (S.engine.addresses || [])"
            :key="'addr' + i"
            @click="copyAddr(a)"
          >
            <text class="mono grow">{{ a }}:{{ S.engine.port }}</text>
            <text class="tiny faint">点一下复制</text>
          </view>
          <view v-if="!(S.engine.addresses && S.engine.addresses.length)" class="empty">
            <text class="faint">引擎没报出局域网地址</text>
          </view>
        </view>

        <view class="mt-s">
          <text class="label">访问口令</text>
          <text class="h1 mono">{{ S.engine.token || form.token || '——' }}</text>
        </view>

        <view v-if="S.engine.lan === false" class="banner warn mt-s">
          <text>引擎没开局域网模式：电脑上双击 run-lan.bat 才能在手机上连</text>
        </view>
      </view>
    </view>

    <!-- 2. 模型（KEY 池：多 key 自动轮流，一个不行自动切下一个） -->
    <view class="card">
      <view class="card-head">
        <text class="idx">2</text>
        <text class="h2">写解说词用的模型</text>
      </view>
      <text class="sub">key 存在电脑上，不存手机里。多个 key 会自动轮流用，一个用不了会自动切到下一个。</text>

      <view v-if="keysLoading" class="empty"><text class="faint">正在读 KEY 列表…</text></view>

      <view v-else-if="keysErr" class="banner err"><text>{{ keysErr }}</text></view>

      <template v-else>
        <view v-if="!keys.length" class="empty">
          <text class="faint">还没有配置 KEY，点下面加一个</text>
        </view>

        <view class="list" v-if="keys.length">
          <view class="kitem" v-for="k in keys" :key="k.id">
            <view class="khd">
              <text class="kn">{{ k.name || (k.model || '未命名') }}</text>
              <text class="kbadge" :class="kbadgeClass(k)">{{ kbadgeText(k) }}</text>
            </view>
            <view class="km"><text class="mono">{{ k.model || '——' }} · {{ k.key || '——' }}</text></view>
            <view v-if="k.status === 'failed' && k.lastError" class="kerr">
              <text class="mono">{{ k.lastError }}</text>
            </view>
            <view class="kbtns">
              <button class="btn sm ghost" :disabled="testingId === k.id" @click="onKeyTest(k)">
                {{ testingId === k.id ? '测试中…' : '测一下' }}
              </button>
              <button class="btn sm ghost" @click="onKeyRemove(k)">删除</button>
              <text v-if="testingMsg[k.id]" class="kmsg" :class="testingOk[k.id] ? 'okc' : 'errc'">{{ testingMsg[k.id] }}</text>
            </view>
          </view>
        </view>

        <button class="btn ghost block" @click="showAdd = !showAdd">
          {{ showAdd ? '收起' : '+ 添加一个 KEY' }}
        </button>

        <view v-if="showAdd" class="kadd">
          <view class="field">
            <text class="label">名称 <i>随便起，可空</i></text>
            <input class="input" v-model="addForm.name" placeholder="Agnes 备用" />
          </view>
          <view class="field">
            <text class="label">接口地址 base</text>
            <input class="input mono" v-model="addForm.base" placeholder="https://apihub.agnes-ai.com/v1" />
          </view>
          <view class="field">
            <text class="label">模型名 model</text>
            <input class="input mono" v-model="addForm.model" placeholder="agnes-3.0-flash" />
          </view>
          <view class="field">
            <text class="label">API Key</text>
            <input class="input mono" v-model="addForm.key" password placeholder="sk-..." />
          </view>
          <view class="btn-row">
            <button class="btn sm ghost" :disabled="addTesting" @click="onAddTest">
              {{ addTesting ? '测试中…' : '测一下' }}
            </button>
            <button class="btn sm" :disabled="addSaving" @click="onAddSave">
              {{ addSaving ? '保存中…' : '保存' }}
            </button>
            <button class="btn sm ghost" @click="onAddCancel">取消</button>
          </view>
          <view v-if="addTestMsg" class="hint" :class="addTestOk ? 'okc' : 'errc'">{{ addTestMsg }}</view>
        </view>
      </template>
    </view>

    <!-- 3. 语音 -->
    <view class="card">
      <view class="card-head">
        <text class="idx">3</text>
        <text class="h2">配音用哪个引擎</text>
      </view>
      <view class="plat">
        <view class="p" :class="{ on: form.tts_engine === 'sapi' }" @click="pickTts('sapi')">
          <view class="n">系统语音</view>
          <view class="d">离线，装了就有。这台电脑是「慧慧」，能用变调做三档</view>
        </view>
        <view class="p">
          <view class="n">在线音色</view>
          <view class="d">微软 2025 起加了校验，本地实测 403，这条路走不通</view>
          <view class="mt-s"><text class="badge warn">不可用</text></view>
        </view>
      </view>
      <view class="hint">
        在线音色音质更好，但接口被微软封了，所以现在只能用系统语音。系统语音装了中文声就不会失败，
        只是听起来机械一点。
      </view>
      <view v-if="ttsMsg" class="banner info mt-s">
        <text>{{ ttsMsg }}</text>
      </view>
    </view>

    <!-- 4. 视频网站登录 -->
    <view class="card">
      <view class="card-head">
        <text class="idx">4</text>
        <text class="h2">视频网站登录</text>
      </view>
      <text class="sub">
        一次登录，找片和发布共用。点「去登录」会开一个登录窗口，登录完自动把状态记住。
        抖音和小红书两边都用到，所以它们显示的是「能不能发」——发布用不了就重新登一次。
      </text>

      <view v-if="!canLogin" class="banner warn mt-s">
        <text>登录要用电脑版（桌面图标打开的那个）。手机版没有登录窗口 —— 在电脑上登录一次，登录状态是存在电脑引擎里的，同一台电脑上都算已登录。</text>
      </view>

      <view class="list mt-s">
        <view class="ck-row" v-for="s in siteList" :key="s.key">
          <view class="grow">
            <view class="ck-hd">
              <text class="ck-name">{{ s.name }}</text>
              <text v-if="s.find" class="uses">找片</text>
              <text v-if="s.pub" class="uses pub">发布</text>
            </view>
            <text class="ck-tip">{{ s.tip }}</text>
          </view>
          <text class="badge" :class="ckOk(s) ? 'ok' : 'warn'">{{ ckBadge(s) }}</text>
          <button
            class="btn sm ghost"
            :disabled="!canLogin || s.busy"
            @click="onLogin(s)"
          >{{ s.busy ? '打开中…' : (ckOk(s) ? '换号' : '去登录') }}</button>
        </view>
      </view>

      <view v-if="ckMsg" class="banner info mt-s">
        <text>{{ ckMsg }}</text>
      </view>

      <view class="btn-row mt">
        <button class="btn ghost" @click="onRefreshCk">刷新登录状态</button>
        <button class="btn ghost" @click="onLogoutAll">全部退出</button>
      </view>
    </view>

    <!-- 5. 引擎信息 -->
    <view class="card">
      <view class="card-head">
        <text class="idx">5</text>
        <text class="h2">引擎信息</text>
      </view>
      <view v-if="S.engine">
        <view class="kv"><text class="k">版本</text><text class="v mono">{{ S.engine.app }} v{{ S.engine.version }}</text></view>
        <view class="kv"><text class="k">平台</text><text class="v mono">{{ String(S.engine.platform || '').toUpperCase() }} {{ S.engine.arch }}</text></view>
        <view class="kv"><text class="k">端口</text><text class="v mono">{{ S.engine.port }}</text></view>
        <view class="kv"><text class="k">工作目录</text><text class="v mono">{{ S.engine.root }}</text></view>
        <view class="kv">
          <text class="k">ffmpeg</text>
          <text class="v">
            <text class="badge" :class="S.engine.ffmpeg && S.engine.ffmpeg.ok ? 'ok' : 'warn'">
              {{ S.engine.ffmpeg && S.engine.ffmpeg.ok ? '正常' : '缺失' }}
            </text>
          </text>
        </view>
      </view>
      <view v-else class="empty"><text class="faint">还没连上引擎</text></view>
    </view>

    <!-- 6. 清空草稿 -->
    <view class="card">
      <view class="card-head">
        <text class="idx">6</text>
        <text class="h2">清空草稿</text>
      </view>
      <text class="sub">把当前编辑中的草稿清掉，不影响已经导出的成片。</text>
      <button class="btn danger block mt" @click="onClearDraft">清空草稿</button>
    </view>
  </view>
</template>

<script setup>
import { reactive, ref, computed } from 'vue'
import { onShow, onUnload } from '@dcloudio/uni-app'
import { S, boot, reconnect, loadSettings, resetEngine, saveDraft, clearDraft } from '../../common/store.js'
import { api, engine, setEngine, hasEngine, fileUrl } from '../../common/api.js'
import { dur, size, toast } from '../../common/fmt.js'

const form = reactive({
  base: '',
  token: '',
  modelBase: '',
  model: '',
  key: '',
  temp: 0.8,
  tts_engine: 'sapi'
})

const testing = ref(false)
const probing = ref(false)
const savingModel = ref(false)
const connMsg = ref('')
const connOk = ref(false)
const probeMsg = ref('')
const probeOk = ref(false)
const saveMsg = ref('')
const ttsMsg = ref('')

/* ---- 视频网站登录 ----
 *
 * 这里以前只有三个站（哔哩哔哩/抖音/小红书），因为那时候这块只管「找片下载」。
 * 加了自动发布之后，视频号和快手只在发布侧存在 —— 它们没有引擎侧的 cookie 存档，
 * 登录态活在桌面版的持久分区里（persist:vsx-login-wechat / -kuaishou）。
 * 两边读状态的方式完全不同，所以每一行要标清「这条站是干什么的」：
 *   find: true  → 找片/下载侧，状态来自引擎（api.findStatus）
 *   pub:  true  → 发布侧，状态来自 Electron 分区（VSX_DESKTOP.publishStatus）
 *   pubKey      → 发布侧的 id。注意小红书在 publisher 里叫 xhs，不叫 xiaohongshu。
 *
 * 显示用哪一路？pub 优先。用户点进来十次有九次是想「能不能发出去」，
 * 找片能用但发布不能用的时候，显示「已登录」只会误导。
 */
const ckMsg = ref('')
const siteList = reactive([
  {
    key: 'bilibili', name: '哔哩哔哩', find: true, pub: false,
    tip: '不登录只能搜到一部分，1080P 高码率也要登录才给',
    logged: false, findLogged: false, pubLogged: false, busy: false, checking: false, pubErr: false,
  },
  {
    key: 'douyin', name: '抖音', pubKey: 'douyin', find: true, pub: true,
    tip: '找片和发布共用一次登录（创作者中心）',
    logged: false, findLogged: false, pubLogged: false, busy: false, checking: false, pubErr: false,
  },
  {
    key: 'wechat', name: '微信视频号', pubKey: 'wechat', find: false, pub: true,
    tip: '只在发布时用，扫「视频号助手」后台的码',
    logged: false, findLogged: false, pubLogged: false, busy: false, checking: false, pubErr: false,
  },
  {
    key: 'kuaishou', name: '快手', pubKey: 'kuaishou', find: false, pub: true,
    tip: '只在发布时用，扫「快手创作者中心」的码',
    logged: false, findLogged: false, pubLogged: false, busy: false, checking: false, pubErr: false,
  },
  {
    key: 'xiaohongshu', name: '小红书', pubKey: 'xhs', find: true, pub: true,
    tip: '找片和发布共用一次登录（创作服务平台）',
    logged: false, findLogged: false, pubLogged: false, busy: false, checking: false, pubErr: false,
  },
])

// 只有桌面壳（Electron）往页面里注入了 login 才有登录能力；手机端 canLogin 为 false，按钮禁用
const canLogin = computed(() => typeof window !== 'undefined' && !!(window.VSX_DESKTOP && window.VSX_DESKTOP.login))
// 发布侧的登录状态只有桌面版问得到
const canPubStatus = computed(() => typeof window !== 'undefined' && !!(window.VSX_DESKTOP && window.VSX_DESKTOP.publishStatus))

/* 抖音/小红书是两条线：找片走引擎的 cookie 存档，发布走 Electron 分区。
 * 两边可能一个有一个没有，只显示「未登录」会让人以为整个号都掉了 ——
 * 实际上找片还能用。所以不一致时直接说清是哪一边没登。 */
function ckOk(s) {
  if (s.checking) return false
  if (!s.find || !s.pub) return !!s.logged
  return s.findLogged && s.pubLogged
}

function ckBadge(s) {
  /* 「检测中」必须单独显示。发布侧现在是真打开发布页看（不再读 cookie），
   * 要 5~8 秒；这段时间显示「未登录」就是在说谎，用户会以为号掉了去重登。 */
  if (s.checking) return '检测中…'
  if (s.pubErr) return '检测失败'
  if (!s.find || !s.pub) return s.logged ? '已登录' : '未登录'
  if (s.findLogged && s.pubLogged) return '已登录'
  if (!s.findLogged && !s.pubLogged) return '未登录'
  return s.pubLogged ? '找片未登录' : '发布未登录'
}

async function loadCk() {
  /* 找片侧：引擎里的 cookie 存档。没连上引擎或这个站不支持就保持 false。 */
  try {
    const r = await api.findStatus()
    const arr = (r && r.cookies) || []
    for (const s of siteList) {
      if (!s.find) continue
      const hit = arr.find((x) => x.site === s.key)
      s.findLogged = !!(hit && hit.logged)
    }
  } catch (e) {
    /* 没连上引擎就保持原样，别弹一堆错 */
  }

  /* 发布侧：Electron 持久分区。四个平台并发问 —— 现在每个都要真开一次发布页，
   * 串着问要三十多秒，并发达大概八秒。主进程有 5 分钟缓存，第二次进页面瞬时返回。 */
  if (canPubStatus.value) {
    const rows = siteList.filter((s) => s.pub)
    for (const s of rows) { s.checking = true; s.pubErr = false }
    await Promise.all(rows.map(async (s) => {
      try {
        const r = await window.VSX_DESKTOP.publishStatus(s.pubKey)
        /* ok === false 是「这次探测失败」（断网/超时），不是「没登录」。
         * 混为一谈的话，用户明明登着却看到未登录，去重登反而把会话搞乱。 */
        if (r && r.ok === false) { s.pubErr = true; s.pubLogged = false }
        else s.pubLogged = !!(r && r.logged)
      } catch (e) {
        s.pubErr = true
        s.pubLogged = false
      } finally {
        s.checking = false
      }
    }))
  }

  /* 合并成一个 status。发布优先 —— 理由见上面那段注释。 */
  for (const s of siteList) {
    s.logged = s.pub ? s.pubLogged : s.findLogged
  }
}

async function onLogin(s) {
  if (!canLogin.value || s.busy) return
  s.busy = true
  ckMsg.value = ''
  try {
    /* 只有发布能力的站（视频号/快手）：直接开发布登录窗。
     * 它的分区和真正发布时用的是同一个（persist:vsx-login-xxx），
     * 在这里登录完，发布页立刻就是已登录，不用再扫一次。 */
    if (s.pub && !s.find) {
      /* 老版桌面壳（加了发布之前打的包）没有 publishLogin，直接调会抛
       * "publishLogin is not a function"，用户只看到一句英文。先探一下。 */
      if (typeof window.VSX_DESKTOP.publishLogin !== 'function') {
        ckMsg.value = '这个桌面版还不支持登录' + s.name + '，换最新安装包再试'
        return
      }
      const r = await window.VSX_DESKTOP.publishLogin(s.pubKey)
      await loadCk()
      ckMsg.value = s.logged
        ? s.name + ' 登录成功，可以去「发布」页发了'
        : (r && r.logged ? s.name + ' 登录窗已关闭' : s.name + ' 还没登录成功，可以再点一次')
      return
    }

    /* 有找片能力的站：走引擎那条登录窗 —— 它除了写分区，还会把 cookie
     * 导出成 Netscape 格式交给引擎，搜索和下载才带得上登录身份。 */
    const r = await window.VSX_DESKTOP.login(s.key)
    const cks = (r && r.cookies) || []
    if (!cks.length) {
      ckMsg.value = s.name + ' 没拿到登录状态（窗口关太早或者没登录完），可以再点一次'
      await loadCk()
      return
    }
    /* 交给引擎存盘：不依赖桌面壳有没有记住引擎目录 —— 引擎在线启动时它根本不会问目录 */
    const up = await api.findSaveCookies({ site: s.key, cookies: cks })
    if (up && up.logged) ckMsg.value = s.name + ' 登录成功，已记住 ' + (up.count || 0) + ' 条登录信息'
    else ckMsg.value = s.name + ' 收到 ' + ((up && up.count) || 0) + ' 条 cookie，但没看到登录标记，可能没登录完'
    await loadCk()
  } catch (e) {
    ckMsg.value = '登录没成功：' + ((e && e.message) || e)
  } finally {
    s.busy = false
  }
}

async function onRefreshCk() {
  await loadCk()
  ckMsg.value = '登录状态已重新读取'
}

async function onLogoutAll() {
  for (const s of siteList) {
    /* 引擎侧的 cookie 存档 */
    if (s.find) {
      try { await api.findLogout(s.key) } catch (e) {}
    }
    /* 发布侧的持久分区。不清的话用户以为退干净了，
     * 其实抖音创作者中心还挂着登录态 —— 换个号发就发到旧号上。 */
    if (s.pub && canPubStatus.value) {
      try { await window.VSX_DESKTOP.publishLogout(s.pubKey) } catch (e) {}
    }
    s.logged = false
    s.findLogged = false
    s.pubLogged = false
  }
  ckMsg.value = '已退出所有网站登录（找片和发布都退了）'
}

/* ---- KEY 池列表（任务 2B） ---- */
const keys = ref([])
const keysLoading = ref(false)
const keysErr = ref('')
const showAdd = ref(false)
const testingId = ref('')
const testingMsg = ref({})
const testingOk = ref({})
const addForm = reactive({ name: '', base: '', model: '', key: '' })
const addTesting = ref(false)
const addSaving = ref(false)
const addTestMsg = ref('')
const addTestOk = ref(false)

function kbadgeClass(k) {
  if (!k.enabled) return 'off'
  if (k.status === 'ok') return 'ok'
  if (k.status === 'cooling') return 'cooling'
  if (k.status === 'failed') return 'failed'
  return 'off'
}

function kbadgeText(k) {
  if (!k.enabled) return '已停用'
  if (k.status === 'cooling') {
    const n = Number(k.cooldownLeft) || 0
    return n > 0 ? `冷却 ${n}s` : '冷却中'
  }
  if (k.status === 'failed') return '失败'
  return '可用'
}

async function loadKeys() {
  keysLoading.value = true
  keysErr.value = ''
  try {
    const r = await api.keys()
    keys.value = (r && r.keys) || []
  } catch (e) {
    keysErr.value = (e && e.message) || '读 KEY 列表失败'
  } finally {
    keysLoading.value = false
  }
}

async function onKeyTest(k) {
  testingId.value = k.id
  testingMsg.value = Object.assign({}, testingMsg.value, { [k.id]: '测试中…' })
  try {
    const r = await api.keyTest({ id: k.id })
    if (r && r.ok) {
      testingOk.value = Object.assign({}, testingOk.value, { [k.id]: true })
      testingMsg.value = Object.assign({}, testingMsg.value, { [k.id]: `通了 ${r.ms}ms` })
    } else {
      testingOk.value = Object.assign({}, testingOk.value, { [k.id]: false })
      testingMsg.value = Object.assign({}, testingMsg.value, { [k.id]: `不通：${(r && (r.error || r.reply)) || '未知'}` })
    }
  } catch (e) {
    testingOk.value = Object.assign({}, testingOk.value, { [k.id]: false })
    testingMsg.value = Object.assign({}, testingMsg.value, { [k.id]: `不通：${(e && e.message) || '未知'}` })
  } finally {
    testingId.value = ''
  }
}

function onKeyRemove(k) {
  uni.showModal({
    title: '删除 KEY',
    content: `确认删除 KEY「${k.name || k.model || '未命名'}」？`,
    success: async (res) => {
      if (!res.confirm) return
      try {
        const r = await api.keyRemove(k.id)
        if (r && r.keys) keys.value = r.keys
        else await loadKeys()
        toast('已删除')
      } catch (e) {
        toast((e && e.message) || '删除失败')
      }
    },
  })
}

function onAddCancel() {
  showAdd.value = false
  addTestMsg.value = ''
}

async function onAddTest() {
  addTestMsg.value = ''
  if (!addForm.base || !addForm.model || !addForm.key) {
    toast('base、model、key 三项都要填')
    return
  }
  addTesting.value = true
  try {
    const r = await api.keyTest({ base: addForm.base, model: addForm.model, key: addForm.key })
    if (r && r.ok) {
      addTestOk.value = true
      addTestMsg.value = `通了 ${r.ms}ms`
    } else {
      addTestOk.value = false
      addTestMsg.value = `不通：${(r && (r.error || r.reply)) || '未知'}`
    }
  } catch (e) {
    addTestOk.value = false
    addTestMsg.value = `不通：${(e && e.message) || '未知'}`
  } finally {
    addTesting.value = false
  }
}

async function onAddSave() {
  if (!addForm.base || !addForm.model || !addForm.key) {
    toast('base、model、key 三项都要填')
    return
  }
  addSaving.value = true
  try {
    const r = await api.keySave({ name: addForm.name, base: addForm.base, model: addForm.model, key: addForm.key })
    if (r && r.keys) keys.value = r.keys
    else await loadKeys()
    showAdd.value = false
    addForm.name = ''
    addForm.base = ''
    addForm.model = ''
    addForm.key = ''
    addTestMsg.value = ''
    toast('已保存')
  } catch (e) {
    toast((e && e.message) || '保存失败')
  } finally {
    addSaving.value = false
  }
}

const keyPlaceholder = computed(() => {
  if (S.settings && S.settings.has_key) {
    return `已保存（${S.settings.key_masked || '****'}），不改就留空`
  }
  return 'sk-...'
})

function fillFromState() {
  const e = engine()
  if (e && e.base) form.base = e.base
  if (e && e.token) form.token = e.token
  const st = S.settings || {}
  if (st.base) form.modelBase = st.base
  if (st.model) form.model = st.model
  if (st.tts_engine) form.tts_engine = st.tts_engine
  if (typeof st.temp === 'number') form.temp = st.temp
}

async function refresh() {
  try {
    if (hasEngine()) await reconnect()
  } catch (e) {}
  try {
    const st = await api.settings()
    // 接口回的是 {ok, settings}。整包塞进 S.settings 的话，S.settings.base 永远是
    // undefined，页面三个输入框会一直空着 —— 这个坑在别的项目上踩过一次。
    if (st && st.settings) {
      S.settings = Object.assign({}, S.settings || {}, st.settings)
    }
  } catch (e) {}
  fillFromState()
}

onShow(() => {
  refresh()
  loadKeys()
  loadCk()
})

onUnload(() => {})

async function onTestSave() {
  if (!form.base) { toast('先填服务器地址'); return }
  testing.value = true
  connMsg.value = ''
  try {
    setEngine(form.base, form.token)
    await reconnect()
    if (S.connected && S.engine) {
      connOk.value = true
      connMsg.value = `连上了：引擎 v${S.engine.version} · ${S.engine.platform} · 端口 ${S.engine.port}`
      fillFromState()
    } else {
      connOk.value = false
      connMsg.value = S.connectError || '连不上，检查地址和口令'
    }
  } catch (e) {
    connOk.value = false
    connMsg.value = S.connectError || (e && e.message) || '连不上'
  } finally {
    testing.value = false
  }
}

function onUseLocal() {
  form.base = '127.0.0.1:8787'
  toast('这只有在电脑上开这个 App 才有用')
}

async function onReconnect() {
  testing.value = true
  connMsg.value = ''
  try {
    await reconnect()
    if (S.connected && S.engine) {
      connOk.value = true
      connMsg.value = `连上了：引擎 v${S.engine.version} · ${S.engine.platform} · 端口 ${S.engine.port}`
    } else {
      connOk.value = false
      connMsg.value = S.connectError || '连不上'
    }
  } catch (e) {
    connOk.value = false
    connMsg.value = S.connectError || (e && e.message) || '连不上'
  } finally {
    testing.value = false
  }
}

function copyAddr(a) {
  const port = (S.engine && S.engine.port) || 8787
  uni.setClipboardData({ data: `${a}:${port}` })
}

async function onProbe() {
  probing.value = true
  probeMsg.value = ''
  try {
    const r = await api.probeKey({ base: form.modelBase, model: form.model, key: form.key })
    if (r && r.ok) {
      probeOk.value = true
      probeMsg.value = `通了，用了 ${r.ms} 毫秒，模型回了：${r.reply}`
    } else {
      probeOk.value = false
      probeMsg.value = (r && (r.error || r.reason)) || '没通'
    }
  } catch (e) {
    probeOk.value = false
    probeMsg.value = (e && e.message) || '没通'
  } finally {
    probing.value = false
  }
}

async function onSaveModel() {
  savingModel.value = true
  saveMsg.value = ''
  try {
    const payload = { base: form.modelBase, model: form.model, temp: form.temp }
    if (form.key) payload.key = form.key
    const r = await api.saveSettings(payload)
    if (r && r.ok === false) {
      toast((r && r.error) || '保存失败')
    } else {
      saveMsg.value = '模型设置已保存到电脑'
      form.key = ''
      try {
        const st = await api.settings()
        if (st && st.settings) S.settings = Object.assign({}, S.settings || {}, st.settings)
      } catch (e) {}
    }
  } catch (e) {
    toast((e && e.message) || '保存失败')
  } finally {
    savingModel.value = false
  }
}

async function pickTts(v) {
  form.tts_engine = v
  ttsMsg.value = ''
  try {
    const r = await api.saveSettings({ tts_engine: v })
    if (r && r.ok === false) {
      toast((r && r.error) || '保存失败')
    } else {
      ttsMsg.value = '已切到系统语音（离线，慧慧）'
      if (S.settings) S.settings.tts_engine = v
    }
  } catch (e) {
    toast((e && e.message) || '保存失败')
  }
}

function onClearDraft() {
  uni.showModal({
    title: '清空草稿',
    content: '确定清空当前草稿？已导出的成片不受影响。',
    success: (res) => {
      if (res.confirm) {
        // 这里原来调的是 saveDraft(null) —— 它没有参数，等于把当前草稿又存了一遍，
        // 按下去什么都没发生。清草稿要用 clearDraft()。
        clearDraft()
        toast('草稿已清空')
      }
    }
  })
}
</script>
