// 事实层：从跑步记录算 D1/D2/D3 三条「指定发现」。
// 纯函数、零依赖、不读盘：rows/events、cfg（看板/config.json）、todayISO 都由调用方传入。
// 导出：fmtPace, fmtDate, runRows, findD1, findD2, findD3, findAll（签名见 CONTRACT.md §6）
//
// 约定
// - 发现窗口 = 传入的全部记录。本文件没有「范围」概念（契约 §1 #3），界面切 今天/7 天/30 天 不影响这里。
// - 阈值只来自 cfg，不设默认值：cfg 缺键直接抛 TypeError，不让「没配置」悄悄变成「不设限」。
// - 只陈述事实，不评价（契约 §1 #5 #7）。

const RUN_KIND = "activity";
const RUN_TYPE = "跑步";
const OBSERVED = new Set(["measured", "estimated"]); // §2 sourceClass：measured/estimated → observed
const PACE_METRIC = "paceSecPerKm";

// 单位换算与显示精度，不是业务阈值
const SEC_PER_MIN = 60;
const MS_PER_DAY = 86400000;
const MONTHS_PER_YEAR = 12;
const RATIO_DECIMALS = 2;
const RATIO_SCALE = 10 ** RATIO_DECIMALS;
const PAD = 2;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/;

function splitDate(iso, label) {
  const m = DATE_RE.exec(typeof iso === "string" ? iso : "");
  if (!m) throw new TypeError(`${label} 需要以 YYYY-MM-DD 开头的日期，收到：${String(iso)}`);
  const [, year, month, day] = m;
  return { year, month, day };
}

function dayNumber(iso, label) {
  const { year, month, day } = splitDate(iso, label);
  return Date.UTC(Number(year), Number(month) - 1, Number(day)) / MS_PER_DAY;
}

function monthKey(iso) {
  const { year, month } = splitDate(iso, "at");
  return `${year}-${month}`;
}

function monthNo(key) {
  return Number(key.split("-").pop());
}

function prevMonthKey(key) {
  const [y, m] = key.split("-").map(Number);
  const idx = y * MONTHS_PER_YEAR + (m - 1) - 1;
  const py = Math.floor(idx / MONTHS_PER_YEAR);
  const pm = (idx % MONTHS_PER_YEAR) + 1;
  return `${py}-${String(pm).padStart(PAD, "0")}`;
}

function need(cfg, key) {
  const v = cfg?.[key];
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
    throw new TypeError(`config.${key} 缺失或不是非负数（阈值只能来自 config.json）`);
  }
  return v;
}

function byAt(a, b) {
  const ta = Date.parse(a.at);
  const tb = Date.parse(b.at);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
  return a.at < b.at ? -1 : a.at > b.at ? 1 : 0;
}

// 只留有日期、有正配速的行，按时间升序；返回新数组，不改入参
function tidy(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r && typeof r.at === "string" && DATE_RE.test(r.at) && Number.isFinite(r.paceSecPerKm) && r.paceSecPerKm > 0)
    .sort(byAt);
}

/** 秒/公里 → m'ss"，小数秒四舍五入（先取整再拆分，所以 359.6 → 6'00"） */
export function fmtPace(sec) {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec < 0) {
    throw new TypeError(`fmtPace 需要非负有限数，收到：${String(sec)}`);
  }
  const total = Math.round(sec);
  const m = Math.floor(total / SEC_PER_MIN);
  const s = total % SEC_PER_MIN;
  return `${m}'${String(s).padStart(PAD, "0")}"`;
}

/** ISO 时间/日期 → "MM-DD"。按字符串里写的本地日期取，不经时区换算 */
export function fmtDate(iso) {
  const { month, day } = splitDate(iso, "fmtDate 的参数");
  return `${month}-${day}`;
}

/** 事件 → 跑步行。只取 observed（measured/estimated）、kind=activity、type=跑步、配速为正有限数的事件；按时间升序 */
export function runRows(events) {
  const rows = [];
  for (const e of Array.isArray(events) ? events : []) {
    if (!e || e.kind !== RUN_KIND || !OBSERVED.has(e.confidence)) continue;
    const v = e.value;
    if (!v || v.type !== RUN_TYPE) continue;
    const pace = v[PACE_METRIC];
    if (!Number.isFinite(pace) || pace <= 0) continue;
    if (typeof e.at !== "string" || !DATE_RE.test(e.at)) continue;
    rows.push({ at: e.at, paceSecPerKm: pace, distanceKm: Number.isFinite(v.distanceKm) ? v.distanceKm : null });
  }
  return rows.sort(byAt);
}

