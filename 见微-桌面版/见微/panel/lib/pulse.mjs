// 见微 · 手指心率串口协议（pulse-v1）
// 契约见 见微-demo/硬件-交接契约.md：设备每行一条 JSON，115200 8N1。
// 这个文件只做纯逻辑：解析行、维护一次会话的状态、生成要落盘的事件。不碰磁盘、不碰网络。

export const PULSE_PROTOCOL = 'pulse-v1';
export const SERIAL = { baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none' };
export const QUALITIES = ['good', 'poor', 'no_signal'];
export const QUALITY_CN = { good: '信号稳定', poor: '信号不稳', no_signal: '没有可靠信号' };
export const BPM_MIN = 40;
export const BPM_MAX = 200;
export const MAX_ELAPSED_MS = 30 * 60 * 1000;
export const MAX_LINE_BYTES = 512;
export const STALE_MS = 3000;

// 一行文本 → { ok:true, msg } / { ok:false, error, ignore? }
// ignore=true 表示"不算坏行"（注释、别家协议），软件静默丢弃。
export function parseLine(line) {
  const s = String(line == null ? '' : line).replace(/^\uFEFF/, '').trim();
  if (!s) return { ok: false, error: '空行', ignore: true };
  if (s.startsWith('#')) return { ok: false, error: '注释行', ignore: true };
  if (Buffer.byteLength(s, 'utf8') > MAX_LINE_BYTES) return { ok: false, error: '单行超过 ' + MAX_LINE_BYTES + ' 字节' };
  let o;
  try { o = JSON.parse(s); } catch { return { ok: false, error: '不是合法 JSON' }; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { ok: false, error: '不是 JSON 对象' };
  if (o.type !== 'pulse') return { ok: false, error: 'type 不是 pulse', ignore: true };
  const sessionId = String(o.sessionId == null ? '' : o.sessionId);
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(sessionId)) return { ok: false, error: 'sessionId 不合规（8–64 位字母数字_-）' };
  const quality = String(o.quality == null ? '' : o.quality);
  if (QUALITIES.indexOf(quality) < 0) return { ok: false, error: 'quality 需要 good / poor / no_signal' };
  const elapsedMs = Number(o.elapsedMs);
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs > MAX_ELAPSED_MS) {
    return { ok: false, error: 'elapsedMs 需要在 0–1800000' };
  }
  let bpm = null;
  if (o.bpm !== null && o.bpm !== undefined) {
    bpm = Number(o.bpm);
    if (!Number.isFinite(bpm)) return { ok: false, error: 'bpm 需要数字或 null' };
  }
  if (quality === 'good') {
    if (bpm === null) return { ok: false, error: 'quality=good 但 bpm 是 null' };
    if (bpm < BPM_MIN || bpm > BPM_MAX) return { ok: false, error: 'bpm 超出 ' + BPM_MIN + '–' + BPM_MAX };
  } else if (bpm !== null) {
    return { ok: false, error: 'quality 不是 good 时 bpm 必须是 null' };
  }
  const msg = {
    type: 'pulse',
    sessionId,
    bpm: bpm === null ? null : Math.round(bpm),
    quality,
    elapsedMs: Math.round(elapsedMs),
    done: o.done === true,
    at: new Date().toISOString(),
  };
  if (typeof o.fw === 'string') msg.fw = o.fw.slice(0, 40);
  // 设备自己声明"这是模拟数据"（回放/自测时用），避免把假信号记成实测。
  if (o.sim === true) msg.sim = true;
  if (Number.isFinite(Number(o.seq))) msg.seq = Number(o.seq);
  return { ok: true, msg };
}

// 把一条消息并入状态。新 sessionId 自动开新会话，旧会话的 live 被替换。
export function applyLine(state, msg) {
  if (!state.live || state.live.sessionId !== msg.sessionId) {
    state.live = Object.assign({}, msg, { startedAt: msg.at, done: false });
  } else {
    const prev = state.live;
    state.live = Object.assign({}, prev, msg, { done: prev.done || msg.done, startedAt: prev.startedAt });
  }
  state.lastLineAt = msg.at;
  state.lines = (state.lines || 0) + 1;
  if (msg.sessionId) state.sessions = state.sessions || {};
  state.sessions[msg.sessionId] = Object.assign({}, state.sessions[msg.sessionId] || {}, {
    lastQuality: msg.quality, lastBpm: msg.bpm, lastElapsedMs: msg.elapsedMs, done: state.live.done, lastLineAt: msg.at,
    sim: !!state.live.sim,
  });
  return state;
}

