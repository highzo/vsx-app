/** 显示用的格式化。只做「把数字变成人话」，不放业务判断。 */

export function dur(sec) {
  const n = Math.max(0, Math.round(Number(sec) || 0))
  if (n < 60) return `${n} 秒`
  const m = Math.floor(n / 60)
  const s = n % 60
  if (m < 60) return s ? `${m} 分 ${s} 秒` : `${m} 分钟`
  const h = Math.floor(m / 60)
  return `${h} 小时 ${m % 60} 分`
}

export function clock(sec) {
  const n = Math.max(0, Math.round(Number(sec) || 0))
  const m = String(Math.floor(n / 60)).padStart(2, '0')
  const s = String(n % 60).padStart(2, '0')
  return `${m}:${s}`
}

/**
 * 秒 → SRT 时间码。
 *
 * 必须是 00:00:03,000 这种带毫秒的写法。少写毫秒（00:03）libass 直接
 * 拒收整份字幕，报的错是「Unable to open xxx.srt」—— 看起来像文件找不到，
 * 实际是格式不合法。这个坑吃过一次，别再用 clock() 拼字幕。
 */
export function srtTime(sec) {
  const t = Math.max(0, Number(sec) || 0)
  const h = String(Math.floor(t / 3600)).padStart(2, '0')
  const m = String(Math.floor((t % 3600) / 60)).padStart(2, '0')
  const s = String(Math.floor(t % 60)).padStart(2, '0')
  const ms = String(Math.round((t - Math.floor(t)) * 1000)).padStart(3, '0')
  return `${h}:${m}:${s},${ms}`
}

export function size(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 由文件名推一个能直接发出去的标题：《片名》+ 两位序号。
 *
 * 以前是把文件名去掉扩展名就当标题，于是标题长成
 *   find-1794535000539-一口气看完《三体》
 * —— 前面一串下载器编号，后面一堆标题党词，小红书 20 字上限直接超了，
 * 发出去还显得很不专业。
 *
 * 这里的规则：去掉下载器前缀和「一口气看完」这类词，优先取书名号里的片名，
 * 再把「_第03节」这种集号抠出来补成 03。推不出来就退回文件名的前 12 个字。
 *
 * @param {string} name  文件名或用户输入的标题
 * @param {number} index 可选的集号（多节时传当前节）
 */
export function filmTitle(name, index) {
  let s = String(name || '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/^[a-z]+[-_]\d{6,}[-_]/i, '')      // find-1794535000539-
    .replace(/^\[[^\]]{1,20}\]/, '')
    .trim()

  let no = Number(index) || 0
  const m = s.match(/[_\-\s]第\s*(\d{1,3})\s*[节集期]/)
  if (m) {
    if (!no) no = Number(m[1])
    s = s.replace(m[0], '')
  }
  s = s.replace(/[_\-\s]?(part|ep)\s*\d{1,3}$/i, '')

  // 【影视剧原声】《笑傲江湖》影视原声O.S.T（央视版） → 笑傲江湖
  const bk = s.match(/《([^》]{1,24})》/)
  if (bk) {
    s = bk[1]
  } else {
    s = s
      .replace(/^(一口气看完|一口气看完系列|完整解说|全集解说|完整版|高清版|高清|HD|4K)/g, '')
      .replace(/[（(][^）)]{1,12}[）)]/g, '')
      .replace(/影视原声[\s\S]*$/i, '')
      .replace(/[·・|｜_\-]+$/g, '')
      .trim()
  }
  s = s.replace(/[《》\s]/g, '').slice(0, 12).trim()
  if (!s) s = '影视解说'
  const n = no > 0 ? String(no).padStart(2, '0') : ''
  return `《${s}》${n}`
}

