// live/derive.mjs —— 把一堆事件变成「联系」和「说法」。纯规则，不花钱。
// 输入：一天的事件数组（六字段 schema）；输出：{metrics, links, insights}

const KIND_CN = { sleep: '睡眠', activity: '活动', meal: '饮食', 'app-usage': '应用使用', utterance: '一句话', mood: '心情', hr: '心率' };
const CONF_CN = { measured: '设备测的', reported: '你说的', estimated: '从截图读的' };

export const kindCn = (k) => KIND_CN[k] || k;
export const confCn = (c) => CONF_CN[c] || c;

const t = (e) => Date.parse(e.at);
const mins = (a, b) => Math.round((t(b) - t(a)) / 60000);
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);

export function describe(e) {
  const v = e.value || {};
  switch (e.kind) {
    case 'activity': return [v.type || '活动', v.minutes ? v.minutes + ' 分钟' : '', v.distanceKm ? v.distanceKm + ' km' : ''].filter(Boolean).join(' · ');
    case 'meal': return [(v.items || []).join('、'), v.kcal ? v.kcal + ' kcal' : ''].filter(Boolean).join(' · ') || '一餐';
    case 'utterance': return '「' + (v.text || '') + '」';
    case 'sleep': return v.minutes ? '睡了 ' + Math.floor(v.minutes / 60) + ' 小时 ' + (v.minutes % 60) + ' 分' : '睡眠';
    case 'app-usage': return (v.app || '应用') + (v.minutes ? ' ' + v.minutes + ' 分钟' : '');
    case 'mood': return '心情 ' + (v.score != null ? v.score + '/10' : '') + (v.note ? '，' + v.note : '');
    case 'hr': return v.bpm ? v.bpm + ' bpm' : '心率';
    default: return typeof v === 'string' ? v : JSON.stringify(v);
  }
}

export function metrics(events) {
  const m = { sleepMin: null, activityMin: 0, activityCount: 0, mealCount: 0, lateAppMin: 0, moodScore: null, utterance: 0, firstEvent: null, lastEvent: null };
  for (const e of events) {
    const v = e.value || {};
    if (e.kind === 'sleep' && v.minutes) m.sleepMin = v.minutes;
    if (e.kind === 'activity') { m.activityMin += num(v.minutes); m.activityCount++; }
    if (e.kind === 'meal') m.mealCount++;
    if (e.kind === 'utterance') m.utterance++;
    if (e.kind === 'mood' && v.score != null) m.moodScore = v.score;
    if (e.kind === 'app-usage') {
      const h = Number(String(e.at).slice(11, 13));
      if (h >= 22 || h < 4) m.lateAppMin += num(v.minutes);
    }
    if (!m.firstEvent) m.firstEvent = e;
    m.lastEvent = e;
  }
  return m;
}