// 能不能保存：必须有 good 读数且 bpm 在范围内。
export function saveBlocker(live) {
  if (!live) return '还没有读数';
  if (live.quality !== 'good') return '当前是' + (QUALITY_CN[live.quality] || live.quality) + '，不能保存';
  if (!(live.bpm >= BPM_MIN && live.bpm <= BPM_MAX)) return '心率不在 40–200，不能保存';
  return null;
}

export function localIso(d) {
  const pad = (n) => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const oh = pad(Math.floor(Math.abs(off) / 60));
  const om = pad(Math.abs(off) % 60);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + sign + oh + ':' + om;
}

// 一次会话 → 一条时间线事件。sim=true 时明确标成模拟数据，不冒充设备测量。
export function eventFromPulse(live, { sim = false, now = new Date() } = {}) {
  const durationSeconds = Math.max(1, Math.round((live.elapsedMs || 0) / 1000));
  const at = localIso(now);
  const date = at.slice(0, 10);
  return {
    id: 'evt_pulse_' + live.sessionId,
    externalId: 'pulse:' + live.sessionId,
    at,
    kind: 'hr',
    sourceId: sim ? 'esp32-finger-pulse-sim' : 'esp32-finger-pulse-prototype',
    confidence: sim ? 'simulated' : 'measured',
    value: Object.assign({
      bpm: live.bpm,
      unit: 'bpm',
      durationSeconds,
      quality: live.quality,
      protocol: PULSE_PROTOCOL,
    }, sim ? { sim: true } : {}),
    note: sim ? '模拟数据，非真实测量' : '手指脉搏原型，估算值',
    __date: date,
  };
}

// ── 紧张判据（阶段总结 §7.1）：30 秒滑动均值 > 基线 + 25bpm，持续 60 秒才算；60 分钟内不重复 ──
// 时间一律用「设备时间」（报文里的 elapsedMs，单位毫秒），不用墙钟：
// 这样回放一份文件时不用真的等 30 秒，加速/暂停/丢包都不影响判据。
// 演示友好的快档：12 秒基线 + 8 秒窗口 + 持续 8 秒（急升 ≥35bpm 时 5 秒就够）≈ 20 秒出卡。
// 心率三档：只做「正常 / 过高 / 过低」的状态提示，不评价生活、不劝人。
// 阈值只能来自 config.json 的 hr.lowBelow / hr.highAbove，缺了直接抛（不让默认值悄悄生效）。
export const HR_LEVEL_CN = { normal: '正常', high: '过高', low: '过低' };
export function hrLevel(bpm, cfg = {}) {
  if (bpm == null || !Number.isFinite(Number(bpm))) return null;
  const low = cfg && cfg.hr && cfg.hr.lowBelow;
  const high = cfg && cfg.hr && cfg.hr.highAbove;
  if (typeof low !== 'number' || typeof high !== 'number') {
    throw new TypeError('config.hr.lowBelow / config.hr.highAbove 缺失（阈值只能来自 config.json）');
  }
  const v = Number(bpm);
  if (v < low) return 'low';
  if (v > high) return 'high';
  return 'normal';
}
export function hrLine(level, bpm, cfg = {}) {
  const low = (cfg && cfg.hr && cfg.hr.lowBelow) || 60;
  const high = (cfg && cfg.hr && cfg.hr.highAbove) || 100;
  if (level === 'normal') return '心率 ' + bpm + '，在正常范围（' + low + '–' + high + '）。';
  if (level === 'high') return '心率 ' + bpm + '，偏高（>' + high + '），心跳有点快。';
  if (level === 'low') return '心率 ' + bpm + '，偏低（<' + low + '），慢慢来。';
  return '把手指放上去，我开始数。';
}

export const TENSION = {
  windowMs: 8 * 1000,
  minSamples: 4,
  deltaBpm: 25,
  fastDeltaBpm: 35,
  sustainMs: 8 * 1000,
  fastSustainMs: 5 * 1000,
  cooldownMs: 10 * 60 * 1000,
  baselineMs: 12 * 1000,
  seriesCap: 2400,
};

export function pushSeries(series, point, cap = TENSION.seriesCap) {
  series.push(point);
  while (series.length > cap) series.shift();
  return series;
}

// 会话基线：会话开头 baselineMs 内的 good 读数中位数；不足 3 条返回 null（没基线就不判紧张）
export function sessionBaseline(series, startedAtMs, windowMs = TENSION.baselineMs) {
  const start = Number(startedAtMs) || 0;
  const pts = (series || []).filter((p) => p && p.quality === "good" && p.bpm != null && p.t >= start && p.t <= start + windowMs);
  if (pts.length < 3) return null;
  const xs = pts.map((p) => p.bpm).sort((a, b) => a - b);
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : Math.round((xs[mid - 1] + xs[mid]) / 2);
}

