// 南信大教师主页平台（VSB）抓取核心
// 数据源：faculty.nuist.edu.cn

import dns from 'node:dns';
import net from 'node:net';

// 跨境环境（如 GitHub Actions）修复：Node 的 autoSelectFamily 单地址连接尝试默认仅 250ms，
// 而连国内站点常需 1~2 秒，会在 250ms 就被判 ETIMEDOUT（同机 curl 用系统默认超时则正常）。
// 这里强制 IPv4 优先并关闭 autoSelectFamily，行为与 curl 一致。
dns.setDefaultResultOrder('ipv4first');
if (typeof net.setDefaultAutoSelectFamily === 'function') net.setDefaultAutoSelectFamily(false);

const BASE = 'https://faculty.nuist.edu.cn';
const LIST_PAGE = `${BASE}/fljs.jsp?urltype=tree.TreeTempUrl&wbtreeid=1023`;
const SEARCH_API = `${BASE}/system/resource/tsites/advancesearch.jsp`;

const VIEW_ID = 213557;
const SITE_OWNER = 1551527190;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const HEADERS = {
  'User-Agent': UA,
  Referer: LIST_PAGE,
  'Accept-Language': 'zh-CN,zh;q=0.9',
};

async function httpGet(url, { timeout = 30000, retries = 3 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt < retries; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeout);
    try {
      const res = await fetch(url, { headers: HEADERS, signal: ac.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) {
      lastErr = e;
      if (attempt < retries - 1) {
        await sleep(600 * (attempt + 1) + Math.random() * 400);
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** HTML 实体解码 */
export function decodeEntities(s = '') {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&ldquo;/g, '“')
    .replace(/&rdquo;/g, '”')
    .replace(/&mdash;/g, '—')
    .replace(/&hellip;/g, '…')
    .replace(/&middot;/g, '·')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

/** 去除标签，得到纯文本（保留分隔符便于切分） */
export function htmlToText(html = '') {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h\d|td)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

/** 去除全部空白，压缩为一行（用于「个人简介」等长段落做关键词匹配） */
export function compact(html = '') {
  return htmlToText(html).replace(/\s+/g, '');
}

// ---------- 列表接口 ----------

/**
 * 调用 advancesearch.jsp 接口。
 * @param {object} opts
 * @param {number} opts.collegeid 学院 id，0=全部
 * @param {number} opts.disciplineid 学科 id，0=全部
 * @param {number} opts.pageindex 页码，从 1 开始
 * @param {number} opts.pagesize 每页条数，服务端上限 100
 * @param {string} opts.teacherName 姓名/拼音
 * @param {string} opts.searchDirection 研究方向
 */
export async function searchTeachers({
  collegeid = 0,
  disciplineid = 0,
  pageindex = 1,
  pagesize = 100,
  teacherName = '',
  searchDirection = '',
} = {}) {
  const params = new URLSearchParams({
    collegeid: String(collegeid),
    disciplineid: String(disciplineid),
    enrollid: '0',
    pageindex: String(pageindex),
    pagesize: String(pagesize),
    rankid: '0',
    degreeid: '0',
    honorid: '0',
    pinyin: '',
    profilelen: '100',
    teacherName,
    searchDirection,
    viewmode: '8',
    viewid: String(VIEW_ID),
    siteOwner: String(SITE_OWNER),
    viewUniqueId: String(VIEW_ID),
    showlang: 'zh_CN',
    ispreview: 'false',
    basenum: '0',
    ellipsis: '...',
    alignright: 'false',
    productType: '0',
    tutorType: '',
  });
  const raw = await httpGet(`${SEARCH_API}?${params}`);
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`列表接口返回非 JSON: ${raw.slice(0, 200)}`);
  }
}

/** 抓取全校（或指定学院）教师名录 */
export async function fetchAllTeachers({ collegeid = 0, disciplineid = 0, onProgress } = {}) {
  const pageSize = 100;
  let page = 1;
  let total = 0;
  let totalPage = 0;
  const all = [];

  while (true) {
    const data = await searchTeachers({ collegeid, disciplineid, pageindex: page, pagesize: pageSize });
    total = data.totalnum;
    totalPage = data.totalpage;
    const rows = data.teacherData || [];
    all.push(...rows);
    onProgress?.({ page, totalPage, fetched: all.length, total });
    if (rows.length === 0 || page >= totalPage) break;
    page += 1;
    await sleep(150);
  }
  return { total, totalPage, teachers: all };
}

// ---------- 详情页解析 ----------

/** 从教师主页 HTML 提取个人主页的各栏目 id（lwcg/kyxm/zsxx 等） */
export function extractColumnIds(html = '') {
  const map = {};
  const re = /href="[^"]*?\/zh_CN\/([a-z]+)\/(\d+)\/list\/index\.htm"/g;
  let m;
  while ((m = re.exec(html))) {
    const [, key, id] = m;
    if (!map[key]) map[key] = id;
  }
  return map;
}

/** 解析主页侧栏的「个人信息」字段 */
export function parseProfileFields(html = '') {
  const text = htmlToText(html);
  const pick = (label) => {
    const re = new RegExp(`${label}[:：]\\s*([^|\\n]{1,60})`);
    const m = text.match(re);
    return m ? m[1].trim() : '';
  };
  return {
    title: pick('职称'),
    sex: pick('性别'),
    unit: pick('所在单位'),
    degree: pick('学位'),
    edu: pick('学历'),
    school: pick('毕业院校'),
    office: pick('办公地点'),
    email: unmaskEmail(text),
    phone: (text.match(/(?:联系方式|办公电话|电话)[:：]?\s*(\d{7,11})/) || [''])[1] || '',
    discipline: (text.match(/学科[:：]([^|]{1,200})/) || [''])[1]?.trim() || '',
  };
}

/** 提取个人简介（长段落，含项目/论文线索） */
export function extractIntro(html = '') {
  const text = htmlToText(html);
  const markers = ['个人简介', '研究方向', '研究领域'];
  let start = -1;
  for (const mk of markers) {
    const i = text.indexOf(mk);
    if (i !== -1 && (start === -1 || i < start)) start = i;
  }
  if (start === -1) return '';
  const body = text.slice(start);
  // 个人简介段落通常到「教育背景」「工作经历」「学术兼职」等为止
  const endM = body.slice(20).search(/教育背景|工作经历|学术兼职|荣誉获奖|代表性论文|科研项目\s*$/m);
  const cut = endM === -1 ? body.length : Math.min(body.length, 20 + endM);
  return body.slice(0, cut).trim();
}

/**
 * 提取「个人简介」正文块（含招生信息、团队现状）。
 * 结构：<div class="main-box1-con-bt">个人简介</div><div class="main-box1-con-box">...</div>
 */
/**
 * 提取「选项卡式」主页（TabbedPanels 模板）中的各个面板内容。
 * 该模板下，主页用 <li class="TabbedPanelsTab">标题</li> + <div class="TabbedPanelsContent">正文</div>
 * 组织，是南信大较常见的版式。
 * @returns {Object<string,string>} 标题 -> 正文纯文本
 */
export function extractTabPanels(html = '') {
  const panels = {};
  const groupIdx = html.indexOf('TabbedPanelsContentGroup');
  if (groupIdx === -1) return panels;

  // 切出内容组
  let start = html.indexOf('>', groupIdx) + 1;
  let depth = 1;
  let pos = start;
  const divRe = /<\/?div\b[^>]*>/gi;
  divRe.lastIndex = start;
  let m;
  while ((m = divRe.exec(html)) && depth > 0) {
    if (m[0][1] === '/') depth -= 1;
    else if (!/\/>$/.test(m[0])) depth += 1;
    pos = m.index + m[0].length;
  }
  const group = html.slice(start, pos);

  // 依次匹配「面板标题」与「面板内容」
  const re = /<div[^>]*class="[^"]*TabbedPanelsContent[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*class="[^"]*TabbedPanelsContent|\s*$)/gi;
  const titles = [...html.matchAll(/class="[^"]*TabbedPanelsTab[^"]*"[^>]*>([\s\S]*?)<\/li>/gi)].map(
    (x) => htmlToText(x[1]).trim()
  );
  let i = 0;
  for (const mm of group.matchAll(re)) {
    const title = titles[i] || `面板${i + 1}`;
    const body = htmlToText(mm[1]).trim();
    if (title && body) panels[title] = body;
    i++;
  }
  return panels;
}