// 一天之内，哪些点该被连起来。返回 [{from,to,why,sign}]
export function links(events) {
  const out = [];
  const seen = new Set();
  // 每条联系都带 rule（哪条规则连的）、window（时间窗）、minutes（实际间隔）。
  // 规则编号固定，供「这条规则在你身上准不准」统计支持度用。
  const push = (a, b, why, sign, rule, windowMin) => {
    if (!a || !b || a.id === b.id) return;
    const key = [a.id, b.id].sort().join('|');
    if (seen.has(key)) return;
    seen.add(key);
    const d = Math.abs(mins(a, b));
    out.push({ from: a.id, to: b.id, why, sign: sign || 'neutral', minutes: d, rule: rule || '', windowMin: windowMin || null, inWindow: windowMin ? d <= windowMin : null });
  };
  const by = (k) => events.filter((e) => e.kind === k);
  const sleeps = by('sleep'), acts = by('activity'), meals = by('meal'), apps = by('app-usage'), moods = by('mood'), utts = by('utterance');

  // 1. 餐与运动：吃完 2 小时内动了 / 动完 90 分钟内吃
  for (const meal of meals) for (const a of acts) {
    const d = mins(meal, a);
    if (d > 0 && d <= 120) push(meal, a, '吃完 ' + d + ' 分钟后去' + (a.value.type || '活动'), 'good', 'R1', 120);
    if (d < 0 && -d <= 90) push(a, meal, '动完 ' + (-d) + ' 分钟后吃饭', 'good', 'R2', 90);
  }
  // 2. 睁眼第一动：睡眠记录 → 当天第一次活动
  if (sleeps.length && acts.length) {
    const s = sleeps[0];
    const d = mins(s, acts[0]);
    if (d > 0 && d < 600) push(s, acts[0], '醒来 ' + Math.round(d / 60 * 10) / 10 + ' 小时后第一次动', 'neutral', 'R3', 600);
  }
  // 3. 深夜用手机 → 当天的心情/一句话
  for (const a of apps) {
    const h = Number(String(a.at).slice(11, 13));
    if (h < 23 && h >= 4) continue;
    const near = [...moods, ...utts].sort((x, y) => Math.abs(mins(a, x)) - Math.abs(mins(a, y)))[0];
    if (near && Math.abs(mins(a, near)) <= 180) push(a, near, '深夜用手机前后，你留下了这句话', 'warn', 'R4', 180);
  }
  // 4. 一句话 → 最近的一件事（3 小时内）
  for (const u of utts) {
    const others = events.filter((e) => e.id !== u.id && e.kind !== 'utterance');
    const near = others.sort((x, y) => Math.abs(mins(u, x)) - Math.abs(mins(u, y)))[0];
    if (near && Math.abs(mins(u, near)) <= 180) push(near, u, '这句话紧跟着这件事', 'neutral', 'R5', 180);
  }
  // 5. 心情 → 前 3 小时里影响最大的一件事
  for (const mo of moods) {
    const before = events.filter((e) => e.id !== mo.id && mins(e, mo) > 0 && mins(e, mo) <= 180);
    if (before.length) push(before[before.length - 1], mo, '心情记在这件事之后', 'neutral', 'R6', 180);
  }
  // 7. 睡前两小时还在用手机 → 上床时刻（只在有 bedtime 时成立）
  const bedtime = sleeps.find((s) => s.value && s.value.bedtime);
  if (bedtime) {
    const bt = bedtime.value.bedtime.split(':');
    const btMin = Number(bt[0]) * 60 + Number(bt[1]);
    const nightApps = apps.filter((a) => { const x = t(a); const h = Number(String(a.at).slice(11, 13)); return h >= 20 || h < 3; });
    for (const a of nightApps) {
      const aMin = Number(String(a.at).slice(11, 13)) * 60 + Number(String(a.at).slice(14, 16));
      const gap = (btMin - aMin + 1440) % 1440;
      if (gap <= 120) push(a, bedtime, '睡前 ' + gap + ' 分钟还在看手机，' + bedtime.value.bedtime + ' 才躺下', 'warn', 'R7', 120);
    }
  }
  return out.sort((a, b) => a.minutes - b.minutes).slice(0, 12);
}

// 当天说法：只陈述事实，不评价不给建议。规则生成，标注「从截图读的」。
export function insights(events, today, history) {
  const m = metrics(events);
  const out = [];
  const add = (type, text, basis) => out.push({ type, text, basis: basis || '', confidence: 'estimated' });
  const prev = history.filter((d) => d.date !== today && d.metrics);
  const avg = (k) => {
    const xs = prev.map((d) => d.metrics[k]).filter((x) => x != null && x > 0);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };

  if (m.sleepMin != null) {
    const base = avg('sleepMin');
    if (m.sleepMin < 360) add('inference', '昨夜只睡了 ' + Math.floor(m.sleepMin / 60) + ' 小时 ' + (m.sleepMin % 60) + ' 分，低于 6 小时。', '睡眠记录');
    else if (base && m.sleepMin > base * 1.2) add('inference', '昨夜比最近平均多睡了 ' + Math.round((m.sleepMin - base) / 60 * 10) / 10 + ' 小时，像是在补觉。', '对比最近 ' + prev.length + ' 天');
  }
  if (m.activityMin === 0) add('inference', '今天没有任何活动记录——是没动，还是设备没戴？', '活动记录为空');
  else {
    const base = avg('activityMin');
    if (base && m.activityMin > base * 1.3) add('inference', '今天动了 ' + m.activityMin + ' 分钟，比最近平均多 ' + Math.round(m.activityMin - base) + ' 分钟。', '对比最近 ' + prev.length + ' 天');
    if (base && m.activityMin < base * 0.6) add('inference', '今天只动了 ' + m.activityMin + ' 分钟，不到最近平均的一半。', '对比最近 ' + prev.length + ' 天');
  }
  if (m.lateAppMin >= 40) {
    add('inference', '23 点后还在用手机 ' + m.lateAppMin + ' 分钟。', '应用使用记录');
    add('fact', '23 点后屏幕亮着的时间是 ' + m.lateAppMin + ' 分钟。', '应用使用记录');
  }
  if (m.mealCount === 0) add('inference', '今天没有饮食记录。');
  if (m.moodScore != null && m.moodScore <= 4) add('fact', '今天心情记的是 ' + m.moodScore + '/10。', '心情记录');
  if (!out.length) add('inference', '今天的数据还太少，先攒着。');

  const trendKeys = [['sleepMin', '睡眠', '分钟'], ['activityMin', '活动', '分钟'], ['lateAppMin', '深夜用手机', '分钟']];
  for (const [k, cn, unit] of trendKeys) {
    const base = avg(k);
    if (base && m[k] != null) {
      const diff = m[k] - base;
      if (Math.abs(diff) > Math.max(20, base * 0.25)) {
        add('trend', cn + '：今天 ' + Math.round(m[k]) + ' ' + unit + '，前 ' + prev.length + ' 天平均 ' + Math.round(base) + ' ' + unit + '（' + (diff > 0 ? '+' : '') + Math.round(diff) + '）。', '跨天对比');
      }
    }
  }
  return out;
}

