// تجربة الدعوات المتعددة: باك إند حقيقي + SQLite في الذاكرة + متصفح مقاس تليفون
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import worker from "../worker.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const results = [];
const check = (name, ok, extra = "") => { results.push([name, !!ok, extra]); console.log((ok ? "✓ " : "✗ ") + name + (extra ? " — " + extra : "")); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// قاعدة قديمة قبل الترقية: دعوة واحدة في kv وجداول من غير عمود inv
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`CREATE TABLE kv(k TEXT PRIMARY KEY,v TEXT);
CREATE TABLE rsvp(id INTEGER PRIMARY KEY,name TEXT,att TEXT,num TEXT,note TEXT,at TEXT);
CREATE TABLE wishes(id INTEGER PRIMARY KEY,name TEXT,text TEXT,at TEXT);
CREATE TABLE album(id INTEGER PRIMARY KEY,name TEXT,data TEXT,at TEXT);`);
sqlite.prepare("INSERT INTO kv VALUES('settings',?)").run(JSON.stringify({ groom: "زياد", bride: "منة", occasion: "wedding", theme: "cine", opening: "envelope", font: "amiri", inviteText: "دعوة قديمة" }));
sqlite.prepare("INSERT INTO kv VALUES('media','{}')").run();
const stmt = (sql, args = []) => ({
  bind: (...a) => stmt(sql, a),
  async first() { return sqlite.prepare(sql).get(...args) || null; },
  async all() { return { results: sqlite.prepare(sql).all(...args) }; },
  async run() { const r = sqlite.prepare(sql).run(...args); return { success: true, meta: { last_row_id: Number(r.lastInsertRowid) } }; },
});
const DB = { prepare: (sql) => stmt(sql), batch: async (ss) => { for (const s of ss) await s.run(); } };
const ASSETS = { async fetch(req) {
  let p = new URL(req.url).pathname; if (p === "/" || p === "/index.html") p = "/index.html";
  if (p === "/admin" || p === "/admin.html") p = "/admin.html";
  const file = path.join(root, "public", p);
  if (!fs.existsSync(file)) return new Response("nf", { status: 404 });
  return new Response(fs.readFileSync(file), { headers: { "content-type": "text/html; charset=utf-8" } });
}};
const server = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = await worker.fetch(new Request("http://127.0.0.1" + req.url, {
    method: req.method, headers: req.headers,
    body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks),
  }), { DB, ASSETS });
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
console.log("سيرفر محلي:", base);
const J = async (p, o = {}) => { const r = await fetch(base + p, o); return { s: r.status, d: await r.json().catch(() => ({})) }; };
const post = (p, body, tok) => J(p, { method: "POST", headers: { "content-type": "application/json", ...(tok ? { authorization: "Bearer " + tok } : {}) }, body: JSON.stringify(body) });

// ثابت: 16/16/16
for (const f of ["public/index.html", "public/admin.html"]) {
  const s = fs.readFileSync(path.join(root, f), "utf8");
  check(f + " ١٦ شكل/فتح/فونت",
    s.split("const themes=[")[1].split("];")[0].split("],[").length === 16 &&
    s.split("const openings=[")[1].split("];")[0].split("],[").length === 16 &&
    s.split("const fonts=[")[1].split("];")[0].split("],\n[").length === 16);
}
let r = await J("/api/invitation");
check("الدعوة القديمة اترحلت وبقت أول دعوة", r.d.settings.groom === "زياد" && r.d.invitation.slug === "main", JSON.stringify(r.d.invitation));
r = await post("/api/login", { password: "local-test-pass" });
const tok = r.d.token;
check("الدخول شغال", !!tok);

// متصفح تليفون
const chrome = spawn(process.env.CHROME || "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell",
  ["--remote-debugging-port=0", "--no-sandbox", "--disable-gpu", "about:blank"], { stdio: ["ignore", "pipe", "pipe"] });
