// lib/episodes.mjs —— 顺序联系 / 一件事的片段 / 时间对齐融合（不需要多模态）
// 输入：事件数组；输出：纯数据，不碰 IO。
// 为什么要这个：derive.links 只连"时间上挨着的有关系"，不表达先后，也不把一串事拼成一件事。

export const SEQ_GAP_MIN = 45;          // 相邻两条 ≤45 分钟：算「接着做」
export const SEQ_SAME_THEME_MIN = 180;  // 隔得远但同一主题 ≤3 小时：算「同一件事的后续」
export const FUSE_WIN_MIN = 30;         // 融合的默认窗口（分钟）
export const MAX_EPISODE_MIN = 120;      // 一段最长 2 小时：连续传感信号别把一整天串成一段

// 主题词表：只有文本可用，就靠它把「在干什么」粗分。宁可粗，不要假精确。
export const THEMES = [
  { id: 'work',  name: '开发', kw: ['开发', '写代码', '改代码', '代码', '接口', '部署', '测试', 'bug', '报错', '提交', '仓库', '插件', '智能体', 'agent', '额度', '模型', '跑通', '重构', '文档', '修'] },
  { id: 'eat',   name: '吃',   kw: ['吃', '饭', '餐', '外卖', '咖啡', '奶茶', '宵夜', '喝'] },
  { id: 'move',  name: '运动', kw: ['跑', '跑步', '走', '散步', '健身', '骑车', '运动', '公里', '配速'] },
  { id: 'sleep', name: '睡',   kw: ['睡', '躺', '起床', '醒', '午睡', '熬夜'] },
  { id: 'talk',  name: '聊',   kw: ['聊', '说', '问', '回', '开会', '讨论', '电话'] },
  { id: 'study', name: '学',   kw: ['看课', '学习', '读书', '复习', '作业', '考试'] },
  { id: 'screen',name: '屏幕', kw: ['刷', '视频', '手机', 'B站', 'b站', '小红书'] }
];

export function evText(e) {
  const v = (e && e.value) || {};
  return String(v.name || v.text || v.label || (Array.isArray(v.items) ? v.items.join('、') : '') || (e && e.kind) || '');
}
const t = (e) => Date.parse(e.at);
const mins = (a, b) => Math.round((t(b) - t(a)) / 60000);
export function hmOf(at) { const m = String(at || '').match(/T(\d{2}:\d{2})/); return m ? m[1] : ''; }
function sorted(events) { return (events || []).slice().sort((a, b) => t(a) - t(b)); }

export function themeOf(text) {
  const s = String(text || '').toLowerCase();
  for (const th of THEMES) for (const kw of th.kw) if (s.indexOf(kw) >= 0) return th.id;
  return 'other';
}
export function themeName(id) {
  const th = THEMES.find((x) => x.id === id);
  return th ? th.name : '其它';
}


// 文本没给线索时，退回事件类型（「睡」这类往往没有 name）
export const KIND_THEME = { sleep: 'sleep', meal: 'eat', 'app-usage': 'screen', utterance: 'talk' };
export function themeOfKind(kind) { return KIND_THEME[kind] || 'other'; }
export function themeOfEvent(e) {
  const th = themeOf(evText(e));
  return th === 'other' ? themeOfKind(e.kind) : th;
}

// 顺序联系：把相邻两条按先后连起来，输出和 derive.links 同一个形状，多一个 seq:true
export function sequenceLinks(events, opts) {
  const o = opts || {};
  const gap = o.gapMin || SEQ_GAP_MIN;
  const sameWin = o.sameThemeMin || SEQ_SAME_THEME_MIN;
  const cap = o.max || 40;
  const evs = sorted(events);
  const out = [];
  const seen = {};
  function add(a, b, obj) {
    const k = a.id + '>' + b.id;
    if (seen[k]) return;
    seen[k] = 1;
    if (out.length >= cap) return;
    out.push(Object.assign({ from: a.id, to: b.id, sign: 'neutral', seq: true }, obj));
  }
  for (let i = 1; i < evs.length; i++) {
    const a = evs[i - 1], b = evs[i], d = mins(a, b);
    if (!(d >= 0)) continue;
    const ta = themeOfEvent(a), tb = themeOfEvent(b);
    if (d <= gap) {
      add(a, b, { why: '接着：' + hmOf(a.at) + ' 之后，隔 ' + d + ' 分钟', rule: 'S1', minutes: d, theme: tb === 'other' ? ta : tb });
    } else if (ta !== 'other' && ta === tb && d <= sameWin) {
      add(a, b, { why: '同一件事的后续：隔 ' + d + ' 分钟，还是「' + themeName(ta) + '」', rule: 'S2', minutes: d, theme: ta });
    } else if (d <= sameWin) {
      // S3：相邻但隔得稍远（45~180 分钟、主题不同）也连一条——午饭 → 下午开发 → 额度
      add(a, b, { why: '后来：' + hmOf(a.at) + ' 之后，隔 ' + d + ' 分钟', rule: 'S3', minutes: d, theme: tb });
    }
  }
  return out;
}

