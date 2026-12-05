// 基于已有抓取结果重新计算评分（不重新抓取）
// 用法：node src/rescore.js [--in=public/data/teachers.json] [--out=public/data/teachers.json]
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeScore,
  rankLevel,
  detectHonors,
} from './scoring.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  })
);
const IN = path.resolve(ROOT, args.in || 'public/data/teachers.json');
const OUT = path.resolve(ROOT, args.out || 'public/data/teachers.json');

const data = JSON.parse(await fs.readFile(IN, 'utf8'));
let changed = 0;

for (const t of data.teachers) {
  const d = t.detail;
  if (!d) continue;

  const m = d.metrics || {};

  // 荣誉重算（基于简介正文 + 全文）
  const honors = detectHonors(`${d.intro || ''}`);
  const honorWeight = honors.reduce((s, h) => s + h.weight, 0);
  if (JSON.stringify(honors.map((h) => h.key)) !== JSON.stringify((d.honors || []).map((h) => h.key))) {
    changed++;
  }
  d.honors = honors.map((h) => ({ key: h.key, label: h.label }));

  // 分数重算
  const { total, parts } = computeScore({
    ...m,
    honorWeight,
    rankLevel: rankLevel((d.profile || {}).title || t.prorank),
    isDoctor: t.isDoctor,
    isMaster: t.isMaster,
  });
  d.score = total;
  d.scoreParts = parts;
  m.honorWeight = honorWeight;
}

data.meta.rescoredAt = new Date().toISOString();
await fs.writeFile(OUT, JSON.stringify(data, null, 2), 'utf8');
console.log(`[rescore] 已重算 ${data.teachers.length} 条，${changed} 条荣誉有变化 -> ${OUT}`);
