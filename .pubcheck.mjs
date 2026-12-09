import fs from 'node:fs';
import WebSocket from 'ws';
const urls = process.argv.slice(2);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ver = await (await fetch('http://127.0.0.1:9222/json/version')).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl, { perMessageDeflate: false });
await new Promise(r => ws.on('open', r));
let id = 0; const pending = new Map(); const events = [];
ws.on('message', d => {
  const m = JSON.parse(d);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method) events.push(m);
});
const send = (method, params = {}, sessionId) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
for (const url of urls) {
  events.length = 0;
  const t = await send('Target.createTarget', { url: 'about:blank' });
  const att = await send('Target.attachToTarget', { targetId: t.result.targetId, flatten: true });
  const S = att.result.sessionId;
  await send('Page.enable', {}, S); await send('Runtime.enable', {}, S); await send('Log.enable', {}, S); await send('Network.enable', {}, S);
  await send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 2, mobile: true }, S);
  await send('Page.navigate', { url }, S);
  await sleep(9000);
  const errors = [];
  for (const e of events) {
    if (e.method === 'Runtime.exceptionThrown') errors.push('EXCEPTION: ' + (e.params.exceptionDetails?.exception?.description || e.params.exceptionDetails?.text || '').slice(0, 300));
    if (e.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(e.params.type)) errors.push('CONSOLE.' + e.params.type + ': ' + e.params.args.map(a => a.value ?? a.description ?? a.type).join(' ').slice(0, 300));
    if (e.method === 'Log.entryAdded' && ['error'].includes(e.params.entry.level)) errors.push('LOG: ' + e.params.entry.text.slice(0, 200) + ' @ ' + (e.params.entry.url || ''));
    if (e.method === 'Network.responseReceived' && e.params.response.status >= 400) errors.push('HTTP ' + e.params.response.status + ' ' + e.params.response.url.slice(0, 140));
    if (e.method === 'Network.loadingFailed') errors.push('LOADFAIL ' + (e.params.errorText || ''));
  }
  const title = await send('Runtime.evaluate', { expression: 'document.title', returnByValue: true }, S);
  const txt = await send('Runtime.evaluate', { expression: '(document.body.innerText||"").slice(0,140).replace(/\\s+/g," ")', returnByValue: true }, S);
  const shot = await send('Page.captureScreenshot', { format: 'png' }, S);
  const name = '/downloads/pub-' + url.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(-40) + '.png';
  fs.writeFileSync(name, Buffer.from(shot.result.data, 'base64'));
  console.log('== ' + url + '\n  title: ' + title.result?.result?.value + '\n  text: ' + txt.result?.result?.value + '\n  errors(' + errors.length + '): ' + JSON.stringify(errors.slice(0, 12)) + '\n  shot: ' + name);
  await send('Target.closeTarget', { targetId: t.result.targetId });
}
ws.close();
