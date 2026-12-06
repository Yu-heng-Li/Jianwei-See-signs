// 找机子里能开 Web Serial 的浏览器：优先 Chromium 内核（Edge/Chrome/Brave/Vivaldi），Firefox 不行
import { existsSync } from 'node:fs';

const PF = process.env.ProgramFiles || 'C:\\Program Files';
const PF86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const LOCAL = process.env.LOCALAPPDATA || '';

export const BROWSERS = [
  { id: 'edge', name: 'Edge', serial: true, app: true,
    paths: [PF86 + '\\Microsoft\\Edge\\Application\\msedge.exe', PF + '\\Microsoft\\Edge\\Application\\msedge.exe'] },
  { id: 'chrome', name: 'Chrome', serial: true, app: true,
    paths: [PF + '\\Google\\Chrome\\Application\\chrome.exe', PF86 + '\\Google\\Chrome\\Application\\chrome.exe',
      LOCAL + '\\Google\\Chrome\\Application\\chrome.exe'] },
  { id: 'brave', name: 'Brave', serial: true, app: true,
    paths: [PF + '\\BraveSoftware\\Brave-Browser\\Application\\brave.exe', PF86 + '\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      LOCAL + '\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'] },
  { id: 'vivaldi', name: 'Vivaldi', serial: true, app: true,
    paths: [LOCAL + '\\Vivaldi\\Application\\vivaldi.exe', PF + '\\Vivaldi\\Application\\vivaldi.exe'] },
  { id: 'firefox', name: 'Firefox', serial: false, app: false,
    paths: [PF + '\\Mozilla Firefox\\firefox.exe', PF86 + '\\Mozilla Firefox\\firefox.exe'] }
];

// exists 可注入，测试不必依赖本机装了什么
export function detectBrowsers(opts = {}) {
  const ex = typeof opts.exists === 'function' ? opts.exists : existsSync;
  const out = [];
  for (const b of BROWSERS) {
    const hit = b.paths.find((p) => p && /^[A-Za-z]:[\\/]/.test(p) && ex(p));
    if (hit) out.push({ id: b.id, name: b.name, path: hit, serial: !!b.serial, app: !!b.app });
  }
  return out;
}

export function recommendedBrowser(list) {
  const l = Array.isArray(list) ? list : [];
  const serial = l.find((b) => b.serial);
  return serial ? serial.id : (l[0] ? l[0].id : null);
}

export function openArgs(b, url) {
  if (!b) return [];
  if (b.app && b.serial) return ['--app=' + url];
  return [url];
}

export function openCommand(b, url, platform = process.platform) {
  if (!b || !b.path) return null;
  if (platform !== 'win32') return { cmd: b.path, args: openArgs(b, url) };
  return { cmd: b.path, args: openArgs(b, url) };
}
