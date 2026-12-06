// live/server.mjs —— 当天时间轴页面 + 写回文件。零依赖。
// 用法: node live/server.mjs [--port 8899]
// 数据: live/data/<YYYY-MM-DD>/{events.jsonl, notes.md, views.json}
import { createServer } from 'node:http';
import { readFile, writeFile, readdir, mkdir, appendFile, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { links, insights, describe, metrics, daySummary, eventCards } from './derive.mjs';
import * as bl from './baseline.mjs';
import { importContent } from './import-core.mjs';
import { readOrientation, setPurposes, setPurpose, PURPOSE_MAP, PURPOSE_TEMPLATE, PURPOSE_EXAMPLE } from './lib/orientation.mjs';
import { runRows, findAll } from './lib/discover.mjs';
import { buildFeed } from './lib/mfeed.mjs';
import { PROVIDERS as PUSH_PROVIDERS, normalizePushCfg, sendPush } from './lib/push.mjs';
import * as ep from './lib/episodes.mjs';
import * as hb from './lib/habits.mjs';
import { detectBrowsers, recommendedBrowser, openCommand } from './lib/browsers.mjs';
import { parseGoogleFitCsv } from './tools/gfit.mjs';
import { parseLine, applyLine, saveBlocker, eventFromPulse, pushSeries, judgeTension, TENSION, TENSION_RULE, QUALITY_CN, SERIAL, BPM_MIN, BPM_MAX, STALE_MS, hrLevel, hrLine, HR_LEVEL_CN } from './lib/pulse.mjs';
import { systemPrompt, parseReply, planLocal, callLLM, llmConfig, digestOf, briefOf, memoryMerge, cardThreadLine, failureSay } from './lib/agent.mjs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';

const RULE_CN = { R1: '吃完去动', R2: '动完吃饭', R3: '醒了就动', R4: '深夜手机后说话', R5: '话跟着事', R6: '心情记在事后', R7: '睡前刷手机' };

const here = dirname(fileURLToPath(import.meta.url));
const DATA = process.env.YJWW_DATA_DIR || join(here, 'data');
const cfg = JSON.parse(await readFile(join(here, 'config.json'), 'utf8'));
const PORT = Number((process.argv[process.argv.indexOf('--port') + 1]) || process.env.YJWW_LIVE_PORT || 8899);
// 监听地址：默认放开到 0.0.0.0 是给手机端用的；非本机请求只放行手机端那几条路由（下面有闸）。
const HOST = process.env.YJWW_HOST || '0.0.0.0';
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const isLocalReq = (req) => LOOPBACK.has(String((req.socket && req.socket.remoteAddress) || ''));

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

// 手指心率：串口由浏览器（Web Serial）或 PowerShell 桥读，这里只接"行"。
const pulse = { live: null, lastLineAt: null, lines: 0, badLines: 0, sessions: {}, simSessions: new Set(), mockTimer: null, errors: [], series: [], seriesSessionId: null, tensionSince: null, lastTensionPush: 0 };
// 记一个序列点。t 是设备时间（报文里的 elapsedMs），不是墙钟——判据因此可以在回放时加速跑。
function notePulse() {
  if (!pulse.live) return;
  if (pulse.seriesSessionId && pulse.seriesSessionId !== pulse.live.sessionId) { pulse.series = []; pulse.tensionSince = null; }
  pulse.seriesSessionId = pulse.live.sessionId;
  if (pulse.live.bpm != null) pushSeries(pulse.series, { t: Number(pulse.live.elapsedMs) || 0, bpm: pulse.live.bpm, quality: pulse.live.quality });
}
function pulseActive() {
  if (!pulse.lastLineAt) return false;
  return Date.now() - Date.parse(pulse.lastLineAt) < STALE_MS;
}
function pulseState() {
  const lv = pulse.live && pulse.live.bpm != null ? hrLevel(pulse.live.bpm, cfg) : null;
  return {
    ok: true,
    level: lv,
    levelCn: lv ? HR_LEVEL_CN[lv] : null,
    line: pulse.live ? hrLine(lv, pulse.live.bpm, cfg) : hrLine(null, null, cfg),
    hr: cfg.hr,
    connected: pulseActive(),
    port: pulse.port || null,
    baud: SERIAL.baudRate,
    live: pulse.live ? {
      sessionId: pulse.live.sessionId, bpm: pulse.live.bpm, quality: pulse.live.quality,
      qualityCn: QUALITY_CN[pulse.live.quality] || pulse.live.quality,
      elapsedMs: pulse.live.elapsedMs, done: !!pulse.live.done, at: pulse.live.at,
      sim: !!(pulse.live.sim || pulse.simSessions.has(pulse.live.sessionId)),
    } : null,
    lastLineAt: pulse.lastLineAt,
    staleMs: pulse.lastLineAt ? Date.now() - Date.parse(pulse.lastLineAt) : null,
    lines: pulse.lines, badLines: pulse.badLines, errors: pulse.errors.slice(-5),
    bpmRange: [BPM_MIN, BPM_MAX],
    saveBlocker: pulse.live ? saveBlocker(pulse.live) : '还没有读数',
    protocol: 'pulse-v1',
  };
}

async function listDays() {
  if (!existsSync(DATA)) return [];
  const names = (await readdir(DATA)).filter(isDate).sort();
  const out = [];
  for (const date of names) {
    const ev = await readEvents(date);
    out.push({ date, count: ev.length, metrics: daySummary(ev) });
  }
  return out;
}

async function readEvents(date) {
  const f = join(DATA, date, 'events.jsonl');
  if (!existsSync(f)) return [];
  const text = await readFile(f, 'utf8');
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch {}
  }
  return rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

// 某天之前最近 N 天的「四个指标」，以及各条联系规则在这段时间的命中率。
async function history(date, n) {
  const names = (existsSync(DATA) ? await readdir(DATA) : []).filter(isDate).filter((d) => d < date).sort().slice(-(n || 30));
  const feats = [];
  const ruleDays = {};
  for (const d of names) {
    const ev = await readEvents(d);
    feats.push({ date: d, features: bl.features(ev) });
    const seen = new Set();
    for (const l of links(ev)) if (l.rule) seen.add(l.rule);
    for (const r of seen) ruleDays[r] = (ruleDays[r] || 0) + 1;
  }
  const support = {};
  for (const k of Object.keys(RULE_CN)) support[k] = { name: RULE_CN[k], days: ruleDays[k] || 0, ratio: names.length ? Math.round((ruleDays[k] || 0) / names.length * 100) / 100 : 0 };
  return { days: feats, support, scanned: names.length };
}

async function readJson(f, dflt) {
  if (!existsSync(f)) return dflt;
  try { return JSON.parse(await readFile(f, 'utf8')); } catch { return dflt; }
}

function send(res, code, type, body) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}
const json = (res, code, obj) => send(res, code, 'application/json; charset=utf-8', JSON.stringify(obj));

async function readBody(req, limit) {
  let size = 0;
  const max = limit || 65536;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > max) throw new Error('too large');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}


