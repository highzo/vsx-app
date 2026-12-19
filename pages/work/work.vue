<template>
  <view class="wrap">
    <!-- 连不上就说清楚连不上 -->
    <view v-if="!S.connected" class="banner err">
      <text>{{ S.connectError || '还没连上电脑上的引擎' }}：先到「设置」填地址和 6 位口令。</text>
      <view class="mt-s">
        <button class="btn sm" @click="goSettings">去设置</button>
      </view>
    </view>

    <!-- 四步进度。原剧输出只有两步（选片 → 出片），中间两个点亮不了，留着只会让人以为还没做完 -->
    <view class="steps">
      <view class="s" :class="{ on: !!S.file }"></view>
      <view v-if="!isRaw" class="s" :class="{ on: hasScenes }"></view>
      <view v-if="!isRaw" class="s" :class="{ on: !!S.mp3 }"></view>
      <view class="s" :class="{ on: !!S.out }"></view>
    </view>

    <!-- 01 选视频 -->
    <view class="card">
      <view class="card-head">
        <view><text class="idx">01</text><text class="h2">选视频</text></view>
        <text class="tiny">{{ (S.videos || []).length }} 个素材</text>
      </view>

      <view v-if="S.file" class="drop has">
        <view class="big">{{ S.file }}</view>
        <view class="tiny mt-s">
          {{ S.dur ? dur(S.dur) : '时长未知' }} · {{ S.w || '?' }}×{{ S.h || '?' }}
        </view>
      </view>

      <!-- 画面静止检测提示：只在有 motionInfo 且选了片子时显示 -->
      <view v-if="S.file && S.motionInfo" class="mtip mt" :class="{ checking: S.motionInfo.state === 'checking', fail: S.motionInfo.state === 'fail', warn: S.motionInfo.state === 'done' && S.motionInfo.static }">
        <template v-if="S.motionInfo.state === 'checking'">
          <view class="mtip-title">⏳ 正在检查这个片子的画面变化…（长片要十几秒）</view>
        </template>
        <template v-else-if="S.motionInfo.state === 'fail'">
          <view class="mtip-title">画面检查没做成：{{ S.motionInfo.error }}</view>
        </template>
        <template v-else-if="S.motionInfo.static">
          <view class="mtip-title">⚠ 这个片子画面基本不动（封面 / 文字型素材）</view>
          <view class="mtip-hint">出片会是「一张图在讲解」的效果。想要有点动感，可以打开下面的缓慢推镜。</view>
          <view class="mtip-row">
            <text>缓慢推镜 · 让静止画面缓慢推近</text>
            <switch :checked="S.motion === 'kenburns'" color="#9a6a12" @change="onMotionToggle" />
          </view>
        </template>
      </view>

      <view v-if="!S.file" class="drop">
        <view class="big">还没选片子</view>
        <view class="tiny mt-s">从下面素材库点一个，或者上传手机里的视频</view>
      </view>

      <view v-if="(S.videos || []).length" class="list mt">
        <view
          v-for="v in S.videos"
          :key="v.file"
          class="item"
          :class="{ on: S.file === v.file }"
          @click="choose(v)"
        >
          <view class="between">
            <view class="grow">
              <!-- 显示整理过的名字，但 :key / choose(v) 还是用 v.file —— 磁盘上
                   叫什么就是什么，绝不能因为显示层而让素材路径对不上。 -->
              <view class="t">{{ cleanName(v.file) }}</view>
              <view class="m">{{ dur(v.dur) }} · {{ v.w }}×{{ v.h }} · {{ size(v.size) }}</view>
            </view>
            <view class="mat-play" @click.stop="openLocal(v)"><text class="mat-play-ic">▶</text></view>
            <view v-if="S.file === v.file" class="badge on">已选</view>
          </view>
        </view>
      </view>

      <view class="btn-row mt">
        <button class="btn ghost grow" :disabled="uploading" @click="pickLocal">
          {{ uploading ? '上传中 ' + uploadPct + '%' : '选手机/电脑里的视频' }}
        </button>
        <button class="btn sm ghost" @click="reloadVideos">刷新</button>
        <button class="btn sm ghost" @click="toggleFind">网上找片</button>
      </view>

      <view v-if="findOpen" class="find mt">
        <view v-if="curFind" class="find-cur">
          <view class="find-cur-line">
            <text class="find-cur-ic">↓</text>
            <text class="find-cur-t">正在下载 {{ curFind.title || '…' }}{{ curFindMore }}</text>
            <text class="find-cur-pct">{{ curFind.percent || 0 }}%</text>
          </view>
          <view class="find-cur-pg"><view class="find-cur-pg-in" :style="{ width: (curFind.percent || 0) + '%' }"></view></view>
          <view v-if="curFind.speed || curFind.eta" class="find-cur-meta">{{ curFind.speedText }} · 剩 {{ curFind.etaText }}</view>
        </view>

        <view class="find-bar">
          <input class="find-in" v-model="findQ" placeholder="搜片名/剧名，比如 三体" confirm-type="search" @confirm="doFind" />
          <button class="btn sm" :disabled="finding" @click="doFind">{{ finding ? '搜索中' : '搜索' }}</button>
        </view>

        <view class="find-bar mt-s">
          <input class="find-in" v-model="findUrl" placeholder="粘贴抖音/小红书/B站/资源站播放页链接" />
          <button class="btn sm ghost" :disabled="!findUrl" @click="downloadUrl">下载</button>
        </view>

        <view v-if="canLogin" class="find-login mt-s">
          <text class="tiny">下高清/会员内容要先登录</text>
          <button class="btn sm ghost" :disabled="logging" @click="doLogin">{{ logging ? '登录中…' : '登录 B 站' }}</button>
        </view>

        <view v-if="findErr" class="find-err mt-s">{{ findErr }}</view>

        <view v-if="findItems.length" class="list mt-s">
          <view v-for="it in findItems" :key="it.id" class="item find-item" @click="openPreview(it)">
            <image class="find-cover" :src="it.cover" mode="aspectFill" />
            <view class="grow">
              <view class="t">{{ it.title }}</view>
              <view class="m">{{ it.duration }} · {{ it.author }} · {{ it.plays }} 次播放</view>
            </view>
            <text class="find-badge" :class="findBadgeCls(it.url)">{{ findBadgeText(it.url) }}</text>
          </view>
        </view>

        <view v-if="dlList.length" class="find-dls mt-s">
          <view v-for="d in dlList" :key="d.id" class="find-dl">
            <view class="between">
              <text class="find-dl-t">{{ d.title || '下载任务' }}</text>
              <text class="tiny">{{ d.state === 'done' ? '已完成' : d.state === 'failed' ? '失败' : d.percent + '%' }}</text>
            </view>
            <view class="find-pg"><view class="find-pg-in" :style="{ width: (d.percent || 0) + '%' }"></view></view>
            <view v-if="d.state === 'running' && (d.speedText || d.etaText)" class="find-dl-meta">{{ d.speedText }} · 剩 {{ d.etaText }}</view>
            <view v-if="d.error" class="find-err">{{ d.error }}</view>
          </view>
        </view>

        <view class="hint">
          搜到点一下就开始下载，下完自动进上面的素材库。抖音/小红书/资源站的播放页链接可以直接粘到第二个框里。
          爱奇艺、优酷的正片有版权加密，下不了。
        </view>
      </view>

      <view class="hint">
        视频存在电脑的 uploads 目录里。手机上选完会先传过去，大文件慢一点，进度在上面的按钮上。
      </view>
    </view>

    <!-- 02 写解说词 -->
    <view class="card">
      <view class="card-head">
        <view><text class="idx">02</text><text class="h2">{{ isRaw ? '风格' : '写解说词' }}</text></view>
        <text v-if="isRaw" class="badge on">原剧输出</text>
        <text v-else-if="hasScenes" class="badge on">{{ S.scenes.length }} 段</text>
      </view>

      <label class="field">
        <view class="label">这条片子叫什么 <i>（{{ isRaw ? '发布时的标题' : 'AI 按标题猜内容' }}）</i></view>
        <input v-model="S.title" class="input" placeholder="例：我在古代当了一天穷书生" @blur="saveDraft" />
      </label>

      <view v-if="!isRaw" class="field">
        <view class="label">角色称呼 <i>（全篇统一这么叫，别一会儿换一个）</i></view>
        <view class="cast-row">
          <input v-model="S.cast.male" class="input" placeholder="男主：小帅" @blur="saveDraft" />
          <input v-model="S.cast.female" class="input" placeholder="女主：小美" @blur="saveDraft" />
        </view>
        <input v-model="S.cast.other" class="input mt-s" placeholder="配角：老板/警察按身份叫（可不填）" @blur="saveDraft" />
        <view class="hint">填演员真名也行（比如「李成」），写稿时会一直用这个称呼。</view>
        <view v-if="S.style === 'plain'" class="hint">
          原剧解说不用「小帅/小美」这种外号：这里空着或填真名，角色会按画面里的身份叫（穿官服的人、门口的警察）。
        </view>
      </view>

      <view class="field">
        <view class="label">风格 <i>（共 {{ stylesAll.length }} 种）</i></view>
        <view class="styles-grid">
          <view
            v-for="st in shownStyles"
            :key="st.id"
            class="chip"
            :class="S.style === st.id ? 'on' : ''"
            @click="setStyle(st.id)"
          >
            {{ st.name }}
          </view>
        </view>
        <view class="more-styles" @click="showAllStyles = !showAllStyles">
          {{ showAllStyles ? '收起风格' : '更多风格（' + stylesAll.length + '）' }}
        </view>
        <view class="hint">{{ styleHint }}</view>
      </view>

      <view v-if="S.parts.length > 1" class="parts mt">
        <view class="between">
          <text class="sub">长片分段 · 共 {{ S.parts.length }} 节 · 每节约 3 分钟</text>
          <text class="more-styles" @click="resplit">重新切分</text>
        </view>
        <view class="mt-s">
          <view
            v-for="p in S.parts"
            :key="p.i"
            class="part"
            :class="{ on: S.partIndex === p.i }"
            @click="selectPart(p.i)"
          >
            <view class="part-n">第 {{ p.i }} 节</view>
            <view class="part-t">{{ clock(p.start) }} - {{ clock(p.end) }}</view>
            <view class="part-s">{{ partStateText(p) }}</view>
          </view>
        </view>
        <button class="btn ghost block mt-s" :disabled="!!(S.batch && S.batch.running)" @click="isRaw ? batchComposeRaw() : batchGenerate()">
          {{ S.batch && S.batch.running ? (isRaw ? '合成中 ' : '生成中 ') + S.batch.done + '/' + S.batch.total : (isRaw ? '一键合成全部原片' : '一键生成全部解说') }}
        </button>
        <view v-if="S.batch && S.batch.error" class="banner warn mt-s">{{ S.batch.error }}</view>
      </view>

      <!-- 原剧输出：没有 02 的活儿，但**分节照切** —— 一条长片要切成多段分别发，
           跟写不写稿无关。分段列表在上面那张卡里，raw 也显示。 -->
      <view v-if="isRaw" class="banner info mt">
        <view>这一档不写解说词、不合成配音：原片原声直接保留，只把广告位植进去。</view>
        <view class="tiny mt-s">
          广告位现在设的是「{{ adSummary }}」。
        </view>
        <button class="btn sm ghost mt-s" @click="goAd">去改广告位</button>
      </view>
      <button v-if="isRaw" class="btn block mt" :disabled="!S.file || composing" @click="doCompose">
        {{ composing ? '已提交，正在合成…' : rawComposeLabel }}
      </button>

      <button v-if="!isRaw" class="btn block" :disabled="!S.file || scripting" @click="genScript">
        {{ scripting ? 'AI 正在写…' : scriptBtnLabel }}
      </button>
      <view v-if="!isRaw && S.parts.length > 1 && S.partIndex && hasScenes && curChars < curMinChars" class="banner warn mt-s">
        这一节只有 {{ curChars }} 字，比 {{ Math.round(curPartDur) }} 秒画面该有的量少，稿子会显得空，建议重新生成一次。
      </view>

      <view v-if="!isRaw && hasScenes" class="mt">
        <view v-for="(sc, i) in S.scenes" :key="i" class="scene">
          <view class="hd">
            <text class="time">{{ clock(sc.start) }} - {{ clock(sc.end) }}</text>
            <text class="name">{{ sc.name }}</text>
          </view>
          <textarea
            class="textarea"
            :value="(sc.lines || []).join('\n')"
            placeholder="这一段想说什么，一行一句"
            @input="onLines(i, $event)"
            @blur="onLinesBlur"
          ></textarea>
          <view v-if="sc.cue" class="cue"><b>画面</b> {{ sc.cue }}</view>
        </view>
        <view class="hint">一句话一行。配音按行断句，改完记得再去合成配音。</view>
      </view>

      <view v-else-if="!isRaw && S.raw" class="mt">
        <view class="banner warn">
          模型这次没按分段格式回（可能被截断了）。下面已经把它的内容摊成了句子，你可以照着手动分段；更省事的办法是点「重新生成」——服务端会自动重试一次。
        </view>
        <textarea class="textarea" :value="S.raw" disabled></textarea>
      </view>
    </view>

    <!-- 03 配音 -->
    <view v-if="!isRaw" class="card">
      <view class="card-head">
        <view><text class="idx">03</text><text class="h2">配音</text></view>
        <text v-if="S.mp3" class="badge ok">{{ dur(S.mp3Seconds) }}</text>
      </view>

      <view class="field">
        <view class="label">音色 <i>（在线音色含方言 · 按风格自动推荐）</i></view>
        <!-- ★ 34 档音色挤在一个下拉里等于没有。分开性别/方言，用户一眼能看到
             「男声 12 档」，而不是翻了二十行才发现男声只有最后几个。 -->
        <view class="vf-row">
          <text
            v-for="f in voiceFilters"
            :key="f.id"
            class="vf"
            :class="{ on: (S.voiceFilter || 'all') === f.id }"
            @click="setVoiceFilter(f.id)"
          >{{ f.name }}<text v-if="f.n" class="vf-n">{{ f.n }}</text></text>
        </view>
        <picker :range="voiceNames" :value="voiceIndex" @change="onVoice">
          <view class="picker-box">
            <text>{{ curVoiceName || '选一个音色' }}</text>
            <text class="arrow">▾</text>
          </view>
        </picker>
        <view class="hint">{{ voiceHint }}</view>
      </view>

      <button class="btn block" :disabled="!hasScenes || ttsing" @click="genTts">
        {{ ttsing ? '合成中…' : S.mp3 ? '重新合成配音' : '合成配音' }}
      </button>

      <view v-if="S.mp3" class="btn-row mt">
        <button class="btn ghost grow" @click="playMp3">试听</button>
        <button class="btn sm ghost" @click="downloadMp3">存下来</button>
      </view>

      <view class="switch-row mt">
        <text>解说避让人声 · 只在原片没人说话时开口</text>
        <switch :checked="S.voiceFit !== 'full'" color="#9a6a12" @change="onVoiceFitToggle" />
      </view>
      <view class="hint">打开后解说只填原片的空隙，话会变少但不压正片对白；关掉就是整段铺解说。</view>
    </view>

    <!-- 找片：预览弹层（全屏遮罩，点遮罩关闭） -->
    <view v-if="pvOpen" class="pv-mask" @click="closePreview">
      <view class="pv-card" @click.stop="">
        <view class="pv-head">
          <view class="grow">
            <view class="pv-title">{{ pvItem ? pvItem.title : '' }}</view>
            <view v-if="pvItem" class="pv-sub">{{ pvItem.duration }} · {{ pvItem.author }}</view>
          </view>
          <text class="pv-x" @click="closePreview">✕</text>
        </view>

        <view class="pv-body">
          <view v-if="pvLoading" class="pv-tip">正在准备预览…（第一次要下载一小段，几秒钟，之后秒开）</view>
          <!-- 本地取不到流才退回官方播放器：先走代理是为了绕开「禁止站外播放」那页 -->
          <view v-else-if="pvFailed && pv.embedUrl" class="pv-frame">
            <iframe :src="pv.embedUrl" frameborder="0" allowfullscreen allow="autoplay; encrypted-media"></iframe>
          </view>
          <video
            v-else-if="pv.kind === 'direct' && pvStreamUrl"
            class="pv-video"
            :src="pvStreamUrl"
            controls
            autoplay
            playsinline
            @error="onPvError"
          ></video>
          <view v-else-if="pv.kind === 'bilibili'" class="pv-frame">
            <iframe :src="pv.embedUrl" frameborder="0" allowfullscreen allow="autoplay; encrypted-media"></iframe>
          </view>
          <view v-else class="pv-tip">
            <view>{{ pv.error || '这部片取不到播放地址' }}</view>
            <view class="tiny mt-s">可以在设置里登录一下再试，或者直接下载，下完在素材库里看</view>
          </view>
        </view>

        <view v-if="!pvLoading && pvFailed && pv.embedUrl" class="pv-note">
          本地取不到流，换成官方播放器了。要是还提示「无法正常播放」，说明这部片不让站外播放 —— 直接点下面下载，下完在素材库里看。
        </view>
        <view v-else-if="!pvLoading && pv.kind === 'direct'" class="pv-note">
          播放的是前 90 秒试看。要整段就点下面下载。
        </view>

        <view class="pv-foot">
          <button class="btn grow" :class="{ 'btn-dling': pvDl && pvDl.state === 'running' }" :disabled="pvBtnDisabled" @click="pvDoDownload">
            {{ pvDlLabel }}
          </button>
          <view v-if="pvDl" class="pv-pg"><view class="pv-pg-in" :style="{ width: (pvDl.percent || 0) + '%' }"></view></view>
          <view v-if="pvDl && pvDl.state === 'running'" class="pv-meta">{{ pvDl.speedText }} · 剩 {{ pvDl.etaText }}</view>
          <view v-if="pvDl && pvDl.state === 'failed'" class="find-err">{{ pvDl.error }}</view>
        </view>
      </view>
    </view>

    <!-- 本地素材预览：点列表里的播放按钮打开 -->
    <view v-if="lvOpen" class="pv-mask" @click="closeLocal">
      <view class="pv-card" @click.stop="">
        <view class="pv-head">
          <view class="grow">
            <view class="pv-title">{{ lvFile }}</view>
            <view class="pv-sub">{{ lvMeta }}</view>
          </view>
          <text class="pv-x" @click="closeLocal">✕</text>
        </view>
        <view class="pv-body">
          <video class="pv-video" :src="lvUrl" controls autoplay playsinline></video>
        </view>
        <view class="pv-foot pv-foot-row">
          <button class="btn grow" @click="lvPick">就选这个</button>
          <button class="btn sm ghost" @click="closeLocal">关闭</button>
        </view>
      </view>
    </view>

    <!-- 04 出片 -->
    <view class="card">
      <view class="card-head">
        <view><text class="idx">04</text><text class="h2">出片</text></view>
        <text v-if="S.out" class="badge ok">已出片</text>
      </view>

      <view class="kv">
        <text class="k">广告位</text>
        <text class="v">{{ adSummary }}</text>
      </view>
      <view v-if="adLink" class="kv">
        <text class="k">广告链接</text>
        <text class="v link" @click="openAdLink">{{ adLink }} ↗</text>
      </view>
      <view class="btn-row mt-s">
        <button class="btn sm ghost" @click="goAd">去改广告位</button>
      </view>

      <button class="btn block mt" :disabled="!canCompose || composing" @click="doCompose">
        {{ composing ? '已提交，正在合成…' : isRaw ? rawComposeLabel : S.out ? '重新合成成片' : '合成成片' }}
      </button>
      <view v-if="!S.mp3" class="hint">
        {{ isRaw ? '原剧输出：不加解说、不加字幕，只把广告位植进去，原声保留。' : '没有配音也能出片：会用原片声音 + 字幕。' }}
      </view>

      <view v-if="job && job.id" class="mt">
        <view class="between">
          <text class="sub">{{ jobLabel }}</text>
          <text class="tiny mono">{{ job.pct || 0 }}%</text>
        </view>
        <view class="bar"><view class="fill" :style="{ width: (job.pct || 0) + '%' }"></view></view>
        <view v-if="job.msg" class="tiny">{{ job.msg }}</view>
      </view>

      <view v-if="S.out" class="mt">
        <video class="video" :src="fileUrl('/out/' + S.out)" controls></video>
        <!-- 出完片直接给一条去发布的路：原剧输出是「合成完就发」的一档，
             让用户自己想起来去点底部「发布」很容易漏。 -->
        <button class="btn block mt-s" @click="goPublish">去发布</button>
        <!-- 成片里那个网址是烧进画面的，点不动（视频不是网页）。所以在这儿给一条真的能点的。 -->
        <view v-if="adLink" class="kv mt-s">
          <text class="k">广告直达</text>
          <text class="v link" @click="openAdLink">{{ adLink }} ↗</text>
        </view>
        <view class="between mt-s">
          <view class="grow">
            <view class="tiny">{{ S.out }}</view>
            <view class="tiny">{{ size(S.outSize) }} · {{ dur(S.outSeconds) }}</view>
          </view>
          <button class="btn sm" @click="downloadOut">下载成片</button>
        </view>
      </view>
    </view>
  </view>
