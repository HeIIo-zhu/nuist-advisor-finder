// 深度抓取：拉取全校教师名录 + 逐人抓主页/论文/项目/招生，产出结构化 JSON
// 用法：node src/scrape.js [--college=1109] [--limit=50] [--detail] [--out=public/data/teachers.json]

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fetchAllTeachers,
  httpGet,
  extractColumnIds,
  extractIntro,
  extractIntroBox,
  extractTabPanels,
  unmaskEmail,
  parseProfileFields,
  parseListCount,
  parsePaperEntries,
  parseProjectEntries,
  parseEnrollmentEntries,
  fetchAllPages,
  htmlToText,
  compact,
  sleep,
  BASE,
} from './fetcher.js';
import {
  classifyFund,
  classifyRole,
  classifyStatus,
  classifyPaper,
  parseEnrollment,
  parseStudentScale,
  parseSelfReportedStats,
  fundLevelFromNamed,
  tierFromSelfReport,
  detectHonors,
  computeScore,
  rankLevel,
  rankGroup,
  PAPER_TIERS,
} from './scoring.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  })
);

const COLLEGE = args.college ? Number(args.college) : 0;
const LIMIT = args.limit ? Number(args.limit) : 0;
const WITH_DETAIL = !!args.detail;
const OUT = path.resolve(ROOT, args.out || 'public/data/teachers.json');
const CONCURRENCY = Number(args.concurrency || 6);

const log = (...a) => console.log('[scrape]', ...a);

