// 见微 · 启动器（不依赖 Electron 窗口）
// 用途：找一个 node 运行时载入本文件 → 起本地服务 → 用能读串口的浏览器开一个 --app 窗口
// 运行时可以是系统 node.exe，也可以是 DeepSeek Harness.exe（ELECTRON_RUN_AS_NODE=1）
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const http = require('node:http');
const { spawn } = require('node:child_process');

const APP_ROOT = __dirname;
const PANEL = path.join(APP_ROOT, 'panel');
const HOME = path.join(process.env.APPDATA || process.env.HOME || '.', '见微');
const DATA = path.join(HOME, 'data');
const LOG = path.join(HOME, 'launch.log');
const PORT_FILE = path.join(HOME, 'port.txt');

function log(msg) {
  const line = new Date().toISOString() + ' ' + msg + '\n';
  try { fs.mkdirSync(HOME, { recursive: true }); fs.appendFileSync(LOG, line); } catch (e) {}
  try { process.stdout.write(line); } catch (e) {}
}

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    const s = path.join(src, name), d = path.join(dst, name);
    const st = fs.statSync(s);
    if (st.isDirectory()) copyTree(s, d); else fs.copyFileSync(s, d);
  }
}

function seed() {
  try {
    if (!fs.existsSync(DATA)) fs.mkdirSync(DATA, { recursive: true });
    const has = fs.readdirSync(DATA).some((n) => /^\d{4}-\d{2}-\d{2}$/.test(n));
    const src = path.join(PANEL, 'data');
    if (!has && fs.existsSync(src)) { copyTree(src, DATA); log('seed: 从 panel/data 播了一份示例数据'); }
  } catch (e) { log('seed failed: ' + e.message); }
}

function pickPort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(0));
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function healthy(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => { try { resolve(!!JSON.parse(body).ok); } catch (e) { resolve(false); } });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function openWindow(port) {
  let mod = null;
  try { mod = await import('file://' + path.join(PANEL, 'lib', 'browsers.mjs').replace(/\\/g, '/')); }
  catch (e) { log('browsers.mjs 读不到: ' + e.message); }
  const list = mod ? mod.detectBrowsers() : [];
  const rec = mod ? mod.recommendedBrowser(list) : null;
  const pick = (rec && list.find((b) => b.id === rec)) || list.find((b) => b.serial) || list[0] || null;
  const url = 'http://127.0.0.1:' + port + '/';
  if (!pick) { log('没找到 Chromium 浏览器，请手动打开 ' + url); return false; }
  const base = (mod && mod.openCommand(pick, url)) || { cmd: 'cmd', args: ['/c', 'start', '""', url] };
  // 独立 profile：窗口不会跟你正在用的浏览器挤在一起，串口授权也能记住
  const prof = path.join(HOME, 'browser');
  const args = [].concat(base.args || [], [
    '--user-data-dir=' + prof,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1640,1020',
  ]);
  if (process.env.JW_DEBUG === '1') args.push('--remote-debugging-port=0');
  try {
    const b = spawn(base.cmd, args, { detached: true, stdio: 'ignore' });
    b.unref();
    log('open ' + pick.name + ' ' + url + ' args=' + JSON.stringify(args));
    return true;
  } catch (e) { log('开窗口失败: ' + e.message + '（手动打开 ' + url + '）'); return false; }
}

async function main() {
  log('launch start pid=' + process.pid + ' runtime=' + process.execPath);
  seed();

  // 已经在跑就只开窗口，别起第二个服务（两个服务写同一批数据会打架）
  try {
    const old = parseInt(fs.readFileSync(PORT_FILE, 'utf8').trim(), 10);
    if (old && await healthy(old)) {
      log('已有服务在 ' + old + '，直接开窗口');
      await openWindow(old);
      process.exit(0);
    }
  } catch (e) {}

  const port = await pickPort();
  const child = spawn(process.execPath, [path.join(PANEL, 'server.mjs'), '--port', String(port)], {
    cwd: PANEL,
    detached: true,
    stdio: 'ignore',
    env: Object.assign({}, process.env, {
      ELECTRON_RUN_AS_NODE: '1',
      YJWW_DATA_DIR: DATA,
      YJWW_LIVE_PORT: String(port),
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
    }),
  });
  child.unref();
  log('server pid=' + child.pid + ' port=' + port);

  let ok = false;
  for (let i = 0; i < 80; i++) { if (await healthy(port)) { ok = true; break; } await new Promise((r) => setTimeout(r, 250)); }
  if (!ok) { log('服务没起来，看 ' + path.join(HOME, 'panel.log')); process.exit(1); }
  log('panel ready on ' + port);
  try { fs.writeFileSync(PORT_FILE, String(port)); } catch (e) {}
  await openWindow(port);
  process.exit(0);
}

main().catch((e) => { log('fatal: ' + (e && e.stack || e)); process.exit(1); });