</template>

<script setup>
import { computed, ref, onUnmounted } from 'vue'
import { onShow, onUnload } from '@dcloudio/uni-app'
import { S, boot, saveDraft, pickVideo, loadVideos, loadVoices, loadSettings, loadParts } from '../../common/store.js'
import { api, fileUrl, findStreamUrl } from '../../common/api.js'
import { dur, clock, size, toast, STYLES, styleName, filmTitle, humanizeRaw, cleanName } from '../../common/fmt.js'

const uploading = ref(false)
const uploadPct = ref(0)
const scripting = ref(false)
const showAllStyles = ref(false)
/* 常用格：「原剧输出」和「原剧解说」占前两格 —— 这两个是「不加工原片」和
 * 「只照着原片讲」的两档，用得最多。完整 37 种收在「更多风格」里（后端 /api/styles 下发）。 */
const COMMON_STYLES = ['raw', 'plain', 'suspense', 'roast', 'science', 'warm', 'child', 'adult']
const stylesAll = computed(() => (S.styles && S.styles.length ? S.styles : STYLES))
const shownStyles = computed(() =>
  showAllStyles.value ? stylesAll.value : stylesAll.value.filter((s) => COMMON_STYLES.includes(s.id))
)
const curPart = computed(() => (S.parts && S.parts[S.partIndex - 1]) || null)
const curPartDur = computed(() => (curPart.value ? curPart.value.dur : S.dur || 0))
const curChars = computed(() => (S.scenes || []).reduce((n, sc) => n + (sc.lines || []).join('').length, 0))
/* 下限跟着服务端的密度指标走（1.0 字/秒）。以前这里是 3 字/秒×0.85 = 2.55，
 * 密度改成「说三成听七成」之后没跟着改，正常稿子也会被判「字数太少」。 */
