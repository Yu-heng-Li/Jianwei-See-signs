// live/baseline.mjs —— 个人基线、偏离分、主动关心。纯统计，不花钱。
// 思路（依据见 docs/联系算法与主动关心-方案.md）：
//   1. 只盯 4 个指标：睡眠时长、上床时刻、活动分钟、夜间手机分钟。
//   2. 基线 = 过去 30 天（不含今天）的中位数；离散度用 MAD（比标准差抗离群）。
//   3. 偏离分 = 各指标 |稳健 z| 的加权平均，映射到 0-100。z 封顶 4，避免一个极端值吃掉全部。
//   4. 样本不足 14 天只给「观察」，不报「异常」。
//   5. 主动关心：分数过阈值才开口，并给出「为什么现在说」。

const MED = { sleepMin: 420, bedtimeMin: 100, activityMin: 35, lateAppMin: 25 };
const WEIGHT = { sleepMin: 0.34, bedtimeMin: 0.26, activityMin: 0.22, lateAppMin: 0.18 };
const UNIT = { sleepMin: '分钟', bedtimeMin: '分钟', activityMin: '分钟', lateAppMin: '分钟' };
const NAME = { sleepMin: '睡眠时长', bedtimeMin: '上床时刻', activityMin: '活动量', lateAppMin: '夜间手机' };

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
const median = (xs) => { const a = xs.slice().sort((x, y) => x - y); const n = a.length; if (!n) return null; return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2; };
const mad = (xs, med) => median(xs.map((x) => Math.abs(x - med)));

// 上床时刻换算成「22:00 起第几分钟」，跨午夜也单调。
export function clockToMin(hhmm) {
  if (!hhmm || !/^\d{1,2}:\d{2}$/.test(hhmm)) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return ((h * 60 + m - 1320) % 1440 + 1440) % 1440;
}
export function minToClock(x) {
  const t = ((Math.round(x) + 1320) % 1440 + 1440) % 1440;
  return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
}

// 从一天的事件里抽出 4 个指标（缺的不补 0，保持 null）。
export function features(events) {
  const f = { sleepMin: null, bedtimeMin: null, activityMin: 0, lateAppMin: 0, hasActivity: false };
  for (const e of events) {
    const v = e.value || {};
    if (e.kind === 'sleep') {
      const m = num(v.minutes); if (m != null) f.sleepMin = m;
      const b = clockToMin(v.bedtime); if (b != null) f.bedtimeMin = b;
    }
    if (e.kind === 'activity') { const m = num(v.minutes); if (m != null) { f.activityMin += m; f.hasActivity = true; } }
    if (e.kind === 'app-usage') {
      const h = Number(String(e.at).slice(11, 13));
      const m = num(v.minutes);
      if (m != null && (h >= 22 || h < 4)) f.lateAppMin += m;
    }
  }
  return f;
}

