// 通过 CDP 截取界面截图
// 用法：node test/shot.js [url] [outfile] [width] [height]
import fs from 'node:fs/promises';

const [, , url = 'http://127.0.0.1:5177/', out = 'shot.png', w = '1680', h = '1050'] = process.argv;

// 1) 新建标签页
const res = await fetch(`http://127.0.0.1:9222/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
const target = await res.json();

// 2) 连接
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const msgId = ++id;
    pending.set(msgId, { resolve, reject });
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });
}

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

await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: Number(w), height: Number(h), deviceScaleFactor: 1, mobile: false,
});

// 3) 等待页面加载完成
await new Promise((r) => {
  const t = setTimeout(r, 12000);
  listeners.push((m) => {
    if (m.method === 'Page.loadEventFired') { clearTimeout(t); r(); }
  });
});
await new Promise((r) => setTimeout(r, 3500)); // 等 JS 渲染完

// 4) 截图
const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
await fs.writeFile(out, Buffer.from(shot.data, 'base64'));
console.log('已保存', out, (await fs.stat(out)).size, 'bytes');

// 5) 抓取关键 DOM 状态
const evalRes = await send('Runtime.evaluate', {
  expression: `JSON.stringify({
    meta: document.getElementById('metaLine').textContent,
    stats: [...document.querySelectorAll('.stat')].map(e=>e.textContent),
    rows: document.querySelectorAll('#tbody tr').length,
    page: document.querySelector('.pgInfo')?.textContent || '',
    first3: [...document.querySelectorAll('#tbody tr')].slice(0,3).map(tr=>
      [...tr.querySelectorAll('td')].slice(0,6).map(td=>td.textContent.trim()).join(' | '))
  })`,
  returnByValue: true,
});
console.log(evalRes.result.value);
ws.close();
process.exit(0);