const wsUrl = await new Promise((resolve, reject) => {
  let buf = ""; chrome.stderr.on("data", (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) resolve(m[1]); });
  setTimeout(() => reject(new Error("chrome ما فتحش")), 15000);
});
const ws = new WebSocket(wsUrl);
await new Promise((res) => ws.addEventListener("open", res, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const cdp = (method, params = {}, sessionId) => new Promise((resolve) => { const i = ++id; pending.set(i, resolve); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); });
const { result: { targetId } } = await cdp("Target.createTarget", { url: "about:blank" });
const { result: { sessionId } } = await cdp("Target.attachToTarget", { targetId, flatten: true });
const S = (method, params) => cdp(method, params, sessionId);
await S("Page.enable"); await S("Runtime.enable");
await S("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await S("Emulation.setTouchEmulationEnabled", { enabled: true });
async function ev(expr) {
  const m = await S("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (m.result?.exceptionDetails) throw new Error(JSON.stringify(m.result.exceptionDetails).slice(0, 500));
  return m.result?.result?.value;
}
async function shot(name) {
  const m = await S("Page.captureScreenshot", { format: "png" });
  fs.mkdirSync(path.join(root, "shots"), { recursive: true });
  fs.writeFileSync(path.join(root, "shots", name), Buffer.from(m.result.data, "base64"));
  console.log("  صورة:", "shots/" + name);
}
async function goto(url) { await S("Page.navigate", { url }); await sleep(1700); }

// اللوحة: دخول + دعوة خطوبة محمد وشهد
await goto(base + "/admin.html");
await ev(`document.getElementById('gp').value='local-test-pass';document.getElementById('gb').click()`);
await sleep(1600);
check("اللوحة فتحت وفيها مدير الدعوات", await ev(`!!document.getElementById('invList') && document.querySelectorAll('#invList button').length>=1`));
await ev(`(()=>{document.getElementById('newOccasion').value='engagement';
 document.getElementById('newName1').value='محمد';document.getElementById('newName2').value='شهد';
 document.getElementById('createInv').click()})()`);
await sleep(1600);
check("اتعملت دعوة خطوبة محمد وشهد", await ev(`document.getElementById('invMsg').textContent.includes('خطوبة') && document.querySelector('[data-bind="groom"]').value==='محمد'`),
  await ev(`document.getElementById('invMsg').textContent`));
const slug1 = await ev(`window.currentInvitationSlug`);
check("للدعوة لينك لوحدها", !!slug1 && slug1 !== "main", slug1);
// لينك الموقع لكل دعوة
await ev(`(()=>{const set=(k,v)=>{const el=document.querySelector('[data-bind="'+k+'"]');el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};set('venue','قاعة النيل');set('address','كورنيش النيل، القاهرة');set('locationUrl','https://maps.app.goo.gl/test-location')})()`);
await sleep(1600);
r = await J("/api/invitation?i=" + encodeURIComponent(slug1));
check("لينك الموقع اتحفظ للدعوة دي", r.d.settings.locationUrl === "https://maps.app.goo.gl/test-location" && r.d.settings.venue === "قاعة النيل");
check("زرار الموقع باين في معاينة اللوحة وبيفتح اللينك", await ev(`(()=>{const b=document.getElementById('pvMapBtn');return b && b.style.display!=='none' && b.href==='https://maps.app.goo.gl/test-location'})()`));
await ev(`document.querySelector('[data-bind="locationUrl"]').scrollIntoView({block:'center'})`); await sleep(400); await shot("location-admin-phone.png");

// معاينة وسائط: صورة + فيديو + رسالة صوتية، قبل النشر ما تظهرش للضيف
await ev(`(async()=>{
 const c=document.createElement('canvas');c.width=600;c.height=750;const x=c.getContext('2d');x.fillStyle='#7a1f3d';x.fillRect(0,0,600,750);x.fillStyle='#fff';x.font='80px sans-serif';x.fillText('محمد وشهد',80,380);
 const blob=await new Promise(r=>c.toBlob(r,'image/png'));
 const put=(id,file)=>{const dt=new DataTransfer();dt.items.add(file);const el=document.getElementById(id);el.files=dt.files;el.dispatchEvent(new Event('change',{bubbles:true}))};
 put('upMain',new File([blob],'main.png',{type:'image/png'}));
 put('upVideo',new File([new Uint8Array([0,0,0,24,102,116,121,112])],'film.mp4',{type:'video/mp4'}));
 const wav=new Uint8Array(44+8000);const v=new DataView(wav.buffer);
 const wstr=(o,s)=>{for(let i=0;i<s.length;i++)v.setUint8(o+i,s.charCodeAt(i))};
 wstr(0,'RIFF');v.setUint32(4,36+8000,true);wstr(8,'WAVEfmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);
 v.setUint32(24,8000,true);v.setUint32(28,16000,true);v.setUint16(32,2,true);v.setUint16(34,16,true);wstr(36,'data');v.setUint32(40,8000,true);
 put('upVoice',new File([wav],'voice.wav',{type:'audio/wav'}));
})()`);
await sleep(1200);
check("معاينة الصورة والفيديو والرسالة في اللوحة",
  await ev(`!!document.querySelector('#mpMain img') && !!document.querySelector('#mpVideo video') && !!document.getElementById('mpVoice').src`),
  await ev(`document.getElementById('mediaPreviewMsg').textContent`));
await ev(`document.getElementById('mediaPreview').scrollIntoView({block:'center'})`);
await sleep(400); await shot("multi-media-preview-phone.png");
r = await J("/api/invitation?i=" + encodeURIComponent(slug1));
check("الوسائط لسه ما ظهرتش للضيوف قبل الاعتماد", !r.d.media.main && !r.d.media.video && !r.d.media.voice);
await ev(`document.getElementById('publishMedia').click()`);
await sleep(1200);
r = await J("/api/invitation?i=" + encodeURIComponent(slug1));
check("بعد الاعتماد الوسائط ظهرت للضيوف", !!r.d.media.main && !!r.d.media.video && !!r.d.media.voice,
  await ev(`document.getElementById('mediaPreviewMsg').textContent`));

// نسخ لينك الضيف للدعوة دي
await cdp("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], origin: base }).catch(() => {});
await ev(`(()=>{const g=document.getElementById('guestTop');g.value='أحمد';g.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await sleep(900);
const btnPos = await ev(`(()=>{const b=document.getElementById('copyGuestTop');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await sleep(300);
await S("Input.dispatchMouseEvent", { type: "mousePressed", x: btnPos.x, y: btnPos.y, button: "left", clickCount: 1 });
await S("Input.dispatchMouseEvent", { type: "mouseReleased", x: btnPos.x, y: btnPos.y, button: "left", clickCount: 1 });
await sleep(700);
const clip = await ev(`navigator.clipboard.readText().catch(()=>'(ما اتقراش)')`);
check("لينك الضيف اتنسخ وفيه معرّف الدعوة واسم الضيف",
  String(clip).includes("i=" + slug1) && decodeURIComponent(String(clip).replaceAll("+", " ")).includes("أحمد"), String(clip).slice(0, 140));

// ضيف الخطوبة: ظرف نضيف، أسماء جوه، تأكيد وتمنية وصورة
await goto(base + "/index.html?i=" + encodeURIComponent(slug1) + "&g=" + encodeURIComponent("أحمد"));
check("دعوة الخطوبة بأسمائها وكلامها", await ev(`document.querySelector('.inner-card').textContent.includes('محمد') && document.getElementById('programTitle').textContent.includes('الخطوبة')`));
check("برة الظرف نضيف", await ev(`(()=>{const o=document.getElementById('open');const vis=[...o.querySelectorAll('*')].filter(e=>{const r=e.getBoundingClientRect();let n=e,op=1;while(n&&n!==o){op*=parseFloat(getComputedStyle(n).opacity);n=n.parentElement}return r.width>0&&op>0.05&&getComputedStyle(e).visibility!=='hidden'&&e.children.length===0&&e.textContent.trim()});return vis.map(e=>e.textContent.trim()).join('|')})()`) === await ev(`document.getElementById('seal').textContent.trim()`));
await ev(`document.getElementById('seal').click()`);
await sleep(5200);
check("الصورة المنشورة باينة للضيف بعد الفتح", await ev(`!!document.querySelector('#mainPhoto img')`));
check("زرار الموقع باين للضيف وبيفتح لينك الموقع", await ev(`(()=>{const b=document.getElementById('mapBtn');return b.style.display!=='none' && b.href==='https://maps.app.goo.gl/test-location' && document.body.textContent.includes('قاعة النيل') && document.body.textContent.includes('كورنيش النيل')})()`));
await ev(`document.getElementById('mapBtn').scrollIntoView({block:'center'})`); await sleep(400); await shot("location-guest-phone.png");
await ev(`(()=>{document.getElementById('rname').value='أحمد';document.getElementById('rsend').click();
 document.getElementById('wname').value='أحمد';document.getElementById('wtext').value='ألف مبروك الخطوبة';document.getElementById('wadd').click()})()`);
await sleep(900);
await ev(`(async()=>{const c=document.createElement('canvas');c.width=900;c.height=900;const x=c.getContext('2d');x.fillStyle='#167a6b';x.fillRect(0,0,900,900);
 const blob=await new Promise(r=>c.toBlob(r,'image/png'));const dt=new DataTransfer();dt.items.add(new File([blob],'guest.png',{type:'image/png'}));
 const up=document.getElementById('up');up.files=dt.files;up.dispatchEvent(new Event('change',{bubbles:true}))})()`);
await sleep(1800);
check("صورة الضيف وصلت الألبوم", await ev(`document.getElementById('albumMsg').textContent.includes('وصلت الألبوم')`));
await goto(base + "/index.html?i=" + encodeURIComponent(slug1) + "&g=" + encodeURIComponent("ضيف تاني"));
await sleep(900);
const prot = await ev(`(()=>{const img=document.querySelector('#gal img');if(!img)return null;
 const ev1=new MouseEvent('contextmenu',{bubbles:true,cancelable:true});img.dispatchEvent(ev1);
 return {draggable:img.draggable,ctxPrevented:ev1.defaultPrevented,src:img.getAttribute('src'),
  downloadLinks:[...document.querySelectorAll('a[download]')].length,
  pointer:getComputedStyle(img).pointerEvents}})()`);
check("صورة المعازيم ما بتتنزلش من الصفحة: لا سحب لا قائمة لا زرار تنزيل",
  prot && prot.draggable === false && prot.ctxPrevented && prot.downloadLinks === 0 && prot.pointer === "none" && prot.src.includes("/api/album-image/"),
  JSON.stringify(prot));
r = await J("/api/public?i=" + encodeURIComponent(slug1));
check("الألبوم العام من غير بيانات صورة قابلة للتنزيل", r.d.album.length === 1 && !("data" in r.d.album[0]));
const albumId = r.d.album[0].id;
r = await J("/api/admin/album/" + albumId, { method: "DELETE" });
check("مسح الصورة من غير دخول اللوحة بيترفض", r.s === 401);
r = await J("/api/album/" + albumId, { method: "DELETE" });
check("الضيف اللي رفع ما يقدرش يمسح صورته", r.s === 405);
await shot("multi-guest-engagement-phone.png");

// دعوة تانية: كتب كتاب محمود وسلمى، منفصلة تمامًا
await goto(base + "/admin.html");
await sleep(1500);
await ev(`(()=>{document.getElementById('newOccasion').value='katb';
 document.getElementById('newName1').value='محمود';document.getElementById('newName2').value='سلمى';
 document.getElementById('createInv').click()})()`);
await sleep(1600);
const slug2 = await ev(`window.currentInvitationSlug`);
check("اتعملت دعوة كتب كتاب محمود وسلمى لوحدها", slug2 && slug2 !== slug1 && await ev(`document.querySelector('[data-bind="groom"]').value==='محمود'`), slug2);
check("وارد الدعوة التانية فاضي ومنفصل", await ev(`document.getElementById('inboxBox').textContent.includes('صور الألبوم: 0')`));
await goto(base + "/index.html?i=" + encodeURIComponent(slug2));
check("دعوة كتب الكتاب بكلامها وأسمائها", await ev(`document.querySelector('.inner-card').textContent.includes('محمود') && document.getElementById('programTitle').textContent.includes('كتب الكتاب')`));
check("دعوة من غير لينك موقع ما فيهاش زرار فاضي", await ev(`(()=>{const b=document.getElementById('mapBtn');return !b || b.style.display==='none'})()`));
r = await J("/api/public?i=" + encodeURIComponent(slug2));
check("ألبوم وتمنيات الخطوبة ما ظهروش في كتب الكتاب", r.d.album.length === 0 && r.d.wishes.length === 0);

// مسح صورة المعازيم من اللوحة بس
await goto(base + "/admin.html");
await sleep(1500);
await ev(`[...document.querySelectorAll('#invList button')].find(b=>b.textContent.includes('محمد')).click()`);
await sleep(1300);
check("وارد الخطوبة فيه التأكيد والتمنية والصورة",
  await ev(`document.getElementById('inboxBox').textContent.includes('ألف مبروك الخطوبة') && document.querySelectorAll('#inboxBox img').length===1`));
await ev(`window.confirm=()=>true;[...document.querySelectorAll('#inboxBox button')].find(b=>b.textContent.includes('امسح الصورة')).click()`);
await sleep(1200);
check("الصورة اتمسحت من لوحة زياد", await ev(`document.querySelectorAll('#inboxBox img').length===0`));
r = await J("/api/public?i=" + encodeURIComponent(slug1));
check("الصورة اختفت من عند الضيوف بعد مسح اللوحة", r.d.album.length === 0);
await ev(`document.getElementById('inboxBox').scrollIntoView()`);
await sleep(400); await shot("multi-admin-inbox-phone.png");

// تصفير وارد التجربة من غير لمس كلمة السر
r = await post("/api/login", { password: "local-test-pass" }); const tok2 = r.d.token;
r = await post("/api/admin/invitations/" + encodeURIComponent(slug1) + "/clear", {}, tok2);
check("تصفير وارد دعوة واحدة شغال", r.s === 200);
r = await J("/api/inbox?i=" + encodeURIComponent(slug1), { headers: { authorization: "Bearer " + tok2 } });
check("الوارد اتصفّر", r.d.rsvp.length === 0 && r.d.wishes.length === 0 && r.d.album.length === 0);
r = await J("/api/login-status");
check("كلمة السر زي ما هي بعد التصفير", r.d.set === true);
r = await post("/api/login", { password: "local-test-pass" });
check("الدخول بنفس كلمة السر لسه شغال", r.s === 200 && !!r.d.token);

ws.close(); chrome.kill(); server.close();
const failed = results.filter(([, ok]) => !ok);
console.log(`\nالنتيجة: ${results.length - failed.length}/${results.length} عدّت` + (failed.length ? " — اللي وقع: " + failed.map(([n]) => n).join("، ") : " — كله تمام ✓"));
process.exit(failed.length ? 1 : 0);
