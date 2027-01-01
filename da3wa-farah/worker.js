// دعوة فرح — موقع كامل مجاني على Cloudflare: صفحة ضيف + لوحة تحكم + باك إند في Worker واحد، والبيانات في D1
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type,authorization",
  "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
};
const J = (o, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { ...cors, "content-type": "application/json" } });

async function sha(x) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x));
  return [...new Uint8Array(b)].map((v) => v.toString(16).padStart(2, "0")).join("");
}
const rand = () => [...crypto.getRandomValues(new Uint8Array(24))].map((v) => v.toString(16).padStart(2, "0")).join("");
const str = (v, n) => String(v ?? "").slice(0, n);

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    const p = u.pathname;

    // أي حاجة مش API هي ملفات الموقع نفسه (صفحة الضيف واللوحة)
    if (!p.startsWith("/api/")) {
      if (env.ASSETS) return env.ASSETS.fetch(req);
      return new Response("not found", { status: 404 });
    }
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });

    await env.DB.batch([
      env.DB.prepare("CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS rsvp(id INTEGER PRIMARY KEY,name TEXT,att TEXT,num TEXT,note TEXT,at TEXT)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS wishes(id INTEGER PRIMARY KEY,name TEXT,text TEXT,at TEXT)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS album(id INTEGER PRIMARY KEY,name TEXT,data TEXT,at TEXT)"),
    ]);
    const get = async (k) => {
      const r = await env.DB.prepare("SELECT v FROM kv WHERE k=?").bind(k).first();
      return r ? JSON.parse(r.v) : null;
    };
    const put = async (k, v) =>
      env.DB.prepare("INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
        .bind(k, JSON.stringify(v)).run();
    const authed = async () => {
      const t = (req.headers.get("authorization") || "").replace("Bearer ", "");
      const cur = await get("token");
      return !!(t && cur && cur.t === t && cur.exp > Date.now());
    };

    // إعدادات الدعوة والوسائط — الضيف بيقراها
    if (p === "/api/settings" && req.method === "GET")
      return J({ settings: await get("settings"), media: (await get("media")) || {} });

    // ألبوم وتمنيات المعازيم — بتظهر في الدعوة
    if (p === "/api/public") {
      const a = await env.DB.prepare("SELECT name,data FROM album ORDER BY id DESC LIMIT 60").all();
      const w = await env.DB.prepare("SELECT name,text FROM wishes ORDER BY id DESC LIMIT 60").all();
      return J({ album: a.results, wishes: w.results });
    }

    // اللوحة لسه من غير كلمة سر ولا اتظبطت؟
    if (p === "/api/login-status") return J({ set: !!(await get("pass")) });

    // أول دخول: زياد بيختار كلمة السر وبتتخزن مشفرة بملح، وبعد كده هي دي كلمة سره
    if (p === "/api/login" && req.method === "POST") {
      const { password } = await req.json().catch(() => ({}));
      if (!password || String(password).length < 6) return J({ error: "password" }, 400);
      let cur = await get("pass");
      if (!cur) {
        cur = { salt: rand(), hash: "" };
        cur.hash = await sha(cur.salt + password);
        await put("pass", cur);
      } else if (cur.hash !== (await sha(cur.salt + password))) {
        return J({ error: "wrong" }, 401);
      }
      const token = rand() + rand();
      await put("token", { t: token, exp: Date.now() + 30 * 24 * 3600 * 1000 });
      return J({ token });
    }

    // حفظ إعدادات اللوحة (شكل/فتح/فونت/بيانات/لينك بث/وسائط) — بكلمة السر بس
    if (p === "/api/settings" && req.method === "PUT") {
      if (!(await authed())) return J({ error: "auth" }, 401);
      const d = await req.json().catch(() => null);
      if (!d) return J({ error: "bad json" }, 400);
      if (JSON.stringify(d).length > 1800000) return J({ error: "too large" }, 413);
      await put("settings", d.settings || {});
      await put("media", d.media || {});
      return J({ ok: true });
    }

    // وارد المعازيم في اللوحة — بكلمة السر بس
    if (p === "/api/inbox") {
      if (!(await authed())) return J({ error: "auth" }, 401);
      const r = await env.DB.prepare("SELECT name,att,num,note FROM rsvp ORDER BY id DESC LIMIT 500").all();
      const w = await env.DB.prepare("SELECT name,text FROM wishes ORDER BY id DESC LIMIT 500").all();
      const a = await env.DB.prepare("SELECT name,data FROM album ORDER BY id DESC LIMIT 200").all();
      return J({ rsvp: r.results, wishes: w.results, album: a.results });
    }

    // تأكيد حضور من الضيف
    if (p === "/api/rsvp" && req.method === "POST") {
      const d = await req.json().catch(() => ({}));
      if (!str(d.name, 80).trim()) return J({ error: "name" }, 400);
      await env.DB.prepare("INSERT INTO rsvp(name,att,num,note,at) VALUES(?,?,?,?,?)")
        .bind(str(d.name, 80), str(d.att, 40), str(d.num, 10), str(d.note, 300), new Date().toISOString()).run();
      return J({ ok: true });
    }

    // تمنية من الضيف
    if (p === "/api/wish" && req.method === "POST") {
      const d = await req.json().catch(() => ({}));
      if (!str(d.text, 500).trim()) return J({ error: "text" }, 400);
      await env.DB.prepare("INSERT INTO wishes(name,text,at) VALUES(?,?,?)")
        .bind(str(d.name || "ضيف", 80), str(d.text, 500), new Date().toISOString()).run();
      return J({ ok: true });
    }

    // صورة ألبوم من الضيف (بتتصغر في تليفونه قبل ما تتبعت)
    if (p === "/api/album" && req.method === "POST") {
      const d = await req.json().catch(() => ({}));
      if (!/^data:image\/(jpeg|png|webp|gif);base64,/.test(String(d.data || "")) || d.data.length > 1600000)
        return J({ error: "image" }, 400);
      await env.DB.prepare("INSERT INTO album(name,data,at) VALUES(?,?,?)")
        .bind(str(d.name || "ضيف", 80), d.data, new Date().toISOString()).run();
      return J({ ok: true });
    }

    // تصفير الدعوة بالكامل (بيانات المعازيم والإعدادات وكلمة السر) — بكلمة السر بس،
    // عشان زياد يقدر يبدأ نضيف بعد أي تجربة ويرجع يختار كلمة سره بنفسه
    if (p === "/api/reset" && req.method === "POST") {
      if (!(await authed())) return J({ error: "auth" }, 401);
      await env.DB.batch([
        env.DB.prepare("DELETE FROM kv"),
        env.DB.prepare("DELETE FROM rsvp"),
        env.DB.prepare("DELETE FROM wishes"),
        env.DB.prepare("DELETE FROM album"),
      ]);
      return J({ ok: true });
    }

    return J({ error: "not found" }, 404);
  },
};
