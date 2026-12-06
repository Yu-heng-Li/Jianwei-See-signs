// lib/habits.mjs —— 把「天天这样」和「就这一次」分开。
// 只用本地记录，不调模型；判据写成常量，测试可以照着钉。

export const HABIT_MIN_DAYS = 3;     // 至少出现在 3 天里才算「习惯」
export const HABIT_MIN_RATIO = 0.5;  // 且占观察天数的一半以上
export const WEEKDAY_MIN_RATIO = 0.6; // 星期几的习惯要求更严一点（样本少）
export const HOUR_BAND_MAD = 45;      // 时段习惯：开始时间的离散度 ≤45 分钟
export const LATE_SCREEN_MIN = 30;    // 深夜屏幕：一晚 30 分钟以上算「有」

const DOW = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export const KIND_CN = { sleep: '睡', meal: '吃', activity: '动', utterance: '说', mood: '心情', 'app-usage': '刷手机', hr: '心率' };

const pad = (n) => String(n).padStart(2, '0');
const hm = (min) => pad(Math.floor(min / 60)) + ':' + pad(min % 60);

export function dowOf(date) {
  const d = new Date(String(date) + 'T12:00:00');
  return isNaN(d.getTime()) ? -1 : d.getDay();
}
export function dowName(w) { return DOW[w] || '?'; }

// 一天压成一个画像：只留判断习惯需要的字段
export function dayProfile(date, events) {
  const evs = (events || []).slice().sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const kinds = {};
  const items = [];
  let lateScreenMin = 0, sleepMin = 0;
  for (const e of evs) {
    const v = e.value || {};
    const h = Number(String(e.at).slice(11, 13));
    const m = Number(String(e.at).slice(14, 16));
    kinds[e.kind] = (kinds[e.kind] || 0) + 1;
    if (e.kind === 'app-usage' && (h >= 22 || h < 4)) lateScreenMin += Number(v.minutes) || 0;
    if (e.kind === 'sleep' && Number(v.minutes) > 0) sleepMin = Number(v.minutes);
    items.push({ id: e.id, kind: e.kind, atMin: (isFinite(h) ? h : 0) * 60 + (isFinite(m) ? m : 0) });
  }
  return {
    date: date,
    dow: dowOf(date),
    n: evs.length,
    kinds: kinds,
    items: items,
    lateScreenMin: lateScreenMin,
    sleepMin: sleepMin,
    firstAt: items.length ? items[0].atMin : null,
    lastAt: items.length ? items[items.length - 1].atMin : null
  };
}

// 判词：三天以上且过半 = 习惯；正好两天 = 在形成；其余 = 偶然
export function verdictOf(days, total) {
  if (!total) return 'occasional';
  const ratio = days / total;
  if (days >= HABIT_MIN_DAYS && ratio >= HABIT_MIN_RATIO) return 'habit';
  if (days === 2) return 'emerging';
  return 'occasional';
}
export const VERDICT_CN = { habit: '习惯', emerging: '在形成', occasional: '偶然' };

function median(xs) {
  const a = xs.slice().sort((x, y) => x - y);
  if (!a.length) return null;
  const i = Math.floor(a.length / 2);
  return a.length % 2 ? a[i] : Math.round((a[i - 1] + a[i]) / 2);
}
function mad(xs, med) { return xs.length ? median(xs.map((x) => Math.abs(x - med))) : null; }