const curMinChars = computed(() => Math.round((curPartDur.value || 0) * 1.0))
const scriptBtnLabel = computed(() => {
  if (S.parts.length > 1 && S.partIndex) {
    return hasScenes.value ? '重新生成第 ' + S.partIndex + ' 节' : '生成第 ' + S.partIndex + ' 节的解说词'
  }
  return hasScenes.value ? '重新生成解说词' : 'AI 生成解说词'
})
const ttsBtnLabel = computed(() => {
  if (S.parts.length > 1 && S.partIndex) {
    return S.mp3 ? '重新合成第 ' + S.partIndex + ' 节配音' : '合成第 ' + S.partIndex + ' 节配音'
  }
  return S.mp3 ? '重新合成配音' : '合成配音'
})
const composeBtnLabel = computed(() => {
  if (S.parts.length > 1 && S.partIndex) {
    return S.out ? '重新合成第 ' + S.partIndex + ' 节' : '合成第 ' + S.partIndex + ' 节'
  }
  return S.out ? '重新合成成片' : '合成成片'
})
const ttsing = ref(false)
const composing = ref(false)
let timer = null

const hasScenes = computed(() => !!(S.scenes && S.scenes.length))
/* 原剧输出：不写稿、不配音，只加广告就出片。
 *
 * ★ 这个判断决定了一整串 UI 的生死 —— 02 的出稿按钮、03 整张卡、分段列表、
 *   四步进度里的中间两点、以及「能不能合成」的条件。判错一处，用户就会
 *   在「选了原剧输出」之后被要求「先生成解说词」，等于这一档没做。
 *   所以到处都用同一个 isRaw，不要各自写 S.style === 'raw'。
 */
const isRaw = computed(() => S.style === 'raw')
const canCompose = computed(() => !!(S.file && (isRaw.value || hasScenes.value)))
/* 原剧输出的合成按钮：带分节时必须点名是哪一节，
 * 不然「直接合成原片」会让人以为出的是整条，实际只出当前节。 */
const rawComposeLabel = computed(() => {
  const one = S.parts.length > 1 && S.partIndex
  if (!one) return S.out ? '重新合成原片' : '直接合成原片（整条）'
  return (S.out ? '重新合成第 ' : '合成第 ') + S.partIndex + ' 节'
})
const job = computed(() => S.job || null)

const styleHint = computed(() => {
  const st = STYLES.find((x) => x.id === S.style)
  return st ? st.hint : ''
})

/** 是不是方言/港澳台腔。单独一个判断，不当成性别的一种。 */
function voiceIsDialect(v) {
  const tags = v.tags || []
  return /方言|粤语|东北|陕西|香港|台湾/.test(v.name || '') ||
    tags.some((t) => /方言|粤语|东北|陕西/.test(t))
}

