// تجربة محلية كاملة لدعوة فرح: باك إند حقيقي (worker.js) + قاعدة وهمية في الذاكرة + متصفح على مقاس تليفون.
// التشغيل: node tests/local-test.mjs
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import worker from "../worker.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const results = [];
const check = (name, ok, extra = "") => { results.push([name, !!ok, extra]); console.log((ok ? "✓ " : "✗ ") + name + (extra ? " — " + extra : "")); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- قاعدة وهمية بنفس واجهة D1 ----------
function mockDB() {
  const kv = new Map(), rsvp = [], wishes = [], album = [];
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    async first() {
      if (sql.includes("FROM kv")) return kv.has(args[0]) ? { v: kv.get(args[0]) } : null;
      return null;
    },
    async all() {
      if (sql.includes("FROM rsvp")) return { results: [...rsvp].reverse() };
      if (sql.includes("FROM wishes")) return { results: [...wishes].reverse() };
      if (sql.includes("FROM album")) return { results: [...album].reverse() };
      return { results: [] };
    },
    async run() {
      if (sql.startsWith("INSERT INTO kv")) kv.set(args[0], args[1]);
      else if (sql.startsWith("INSERT INTO rsvp")) rsvp.push({ name: args[0], att: args[1], num: args[2], note: args[3] });
      else if (sql.startsWith("INSERT INTO wishes")) wishes.push({ name: args[0], text: args[1] });
      else if (sql.startsWith("INSERT INTO album")) album.push({ name: args[0], data: args[1] });
      return { success: true };
    },
  });
  return { prepare: (sql) => stmt(sql), batch: async (ss) => { for (const s of ss) await s.run(); } };
}
const DB = mockDB();
const ASSETS = {
  async fetch(req) {
    let p = new URL(req.url).pathname;
    if (p === "/") p = "/index.html";
    const file = path.join(root, "public", p);
    if (!file.startsWith(path.join(root, "public")) || !fs.existsSync(file)) return new Response("nf", { status: 404 });
    return new Response(fs.readFileSync(file), { headers: { "content-type": "text/html; charset=utf-8" } });
  },
};

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const r = await worker.fetch(new Request("http://127.0.0.1" + req.url, {
    method: req.method, headers: req.headers,
    body: ["GET", "HEAD"].includes(req.method) ? undefined : body,
  }), { DB, ASSETS });
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
console.log("سيرفر محلي:", base);