const sourceLabel = (e) => ({measured:'设备测的',reported:'你说的',estimated:'从截图读的',simulated:'模拟数据'}[e.confidence] || '来源未标明');
async function allEvents(days) { return (await Promise.all(days.map(d => readEvents(d.date)))).flat(); }
function localToday() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); }
function rangeData(events, days, date, range) {
  const n = {today:1,'3d':3,'7d':7,'30d':30}[range];
  const start = new Date(date + 'T00:00:00Z'); start.setUTCDate(start.getUTCDate() - n + 1);
  const first = start.toISOString().slice(0,10);
  const selected = events.filter(e => String(e.at).slice(0,10) >= first && String(e.at).slice(0,10) <= date);
  const rows = runRows(selected), paces = rows.map(r => r.paceSecPerKm);
  const sleeps = selected.filter(e => e.kind === 'sleep').map(e => Number(e.value?.minutes || 0)/60);
  return {range, daysInRange:n, rangeDays:days.filter(d => d.date >= first && d.date <= date).map(({date,count}) => ({date,count})),
    rangeEvents:selected.map(e => ({...e,text:describe(e),sourceLabel:sourceLabel(e)})),
    aggregate:{runs:rows.length,avgPaceSecPerKm:paces.length ? Math.round(paces.reduce((a,b)=>a+b,0)/paces.length):null,
      minPaceSecPerKm:paces.length?Math.min(...paces):null,maxPaceSecPerKm:paces.length?Math.max(...paces):null,
      sleepHoursAvg:sleeps.length?sleeps.reduce((a,b)=>a+b,0)/sleeps.length:null,mealCount:selected.filter(e=>e.kind==='meal').length}};
}

// 近 30 天各类记录的条数：让「使用习惯」也能参与权重
async function usageStats() {
  const out = { total: 0, exercise: 0, sleep: 0, diet: 0, mood: 0 };
  if (!existsSync(DATA)) return out;
  const since = new Date(Date.parse(localToday() + 'T00:00:00Z') - 30 * 864e5).toISOString().slice(0, 10);
  const names = (await readdir(DATA)).filter((d) => isDate(d) && d >= since).sort();
  const map = { activity: 'exercise', sleep: 'sleep', meal: 'diet', mood: 'mood' };
  for (const date of names) {
    for (const e of await readEvents(date)) {
      const k = map[e.kind];
      if (!k) continue;
      out[k] += 1; out.total += 1;
    }
  }
  return out;
}

async function findExternalId(externalId) {
  for (const d of await listDays()) {
    for (const e of await readEvents(d.date)) if (e.externalId === externalId) return e;
  }
  return null;
}

async function appendEvent(ev) {
  const date = ev.__date || String(ev.at || '').slice(0, 10);
  const out = Object.assign({}, ev); delete out.__date;
  const dir = join(DATA, date);
  await mkdir(dir, { recursive: true });
  await appendFile(join(dir, 'events.jsonl'), JSON.stringify(out) + '\n', 'utf8');
  return { date, event: out };
}

function startMock(scenario) {
  if (pulse.mockTimer) clearInterval(pulse.mockTimer);
  const sid = 's-sim-' + Date.now().toString(36);
  pulse.simSessions.add(sid);
  const plan = [];
  // tension：12 秒静息（68-72）打底，之后逐步抬高到 112 左右，设备时间跑到 40 秒；墙钟约 10 秒跑完。
  const n = scenario === 'tension' ? 40 : scenario === 'low' ? 16 : 12;
  for (let i = 0; i < n; i++) {
    if (scenario === 'nosignal') plan.push({ bpm: null, quality: 'no_signal' });
    else if (scenario === 'poor') plan.push({ bpm: null, quality: i < 3 ? 'poor' : 'no_signal' });
    else if (scenario === 'low') plan.push({ bpm: 46 + (i % 5), quality: 'good' });
    else if (scenario === 'tension') {
      const bpm = i < 12 ? 68 + ((i * 3) % 5) : Math.min(112, 70 + (i - 11) * 4);
      plan.push({ bpm, quality: 'good' });
    } else plan.push(i < 2 ? { bpm: null, quality: 'poor' } : { bpm: 70 + ((i * 7) % 6), quality: 'good' });
  }
  let i = 0;
  pulse.mockTimer = setInterval(() => {
    if (i >= plan.length) { clearInterval(pulse.mockTimer); pulse.mockTimer = null; return; }
    const step = plan[i];
    const msg = {
      type: 'pulse', sessionId: sid, bpm: step.bpm, quality: step.quality,
      elapsedMs: (i + 1) * 1000, done: i === plan.length - 1, at: new Date().toISOString(),
    };
    applyLine(pulse, msg);
    notePulse();
    pushPulseOut();
    pulse.lastLineAt = new Date().toISOString();
    pulse.lines += 0; // applyLine 已计数
    i++;
  }, 250);
  pulse.mockTimer.unref && pulse.mockTimer.unref();
  return sid;
}

// ── 手机端（实验模式）：token 只给本机，手机用 4 位配对码换一次；SSE 推心率/卡片/落盘 ──
const LAN_TOKEN = process.env.YJWW_TOKEN || randomBytes(9).toString('hex');
let pairCode = null;
let pairExpires = 0;
function freshPairCode() {
  pairCode = String(1000 + Math.floor(Math.random() * 9000));
  pairExpires = Date.now() + 10 * 60 * 1000;
  return { code: pairCode, expiresAt: pairExpires };
}
function lanIps() {
  const out = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}
function tokenOk(req, url) {
  const t = url.searchParams.get('k') || req.headers['x-jw-token'];
  return typeof t === 'string' && t.length > 0 && t === LAN_TOKEN;
}
const sseClients = new Set();
function sseWrite(stream, type, data) {
  try { stream.write('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n'); } catch {}
}
function broadcast(type, data) { for (const c of sseClients) sseWrite(c, type, data); }
function tensionCardText(t) {
  return '心跳这几秒均值 ' + t.mean + '，比基线 ' + t.baseline + ' 高了 ' + t.delta + '，已经 ' + t.sustainedSeconds + ' 秒了。在赶什么？';
}
// 判一次紧张 + 冷却，顺带把「该推卡」记账做掉 —— 轮询与推流共用这一处，免得两套口径。
function tensionNow() {
  const nowMs = pulse.live ? (Number(pulse.live.elapsedMs) || 0) : 0;
  const t = judgeTension(pulse.series, nowMs, pulse.tensionSince);
  pulse.tensionSince = t.since;
  const cooled = Date.now() - pulse.lastTensionPush >= TENSION.cooldownMs;
  const shouldPush = !!(t.shouldPushCandidate && cooled);
  if (shouldPush) pulse.lastTensionPush = Date.now();
  return { tension: t, shouldPush };
}
function pushPulseOut() {
  const tn = tensionNow();
  broadcast('pulse', { state: pulseState(), tension: tn.tension, shouldPush: tn.shouldPush });
  if (tn.shouldPush) {
    broadcast('card', { id: 'tension:hr', kind: 'tension', body: tensionCardText(tn.tension), at: new Date().toISOString() });
    void remotePush({ title: '见微 · 心率偏高', body: tensionCardText(tn.tension), priority: 'high', tags: 'heart' });
  }
  return tn;
}

