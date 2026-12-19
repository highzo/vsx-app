<template>
  <view class="wrap">
    <view v-if="!S.connected" class="banner err">
      <text>{{ S.connectError || '还没连上电脑上的引擎' }}：先到「设置」填地址和口令。</text>
      <view class="mt-s">
        <button class="btn sm" @click="goSettings">去设置</button>
      </view>
    </view>

    <view class="banner info">
      片头 / 片尾是真插一段整屏卡片；<text class="em">中段改成顶部一条半透明横幅</text>，
      原片画面照常走、声音照常放，横幅挂 N 秒后自己消失，不改时长。
      横幅上的广告词会念出来，链接会印在横幅第二行。
    </view>

    <!-- 位置 -->
    <view class="card">
      <view class="card-head">
        <view><text class="idx">01</text><text class="h2">放哪</text></view>
        <text class="badge on">{{ posName }}</text>
      </view>

      <view class="plat">
        <view
          v-for="p in POSITIONS"
          :key="p.id"
          class="p"
          :class="{ on: form.ad_pos === p.id }"
          @click="setPos(p.id)"
        >
          <view class="n">{{ p.name }}</view>
          <view class="d">{{ p.desc }}</view>
        </view>
      </view>
    </view>

    <!-- 时长 -->
    <view v-if="form.ad_pos !== 'none'" class="card">
      <view class="card-head">
        <view><text class="idx">02</text><text class="h2">挂多久</text></view>
        <text class="badge on">{{ form.ad_sec }} 秒</text>
      </view>
      <view class="chips">
        <view
          v-for="s in durOptions"
          :key="s"
          class="chip"
          :class="{ on: Number(form.ad_sec) === s }"
          @click="setSec(s)"
        >
          {{ s }} 秒
        </view>
      </view>
      <view class="hint">
        8 秒只够念一句短话；16 / 25 秒能让广告词念完整，还能多说一句卖点。
        片头 / 片尾是整屏卡片，中段是顶部横幅。
      </view>
    </view>

    <!-- 文案 -->
    <view class="card">
      <view class="card-head">
        <view><text class="idx">03</text><text class="h2">说什么</text></view>
      </view>

      <view v-if="form.ad_pos === 'none'" class="empty">
        现在选的是「不加」。换成片头 / 中段 / 片尾才能填文案。
      </view>

      <template v-else>
        <label class="field">
          <view class="label">广告文案 <i>（会念出来，也印在横幅上）</i></view>
          <input
            v-model="form.ad_text"
            class="input"
            placeholder="例：本视频由某某品牌赞助"
            @input="onEdit"
          />
          <view class="hint">一行 20 字左右最好念；太长会折成两行并截断。</view>
        </label>

        <label class="field">
          <view class="label">跳转链接 <i>（印在横幅第二行，成片里点这里）</i></view>
          <input v-model="form.ad_url" class="input" placeholder="https://…（可不填）" @input="onEdit" />
          <view class="mt-s">
            <button class="btn sm ghost" :disabled="!form.ad_url" @click="openLink(form.ad_url)">
              {{ form.ad_url ? '打开这个链接试试' : '还没填链接' }}
            </button>
          </view>
          <view class="hint">
            成片是一条视频，平台不允许视频里点链接；但在这里和出片页可以直接点开。
            横幅上会显示去掉 https:// 的短地址。
          </view>
        </label>
      </template>
    </view>

    <!-- 当前生效 -->
    <view class="card">
      <view class="card-head">
        <view><text class="idx">04</text><text class="h2">现在生效的</text></view>
      </view>
      <view class="kv">
        <text class="k">位置</text><text class="v">{{ savedName }}</text>
      </view>
      <view v-if="saved.ad_pos !== 'none'" class="kv">
        <text class="k">时长</text><text class="v">{{ saved.ad_sec }} 秒</text>
      </view>
      <view class="kv">
        <text class="k">文案</text><text class="v">{{ saved.ad_text || '（没写）' }}</text>
      </view>
      <view class="kv" v-if="saved.ad_url">
        <text class="k">链接</text>
        <text class="v link" @click="openLink(saved.ad_url)">{{ saved.ad_url }} ↗</text>
      </view>
      <view class="hint">出片时会读这里。三端共用同一份设置，手机改完电脑上也生效。</view>
    </view>

    <button class="btn block" :disabled="saving || !dirty" @click="save">
      {{ saving ? '保存中…' : dirty ? '保存广告位设置' : '已经是保存过的状态' }}
    </button>

    <view class="hint">
      广告素材（图片 / 视频）目前不支持叠加，只能用文字。想贴图，先用剪映之类压进原片里。
    </view>
  </view>
</template>

<script setup>
import { computed, reactive, ref } from 'vue'
import { onShow } from '@dcloudio/uni-app'
import { S, boot, loadSettings } from '../../common/store.js'
import { api } from '../../common/api.js'
import { toast } from '../../common/fmt.js'