// ---------- فحوص ثابتة: ١٦/١٦/١٦ والختم والظرف ----------
for (const f of ["public/index.html", "public/admin.html"]) {
  const s = fs.readFileSync(path.join(root, f), "utf8");
  const count = (re) => (s.match(re) || []).length;
  check(f + " فيه ١٦ شكل", /const themes=\[/.test(s) && s.split("const themes=[")[1].split("];")[0].split("],[") .length === 16);
  check(f + " فيه ١٦ فتح", s.split("const openings=[")[1].split("];")[0].split("],[") .length === 16);
  check(f + " فيه ١٦ فونت", s.split("const fonts=[")[1].split("];")[0].split("],\n[") .length === 16);
  check(f + " الختم كتلة واحدة من غير تقسيم", s.includes(".seal:before,.seal:after") && s.includes("display:none!important"));
}
const guestHtml = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
check("الافتراضي سينمائي معتم + ظرف", guestHtml.includes('theme:"cine"') && guestHtml.includes('opening:"envelope"') && guestHtml.includes('<body data-t="cine">'));
check("برة الظرف مفيش غير الختم (مفيش كلام برة)", /<div class="open-card"><button class="seal" id="seal"/.test(guestHtml));
check("الأسامي على الكارت جوه الظرف", guestHtml.includes('class="inner-card"') && guestHtml.includes('class="inner-names"'));

// ---------- تجربة الباك إند ----------
const J = async (p, o = {}) => { const r = await fetch(base + p, o); return { s: r.status, d: await r.json().catch(() => ({})) }; };
const post = (p, body, tok) => J(p, { method: "POST", headers: { "content-type": "application/json", ...(tok ? { authorization: "Bearer " + tok } : {}) }, body: JSON.stringify(body) });

let r = await J("/api/login-status");
check("أول مرة: اللوحة لسه من غير كلمة سر", r.d.set === false);
r = await post("/api/login", { password: "123" });
check("كلمة سر قصيرة بتترفض", r.s === 400);
r = await post("/api/login", { password: "local-test-pass" });
check("زياد بيختار كلمة السر أول مرة ويدخل", r.s === 200 && !!r.d.token);
const tok = r.d.token;
r = await J("/api/login-status");
check("بعدها كلمة السر بقت متظبطة", r.d.set === true);
r = await post("/api/login", { password: "wrong-pass" });
check("كلمة سر غلط بتترفض", r.s === 401);
r = await J("/api/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ settings: { groom: "هاكر" } }) });
check("حفظ من غير دخول بيترفض", r.s === 401);
r = await J("/api/inbox");
check("الوارد من غير دخول بيترفض", r.s === 401);

// ---------- رحلة المتصفح على مقاس تليفون ----------
const chrome = spawn(process.env.CHROME || "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell",
  ["--remote-debugging-port=0", "--no-sandbox", "--disable-gpu", "about:blank"], { stdio: ["ignore", "pipe", "pipe"] });
const wsUrl = await new Promise((resolve, reject) => {
  let buf = "";
  chrome.stderr.on("data", (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) resolve(m[1]); });
  setTimeout(() => reject(new Error("chrome ما فتحش: " + buf.slice(0, 300))), 15000);
});
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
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
  if (m.result?.exceptionDetails) throw new Error(JSON.stringify(m.result.exceptionDetails).slice(0, 400));
  return m.result?.result?.value;
}
async function shot(name) {
  const m = await S("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(root, "shots", name), Buffer.from(m.result.data, "base64"));
  console.log("  صورة:", "shots/" + name);
}
async function goto(url) { await S("Page.navigate", { url }); await sleep(1600); }

// ١) اللوحة: دخول بكلمة السر اللي اتظبطت، تظبيط بث واسم ضيف، نسخ اللينك
await goto(base + "/admin.html");
check("اللوحة مقفولة ببوابة كلمة السر", await ev(`!!document.getElementById('gp')`));
await shot("admin-login-phone.png");
await ev(`document.getElementById('gp').value='local-test-pass';document.getElementById('gb').click()`);
await sleep(1500);
check("الدخول بكلمة السر فتح اللوحة", await ev(`!document.getElementById('gp') && !!document.getElementById('inboxBox')`));
check("اللوحة فيها ١٦ شكل و١٦ فتح و١٦ فونت قدام زياد",
  await ev(`document.querySelectorAll('#themeChips button').length===16 && document.querySelectorAll('#openChips button').length===16 && document.querySelectorAll('#fontChips button').length===16`),
  await ev(`[document.querySelectorAll('#themeChips button').length,document.querySelectorAll('#openChips button').length,document.querySelectorAll('#fontChips button').length].join('/')`));
await ev(`(()=>{const g=document.getElementById('guestTop');g.value='أحمد التجريبي';g.dispatchEvent(new Event('input',{bubbles:true}));
  const l=document.querySelector('[data-bind="liveUrl"]');l.value='https://example.com/live-test';l.dispatchEvent(new Event('input',{bubbles:true}));
  const v=document.querySelector('[data-bind="venue"]');v.value='قاعة التجربة';v.dispatchEvent(new Event('input',{bubbles:true}));})()`);
await sleep(1200); // حفظ تلقائي على الخادم
await cdp("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], origin: base }).catch(() => {});
const btnPos = await ev(`(()=>{const b=document.getElementById('copyGuestTop');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await sleep(300);
await S("Input.dispatchMouseEvent", { type: "mousePressed", x: btnPos.x, y: btnPos.y, button: "left", clickCount: 1 });
await S("Input.dispatchMouseEvent", { type: "mouseReleased", x: btnPos.x, y: btnPos.y, button: "left", clickCount: 1 });
await sleep(700);
const clip = await ev(`navigator.clipboard.readText().catch(()=>'(ما اتقراش)')`);
check("اللينك اتنسخ فعلًا في الحافظة", /index\.html\?g=/.test(clip) && decodeURIComponent(String(clip).replaceAll("+"," ")).includes("أحمد التجريبي"), String(clip).slice(0, 110));
const copyMsg = await ev(`document.getElementById('dashMsgTop').textContent`);
check("نسخ لينك الضيف فوري وباسم الضيف", /index\.html\?g=/.test(copyMsg) && decodeURIComponent(copyMsg.replaceAll("+"," ")).includes("أحمد التجريبي"), copyMsg.slice(0, 120));
await shot("admin-phone.png");

// ٢) الضيف: ظرف نضيف، ختم، فتح بطيء، الأسامي جوه
await goto(base + "/index.html?g=" + encodeURIComponent("أحمد التجريبي"));
const sealText = await ev(`document.getElementById('seal').textContent.trim()`);
check("حروف الختم باينة وكاملة", sealText.includes("ز") && sealText.includes("م"), sealText);
check("برة الظرف نضيف: مفيش أسامي ولا كلام برة الكارت",
  await ev(`(()=>{const o=document.getElementById('open');const vis=[...o.querySelectorAll('*')].filter(e=>{const r=e.getBoundingClientRect();let n=e,op=1;while(n&&n!==o){op*=parseFloat(getComputedStyle(n).opacity);n=n.parentElement}return r.width>0&&op>0.05&&getComputedStyle(e).visibility!=='hidden'&&e.children.length===0&&e.textContent.trim()});return vis.map(e=>e.textContent.trim()).join('|')})()`) === sealText);
check("الثيم سينمائي معتم", await ev(`document.body.dataset.t==='cine' && getComputedStyle(document.body).backgroundColor==='rgb(5, 5, 5)'`),
  await ev(`document.body.dataset.t+' '+getComputedStyle(document.body).backgroundColor`));
check("القاعة اللي اتظبطت من اللوحة وصلت الضيف", await ev(`document.querySelector('[data-out="venue"]').textContent==='قاعة التجربة'`));
await shot("guest-envelope-phone.png");
const t0 = Date.now();
await ev(`document.getElementById('seal').click()`);
await sleep(900);
check("الفتح بطيء: لسه بيفتح بعد ثانية تقريبًا", await ev(`document.getElementById('open').classList.contains('cracking')`));
await shot("guest-opening-phone.png");
await sleep(1700);
check("الأسامي باينة على الكارت اللي طالع من جوه الظرف",
  await ev(`(()=>{const c=document.querySelector('.inner-card');return parseFloat(getComputedStyle(c).opacity)>0.3 && c.textContent.includes('زياد') && c.textContent.includes('منة')})()`),
  await ev(`document.querySelector('.inner-card').textContent.trim()+' / opacity='+getComputedStyle(document.querySelector('.inner-card')).opacity`));
await shot("guest-card-phone.png");
await sleep(2600);
check("الظرف فتح على مهله والدعوة ظهرت", await ev(`document.body.classList.contains('inv-opened') && getComputedStyle(document.getElementById('open')).visibility==='hidden'`),
  "بعد " + ((Date.now() - t0) / 1000).toFixed(1) + " ثانية");
await shot("guest-opened-phone.png");

// ٣) الضيف: تأكيد حضور + تمنية + صورة ألبوم + بث
await ev(`(()=>{document.getElementById('rname').value='أحمد التجريبي';document.getElementById('rnote').value='مبروك يا زياد';document.getElementById('rsend').click()})()`);
await sleep(900);
check("تأكيد الحضور وصل واتأكد للضيف", await ev(`document.getElementById('tinfo').textContent.includes('تأكيدك وصل')`),
  await ev(`document.getElementById('tinfo').textContent`));
await ev(`(()=>{document.getElementById('wname').value='أحمد التجريبي';document.getElementById('wtext').value='ألف مبروك وربنا يتمم بخير';document.getElementById('wadd').click()})()`);
await sleep(700);
// صورة ألبوم: نولّد صورة كبيرة في المتصفح ونبعتها من نفس خانة الرفع
await ev(`(async()=>{const c=document.createElement('canvas');c.width=2400;c.height=1800;const x=c.getContext('2d');x.fillStyle='#c9a227';x.fillRect(0,0,2400,1800);x.fillStyle='#111';x.font='200px sans-serif';x.fillText('فرح',900,900);
  const blob=await new Promise(r=>c.toBlob(r,'image/png'));const f=new File([blob],'test.png',{type:'image/png'});
  const dt=new DataTransfer();dt.items.add(f);const up=document.getElementById('up');up.files=dt.files;up.dispatchEvent(new Event('change',{bubbles:true}))})()`);
await sleep(1800);
check("صورة الألبوم اتصغرت ووصلت", await ev(`document.getElementById('albumMsg').textContent.includes('وصلت الألبوم')`),
  await ev(`document.getElementById('albumMsg').textContent`));
const liveOpened = await ev(`(()=>{let opened='';const orig=window.open;window.open=(u)=>{opened=u};document.getElementById('live').click();window.open=orig;return opened})()`);
check("زر البث بيفتح لينك البث اللي في اللوحة", liveOpened === "https://example.com/live-test", liveOpened);

// ٤) اللوحة تاني: الوارد فيه التأكيد والتمنية والصورة
await goto(base + "/admin.html");
await sleep(1200);
const inboxText = await ev(`document.getElementById('inboxBox')?document.getElementById('inboxBox').textContent:''`);
check("تأكيد الحضور وصل اللوحة", inboxText.includes("أحمد التجريبي") && inboxText.includes("مبروك يا زياد"));
check("التمنية وصلت اللوحة", inboxText.includes("ألف مبروك وربنا يتمم بخير"));
check("صورة الألبوم وصلت اللوحة", await ev(`document.querySelectorAll('#inboxBox img').length>=1`));
await ev(`document.getElementById('inboxBox').scrollIntoView()`);
await sleep(500);
await shot("admin-inbox-phone.png");

// ٥) ضيف جديد يشوف الألبوم والتمنيات من الخادم
await goto(base + "/index.html?g=" + encodeURIComponent("ضيف تاني"));
await sleep(800);
check("التمنية باينة لضيف جديد", await ev(`document.getElementById('wishes').textContent.includes('ألف مبروك')`));
check("صورة الألبوم باينة لضيف جديد", await ev(`document.querySelectorAll('#gal img').length>=1`));

ws.close(); chrome.kill(); server.close();
const failed = results.filter(([, ok]) => !ok);
console.log(`\nالنتيجة: ${results.length - failed.length}/${results.length} عدّت` + (failed.length ? " — اللي وقع: " + failed.map(([n]) => n).join("، ") : " — كله تمام ✓"));
process.exit(failed.length ? 1 : 0);
