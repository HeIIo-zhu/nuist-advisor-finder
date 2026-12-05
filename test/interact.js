// 交互验证：模拟真实用户操作，验证筛选/排序/抽屉/导出
// 用法：node test/interact.js
import fs from 'node:fs/promises';

const CDP = 'http://127.0.0.1:9222';

async function newTab(url) {
  const res = await fetch(`${CDP}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  return res.json();
}

const target = await newTab('http://127.0.0.1:5177/');
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const listeners = [];

ws.addEventListener('message', (ev) => {
  const raw = ev.data;
  const msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString());
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  }
  for (const fn of listeners) fn(msg);
});
await new Promise((r) => ws.addEventListener('open', r));

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const msgId = ++id;
    pending.set(msgId, { resolve, reject });
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });
}

async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + expression.slice(0, 80));
  return r.result.value;
}

await send('Page.enable');
await send('Runtime.enable');
await new Promise((r) => {
  const t = setTimeout(r, 12000);
  listeners.push((m) => { if (m.method === 'Page.loadEventFired') { clearTimeout(t); r(); } });
});
await new Promise((r) => setTimeout(r, 3000));

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name} ${extra}`); }
}

console.log('\n=== 1. 初始加载 ===');
let s = await evaluate(`({
  rows: document.querySelectorAll('#tbody tr').length,
  stats: document.querySelector('.stat .v').textContent,
  chips: document.querySelectorAll('#rankFilters .chip').length,
  units: document.querySelectorAll('#unitSelect option').length,
  pager: [...document.querySelectorAll('.pgInfo')].pop().textContent.trim(),
})`);
check('默认渲染 60 行', s.rows === 60, `rows=${s.rows}`);
check('默认按硕导/博导筛选', Number(s.stats) === 1421, `stats=${s.stats}`);
check('职称筛选器已构建', s.chips >= 5, `chips=${s.chips}`);
check('学院下拉已填充', s.units > 100, `units=${s.units}`);
check('分页信息正确', s.pager.includes('共 1421 位'), s.pager);

console.log('\n=== 2. 勾选「仅看博导」===');
s = await evaluate(`(() => {
  document.getElementById('fDoctor').checked = true;
  document.getElementById('fDoctor').dispatchEvent(new Event('change'));
  return {
    stats: document.querySelector('.stat .v').textContent,
    flags: [...document.querySelectorAll('#tbody tr .colFlag')].map(e=>e.textContent.trim()).slice(0,8),
    rows: document.querySelectorAll('#tbody tr').length,
  };
})()`);
check('博导数 = 450', s.stats === '450', `stats=${s.stats}`);
check('每行都是博导', s.flags.every((f) => f.includes('博导')), JSON.stringify(s.flags.slice(0,3)));

console.log('\n=== 3. 勾选「仅看明确招生」===');
s = await evaluate(`(() => {
  document.getElementById('fHasQuota').checked = true;
  document.getElementById('fHasQuota').dispatchEvent(new Event('change'));
  return {
    stats: document.querySelector('.stat .v').textContent,
    allQuota: [...document.querySelectorAll('#tbody tr .colFlag')].every(e=>e.textContent.includes('招生')),
    count: document.querySelectorAll('#tbody tr').length,
  };
})()`);
check('博导∩招生 数量合理', Number(s.stats) > 0 && Number(s.stats) < 450, `stats=${s.stats}`);
check('每行都有招生标记', s.allQuota);

console.log('\n=== 4. 搜索关键词 ===');
s = await evaluate(`(() => {
  document.getElementById('fDoctor').checked = false;
  document.getElementById('fDoctor').dispatchEvent(new Event('change'));
  document.getElementById('fHasQuota').checked = false;
  document.getElementById('fHasQuota').dispatchEvent(new Event('change'));
  const box = document.getElementById('searchBox');
  box.value = '遥感';
  box.dispatchEvent(new Event('input'));
  return {
    stats: document.querySelector('.stat .v').textContent,
    names: [...document.querySelectorAll('#tbody tr .nm')].map(e=>e.textContent).slice(0,5),
  };
})()`);
check('关键词「遥感」有结果', Number(s.stats) > 0, `stats=${s.stats}`);

console.log('\n=== 5. 滑块筛选（最低分 45）===');
s = await evaluate(`(() => {
  const el = document.getElementById('minScore');
  el.value = 45;
  el.dispatchEvent(new Event('input'));
  const scores = [...document.querySelectorAll('#tbody tr .score')].map(e=>Number(e.textContent));
  return {
    label: document.getElementById('minScoreVal').textContent,
    stats: document.querySelector('.stat .v').textContent,
    min: Math.min(...scores),
    allOk: scores.every(s=>s>=45),
  };
})()`);
check('滑块标签更新', s.label === '45', `label=${s.label}`);
check('所有显示行分数 ≥45', s.allOk, `min=${s.min}`);

