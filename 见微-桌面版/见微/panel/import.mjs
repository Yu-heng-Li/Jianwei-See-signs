#!/usr/bin/env node
// live/import.mjs —— 命令行收事件（手机端见微导出的 events.jsonl / export-*.json）。
// 用法: node live/import.mjs <文件...> [--data live/data]
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importContent } from './import-core.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const di = args.indexOf('--data');
const dataDir = di >= 0 ? args[di + 1] : join(here, 'data');
const files = args.filter((a, i) => !a.startsWith('--') && (di < 0 || i !== di + 1));

if (!files.length) {
  console.log('用法: node live/import.mjs <events.jsonl|export-*.json>... [--data 数据目录]');
  process.exit(1);
}

let added = 0, skipped = 0, bad = 0;
for (const f of files) {
  try {
    const r = await importContent(dataDir, f, await readFile(f, 'utf8'));
    added += r.added; skipped += r.skipped; bad += r.bad;
    console.log(f + '：新收 ' + r.added + ' 条，重复跳过 ' + r.skipped + ' 条，坏行 ' + r.bad + (r.days.length ? ' → ' + r.days.join(', ') : ''));
  } catch (e) {
    console.error(f + '：读不了 —— ' + (e && e.message || e));
    process.exitCode = 1;
  }
}
console.log('合计：新收 ' + added + '，重复 ' + skipped + '，坏行 ' + bad + ' → ' + dataDir);
