// live/import-core.mjs —— 收外部事件（手机端见微导出的 events.jsonl / export-*.json）。
// 规则与手机端同一份契约：只追加、不改历史；同 sourceId+externalId 只留一条；更正行照收；不认识的 kind 原样留着。
import { readFile, appendFile, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
export const isCorrection = (e) => e && (e.correction === true || /更正上一条/.test(String(e.note || '')));
export const atDate = (e) => {
  const s = String((e && e.at) || '');
  return isDate(s.slice(0, 10)) ? s.slice(0, 10) : null;
};

export async function readEvents(dir) {
  const f = join(dir, 'events.jsonl');
  if (!existsSync(f)) return [];
  const text = await readFile(f, 'utf8');
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch {}
  }
  return rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

// 文本 → {events, bad}。能吃：单事件、事件数组、{schemaVersion,events} 事件包、JSONL。
export function parseImport(text) {
  const t = String(text || '').trim();
  let obj = null;
  if (/^[[{]/.test(t)) { try { obj = JSON.parse(t); } catch {} }
  let list;
  if (Array.isArray(obj)) list = obj;
  else if (obj && Array.isArray(obj.events)) list = obj.events;
  else if (obj && obj.at) list = [obj];
  else {
    list = [];
    const bad = [];
    for (const line of t.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { list.push(JSON.parse(line)); } catch { bad.push(line.slice(0, 60)); }
    }
    // JSONL 的坏行在下面按对象校验时再计入
    return parseList(list, bad);
  }
  return parseList(list, []);
}

function parseList(list, bad) {
  const events = [];
  for (const e of list) {
    if (!e || typeof e !== 'object' || !atDate(e)) { bad.push(JSON.stringify(e).slice(0, 60)); continue; }
    const c = { ...e };
    c.kind = String(c.kind == null ? '' : c.kind).trim() || 'unknown';
    if (c.value == null || typeof c.value !== 'object' || Array.isArray(c.value)) {
      c.value = c.value == null ? {} : { text: String(c.value) };
    }
    if (!c.id) c.id = 'evt_' + atDate(c).replace(/-/g, '') + '_im' + Math.random().toString(36).slice(2, 8);
    if (!c.sourceId) c.sourceId = 'import';
    if (!c.confidence) c.confidence = 'reported';
    if (!String(c.at).includes('T')) c.at = String(c.at) + 'T00:00:00+08:00';
    events.push(c);
  }
  return { events, bad };
}

// 写进 dataDir/<date>/events.jsonl。返回 {total, added, skipped, bad, days}。
export async function importContent(dataDir, filename, content) {
  const parsed = parseImport(content);
  const byDay = {};
  for (const e of parsed.events) {
    const d = atDate(e);
    (byDay[d] = byDay[d] || []).push(e);
  }
  let added = 0, skipped = 0;
  const days = [];
  for (const date of Object.keys(byDay)) {
    const dir = join(dataDir, date);
    await mkdir(dir, { recursive: true });
    const old = await readEvents(dir);
    const seen = new Set();
    for (const o of old) {
      if (o.id) seen.add('id:' + o.id);
      if (o.externalId) seen.add('ext:' + (o.sourceId || '') + '|' + o.externalId);
    }
    const fresh = [];
    for (const e of byDay[date]) {
      const k1 = 'id:' + e.id;
      const k2 = e.externalId ? 'ext:' + (e.sourceId || '') + '|' + e.externalId : null;
      // 同一条事件（同 id）重复导入：跳过。更正行允许跟被更正行共用 externalId，所以只按 id 去重。
      if (seen.has(k1)) { skipped++; continue; }
      if (!isCorrection(e) && k2 && seen.has(k2)) { skipped++; continue; }
      seen.add(k1);
      if (e.externalId) seen.add('ext:' + (e.sourceId || '') + '|' + e.externalId);
      fresh.push(e);
    }
    if (fresh.length) {
      await appendFile(join(dir, 'events.jsonl'), fresh.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
      added += fresh.length;
      days.push(date);
    }
  }
  return { ok: true, filename, total: parsed.events.length, added, skipped, bad: parsed.bad.length, days };
}

export async function listDays(dataDir) {
  if (!existsSync(dataDir)) return [];
  return (await readdir(dataDir)).filter(isDate).sort();
}