/**
 * 某个音色是否属于这个分类。
 *
 * ★ 方言是**额外视图**，不是和性别互斥的一类。
 *   原来写成「先看是不是方言，是就归方言」，结果雲龍（粤语男）、
 *   雲哲（台湾男）被抽走了 —— 用户点「男声」只看到 10 档，
 *   明明列表里写着 12 个男声。现在性别包含全部，方言另外算。
 */
function voiceMatch(v, f) {
  if (!f || f === 'all') return true
  if (f === 'dialect') return voiceIsDialect(v)
  return v.gender === (f === 'male' ? '男' : '女')
}

const voiceFilters = computed(() => {
  const all = S.voices || []
  const base = [
    { id: 'all', name: '全部' },
    { id: 'male', name: '男声' },
    { id: 'female', name: '女声' },
    { id: 'dialect', name: '方言' },
  ]
  return base.map((f) => ({
    id: f.id,
    name: f.name,
    n: all.filter((v) => voiceMatch(v, f.id)).length,
  }))
})

/** 筛选后的音色表。下拉、序号、点击回填都用它，保证三者一致。 */
const voiceList = computed(() => {
  const all = S.voices || []
  const f = S.voiceFilter || 'all'
  if (f === 'all') return all
  const hit = all.filter((v) => voiceMatch(v, f))
  // 当前音色的类别里一个都没有时别给空下拉，退回全部
  return hit.length ? hit : all
})

const voiceNames = computed(() => voiceList.value.map((v) => v.name))
const voiceIndex = computed(() => {
  const i = voiceList.value.findIndex((v) => v.id === S.voice)
  return i < 0 ? 0 : i
})
const curVoiceName = computed(() => {
  const v = (S.voices || []).find((x) => x.id === S.voice)
  return v ? v.name : ''
})
const voiceHint = computed(() => {
  const n = (S.voices || []).length
  if (!n) return '还没读到音色。连上引擎后这里会自动出现。'
  const cn = (S.voices || []).filter((v) => /zh/i.test(v.culture || '')).length
  if (!cn) return '这台电脑没装中文语音，只能英文。'
  /* 别写死「在线音色被封了」—— 真正的原因八成是这台机器上没有 Python，
   * 引擎调不了 edge-tts。用户看到的应该是一句能动手的话，不是一句判决。 */
  const online = (S.voices || []).some((v) => v.engine === 'edge')
  if (!online) {
    return '中文音色 ' + cn + ' 档，都来自这台电脑的系统语音（同一个声音的变调也算一档）。想用男声、方言和在线音色：装 Python 后执行 pip install edge-tts，再重启 App。'
  }
  const m = (S.voices || []).filter((v) => v.gender === '男').length
  const f = (S.voices || []).filter((v) => v.gender === '女').length
  const k = (S.voices || []).filter((v) => v.engine === 'koko').length
  return '中文音色 ' + cn + ' 档：男声 ' + m + ' 档、女声 ' + f + ' 档，另有东北话、陕西话、粤语、台湾腔。' +
    (k ? '其中 ' + k + ' 档是本机 Kokoro 合成的（断网也能用，名字后面标了「本地」）。' : '') +
    '同一个声音的变调也算一档，听感差别不小，可以逐个试听。'
})

const adSummary = computed(() => {
  const s = S.settings || {}
  const pos = s.ad_pos || 'none'
  if (pos === 'none') return '不加'
  const map = { head: '片头', mid: '中段横幅', tail: '片尾' }
  const sec = Number(s.ad_sec) || 8
  const text = s.ad_text ? '：' + s.ad_text : '（没写文案，等于不加）'
  return (map[pos] || pos) + ' ' + sec + ' 秒' + text
})

/* 广告链接：成片是一条视频，平台里点不了；但在这里、在广告页可以直接点开。
 * 出片页放一个明显能点的入口，用户就不用去别处翻。
 */
const adLink = computed(() => {
  const s = S.settings || {}
  return s.ad_pos && s.ad_pos !== 'none' ? String(s.ad_url || '').trim() : ''
})

function openAdLink() {
  const u = adLink.value
  if (!u) return
  const full = /^https?:\/\//i.test(u) ? u : 'https://' + u
  /* 桌面壳里 window.open 不可靠，优先走主进程 shell.openExternal */
  const desk = typeof window !== 'undefined' ? window.VSX_DESKTOP : null
  if (desk && typeof desk.openExternal === 'function') {
    desk.openExternal(full).then((ok) => {
      if (!ok) copyAdLink(full)
    })
    return
  }
  // #ifdef H5
  window.open(full, '_blank')
  // #endif
  // #ifndef H5
  copyAdLink(full)
  // #endif
}

function copyAdLink(full) {
  uni.setClipboardData({
    data: full,
    success: () => toast('链接已复制，粘到浏览器就能打开'),
  })
}

const jobLabel = computed(() => {
  const j = job.value || {}
  if (j.state === 'queued') return '排队中'
  if (j.state === 'running') return '渲染中'
  if (j.state === 'done') return '合成完成'
  if (j.state === 'error') return '合成失败'
  return '准备中'
})

function goSettings() {
  uni.switchTab({ url: '/pages/settings/settings' })
}
function goAd() {
  // 广告位已经不在底部导航里了（挪进了「我的」），switchTab 会直接失败，
  // 必须走 navigateTo。
  uni.navigateTo({ url: '/pages/ad/ad' })
}

async function choose(v) {
  pickVideo(v)
  saveDraft()
  toast('已选：' + v.file)
  // 检测放在分节前面：49 分钟的长片切节要跑几十秒 ffmpeg，
  // 放后面的话用户选了片，得等切完节才开始检查画面，提示迟迟不出现。
  checkMotion(v.file) // 不 await，后台跑，跑完自己更新 UI
  await ensureParts()
}

async function checkMotion(name) {
  if (!name) return
  S.motionInfo = { state: 'checking' }
  try {
    const r = await api.motionCheck(name)
    S.motionInfo = { state: 'done', ...r }
    // 静态素材自动帮他打开推镜，省得他自己不知道要开
    if (r && r.static && S.motion === 'none') S.motion = 'kenburns'
    saveDraft()
  } catch (e) {
    S.motionInfo = { state: 'fail', error: (e && e.message) || '检查失败' }
  }
}

function onMotionToggle(e) {
  S.motion = e.detail.value ? 'kenburns' : 'none'
  saveDraft()
}

function onVoiceFitToggle(e) {
  S.voiceFit = e.detail.value ? 'gaps' : 'full'
  saveDraft()
}

function setStyle(id) {
  S.style = id
  /* 换风格时把音色也挪到「最搭」那个：悬疑配低沉、热血配激昂、东北人配东北话。
   * 只在用户没手动改过音色时生效 —— 人家自己挑过的声音不能被抢走。 */
  const rec = (S.voiceRec || {})[id]
  if (rec && rec.id && (!S.voice || S.voiceAuto !== false)) {
    S.voice = rec.id
    S.voiceAuto = true
  }
  saveDraft()
}

function cloneScenes(arr) {
  return (arr || []).map((sc) => ({ ...sc, lines: (sc.lines || []).slice() }))
}

function partStateText(p) {
  /* 原剧输出没有稿：显示「未写稿 · 0 字」等于告诉用户还没做完，其实只差合成 */
  if (S.style === 'raw') return p.state === 'done' ? '已成片' : '未合成'
  const n = (p.scenes || []).reduce((a, sc) => a + (sc.lines || []).join('').length, 0)
  const map = { pending: '未写稿', scripted: '已写稿', voiced: '已配音', done: '已成片' }
  return (map[p.state] || '未写稿') + (n ? ' · ' + n + ' 字' : '')
}

async function saveCurrentPart() {
  if (!S.file || !S.partIndex) return
  const p = S.parts[S.partIndex - 1]
  if (!p) return
  p.scenes = cloneScenes(S.scenes)
  if (S.scenes.length && p.state === 'pending') p.state = 'scripted'
  try {
    await api.savePart({
      uploadName: S.file,
      index: S.partIndex,
      scenes: p.scenes,
      mp3: S.mp3 || '',
      out: S.out || '',
      state: p.state,
    })
  } catch (e) {
    /* 存不上不影响编辑 */
  }
}

async function selectPart(i) {
  /* 批量期也能切节（批量合成就是逐节 selectPart），只是别再回写上一节的草稿。 */
  const inBatch = !!(S.batch && S.batch.running)
  if (!inBatch && S.partIndex && S.partIndex !== i) await saveCurrentPart()
  const p = S.parts[i - 1]
  if (!p) return
  S.partIndex = i
  S.scenes = cloneScenes(p.scenes)
  S.raw = ''
  S.mp3 = p.mp3 || ''
  S.mp3Seconds = 0
  S.out = p.out || ''
  S.outSize = 0
  S.outSeconds = 0
  saveDraft()
}