export function extractIntroBox(html = '') {
  // 模板 D：选项卡式主页，取「个人简介」面板
  const panels = extractTabPanels(html);
  if (panels['个人简介'] && panels['个人简介'].length > 30) {
    return panels['个人简介'];
  }
  // 模板 A：main-box1-con-bt / main-box1-con-box
  const m = html.match(
    /main-box1-con-bt[^>]*>\s*个人简介\s*<\/div>\s*<div[^>]*class="[^"]*main-box1-con-box[^"]*"[^>]*>([\s\S]*?)<\/div>/i
  );
  if (m) return htmlToText(m[1]).trim();
  // 模板 B：任意容器后就近取正文（新版模板）
  const m2 = html.match(/个人简介\s*<\/div>\s*<div[^>]*>([\s\S]{20,20000}?)<\/div>/i);
  if (m2) {
    const t = htmlToText(m2[1]).trim();
    if (t.length > 20) return t;
  }
  // 模板 C：纯文本中的「个人简介」段落
  const text = htmlToText(html);
  const i = text.indexOf('个人简介');
  if (i !== -1) {
    const body = text.slice(i + 4);
    const endM = body.search(/教育背景|工作经历|学术兼职|荣誉获奖|代表性论文|科研项目\s*$/m);
    return (endM === -1 ? body : body.slice(0, endM)).trim();
  }
  return '';
}