// ── 远程推送：手机在不在同一个 Wi-Fi 都能收到（ntfy / PushPlus / Bark / 自定义 webhook）──
const PUSH_FILE = join(DATA, '_push.json');
async function pushSaved() {
  try { return normalizePushCfg(JSON.parse(await readFile(PUSH_FILE, 'utf8'))); }
  catch (e) { return normalizePushCfg({ provider: 'ntfy' }); }
}
async function pushSave(obj) {
  const c = normalizePushCfg(obj);
  await mkdir(DATA, { recursive: true });
  await writeFile(PUSH_FILE, JSON.stringify(c, null, 2), 'utf8');
  return c;
}
// 推送失败不打扰主流程：只记在内存里，页面上能看到最近一次的结果。
const pushLog = { at: null, ok: null, detail: '' };
async function remotePush(msg) {
  try {
    const c = await pushSaved();
    if (!c.enabled || !c.ready) return { ok: false, skipped: true };
    const r = await sendPush(c, msg);
    pushLog.at = new Date().toISOString(); pushLog.ok = true; pushLog.detail = c.provider + ' · ' + r.ms + 'ms';
    return r;
  } catch (e) {
    pushLog.at = new Date().toISOString(); pushLog.ok = false; pushLog.detail = String(e && e.message || e).slice(0, 160);
    return { ok: false, error: pushLog.detail };
  }
}