export function when(iso) {
  if (!iso) return ''
  const d = new Date(String(iso).replace(' ', 'T'))
  if (isNaN(d.getTime())) return String(iso).slice(5, 16)
  const diff = (Date.now() - d.getTime()) / 1000
  if (diff < 60) return '刚刚'
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${mm}-${dd} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * 解说风格。id/name/hint 必须和后端 styles.js 一字不差 ——
 * 前端只负责显示，真正的提示词在服务端，两边对不上就会出现
 * 「选了风格但写出来的稿子不是那个味」。
 */
export const STYLES = [
  /* 「原剧输出」排在「原剧解说」前面：它比「照着讲」更轻一档 —— 什么都不加。
   * ★ id/name/hint 要和后端 styles.js 一字不差，否则会出现「选了原剧输出、
   *   服务端却当成别的风格」的错位。后端靠 id === 'raw' 直接把 02/03 两步关掉。 */
  { id: 'raw', name: '原剧输出', hint: '什么都不加：不写解说词、不配音，只把广告植进去，直接出原片' },
  { id: 'plain', name: '原剧解说', hint: '照着原剧讲：画面里是谁就讲谁，在干什么就讲什么，不加评论' },
  { id: 'suspense', name: '悬念', hint: '开场抛出疑问，压着信息一点点放' },
  { id: 'roast', name: '吐槽', hint: '毒舌短句，节奏快，适合烂片' },
  { id: 'science', name: '科普', hint: '讲清原理和背景，信息密度高' },
  { id: 'warm', name: '温情', hint: '慢一点，讲人物和情绪' },
  { id: 'child', name: '小孩思维', hint: '六岁小孩的直白和好奇，问出大人不敢问的话' },
  { id: 'adult', name: '大人思维', hint: '只看利害：谁得利、谁吃亏' },
  { id: 'woman', name: '女人视角', hint: '看关系里的分寸、眼神和言外之意' },
  { id: 'man', name: '男人视角', hint: '兄弟、面子、义气、硬碰硬' },
  { id: 'elder', name: '老人思维', hint: '过来人絮叨，讲因果讲世道' },
  { id: 'american', name: '美国人思维', hint: '直白夸张，讲自由和法律' },
  { id: 'pupil', name: '小学生', hint: '三年级作文腔，简单又真诚' },
  { id: 'topstudent', name: '高材生', hint: '先拆逻辑再下结论，引经据典' },
  { id: 'math', name: '数学家', hint: '概率、博弈、最优解' },
  { id: 'physics', name: '物理学家', hint: '受力、能量、熵，什么都想算一下' },
  { id: 'chem', name: '化学家', hint: '把人情讲成反应：催化、放热、爆炸' },
  { id: 'classic', name: '古文', hint: '浅近文言，之乎者也' },
  { id: 'rogue', name: '流氓', hint: '街头老油条，痞、爱抬杠、讲义气' },
  { id: 'animal', name: '小动物', hint: '把人物当小动物讲，天真又毒舌' },
  { id: 'emperor', name: '古代皇帝', hint: '把剧情当奏折批，自称朕' },
  { id: 'scholar', name: '古代秀才', hint: '落魄书生，掉书袋，自称小生' },
  { id: 'general', name: '古代将军', hint: '杀伐气重，短句如刀' },
  { id: 'eunuch', name: '古代太监', hint: '宫里当差，阴柔拐弯，自称奴才' },
  { id: 'trump', name: '特朗普', hint: '什么都懂，没有人比他更懂' },

  /* ---------- 地域口音：同一部片换个地方的人讲，味道完全不同 ---------- */
  { id: 'rural', name: '农村人', hint: '村里大爷讲事：实在、爱打比方、句句落在过日子上' },
  { id: 'shanghai', name: '上海人', hint: '精明体面，讲生意经和人情面子' },
  { id: 'hongkong', name: '香港人', hint: '港片腔：快、直接、带点江湖和无奈' },
  { id: 'sichuan', name: '四川人', hint: '安逸巴适，辣味十足，爱用叠词' },
  { id: 'dongbei', name: '东北人', hint: '大嗓门、自来熟、夸张比喻' },
  { id: 'cantonese', name: '广东人', hint: '广式普通话，务实，讲食同银纸' },
  { id: 'beijing', name: '北京人', hint: '京腔贫嘴，儿化音，讲理儿讲面儿' },

  /* ---------- 动物视角：把人物换成动物讲，反差就是笑点 ---------- */
  { id: 'goldretriever', name: '金毛视角', hint: '热情到没心没肺，什么都往好里想' },
  { id: 'tiger', name: '老虎视角', hint: '只看地盘和实力，把人情当捕猎' },
  { id: 'elephant', name: '大象视角', hint: '记性好、看得远，讲长久和代价' },
  { id: 'ant', name: '蚂蚁视角', hint: '仰视人类世界，把大场面讲成天灾' },
  { id: 'cat', name: '猫视角', hint: '冷漠、挑剔、把人类当仆人' },
]

/** 02 卡片默认只铺这几个常用风格，其余收在「更多风格」里。
 *  「原剧解说」放第一个：用户最常用的是「只讲原剧、不加花样」这个场景。 */
export const STYLE_COMMON = ['raw', 'plain', 'suspense', 'roast', 'science', 'warm', 'child', 'adult']

export function styleName(id) {
  const s = STYLES.find((x) => x.id === id)
  return s ? s.name : id
}

/**
 * 六个平台的脾气不一样，文案规格也不同。
 * 这里只描述「平台要什么」，真正的措辞让引擎侧统一拼，别在三个客户端各写一遍。
 */
/**
 * 平台表。
 *
 * auto=true 表示「桌面版能模拟人点发布」：开一个真实浏览器窗口，
 * 用 CDP 把成片塞进上传框、填好标题文案、点发布。不是官方接口，
 * 所以平台改版时选择器可能失效 —— 失效的表现是「找不到上传框」，
 * 那时改 desktop/publisher.js 里的 PROFILES 就行，别动这里。
 */
export const PLATFORMS = [
  { id: 'douyin', name: '抖音', desc: '用创作者中心，扫码登录', mode: 'semi', auto: true },
  { id: 'wechat', name: '微信视频号', desc: '用助手后台，扫码登录', mode: 'semi', auto: true },
  { id: 'kuaishou', name: '快手', desc: '用创作者中心，扫码登录', mode: 'semi', auto: true },
  { id: 'xhs', name: '小红书', desc: '用创作服务平台，扫码登录', mode: 'semi', auto: true },
  { id: 'tiktok', name: 'TikTok', desc: '需开发者账号', mode: 'semi', auto: false },
  { id: 'youtube', name: 'YouTube', desc: '有 Client ID 可直发', mode: 'direct', auto: false },
]

/** 桌面版能自动点发布的平台 id */
export const AUTO_PLATFORMS = PLATFORMS.filter((p) => p.auto).map((p) => p.id)

export function platformName(id) {
  const p = PLATFORMS.find((x) => x.id === id)
  return p ? p.name : id
}

export function toast(title, icon = 'none') {
  uni.showToast({ title: String(title || '').slice(0, 40), icon, duration: 2200 })
}

/**
 * 模型没按分段格式回的时候，别把一整坨花括号甩给用户。
 *
 * 用户看到的「格式不对」，八成就是这个：原文是一段 JSON，直接铺在 textarea 里，
 * 上面还写着「下面是它给的原文」。他既读不下去，也没法手动整理。
 * 这里只做一件事：把带中文的字符串抠出来，一行一句。
 */
export function humanizeRaw(text) {
  const t = String(text || '').trim()
  if (!t) return ''
  if (!/^[[{]/.test(t)) return t
  const out = []
  const re = /"((?:[^"\\]|\\.)*)"|“([^”]*)”/g
  let m
  while ((m = re.exec(t))) {
    const v = String(m[1] || m[2] || '').trim()
    if (v.length < 6) continue
    if (!/[\u4e00-\u9fa5]/.test(v)) continue
    out.push(v)
  }
  return out.length ? out.join('\n') : t
}

