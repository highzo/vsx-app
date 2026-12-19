<template>
  <view class="wrap">
    <!-- (1) 版本卡 -->
    <view class="card">
      <view class="card-head">
        <text class="h1">视频剪影解说</text>
        <text class="badge ok" v-if="S.engine">{{ engineVer }}</text>
        <text class="badge faint" v-else>v1.0.0</text>
      </view>

      <view v-if="S.connected" class="kv mt-s">
        <text class="k">引擎地址</text>
        <text class="v mono">{{ S.engine.root || apiBaseUrl }}</text>
      </view>
      <view class="kv">
        <text class="k">连接状态</text>
        <text class="v" :class="S.connected ? 'ok' : ''">{{ S.connected ? '已连上' : '没连上' }}</text>
      </view>
    </view>

    <!-- (2) 功能入口 -->
    <view class="card">
      <view class="card-head">
        <text class="h2">快速入口</text>
      </view>
      <view class="btn-row">
        <button class="btn ghost grow" @click="go('/pages/help/help')">帮助与说明</button>
        <button class="btn ghost grow" @click="go('/pages/ad/ad')">广告位</button>
      </view>
    </view>

    <!-- (3) 剪好的视频 -->
    <view class="card">
      <view class="card-head">
        <view><text class="idx">01</text><text class="h2">剪好的视频</text></view>
        <text v-if="items.length" class="badge">{{ items.length }} 条</text>
      </view>

      <view v-if="items.length">
        <view class="list">
          <view v-for="(it, i) in items" :key="i" class="item">
            <view class="row between">
              <view style="flex:1;min-width:0">
                <view class="t" :title="it.name">{{ it.name.length > 24 ? it.name.slice(0, 24) + '…' : it.name }}</view>
                <view class="m">{{ formatDur(it.dur) }} · {{ formatSize(it.size) }} · {{ formatDate(it.time) }}</view>
              </view>
              <button class="btn sm" @click="pickAndPublish(it.file)">去发布</button>
            </view>
          </view>
        </view>
      </view>
      <view v-else class="empty">
        还没有成片，先去「制作」做一条
      </view>
    </view>

    <!-- (4) 底部灰字 -->
    <view class="hint" style="margin-top: 18px;">本机运行 · 不上传云端</view>
  </view>
</template>

<script setup>
import { computed, ref } from 'vue'
import { onShow } from '@dcloudio/uni-app'
import { S, boot } from '../../common/store.js'
import { api, engine } from '../../common/api.js'

const items = ref([])
const isLoading = ref(false)

const engineVer = computed(() => {
  const e = S.engine
  if (!e) return 'v1.0.0'
  const av = e.app_version || '1.0.0'
  const ev = e.version || '0.0.0'
  return `v${av} · 引擎 ${ev}`
})

const apiBaseUrl = computed(() => {
  try {
    const eng = engine()
    return eng.base || ''
  } catch { return '' }
})

function go(url) {
  uni.navigateTo({ url })
}

function formatDur(s) {
  if (!s || s <= 0) return '--'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

function formatSize(b) {
  if (!b) return '--'
  if (b >= 1073741824) return (b / 1073741824).toFixed(1) + ' GB'
  if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB'
  return (b / 1024).toFixed(0) + ' KB'
}

function formatDate(ts) {
  if (!ts) return '--'
  try {
    const d = new Date(ts)
    return `${d.getMonth()+1}/${d.getDate()} ${d.getHours()}:${d.getMinutes().toString().padStart(2,'0')}`
  } catch { return String(ts).slice(0, 10) }
}

async function loadOutList() {
  if (!S.connected || isLoading.value) return
  isLoading.value = true
  try {
    const r = await api.outList()
    const list = (r.items || []).slice(0, 20)
    items.value = list.map((it) => ({
      name: it.file || '',
      dur: it.dur || 0,
      size: it.size || 0,
      // 引擎返回的是 mtime（ISO 字符串）。这里曾经取 it.time，字段名不对，
      // 结果每条的时间都显示成 --，看起来像「没有时间」其实只是读错了键。
      time: it.mtime || '',
      file: it.file || '',
    }))
  } catch (e) {
    items.value = []
  } finally {
    isLoading.value = false
  }
}

function pickAndPublish(fileName) {
  uni.setStorageSync('vsx.publish.pick', fileName)
  uni.switchTab({ url: '/pages/publish/publish' })
}

onShow(async () => {
  try { await boot() } catch {}
  await loadOutList()
})
</script>

<style scoped>
.ok { color: var(--ok); font-weight: 600; }
.faint { color: var(--faint); }
</style>