/** 反脱敏邮箱：litao[at]nuist[dot]edu[dot]cn → litao@nuist.edu.cn */
export function unmaskEmail(text = '') {
  const masked = text.match(/[\w.+-]+\s*\[at\]\s*[\w.-]+\s*\[dot\]\s*[\w.-]+\s*\[dot\]\s*\w+/i);
  if (masked) {
    return masked[0].replace(/\s*\[at\]\s*/i, '@').replace(/\s*\[dot\]\s*/gi, '.');
  }
  const plain = text.match(/[\w.+-]+@[\w.-]+\.\w{2,}/);
  return plain ? plain[0] : '';
}

/** 列表页条目数（"共N条"） */
export function parseListCount(html = '') {
  const m = html.match(/共\s*(\d+)\s*条/);
  return m ? Number(m[1]) : 0;
}

/**
 * 定位「右栏列表容器」内容。
 * 南信大主页平台存在多种版式模板，需要分别兼容：
 *   模板 A：<div id="boxscrollN" class="r_list">      （最常见）
 *   模板 B：<div class="main-public-wrap-left liebiao">（部分学院）
 *   模板 C：class="r_content"
 */
function extractRListBlocks(html = '') {
  const idx = html.indexOf('r_list');
  if (idx === -1) {
    // 模板 B
    const altB = html.match(
      /class="[^"]*main-public-wrap-left[^"]*"[^>]*>([\s\S]*?)(?:<[dD][iI][vV][^>]*class="[^"]*fanye)/i
    );
    if (altB && altB[1].trim()) return [altB[1]];
    const altB2 = html.match(/class="[^"]*main-public-wrap-left[^"]*"[^>]*>([\s\S]+)/i);
    if (altB2 && altB2[1].trim()) return [altB2[1]];
    // 模板 C
    const alt = html.match(/class="[^"]*r_content[^"]*"[^>]*>([\s\S]*)$/i);
    if (alt) return [alt[1]];
    return [];
  }
  const start = html.indexOf('>', idx) + 1;
  let depth = 1;
  let pos = start;
  const divRe = /<\/?div\b[^>]*>/gi;
  divRe.lastIndex = start;
  let m;
  while ((m = divRe.exec(html)) && depth > 0) {
    if (m[0][1] === '/') depth -= 1;
    else if (!/\/>$/.test(m[0])) depth += 1;
    pos = m.index + m[0].length;
  }
  return [html.slice(start, pos)];
}

/**
 * 解析「论文成果」列表页条目。
 * 结构：<div class="r_list"><div><UL><li><a href=...>[1] 作者. 标题 [J]. 期刊, 年份</a></li>
 */
/**
 * 已知期刊名词典（用于从「标题+期刊」混合文本中反向切分出刊名）。
 * 覆盖南信大常见投稿刊，覆盖不全时可由调用方补充。
 */