/**
 * 把「下载工具加的时间戳前缀」从名字里摘掉，得到一个人能读的片名。
 *
 * 资源站下来的文件叫 `find-1794572018462-香港电影~ 笑傲江湖2：东方不败.mp4`：
 * `find-` + 13 位时间戳是引擎下载时为了去重加的前缀，后面还带着 `【】` `～`。
 * 这个名字会一路带到配音、成片、发布标题上，用户看到的就是「怎么名字这么长」。
 *
 * 这里只做去前缀、去装饰符号、压空白、限长，不动片名本身 ——
 * 「笑傲江湖2：东方不败」这种要原样留着。
 */
export function cleanName(name) {
  const raw = String(name || '')
  const m = raw.match(/\.[a-z0-9]{2,5}$/i)
  const ext = m ? m[0] : ''
  let base = m ? raw.slice(0, -m[0].length) : raw
  base = base.replace(/^[a-z]+[-_]\d{6,}[-_]/i, '').trim() // find-1794535000539-

  /* 节号先摘出来单独存着，最后再拼回去。不这么做的话，
   * `xx_第01节.mp4` 会变成 `xx.mp4`，几节全撞成同一个名字。 */
  let seg = ''
  const sm = base.match(/[_\-\s]第\s*(\d{1,3})\s*[节集期]$/)
  if (sm) {
    seg = '_第' + String(Number(sm[1])).padStart(2, '0') + '节'
    base = base.slice(0, base.length - sm[0].length)
  }

  /* ① 有书名号就取书名号里的。资源站的文件名常是
   *    `【影视剧原声】《笑傲江湖》影视原声O.S.T（央视版）`，
   *    书名号里的才是片名，外面那些都是站点的分类标签。 */
  const bk = base.match(/《([^》]{1,24})》/)
  const br = base.match(/^\s*[【\[]([^】\]]{1,24})[】\]]/)
  if (bk) base = bk[1]
  else if (br) base = br[1]

  base = base
    .replace(/[【】\[\]「」]/g, ' ')
    .replace(/[~～]+/g, ' ')
    .replace(/_+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  /* ② 砍掉标题党尾巴。`【人在囧途（下）】终于更新啦！来看看吧！`
   *    这种把钩子全塞在后面，感叹号后面的基本不是片名。 */
  base = base.replace(/[！!][^！!]*$/, '').trim()

  /* ③ 中文逗号后面那一大截通常也是钩子：
   *    `肖战上演现实版人在囧途，他没想到去福州的路竟然那么艰难`。
   *    但「你好，李焕英」这种逗号是片名的一部分 —— 所以只在逗号后面
   *    还有 10 个字以上时才截，短的不动。 */
  const cm = base.match(/^([^，,]{4,})[，,](.{10,})$/)
  if (cm) base = cm[1].trim()

  base = base.replace(/^[-_\s]+|[-_\s]+$/g, '').trim()
  if (!base) base = 'video'
  /* Windows 路径总长有限，后面还要拼 `_第01节`、`_成片`，
   * 所以片名本身留 36 个字就够，再长就截。 */
  if (base.length > 36) base = base.slice(0, 36).trim()
  return base + seg + ext
}