// history: [{date, features}]，只喂「今天之前」的天。
export function score(today, history, opts) {
  const o = opts || {};
  const minDays = o.minDays || 14;
  const out = { value: null, level: 'insufficient', days: history.length, drivers: [], metrics: [], note: '' };
  if (history.length < minDays) {
    out.note = '历史只有 ' + history.length + ' 天，够 ' + minDays + ' 天再报偏离。现在先看趋势。';
    return out;
  }
  let wsum = 0, acc = 0;
  const parts = [];
  for (const k of Object.keys(WEIGHT)) {
    const xs = history.map((d) => d.features[k]).filter((x) => x != null);
    if (xs.length < 8) { parts.push({ key: k, name: NAME[k], value: today[k], median: null, z: null, skipped: true }); continue; }
    const med = median(xs);
    const spread = Math.max(mad(xs, med) * 1.4826, k === 'sleepMin' ? 20 : k === 'activityMin' ? 8 : 10);
    const x = today[k];
    if (x == null) { parts.push({ key: k, name: NAME[k], value: null, median: med, z: null, skipped: true }); continue; }
    const z = (x - med) / spread;
    const zc = Math.max(-4, Math.min(4, z));
    const w = WEIGHT[k];
    parts.push({ key: k, name: NAME[k], value: x, median: med, z: Math.round(z * 100) / 100, weight: w, dir: z > 0 ? 'high' : 'low', delta: Math.round(x - med) });
    acc += w * Math.abs(zc); wsum += w;
  }
  if (!wsum) { out.note = '今天缺的指标太多，算不出偏离。'; return out; }
  // 饱和映射：0-100 不是「几个 z」，越往上越难——避免一天有两个 4σ 就报 100。
  const v = Math.round((1 - Math.exp(-(acc / wsum) / 2)) * 100);
  out.value = v;
  out.level = v >= 65 ? 'high' : v >= 45 ? 'off' : v >= 30 ? 'watch' : 'normal';
  const scored = parts.filter((p) => p.z != null).sort((a, b) => Math.abs(b.z) * (b.weight || 0) - Math.abs(a.z) * (a.weight || 0));
  out.drivers = scored.slice(0, 2).map((p) => ({
    key: p.key, name: p.name, dir: p.dir, delta: p.delta, z: p.z,
    text: p.name + (p.dir === 'high' ? '多了 ' : '少了 ') + Math.abs(p.delta) + ' ' + UNIT[p.key] + (p.key === 'bedtimeMin' ? '（' + minToClock(p.value) + ' 对平时 ' + minToClock(p.median) + '）' : '')
  }));
  out.metrics = parts;
  return out;
}

// 主动关心：什么时候开口、说什么、为什么是现在。
// ctx: {score, features, todayEvents, hour}
export function care(s, ctx) {
  const out = { should: false, level: 'none', text: '', why: '', basis: [] };
  if (!s || s.value == null) { out.why = '数据不够，今天不说话。'; return out; }
  const f = ctx.features || {};
  const said = (ctx.todayEvents || []).some((e) => e.kind === 'utterance' || e.kind === 'mood');
  const d = s.drivers[0];
  const basis = s.drivers.map((x) => x.text);
  if (s.value >= 45) {
    out.should = true;
    out.level = s.value >= 65 ? 'high' : 'off';
    let line;
    if (d && d.key === 'sleepMin' && d.dir === 'low') line = '昨晚睡了 ' + Math.floor((f.sleepMin || 0) / 60) + ' 小时 ' + ((f.sleepMin || 0) % 60) + ' 分，比平时少 ' + Math.abs(d.delta) + ' 分钟。今天别硬扛，能补一觉就补。';
    else if (d && d.key === 'bedtimeMin' && d.dir === 'high') line = '你这两天越睡越晚了，昨晚 ' + minToClock(f.bedtimeMin || 0) + ' 才躺下。今晚往前挪 20 分钟就够，不用一步到位。';
    else if (d && d.key === 'activityMin' && d.dir === 'low') line = '今天到现在只动了 ' + Math.round(f.activityMin || 0) + ' 分钟，平时这个点能有 ' + Math.round((d.delta ? (f.activityMin || 0) - d.delta : 0)) + ' 分钟左右。';
    else if (d && d.key === 'lateAppMin' && d.dir === 'high') line = '昨晚 23 点后手机用了 ' + (f.lateAppMin || 0) + ' 分钟，比平时多 ' + Math.abs(d.delta) + '。不是要你戒，是提醒你它和入睡时间一起在变。';
    else line = '今天的数据不太像你的平常一天，先记一笔。';
    if (said) line = '你说了今天的感受，我这边数据也对得上：' + (d ? d.text : '几项都偏了') + '。' + '这点我记着，不用现在回应。';
    out.text = line;
    out.basis = basis;
    out.why = '偏离分 ' + s.value + '（' + (s.level === 'high' ? '明显' : '偏离') + '），主因 ' + (s.drivers.map((x) => x.name).join('、') || '多项') + '。';
  } else if (s.value >= 30) {
    out.level = 'watch';
    out.why = '偏离分 ' + s.value + '，在观察区，不打扰。';
  } else {
    out.why = '偏离分 ' + s.value + '，属于你的正常范围。';
  }
  return out;
}

export function levelCn(l) {
  return { normal: '正常', watch: '观察', off: '偏离', high: '明显偏离', insufficient: '数据不足', none: '—' }[l] || l;
}