// 每个点自己的「推断 + 建议」，给悬停卡片用。
export function eventCards(events, history) {
  const prev = history.filter((d) => d.metrics);
  const avg = (k) => {
    const xs = prev.map((d) => d.metrics[k]).filter((x) => x != null && x > 0);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };
  const cards = {};
  const put = (id, inference, suggestion) => { cards[id] = { inference: inference || '', suggestion: suggestion || '' }; };

  for (const e of events) {
    const v = e.value || {};
    if (e.kind === 'sleep') {
      const base = avg('sleepMin');
      if (v.minutes < 360) put(e.id, '睡了 ' + (Math.round(v.minutes / 60 * 10) / 10) + ' 小时，不到 6 小时。', '');
      else if (base && v.minutes > base * 1.15) put(e.id, '比最近平均多睡了 ' + Math.round((v.minutes - base) / 60 * 10) / 10 + ' 小时，比最近平均多。', '');
      else put(e.id, '睡眠时长在最近的范围里。', '');
    }
    if (e.kind === 'activity') {
      const base = avg('activityMin');
      const min = num(v.minutes);
      if (!min) put(e.id, '这条没有时长，可能只是起止点。', '');
      else if (base && min > base * 1.25) put(e.id, '比最近平均多动 ' + Math.round(min - base) + ' 分钟。', '');
      else if (base && min < base * 0.6) put(e.id, '比最近平均少 ' + Math.round(base - min) + ' 分钟。', '');
      else put(e.id, '', '');
    }
    if (e.kind === 'meal') {
      const kcal = num(v.kcal);
      if (kcal >= 800) put(e.id, '这一顿 ' + kcal + ' kcal。', '');
      else put(e.id, '', '');
    }
    if (e.kind === 'app-usage') {
      const h = Number(String(e.at).slice(11, 13));
      const min = num(v.minutes);
      if (h >= 23 || h < 4) put(e.id, '夜里 ' + min + ' 分钟屏幕时间。', '');
      else if (min >= 60) put(e.id, '这一段 ' + min + ' 分钟，比一般的长。', '');
      else put(e.id, '', '');
    }
    if (e.kind === 'mood') {
      if (num(v.score) <= 4) put(e.id, '今天自评 ' + v.score + '/10。', '');
      else if (num(v.score) >= 8) put(e.id, '自评 ' + v.score + '/10，比最近平均高。', '');
      else put(e.id, '', '');
    }
    if (e.kind === 'utterance') put(e.id, '这是你自己说的原话，不是设备推的。', '');
    if (!cards[e.id]) put(e.id, '', '');
  }
  return cards;
}

export function daySummary(events) {
  const m = metrics(events);
  return { sleepMin: m.sleepMin, activityMin: m.activityMin, mealCount: m.mealCount, lateAppMin: m.lateAppMin, moodScore: m.moodScore, count: events.length };
}
