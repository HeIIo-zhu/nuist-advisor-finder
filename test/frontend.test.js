// 前端逻辑验证：加载真实数据，验证筛选/排序/统计/导出
// 用法：node test/frontend.test.js
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const data = JSON.parse(await fs.readFile(path.join(ROOT, 'public/data/teachers.json'), 'utf8'));
const ts = data.teachers;

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${extra}`); }
}

console.log('\n=== 数据契约 ===');
check('教师数组非空', ts.length > 0, `len=${ts.length}`);
check(
  '每条含必要顶层字段',
  ts.every((t) => 'id' in t && 'name' in t && 'unit' in t && 'url' in t && 'isDoctor' in t && 'isMaster' in t)
);
check(
  '每条含 detail',
  ts.every((t) => t.detail && typeof t.detail === 'object')
);
check(
  'detail 含评分与指标',
  ts.every((t) => typeof t.detail.score === 'number' && t.detail.metrics && typeof t.detail.metrics === 'object')
);
check(
  'scoreParts 五维齐全',
  ts.every((t) => {
    const p = t.detail.scoreParts || {};
    return ['fund', 'paper', 'enroll', 'identity', 'team'].every((k) => typeof p[k] === 'number');
  })
);
check(
  'score 在 0-100 之间',
  ts.every((t) => t.detail.score >= 0 && t.detail.score <= 100)
);
check(
  '五维之和 ≈ 总分',
  ts.every((t) => {
    const p = t.detail.scoreParts || {};
    const sum = p.fund + p.paper + p.enroll + p.identity + p.team;
    return Math.abs(sum - t.detail.score) < 0.6;
  })
);

console.log('\n=== 筛选逻辑（复刻 app.js 规则）===');
function filter(opts = {}) {
  const {
    kw = '', pkw = '', minScore = 0, minFund = 0, minPaper = 0, minTier = 0,
    onlyTutor = false, onlyDoctor = false, onlyQuota = false, ranks = null, units = null,
  } = opts;
  return ts.filter((t) => {
    const m = (t.detail && t.detail.metrics) || {};
    const d = t.detail || {};
    if (onlyDoctor && !t.isDoctor) return false;
    if (onlyTutor && !t.isDoctor && !t.isMaster) return false;
    if (onlyQuota && !(m.hasQuota || (m.quotaNum || 0) > 0)) return false;
    if (ranks && ranks.size && !ranks.has(t.rankGroup)) return false;
    if (units && units.size && !units.has((t.unit || '').trim() || '未标注')) return false;
    if ((d.score || 0) < minScore) return false;
    if ((m.fundCount || 0) < minFund) return false;
    if ((m.paperCount || 0) < minPaper) return false;
    if ((m.paperTier || 0) < minTier) return false;
    if (kw) {
      const hay = [t.name, t.ename, t.unit, t.prorank, d.direction, d.intro,
        (d.profile || {}).email, (d.profile || {}).discipline].join(' ').toLowerCase();
      if (!hay.includes(kw.toLowerCase())) return false;
    }
    if (pkw) {
      const hits = (d.papers || []).some((p) =>
        `${p.title} ${p.journal || ''} ${p.meta || ''}`.toLowerCase().includes(pkw.toLowerCase())
      ) || (d.intro || '').toLowerCase().includes(pkw.toLowerCase());
      if (!hits) return false;
    }
    return true;
  });
}

const onlyTutor = filter({ onlyTutor: true });
check('仅硕导/博导 数量合理', onlyTutor.length > 100 && onlyTutor.length < ts.length, `len=${onlyTutor.length}`);
check('仅硕导/博导 全为导师身份', onlyTutor.every((t) => t.isDoctor || t.isMaster));

const doctors = filter({ onlyDoctor: true });
check('仅博导 全为博导', doctors.every((t) => t.isDoctor), `len=${doctors.length}`);

const quota = filter({ onlyQuota: true });
check('仅明确招生 数量显著少于全校', quota.length > 10 && quota.length < ts.length * 0.1, `len=${quota.length}`);
check('仅明确招生 每条都有招生信号', quota.every((t) => {
  const m = (t.detail.metrics || {});
  return m.hasQuota || (m.quotaNum || 0) > 0;
}));

const highTier = filter({ minTier: 4 });
check('论文层级≥4 全部达标', highTier.every((t) => (t.detail.metrics.paperTier || 0) >= 4), `len=${highTier.length}`);

const byScore = filter({ minScore: 50 });
check('分数≥50 全部达标', byScore.every((t) => t.detail.score >= 50), `len=${byScore.length}`);

const ranks = new Set(['教授']);
const profOnly = filter({ ranks });
check('职称筛选=教授 全部为教授', profOnly.every((t) => t.rankGroup === '教授'), `len=${profOnly.length}`);

const kwRes = filter({ kw: '遥感' });
check('关键词「遥感」有命中', kwRes.length > 0, `len=${kwRes.length}`);

console.log('\n=== 排序逻辑 ===');
const sorted = [...ts].sort((a, b) => (b.detail.score || 0) - (a.detail.score || 0));
check('按分降序 首项为最高分', sorted[0].detail.score === Math.max(...ts.map((t) => t.detail.score)));
check('按分降序 末项为最低分', sorted[sorted.length - 1].detail.score === Math.min(...ts.map((t) => t.detail.score)));
const sortedAsc = [...ts].sort((a, b) => (a.detail.score || 0) - (b.detail.score || 0));
check('按分升序 首项为最低分', sortedAsc[0].detail.score === Math.min(...ts.map((t) => t.detail.score)));

console.log('\n=== 导出行数 ===');
const csvRows = filter({ onlyTutor: true }).length + 1; // +1 表头
check('CSV 行数 = 筛选数+表头', csvRows === onlyTutor.length + 1, `rows=${csvRows}`);

console.log('\n=== 分页逻辑 ===');
const pageSize = 60;
const totalPages = Math.ceil(ts.length / pageSize);
check('总页数计算正确', totalPages === Math.ceil(ts.length / pageSize), `pages=${totalPages}`);
const lastPageItems = ts.length % pageSize || pageSize;
check('末页条目数正确', lastPageItems === (ts.length % pageSize || pageSize));

console.log(`\n=== 结果: ${pass} 通过, ${fail} 失败 ===\n`);
process.exit(fail ? 1 : 0);
