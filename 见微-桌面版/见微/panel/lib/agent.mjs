// 见微的内核：把用户一句话分成「记录 / 问询 / 控制 / 闲聊」，由 AI 决定调哪个工具去动时间轴和卡片。
// 没有 key 的时候退到本地规则（同样是工具调用，只是判断由规则做），保证离线也能跑。

// 宿主把系统的 HTTP_PROXY 一起传进来了（7890 常常没开），Node 22 的 http/https 会照着走 → 直连变 ECONNREFUSED。
// 这个进程只和 127.0.0.1 以及模型接口打交道，摘掉代理变量最稳。要代理时设 JW_KEEP_PROXY=1。
if (!process.env.JW_KEEP_PROXY) {
  ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NODE_USE_ENV_PROXY'].forEach(function (k) { delete process.env[k]; });
}

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const THREAD_MAX = 12;
export const MEMORY_MAX = 40;

export const TOOLS_DOC = [
  'query_timeline {"date":"YYYY-MM-DD"}  取某天的记录；也可以 {"from":"YYYY-MM-DD","to":"YYYY-MM-DD","q":"关键词"} 查一段、或者按词找',
  'pull_cards {"date":"YYYY-MM-DD"}  把那天时间轴上的记录变成卡片推到右侧（用户说「调出来 / 看看某天」时用）',
  'create_card {"title":"...","body":"...","kind":"fact|infer"}  新推一张卡（用户让你造一张，或你真看出点什么）',
  'dismiss_card {"id":"..."}  把某张卡收起来（id 见「现在展示的卡」）',
  'record_event {"kind":"activity|meal|mood|utterance|sleep","text":"...","at":"HH:MM","date":"YYYY-MM-DD 可省"}  记一条到时间轴',
  'memory_note {"text":"..."}  记住一条偏好或一句重要的话，下回还带着',
  'query_patterns {}  看习惯（星期几/时段/深夜）和今天分成几件事；用户问「我最近有什么规律」时用'
].join('\n');

// ── 她的跨天记忆：每天压成一小段（纯本地算，不花 token） ──
export const DIGEST_LINES = 12;
export const DAYS_KEEP = 30;
var KIND_CN = { activity: '动', meal: '吃', sleep: '睡', utterance: '说', mood: '心', 'app-usage': '屏', hr: '心率' };