export const KNOWN_JOURNALS = [
  // 遥感 / 大气
  'Remote Sensing of Environment', 'Remote Sensing Letters', 'Remote Sensing',
  'IEEE Journal of Selected Topics in Applied Earth Observations and Remote Sensing',
  'IEEE Transactions on Geoscience and Remote Sensing',
  'IEEE Transactions on Image Processing', 'IEEE Transactions on Neural Networks and Learning Systems',
  'IEEE Transactions on Multimedia', 'IEEE Transactions on Information Forensics and Security',
  'IEEE Transactions on Cybernetics', 'IEEE Transactions on Signal Processing',
  'IEEE Transactions on Industrial Informatics', 'IEEE Transactions on Circuits and Systems for Video Technology',
  'ISPRS Journal of Photogrammetry and Remote Sensing', 'ISPRS P&RS',
  'Journal of Applied Remote Sensing', 'JOURNAL OF APPLIED REMOTE SENSING',
  'International Journal of Applied Earth Observation and Geoinformation',
  'IEEE Geoscience and Remote Sensing Letters', 'Sensors', 'Optics Express',
  // 计算机 / AI
  'Engineering Applications of Artificial Intelligence', 'Computers & Industrial Engineering',
  'Expert Systems with Applications', 'Information Fusion', 'Knowledge-Based Systems',
  'Applied Soft Computing', 'Applied Intelligence', 'Neural Networks',
  'Pattern Recognition', 'Computer Vision and Image Understanding',
  'IEEE Transactions on Cyber-Physical Systems', 'Computers & Security',
  'Future Generation Computer Systems', 'Journal of Network and Computer Applications',
  'Computer Networks', 'Information Sciences', 'Artificial Intelligence',
  // 气象 / 海洋 / 水文
  'Journal of Hydrology', 'Journal of Hydrology: Regional Studies',
  'Advances in Climate Change Research', 'Global and Planetary Change',
  'Atmospheric Research', 'Atmospheric Chemistry and Physics',
  'Geophysical Research Letters', 'Geophysical Research Letters: Earth Surface',
  'Journal of Climate', 'Climate Dynamics', 'Weather and Climate Extremes',
  'Environmental Modelling & Software', 'Environmental Research Letters',
  'The Innovation', 'Scientific Reports', 'Nature Communications', 'Nature Sustainability',
  'Environmental Science & Technology', 'Environmental Pollution',
  'Environmental Impact Assessment Review', 'Environmental Indicators',
  'Ecological Indicators', 'Catena', 'Agricultural Water Management',
  'Journal of Hydrometeorology', 'Monthly Weather Review', 'Journal of the Atmospheric Sciences',
  'Journal of Physical Oceanography', 'Journal of Climate Dynamics',
  // 电子 / 信息
  '电子与信息学报', '计算机学报', '计算机研究与发展', '软件学报', '自动化学报',
  '中国科学: 信息科学', '计算机应用', '计算机科学', '通信学报', '电子学报',
  // 材料 / 化学
  'Chemical Engineering Journal', 'Journal of Hazardous Materials', 'Journal of Alloys and Compounds',
  'Advanced Materials', 'Advanced Functional Materials', 'Materials Today',
  // 交叉 / 其它
  'Agricultural and Forest Meteorology', 'Soil & Tillage Research',
  'Building and Environment', 'Sustainable Cities and Society', 'Landscape and Urban Planning',
];

/**
 * 从「标题 期刊, 卷(期):页」这类混合文本中反向切分出刊名。
 * 做法：在文本尾部按逗号/冒号定位卷期页，然后向前匹配词典中的刊名。
 */
export function splitTitleJournal(text = '') {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return { title: '', journal: '', year: '' };

  // 去掉尾部卷(期):页 与 年份
  let head = t;
  let year = '';
  const ym = head.match(/[,，]\s*(\d{4})\s*[,，]?\s*$/);
  if (ym) {
    year = ym[1];
    head = head.slice(0, ym.index);
  }
  // 去掉 "13(2): 9p" / "5(10):" 这类
  head = head.replace(/[,，]?\s*\d+\s*\(\s*\d+\s*\)\s*[:,：]?\s*[\w-]*\s*$/, '');
  head = head.replace(/[,，]\s*\d+\s*[:,：]\s*\d+\s*$/, '');
  head = head.trim();

  // 逐个词典倒序匹配（长刊名优先，避免 "Remote Sensing" 抢先匹配）
  const sorted = [...KNOWN_JOURNALS].sort((a, b) => b.length - a.length);
  for (const j of sorted) {
    const idx = head.lastIndexOf(j);
    if (idx === -1) continue;
    const before = head.slice(0, idx).trim();
    const after = head.slice(idx + j.length).trim();
    // 刊名后不应再有实质内容（仅允许空/卷期残留）
    if (after.replace(/^[\s,，:：.。\-–—()\d]*$/, '').length > 0) continue;
    if (before.length < 4) continue;
    return { title: before, journal: j, year };
  }
  return { title: head, journal: '', year };
}


