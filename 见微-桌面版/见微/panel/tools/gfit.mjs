// tools/gfit.mjs —— 把 Google Fit（Takeout）活动 CSV 读成见微事件。
// 只认导出表头；一行一个活动。零依赖，不改历史、不写盘（写盘交给调用方）。
const HEAD = ['Start time', 'End time', 'Activity type', 'Duration (ms)', 'Distance (m)', 'Calories (kcal)'];

function splitLine(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

const normTime = (s) => {
  const t = String(s || '').trim();
  // "2026-08-05 06:50:00" / "2026-08-05T06:50:00+08:00"
  const m = t.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  return m ? { date: m[1], hhmm: m[2] } : null;
};

export function parseGoogleFitCsv(text) {
  const lines = String(text || '').split(/\r?\n/).filter((l) => l.trim());
  const events = [], bad = [];
  if (!lines.length) return { events, bad };
  const head = splitLine(lines[0]).map((s) => s.trim());
  const col = (name) => head.indexOf(name);
  const cStart = col('Start time'), cType = col('Activity type');
  const cDur = col('Duration (ms)'), cDist = col('Distance (m)');
  if (cStart < 0 || cType < 0 || cDur < 0 || cDist < 0) {
    return { events, bad: ['表头缺列，需要 ' + HEAD.join(' / ')] };
  }
  lines.slice(1).forEach((line, i) => {
    const f = splitLine(line);
    const st = normTime(f[cStart]);
    const seconds = Math.round(Number(f[cDur]) / 1000);
    const meters = Number(f[cDist]);
    const type = String(f[cType] || '').trim();
    if (!st || !(seconds > 0) || !(meters > 0)) { bad.push('第 ' + (i + 2) + ' 行读不出起止/时长/距离'); return; }
    const distanceKm = Math.round(meters / 10) / 100;
    events.push({
      id: 'evt_' + st.date.replace(/-/g, '') + '_gfit' + String(i + 1).padStart(2, '0'),
      externalId: 'gfit:' + st.date.replace(/-/g, '') + 'T' + st.hhmm.replace(':', ''),
      at: st.date + 'T' + st.hhmm + '+08:00',
      kind: 'activity',
      sourceId: 'google-fit-csv',
      confidence: 'measured',
      value: {
        type: /run/i.test(type) ? '跑步' : type,
        minutes: Math.round(seconds / 6) / 10,
        seconds,
        distanceKm,
        paceSecPerKm: Math.round(seconds / distanceKm),
        demo: true,
        source: 'google-fit',
      },
      note: 'demo 数据 · Google Fit 导出',
    });
  });
  return { events, bad };
}
