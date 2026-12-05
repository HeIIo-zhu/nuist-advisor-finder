/**
 * 南信大科研导师名录 · 实时 API (Cloudflare Worker)
 *
 * 作用：被访问时现抓 faculty.nuist.edu.cn 的全校导师名录（34 页 / 约 3367 人），
 * 输出与本地 data/teachers.json 兼容的精简结构，供 GitHub Pages 前端实时读取。
 *
 * 部署：把这个文件的全部内容贴进 Cloudflare Workers 编辑器，Deploy 即可。
 * 访问：https://<你的worker>.workers.dev/api/teachers
 * 可选环境变量：
 *   CACHE_TTL  缓存秒数，默认 1800（30 分钟）
 *
 * 注意：Cloudflare 免费版单请求最多 50 个子请求 / 约 30 秒 CPU。
 * 本 Worker 只抓名录（34 个请求），不抓详情，因此安全；详情仍用 GitHub 静态快照。
 */

const BASE = 'https://faculty.nuist.edu.cn';
const SEARCH_API = `${BASE}/system/resource/tsites/advancesearch.jsp`;
const VIEW_ID = '213557';
const SITE_OWNER = '1551527190';
const PAGE_SIZE = 100;
const CACHE_KEY = 'https://nuist-advisor.invalid/roster-cache';
const TTL = Number(envDefault('CACHE_TTL', 1800)) || 1800;

function envDefault(name, fallback) {
  try { return globalThis[name] ?? fallback; } catch { return fallback; }
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': '*',
};

const json = (obj, status = 200, extra = {}) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS, ...extra },
  });

async function fetchPage(page, signal) {
  const params = new URLSearchParams({
    collegeid: '0', disciplineid: '0', enrollid: '0',
    pageindex: String(page), pagesize: String(PAGE_SIZE),
    rankid: '0', degreeid: '0', honorid: '0',
    pinyin: '', profilelen: '100', teacherName: '', searchDirection: '',
    viewmode: '8', viewid: VIEW_ID, siteOwner: SITE_OWNER,
    viewUniqueId: VIEW_ID, showlang: 'zh_CN', ispreview: 'false',
    basenum: '0', ellipsis: '...', alignright: 'false',
    productType: '0', tutorType: '',
  });
  const res = await fetch(`${SEARCH_API}?${params}`, {
    signal,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
      Referer: `${BASE}/fljs.jsp?urltype=tree.TreeTempUrl&wbtreeid=1023`,
      'Accept-Language': 'zh-CN,zh;q=0.9',
    },
    cf: { cacheTtl: 0 },
  });
  if (!res.ok) throw new Error(`官网第 ${page} 页返回 HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data.teacherData)) throw new Error(`官网第 ${page} 页数据结构异常`);
  return data;
}

async function fetchAllRoster(signal) {
  const first = await fetchPage(1, signal);
  const total = Number(first.totalnum) || 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const all = [...first.teacherData];

  // 并发抓取剩余页（限制并发 8，避免打爆官网；总量 33 页，远低于 50 子请求上限）
  for (let start = 2; start <= totalPages; start += 8) {
    const batch = [];
    for (let p = start; p < Math.min(start + 8, totalPages + 1); p++) {
      batch.push(fetchPage(p, signal).then((d) => d.teacherData));
    }
    const pages = await Promise.all(batch);
    for (const list of pages) all.push(...list);
  }

  const teachers = all.map((t) => ({
    id: t.a,
    name: t.name || t.teacherName || t.showName || '',
    ename: t.ename || '',
    unit: t.unit || t.department || '',
    gtutor: t.gtutor || '',
    doctorTutor: t.doctorTutor || '',
    academicians: t.academician || '',
    url: t.url || '',
    clicks: t.clickTimes ?? t.showClickTimes ?? 0,
    praises: t.tspraisecount ?? 0,
  }));

  return {
    meta: {
      generatedAt: new Date().toISOString(),
      source: `${BASE}/fljs.jsp?urltype=tree.TreeTempUrl&wbtreeid=1023`,
      totalListed: total,
      fetched: teachers.length,
      withDetail: false,
      live: true,
    },
    teachers,
  };
}

export default {
  // 定时预热：由 wrangler.toml 的 cron 每 30 分钟触发一次，
  // 提前把名录抓进缓存。用户访问时直接读缓存，避免等待 30+ 秒的抓取。
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      (async () => {
        const cache = caches.default;
        const payload = await fetchAllRoster();
        await cache.put(CACHE_KEY, new Response(JSON.stringify(payload), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `max-age=${TTL}` },
        }));
        console.log(`[cron] 名录缓存已刷新：${payload.teachers.length} 人 @ ${payload.meta.generatedAt}`);
      })().catch((e) => console.error('[cron] 预热失败：', String(e && e.message || e)))
    );
  },

  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }
    const url = new URL(request.url);
    if (!['/api/teachers', '/', '/api/meta', '/api/health'].includes(url.pathname)) {
      return json({ error: 'Not Found' }, 404);
    }

    if (url.pathname === '/api/health') {
      return json({ ok: true, service: 'nuist-advisor-roster', time: new Date().toISOString() });
    }

    const cache = caches.default;
    try {
      const cached = await cache.match(CACHE_KEY);
      if (cached) {
        const hit = new Response(cached.body, cached);
        hit.headers.set('X-Data-Source', 'worker-cache');
        return hit;
      }

      const payload = await fetchAllRoster();
      const body = JSON.stringify(payload);
      const resp = json(payload, 200, { 'X-Data-Source': 'worker-live' });
      if (env?.CACHE_TTL) resp.headers.set('Cache-Control', `public, max-age=${TTL}`);
      ctx.waitUntil(cache.put(CACHE_KEY, new Response(body, {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `max-age=${TTL}` },
      })));
      return resp;
    } catch (e) {
      return json({ error: '官网数据抓取失败', detail: String(e && e.message || e) }, 502);
    }
  },
};