async function ensureParts() {
  if (!S.file || !S.dur || S.dur <= 210 || S.parts.length) return
  try {
    await api.split({ uploadName: S.file, target: 180 })
    await loadParts(S.file)
    if (S.parts.length > 1) {
      await selectPart(1)
      toast('已切成 ' + S.parts.length + ' 节')
    }
  } catch (e) {
    /* 切不出来就按整片用 */
  }
}

async function resplit() {
  if (!S.file) return
  try {
    await api.split({ uploadName: S.file, target: 180 })
    await loadParts(S.file)
    if (S.partIndex > S.parts.length) S.partIndex = S.parts.length ? 1 : 0
    else if (S.partIndex) await selectPart(S.partIndex)
    saveDraft()
    toast('切好了：' + S.parts.length + ' 节')
  } catch (e) {
    toast(e.message || '切分失败')
  }
}

/* 等一个合成任务跑完。批量合成要一节一节来，必须能 await 到 done。 */
function waitJob(id, timeoutMs) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now()
    const cap = timeoutMs || 3600000
    const t = setInterval(async () => {
      try {
        const r = await api.job(id)
        const j = r.job || {}
        S.job = { id, state: j.state || 'running', pct: j.pct || 0, msg: j.msg || '' }
        if (j.state === 'done') {
          clearInterval(t)
          resolve(j)
        } else if (j.state === 'error') {
          clearInterval(t)
          reject(new Error(j.msg || '合成失败'))
        } else if (Date.now() - t0 > cap) {
          clearInterval(t)
          reject(new Error('合成超时'))
        }
      } catch (e) {
        /* 网络抖一下，下一轮再问 */
      }
    }, 2000)
  })
}

/* 原剧输出的一键全出：这一档没有稿，逐节合成即可。
 * ★ 必须串行：并发提交 5 节 = 5 个 ffmpeg 抢 CPU，全都慢十倍，还可能把内存打爆。 */
async function batchComposeRaw() {
  if (!S.file || !S.parts.length || (S.batch && S.batch.running)) return
  S.batch = { running: true, done: 0, total: S.parts.length, current: 0, error: '' }
  try {
    for (let i = 0; i < S.parts.length; i++) {
      S.batch.current = i + 1
      await selectPart(i + 1)
      S.job = null
      S.out = ''
      await doCompose()
      const id = S.job && S.job.id
      if (!id) throw new Error('第 ' + (i + 1) + ' 节没提交成功')
      stopPoll() // 批量自己轮询，别让两套计时器抢着写 S.job
      const j = await waitJob(id)
      const p = S.parts[i]
      p.out = j.out || ''
      p.state = 'done'
      S.out = p.out
      S.outSize = j.size || 0
      S.outSeconds = j.seconds || 0
      await saveCurrentPart()
      S.batch.done = i + 1
      saveDraft()
    }
    toast('全部合成完：' + S.parts.length + ' 节')
  } catch (e) {
    S.batch.error = (e && e.message) || '批量合成失败'
  } finally {
    S.batch.running = false
    saveDraft()
  }
}

async function batchGenerate() {
  if (!S.parts.length || (S.batch && S.batch.running)) return
  if (!S.title) S.title = filmTitle(S.file, S.partIndex || 1)
  S.batch = { running: true, done: 0, total: S.parts.length, current: 0, error: '' }
  for (let i = 0; i < S.parts.length; i++) {
    S.batch.current = i + 1
    try {
      const r = await api.script({
        uploadName: S.file,
        partIndex: i + 1,
        style: S.style,
        title: S.title,
        cast: S.cast,
        dur: S.dur,
      })
      const p = S.parts[i]
      p.scenes = r.scenes || []
      if (p.scenes.length) p.state = 'scripted'
      // 必须立刻落盘：以前只改内存，第 2~N 节刷新就没了
      if (p.scenes.length) {
        try {
          await api.savePart({
            uploadName: S.file,
            index: i + 1,
            scenes: p.scenes,
            clearMedia: true,
            state: 'scripted',
          })
        } catch (e) {
          S.batch.error = '第 ' + (i + 1) + ' 节存盘失败：' + ((e && e.message) || e)
          break
        }
      }
      S.batch.done = i + 1
      saveDraft()
      if (!r.parsed) {
        S.batch.error = '第 ' + (i + 1) + ' 节模型没按格式回，单独重新生成一次'
        break
      }
    } catch (e) {
      S.batch.error = '第 ' + (i + 1) + ' 节失败：' + ((e && e.message) || e)
      break
    }
  }
  S.batch.running = false
  if (!S.batch.error) toast('全部写好：' + S.parts.length + ' 节')
  if (S.parts.length) await selectPart(1)
  saveDraft()
}

async function onLinesBlur() {
  saveDraft()
  await saveCurrentPart()
}

async function reloadVideos() {
  try {
    await loadVideos()
    toast('素材已刷新')
  } catch (e) {
    toast(e.message || '刷新失败')
  }
}

// ---------------- 网上找片 ----------------
const findOpen = ref(false)
const findQ = ref('')
const findUrl = ref('')
const findItems = ref([])
const finding = ref(false)
const findErr = ref('')
const dlList = ref([])
let findTimer = null
let hideDoneTimer = null

// 当前在下的第一个任务（顶部常驻条用）+ 还有几个在下
const curFind = computed(() => {
  const running = dlList.value.filter((d) => d.state === 'running')
  return running.length ? running[0] : (dlList.value.find((d) => d.state === 'failed') || null)
})
const curFindMore = computed(() => {
  const n = dlList.value.filter((d) => d.state === 'running').length
  return n > 1 ? ' 等 ' + n + ' 个' : ''
})

// 面板里顶部进度条该不该显示：有 running 或有 failed 就显示；全 done 后 3 秒自动消失
function toggleFind() {
  findOpen.value = !findOpen.value
  if (findOpen.value) restoreFindTasks()
}

// 登录记住状态：只有桌面壳（Electron）注入了 VSX_DESKTOP.login 才有这个能力，
// 手机端 / 纯 H5 里 canLogin 为 false，按钮不渲染，也不会去调 window.VSX_DESKTOP。
const logging = ref(false)
const canLogin = computed(() => typeof window !== 'undefined' && !!(window.VSX_DESKTOP && window.VSX_DESKTOP.login))

async function doLogin() {
  if (logging.value) return
  if (!canLogin.value) return
  logging.value = true
  try {
    const r = await window.VSX_DESKTOP.login('bilibili')
    const cks = (r && r.cookies) || []
    if (!cks.length) {
      toast('没拿到登录状态，窗口关太早了？再点一次')
      return
    }
    /* cookie 交给引擎存，别指望桌面壳知道引擎目录 —— 引擎在线时它不会问 */
    const up = await api.findSaveCookies({ site: 'bilibili', cookies: cks })
    if (up && up.logged) toast('B站登录成功，已记住 ' + (up.count || 0) + ' 条')
    else toast('拿到 ' + ((up && up.count) || 0) + ' 条 cookie，但没看到登录标记，可能没登录完')
  } catch (e) {
    toast('登录没成功：' + ((e && e.message) || e))
  } finally {
    logging.value = false
  }
}

async function doFind() {
  const q = String(findQ.value || '').trim()
  if (!q) return
  finding.value = true
  findErr.value = ''
  try {
    const r = await api.findSearch(q, 1)
    findItems.value = r.items || []
    if (!findItems.value.length) findErr.value = '没搜到，换个片名试试'
  } catch (e) {
    findErr.value = e.message || '搜索失败'
  } finally {
    finding.value = false
  }
}

function downloadUrl() {
  const u = String(findUrl.value || '').trim()
  if (!u) return
  startFindDownload(u, '')
  findUrl.value = ''
}

// 给某条搜索项找它的下载任务（按原始 url 匹配）
function findDlByUrl(url) {
  return dlList.value.find((d) => d.src === url) || null
}

// 搜索条目徽章：没下过→预览 / 下过正在下→下载中 NN% / 已下完→已在库
function findBadgeText(url) {
  const d = findDlByUrl(url)
  if (!d) return '预览'
  if (d.state === 'running') return '下载中 ' + (d.percent || 0) + '%'
  if (d.state === 'done') return '已在库'
  return '失败'
}
function findBadgeCls(url) {
  const d = findDlByUrl(url)
  if (!d) return 'is-new'
  if (d.state === 'running') return 'is-run'
  if (d.state === 'done') return 'is-done'
  return 'is-fail'
}