export function hmOf(at) {
  var m = String(at || '').match(/T(\d{2}:\d{2})/);
  return m ? m[1] : '';
}
export function evTextOf(e) {
  var v = (e && e.value) || {};
  return String(v.name || v.text || v.label || (Array.isArray(v.items) ? v.items.join('、') : '') || (e && e.kind) || '');
}
export function summarizeEvents(events) {
  var byKind = {}, lines = [];
  (events || []).forEach(function (e) {
    var k = String((e && e.kind) || 'unknown');
    byKind[k] = (byKind[k] || 0) + 1;
    lines.push({ hm: hmOf(e.at), kind: k, text: evTextOf(e).slice(0, 40) });
  });
  return { n: (events || []).length, byKind: byKind, lines: lines.slice(-DIGEST_LINES) };
}
export function digestOf(date, events) {
  var s = summarizeEvents(events);
  var mins = (events || []).filter(function (e) { return e.kind === 'sleep'; })
    .map(function (e) { return Number((e.value || {}).minutes) || 0; }).filter(function (x) { return x > 0; });
  s.date = date;
  s.sleepMinutes = mins.length ? Math.round(mins.reduce(function (a, b) { return a + b; }, 0) / mins.length) : 0;
  return s;
}
export function briefOf(digests, n) {
  var list = (digests || []).filter(Boolean).sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); }).slice(-(n || 7));
  if (!list.length) return '';
  var tot = 0, kinds = {};
  list.forEach(function (d) {
    tot += d.n || 0;
    Object.keys(d.byKind || {}).forEach(function (k) { kinds[k] = (kinds[k] || 0) + d.byKind[k]; });
  });
  var parts = Object.keys(kinds).map(function (k) { return (KIND_CN[k] || k) + ' ' + kinds[k]; });
  var sleeps = list.map(function (d) { return d.sleepMinutes || 0; }).filter(function (x) { return x > 0; });
  var sleepTxt = sleeps.length ? ('，睡平均 ' + (Math.round(sleeps.reduce(function (a, b) { return a + b; }, 0) / sleeps.length / 6) / 10) + ' 小时') : '';
  var last = list.slice(-3).map(function (d) {
    var items = (d.lines || []).slice(-3).map(function (l) { return l.text.length > 14 ? l.text.slice(0, 14) + '…' : l.text; });
    return d.date.slice(5) + ' ' + (items.join('、') || ((d.n || 0) + ' 条'));
  });
  return '近 ' + list.length + ' 天共 ' + tot + ' 条（' + parts.join('、') + sleepTxt + '）。最近：' + last.join('；') + '。';
}
// 记忆不重复堆：新的一句如果和旧的互相包含，就用新的替换旧的（并挪到末尾）
export function memoryMerge(list, text, max) {
  var t = String(text || '').trim().slice(0, 120);
  if (!t) return list || [];
  var out = (list || []).filter(function (x) {
    var s = String(x || '');
    if (!s) return false;
    if (s === t) return false;
    if (s.length >= 4 && t.length >= 4 && (s.indexOf(t) >= 0 || t.indexOf(s) >= 0)) return false;
    return true;
  });
  out.push(t);
  return out.slice(-(max || 40));
}
// 没 key 时的兜底：工具没成，嘴上不能还说「记上了」
export function failureSay(base, results) {
  var bad = (results || []).filter(function (x) { return x && x.ok === false; });
  if (!bad.length) return base || '';
  var tip = bad.map(function (x) { return x.tool + '：' + (x.detail || '没成'); }).join('；');
  return ((base ? base + ' ' : '') + '（没成：' + tip + '）');
}
export function cardThreadLine(hist, n) {
  return (hist || []).slice(-((n || 3) * 2)).map(function (m) {
    return (m.role === 'user' ? '用户：' : '你：') + String(m.text || '').slice(0, 60);
  }).join(' / ');
}

export function systemPrompt(ctx) {
  return [
    '你是见微，贴在用户身边做记录的助手。说话用中文口语，一到两句，不客套，不评价，不劝人，不替用户做决定。',
    '你只能通过工具去动数据；任何数字都必须来自工具返回或下面给你的记录，不许编。要报数字先调 query_timeline。',
    '用户说的话自己判断属于哪类：①口述记录（该记一条）②问询（问过去的事，先查再答）③控制（调卡、收起、造卡）④闲聊（只回话）。',
    '必须只输出一个 JSON 对象，形如 {"say":"...","actions":[{"tool":"...","args":{...}}]}，不要别的字。不需要动数据时 actions 给空数组。',
    '一次最多 3 个动作；没把握就只回话。',
    '记录用用户说的时间；没说才用现在，不要编一个未来的时间。感受和状态只进 memory_note，不要当活动记。',
    '用户问过去的事，先 query_timeline 再答；回答里的数字只能来自工具返回，不许凭印象。',
    '可用工具：',
    TOOLS_DOC,
    '',
    '用户的目的（他自己写的那句）：' + (ctx.purpose || '还没写'),
    '当前位置：' + (ctx.where || '底部的对话栏'),
    '今天：' + (ctx.today || ''),
    '这条线程在聊：' + (ctx.topic || '还没定'),
    ctx.card ? ('这张卡现在的内容：' + ctx.card.title + '｜' + ctx.card.body) : '',
    ctx.cardThread ? ('这张卡之前聊过：' + ctx.cardThread) : '',
    ctx.cardsBrief ? ('现在展示的卡（dismiss_card 用这些 id）：' + ctx.cardsBrief) : '',
    ctx.memory && ctx.memory.length ? ('用户偏好（记着的）：' + ctx.memory.join('；')) : '',
    ctx.recent ? ('最近几天：' + ctx.recent) : '',
    ctx.patterns ? ('本地统计算出来的习惯：' + ctx.patterns) : '',
    ctx.daySummary ? ('今天的记录（供你看，不要复述全部）：' + ctx.daySummary) : ''
  ].filter(Boolean).join('\n');
}