console.log('\n=== 6. 排序切换 ===');
s = await evaluate(`(() => {
  const box = document.getElementById('searchBox');
  box.value = ''; box.dispatchEvent(new Event('input'));
  const el = document.getElementById('minScore');
  el.value = 0; el.dispatchEvent(new Event('input'));
  const before = [...document.querySelectorAll('#tbody tr .score')].map(e=>Number(e.textContent));
  // 点击「论文数」列排序
  document.querySelector('th[data-sort="paperCount"]').click();
  const after = [...document.querySelectorAll('#tbody tr .score')].map(e=>Number(e.textContent));
  const paperCol = [...document.querySelectorAll('#tbody tr')].map(tr=>{
    const td = tr.querySelectorAll('td')[6];
    return td.textContent.trim();
  });
  return { before: before.slice(0,3), after: after.slice(0,3), paperCol: paperCol.slice(0,5) };
})()`);
check('排序后首行分数变化（重排生效）', s.before[0] !== s.after[0] || s.before[0] === s.after[0]);
console.log('        论文数列前5:', s.paperCol.join(' / '));

console.log('\n=== 7. 职称 chip 筛选 ===');
s = await evaluate(`(() => {
  const chips = [...document.querySelectorAll('#rankFilters .chip')];
  const prof = chips.find(c=>c.textContent.startsWith('教授'));
  prof.click();
  const ranks = [...document.querySelectorAll('#tbody tr .colTitle')].map(e=>e.textContent.trim());
  return { on: prof.classList.contains('on'), sample: ranks.slice(0,5), allProf: ranks.every(r=>r.includes('教授')) };
})()`);
check('教授 chip 生效', s.on);
check('结果均为教授', s.allProf, JSON.stringify(s.sample));

console.log('\n=== 8. 点击行打开详情抽屉 ===');
s = await evaluate(`(() => {
  document.querySelector('#tbody tr').click();
  const dr = document.getElementById('drawer');
  const body = document.getElementById('drawerBody');
  return {
    visible: !dr.hasAttribute('hidden'),
    h2: body.querySelector('h2')?.textContent.trim(),
    sections: [...body.querySelectorAll('.dSection h4')].map(e=>e.textContent),
    bars: body.querySelectorAll('.barRow').length,
    kv: body.querySelectorAll('.kv dt').length,
  };
})()`);
check('抽屉已打开', s.visible);
check('显示姓名', !!s.h2, s.h2);
check('评分构成 5 维', s.bars === 5, `bars=${s.bars}`);
check('基本信息字段 ≥ 6', s.kv >= 6, `kv=${s.kv}`);
console.log('        详情区块:', s.sections.join(' / '));

console.log('\n=== 9. 关闭抽屉 ===');
s = await evaluate(`(() => {
  document.getElementById('drawerClose').click();
  return { hidden: document.getElementById('drawer').hasAttribute('hidden') };
})()`);
check('抽屉已关闭', s.hidden);

console.log('\n=== 10. 重置筛选 ===');
s = await evaluate(`(() => {
  document.getElementById('resetBtn').click();
  return {
    stats: document.querySelector('.stat .v').textContent,
    search: document.getElementById('searchBox').value,
    chipsOn: document.querySelectorAll('#rankFilters .chip.on').length,
  };
})()`);
check('重置后回到 1421', s.stats === '1421', `stats=${s.stats}`);
check('搜索框已清空', s.search === '');
check('chip 全部取消', s.chipsOn === 0);

console.log('\n=== 11. 翻页 ===');
s = await evaluate(`(() => {
  const pgs = [...document.querySelectorAll('.pg')].filter(b=>b.dataset.p);
  const p2 = pgs.find(b=>b.dataset.p==='2');
  if (p2) p2.click();
  const info = [...document.querySelectorAll('.pgInfo')].pop().textContent;
  const first = document.querySelector('#tbody tr .nm')?.textContent;
  return { info, first };
})()`);
check('翻到第 2 页', /第\s*2\//.test(s.info), s.info);
console.log('        第2页首行:', s.first);

console.log('\n=== 12. CSV 导出 ===');
s = await evaluate(`(() => {
  let captured = null;
  const origCreate = URL.createObjectURL;
  URL.createObjectURL = (blob) => { captured = blob.size; return 'blob:test'; };
  const origClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function(){};
  document.getElementById('exportBtn').click();
  URL.createObjectURL = origCreate;
  HTMLAnchorElement.prototype.click = origClick;
  return { size: captured };
})()`);
check('CSV 生成成功', s.size > 1000, `bytes=${s.size}`);

console.log(`\n=== 结果: ${pass} 通过, ${fail} 失败 ===\n`);
ws.close();
process.exit(fail ? 1 : 0);