const POSITIONS = [
  { id: 'head', name: '片头', desc: '开头先放一张整屏卡片' },
  { id: 'mid', name: '中段', desc: '45% 处顶部半透明横幅，画面不挡' },
  { id: 'tail', name: '片尾', desc: '结束前放一张整屏卡片' },
  { id: 'none', name: '不加', desc: '干净出片' },
]

/* 三档时长：8 秒念一句短话，16 秒能念两句，25 秒够把卖点说完。
 * 片头 / 片尾是整屏卡片，太短会闪，所以给的是短档。
 */
const DUR = {
  head: [3, 5, 8],
  mid: [8, 16, 25],
  tail: [5, 8, 16],
  none: [8],
}

const form = reactive({ ad_pos: 'none', ad_text: '', ad_url: '', ad_sec: 8 })
const saved = reactive({ ad_pos: 'none', ad_text: '', ad_url: '', ad_sec: 8 })
const saving = ref(false)

const durOptions = computed(() => DUR[form.ad_pos] || DUR.mid)

const dirty = computed(
  () =>
    form.ad_pos !== saved.ad_pos ||
    form.ad_text !== saved.ad_text ||
    form.ad_url !== saved.ad_url ||
    Number(form.ad_sec) !== Number(saved.ad_sec)
)

const posName = computed(() => {
  const p = POSITIONS.find((x) => x.id === form.ad_pos)
  return p ? p.name : form.ad_pos
})
const savedName = computed(() => {
  const p = POSITIONS.find((x) => x.id === saved.ad_pos)
  return p ? p.name + ' ' + saved.ad_sec + ' 秒' : saved.ad_pos || '不加'
})

function goSettings() {
  uni.switchTab({ url: '/pages/settings/settings' })
}

function setPos(id) {
  form.ad_pos = id
  // 换位置时把时长夹到这一档的合法值，别让「片尾 25 秒」这种没选项的值留着
  const opts = DUR[id] || DUR.mid
  if (!opts.includes(Number(form.ad_sec))) form.ad_sec = opts[0]
}

function setSec(s) {
  form.ad_sec = s
}

function openLink(url) {
  const u = String(url || '').trim()
  if (!u) return
  const full = /^https?:\/\//i.test(u) ? u : 'https://' + u
  /* 桌面壳里 window.open 靠不住（uni-app 编译后的包装在 Electron 里经常什么都不做），
   * 所以优先走主进程的 shell.openExternal —— 那是唯一确定能拉起系统浏览器的通道。 */
  const desk = typeof window !== 'undefined' ? window.VSX_DESKTOP : null
  if (desk && typeof desk.openExternal === 'function') {
    desk.openExternal(full).then((ok) => {
      if (!ok) copyLink(full)
    })
    return
  }
  // #ifdef H5
  window.open(full, '_blank')
  // #endif
  // #ifndef H5
  copyLink(full)
  // #endif
}

function copyLink(full) {
  uni.setClipboardData({
    data: full,
    success: () => toast('链接已复制，粘到浏览器就能打开'),
  })
}

function onEdit() {
  /* v-model 已经改了，这里只是占位，方便以后加即时预览 */
}

function fillFromSettings() {
  const s = S.settings || {}
  form.ad_pos = s.ad_pos || 'none'
  form.ad_text = s.ad_text || ''
  form.ad_url = s.ad_url || ''
  const opts = DUR[form.ad_pos] || DUR.mid
  form.ad_sec = opts.includes(Number(s.ad_sec)) ? Number(s.ad_sec) : opts[0]
  saved.ad_pos = form.ad_pos
  saved.ad_text = form.ad_text
  saved.ad_url = form.ad_url
  saved.ad_sec = form.ad_sec
}

async function save() {
  if (saving.value) return
  saving.value = true
  try {
    const r = await api.saveSettings({
      ad_pos: form.ad_pos,
      ad_text: form.ad_text,
      ad_url: form.ad_url,
      ad_sec: Number(form.ad_sec) || 8,
    })
    S.settings = r.settings || S.settings
    saved.ad_pos = form.ad_pos
    saved.ad_text = form.ad_text
    saved.ad_url = form.ad_url
    saved.ad_sec = form.ad_sec
    toast('存好了，出片就用这个')
  } catch (e) {
    toast(e.message || '保存失败')
  } finally {
    saving.value = false
  }
}

onShow(async () => {
  try {
    await boot()
  } catch (e) {
    /* ignore */
  }
  if (!S.connected) return
  if (!S.settings) {
    try {
      await loadSettings()
    } catch (e) {
      /* ignore */
    }
  }
  // 只在本地还没改过的时候同步服务端值，别覆盖用户正在改的内容
  if (!dirty.value) fillFromSettings()
})
</script>