/** D1：全部记录里最快与最慢各是哪天，差几倍（max/min，保留两位）。同配速并列时取较早那次 */
export function findD1(rows, cfg) {
  const minN = need(cfg, "d1MinN");
  const list = tidy(rows);
  if (list.length === 0 || list.length < minN) {
    return { id: "D1", ok: false, status: "insufficient", text: `D1 数据不足：需要至少 ${minN} 条跑步记录，当前 ${list.length} 条。` };
  }
  let fast = list[0];
  let slow = list[0];
  for (const r of list) {
    if (r.paceSecPerKm < fast.paceSecPerKm) fast = r;
    if (r.paceSecPerKm > slow.paceSecPerKm) slow = r;
  }
  const ratio = Math.round((slow.paceSecPerKm / fast.paceSecPerKm) * RATIO_SCALE) / RATIO_SCALE;
  const text = `配速最快那次是 ${fmtDate(fast.at)}（${fmtPace(fast.paceSecPerKm)}），最慢是 ${fmtDate(slow.at)}（${fmtPace(slow.paceSecPerKm)}），差了 ${ratio.toFixed(RATIO_DECIMALS)} 倍。`;
  return {
    id: "D1",
    ok: true,
    text,
    evidence: { n: list.length, metric: PACE_METRIC, min: fast.paceSecPerKm, max: slow.paceSecPerKm, ratio, minAt: fast.at, maxAt: slow.at },
  };
}

/**
 * D2：最近两个「都达标且日历相邻」的月份，比月均配速（算术平均，四舍五入到秒），必须报条数。
 * 达标 = 当月条数 >= d2MinPerMonth；|差| <= d2FlatSeconds 写「基本持平」，否则写「快了/慢了 X 秒」。
 */
export function findD2(rows, cfg) {
  const minPerMonth = need(cfg, "d2MinPerMonth");
  const flatSeconds = need(cfg, "d2FlatSeconds");
  const stats = new Map();
  for (const r of tidy(rows)) {
    const key = monthKey(r.at);
    const s = stats.get(key) ?? { n: 0, sum: 0 };
    s.n += 1;
    s.sum += r.paceSecPerKm;
    stats.set(key, s);
  }
  const qualifies = (key) => stats.has(key) && stats.get(key).n >= minPerMonth;
  const monthStat = (key) => {
    const s = stats.get(key);
    return { key, n: s.n, avgPace: Math.round(s.sum / s.n) };
  };

  for (const later of [...stats.keys()].sort().reverse()) {
    const earlier = prevMonthKey(later);
    if (!qualifies(later) || !qualifies(earlier)) continue;
    const a = monthStat(earlier);
    const b = monthStat(later);
    const delta = Math.abs(b.avgPace - a.avgPace);
    const verdict = delta <= flatSeconds ? "基本持平" : `${b.avgPace < a.avgPace ? "快了" : "慢了"} ${delta} 秒`;
    const text = `${monthNo(a.key)} 月平均配速 ${fmtPace(a.avgPace)}，${monthNo(b.key)} 月 ${fmtPace(b.avgPace)}，${verdict}。（${monthNo(a.key)} 月 ${a.n} 次，${monthNo(b.key)} 月 ${b.n} 次）`;
    return { id: "D2", ok: true, text, evidence: { keys: [a.key, b.key], months: [a, b], deltaSeconds: delta, verdict } };
  }
  return { id: "D2", ok: false, status: "insufficient", text: `D2 数据不足：需要相邻两个月各至少 ${minPerMonth} 条跑步记录。` };
}

/**
 * D3：距上次跑步的日历天数 >= d3GapDays 才提示；历史少于 d3MinN 条不提示（insufficient）。
 * 「今天」由调用方传入（todayISO），不读系统时间。
 */
export function findD3(rows, cfg, todayISO) {
  const minN = need(cfg, "d3MinN");
  const gapThreshold = need(cfg, "d3GapDays");
  const today = dayNumber(todayISO, "todayISO");
  const list = tidy(rows);
  if (list.length === 0 || list.length < minN) {
    return { id: "D3", ok: false, status: "insufficient", text: `D3 数据不足：需要至少 ${minN} 条跑步记录，当前 ${list.length} 条。` };
  }
  const last = list[list.length - 1];
  const gapDays = today - dayNumber(last.at, "at");
  const evidence = { gapDays, lastAt: last.at };
  if (gapDays < gapThreshold) {
    const text = gapDays < 0
      ? `最近一次跑步（${fmtDate(last.at)}）晚于今天，暂不提示。`
      : `距离上次跑步 ${gapDays} 天，未满 ${gapThreshold} 天，暂不提示。`;
    return { id: "D3", ok: false, status: "not_triggered", text, evidence };
  }
  return { id: "D3", ok: true, text: `距离上次跑步已经 ${gapDays} 天了（上次 ${fmtDate(last.at)}）。`, evidence };
}

/** 三条发现一起算：items 放出结果的，insufficient 放没出的（含 not_triggered，用 status 区分） */
export function findAll(rows, cfg, todayISO) {
  const all = [findD1(rows, cfg), findD2(rows, cfg), findD3(rows, cfg, todayISO)];
  return { items: all.filter((d) => d.ok), insufficient: all.filter((d) => !d.ok) };
}