// ---------- 并发控制 ----------
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = idx++;
      if (i >= items.length) break;
      try {
        results[i] = await fn(items[i], i);
      } catch (e) {
        results[i] = { ...items[i], _error: e.message };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

// ---------- 单个教师详情抓取 ----------
async function fetchDetail(row) {
  const username = (row.url.match(/faculty\.nuist\.edu\.cn\/([^/]+)\//) || [])[1];
  const base = username ? `${BASE}/${username}/zh_CN` : null;
  if (!base) return { ...row, detail: null };

  const out = { ...row, detail: {} };

  // 1) 主页
  let homeHtml = '';
  try {
    homeHtml = await httpGet(`${base}/index.htm`);
  } catch (e) {
    out.detail.error = `主页抓取失败: ${e.message}`;
    return out;
  }
  const cols = extractColumnIds(homeHtml);
  const panels = extractTabPanels(homeHtml);
  const introBox = extractIntroBox(homeHtml);
  const intro = introBox || extractIntro(homeHtml);
  const profile = parseProfileFields(homeHtml);
  const homeText = htmlToText(homeHtml);
  const homeCompact = compact(homeHtml);

  const introCompact = compact(intro);

  // 项目：从「科研项目」列表页（含全部分页）+ 主页简介双重提取
  const projects = [];
  let projectListCount = 0;
  if (cols.kyxm) {
    try {
      const { items, count } = await fetchAllPages(base, 'kyxm', cols.kyxm, parseProjectEntries);
      projectListCount = count;
      for (const p of items) {
        const fund = classifyFund(`${p.title} ${p.agency} ${p.raw}`);
        projects.push({
          title: p.title,
          agency: p.agency,
          role: p.role || classifyRole(p.raw),
          status: p.status || classifyStatus(p.raw),
          amount: p.amount,
          fundLevel: fund ? fund.level : 0,
          fundName: fund ? fund.name : '其他/未标注',
          endDate: p.endDate,
        });
      }
    } catch (e) {
      /* 项目页缺失属正常 */
    }
  }
  // 补充：主页简介里逐条扫描项目条目（仅当列表页无数据时启用）
  // 严格条件：必须形如「N.国家自然科学基金委员会,面上项目,编号,...」，避免把整段简介误判为单个项目
  if (projects.length === 0) {
    for (const seg of introCompact.split(/(?=\d{1,2}\.\s*[\u4e00-\u9fa5])/)) {
      if (!/^\d{1,2}\.\s*[\u4e00-\u9fa5]/.test(seg)) continue;
      if (!/基金|研发计划|专项|项目|课题/.test(seg)) continue;
      const fund = classifyFund(seg);
      if (!fund) continue;
      // 排除过长的段落（整段简介）
      if (seg.length > 220) continue;
      const amt = (seg.match(/(\d+(?:\.\d+)?)\s*万/) || ['', ''])[1];
      projects.push({
        title: seg.replace(/\s+/g, '').slice(0, 180),
        agency: fund.name,
        role: classifyRole(seg),
        status: classifyStatus(seg),
        amount: amt,
        fundLevel: fund.level,
        fundName: fund.name,
        endDate: '',
      });
    }
  }

  // 论文（含全部分页）
  const papers = [];
  let paperListCount = 0;
  if (cols.lwcg) {
    try {
      const { items, count } = await fetchAllPages(base, 'lwcg', cols.lwcg, parsePaperEntries);
      paperListCount = count;
      for (const p of items) {
        const tier = classifyPaper(`${p.title} ${p.journal} ${p.meta}`, p.journal);
        papers.push({
          title: p.title,
          meta: p.meta,
          journal: p.journal,
          year: p.year,
          tier: tier ? tier.tier : 0,
          tierLabel: tier ? tier.label : '未识别',
        });
      }
    } catch (e) {
      /* 忽略 */
    }
  }
  // 补充：主页里 "发表SCI论文36篇" 之类统计
  const statPapers = (homeCompact.match(/发表[^。]{0,30}?(\d{1,3})\s*篇/) || [])[1];

  // 招生信息
  let enrollText = '';
  if (cols.zsxx) {
    try {
      const html = await httpGet(`${base}/zsxx/${cols.zsxx}/list/index.htm`);
      const rows = parseEnrollmentEntries(html);
      // 过滤导航/页脚噪声
      const clean = rows.filter(
        (r) =>
          r.length > 8 &&
          !/当前位置|共\d+条|首页|上页|下页|尾页|网络信息中心|NUIST备/i.test(r)
      );
      if (clean.length) enrollText = clean.join('\n');
    } catch (e) {
      /* 忽略 */
    }
  }
  if (!enrollText || enrollText.length < 8) {
    // 兜底：从个人简介块里取「研究生招生信息」段落
    const m = introBox.match(/研究生招生信息[:：]([\s\S]{0,500}?)(?=注：|确认|团队现状|$)/);
    if (m) enrollText = m[1].trim();
    else {
      const m2 = homeText.match(/研究生招生信息[:：]([\s\S]{0,500}?)(?=注：|确认|团队现状|$)/);
      if (m2) enrollText = m2[1].trim();
    }
    // 去掉导航栏目名残留
    if (enrollText) {
      enrollText = enrollText
        .replace(/首页|科学研究|研究领域|论文成果|著作成果|科研项目|教学研究|教学资源|授课信息|教学成果|获奖信息|招生信息|学生信息|我的相册|教师博客|English/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }
  }
  const enrollment = parseEnrollment(enrollText);

  // 团队规模：主页简介 + 学生信息页
  let studentText = introCompact;
  if (cols.xsxx) {
    try {
      const html = await httpGet(`${base}/xsxx/${cols.xsxx}/list/index.htm`);
      studentText += ' ' + compact(html);
    } catch (e) {
      /* 忽略 */
    }
  }
  const students = parseStudentScale(studentText);
  const honors = detectHonors(`${introCompact} ${homeCompact}`);

  // 自述型硬指标（简介里直接写明的数字，最权威）
  // 仅基于个人简介正文做自述统计，避免把导航栏「招生信息」等栏目名误判为招生信号
  const selfStats = parseSelfReportedStats(introCompact);

  // 汇总硬指标
  // 层级只在「确有项目证据」时才有意义：
  //   1) 列表页有项目明细 -> 用明细最大层级
  //   2) 无明细但自述明确说"国家X项" -> 用汇总层级
  //   3) 无明细也无汇总 -> 层级为 0（不因主页别处提到基金名而推断）
  const fundLevel = projects.length
    ? Math.max(...projects.map((p) => p.fundLevel))
    : (selfStats.aggFundLevel || 0);
  const namedLevel = fundLevelFromNamed(selfStats.namedFunds || []);
  // 国家级项目数：明细可数则用明细；否则用自述的汇总数
  const fundCount = Math.max(
    projects.filter((p) => p.fundLevel >= 4).length,
    projects.length ? 0 : (selfStats.fundCount || 0)
  );
  const fundTotal = Math.max(projects.length, selfStats.fundCount || 0);
  const fundHosted = projects.filter((p) => /主持|负责人|首席/.test(p.role)).length;
  const paperTier = Math.max(
    papers.length ? Math.max(...papers.map((p) => p.tier)) : 0,
    tierFromSelfReport(selfStats)
  );
  const paperT4 = Math.max(
    papers.filter((p) => p.tier >= 3).length,
    selfStats.topPapers || selfStats.aPapers || 0
  );
  const paperCount = Math.max(
    papers.length,
    statPapers ? Number(statPapers) : 0,
    selfStats.paperCount || 0
  );

  const isDoctor = /博士生导师/.test(row.doctorTutor || '');
  const isMaster = !isDoctor && /硕士生导师/.test(row.gtutor || '');

  const metrics = {
    fundLevel,
    fundCount,
    fundTotal,
    fundHosted,
    paperTier,
    paperT4,
    paperCount,
    hasQuota: enrollment.hasQuota || selfStats.hasQuota,
    quotaNum: Math.max(enrollment.quotaNum || 0, selfStats.quotaNum || 0),
    isDoctor,
    isMaster,
    // 官网导师字段为空，但主页自述招研究生/带团队（如「欢迎研究生加入本团队」）
    selfTutor: !isDoctor && !isMaster && !!selfStats.selfTutorSignal,
    rankLevel: rankLevel(profile.title || row.prorank),
    honorWeight: honors.reduce((s, h) => s + h.weight, 0),
    students:
      students.master +
      students.bachelor +
      students.team +
      (selfStats.currentStudents || 0) +
      (selfStats.graduated || 0),
    citations: selfStats.citations || 0,
    hIndex: selfStats.hIndex || 0,
    clicks: row.clickTimes || 0,
  };
  const { total, parts } = computeScore(metrics);

  out.detail = {
    username,
    profile: { ...profile, title: profile.title || row.prorank, unit: profile.unit || row.unit },
    intro: intro.slice(0, 1200),
    panels: Object.fromEntries(
      Object.entries(panels).map(([k, v]) => [k, v.slice(0, 1500)])
    ),
    direction: extractDirection(`${introBox} ${homeText}`, panels),
    papers: papers.slice(0, 60),
    paperListCount,
    projectListCount,
    statPapers: statPapers ? Number(statPapers) : 0,
    projects: projects.slice(0, 30),
    enrollment,
    enrollText: enrollText.slice(0, 800),
    students,
    selfStats,
    honors: honors.map((h) => ({ key: h.key, label: h.label })),
    metrics,
    namedFundLevel: namedLevel,
    score: total,
    scoreParts: parts,
  };
  return out;
}

/**
 * 抽研究方向。多来源按可靠性排序：
 *   1) 主页「研究方向」独立面板（最权威）
 *   2) 简介中的「研究方向：xxx」
 *   3) 简介中的「主要从事 / 主要研究方向 xxx」
 */
function extractDirection(text = '', panels = {}) {
  // 1) 独立面板
  const panel = (panels['研究方向'] || '').trim();
  if (panel && panel.length > 2) {
    // 面板里常是多行，取前几行合并
    const lines = panel
      .split(/\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 1 && !/^暂无内容$/.test(s))
      .slice(0, 3);
    if (lines.length) return lines.join(' / ').slice(0, 200);
  }
  // 2) 简介中的显式字段（需在碰到档案字段前截断）
  const t = text.replace(/\s+/g, ' ');
  const m = t.match(/研究方向[:：]\s*([^|。；;]{2,180})/);
  if (m && m[1].trim()) {
    const cut = m[1].split(
      /办公地点|联系方式|邮箱|性别|职称|所在单位|入职时间|毕业院校|学位|学历|学科[:：]|其他联系方式|个人简介/
    )[0].trim();
    if (cut.length > 1) return cut.slice(0, 180);
  }
  // 3) 「主要从事 xxx」
  const m2 = t.match(/主要(?:从事|致力于|开展)\s*([^。；;|]{2,150})/);
  if (m2 && m2[1].trim()) return m2[1].trim().slice(0, 180);
  const m3 = t.match(/主要研究方向(?:是|为|包括)?[:：]?\s*([^|。；;]{2,150})/);
  if (m3 && m3[1].trim()) return m3[1].trim().slice(0, 180);
  // 4) 学科字段兜底
  const m4 = t.match(/学科[:：]\s*([^|]{2,120})/);
  if (m4 && m4[1].trim()) {
    const cut = m4[1]
      .split(/办公地点|联系方式|邮箱|性别|职称|所在单位|入职时间|毕业院校|学位|学历|个人简介/)
      [0].trim();
    if (cut.length > 1) return cut.slice(0, 120);
  }
  return '';
}

// ---------- 学院/学科字典 ----------
async function fetchTaxonomy() {
  const [dw, xk] = await Promise.all([
    httpGet(`${BASE}/dwlist.jsp?urltype=tree.TreeTempUrl&wbtreeid=1021`),
    httpGet(`${BASE}/xuekelist.jsp?urltype=tree.TreeTempUrl&wbtreeid=1022`),
  ]);
  const parse = (html) => {
    const map = new Map();
    const re = /id=(\d+)&lang=zh_CN[^>]*>([^<]+)<\/a>/g;
    let m;
    while ((m = re.exec(html))) map.set(Number(m[1]), m[2].trim());
    return [...map].map(([id, name]) => ({ id, name }));
  };
  return { colleges: parse(dw), disciplines: parse(xk) };
}

// ---------- 主流程 ----------
async function main() {
  const t0 = Date.now();
  log('拉取学院/学科字典...');
  const taxonomy = await fetchTaxonomy();
  log(`学院 ${taxonomy.colleges.length} 个，学科 ${taxonomy.disciplines.length} 个`);

  log('拉取教师名录...');
  const { total, teachers } = await fetchAllTeachers({
    collegeid: COLLEGE,
    onProgress: (p) =>
      log(`  第 ${p.page}/${p.totalPage} 页，已取 ${p.fetched}/${p.total}`),
  });
  log(`名录共 ${total} 人`);

  let list = teachers;
  if (LIMIT > 0) {
    list = list.slice(0, LIMIT);
    log(`按 LIMIT 截取前 ${list.length} 人`);
  }

  let result = list.map((t) => ({
    id: t.a,
    name: t.name,
    ename: t.ename,
    sex: t.sex,
    unit: t.unit,
    prorank: t.prorank,
    gtutor: t.gtutor,
    doctorTutor: t.doctorTutor,
    academicians: t.academician,
    url: t.url,
    clicks: t.clickTimes,
    praises: t.tspraisecount,
    rankGroup: rankGroup(t.prorank),
    isDoctor: /博士生导师/.test(t.doctorTutor || ''),
    isMaster: !/博士生导师/.test(t.doctorTutor || '') && /硕士生导师/.test(t.gtutor || ''),
  }));

  if (WITH_DETAIL) {
    log(`开始抓取详情（并发 ${CONCURRENCY}）...`);
    let done = 0;
    result = await mapLimit(result, CONCURRENCY, async (t) => {
      const d = await fetchDetail(t);
      done++;
      if (done % 25 === 0) log(`  详情 ${done}/${result.length}`);
      return d;
    });
    log('详情抓取完成');
  }

  const payload = {
    meta: {
      generatedAt: new Date().toISOString(),
      source: `${BASE}/fljs.jsp?urltype=tree.TreeTempUrl&wbtreeid=1023`,
      totalListed: total,
      fetched: result.length,
      withDetail: WITH_DETAIL,
      elapsedSec: Math.round((Date.now() - t0) / 1000),
    },
    taxonomy,
    teachers: result,
  };

  await fs.mkdir(path.dirname(OUT), { recursive: true });
  await fs.writeFile(OUT, JSON.stringify(payload, null, 2), 'utf8');
  log(`已写入 ${OUT}  (${result.length} 条, 用时 ${payload.meta.elapsedSec}s)`);
}

main().catch((e) => {
  console.error('[scrape] 失败:', e);
  process.exit(1);
});