// 只回答「窗口内是不是偏高」，持续多久由调用方按 tensionSince 记（同样用设备时间）
export function tensionFromSeries(series, baselineBpm, nowMs, opts = {}) {
  const cfg = Object.assign({}, TENSION, opts);
  const pts = (series || []).filter((p) => p && p.quality === "good" && p.bpm != null && p.t > nowMs - cfg.windowMs && p.t <= nowMs);
  if (!baselineBpm) return { active: false, reason: "还没有基线", mean: null, baseline: null, delta: null, samples: pts.length };
  if (pts.length < cfg.minSamples) return { active: false, reason: "窗口内读数不足", mean: null, baseline: baselineBpm, delta: null, samples: pts.length };
  const mean = Math.round(pts.reduce((s, p) => s + p.bpm, 0) / pts.length);
  const delta = mean - baselineBpm;
  return { active: delta > cfg.deltaBpm, mean, baseline: baselineBpm, delta, samples: pts.length };
}

// 基线兜底：会话开头没攒够 good 读数时，用最早的若干条 good 读数取中位数（标明来源 early）
export function firstGoodBaseline(series, n = 8) {
  const pts = (series || []).filter((p) => p && p.quality === "good" && p.bpm != null).slice(0, n);
  if (pts.length < 4) return null;
  const xs = pts.map((p) => p.bpm).sort((a, b) => a - b);
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : Math.round((xs[mid - 1] + xs[mid]) / 2);
}

export const TENSION_RULE = "窗口均值 > 基线 + 25bpm，持续 8 秒（急升 ≥35bpm 时 5 秒）";

// 回溯这段偏高的起点：从最后一个 good 点往前扫，直到窗口判定不再偏高。
function onsetOfTension(series, baselineBpm, cfg, limit = 900) {
  const pts = (series || []).filter((p) => p && p.quality === "good" && p.bpm != null);
  let i = pts.length - 1;
  let steps = 0;
  let first = null;
  while (i >= 0 && steps < limit) {
    if (!tensionFromSeries(pts, baselineBpm, pts[i].t, cfg).active) break;
    first = pts[i].t;
    i--;
    steps++;
  }
  return first;
}

// 一次算完一个判定：基线、窗口均值、已持续多久、够不够推。
// nowMs 与 prevSince 都是「设备时间」（elapsedMs），所以回放/加速也能立刻判完。
export function judgeTension(series, nowMs, prevSince = null, opts = {}) {
  const cfg = Object.assign({}, TENSION, opts);
  const now = Number(nowMs) || 0;
  const warming = now < cfg.baselineMs;
  let baseline = sessionBaseline(series, 0, cfg.baselineMs);
  let baselineSource = baseline == null ? null : "session";
  if (baseline == null) {
    baseline = firstGoodBaseline(series);
    baselineSource = baseline == null ? null : "early";
  }
  if (baseline == null) {
    return { warming, active: false, reason: warming ? "会话刚开始，先攒基线" : "还没有基线", mean: null, baseline: null, delta: null, samples: 0, since: null, sustainedSeconds: 0, needSeconds: Math.round(cfg.sustainMs / 1000), shouldPushCandidate: false, baselineSource: null, rule: TENSION_RULE };
  }
  const t = tensionFromSeries(series, baseline, now, cfg);
  const fast = t.delta != null && t.delta >= cfg.fastDeltaBpm;
  const needMs = fast ? cfg.fastSustainMs : cfg.sustainMs;
  // 第一次判到偏高时，从序列里回溯「这段偏高是从哪一刻开始的」：
  // 这样整份文件一次性灌进来（没有逐秒轮询）也能算出持续了多久。
  let since = null;
  if (t.active) since = prevSince == null ? (onsetOfTension(series, baseline, cfg) ?? now) : Number(prevSince);
  const sustainedSeconds = since == null ? 0 : Math.max(0, Math.round((now - since) / 1000));
  const enough = since != null && now - since >= needMs;
  return {
    warming, active: !!t.active, reason: t.reason || null, mean: t.mean, baseline, delta: t.delta, samples: t.samples,
    since, sustainedSeconds, needSeconds: Math.round(needMs / 1000), fast,
    shouldPushCandidate: !!(t.active && enough), baselineSource, rule: TENSION_RULE,
  };
}