// 主入口：profiles 是 dayProfile 的数组（通常近 30 天）
export function findHabits(profiles, opts) {
  const o = opts || {};
  const list = (profiles || []).filter((p) => p && p.n > 0);
  const total = list.length;
  const out = [];
  const push = (x) => { x.verdict = x.verdict || verdictOf(x.days, x.total || total); out.push(x); };
  if (!total) return { scanned: 0, habits: [], total: 0 };

  // 1) 每天都会出现的事
  const kindAll = {};
  list.forEach((p) => { Object.keys(p.kinds).forEach((k) => { kindAll[k] = kindAll[k] || 0; kindAll[k]++; }); });
  Object.keys(kindAll).forEach(function (k) {
    const days = kindAll[k], ratio = Math.round(days / total * 100) / 100;
    if (days >= 2) push({ type: 'kind', kind: k, days: days, total: total, ratio: ratio,
      text: (KIND_CN[k] || k) + '：' + total + ' 天里 ' + days + ' 天有' });
  });

  // 2) 星期几的规律（样本至少 3 个同样的星期几）
  for (let w = 0; w < 7; w++) {
    const same = list.filter((p) => p.dow === w);
    if (same.length < 3) continue;
    const cnt = {};
    same.forEach((p) => Object.keys(p.kinds).forEach((k) => { cnt[k] = (cnt[k] || 0) + 1; }));
    Object.keys(cnt).forEach(function (k) {
      const days = cnt[k], ratio = Math.round(days / same.length * 100) / 100;
      if (ratio >= WEEKDAY_MIN_RATIO && days >= 3) {
        push({ type: 'weekday', weekday: w, kind: k, days: days, total: same.length, ratio: ratio, verdict: 'habit',
          text: '每个' + DOW[w] + '基本都会' + (KIND_CN[k] || k) + '（' + same.length + ' 个' + DOW[w] + '里 ' + days + ' 个）' });
      }
    });
  }

  // 3) 时段规律：某类事的开始时间很集中
  ['activity', 'meal', 'sleep', 'mood', 'utterance'].forEach(function (k) {
    const starts = list.filter((p) => p.kinds[k]).map((p) => {
      const it = p.items.filter((x) => x.kind === k)[0];
      return it ? it.atMin : null;
    }).filter((x) => x != null);
    if (starts.length < 3) return;
    const med = median(starts), dev = mad(starts, med);
    if (dev != null && dev <= HOUR_BAND_MAD) {
      push({ type: 'hourband', kind: k, band: [hm(Math.max(0, med - HOUR_BAND_MAD)), hm(med + HOUR_BAND_MAD)], center: med, mad: dev, days: starts.length, total: total,
        ratio: Math.round(starts.length / total * 100) / 100,
        text: (KIND_CN[k] || k) + '多在 ' + hm(med) + ' 前后开始（' + starts.length + ' 天，偏差 ±' + dev + ' 分钟）' });
    }
  });

  // 4) 深夜刷手机
  const lateDays = list.filter((p) => p.lateScreenMin >= LATE_SCREEN_MIN).length;
  if (lateDays >= 2) push({ type: 'late-screen', days: lateDays, total: total, ratio: Math.round(lateDays / total * 100) / 100,
    text: '深夜刷手机：' + total + ' 天里 ' + lateDays + ' 天超过 ' + LATE_SCREEN_MIN + ' 分钟' });

  // 5) 睡得晚（23:30 之后上床 / 入睡）
  const late = list.filter((p) => { const it = p.items.filter((x) => x.kind === 'sleep')[0]; return it && it.atMin >= 23 * 60 + 30; }).length;
  if (late >= 2) push({ type: 'late-sleep', days: late, total: total, ratio: Math.round(late / total * 100) / 100,
    text: '睡得晚：' + total + ' 天里 ' + late + ' 天 23:30 之后才睡' });

  const weight = { habit: 3, emerging: 2, occasional: 1 };
  out.sort((a, b) => (weight[b.verdict] - weight[a.verdict]) || (b.days - a.days));
  return { scanned: total, habits: out.slice(0, o.max || 20), total: total };
}

// 给 derive.links 的每条联系补上「这条规则在你身上常见吗」
export function annotateLinks(links, support) {
  return (links || []).map(function (L) {
    const s = L && L.rule ? (support || {})[L.rule] : null;
    if (!s) return Object.assign({}, L, { verdict: 'unknown' });
    return Object.assign({}, L, { verdict: verdictOf(s.days, (support && support.__days) || s.days || 1), supportDays: s.days, supportRatio: s.ratio });
  });
}

// 一行摘要，喂给模型 / 显示在设置页
export function habitsLine(res, n) {
  if (!res || !res.habits || !res.habits.length) return '还没有明显的习惯（记录天数不够）。';
  return res.habits.slice(0, n || 6).map((h) => '[' + (VERDICT_CN[h.verdict] || h.verdict) + '] ' + h.text).join('；') + '。';
}