export function parseReply(raw) {
  if (!raw) return null;
  let s = String(raw).trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) s = s.slice(a, b + 1);
  try {
    const o = JSON.parse(s);
    if (!o || typeof o !== 'object') return null;
    const say = typeof o.say === 'string' ? o.say.slice(0, 400) : '';
    const actions = Array.isArray(o.actions) ? o.actions.filter(function (x) { return x && typeof x.tool === 'string'; }).slice(0, 4) : [];
    if (!say && !actions.length) return null;
    return { say: say, actions: actions.map(function (x) { return { tool: x.tool, args: (x.args && typeof x.args === 'object') ? x.args : {} }; }) };
  } catch (e) { /* 下面按纯文字兜 */ }
  // 模型偷懒回了人话、没给 JSON —— 也算它答了，别把话丢掉
  const plain = String(raw).replace(/```[a-z]*/g, '').replace(/[{}\"\[\]]/g, '').replace(/^\s*(见微|我|助手)[:：]\s*/, '').trim();
  if (!plain) return null;
  return { say: plain.slice(0, 400), actions: [] };
}

// 没 key 时的判断：先看这句话是要记、要问、要调、还是闲话
export function planLocal(text, ctx) {
  const t = String(text || '').trim();
  const stamp = (ctx && ctx.now) ? ctx.now : '';
  const hm = (ctx && ctx.hhmm) ? ctx.hhmm : '';
  const date = (ctx && ctx.today) || '';
  const isRecord = /^(记一下|记下|帮我记|记录一下)/.test(t) || /(记一下|帮我记|记录一下)/.test(t);
  const isPull = /(调出|调一下|调出来|看看今天|今天干了|都干了|今天的记录|放出来)/.test(t);
  const isCreate = /(推一张|做一张卡|写一张卡|生成一张)/.test(t);
  const isPatterns = /(习惯|规律|经常|总是|老是|作息|节奏|什么时候会)/.test(t);
  const body = t.replace(/^(帮我记一下|帮我记|记录一下|记一下|记一条|记下)[:：，,\s]*/, '');
  // 「下午三点」这种口语时间，本地规则也认一下；认不出就用当前时刻
  const CN = { 一:1, 二:2, 三:3, 四:4, 五:5, 六:6, 七:7, 八:8, 九:9, 十:10, 十一:11, 十二:12 };
  function parseHm(s2) {
    const m = String(s2).match(/(凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*([一二三四五六七八九十]{1,3}|\d{1,2})\s*点\s*(半|\d{1,2}\s*分)?/);
    if (!m) return null;
    let h = CN[m[2]] != null ? CN[m[2]] : Number(m[2]);
    if (!isNaN(h) && /^(下午|傍晚|晚上)/.test(m[1] || '') && h < 12) h += 12;
    if (!isNaN(h) && m[1] === '中午' && h < 11) h += 12;
    let mi = 0;
    if (m[3] === '半') mi = 30;
    else if (m[3]) mi = Number(String(m[3]).replace(/\s*分/, '')) || 0;
    if (isNaN(h) || h > 23 || mi > 59) return null;
    return String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0');
  }
  const saidHm = parseHm(body) || parseHm(t);
  if (isRecord && body) {
    const kind = /吃|饭|餐|喝|咖啡|茶|奶茶|美式|拿铁|饿/.test(body) ? 'meal'
      : /睡|困|醒|休息/.test(body) ? 'sleep'
      : /烦|累|开心|难过|急|焦虑|心情/.test(body) ? 'mood'
      : /说|讲|觉得/.test(body) ? 'utterance'
      : 'activity';
    return { say: '记下了：' + body.slice(0, 40) + '（' + (saidHm || hm || '刚才') + '，你说的）', actions: [{ tool: 'record_event', args: { kind: kind, text: body, at: saidHm || hm } }] };
  }
  if (isCreate) {
    const title = t.replace(/^(推一张卡|推一张|做一张卡|写一张卡|生成一张卡|生成一张)[:：，,\s]*/, '').slice(0, 24) || '新的一张卡';
    return { say: '推了一张，你看看要不要留。', actions: [{ tool: 'create_card', args: { title: title, body: body, kind: 'infer' } }] };
  }
  if (isPatterns) {
    return { say: '我按本地记录算了一下，你看看像不像。', actions: [{ tool: 'query_patterns', args: {} }] };
  }
  if (isPull) {
    return { say: '把 ' + (date || '今天') + ' 的记录都摆到右边了。', actions: [{ tool: 'pull_cards', args: { date: date } }] };
  }
  if (/(收起|收起来|别显示|不想看这张)/.test(t) && ctx && ctx.cardId) {
    return { say: '这张先收起来了，设置里能放回来。', actions: [{ tool: 'dismiss_card', args: { id: ctx.cardId } }] };
  }
  if (ctx && ctx.card) {
    return { say: '这张说的是「' + ctx.card.title + '」。你想从哪边再细看？', actions: [] };
  }
  // 说自己的状态/感受：没模型时也先记进记忆，别让它掉地上
  if (/(有点累|累了|不想|压力|烦|睡不着|焦虑|难过|开心|心情)/.test(t) && t.length <= 40) {
    return { say: '记下了。', actions: [{ tool: 'memory_note', args: { text: t } }] };
  }
  return { say: '嗯，你说，我记着。', actions: [] };
}

// 这里故意不用 fetch：本机进程带着系统代理变量（NODE_USE_ENV_PROXY=1，7890 常常没开），
// fetch 会走那个代理直接 ECONNREFUSED；node:https 不读代理变量，直连更稳。
export async function callLLM(opts) {
  const base = String(opts.base || '').replace(/\/+$/, '');
  const key = opts.key;
  const model = opts.model || 'deepseek-v4.1-flash';
  const payload = JSON.stringify({ model: model, messages: opts.messages, temperature: 0.4, max_tokens: 500 });
  const u = new URL(base + '/chat/completions');
  // 必须等摘完代理变量再加载 http/https 模块：模块首次加载时才读 NODE_USE_ENV_PROXY，
  // 静态 import 会赶在摘变量之前把代理装上，于是每条外部请求都跑去 7890。
  const mod = await import(u.protocol === 'http:' ? 'node:http' : 'node:https').then(function (m) { return m.default || m; });
  return await new Promise(function (resolve) {
    let done = false;
    const fin = function (v) { if (!done) { done = true; resolve(v); } };
    const req = mod.request({
      protocol: u.protocol, hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key, 'Content-Length': Buffer.byteLength(payload) }
    }, function (res) {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', function (c) { buf += c; });
      res.on('end', function () {
        let j = null;
        try { j = JSON.parse(buf); } catch (e) {}
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return fin({ error: 'HTTP ' + res.statusCode + ' ' + String((j && j.error && j.error.message) || buf.slice(0, 100)).slice(0, 120) });
        }
        const txt = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
        fin({ text: txt || '' });
      });
    });
    req.setTimeout(opts.timeoutMs || 20000, function () { req.destroy(new Error('timeout')); });
    req.on('error', function (e) { fin({ error: String(e && e.message || e).slice(0, 160) }); });
    req.end(payload);
  });
}

let __refs = null;
// DSH 把赞助 key 放在 ~/.dsh/.credentials.yaml 的 refs 段里；插件进程未必继承了环境变量，所以给一条兜底。
function refKey(name) {
  if (!__refs) {
    __refs = {};
    try {
      const txt = readFileSync(join(homedir(), '.dsh', '.credentials.yaml'), 'utf8');
      const i = txt.indexOf('refs:');
      if (i >= 0) {
        txt.slice(i).split(/\r?\n/).slice(1).forEach(function (line) {
          const m = line.match(/^\s{2}([A-Z0-9_]+):\s*(\S+)\s*$/);
          if (m) __refs[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
        });
      }
    } catch (e) { /* 读不到就当没有 */ }
  }
  return __refs[name] || '';
}

// 宿主里已知的 provider → 接口地址 + 凭证名（凭证在 ~/.dsh/.credentials.yaml 的 refs 段）
const PROVIDER_CONF = {
  p: { base: 'https://api.openai-next.com/v1', ref: 'CC_SWITCH_DSH_P' },
  'opennext-openai': { base: 'https://api.openai-next.com/v1', ref: 'CC_SWITCH_DSH_OPENNEXT' },
  opennext: { base: 'https://api.openai-next.com/v1', ref: 'CC_SWITCH_DSH_OPENNEXT' },
  deepseek: { base: 'https://api.deepseek.com', ref: 'DEEPSEEK_API_KEY' },
  aaa: { base: 'https://www.fucheers.top/v1', ref: 'AAA_API_KEY' }
};

// DSH 现在用的是哪个模型：读最近改动过的会话文件里的 modelSelection.lastUsed
export function hostRoute() {
  try {
    const dir = join(homedir(), '.dsh', 'storages', 'session_projcache', 'sessions');
    const fsmod = { readdirSync: readdirSync, statSync: statSync };
    const files = fsmod.readdirSync(dir).filter(function (f) { return f.slice(-5) === '.json'; });
    let newest = null, mt = 0;
    for (const f of files) {
      const st = fsmod.statSync(join(dir, f));
      if (st.mtimeMs > mt) { mt = st.mtimeMs; newest = join(dir, f); }
    }
    if (!newest) return null;
    const j = JSON.parse(readFileSync(newest, 'utf8'));
    const rows = (j.record && j.record.rows) || j.rows || {};
    const ms = rows.modelSelection && rows.modelSelection.val;
    const lu = ms && ms.lastUsed;
    if (!lu || !lu.model) return null;
    return { provider: String(lu.provider || ''), model: String(lu.model) };
  } catch (e) { return null; }
}

// 两种来源：mode='dsh' 用 DSH 当前的模型与 key；mode='custom' 用设置页里填的
export function resolveLlm(env, saved) {
  const e = env || {};
  const sv = saved || {};
  if (e.YJWW_LLM_OFF === '1') return { key: '', base: '', model: sv.model || '', ready: false, off: true, mode: 'off', source: '已关闭' };
  const host = hostRoute();
  const provider = (host && host.provider) || String(e.YJWW_LLM_PROVIDER || 'p');
  const conf = PROVIDER_CONF[provider] || PROVIDER_CONF.p;
  const dshKey = e.JW_LLM_KEY || e.YJWW_LLM_KEY || refKey(conf.ref) || refKey('CC_SWITCH_DSH_P') || refKey('CC_SWITCH_DSH_OPENNEXT');
  const dshModel = (host && host.model) || String(e.YJWW_LLM_MODEL || 'deepseek-v4.1-flash');
  // 自己配：model 必填；key 留空就借 DSH 那把（只换模型不换 key 也成立）
  if (sv.mode === 'custom' && sv.model) {
    const key = String(sv.key || dshKey || '');
    return { key: key, base: String(sv.base || conf.base), model: String(sv.model), ready: !!key, mode: 'custom', provider: provider, source: '自己配的' };
  }
  return { key: dshKey, base: e.YJWW_LLM_BASE || conf.base, model: dshModel, ready: !!dshKey, mode: 'dsh', provider: provider, source: 'DSH 默认' };
}

export function llmConfig(env, saved) {
  return resolveLlm(env, saved);
}