/**
 * 「描述 + 话题」合计字数上限，和 server.js 的 DESC_MAX 同一张表。
 * 快手最紧（描述 + 话题 150 字以内，超了整条发不出去），
 * 这里用于草稿回填时把旧的长文案收回来。
 */
export const DESC_MAX = { douyin: 200, wechat: 200, kuaishou: 150, xhs: 300, tiktok: 150, youtube: 800 }

/** 按整句截到 limit 字以内，不在半句话上断（和后端 clipDesc 同一套规则） */
export function clipDesc(text, limit) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim()
  const cap = Number(limit) || 150
  if (flat.length <= cap) return flat
  const parts = flat.match(/[^。！？；!?;]+[。！？；!?;]?/g) || [flat]
  let out = ''
  for (const p of parts) {
    if (!p) continue
    if ((out + p).length > cap) break
    out += p
    if (out.length >= cap * 0.62) break
  }
  return (out || flat.slice(0, cap)).trim()
}

/**
 * 发布标题的清洗。和后端 server.js 的 cleanTitle 是同一套规则，两边各写一份：
 * 后端决定「自动生成」的标题长什么样，这里负责「用户手输/改过」的标题
 * 在上传前也不带脏字符。
 *
 * 起因：带 # 的标题在视频号被判「含特殊字符」，直接不让发，删掉才过。
 * 2026-11-18 用户把要求说死了：「除了文字和数字其他不能有」——
 * 于是《》【】、。：；这些「看着无害」的符号也一并清掉，只留汉字、字母、数字、空格。
 * 各平台的判定标准不公开还会变，按最保守的那版走，发得出去比好看重要。
 */
export function cleanTitle(s) {
  return String(s || '')
    /* eslint-disable-next-line no-control-regex */
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    /* \u3007 是「〇」，在常用汉字区之外，单独放行 */
    .replace(/[^\u4e00-\u9fa5\u3007a-zA-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
