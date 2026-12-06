// 推送通道：电脑算完，把一句话推到手机通知栏。不经局域网 —— 手机在不在同一个 Wi-Fi 都行。
// 通道都只是「一个 HTTP 请求」，所以绑定方式=填一个 token/URL 或扫一个码，不需要公网服务器。
// 支持：ntfy（含自建）、PushPlus（微信）、Bark（iOS）、自定义 webhook。
// 纯函数 + 一个 fetch，不读盘：配置由调用方传入、落盘也由调用方负责。

export const PROVIDERS = {
  ntfy: {
    name: 'ntfy',
    how: '手机装 ntfy App（安卓/iOS 都有），订阅下面这个主题名；电脑往 ntfy.sh 发一条，手机通知栏就弹。不需要局域网，也不用公网服务器。国内连 ntfy.sh 偶尔慢，可以换自建地址。',
    fields: ['topic', 'server'],
    defaults: { server: 'https://ntfy.sh' },
  },
  pushplus: {
    name: 'PushPlus',
    how: '微信里搜「PushPlus 推送加」关注公众号，复制它给的 token 填进来。到账是一条微信服务通知，国内最稳，免费额度每天 200 条。',
    fields: ['token'],
    defaults: {},
  },
  serverchan: {
    name: 'Server酱',
    how: '微信扫码登录 sct.ftqq.com，复制 SendKey 填进来。到账是一条微信服务通知，手机不用装任何东西；免费版每天 5 条，够「及时说一句」用。',
    fields: ['sendkey'],
    defaults: {},
  },
  bark: {
    name: 'Bark',
    how: 'iPhone 装 Bark App，首页会给你一个 https://api.day.app/xxxx 的地址，整段粘进来。走苹果推送，锁屏也能弹。',
    fields: ['url'],
    defaults: {},
  },
  webhook: {
    name: '自定义 webhook',
    how: '任何能收 POST JSON 的地址（自建服务、企业微信机器人、n8n…）。会发 {title, body, priority, tags}。',
    fields: ['url'],
    defaults: {},
  },
};

export function normTopic(s) {
  const t = String(s == null ? '' : s).trim().toLowerCase();
  if (!/^[a-z0-9_-]{6,64}$/.test(t)) return null;
  return t;
}

export function newTopic() {
  // 只用来当「订阅名」，不是密钥；仍然给足随机性，别人猜不到。
  const abc = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 20; i += 1) s += abc[Math.floor(Math.random() * abc.length)];
  return 'jw-' + s;
}

export function normalizePushCfg(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const provider = PROVIDERS[c.provider] ? c.provider : 'ntfy';
  const out = { provider, enabled: c.enabled !== false, ...PROVIDERS[provider].defaults };
  for (const f of PROVIDERS[provider].fields) {
    const v = String(c[f] == null ? '' : c[f]).trim();
    if (v) out[f] = v;
  }
  if (provider === 'ntfy') {
    out.topic = normTopic(out.topic) || newTopic();
    out.ready = true;
  } else if (provider === 'serverchan') {
    out.ready = !!out.sendkey;
  } else if (provider === 'pushplus') {
    out.ready = !!out.token;
  } else {
    out.ready = /^https?:\/\//.test(String(out.url || ''));
  }
  return out;
}

// 只把「怎么发」这部分算出来，方便测：返回 {url, init} 或抛错。
export function buildRequest(cfg, msg) {
  const c = normalizePushCfg(cfg);
  if (!c.ready) throw new Error('推送还没配好：' + PROVIDERS[c.provider].name + ' 缺字段');
  const title = String(msg.title || '见微');
  const body = String(msg.body || '');
  const priority = msg.priority || 'default';
  if (c.provider === 'ntfy') {
    const base = String(c.server || 'https://ntfy.sh').replace(/\/+$/, '');
    return {
      url: base + '/' + encodeURIComponent(c.topic),
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Title': title, 'X-Priority': priority === 'high' ? '4' : '3', 'X-Tags': String(msg.tags || 'whale') },
        body,
      },
    };
  }
  if (c.provider === 'serverchan') {
    return {
      url: 'https://sctapi.ftqq.com/' + encodeURIComponent(c.sendkey) + '.send',
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' },
        body: new URLSearchParams({ title, desp: body }).toString(),
      },
    };
  }
  if (c.provider === 'pushplus') {
    return {
      url: 'https://www.pushplus.plus/send',
      init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: c.token, title, content: body, template: 'txt' }) },
    };
  }
  if (c.provider === 'bark') {
    const u = String(c.url || '').replace(/\/+$/, '');
    return {
      url: u + '/' + encodeURIComponent(title) + '/' + encodeURIComponent(body) + '?group=jiewanwu&level=' + (priority === 'high' ? 'timeSensitive' : 'active'),
      init: { method: 'GET' },
    };
  }
  return {
    url: String(c.url),
    init: { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, body, priority, tags: msg.tags || '' }) },
  };
}

export async function sendPush(cfg, msg, fetchImpl) {
  const f = fetchImpl || fetch;
  const req = buildRequest(cfg, msg);
  const started = Date.now();
  const res = await f(req.url, req.init);
  const ms = Date.now() - started;
  const text = await res.text().catch(() => '');
  if (!res.ok) throw new Error('推送失败 HTTP ' + res.status + '：' + text.slice(0, 120));
  return { ok: true, ms, status: res.status, body: text.slice(0, 200) };
}