function downloadItem(it) {
  if (!it || !it.url) return
  startFindDownload(it.url, it.title || '')
}

// ---------- 本地素材预览弹层 ----------
const lvOpen = ref(false)
const lvItem = ref(null)
const lvFile = computed(() => (lvItem.value ? lvItem.value.file : ''))
const lvUrl = computed(() =>
  lvItem.value ? fileUrl('/uploads/' + encodeURIComponent(lvItem.value.file)) : ''
)
const lvMeta = computed(() => {
  const v = lvItem.value
  if (!v) return ''
  return [dur(v.dur), v.w + '×' + v.h, size(v.size)].filter(Boolean).join(' · ')
})
function openLocal(v) {
  lvItem.value = v
  lvOpen.value = true
}
function closeLocal() {
  lvOpen.value = false
  lvItem.value = null
}
async function lvPick() {
  const v = lvItem.value
  closeLocal()
  if (v) await choose(v)
}

// ---------- 预览弹层 ----------
const pvOpen = ref(false)
const pvItem = ref(null)
const pvLoading = ref(false)
const pv = ref({ kind: '', embedUrl: '', error: '', canDownload: true })
// 本地代理放不出来（取不到流/编码不支持）就退回官方播放器，别让用户对着黑框
const pvFailed = ref(false)

function onPvError() {
  pvFailed.value = true
}
// 弹层里盯的那条下载任务。
// 必须从 dlList 实时算，不能存快照：点下载的那一刻任务还没建，
// 存下来的快照永远是 null，按钮就会一直停在「下载这段」，用户看不到进度。
const pvDl = computed(() => {
  const it = pvItem.value
  if (!it || !it.url) return null
  return dlList.value.find((d) => d.src === it.url) || null
})

const pvStreamUrl = computed(() => {
  if (pv.value.kind === 'direct' && pvItem.value && pvItem.value.url) {
    return findStreamUrl(pvItem.value.url)
  }
  return ''
})

// 弹层里的下载按钮状态（看 pvItem 对应任务）
const pvBtnDisabled = computed(() => {
  const d = pvDl.value
  if (!d) return false
  return d.state === 'running' || d.state === 'done'
})
const pvDlLabel = computed(() => {
  const d = pvDl.value
  if (!d) return '下载这段'
  if (d.state === 'running') return '下载中 ' + (d.percent || 0) + '%'
  if (d.state === 'done') return '已在库'
  if (d.state === 'failed') return '重试下载'
  return '下载这段'
})

async function openPreview(it) {
  if (!it || !it.url) return
  pvItem.value = it
  pv.value = { kind: '', embedUrl: '', error: '', canDownload: true }
  pvFailed.value = false
  pvLoading.value = true
  pvOpen.value = true
  try {
    const r = await api.findPreview(it.url)
    const p = r || {}
    pv.value = {
      kind: p.kind || 'none',
      embedUrl: p.embedUrl || '',
      streamUrl: p.streamUrl || '',
      error: p.error || '',
      canDownload: p.canDownload !== false,
    }
  } catch (e) {
    pv.value = { kind: 'none', embedUrl: '', error: e.message || '取播放地址失败', canDownload: true }
  } finally {
    pvLoading.value = false
  }
}

function closePreview() {
  pvOpen.value = false
  pv.value = { kind: '', embedUrl: '', error: '', canDownload: true }
  pvFailed.value = false
  pvItem.value = null
  pvLoading.value = false
}

// 弹层里点下载：走带闸门的 startFindDownload，再盯着对应任务
function pvDoDownload() {
  const it = pvItem.value
  if (!it || !it.url) return
  startFindDownload(it.url, it.title || '')
}

// 把任务里的 bytes/total 填上 speedText/etaText，方便模板直接显示
function decorateTask(t) {
  const d = {
    id: t.id,
    title: t.title || '',
    src: t.src || t.url || '',
    state: t.state || 'running',
    percent: t.percent || 0,
    bytes: t.bytes || 0,
    total: t.total || 0,
    // 引擎给的 speed 是 '295.94KiB/s'、eta 是 '01:15'，本来就是给人看的字符串，
    // 不能再喂给 size()/Math.ceil() —— 那会得到 '0 B/s' 和 'NaNs'
    speed: t.speed || '',
    eta: t.eta || '',
    error: t.error || '',
    speedText: t.speed ? String(t.speed) : '',
    etaText: t.eta ? String(t.eta) : '',
  }
  return d
}

// 把一条任务塞进 dlList（同 id 覆盖，同 src 对齐），返回该条
function upsertDl(task) {
  const t = decorateTask(task)
  const exists = dlList.value.find((x) => x.id === t.id)
  if (exists) {
    exists.title = t.title || exists.title
    exists.src = t.src || exists.src
    exists.state = t.state
    exists.percent = t.percent
    exists.bytes = t.bytes
    exists.total = t.total
    exists.speed = t.speed
    exists.eta = t.eta
    exists.speedText = t.speedText
    exists.etaText = t.etaText
    exists.error = t.error
    return exists
  }
  dlList.value = [t].concat(dlList.value)
  return t
}

async function startFindDownload(url, title) {
  // 第一道闸（同步、在发请求前）：同 url 已经在下 / 已下完，不发请求
  const existing = dlList.value.find((d) => d.src === url)
  if (existing) {
    if (existing.state === 'running') { toast('正在下载中，别急'); return }
    if (existing.state === 'done') { toast('这段已经在素材库里了'); return }
  }
  findErr.value = ''
  toast('开始下载…')
  try {
    const r = await api.findDownload({ url, title })
    const t = (r && r.task) || {}
    t.src = t.src || url
    const task = upsertDl(t)
    if (r && r.dup) {
      toast('这段已经在下载了')
      upsertDl(t)
      ensureFindPoll()
      return
    }
    if (r && r.exists) {
      task.state = 'done'
      task.percent = 100
      toast('这段已经在素材库里了')
      return
    }
    ensureFindPoll()
  } catch (e) {
    findErr.value = e.message || '下载失败'
  }
}

// 打开面板时恢复历史任务（关掉再开，进度还在）
async function restoreFindTasks() {
  try {
    const r = await api.findTasks()
    const tasks = (r && r.tasks) || []
    for (const t of tasks) {
      upsertDl(t)
    }
    // 有在下的就启动轮询；全 done/failed 就靠顶部条的自动隐藏
    if (dlList.value.some((d) => d.state === 'running')) ensureFindPoll()
    else scheduleHideDone()
  } catch (e) {
    /* 恢复失败不影响手动下载 */
  }
}

function scheduleHideDone() {
  if (hideDoneTimer) clearTimeout(hideDoneTimer)
  // 没有 running 且没有 failed 时，3 秒后清掉列表（纯 done 的也隐藏，让顶部条不占位）
  if (dlList.value.some((d) => d.state === 'running' || d.state === 'failed')) return
  hideDoneTimer = setTimeout(() => {
    dlList.value = dlList.value.filter((d) => d.state !== 'done')
    hideDoneTimer = null
  }, 3000)
}

function ensureFindPoll() {
  if (findTimer) return
  findTimer = setInterval(pollFind, 1500)
}

function stopFindPoll() {
  if (findTimer) {
    clearInterval(findTimer)
    findTimer = null
  }
}

async function pollFind() {
  const running = dlList.value.filter((d) => d.state === 'running')
  if (!running.length) {
    stopFindPoll()
    return
  }
  for (const d of running) {
    try {
      const r = await api.findTask(d.id)
      const t = (r && r.task) || {}
      const cur = dlList.value.find((x) => x.id === d.id)
      if (!cur) continue
      cur.state = t.state || cur.state
      cur.percent = t.percent || 0
      cur.error = t.error || ''
      if (t.title) cur.title = t.title
      cur.bytes = t.bytes || cur.bytes || 0
      cur.total = t.total || cur.total || 0
      cur.speed = t.speed || ''
      cur.eta = t.eta || ''
      cur.speedText = t.speed ? String(t.speed) : ''
      cur.etaText = t.eta ? String(t.eta) : ''
      if (cur.state === 'done') {
        toast('下好了，已经在素材库里')
        try {
          await reloadVideos()
        } catch (e) {
          /* 刷新失败不影响下载结果 */
        }
      } else if (cur.state === 'failed') {
        toast(cur.error || '下载失败')
      }
    } catch (e) {
      /* 网络抖一下，下一轮再问 */
    }
  }
  if (!dlList.value.some((d) => d.state === 'running')) stopFindPoll()
}