// ── 见微的内核：线程、记忆、卡片状态，都在 data/_agent/state.json 里 ──
const AGENT = join(DATA, '_agent');
const LLM_FILE = join(AGENT, 'llm.json');
// 设置页里自己配的那份（有就是 custom，没有就是 DSH 默认）
async function llmSaved() {
  try {
    const j = JSON.parse(await readFile(LLM_FILE, 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch (e) { return {}; }
}
async function llmSave(obj) {
  await mkdir(AGENT, { recursive: true });
  if (!obj) { try { await unlink(LLM_FILE); } catch (e) {} return {}; }
  await writeFile(LLM_FILE, JSON.stringify(obj, null, 2), 'utf8');
  return obj;
}
const AGENT_STATE = join(AGENT, 'state.json');
const AGENT_DAYS = join(AGENT, 'days');
function addDaysIso(iso, k) { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); }
// 每天一份日结：从原始行现算，写盘只做缓存（文件内容一样就不动）
async function ensureDigest(date) {
  const evs = await readEvents(date);
  if (!evs.length) return null;
  const dg = digestOf(date, evs);
  const txt = JSON.stringify(dg);
  const f = join(AGENT_DAYS, date + '.json');
  if (!existsSync(f) || (await readFile(f, 'utf8')) !== txt) {
    await mkdir(AGENT_DAYS, { recursive: true });
    await writeFile(f, txt, 'utf8');
  }
  return dg;
}
async function patternsBrief(today, n) {
  const all = await listDays();
  const days = all.filter((d) => d.date <= today).slice(-(n || 14));
  const flat = await allEvents(days);
  const by = {};
  for (const e of flat) { const dd = String(e.at).slice(0, 10); (by[dd] = by[dd] || []).push(e); }
  const profiles = Object.keys(by).sort().map((dd) => hb.dayProfile(dd, by[dd]));
  return hb.habitsLine(hb.findHabits(profiles), 5);
}

async function recentBrief(today, n) {
  const k = n || 7, out = [];
  for (let i = k - 1; i >= 0; i--) out.push(await ensureDigest(addDaysIso(today, -i)));
  return briefOf(out, k);
}
async function agentState() {
  const st = await readJson(AGENT_STATE, null);
  return st || { threads: {}, memory: [], cards: [], dismissed: [] };
}
async function saveAgentState(st) {
  await mkdir(AGENT, { recursive: true });
  await writeFile(AGENT_STATE, JSON.stringify(st, null, 2), 'utf8');
}
function evText(e) {
  const v = (e && e.value) || {};
  return v.name || v.text || v.label || (Array.isArray(v.items) ? v.items.join('、') : '') || (e && e.kind) || '';
}
function hhmmNow() { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }

async function runTool(st, tool, args, ctx) {
  const a = args || {};
  try {
    if (tool === 'query_timeline') {
      const q = String(a.q || '').trim();
      let from = isDate(a.from) ? a.from : null, to = isDate(a.to) ? a.to : null;
      if (!from && !to) { const d = isDate(a.date) ? a.date : ctx.date; from = d; to = d; }
      if (!from) from = to;
      if (!to) to = from;
      if (from > to) { const t = from; from = to; to = t; }
      const all = await listDays();
      const days = all.filter((x) => x.date >= from && x.date <= to);
      const evs = (await Promise.all(days.map((x) => readEvents(x.date)))).flat();
      const span = from === to ? from : (from + '~' + to);
      if (!evs.length) return { ok: true, detail: span + ' 没有记录' };
      const KIND_CN = { sleep: '睡', meal: '吃', activity: '动', utterance: '说', mood: '心情', 'app-usage': '屏幕', hr: '心率' };
      const hit = q ? evs.filter((e) => (evText(e) + ' ' + e.kind + ' ' + (KIND_CN[e.kind] || '')).indexOf(q) >= 0) : evs;
      const detail = span + ' 共 ' + evs.length + ' 条' + (q ? ('，含「' + q + '」的 ' + hit.length + ' 条') : '') + '：'
        + hit.slice(-10).map((e) => String(e.at).slice(5, 10) + ' ' + hhmmOf(e.at) + ' ' + evText(e)).join('；');
      return { ok: true, detail: detail.slice(0, 600) };
    }
    if (tool === 'query_patterns') {
      const all = await listDays();
      const flat = await allEvents(all);
      const by = {};
      for (const e of flat) { const dd = String(e.at).slice(0, 10); (by[dd] = by[dd] || []).push(e); }
      const profiles = Object.keys(by).sort().slice(-30).map((dd) => hb.dayProfile(dd, by[dd]));
      const h = hb.findHabits(profiles);
      const todayEvs = await readEvents(ctx.date);
      const eps = ep.episodes(todayEvs).filter((x) => !x.single);
      let detail = hb.habitsLine(h, 6);
      if (eps.length) detail += ' 今天分成 ' + eps.length + ' 段：' + eps.slice(0, 4).map((x) => ep.hmOf(x.start) + '-' + ep.hmOf(x.end) + ' ' + x.themeName + '（' + x.n + ' 条）').join('；');
      return { ok: true, detail: detail.slice(0, 900) };
    }
    if (tool === 'pull_cards') {
      const d = isDate(a.date) ? a.date : ctx.date;
      const evs = await readEvents(d);
      st.pull = { date: d, at: new Date().toISOString() };
      // 用户又让她把某天调出来 → 那天之前被收起来的卡重新出现
      const back = new Set(evs.map((x) => 'ev:' + x.id));
      st.dismissed = (st.dismissed || []).filter((id) => !back.has(id));
      return { ok: true, detail: '把 ' + d + ' 的 ' + evs.length + ' 条摆到右边了', reload: d };
    }
    if (tool === 'create_card') {
      const card = {
        id: 'ai:' + Date.now().toString(36),
        title: String(a.title || '一张新卡').slice(0, 40),
        body: String(a.body || '').slice(0, 400),
        kind: (a.kind === 'infer' ? 'infer' : 'fact'),
        at: new Date().toISOString()
      };
      st.cards.unshift(card);
      st.cards = st.cards.slice(0, 20);
      void remotePush({ title: '见微 · ' + card.title, body: card.body, tags: card.kind === 'infer' ? 'mag' : 'card' });
      return { ok: true, detail: '推了一张：' + card.title, cardsChanged: true };
    }
    if (tool === 'dismiss_card') {
      const id = String(a.id || '');
      if (!id) return { ok: false, detail: '要知道收哪张卡' };
      st.dismissed = st.dismissed.concat([id]).slice(-200);
      return { ok: true, detail: '收起来了：' + id, cardsChanged: true };
    }
    if (tool === 'record_event') {
      const kind = ['activity', 'meal', 'mood', 'utterance', 'sleep'].indexOf(a.kind) >= 0 ? a.kind : 'activity';
      const text = String(a.text || '').trim();
      if (!text) return { ok: false, detail: '要记什么？' };
      const time = /^\d{2}:\d{2}$/.test(String(a.at || '')) ? String(a.at) : hhmmNow();
      const date = isDate(a.date) ? a.date : ctx.date;
      const v = kind === 'utterance' ? { text: text }
        : kind === 'meal' ? { items: text.split(/[、,，]/).filter(Boolean) }
        : kind === 'mood' ? { score: 5, label: text.slice(0, 8), text: text }
        : { name: text, minutes: 0 };
      const ev = {
        id: 'evt_' + date.replace(/-/g, '') + '_ai' + Date.now().toString(36),
        externalId: 'agent:' + Date.now(),
        at: date + 'T' + time + ':00+08:00',
        kind: kind, value: v, sourceId: 'agent', confidence: 'reported', note: '对话里记的'
      };
      const dir = join(DATA, date);
      await mkdir(dir, { recursive: true });
      await appendFile(join(dir, 'events.jsonl'), JSON.stringify(ev) + '\n', 'utf8');
      return { ok: true, detail: '记到 ' + date + ' ' + time, reload: date };
    }
    if (tool === 'memory_note') {
      const t = String(a.text || '').trim();
      if (!t) return { ok: false, detail: '记什么偏好？' };
      st.memory = memoryMerge(st.memory, t, 40);
      return { ok: true, detail: '记住了' };
    }
    return { ok: false, detail: '没有这个工具：' + tool };
  } catch (e) {
    return { ok: false, detail: String(e && e.message || e) };
  }
}
function hhmmOf(at) { const m = String(at || '').match(/T(\d{2}:\d{2})/); return m ? m[1] : ''; }

async function agentAsk(thread, text, date, cardId) {
  const st = await agentState();
  const today = isDate(date) ? date : localToday();
  const evs = await readEvents(today);
  const ori = await readOrientation(DATA);
  const ctx = {
    today: today,
    date: today,
    now: new Date().toISOString(),
    hhmm: hhmmNow(),
    purpose: (ori && ori.text) || '',
    patterns: await patternsBrief(today).catch(() => ''),
    where: thread === 'bar' ? '生活线下面的对话栏（用户在这儿说的话是命令或闲聊）' : ('卡片里的输入框，卡片 id ' + (cardId || '')),
    topic: thread === 'bar' ? '整体：今天怎么过' : ('这张卡：' + (cardId || '')),
    card: null,
    cardId: cardId || '',
    cardsBrief: (st.cards || []).slice(0, 6).map((c) => c.id + '「' + c.title + '」').join('；'),
    cardThread: cardId ? cardThreadLine(st.threads['card:' + cardId] || [], 3) : '',
    memory: (st.memory || []).slice(-10),
    recent: await recentBrief(today).catch(() => ''),
    daySummary: evs.slice(0, 10).map((e) => hhmmOf(e.at) + ' ' + evText(e)).join('；')
  };
  if (cardId) {
    const cd = (st.cards || []).find((c) => c.id === cardId);
    if (cd) ctx.card = { title: cd.title, body: cd.body };
    // 时间轴上的记录卡：ev:<eventId> —— 从当天的原始行里把她那张卡的内容取回来
    if (!ctx.card && cardId.indexOf('ev:') === 0) {
      const e = evs.find((x) => x.id === cardId.slice(3));
      if (e) ctx.card = { title: evText(e) || cardId, body: '时间 ' + hhmmOf(e.at) + '，类型 ' + e.kind + '，来源 ' + (e.confidence || '来源未标明') };
    }
    // 发现卡：d:D1/D2/D3 —— 她自己算出来的那张，别让它只剩一个 id
    if (!ctx.card && cardId.indexOf('d:') === 0) {
      const disc = findAll(runRows(await allEvents(await listDays())), cfg, localToday());
      const hit = (disc.items || []).map((x) => ({ id: x.id, text: x.text }))
        .concat((disc.insufficient || []).map((x) => ({ id: x.id, text: x.text })))
        .find((x) => 'd:' + x.id === cardId);
      if (hit) ctx.card = { title: hit.id, body: hit.text };
    }
    if (!ctx.card) ctx.card = { title: cardId, body: '' };
  }
  const cfgL = llmConfig(process.env, await llmSaved());
  let plan = null, mode = 'local', err = null;
  if (cfgL.ready) {
    const hist = (st.threads[thread] || []).slice(-6).map((m) => ({ role: m.role, content: m.text }));
    const r = await callLLM({ key: cfgL.key, base: cfgL.base, model: cfgL.model,
      messages: [{ role: 'system', content: systemPrompt(ctx) }].concat(hist).concat([{ role: 'user', content: text }]) });
    if (r.text) { plan = parseReply(r.text); mode = plan ? 'llm' : 'local'; }
    if (r.error) err = r.error;
  }
  if (!plan) { plan = planLocal(text, ctx); if (mode !== 'llm') mode = cfgL.ready ? 'local-fallback' : 'local'; }
  const results = [];
  for (const a of plan.actions) results.push(Object.assign({ tool: a.tool }, await runTool(st, a.tool, a.args, ctx)));
  // 工具动过盘就把今天的日结重算一遍（她下一句话要看到刚记的那条）
  await ensureDigest(today).catch(() => {});
  let say = plan.say || '';
  const bad = results.filter((x) => !x.ok);
  // 只查不改的时候：把工具结果喂回去让她真答一句（不然她会说「我查一下」就没了）
  const readOnly = results.length > 0 && results.every((x) => x.ok && (x.tool === 'query_timeline' || x.tool === 'pull_cards'));
  if (cfgL.ready && !bad.length && readOnly && results.some((x) => x.tool === 'query_timeline')) {
    const facts = results.filter((x) => x.tool === 'query_timeline').map((x) => x.detail).join('\n').slice(0, 1200);
    const r3 = await callLLM({ key: cfgL.key, base: cfgL.base, model: cfgL.model, timeoutMs: 15000,
      messages: [
        { role: 'system', content: systemPrompt(ctx) + '\n\n【工具已经返回，下面这些可以直接用】\n' + facts },
        { role: 'user', content: String(text).slice(0, 200) + '\n（已经查过了，直接用上面的数据一到两句回答我，不要再调工具，不要复述全部条目。）' }
      ] });
    const p3 = r3.text ? parseReply(r3.text) : null;
    if (p3 && p3.say) { say = p3.say; mode = mode + '+read'; }
  }
  if (bad.length) {
    const tip = bad.map((x) => x.tool + '：' + (x.detail || '没成')).join('；');
    if (cfgL.ready) {
      const r2 = await callLLM({ key: cfgL.key, base: cfgL.base, model: cfgL.model, timeoutMs: 15000,
        messages: [
          { role: 'system', content: '你是见微。说话用中文口语，一到两句，不客套不劝人。只输出一个 JSON 对象 {"say":"..."}。' },
          { role: 'user', content: '用户刚说：' + String(text).slice(0, 200) + '。你要做的事没成功：' + tip + '。用一句人话说清没成，并给一个现在就能做的替代，不要重复那个失败的动作。' }
        ] });
      const p2 = r2.text ? parseReply(r2.text) : null;
      if (p2 && p2.say) { say = p2.say; mode = mode + '+retry'; }
      else say = (say ? say + ' ' : '') + '（没成：' + tip + '）';
    } else {
      say = failureSay(say, bad);
    }
  }
  const line = { role: 'user', text: String(text).slice(0, 400), at: new Date().toISOString() };
  const reply = { role: 'assistant', text: say, at: new Date().toISOString() };
  st.threads[thread] = (st.threads[thread] || []).concat([line, reply]).slice(-24);
  await saveAgentState(st);
  const reload = results.map((x) => x.reload).filter(Boolean)[0] || null;
  return {
    ok: true, mode: mode, error: err, say: say,
    actions: results.map((x) => ({ tool: x.tool, ok: x.ok, detail: x.detail })),
    effects: { reload: reload, cardsChanged: results.some((x) => x.cardsChanged) },
    thread: thread
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;
  try {
    // 非本机（手机）：只放行手机端页面与它的接口，别的全 403 —— 桌面的接口不往局域网开。
    if (!isLocalReq(req)) {
      const openPaths = new Set(['/m', '/m/', '/api/m/pair', '/api/m/summary', '/api/m/stream', '/api/m/feed', '/api/m/day', '/api/m/push', '/api/orientation', '/api/agent/ask', '/api/health']);
      if (!openPaths.has(p)) return json(res, 403, { ok: false, error: '这个入口只给手机端；工作台请在本机开' });
      if (p !== '/m' && p !== '/m/' && p !== '/api/m/pair' && p !== '/api/health' && !tokenOk(req, url)) {
        return json(res, 401, { ok: false, error: '还没配对：在手机端输一次桌面上的 4 位配对码' });
      }
    }
    if (p === '/' || p === '/index.html') {
      return send(res, 200, 'text/html; charset=utf-8', await readFile(join(here, 'index.html')));
    }
    // 手机端页面：与桌面同源、同数据，但不是同一个页面（手机上不需要三栏）。
    if (p === '/m' || p === '/m/') {
      return send(res, 200, 'text/html; charset=utf-8', await readFile(join(here, 'm.html')));
    }
    // 桌面实验模式要的：局域网地址 + 这一次的配对码 + 已连几台手机。
    if (p === '/api/lab/lan' && isLocalReq(req)) {
      if (!pairCode || Date.now() > pairExpires) freshPairCode();
      const ips = lanIps();
      return json(res, 200, {
        ok: true, urls: ips.map((ip) => 'http://' + ip + ':' + PORT + '/m'),
        code: pairCode, expiresAt: pairExpires, token: LAN_TOKEN,
        phones: sseClients.size, host: HOST, port: PORT,
      });
    }
    if (p === '/api/m/pair' && req.method === 'POST') {
      const b = await readBody(req, 8 * 1024);
      const code = String(b.code == null ? '' : b.code).trim();
      if (!pairCode || Date.now() > pairExpires) return json(res, 400, { ok: false, error: '配对码过期了，让桌面刷新一下' });
      if (code !== pairCode) return json(res, 400, { ok: false, error: '配对码不对' });
      return json(res, 200, { ok: true, token: LAN_TOKEN });
    }
    if (p === '/api/m/summary') {
      const date = isDate(url.searchParams.get('date')) ? url.searchParams.get('date') : localToday();
      const events = await readEvents(date);
      const all = await allEvents(await listDays());
      const nowMs = pulse.live ? (Number(pulse.live.elapsedMs) || 0) : 0;
      const t = judgeTension(pulse.series, nowMs, null);
      const lv = pulse.live && pulse.live.bpm != null ? hrLevel(pulse.live.bpm, cfg) : null;
      return json(res, 200, {
        ok: true, date,
        live: pulse.live ? {
          bpm: pulse.live.bpm, quality: pulse.live.quality, level: lv,
          qualityCn: QUALITY_CN[pulse.live.quality] || null,
          sim: !!(pulse.live.sim || pulse.simSessions.has(pulse.live.sessionId)),
        } : null,
        line: hrLine(lv, pulse.live && pulse.live.bpm, cfg),
        tension: { active: !!t.active, mean: t.mean, baseline: t.baseline, delta: t.delta, sustainedSeconds: t.sustainedSeconds, needSeconds: t.needSeconds, warming: !!t.warming },
        totalRecords: all.length,
        records: events.slice(-60).map((e) => ({ id: e.id, at: e.at, kind: e.kind, label: describe(e), source: sourceLabel(e), confidence: e.confidence })),
        discoveries: findAll(runRows(all), cfg, localToday()),
        frame: { rule: TENSION_RULE },
      });
    }
    if (p === '/api/m/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 2000\n\n');
      sseClients.add(res);
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
      if (ping.unref) ping.unref();
      sseWrite(res, 'hello', { ok: true, date: localToday(), phones: sseClients.size });
      req.on('close', () => { clearInterval(ping); sseClients.delete(res); });
      return;
    }
    if (p === '/api/health') return json(res, 200, { ok: true, port: PORT });

    // 手机首页：一次给全卡片流 + 今日生活线，省得手机上再拼三份数据。
    if (p === '/api/m/feed') {
      const date = isDate(url.searchParams.get('date')) ? url.searchParams.get('date') : localToday();
      const days = await listDays();
      const all = await allEvents(days);
      const todayEvents = date === localToday() ? await readEvents(date) : [];
      const nowMs = pulse.live ? (Number(pulse.live.elapsedMs) || 0) : 0;
      const t = judgeTension(pulse.series, nowMs, null);
      const lv = pulse.live && pulse.live.bpm != null ? hrLevel(pulse.live.bpm, cfg) : null;
      const live = pulse.live ? { bpm: pulse.live.bpm, quality: pulse.live.quality, level: lv, sim: !!(pulse.live.sim || pulse.simSessions.has(pulse.live.sessionId)) } : null;
      const feed = buildFeed({ discoveries: findAll(runRows(all), cfg, localToday()), tension: t, live, todayCount: todayEvents.length, total: all.length });
      return json(res, 200, { ok: true, date, cards: feed, live, line: hrLine(lv, pulse.live && pulse.live.bpm, cfg) });
    }
    // 手机「生活线」按天取：默认今天，带 date=YYYY-MM-DD 取别的天。
    if (p === '/api/m/day') {
      const date = isDate(url.searchParams.get('date')) ? url.searchParams.get('date') : localToday();
      const events = await readEvents(date);
      const days = await listDays();
      return json(res, 200, { ok: true, date, days, records: events.map((e) => ({ id: e.id, at: e.at, kind: e.kind, label: describe(e), source: sourceLabel(e), confidence: e.confidence })) });
    }
    // 手机上看推送状态：给订阅名（要在手机上填进 App），不给 token 明文。
    if (p === '/api/m/push') {
      const c = await pushSaved();
      return json(res, 200, { ok: true, provider: c.provider, ready: c.ready, enabled: c.enabled, topic: c.provider === 'ntfy' ? c.topic : null, server: c.provider === 'ntfy' ? c.server : null, last: pushLog });
    }
    // 推送绑定：读配置（不回传 token 明文，只给「配没配好」）、存配置、发一条测试。
    if (p === '/api/push' && isLocalReq(req)) {
      if (req.method === 'GET') {
        const c = await pushSaved();
        const mask = (v) => (v ? String(v).slice(0, 4) + '…' + String(v).slice(-2) : '');
        return json(res, 200, {
          ok: true,
          providers: Object.keys(PUSH_PROVIDERS).map((k) => ({ key: k, name: PUSH_PROVIDERS[k].name, how: PUSH_PROVIDERS[k].how, fields: PUSH_PROVIDERS[k].fields })),
          cfg: { provider: c.provider, enabled: c.enabled, ready: c.ready, topic: c.topic, server: c.server, token: mask(c.token), url: c.url },
          last: pushLog,
        });
      }
      if (req.method === 'POST') {
        const b = await readBody(req);
        const c = await pushSave(b);
        return json(res, 200, { ok: true, cfg: { provider: c.provider, enabled: c.enabled, ready: c.ready, topic: c.topic, server: c.server } });
      }
    }
    if (p === '/api/push/test' && isLocalReq(req) && req.method === 'POST') {
      const r = await remotePush({ title: '见微 · 测试一条', body: '能看到这条，就说明手机收得到了。', tags: 'test' });
      return json(res, 200, { ok: !!r.ok, detail: pushLog.detail, at: pushLog.at });
    }

    if (p === '/api/orientation') {
      if (req.method === 'GET') {
        return json(res, 200, { orientation: readOrientation(DATA), template: PURPOSE_TEMPLATE, example: PURPOSE_EXAMPLE });
      }
      if (req.method === 'POST') {
        const b = await readBody(req);
        await mkdir(DATA, { recursive: true });
        // 旧路径：直接给用途键（旧页面与既有测试还在用）
        if (Array.isArray(b.purposes)) {
          if (b.purposes.some(k => !Object.hasOwn(PURPOSE_MAP,k))) return json(res,400,{ok:false,error:'purposes 需要合法用途数组'});
          return json(res,200,{ok:true,orientation:setPurposes(DATA,[...new Set(b.purposes)],cfg)});
        }
        // 新路径：一句话目的。改过一次就把它记成「后来补的话」，让权重跟着走。
        const text = String(b.text == null ? '' : b.text).slice(0, 2000);
        const prev = readOrientation(DATA);
        const notes = Array.isArray(prev && prev.notes) ? prev.notes.slice() : [];
        const prevText = prev && typeof prev.text === 'string' ? prev.text : '';
        if (text && prevText && text !== prevText) notes.push({ text: prevText, at: new Date().toISOString() });
        return json(res,200,{ok:true,orientation:setPurpose(DATA,{text, notes, cfg, stats: await usageStats()})});
      }
      return json(res,405,{ok:false,error:'method not allowed'});
    }
    if (p === '/api/discover') {
      const events = await allEvents(await listDays());
      return json(res,200,findAll(runRows(events),cfg,localToday()));
    }
    if (p === '/api/days') {
      const days = await listDays();
      return json(res, 200, { days, today: days.length ? days[days.length - 1].date : null });
    }

    if (p === '/api/day') {
      const date = url.searchParams.get('date') || localToday();
      const range = url.searchParams.get('range') || 'today';
      if (!['today','3d','7d','30d'].includes(range)) return json(res,400,{ok:false,error:'range 需要 today / 3d / 7d / 30d'});
      if (!isDate(date)) return json(res, 400, { ok: false, error: 'date 需要 YYYY-MM-DD' });
      const events = await readEvents(date);
      const views = await readJson(join(DATA, date, 'views.json'), {});
      const notesPath = join(DATA, date, 'notes.md');
      const notes = existsSync(notesPath) ? await readFile(notesPath, 'utf8') : '';
      const days = await listDays();
      const hist = days.filter((d) => d.date < date);
      const cards = eventCards(events, hist);
      const seqLinks = ep.sequenceLinks(events);
      const episodes = ep.episodes(events);
      const flatAll = await allEvents(days);
      const byDateMap = {};
      for (const e of flatAll) { const dd = String(e.at).slice(0, 10); (byDateMap[dd] = byDateMap[dd] || []).push(e); }
      const habitProfiles = Object.keys(byDateMap).sort().slice(-30).map((dd) => hb.dayProfile(dd, byDateMap[dd]));
      const habits = hb.findHabits(habitProfiles);
      const withView = events.map((e) => ({ ...e, sourceLabel:sourceLabel(e), text: describe(e), views: views[e.id] || [], cards: cards[e.id] || {} }));
      const h = await history(date, 30);
      const feat = bl.features(events);
      const s = bl.score(feat, h.days, {});
      const c = bl.care(s, { features: feat, todayEvents: events, hour: new Date().getHours() });
      return json(res, 200, {
        ...rangeData(await allEvents(days), days, date, range),
        discoveries:findAll(runRows(await allEvents(days)),cfg,localToday()),
        totalRecords:days.reduce((n,d)=>n+d.count,0),
        date, events: withView, links: links(events).concat(seqLinks), episodes, habits,
        insights: insights(events, date, hist), notes,
        metrics: daySummary(events), days,
        baseline: { features: feat, score: s, care: c, support: h.support, historyDays: h.days.length },
      });
    }

    if (p === '/api/pulse/state') {
      return json(res, 200, pulseState());
    }

    if (p === '/api/pulse/line' && req.method === 'POST') {
      const b = await readBody(req, 256 * 1024);
      const lines = Array.isArray(b.lines) ? b.lines : (b.line != null ? [b.line] : []);
      if (!lines.length) return json(res, 400, { ok: false, error: '需要 line 或 lines' });
      if (lines.length > 200) return json(res, 400, { ok: false, error: '一次最多 200 行' });
      let accepted = 0, rejected = 0;
      const asSim = b.simulated === true;
      for (const raw of lines) {
        const r = parseLine(raw);
        if (r.ok) { if (asSim) pulse.simSessions.add(r.msg.sessionId); applyLine(pulse, r.msg); notePulse(); accepted++; continue; }
        if (!r.ignore) { rejected++; pulse.badLines++; pulse.errors.push({ at: new Date().toISOString(), line: String(raw).slice(0, 120), error: r.error }); pulse.errors = pulse.errors.slice(-20); }
      }
      const out = pushPulseOut();
      return json(res, 200, { ok: true, accepted, rejected, simulated: asSim, state: pulseState(), tension: out.tension, shouldPush: out.shouldPush });
    }

    if (p === '/api/pulse/tension') {
      const tn = tensionNow();
      const t = tn.tension;
      const nowMs = pulse.live ? (Number(pulse.live.elapsedMs) || 0) : 0;
      return json(res, 200, {
        ok: true, protocol: 'pulse-v1',
        tension: { active: !!t.active, mean: t.mean, baseline: t.baseline, delta: t.delta, samples: t.samples,
          reason: t.reason || null, warming: !!t.warming, baselineSource: t.baselineSource,
          nowMs, sustainedSeconds: t.sustainedSeconds, needSeconds: t.needSeconds, fast: !!t.fast,
          shouldPush: tn.shouldPush, rule: TENSION_RULE },
        series: pulse.series.length,
      });
    }

    if (p === '/api/pulse/reset' && req.method === 'POST') {
      if (pulse.mockTimer) { clearInterval(pulse.mockTimer); pulse.mockTimer = null; }
      pulse.live = null; pulse.lastLineAt = null; pulse.errors = []; pulse.series = []; pulse.seriesSessionId = null; pulse.tensionSince = null; pulse.lastTensionPush = 0;
      return json(res, 200, { ok: true, state: pulseState() });
    }

    if (p === '/api/pulse/mock' && req.method === 'POST') {
      const b = await readBody(req);
      const scenario = ['good', 'poor', 'nosignal', 'tension', 'low'].includes(b.scenario) ? b.scenario : 'good';
      const sid = startMock(scenario);
      const note = scenario === 'tension'
        ? '每 250ms 一行，设备时间跑到 40 秒（前 12 秒静息，之后抬高到 112）；数据会标成模拟'
        : scenario === 'low'
          ? '每 250ms 一行，共 16 行，46–50 bpm；数据会标成模拟'
          : '每 250ms 一行，共 12 行；数据会标成模拟';
      return json(res, 200, { ok: true, scenario, sessionId: sid, note });
    }

    if (p === '/api/pulse/save' && req.method === 'POST') {
      const b = await readBody(req);
      const live = pulse.live;
      if (!live) return json(res, 400, { ok: false, error: '还没有读数' });
      if (b.sessionId && String(b.sessionId) !== live.sessionId) {
        return json(res, 400, { ok: false, error: '会话不匹配：当前是 ' + live.sessionId });
      }
      const blocker = saveBlocker(live);
      if (blocker) return json(res, 400, { ok: false, error: blocker });
      const sim = !!(live.sim || pulse.simSessions.has(live.sessionId));
      const ev = eventFromPulse(live, { sim });
      const dup = await findExternalId(ev.externalId);
      if (dup) return json(res, 200, { ok: true, duplicate: true, id: dup.id, event: dup });
      const { date, event } = await appendEvent(ev);
      broadcast('record', { date, event: { id: event.id, at: event.at, kind: event.kind, confidence: event.confidence }, label: describe(event), source: sourceLabel(event) });
      return json(res, 200, { ok: true, duplicate: false, date, event });
    }

    // 浏览器端才能连串口（Web Serial 需要顶层页面 + 用户手势）；这个口负责把页面丢给系统浏览器。
    if (p === '/api/browsers' && req.method === 'GET') {
      const list = detectBrowsers();
      return json(res, 200, { ok: true, browsers: list, recommended: recommendedBrowser(list) });
    }

    if (p === '/api/pulse/open-browser' && req.method === 'POST') {
      const b = await readBody(req).catch(() => ({}));
      const url = 'http://127.0.0.1:' + PORT + '/';
      const list = detectBrowsers();
      const want = String(b.browser || '');
      const pick = list.find((x) => x.id === want) || list.find((x) => x.id === recommendedBrowser(list)) || null;
      if (!pick) return json(res, 200, { ok: false, error: '没找到能用的浏览器（Edge/Chrome/Brave/Vivaldi 都没有）', url, browsers: list });
      if (!pick.serial) return json(res, 400, { ok: false, error: pick.name + ' 不支持 Web Serial，读不了心率。换 Chromium 内核的浏览器。', url, browser: pick.id });
      const cmd = openCommand(pick, url);
      if (b.dry === true) return json(res, 200, { ok: true, dry: true, browser: pick.id, cmd, url });
      try {
        if (process.platform === 'win32') {
          const child = spawn(cmd.cmd, cmd.args, { detached: true, stdio: 'ignore' });
          child.unref();
        } else {
          const child = spawn(cmd.cmd, cmd.args, { detached: true, stdio: 'ignore' });
          child.unref();
        }
        return json(res, 200, { ok: true, browser: pick.id, name: pick.name, url });
      } catch (e) {
        return json(res, 200, { ok: false, error: String(e && e.message || e), url });
      }
    }

    if (p === '/api/event' && req.method === 'POST') {
      const b = await readBody(req);
      const date = b.date, time = String(b.time || '').slice(0, 5), kind = String(b.kind || '');
      const KINDS = ['sleep', 'activity', 'meal', 'app-usage', 'utterance', 'mood', 'hr'];
      if (!isDate(date) || !/^\d{2}:\d{2}$/.test(time) || KINDS.indexOf(kind) < 0) {
        return json(res, 400, { ok: false, error: '需要 date / time(HH:MM) / 合法 kind' });
      }
      const text = String(b.text || '').trim();
      const minutes = Number(b.minutes || 0) || 0;
      let value = {};
      if (kind === 'utterance') value = { text: text };
      else if (kind === 'activity') value = { type: text || '活动', minutes: minutes };
      else if (kind === 'meal') value = { items: text ? text.split(/[、,，]/) : [], kcal: Number(b.kcal || 0) || 0 };
      else if (kind === 'app-usage') value = { app: text || '手机', minutes: minutes };
      else if (kind === 'mood') value = { score: Number(text) || 5 };
      else if (kind === 'sleep') value = { minutes: Number(text) || minutes };
      else if (kind === 'hr') value = { bpm: Number(text) || 0 };
      const dir = join(DATA, date);
      await mkdir(dir, { recursive: true });
      const ev = {
        id: 'evt_' + date.replace(/-/g, '') + '_u' + Date.now().toString(36),
        externalId: 'manual:' + Date.now(),
        at: date + 'T' + time + ':00+08:00',
        kind, value, sourceId: 'manual', confidence: 'reported', note: '用户补记'
      };
      await appendFile(join(dir, 'events.jsonl'), JSON.stringify(ev) + '\n', 'utf8');
      return json(res, 200, { ok: true, id: ev.id, event: ev });
    }

    if (p === '/api/import' && req.method === 'POST') {
      const b = await readBody(req, 8 * 1024 * 1024);
      if (!b.content) return json(res, 400, { ok: false, error: '需要 content（文件文本）' });
      let content = b.content, filename = String(b.filename || '');
      let csvBad = [];
      if (String(content).replace(/^\uFEFF/,'').split(/\r?\n/)[0].includes('Start time')) {
        const parsed = parseGoogleFitCsv(String(content).replace(/^\uFEFF/,''));
        content = JSON.stringify({events:parsed.events}); filename = 'google-fit.json'; csvBad = parsed.bad;
      }
      const r = await importContent(DATA, filename, content);
      if (csvBad.length) { r.bad = (r.bad || 0) + csvBad.length; r.csvErrors = csvBad; }
      return json(res, 200, r);
    }


    if (p === '/api/note' && req.method === 'POST') {
      const body = await readBody(req);
      const date = body.date, text = String(body.text || '').trim();
      if (!isDate(date) || !text) return json(res, 400, { ok: false, error: '需要 date 和非空 text' });
      const dir = join(DATA, date);
      await mkdir(dir, { recursive: true });
      const now = new Date();
      const hhmm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
      const tag = body.eventId ? ' [' + body.eventId + ']' : '';
      await appendFile(join(dir, 'notes.md'), '- ' + hhmm + tag + ' ' + text + '\n', 'utf8');
      if (body.eventId) {
        const vf = join(dir, 'views.json');
        const views = await readJson(vf, {});
        views[body.eventId] = views[body.eventId] || [];
        views[body.eventId].push({ at: now.toISOString(), text });
        await writeFile(vf, JSON.stringify(views, null, 2), 'utf8');
      }
      return json(res, 200, { ok: true, saved: true, file: join(dir, body.eventId ? 'views.json' : 'notes.md') });
    }

    if (p === '/api/agent/ask' && req.method === 'POST') {
      const b = await readBody(req, 64 * 1024);
      const text = String(b.text || '').trim();
      if (!text) return json(res, 400, { ok: false, error: '需要 text' });
      const thread = String(b.thread || 'bar').slice(0, 80);
      const cardId = b.cardId ? String(b.cardId).slice(0, 80) : (thread.indexOf('card:') === 0 ? thread.slice(5) : null);
      return json(res, 200, await agentAsk(thread, text.slice(0, 600), b.date, cardId));
    }

    if (p === '/api/agent/restore' && req.method === 'POST') {
      const b = await readBody(req);
      const st = await agentState();
      const id = String(b.id || '');
      st.dismissed = b.all === true ? [] : (st.dismissed || []).filter((x) => x !== id);
      await saveAgentState(st);
      return json(res, 200, { ok: true, dismissed: st.dismissed });
    }

    if (p === '/api/agent/state' && req.method === 'GET') {
      const st = await agentState();
      const cL = llmConfig(process.env, await llmSaved());
      return json(res, 200, { ok: true, cards: st.cards || [], dismissed: st.dismissed || [], memory: st.memory || [], pull: st.pull || null, llm: { ready: !!cL.ready, model: cL.model || '', off: !!cL.off, mode: cL.mode, source: cL.source || '', base: cL.base || '' } });
    }

    if (p === '/api/llm' && req.method === 'GET') {
      const saved = await llmSaved();
      const c = llmConfig(process.env, saved);
      return json(res, 200, { ok: true, mode: c.mode, source: c.source || '', model: c.model || '', base: c.base || '', provider: c.provider || '', ready: !!c.ready, off: !!c.off, hasKey: !!c.key, saved: { base: saved.base || '', model: saved.model || '', mode: saved.mode || '' } });
    }

    if (p === '/api/llm' && req.method === 'POST') {
      const b = await readBody(req, 16 * 1024);
      if (b.mode === 'dsh') {
        await llmSave(null);
        const c = llmConfig(process.env, {});
        return json(res, 200, { ok: true, reset: true, mode: c.mode, model: c.model, source: c.source, ready: !!c.ready });
      }
      const model = String(b.model || '').trim().slice(0, 120);
      const key = String(b.key || '').trim().slice(0, 400);
      const base = String(b.base || '').trim().slice(0, 300) || 'https://api.openai-next.com/v1';
      if (!model) return json(res, 400, { ok: false, error: '模型名不能空' });
      if (!/^https?:\/\//.test(base)) return json(res, 400, { ok: false, error: '接口地址要以 http(s):// 开头' });
      const prev = await llmSaved();
      await llmSave({ mode: 'custom', base: base, model: model, key: key || prev.key || '', updatedAt: new Date().toISOString() });
      const c = llmConfig(process.env, await llmSaved());
      return json(res, 200, { ok: true, mode: c.mode, model: c.model, source: c.source, ready: !!c.ready, hasKey: !!c.key });
    }

    if (p === '/api/llm/test' && req.method === 'POST') {
      const c = llmConfig(process.env, await llmSaved());
      if (c.off) return json(res, 200, { ok: false, error: '内核被 YJWW_LLM_OFF 关了' });
      if (!c.ready) return json(res, 200, { ok: false, error: '没有可用的 key（DSH 的凭证没读到，也没自己填）' });
      const t0 = Date.now();
      const r = await callLLM({ key: c.key, base: c.base, model: c.model, timeoutMs: 20000, messages: [{ role: 'user', content: '只回两个字：在的' }] });
      const ms = Date.now() - t0;
      if (r && r.text) return json(res, 200, { ok: true, ms: ms, model: c.model, source: c.source, say: String(r.text).slice(0, 200) });
      return json(res, 200, { ok: false, ms: ms, model: c.model, source: c.source, error: String((r && r.error) || '没有回应') });
    }

    return json(res, 404, { ok: false, error: '没有这个路径: ' + p });
  } catch (err) {
    return json(res, 500, { ok: false, error: String(err && err.message || err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log('见微 · 当天时间轴  http://127.0.0.1:' + PORT);
  for (const ip of lanIps()) console.log('手机端          http://' + ip + ':' + PORT + '/m');
  console.log('数据目录 ' + DATA);
});
