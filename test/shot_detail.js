// 截图：打开某位高分管线的详情抽屉
import fs from 'node:fs/promises';
const CDP='http://127.0.0.1:9222';
const res=await fetch(`${CDP}/json/new?${encodeURIComponent('http://127.0.0.1:5177/')}`,{method:'PUT'});
const t=await res.json();
const ws=new WebSocket(t.webSocketDebuggerUrl);
let id=0; const pend=new Map(); const lis=[];
ws.addEventListener('message',e=>{const m=JSON.parse(e.data); if(m.id&&pend.has(m.id)){pend.get(m.id)(m.result);pend.delete(m.id);} for(const f of lis)f(m);});
await new Promise(r=>ws.addEventListener('open',r));
const send=(method,params={})=>new Promise(res=>{const i=++id;pend.set(i,res);ws.send(JSON.stringify({id:i,method,params}));});
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride',{width:1680,height:1050,deviceScaleFactor:1,mobile:false});
await new Promise(r=>{const to=setTimeout(r,12000); lis.push(m=>{if(m.method==='Page.loadEventFired'){clearTimeout(to);r();}});});
await new Promise(r=>setTimeout(r,3500));
// 找到「曹广喜」所在行并点击
const info=await send('Runtime.evaluate',{expression:`(()=>{
  const rows=[...document.querySelectorAll('#tbody tr')];
  const target=rows.find(tr=>tr.textContent.includes('曹广喜'))||rows[0];
  target.click();
  return JSON.stringify({clicked:target.textContent.slice(0,40), sections:[...document.querySelectorAll('#drawerBody .dSection h4')].map(e=>e.textContent), items:document.querySelectorAll('#drawerBody .dList li').length});
})()`,returnByValue:true});
console.log(info.result.value);
await new Promise(r=>setTimeout(r,900));
const shot=await send('Page.captureScreenshot',{format:'png'});
await fs.writeFile('shot_detail.png',Buffer.from(shot.data,'base64'));
console.log('已保存 shot_detail.png');
process.exit(0);