function pickLocal() {
  if (uploading.value) return
  uni.chooseVideo({
    sourceType: ['album', 'camera'],
    compressed: false,
    success: async (res) => {
      uploading.value = true
      uploadPct.value = 0
      try {
        const r = await api.uploadVideo(res.tempFilePath, (p) => (uploadPct.value = Math.round(p)))
        await loadVideos()
        const v = (S.videos || []).find((x) => x.file === r.file)
        if (v) pickVideo(v)
        else {
          S.file = r.file
          S.dur = r.dur || 0
          S.w = r.w || 0
          S.h = r.h || 0
        }
        saveDraft()
        toast('传上去了')
      } catch (e) {
        toast(e.message || '上传失败')
      } finally {
        uploading.value = false
      }
    },
    fail: () => {},
  })
}

async function genScript() {
  if (!S.file || scripting.value) return
  /* 原剧输出没有稿。按钮已经藏起来了，这里再拦一道 —— 万一从别处调到，
   * 也别让用户白等 20 秒拿到一份不会被用到的稿子。 */
  if (isRaw.value) {
    toast('原剧输出不写解说词，直接点「合成成片」就行')
    return
  }
  if (!S.title) S.title = filmTitle(S.file, S.partIndex || 1)
  scripting.value = true
  try {
    const r = await api.script({
      uploadName: S.file,
      partIndex: S.partIndex || undefined,
      title: S.title,
      cast: S.cast,
      dur: S.dur || 0,
      style: S.style || 'plain',
    })
    /* 解析成功时原文不再展示（下面按段渲染），失败时把 JSON 摊成可读句子 */
    const okScenes = !!(r.scenes && r.scenes.length)
    S.raw = okScenes ? r.text || '' : humanizeRaw(r.text)
    // 服务端已经把 scenes 解析好了，这里只做「显示用」的规整，不再自己解析 JSON
    S.scenes = (r.scenes || []).map((sc) => ({
      start: Number(sc.start) || 0,
      end: Number(sc.end) || 0,
      name: sc.name || '',
      cue: sc.cue || '',
      lines: Array.isArray(sc.lines) ? sc.lines.slice() : [],
    }))
    // 换了稿子，之前的配音和成片就不配套了
    S.mp3 = ''
    S.mp3Seconds = 0
    S.mp3Engine = ''
    S.out = ''
    S.outSize = 0
    S.outSeconds = 0
    if (S.partIndex) {
      const p = S.parts[S.partIndex - 1]
      if (p) {
        p.scenes = cloneScenes(S.scenes)
        if (S.scenes.length) p.state = 'scripted'
        p.mp3 = ''
        p.out = ''
      }
      if (S.scenes.length) {
        // 稿子换了，旧配音/成片作废，状态回 scripted（不能让 voiced 挂着空 mp3）
        try {
          await api.savePart({
            uploadName: S.file,
            index: S.partIndex,
            scenes: S.scenes,
            clearMedia: true,
            state: 'scripted',
          })
        } catch (e) {
          /* 存不上不影响编辑 */
        }
      }
    }
    saveDraft()
    if (okScenes) toast('写好 ' + S.scenes.length + ' 段')
    else toast('模型没按分段回，原文已摊开在下面；再点一次「重新生成」通常就好')
  } catch (e) {
    toast(e.message || '生成失败')
  } finally {
    scripting.value = false
  }
}

function onLines(i, e) {
  const val = (e.detail && e.detail.value) || ''
  S.scenes[i].lines = val.split('\n').map((x) => x.trim()).filter(Boolean)
}

function setVoiceFilter(id) {
  S.voiceFilter = id
  /* 切到「男声」时，如果当前选的是女声，直接落到这个类别里最推荐的第一个。
   * 不然下拉会停在第一项而显示的还是旧音色，看着像没生效。 */
  const list = (S.voices || []).filter((v) => voiceMatch(v, id))
  const cur = (S.voices || []).find((v) => v.id === S.voice)
  if (list.length && (!cur || (id !== 'all' && !voiceMatch(cur, id)))) {
    S.voice = list[0].id
    S.voiceAuto = false
  }
  saveDraft()
}

function onVoice(e) {
  const i = Number(e.detail.value)
  const v = voiceList.value[i]
  if (v) {
    S.voice = v.id
    // 用户自己挑过了，之后换风格就别再自动改他的音色
    S.voiceAuto = false
    saveDraft()
  }
}

function scriptText() {
  return (S.scenes || [])
    .map((sc) => (sc.lines || []).join(''))
    .filter(Boolean)
    .join('\n')
}

async function genTts() {
  if (!hasScenes.value || ttsing.value) return
  let text = scriptText()
  if (!text) {
    toast('解说词是空的')
    return
  }
  if (text.length > 2000) {
    text = text.slice(0, 2000)
    toast('太长，只配前 2000 字')
  }
  ttsing.value = true
  try {
    const r = await api.tts({ text, voice: S.voice || '' })
    S.mp3 = r.mp3
    S.mp3Seconds = r.seconds || 0
    S.mp3Engine = r.engine || ''
    if (S.partIndex) {
      const p = S.parts[S.partIndex - 1]
      if (p) {
        p.mp3 = S.mp3
        p.state = 'voiced'
      }
      await saveCurrentPart()
    }
    saveDraft()
    toast('配音好了：' + dur(r.seconds))
  } catch (e) {
    toast(e.message || '配音失败')
  } finally {
    ttsing.value = false
  }
}

function playMp3() {
  if (!S.mp3) return
  const inner = uni.createInnerAudioContext()
  inner.src = fileUrl('/voice/' + S.mp3)
  inner.play()
  inner.onEnded(() => {
    try {
      inner.destroy()
    } catch (e) {
      /* ignore */
    }
  })
  inner.onError(() => toast('这段音频播不了，可能是文件坏了，重新合成一次'))
}

async function doCompose() {
  if (!canCompose.value || composing.value) return
  const s = S.settings || {}
  const p = curPart.value
  const raw = isRaw.value
  composing.value = true
  try {
    if (!raw && S.partIndex) await saveCurrentPart()
    /* 原剧输出不带稿、不带配音，也不切节：这一档没有「逐节写稿」的需求，
     * 整条原片一次出片才对。带上 clip 只会得到「只有第 3 节」的成片。 */
    const scenes = raw
      ? []
      : (S.scenes || []).map((sc) => ({ start: sc.start, end: sc.end, lines: sc.lines || [] }))
    /* 成片名不能直接拿上传文件名——那是 `find-1794572018462-香港电影~ ...`，
     * 分节一起下下来之后，成片就成了「find-1794…_第01节.mp4」，发出去没法看。
     * cleanName 把下载前缀和装饰符号摘掉。 */
    const base = cleanName(S.file)
    const partTag = !raw && S.partIndex ? '_第' + String(S.partIndex).padStart(2, '0') + '节' : ''
    const r = await api.compose({
      uploadName: S.file,
      /* raw 必须显式传下去：服务端靠它把配音和字幕一起关掉，
       * 只走「原片 + 广告位」这条路。 */
      raw,
      mp3Name: raw ? '' : S.mp3 || '',
      voice: S.voice || '',
      voiceFit: S.voiceFit || 'gaps',
      scenes,
      clip: S.partIndex && p ? { start: p.start, end: p.end, part: S.partIndex } : undefined,
      ad: {
        pos: s.ad_pos || 'none',
        text: s.ad_text || '',
        url: s.ad_url || '',
        sec: Number(s.ad_sec) || 8,
      },
      /* 原剧输出的成片单独起个名：_成片.mp4 是「解说版」的位置，
       * 同一部片两种都做过的话，同名会把解说版覆盖掉。 */
      outName: raw ? base + (S.partIndex ? '_第' + String(S.partIndex).padStart(2, '0') + '节_原片.mp4' : '_原片.mp4') : base + partTag + (S.partIndex ? '.mp4' : '_成片.mp4'),
      motion: S.motion || 'none',
    })
    S.job = { id: r.job, state: 'queued', pct: 0, msg: '排队中' }
    saveDraft()
    startPoll(r.job)
  } catch (e) {
    toast(e.message || '提交失败')
  } finally {
    composing.value = false
  }
}

function startPoll(id) {
  stopPoll()
  timer = setInterval(async () => {
    try {
      const r = await api.job(id)
      const j = r.job || {}
      S.job = { id, state: j.state || 'running', pct: j.pct || 0, msg: j.msg || '' }
      if (j.state === 'done') {
        S.out = j.out || ''
        S.outSize = j.size || 0
        S.outSeconds = j.seconds || 0
        /* 原剧输出现在是按节出的片：写回对应分节，列表才能看出哪几节能发 */
        if (S.partIndex) {
          const p = S.parts[S.partIndex - 1]
          if (p) {
            p.out = S.out
            p.state = 'done'
          }
          await saveCurrentPart()
        }
        saveDraft()
        stopPoll()
        toast('成片好了')
      } else if (j.state === 'error') {
        stopPoll()
        toast(j.msg || '合成失败')
      }
    } catch (e) {
      /* 网络抖一下，下一轮再问 */
    }
  }, 1200)
}

