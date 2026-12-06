// 在已有抓取数据上重跑自述解析（不重新抓官网），用于修复解析规则后的数据升级。
// 用法：node scripts/rescan-selfstats.js [--dry]
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSelfReportedStats, computeScore, rankLevel, fundLevelFromNamed, tierFromSelfReport } from '../src/scoring.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.resolve(ROOT, 'public/data/teachers.json');
const dry = process.argv.includes('--dry');

const data = JSON.parse(await fs.readFile(FILE, 'utf8'));
let quotaChanged = 0;
let paperChanged = 0;
let fundChanged = 0;
let selfTutorAdded = 0;

for (const t of data.teachers) {
  const d = t.detail;
  if (!d || !d.intro) continue;
  const s = parseSelfReportedStats(d.intro);
  const m = d.metrics || {};

  // 论文数：明细优先，自述兜底
  const newPaper = Math.max(
    (d.papers || []).length,
    Number(d.statPapers) || 0,
    s.paperCount || 0
  );
  if (newPaper !== m.paperCount) paperChanged++;

  // 自述招生信号（与页面招生栏正信号合并）
  const newQuota = !!(d.enrollment && d.enrollment.hasQuota) || !!s.hasQuota;
  if (newQuota !== m.hasQuota) quotaChanged++;

  const isDoctor = /博士生导师/.test(t.doctorTutor || '');
  const isMaster = !isDoctor && /硕士生导师/.test(t.gtutor || '');
  const selfTutor = !isDoctor && !isMaster && !!s.selfTutorSignal;
  if (selfTutor && !m.selfTutor) selfTutorAdded++;

  if (newQuota) m.hasQuota = true;
  m.quotaNum = Math.max((d.enrollment && d.enrollment.quotaNum) || 0, s.quotaNum || 0);
  m.paperCount = newPaper;
  if (s.paperCount && newPaper === s.paperCount) m.paperTier = Math.max(m.paperTier || 0, tierFromSelfReport(s));
  m.selfTutor = selfTutor;
  d.selfStats = s;

  const namedLevel = fundLevelFromNamed(s.namedFunds || []);
  if (namedLevel > (m.fundLevel || 0)) {
    m.fundLevel = namedLevel;
    fundChanged++;
  }

  const { total, parts } = computeScore({
    ...m,
    honorWeight: m.honorWeight || 0,
    rankLevel: rankLevel((d.profile || {}).title || t.prorank),
    isDoctor,
    isMaster,
  });
  d.score = total;
  d.scoreParts = parts;
}

console.log(`[rescan] 招生信号变化 ${quotaChanged} 人，论文数变化 ${paperChanged} 人，` +
  `基金层级提升 ${fundChanged} 人，新增自述带生 ${selfTutorAdded} 人`);

if (!dry) {
  await fs.writeFile(FILE, JSON.stringify(data, null, 2), 'utf8');
  console.log(`[rescan] 已写回 ${FILE}`);
} else {
  console.log('[rescan] dry-run，未写回');
}