// 一件事的全貌：把同一个时间段里的多种信号（文字 / 心率 / 屏幕）并到一起。
// 这就是「没有多模态也能做早融合」的做法——不是理解画面和声音，是把同一时刻的不同来源对齐。
export function fuseSignals(events) {
  const list = events || [];
  const hr = [], screen = [], kinds = {};
  for (const e of list) {
    const v = e.value || {};
    kinds[e.kind] = (kinds[e.kind] || 0) + 1;
    if (e.kind === 'hr' && Number(v.bpm) > 0) hr.push(Number(v.bpm));
    if (e.kind === 'app-usage' && Number(v.minutes) > 0) screen.push(Number(v.minutes));
  }
  const out = { n: list.length, kinds };
  if (hr.length) out.hr = { n: hr.length, min: Math.min.apply(null, hr), max: Math.max.apply(null, hr), avg: Math.round(hr.reduce((x, y) => x + y, 0) / hr.length) };
  if (screen.length) out.screenMin = screen.reduce((x, y) => x + y, 0);
  const moods = list.filter((e) => e.kind === 'mood' && Number((e.value || {}).score) > 0).map((e) => Number(e.value.score));
  if (moods.length) out.mood = { n: moods.length, avg: Math.round(moods.reduce((x, y) => x + y, 0) / moods.length * 10) / 10 };
  return out;
}

// 分段：把一天切成「几件事」。相邻 ≤gap，或同主题且 ≤sameWin，就归到同一段。
export function episodes(events, opts) {
  const o = opts || {};
  const gap = o.gapMin || SEQ_GAP_MIN;
  const sameWin = o.sameThemeMin || SEQ_SAME_THEME_MIN;
  const maxN = o.max || 30;
  const evs = sorted(events);
  const groups = [];
  let cur = null;
  for (const e of evs) {
    if (!cur) { cur = [e]; continue; }
    const last = cur[cur.length - 1];
    const d = mins(last, e);
    const ta = themeOfEvent(last), tb = themeOfEvent(e);
    const span = mins(cur[0], e);
    if ((d <= gap || (ta !== 'other' && ta === tb && d <= sameWin)) && span <= (o.maxSpanMin || MAX_EPISODE_MIN)) cur.push(e);
    else { groups.push(cur); cur = [e]; }
  }
  if (cur) groups.push(cur);
  return groups.map(function (g, i) {
    const themes = g.map(themeOfEvent).filter((x) => x !== 'other');
    const cnt = {};
    themes.forEach(function (x) { cnt[x] = (cnt[x] || 0) + 1; });
    let theme = 'other', best = 0;
    Object.keys(cnt).forEach(function (k) { if (cnt[k] >= best) { best = cnt[k]; theme = k; } });
    const SIGNAL = { hr: 1, 'app-usage': 1 };
    const texts = g.filter((e) => !SIGNAL[e.kind]).map(evText).filter(Boolean);
    return {
      id: 'ep' + String(i + 1).padStart(2, '0'),
      theme: theme,
      themeName: themeName(theme),
      start: g[0].at,
      end: g[g.length - 1].at,
      minutes: Math.max(0, mins(g[0], g[g.length - 1])),
      n: g.length,
      single: g.length === 1,
      ids: g.map((e) => e.id),
      summary: (texts.slice(0, 4).join(' → ') + signalTail(fuseSignals(g))).slice(0, 160),
      fusion: fuseSignals(g)
    };
  }).slice(0, maxN);
}

// 把「同一段里的传感器信号」并成一句话，接在文字后面
export function signalTail(f) {
  const parts = [];
  if (f && f.hr) parts.push('心率 ' + f.hr.min + '–' + f.hr.max + '（均 ' + f.hr.avg + '）');
  if (f && f.screenMin) parts.push('屏幕 ' + f.screenMin + ' 分钟');
  if (f && f.mood) parts.push('心情 ' + f.mood.avg + '/10');
  return parts.length ? '｜' + parts.join('，') : '';
}

// 给顺序链做一句人话（卡片/提示用）
export function sequenceSentence(links, events) {
  if (!links || !links.length) return '';
  const by = {};
  (events || []).forEach((e) => { by[e.id] = e; });
  const L = links[0];
  const a = by[L.from], b = by[L.to];
  if (!a || !b) return '';
  return hmOf(a.at) + ' ' + evText(a) + '，' + L.minutes + ' 分钟后 ' + evText(b) + '。';
}