function stopPoll() {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

/* 去发布。发布页是 tabBar 页，必须走 switchTab（navigateTo 会直接失败）。 */
function goPublish() {
  uni.switchTab({ url: '/pages/publish/publish' })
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

function downloadMp3() {
  if (!S.mp3) return
  const url = fileUrl('/voice/' + S.mp3)
  // #ifdef H5
  window.open(url)
  // #endif
  // #ifndef H5
  uni.downloadFile({ url, success: () => toast('下载好了'), fail: () => toast('下载失败') })
  // #endif
}

onShow(async () => {
  try {
    await boot()
  } catch (e) {
    /* 连不上由 banner 提示 */
  }
  if (!S.connected) return
  try {
    await Promise.all([loadVideos(), loadVoices(), loadSettings()])
  } catch (e) {
    /* 单个接口失败不影响用 */
  }
  // 音色没选过就默认第一个，不然看着像「这台机器没音色」
  if (!S.voice && (S.voices || []).length) {
    S.voice = S.voices[0].id
    saveDraft()
  }
  // 长片：有分节记录就恢复，没有就自动切一次
  if (S.file && S.dur > 210) {
    try {
      if (!S.parts.length) await loadParts(S.file)
      if (S.parts.length > 1) {
        if (!S.partIndex) await selectPart(1)
        else {
          const p = S.parts[S.partIndex - 1]
          if (p && !S.scenes.length) S.scenes = cloneScenes(p.scenes)
        }
      } else {
        await ensureParts()
      }
    } catch (e) {
      /* 恢复失败就按整片用 */
    }
  }
  // 有没跑完的合成任务，接着盯
  if (S.job && S.job.id && S.job.state !== 'done' && S.job.state !== 'error') startPoll(S.job.id)
})

onUnload(() => {
  stopPoll()
  stopFindPoll()
})

onUnmounted(() => {
  stopPoll()
  stopFindPoll()
})

/* ------------------------------------------ e2e 验收钩子（只在 ?e2e=1 时挂）
 *
 * 为什么要有：这个项目的「对不对」全在提交给引擎的请求体里 —— 界面上看不出
 * 这次合成的是整条原片还是第 3 节，也看不出 outName 会不会把别的节覆盖掉。
 * 靠眼睛验收等于没验收。
 *
 * 钩子只做四件事，**不含任何业务判断**：
 *   ① 摆状态（不用真上传就能有 file/dur/parts）
 *   ② 截下 doCompose 真正要 POST 的请求体（干跑，不跑 ffmpeg）
 *   ③ 按文字点真实 UI 按钮
 *   ④ 读回状态
 * 断言交给外面（浏览器自动化 / assert）。正式包 `?e2e=1` 才生效，不影响用户。
 *
 * ★ 改业务代码时不要动这个块：里面的函数名是外部脚本的契约。
 */
function installE2E() {
  // #ifdef H5
  if (typeof location === 'undefined' || !/[?&]e2e=1/.test(location.search)) return
  const origCompose = api.compose

  const h = {
    version: '1.0.0',
    S,
    dry: true, // true=只截请求体；false=真发给引擎
    composes: [], // 每一次合成提交的请求体（批量时会有多条）
    lastCompose: null,

    /* 摆片子状态，不用真上传。patch 直接并到全局 S 上。 */
    setState(patch) {
      Object.keys(patch || {}).forEach((k) => {
        S[k] = patch[k]
      })
      return h.state()
    },

    /* 造 N 节（不跑 ffmpeg 分节，也不写 parts.json）。 */
    fakeParts(n, dur) {
      const total = Number(dur) || 180 * n
      const step = total / n
      S.dur = total
      S.parts = Array.from({ length: n }, (_, i) => ({
        i: i + 1,
        start: Math.round(i * step),
        end: Math.round((i + 1) * step),
        dur: Math.round(step),
        state: 'pending',
        scenes: [],
        mp3: '',
        out: '',
      }))
      return S.parts.map((p) => ({ i: p.i, start: p.start, end: p.end }))
    },

    /* 干跑一次「合成当前这一节」：返回它真正会 POST 的请求体。 */
    async dryCompose() {
      h.composes = []
      await doCompose()
      await h.settle()
      return h.lastCompose
    },

    /* 干跑「一键合成全部」：返回每一次提交的请求体（顺序即节序）。
     * 不能等固定时间 —— 串行合成的节奏取决于 job 轮询间隔，
     * 等短了会只截到前两节，看起来像功能少提交了一节。这里等它真的跑完。 */
    async dryBatch(label) {
      h.composes = []
      const el = h.findButton(label || '一键合成')
      if (el) el.click()
      else await batchGenerate()
      const t0 = Date.now()
      while (Date.now() - t0 < 90000) {
        const running = !!(S.batch && S.batch.running)
        if (!running && !composing.value && h.composes.length) break
        await new Promise((r) => setTimeout(r, 100))
      }
      await h.settle()
      return h.composes.slice()
    },

    /* 等所有干跑落地（stopPoll + composing 归零）。
     * 批量合成是串行的：每节要等 waitJob 轮到 done（钩子里 2 秒一轮），
     * 3 节就要 6 秒以上 —— cap 给短了会「只截到前两节」，
     * 看起来像功能少提交了一节，其实是钩子等不及。 */
    async settle(ms) {
      const t0 = Date.now()
      const cap = ms || 15000
      while (Date.now() - t0 < cap) {
        if (!composing.value && !(S.batch && S.batch.running) && !S.job) break
        await new Promise((r) => setTimeout(r, 60))
      }
      stopPoll()
      S.job = null
      composing.value = false
      if (S.batch) S.batch.running = false
      await new Promise((r) => setTimeout(r, 30))
      stopPoll()
      S.job = null
      return true
    },

    state() {
      return {
        file: S.file,
        dur: S.dur,
        style: S.style,
        isRaw: S.style === 'raw',
        partIndex: S.partIndex,
        out: S.out,
        composing: composing.value,
        parts: (S.parts || []).map((p) => ({
          i: p.i,
          start: p.start,
          end: p.end,
          state: p.state,
          out: p.out,
        })),
      }
    },

    /* 按可见文字点按钮（比 CSS 选择器稳，文案变了会立刻暴露）。 */
    findButton(text) {
      const want = String(text || '').replace(/\s+/g, '')
      const list = Array.from(document.querySelectorAll('button, uni-button, .btn, .chip, .more-styles'))
      return (
        list.find((x) => x.offsetParent !== null && x.textContent.replace(/\s+/g, '').includes(want)) || null
      )
    },

    clickText(text) {
      const el = h.findButton(text)
      if (!el) return false
      el.click()
      return true
    },

    /* 页面上所有可见按钮的文案（找「到底有没有这个入口」时用）。 */
    buttons() {
      return Array.from(document.querySelectorAll('button, uni-button, .btn'))
        .filter((x) => x.offsetParent !== null)
        .map((x) => x.textContent.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
    },
  }

  /* 干跑：把发往引擎的合成请求截下来。真发出去要跑几分钟 ffmpeg，
   * 而验收只需要知道「提交了什么」。clip / outName 都在这里看。 */
  let drySeq = 0
  api.compose = (d) => {
    if (!h.dry) return origCompose(d)
    const body = JSON.parse(JSON.stringify(d || {}))
    h.lastCompose = body
    h.composes.push(body)
    const id = 'e2e-dry-' + ++drySeq
    setTimeout(() => {
      stopPoll()
      if (S.job && S.job.id === id) S.job = null
    }, 300)
    return Promise.resolve({ ok: true, job: id })
  }

  /* 干跑时的 job 查询：批量合成（batchComposeRaw）要 await 到 done 才能进下一节，
   * 真去查引擎永远查不到 e2e-dry-N，所以这里直接判 done。
   * out 名带序号，正好能验证「每节各存一份、没有互相覆盖」。 */
  const origJob = api.job
  api.job = (id) => {
    const m = /^e2e-dry-(\d+)$/.exec(String(id || ''))
    if (!h.dry || !m) return origJob(id)
    return Promise.resolve({ ok: true, job: { state: 'done', pct: 100, out: 'e2e-dry-' + m[1] + '.mp4', size: 0, seconds: 0 } })
  }

  window.__vsx = h
  // #endif
}

installE2E()
</script>