export function parsePaperEntries(html = '') {
  const items = [];
  for (const block of extractRListBlocks(html)) {
    const lis = block.match(/<li\b[\s\S]*?<\/li>/gi) || [];
    for (const li of lis) {
      const aMatch = li.match(/<a\b[^>]*href="[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
      if (!aMatch) continue;
      const hrefMatch = li.match(/href="([^"]*)"/i);
      const text = htmlToText(aMatch[1]).replace(/\s+/g, ' ').trim();
      if (!text || text.length < 8) continue;
      const body = text.replace(/^\[\d+\]\s*/, '').trim();

      // 优先用 <a title="..."> 属性，VSB 在其中存了完整题录
      const titleAttr = (li.match(/<a\b[^>]*title="([^"]*)"/i) || [])[1] || '';

      let journal = '';
      let year = '';
      let title = '';

      // 形态 1：标题[J].期刊, 年份
      const jy = body.match(/\[J\]\.\s*([^,]{3,90}),\s*(\d{4})/);
      if (jy) {
        journal = jy[1].trim();
        year = jy[2];
        title = body.split('[J].')[0].trim();
      } else {
        // 形态 2：标题.期刊.年份,卷(期):页
        // 英文标题本身含点号，故从末尾反向定位年份与期刊
        const src = body;
        const parts = src.split(/\.\s*/).filter(Boolean);
        // 从后往前找第一个 "年份" 段
        let yIdx = -1;
        for (let i = parts.length - 1; i >= 1; i--) {
          if (/^\d{4}\b/.test(parts[i].trim())) { yIdx = i; break; }
        }
        if (yIdx > 0) {
          year = (parts[yIdx].match(/\d{4}/) || [''])[0];
          // 期刊 = 年份前 1~2 段中最像刊名的一段
          for (let k = 1; k <= 2; k++) {
            const cand = parts[yIdx - k];
            if (!cand) continue;
            if (cand.length < 3 || /^\d/.test(cand)) continue;
            journal = cand.trim();
            break;
          }
          // 标题 = 年份前第 2 段之前的所有内容
          title = parts.slice(0, Math.max(1, yIdx - 1)).join('. ').trim();
        } else {
          // 形态 3：只有标题（无年份信息）
          title = body;
        }
      }
      title = title.replace(/,\s*\d{4}.*$/, '').trim();
      // 剥离作者列表：全名逗号分隔形式 "Zhaoyan Xie,Sichen Lin,...Lin Zhao. "
      // 或 "Xie, Z., Lin, S." 缩写形式
      title = title.replace(
        /^(?:[A-Z][A-Za-z'’-]+\s+){1,3}[A-Z][A-Za-z'’-]+(?:\s*,\s*(?:[A-Z][A-Za-z'’-]+\s+){1,3}[A-Z][A-Za-z'’-]+)*\.\s*/,
        ''
      );
      title = title.replace(
        /^(?:[A-Za-z一-龥'’-]+\s*,\s*[A-Z]\.\s*[,;]?\s*){2,}/,
        ''
      );
      // 兜底：用期刊词典反向切分「标题 期刊, 卷(期):页」形式
      if (!journal) {
        const sp = splitTitleJournal(title || body);
        if (sp.journal) {
          journal = sp.journal;
          if (!year && sp.year) year = sp.year;
          if (sp.title && sp.title.length > 4) title = sp.title;
        }
      }

      items.push({
        title: title.slice(0, 300),
        meta: body.slice(0, 300),
        journal,
        year,
        url: hrefMatch ? hrefMatch[1] : '',
      });
    }
  }
  return items;
}

/**
 * 解析「科研项目」列表页条目。
 * 结构：<div class="r_list"><UL><li><a>[1] 项目名 -结束日期 , 机构，角色</a></li>
 */
export function parseProjectEntries(html = '') {
  const items = [];
  for (const block of extractRListBlocks(html)) {
    const lis = block.match(/<li\b[\s\S]*?<\/li>/gi) || [];
    for (const li of lis) {
      const aMatch = li.match(/<a\b[^>]*>([\s\S]*?)<\/a>/i);
      if (!aMatch) continue;
      const text = htmlToText(aMatch[1]).replace(/\s+/g, ' ').trim();
      if (!text || text.length < 6) continue;
      const body = text.replace(/^\[\d+\]\s*/, '').trim();
      const m = body.match(/^(.+?)\s*-\s*(\d{4}-\d{2}-\d{2})\s*[,，]\s*(.+)$/);
      if (m) {
        const [, title, end, tail] = m;
        const parts = tail.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
        items.push({
          title: title.trim(),
          endDate: end,
          agency: parts[0] || '',
          role: parts.slice(1).join('，'),
          amount: (tail.match(/(\d+(?:\.\d+)?)\s*万/) || ['', ''])[1],
          raw: body.slice(0, 400),
        });
      } else {
        items.push({
          title: body.slice(0, 200),
          endDate: '',
          agency: '',
          role: '',
          amount: '',
          raw: body.slice(0, 400),
        });
      }
    }
  }
  return items;
}

/**
 * 解析「招生信息」列表页正文（表格行 + 说明段落）。
 */
export function parseEnrollmentEntries(html = '') {
  const out = [];
  // 页面通用栏目名/页脚，出现即视为噪声
  const NOISE =
    /当前位置|共\d+条|^首页$|^上页$|^下页$|^尾页$|网络信息中心|NUIST备|^英文版$|同专业硕导|访问量|最后更新时间|手机版/;
  // 个人档案侧栏字段（不属于招生内容）
  const PROFILE_FIELD =
    /^个人信息|^性别[:：]|^职称[:：]|^学历[:：]|^学位[:：]|^毕业院校[:：]|^在职信息[:：]|^所在单位[:：]|^办公地点[:：]|^联系方式[:：]|^邮箱[:：]|^学科[:：]|^其他联系方式/;

  for (const block of extractRListBlocks(html)) {
    const rows = block.match(/<tr\b[\s\S]*?<\/tr>/gi) || [];
    for (const tr of rows) {
      const cells = (tr.match(/<td\b[\s\S]*?<\/td>/gi) || []).map((td) =>
        htmlToText(td).replace(/\s+/g, ' ').trim()
      );
      if (cells.length >= 3 && cells.join(' ').length > 10) {
        const line = cells.join(' | ');
        if (!NOISE.test(line) && !PROFILE_FIELD.test(line)) out.push(line);
      }
    }
    const ps = block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/gi) || [];
    for (const p of ps) {
      const t = htmlToText(p).replace(/\s+/g, ' ').trim();
      if (t.length > 12 && !NOISE.test(t) && !PROFILE_FIELD.test(t)) out.push(t);
    }
    const divs = block.match(/<div\b[^>]*>([\s\S]{20,}?)<\/div>/gi) || [];
    for (const d of divs) {
      const t = htmlToText(d).replace(/\s+/g, ' ').trim();
      if (t.length > 20 && !NOISE.test(t) && !PROFILE_FIELD.test(t)) out.push(t);
    }
  }
  return [...new Set(out)];
}

/**
 * 抓取栏目列表的全部分页。
 * VSB 分页规则：/{col}/{colId}/list/{page}.htm，第一页为 index.htm
 */
export async function fetchAllPages(baseUrl, colKey, colId, parseFn, { maxPages = 12 } = {}) {
  const items = [];
  let count = 0;
  for (let page = 1; page <= maxPages; page++) {
    const url =
      page === 1
        ? `${baseUrl}/${colKey}/${colId}/list/index.htm`
        : `${baseUrl}/${colKey}/${colId}/list/${page}.htm`;
    let html;
    try {
      html = await httpGet(url);
    } catch {
      break;
    }
    if (page === 1) count = parseListCount(html);
    const got = parseFn(html);
    if (!got.length) break;
    items.push(...got);
    const pageInfo = html.match(/\u5171\s*(\d+)\s*\u6761\s*&nbsp;&nbsp;\s*(\d+)\/(\d+)/);
    const totalPages = pageInfo ? Number(pageInfo[3]) : 1;
    if (page >= totalPages) break;
  }
  return { items, count };
}

export { BASE, LIST_PAGE, SEARCH_API, httpGet };
