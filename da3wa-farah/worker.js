// دعوة فرح — دعوات كتير لناس ومناسبات مختلفة، موقع واحد مجاني على Cloudflare:
// صفحة ضيف + لوحة تحكم لزياد بس + باك إند في Worker واحد، والبيانات في D1.
// كل دعوة لوحدها: بياناتها ووسائطها ومعازيمها وتمنياتها وألبومها، ولينكها ?i=slug&g=اسم الضيف.
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type,authorization",
  "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
};
const J = (o, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { ...cors, "content-type": "application/json", "cache-control": "no-store" } });

async function sha(x) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x));
  return [...new Uint8Array(b)].map((v) => v.toString(16).padStart(2, "0")).join("");
}
const rand = (n = 24) => [...crypto.getRandomValues(new Uint8Array(n))].map((v) => v.toString(16).padStart(2, "0")).join("");
const str = (v, n) => String(v ?? "").slice(0, n);
const OCCASIONS = ["wedding", "engagement", "katb", "moving", "baby", "other"];
const slugify = (s) =>
  String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    const p = u.pathname;

    if (!p.startsWith("/api/")) {
      if (env.ASSETS) return env.ASSETS.fetch(req);
      return new Response("not found", { status: 404 });
    }
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });

    await env.DB.batch([
      env.DB.prepare("CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS invitations(id TEXT PRIMARY KEY,slug TEXT UNIQUE,occasion TEXT,settings TEXT,media TEXT,created TEXT,updated TEXT)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS rsvp(id INTEGER PRIMARY KEY,name TEXT,att TEXT,num TEXT,note TEXT,at TEXT,inv TEXT)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS wishes(id INTEGER PRIMARY KEY,name TEXT,text TEXT,at TEXT,inv TEXT)"),
      env.DB.prepare("CREATE TABLE IF NOT EXISTS album(id INTEGER PRIMARY KEY,name TEXT,data TEXT,at TEXT,inv TEXT)"),
    ]);
    // ترقية الجداول القديمة: عمود الدعوة لو مش موجود
    for (const t of ["rsvp", "wishes", "album"]) {
      try { await env.DB.prepare(`ALTER TABLE ${t} ADD COLUMN inv TEXT`).run(); } catch (e) { /* موجود أصلًا */ }
    }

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

    // ترحيل الدعوة القديمة الواحدة لأول دعوة، من غير ما نلمس كلمة السر
    async function ensureMain() {
      const row = await env.DB.prepare("SELECT id FROM invitations ORDER BY created ASC LIMIT 1").first();
      if (row) return;
      const settings = (await get("settings")) || {};
      const media = (await get("media")) || {};
      const now = new Date().toISOString();
      await env.DB.prepare("INSERT OR IGNORE INTO invitations(id,slug,occasion,settings,media,created,updated) VALUES(?,?,?,?,?,?,?)")
        .bind("main", "main", settings.occasion || "wedding", JSON.stringify(settings), JSON.stringify(media), now, now).run();
      for (const t of ["rsvp", "wishes", "album"])
        await env.DB.prepare(`UPDATE ${t} SET inv='main' WHERE inv IS NULL OR inv=''`).run();
    }
    await ensureMain();

    const invRow = async (key) => {
      if (key) {
        const r = await env.DB.prepare("SELECT * FROM invitations WHERE id=? OR slug=?").bind(String(key), String(key)).first();
        if (r) return r;
      }
      return env.DB.prepare("SELECT * FROM invitations ORDER BY created ASC LIMIT 1").first();
    };
    const invOut = (r) => r && ({
      id: r.id, slug: r.slug, occasion: r.occasion,
      settings: JSON.parse(r.settings || "{}"), media: JSON.parse(r.media || "{}"),
      created: r.created, updated: r.updated,
    });
    const body = async () => req.json().catch(() => null);

    // ---------- دخول اللوحة ----------
    if (p === "/api/login-status") return J({ set: !!(await get("pass")) });
    if (p === "/api/login" && req.method === "POST") {
      const d = (await body()) || {};
      const password = d.password;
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

    // ---------- دعوة واحدة للضيف ----------
    if ((p === "/api/invitation" || p === "/api/settings") && req.method === "GET") {
      const r = await invRow(u.searchParams.get("i"));
      const o = invOut(r);
      return J({ invitation: { id: o.id, slug: o.slug, occasion: o.occasion }, settings: o.settings, media: o.media });
    }
    if (p === "/api/public") {
      const r = await invRow(u.searchParams.get("i"));
      const a = await env.DB.prepare("SELECT id,name FROM album WHERE inv=? ORDER BY id DESC LIMIT 60").bind(r.id).all();
      const w = await env.DB.prepare("SELECT name,text FROM wishes WHERE inv=? ORDER BY id DESC LIMIT 60").bind(r.id).all();
      // الصور بترجع بمعرّف بس، مش بيانات قابلة للتنزيل المباشر من الصفحة
      return J({ album: a.results, wishes: w.results });
    }
    // صورة ألبوم للعرض جوه الدعوة بس: مفيش زرار ولا لينك تنزيل، والصفحة مانعة السحب والقائمة
    const imgMatch = p.match(/^\/api\/album-image\/(\d+)$/);
    if (imgMatch && req.method === "GET") {
      const r = await invRow(u.searchParams.get("i"));
      const row = await env.DB.prepare("SELECT data FROM album WHERE id=? AND inv=?").bind(+imgMatch[1], r.id).first();
      const m = row && String(row.data || "").match(/^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/);
      if (!m) return J({ error: "not found" }, 404);
      const bin = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
      return new Response(bin, {
        headers: {
          "content-type": m[1],
          "content-disposition": "inline",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "cross-origin-resource-policy": "same-origin",
        },
      });
    }

    // ---------- مساعد ذكاء اصطناعي جوه اللوحة: زياد بس ----------
    if (p === "/api/admin/ai" && req.method === "POST") {
      if (!(await authed())) return J({ error: "auth" }, 401);
      if (!env.AI) return J({ error: "ai unavailable" }, 503);
      const d = (await body()) || {};
      const kind = str(d.kind, 20), prompt = str(d.prompt, 1000);
      const ctx = `المناسبة: ${str(d.occasion, 30)}، الأسماء: ${str(d.groom, 60)} و${str(d.bride, 60)}، الشكل: ${str(d.theme, 30)}، الفتح: ${str(d.opening, 30)}، الخط: ${str(d.font, 30)}`;
      const ask = kind === "invite" ? "اكتب نص دعوة قصير وفخم بالعربي المصري الراقي، سطرين بالكتير."
        : kind === "style" ? "اقترح شكل وفتح ظرف وخط مناسبين وسبب قصير لكل اختيار."
        : kind === "wish" ? "اكتب كلام تمنيات قصير ومناسب للمناسبة."
        : (prompt || "ساعد في تحسين دعوة الفرح دي باقتراح عملي قصير.");
      try {
        const out = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
          messages: [
            { role: "system", content: "انت مساعد دعوات مناسبات مصري. رد بالعربي ببساطة وباختصار، من غير ما تخترع أسعار أو مواعيد أو أماكن." },
            { role: "user", content: ctx + "\n" + ask + (prompt && kind !== "free" ? "\nطلب إضافي: " + prompt : "") },
          ],
          max_tokens: 400,
        });
        const text = str(out && (out.response || out.result || ""), 3000).trim();
        if (!text) return J({ error: "ai empty" }, 503);
        return J({ text });
      } catch (e) { return J({ error: "ai unavailable" }, 503); }
    }

    // ---------- إدارة الدعوات: زياد بس ----------
    if (p === "/api/admin/invitations" && req.method === "GET") {
      if (!(await authed())) return J({ error: "auth" }, 401);
      const rows = await env.DB.prepare("SELECT * FROM invitations ORDER BY created ASC").all();
      return J({ invitations: rows.results.map(invOut) });
    }
    if (p === "/api/admin/invitations" && req.method === "POST") {
      if (!(await authed())) return J({ error: "auth" }, 401);
      const d = await body();
      if (!d) return J({ error: "bad json" }, 400);
      if (JSON.stringify(d).length > 1800000) return J({ error: "too large" }, 413);
      const settings = d.settings || {};
      const occasion = OCCASIONS.includes(d.occasion || settings.occasion) ? (d.occasion || settings.occasion) : "wedding";
      settings.occasion = occasion;
      const id = "inv-" + rand(6);
      let slug = slugify(d.slug || settings.slug || (settings.groom && settings.bride ? "" : "")) || id;
      const clash = await env.DB.prepare("SELECT id FROM invitations WHERE slug=?").bind(slug).first();
      if (clash) slug = slug + "-" + rand(3);
      const now = new Date().toISOString();
      await env.DB.prepare("INSERT INTO invitations(id,slug,occasion,settings,media,created,updated) VALUES(?,?,?,?,?,?,?)")
        .bind(id, slug, occasion, JSON.stringify(settings), JSON.stringify(d.media || {}), now, now).run();
      return J({ invitation: invOut(await invRow(id)) });
    }
    const adminInv = p.match(/^\/api\/admin\/invitations\/([^/]+)(\/clear)?$/);
    if (adminInv) {
      if (!(await authed())) return J({ error: "auth" }, 401);
      const r = await invRow(decodeURIComponent(adminInv[1]));
      if (!r || (r.id !== decodeURIComponent(adminInv[1]) && r.slug !== decodeURIComponent(adminInv[1])))
        return J({ error: "not found" }, 404);
      if (adminInv[2] === "/clear" && req.method === "POST") {
        // تصفير وارد دعوة واحدة بس (تجربة/تنضيف) — كلمة السر والدعوات التانية ما بتتلمسش
        await env.DB.batch([
          env.DB.prepare("DELETE FROM rsvp WHERE inv=?").bind(r.id),
          env.DB.prepare("DELETE FROM wishes WHERE inv=?").bind(r.id),
          env.DB.prepare("DELETE FROM album WHERE inv=?").bind(r.id),
        ]);
        return J({ ok: true });
      }
      if (req.method === "PUT") {
        const d = await body();
        if (!d) return J({ error: "bad json" }, 400);
        if (JSON.stringify(d).length > 1800000) return J({ error: "too large" }, 413);
        const settings = d.settings || JSON.parse(r.settings || "{}");
        const occasion = OCCASIONS.includes(d.occasion || settings.occasion) ? (d.occasion || settings.occasion) : r.occasion;
        settings.occasion = occasion;
        await env.DB.prepare("UPDATE invitations SET occasion=?,settings=?,media=?,updated=? WHERE id=?")
          .bind(occasion, JSON.stringify(settings), JSON.stringify(d.media ?? JSON.parse(r.media || "{}")), new Date().toISOString(), r.id).run();
        return J({ ok: true, invitation: invOut(await invRow(r.id)) });
      }
      if (req.method === "DELETE") {
        const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM invitations").first();
        if ((count.n || 0) <= 1) return J({ error: "last invitation" }, 400);
        await env.DB.batch([
          env.DB.prepare("DELETE FROM rsvp WHERE inv=?").bind(r.id),
          env.DB.prepare("DELETE FROM wishes WHERE inv=?").bind(r.id),
          env.DB.prepare("DELETE FROM album WHERE inv=?").bind(r.id),
          env.DB.prepare("DELETE FROM invitations WHERE id=?").bind(r.id),
        ]);
        return J({ ok: true });
      }
    }
    // حفظ قديم متوافق: بيحفظ في الدعوة المطلوبة أو أول دعوة
    if (p === "/api/settings" && req.method === "PUT") {
      if (!(await authed())) return J({ error: "auth" }, 401);
      const d = await body();
      if (!d) return J({ error: "bad json" }, 400);
      if (JSON.stringify(d).length > 1800000) return J({ error: "too large" }, 413);
      const r = await invRow(d.inv || u.searchParams.get("i"));
      const settings = d.settings || {};
      const occasion = OCCASIONS.includes(settings.occasion) ? settings.occasion : r.occasion;
      settings.occasion = occasion;
      await env.DB.prepare("UPDATE invitations SET occasion=?,settings=?,media=?,updated=? WHERE id=?")
        .bind(occasion, JSON.stringify(settings), JSON.stringify(d.media || {}), new Date().toISOString(), r.id).run();
      return J({ ok: true });
    }

    // وارد دعوة واحدة — زياد بس، ومسح صور المعازيم من هنا بس
    if (p === "/api/inbox") {
      if (!(await authed())) return J({ error: "auth" }, 401);
      const r = await invRow(u.searchParams.get("i"));
      const rsvp = await env.DB.prepare("SELECT id,name,att,num,note FROM rsvp WHERE inv=? ORDER BY id DESC LIMIT 500").bind(r.id).all();
      const w = await env.DB.prepare("SELECT id,name,text FROM wishes WHERE inv=? ORDER BY id DESC LIMIT 500").bind(r.id).all();
      const a = await env.DB.prepare("SELECT id,name FROM album WHERE inv=? ORDER BY id DESC LIMIT 200").bind(r.id).all();
      return J({ invitation: { id: r.id, slug: r.slug, occasion: r.occasion }, rsvp: rsvp.results, wishes: w.results, album: a.results });
    }
    const delAlbum = p.match(/^\/api\/admin\/album\/(\d+)$/);
    if (delAlbum && req.method === "DELETE") {
      if (!(await authed())) return J({ error: "auth" }, 401);
      await env.DB.prepare("DELETE FROM album WHERE id=?").bind(+delAlbum[1]).run();
      return J({ ok: true });
    }

    // ---------- من الضيف، على دعوته هو بس ----------
    if (p === "/api/rsvp" && req.method === "POST") {
      const d = (await body()) || {};
      if (!str(d.name, 80).trim()) return J({ error: "name" }, 400);
      const r = await invRow(d.inv);
      await env.DB.prepare("INSERT INTO rsvp(name,att,num,note,at,inv) VALUES(?,?,?,?,?,?)")
        .bind(str(d.name, 80), str(d.att, 40), str(d.num, 10), str(d.note, 300), new Date().toISOString(), r.id).run();
      return J({ ok: true });
    }
    if (p === "/api/wish" && req.method === "POST") {
      const d = (await body()) || {};
      if (!str(d.text, 500).trim()) return J({ error: "text" }, 400);
      const r = await invRow(d.inv);
      await env.DB.prepare("INSERT INTO wishes(name,text,at,inv) VALUES(?,?,?,?)")
        .bind(str(d.name || "ضيف", 80), str(d.text, 500), new Date().toISOString(), r.id).run();
      return J({ ok: true });
    }
    if (p === "/api/album" && req.method === "POST") {
      const d = (await body()) || {};
      if (!/^data:image\/(jpeg|png|webp|gif);base64,/.test(String(d.data || "")) || d.data.length > 1600000)
        return J({ error: "image" }, 400);
      const r = await invRow(d.inv);
      const res = await env.DB.prepare("INSERT INTO album(name,data,at,inv) VALUES(?,?,?,?)")
        .bind(str(d.name || "ضيف", 80), d.data, new Date().toISOString(), r.id).run();
      return J({ ok: true, id: res.meta && res.meta.last_row_id });
    }
    // مفيش أي مسح من الضيف: اللي رفع صورة ما يقدرش يمسحها، المسح من لوحة زياد بس
    if (p.startsWith("/api/album") || p.startsWith("/api/rsvp") || p.startsWith("/api/wish"))
      return J({ error: "not allowed" }, 405);

    return J({ error: "not found" }, 404);
  },
};
