// 用途层 v2：不是选择题，是一句话「最初目的」
// 导出：PURPOSE_MAP, PURPOSE_TEMPLATE, PURPOSE_EXAMPLE, hitKinds, weightsFromText,
//       weightsFromPurposes（旧语义保留）, readOrientation, setPurpose, setPurposes

import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { join } from "node:path";

/** 用途映射表（四个类别，契约 §5）。keywords 用来从用户那句话里认出他在意哪块。 */
export const PURPOSE_MAP = {
  exercise: { label: "记录运动", short: "运动", keywords: ["跑", "配速", "公里", "运动", "健身", "锻炼", "马拉松", "步"] },
  sleep: { label: "记录睡眠", short: "睡眠", keywords: ["睡", "失眠", "作息", "熬夜", "起床", "困", "午觉"] },
  diet: { label: "记录饮食", short: "饮食", keywords: ["吃", "餐", "饮食", "卡路里", "体重", "喝"] },
  mood: { label: "记录情绪", short: "情绪", keywords: ["心情", "情绪", "焦虑", "开心", "难过", "压力", "烦"] }
};

/** 填空模板：用户照着填，填完就是「用户最初目的」提示词 */
export const PURPOSE_TEMPLATE = [
  "我想在（什么时候）之前（做成什么）：",
  "现在的情况是（一个具体数字）：",
  "对我来说最关键的一步：",
  "如果只能提醒我一件事，是："
].join("\n");

export const PURPOSE_EXAMPLE = "我想在今年年底前把 5 公里跑进 30 分钟，晚上也想 23:30 前放下手机。现在配速 6'36\"，睡眠常不到 6 小时。";

const round2 = (n) => Math.round(n * 100) / 100;

function baseWeights(cfg) {
  const w = {};
  for (const k of Object.keys(PURPOSE_MAP)) w[k] = cfg.defaultWeight ?? 0.5;
  return w;
}

/** 从一段话里认出涉及哪些类别 */
export function hitKinds(text) {
  const s = String(text || "");
  const out = [];
  for (const [k, meta] of Object.entries(PURPOSE_MAP)) {
    if (meta.keywords.some((kw) => s.includes(kw))) out.push(k);
  }
  return out;
}

/**
 * 三类信号叠出来的权重：
 * 1) 写下目的时提到的类别 -> cfg.purposeWeights（0.9 / 0.8）
 * 2) 后来再说过的话又提到的类别 -> +0.02 每类
 * 3) 使用习惯（近 30 天记录条数占四成以上且不少于 5 条）-> +0.05
 * 上限 1，全都没提到就是 cfg.defaultWeight（0.5 = 不偏）。
 */
export function weightsFromText(text, notes, cfg, stats) {
  const w = baseWeights(cfg);
  const reasons = [];
  const hits = hitKinds(text);
  for (const k of hits) {
    w[k] = cfg.purposeWeights?.[k] ?? cfg.defaultWeight ?? 0.5;
    reasons.push("你写下目的时提到了" + PURPOSE_MAP[k].short + "，权重 " + w[k].toFixed(2));
  }
  const noteHits = [];
  for (const n of notes || []) {
    for (const k of hitKinds(n.text)) if (!noteHits.includes(k)) noteHits.push(k);
  }
  for (const k of noteHits) {
    const next = Math.min(1, round2(w[k] + 0.02));
    if (next > w[k]) {
      w[k] = next;
      reasons.push("你后来又提到过" + PURPOSE_MAP[k].short + "，权重 +0.02");
    }
  }
  // 使用习惯只在用户写过目的之后才参与：没写目的那是 demo 数据的分布，不是他的偏好
  if (String(text || "").trim() && stats && stats.total > 0) {
    for (const k of Object.keys(PURPOSE_MAP)) {
      const n = stats[k] || 0;
      if (n >= 5 && n / stats.total >= 0.4) {
        w[k] = Math.min(1, round2(w[k] + 0.05));
        reasons.push("最近 30 天你记了 " + n + " 条" + PURPOSE_MAP[k].short + "，是记录里最多的一类，权重 +0.05");
      }
    }
  }
  const purposes = Object.keys(PURPOSE_MAP).filter((k) => w[k] > (cfg.defaultWeight ?? 0.5));
  return { weights: w, reasons, purposes };
}

/** 旧语义：直接给用途键算权重（兼容 tests/ui/smoke.mjs 与旧数据） */
export function weightsFromPurposes(purposes, cfg) {
  const w = baseWeights(cfg);
  for (const k of purposes || []) {
    if (Object.hasOwn(PURPOSE_MAP, k)) w[k] = cfg.purposeWeights?.[k] ?? cfg.defaultWeight ?? 0.5;
  }
  return w;
}

/** 读 orientation.json；文件不存在返回 null */
export function readOrientation(dataDir) {
  const filePath = join(dataDir, "orientation.json");
  if (!existsSync(filePath)) return null;
  return JSON.parse(readFileSync(filePath, "utf-8"));
}

function writeOrientation(dataDir, obj) {
  const filePath = join(dataDir, "orientation.json");
  const tempPath = filePath + ".tmp." + process.pid;
  writeFileSync(tempPath, JSON.stringify(obj, null, 2), "utf-8");
  renameSync(tempPath, filePath);
  return obj;
}

/** 写「用户最初目的」：text 是原话，notes 是后来补的话 */
export function setPurpose(dataDir, { text, notes = [], cfg, stats }) {
  const t = String(text || "").trim();
  const calc = weightsFromText(t, notes, cfg, stats);
  return writeOrientation(dataDir, {
    v: 2,
    text: t,
    notes: notes.map((n) => ({ text: String(n.text || ""), at: n.at || new Date().toISOString() })),
    purposes: calc.purposes,
    weights: calc.weights,
    reasons: calc.reasons,
    updatedAt: new Date().toISOString()
  });
}

/** 旧接口：按用途键落盘（v2 文件里 text 记成用途名拼接） */
export function setPurposes(dataDir, purposes, cfg) {
  const keys = [...new Set(purposes || [])];
  const w = weightsFromPurposes(keys, cfg);
  return writeOrientation(dataDir, {
    v: 2,
    text: keys.map((k) => PURPOSE_MAP[k].label).join("、"),
    notes: [],
    purposes: keys,
    weights: w,
    reasons: keys.length ? ["你选了：" + keys.map((k) => PURPOSE_MAP[k].short).join("、")] : [],
    updatedAt: new Date().toISOString()
  });
}
