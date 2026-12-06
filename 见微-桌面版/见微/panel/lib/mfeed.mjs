// 手机端卡片流：服务端算好「推给她的卡」，手机只负责画。
// 纯函数，不读盘：discoveries / tension / live / 当天条数都由调用方传入。
// 与桌面右栏同一份数据来源（lib/discover.mjs 的 findAll + 紧张判据），手机上不做二次推断。

const PACE_RE = /([0-9]+)'([0-9]{2})"/;
const RATIO_RE = /差了\s*([0-9]+(?:\.[0-9]+)?)\s*倍/;
const GAP_RE = /已经\s*([0-9]+)\s*天/;

function pickPace(text) {
  const m = PACE_RE.exec(String(text || ''));
  return m ? m[1] + "'" + m[2] + '"' : null;
}

// 每张卡的封面只放一个从正文里真实取到的数字；取不到就不放，不编。
export function coverOf(card) {
  if (!card) return null;
  const text = String(card.body || '');
  if (card.id === 'tension:hr') return { big: String(card.mean), unit: 'BPM' };
  if (card.id === 'today:count') return { big: String(card.count), unit: '条' };
  const ratio = RATIO_RE.exec(text);
  if (ratio) return { big: ratio[1] + '×', unit: '最快 ÷ 最慢' };
  const gap = GAP_RE.exec(text);
  if (gap) return { big: gap[1], unit: '天' };
  const pace = pickPace(text);
  if (pace) return { big: pace, unit: '每公里' };
  return null;
}

function card(kind, topic, title, body, meta, extra) {
  const c = { id: extra.id, kind, topic, title, body, meta };
  Object.assign(c, extra);
  const cov = coverOf(c);
  if (cov) c.cover = cov;
  return c;
}

// 手机首页的卡片：紧张的实时卡排第一，其次是「今天记了多少」，再是 D1/D2/D3。
// 宁缺勿滥：一天 0 张也算正常，不凑数。
export function buildFeed({ discoveries, tension, live, todayCount, total } = {}) {
  const cards = [];
  const items = (discoveries && discoveries.items) || [];

  if (tension && tension.active) {
    const sim = !!(live && live.sim);
    cards.push(card('live', '生理', '心率一直偏高',
      '心跳这几秒均值 ' + tension.mean + '，比基线 ' + tension.baseline + ' 高了 ' + tension.delta + '，已经 ' + tension.sustainedSeconds + ' 秒了。在赶什么？',
      '手指心率 · ' + (sim ? '模拟数据' : '设备测的') + ' · 窗口均值 vs 会话基线',
      { id: 'tension:hr', mean: tension.mean }));
  } else if (live && live.bpm != null && live.level === 'high') {
    const sim = !!live.sim;
    cards.push(card('live', '生理', '心率上来了',
      '心跳刚冲到 ' + live.bpm + '，在赶什么？',
      '手指心率 · ' + (sim ? '模拟数据' : '设备测的'),
      { id: 'live:hr' }));
  }

  if (typeof todayCount === 'number' && todayCount > 0) {
    cards.push(card('record', '今天', '今天记了 ' + todayCount + ' 条',
      '从早到现在一共 ' + todayCount + ' 条记录，全部来源都在电脑上。',
      '电脑端算的 · 共 ' + (total || todayCount) + ' 条',
      { id: 'today:count', count: todayCount }));
  }

  for (const x of items) {
    if (!x || !x.id) continue;
    if (String(x.text || '').startsWith('D1 数据不足') || String(x.text || '').startsWith('D2 数据不足') || String(x.text || '').startsWith('D3 数据不足')) continue;
    const fact = /^D[123]$/.test(String(x.id));
    cards.push(card(fact ? 'fact' : 'infer', fact ? '事实' : '推断',
      fact ? '从记录里算出来的' : '从记录里推的', x.text,
      '基于全部 ' + (total || 0) + ' 条记录',
      { id: 'd:' + x.id }));
  }
  return cards;
}
