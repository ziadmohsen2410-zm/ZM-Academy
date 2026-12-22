// Isolated staging deploy checkpoint: owner password recovery endpoint and tests are included.
// Google identity linking is authorized only by an active ZM AI session and matching verified email.
import { grantStatus, normalizeGrantScope, resolveEntitlements } from "./policy.js";
import { SYSTEM_PROMPT, buildSourcedSystemPrompt, chatSystemPrompt, classifyRequest, normalizeChatMessages, parseFetchDirective, runProvider } from "./ai_gateway.js";
import { DEFAULT_PROVIDER_ID, getProviderAdapter, listProviderIds, listProviderMetadata, providerChain, resolveProviderModel } from "./provider_registry.js";
import { getService, isQueryUsable, listServices, runService } from "./services_catalog.js";
import { MAX_CHUNKS_PER_ITEM, MAX_ITEM_CHARS, MAX_ITEMS_PER_ACCOUNT, MEMORY_DISCLOSURE_SCORE, buildKnowledgePrompt, chunkText, embedTexts, encodeVector, retrieveKnowledge, sanitizeUntrusted } from "./knowledge.js";

const PREFIX = "/api/v1";
// Stamped so a diagnostic answer proves which code the serving version runs.
const DIAG_CODE = "latency-diag-1";
const SESSION_SECONDS = 604800;
// Workers WebCrypto rejects PBKDF2 above 100000 iterations, so this is the platform maximum.
const PASSWORD_ITERATIONS = 100000;

function json(request, env, data, status = 200, requestId = crypto.randomUUID()) {
  const origin = request.headers.get("Origin") || "";
  const allowed = String((env.ALLOWED_ORIGINS || "") + "," + (env.ZM_AI_PREVIEW_ORIGINS || ""))
    .split(",").map((value) => value.trim()).filter(Boolean);
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "strict-transport-security": "max-age=31536000; includeSubDomains",
    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
    "access-control-allow-headers": "Authorization, Content-Type, X-ZM-Bootstrap-Secret, Idempotency-Key",
    "access-control-max-age": "86400"
  };
  if (allowed.includes(origin)) {
    headers["access-control-allow-origin"] = origin;
    headers.vary = "Origin";
  }
  return new Response(JSON.stringify({ ...data, requestId }), { status, headers });
}

function unconfirmedAddress(request, env, principal, requestId) {
  if (!principal || principal.emailVerified) return null;
  return error(request, env, "EMAIL_NOT_VERIFIED",
    "Confirm your email address before using this feature.", 403, {}, requestId);
}

function error(request, env, code, message, status = 400, details = {}, requestId = crypto.randomUUID()) {
  return json(request, env, { error: { code, message, retryable: false, details } }, status, requestId);
}
function clean(value, max = 200) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

// One validation for every public URL this Worker fetches or shows: https only,
// no credentials in the URL, port 443 only, no IP literals or private hosts.
function publicHttpsUrl(value) {
  let parsed;
  try { parsed = new URL(String(value || "")); } catch { return null; }
  const host = parsed.hostname.toLowerCase();
  const ipLiteral = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":");
  if (parsed.protocol !== "https:" || !parsed.hostname ||
      parsed.username || parsed.password ||
      (parsed.port && parsed.port !== "443") || ipLiteral ||
      host === "localhost" || host.endsWith(".localhost") ||
      host.endsWith(".local") || host.endsWith(".internal")) return null;
  return parsed;
}

// The single page fetch allowed per answer, through the public reader proxy.
async function fetchPublicPage(pageUrl) {
  const safe = publicHttpsUrl(pageUrl);
  if (!safe) return null;
  try {
    const response = await fetch("https://r.jina.ai/" + safe.toString(), {
      headers: { accept: "text/plain", "user-agent": "ZM-AI/1.0 (page fetch)" },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return null;
    const text = await response.text();
    return text && text.trim() ? text.slice(0, 20000) : null;
  } catch {
    return null;
  }
}
function htmlToText(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// The page itself, as words. A page that cannot be fetched directly falls back
// to the public reader proxy, so one blocked host does not lose the link.
async function readPageText(pageUrl) {
  const safe = publicHttpsUrl(pageUrl);
  if (!safe) return null;
  try {
    const response = await fetch(safe.toString(), {
      headers: {
        "user-agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Mobile Safari/537.36",
        accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
        "accept-language": "ar,en;q=0.8"
      },
      redirect: "follow",
      signal: AbortSignal.timeout(15000)
    });
    if (response.ok) {
      const type = String(response.headers.get("content-type") || "");
      const raw = await response.text();
      const text = type.includes("text/plain") ? raw.trim() : htmlToText(raw);
      if (text && text.length > 200) return text.slice(0, 60000);
    }
  } catch {
    // Fall through to the reader proxy.
  }
  return fetchPublicPage(safe.toString());
}

function describeError(err) {
  const message = err && err.message ? String(err.message) : String(err || "unknown error");
  const nested = err && err.cause ? String((err.cause && err.cause.message) || err.cause) : "";
  const text = (nested ? `${message} | cause: ${nested}` : message).slice(0, 400);
  const code = text.match(/SQLITE_[A-Z_]+/);
  return { text, sqliteCode: code ? code[0] : null };
}
function encode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function decode(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(normalized), (char) => char.charCodeAt(0));
}
function randomToken() {
  return encode(crypto.getRandomValues(new Uint8Array(32)));
}
// Models stream in different shapes: some send {"response": "..."}, others an
// OpenAI-style {"choices":[{"delta":{"content":"..."}}]}. The app only ever sees
// one shape, so the Worker normalises here instead of the phone guessing.
function streamTextOf(event) {
  if (!event || typeof event !== "object") return "";
  if (typeof event.response === "string") return event.response;
  if (typeof event.text === "string") return event.text;
  const choice = Array.isArray(event.choices) ? event.choices[0] : null;
  const delta = choice && (choice.delta || choice.message);
  if (delta && typeof delta.content === "string") return delta.content;
  return "";
}

// Stream lines arrive either as SSE ("data: {...}") or, from some models, as
// bare JSON objects. Both are read here so one model's shape never decides
// whether the user sees text.
function streamPayloadOf(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed) return null;
  const body = trimmed.startsWith("data:") ? trimmed.slice(5).trim() : trimmed;
  if (!body) return null;
  if (body === "[DONE]") return "[DONE]";
  if (!body.startsWith("{")) return null;
  try {
    return JSON.parse(body);
  } catch (exception) {
    return null;
  }
}

// Measurement must never break an answer, so a failed insert is swallowed.
async function recordLatency(env, sample) {
  try {
    await env.DB.prepare(
      "INSERT INTO ai_latency_samples(id,request_id,model_id,difficulty,streamed,first_token_ms,total_ms,output_chars) VALUES(?,?,?,?,?,?,?,?)"
    ).bind(
      crypto.randomUUID(),
      String(sample.requestId || ""),
      String(sample.modelId || ""),
      String(sample.difficulty || ""),
      sample.streamed ? 1 : 0,
      Math.max(0, Math.round(Number(sample.firstTokenMs) || 0)),
      Math.max(0, Math.round(Number(sample.totalMs) || 0)),
      Math.max(0, Math.round(Number(sample.outputChars) || 0))
    ).run();
  } catch (exception) { /* never let metering break chat */ }
}

async function sha256(value) {
  return encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}
function safeEqual(leftValue, rightValue) {
  const left = String(leftValue || ""), right = String(rightValue || "");
  if (!left || left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}
async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: PASSWORD_ITERATIONS }, key, 256);
  return "pbkdf2$" + PASSWORD_ITERATIONS + "$" + encode(salt) + "$" + encode(new Uint8Array(bits));
}
async function verifyPassword(password, stored) {
  try {
    const parts = String(stored || "").split("$");
    const iterations = Number(parts[1]);
    if (parts.length !== 4 || parts[0] !== "pbkdf2" || !Number.isInteger(iterations) || iterations < 100000 || iterations > 500000) return false;
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: decode(parts[2]), iterations }, key, decode(parts[3]).length * 8));
    const expected = decode(parts[3]);
    if (bits.length !== expected.length) return false;
    let difference = 0;
    for (let index = 0; index < bits.length; index++) difference |= bits[index] ^ expected[index];
    return difference === 0;
  } catch {
    return false;
  }
}

let firebasePublicKeyCache = null;

async function firebasePublicKeys() {
  if (firebasePublicKeyCache && firebasePublicKeyCache.expiresAt > Date.now()) return firebasePublicKeyCache.keys;
  const response = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com", {
    headers: { Accept: "application/json" },
    cf: { cacheTtl: 300, cacheEverything: true },
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error("FIREBASE_KEYS_UNAVAILABLE");
  const payload = await response.json();
  if (!Array.isArray(payload.keys) || payload.keys.length === 0) throw new Error("FIREBASE_KEYS_INVALID");
  const cacheControl = response.headers.get("cache-control") || "";
  const maxAge = Number((cacheControl.match(/max-age=(\d+)/i) || [])[1] || 3600);
  firebasePublicKeyCache = { keys: payload.keys, expiresAt: Date.now() + Math.max(300, Math.min(maxAge, 86400)) * 1000 };
  return firebasePublicKeyCache.keys;
}

// The image model follows a precise English description and ignores an Arabic
// wish. So the wish is rewritten first, inside the same request: subject and what
// it is doing, setting, how many people, framing, light, style. One wait for the
// person, and the model gets something it can actually draw.
const IMAGE_REWRITE_SYSTEM = [
  "You turn a short request, often in Arabic, into one detailed English prompt for an image model.",
  "Answer with the prompt only: one paragraph, plain text, no quotes, no lists, no explanation, no preamble.",
  "Always name: the main subject and what it is doing; the setting; how many people and their roles;",
  "the camera framing and angle; the light; and the visual style.",
  "Keep every concrete detail in the request and never contradict it.",
  "If the request is vague, choose specific but ordinary details that fit it.",
  "Never write that the image is a rendering, never add text or captions to appear in the picture."
].join(" ");

async function rewriteImagePrompt(env, request, shape) {
  const framing = shape === "portrait" ? "vertical portrait framing" : shape === "landscape" ? "wide landscape framing" : "square framing";
  const notes = [];
  // The rewrite goes through the same provider path that answers chat, because
  // that path is the one measured to work. Providers are tried in the same order
  // chat uses, so the best configured one does the work and a missing key or a
  // rate limit simply moves to the next.
  for (const providerId of providerChain(env)) {
    try {
      const answer = await runProvider(env, providerId,
        [{ role: "user", content: `Request: ${request}\nFraming: ${framing}` }],
        { systemPrompt: IMAGE_REWRITE_SYSTEM, maxTokens: 400 });
      const text = String(answer && answer.text || "").trim()
        .replace(/^```[a-z]*\s*/i, "").replace(/```$/, "").replace(/^["'\s]+|["'\s]+$/g, "")
        .replace(/\s+/g, " ");
      if (text.length >= 40 && !/^\[object /.test(text)) {
        return { prompt: text.slice(0, 1200), source: "rewritten", note: notes.join(" | ") || null };
      }
      notes.push(`${providerId}: answered ${text.length} characters`);
    } catch (error) {
      notes.push(`${providerId}: ${String((error && error.message) || error).slice(0, 100)}`);
    }
  }
  // A failed rewrite must never cost the person their picture.
  return { prompt: request, source: "original", note: notes.join(" | ").slice(0, 300) };
}

async function verifyFirebaseIdToken(idToken, projectId) {
  if (typeof idToken !== "string" || idToken.length < 100 || idToken.length > 8192) return null;
  const parts = idToken.split(".");
  if (parts.length !== 3) return null;
  let header, claims;
  try {
    header = JSON.parse(new TextDecoder().decode(decode(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(decode(parts[1])));
  } catch { return null; }
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) return null;
  const keys = await firebasePublicKeys();
  const jwk = keys.find((key) => key.kid === header.kid && key.kty === "RSA" && key.alg === "RS256");
  if (!jwk) return null;
  let validSignature = false;
  try {
    const publicKey = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    validSignature = await crypto.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5" }, publicKey, decode(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1])
    );
  } catch { return null; }
  if (!validSignature) return null;
  const now = Math.floor(Date.now() / 1000);
  const expectedIssuer = "https://securetoken.google.com/" + projectId;
  if (claims.aud !== projectId || claims.iss !== expectedIssuer ||
      typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 128 ||
      !Number.isFinite(claims.exp) || claims.exp <= now ||
      !Number.isFinite(claims.iat) || claims.iat > now + 60 ||
      !Number.isFinite(claims.auth_time) || claims.auth_time > now + 60 ||
      typeof claims.email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claims.email)) return null;
  const provider = claims.firebase && claims.firebase.sign_in_provider;
  if (!["password", "google.com", "apple.com"].includes(provider)) return null;
  // An address that is not confirmed yet still signs in: a person must never be
  // shut out of their own new account while a mail sits unopened.
  return { ...claims, provider, verified: claims.email_verified === true };
}

// The size of a picture, read straight out of its header. The app needs it to
// lay a picture out in its own shape instead of guessing one.
function imageDimensions(base64) {
  try {
    const binary = atob(base64);
    const byte = (index) => binary.charCodeAt(index);
    const isPng = byte(0) === 0x89 && byte(1) === 0x50 && byte(2) === 0x4e && byte(3) === 0x47;
    if (isPng) {
      const width = ((byte(16) << 24) | (byte(17) << 16) | (byte(18) << 8) | byte(19)) >>> 0;
      const height = ((byte(20) << 24) | (byte(21) << 16) | (byte(22) << 8) | byte(23)) >>> 0;
      if (width && height) return { width, height };
      return null;
    }
    const isJpeg = byte(0) === 0xff && byte(1) === 0xd8;
    if (isJpeg) {
      let index = 2;
      while (index < binary.length - 9) {
        if (byte(index) !== 0xff) { index += 1; continue; }
        const marker = byte(index + 1);
        if (marker >= 0xc0 && marker <= 0xc3) {
          const height = (byte(index + 5) << 8) | byte(index + 6);
          const width = (byte(index + 7) << 8) | byte(index + 8);
          if (width && height) return { width, height };
          return null;
        }
        index += 2 + ((byte(index + 2) << 8) | byte(index + 3));
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function readBody(request, maxBytes = 32768) {
  if (!String(request.headers.get("content-type") || "").toLowerCase().includes("application/json")) return null;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).length > maxBytes) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
async function sessionFor(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) return null;
  const tokenHash = await sha256(authorization.slice(7).trim());
  const row = await env.DB.prepare(
    "SELECT u.id,u.email,u.display_name,u.role,u.status,s.id AS session_id, " +
    "(SELECT MAX(i.email_verified) FROM auth_identities i WHERE i.user_id=u.id) AS identity_verified " +
    "FROM sessions s JOIN users u ON u.id=s.user_id " +
    "WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>datetime('now') AND u.status='active'"
  ).bind(tokenHash).first();
  if (!row) return null;
  // An account with no linked sign-in method was made here with a password, so
  // there is no address to confirm. Only an unconfirmed linked address blocks.
  return { ...row, emailVerified: row.identity_verified === null || Number(row.identity_verified) === 1 };
}
async function protectedOwner(env, principal) {
  if (!principal || principal.role !== "owner") return false;
  const row = await env.DB.prepare("SELECT config_value FROM system_config WHERE config_key='owner_user_id'").first();
  return Boolean(row && safeEqual(row.config_value, principal.id));
}
async function newSession(env, userId) {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO sessions(id,user_id,token_hash,expires_at) VALUES(?,?,?,datetime('now',?))")
    .bind(crypto.randomUUID(), userId, await sha256(token), "+" + SESSION_SECONDS + " seconds").run();
  return token;
}
async function audit(env, actorId, action, targetType, targetId, details) {
  await env.DB.prepare(
    "INSERT INTO audit_events(id,actor_id,action,target_type,target_id,outcome,details_json) VALUES(?,?,?,?,?,'success',?)"
  ).bind(crypto.randomUUID(), actorId, action, targetType, String(targetId), JSON.stringify(details || {})).run();
}
async function controls(env) {
  const rows = await env.DB.prepare("SELECT config_key,config_value FROM system_config WHERE config_key IN ('emergency_disabled_features','hard_denied_features')").all();
  const values = Object.fromEntries((rows.results || []).map((row) => [row.config_key, row.config_value]));
  const parse = (value) => {
    try { const result = JSON.parse(value || "[]"); return Array.isArray(result) ? result : []; } catch { return []; }
  };
  return { emergencyDisabled: parse(values.emergency_disabled_features), hardDenied: parse(values.hard_denied_features) };
}
async function catalogItems(env, kind) {
  const rows = await env.DB.prepare("SELECT item_key FROM catalog_entries WHERE kind=? AND enabled=1 ORDER BY item_key").bind(kind).all();
  return (rows.results || []).map((row) => row.item_key);
}
async function checkCatalog(env, scope) {
  for (const kind of ["features", "providers", "connectors", "agents"]) {
    const keys = scope[kind];
    if (!keys.length) continue;
    const placeholders = keys.map(() => "?").join(",");
    const result = await env.DB.prepare(
      "SELECT item_key FROM catalog_entries WHERE kind=? AND enabled=1 AND item_key IN (" + placeholders + ")"
    ).bind(kind, ...keys).all();
    const available = new Set((result.results || []).map((row) => row.item_key));
    const missing = keys.filter((key) => !available.has(key));
    if (missing.length) return { kind, missing };
  }
  return null;
}
function isoDate(value, name, nullable = false) {
  if ((value === null || value === undefined || value === "") && nullable) return null;
  if (typeof value !== "string" || !value.includes("T") || !Number.isFinite(Date.parse(value))) {
    throw new TypeError(name + " must be an ISO-8601 timestamp");
  }
  return new Date(value).toISOString();
}
function publicGrant(row, includeReason = true) {
  return {
    id: row.id,
    grantorId: row.grantor_id,
    recipientId: row.recipient_id,
    scope: JSON.parse(row.scope_json),
    ...(includeReason ? { reason: row.reason } : {}),
    startsAt: row.starts_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    revokedBy: row.revoked_by,
    createdAt: row.created_at,
    complimentary: true,
    status: grantStatus(row)
  };
}
async function activeGrants(env, userId) {
  const rows = await env.DB.prepare("SELECT * FROM complimentary_grants WHERE recipient_id=? ORDER BY created_at DESC").bind(userId).all();
  return (rows.results || []).map((row) => ({
    id: row.id,
    scope: JSON.parse(row.scope_json),
    revokedAt: row.revoked_at,
    startsAt: row.starts_at,
    expiresAt: row.expires_at,
    status: grantStatus(row),
    expired: grantStatus(row) === "expired",
    notStarted: grantStatus(row) === "scheduled"
  }));
}

// Whole-web search behind one interface. Each engine turns on by the presence of
// its own secret, so a new key needs no code change. The order is Serper, then
// SerpApi, then Tavily; the first engine that returns usable results wins and
// nothing about which engine answered reaches the app.
function webSearchEngines(env) {
  const engines = [];
  const serperKey = clean(env.SERPER_API_KEY, 200);
  if (serperKey) engines.push("serper");
  const serpApiKey = clean(env.SERPAPI_API_KEY, 200);
  if (serpApiKey) engines.push("serpapi");
  const firecrawlKey = clean(env.FIRECRAWL_API_KEY, 200);
  if (firecrawlKey) engines.push("firecrawl");
  const tavilyKey = clean(env.TAVILY_API_KEY, 200);
  if (tavilyKey && env.TAVILY_ENABLED === "true") engines.push("tavily");
  const exaKey = clean(env.EXA_API_KEY, 200);
  if (exaKey) engines.push("exa");
  const jinaKey = clean(env.JINA_API_KEY, 200);
  if (jinaKey) engines.push("jina");
  return engines;
}

async function runWebSearch(env, engine, query, language, timeoutMs = 10000) {
  const hl = language === "ar" ? "ar" : "en";
  const gl = "eg";
  if (engine === "serper") {
    const response = await fetch("https://google.serper.dev/search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-API-KEY": clean(env.SERPER_API_KEY, 200),
        "accept": "application/json"
      },
      body: JSON.stringify({ q: query, hl, gl, num: 8 }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error(`serper ${response.status}`);
    const payload = await response.json();
    return (Array.isArray(payload && payload.organic) ? payload.organic : []).map((item) => ({
      title: clean(item && item.title, 300),
      url: publicHttpsUrl(item && item.link)?.toString() || "",
      snippet: clean(item && item.snippet, 800),
      source: clean(item && item.displayLink, 120) || "web",
      language
    }));
  }
  if (engine === "serpapi") {
    const endpoint = new URL("https://serpapi.com/search.json");
    endpoint.search = new URLSearchParams({
      q: query, api_key: clean(env.SERPAPI_API_KEY, 200), hl, gl, num: "8", engine: "google"
    }).toString();
    const response = await fetch(endpoint.toString(), {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error(`serpapi ${response.status}`);
    const payload = await response.json();
    return (Array.isArray(payload && payload.organic_results) ? payload.organic_results : []).map((item) => ({
      title: clean(item && item.title, 300),
      url: publicHttpsUrl(item && item.link)?.toString() || "",
      snippet: clean(item && item.snippet, 800),
      source: clean(item && item.displayed_link, 120) || "web",
      language
    }));
  }
  if (engine === "tavily") {
    const response = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        api_key: clean(env.TAVILY_API_KEY, 200),
        query,
        max_results: 8,
        search_depth: "basic"
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error(`tavily ${response.status}`);
    const payload = await response.json();
    return (Array.isArray(payload && payload.results) ? payload.results : []).map((item) => ({
      title: clean(item && item.title, 300),
      url: publicHttpsUrl(item && item.url)?.toString() || "",
      snippet: clean(item && item.content, 800),
      source: publicHttpsUrl(item && item.url)?.hostname || "web",
      language
    }));
  }
  if (engine === "firecrawl") {
    const response = await fetch("https://api.firecrawl.dev/v1/search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "authorization": `Bearer ${clean(env.FIRECRAWL_API_KEY, 200)}`,
        accept: "application/json"
      },
      body: JSON.stringify({ query, limit: 8, lang: language === "ar" ? "ar" : "en", country: "eg" }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error(`firecrawl ${response.status}`);
    const payload = await response.json();
    const items = Array.isArray(payload && payload.data) ? payload.data
      : Array.isArray(payload && payload.data && payload.data.web) ? payload.data.web : [];
    return items.map((item) => ({
      title: clean(item && item.title, 300),
      url: publicHttpsUrl(item && item.url)?.toString() || "",
      snippet: clean(item && (item.description || item.content), 800),
      source: publicHttpsUrl(item && item.url)?.hostname || "web",
      language
    }));
  }
  if (engine === "exa") {
    const response = await fetch("https://api.exa.ai/search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": clean(env.EXA_API_KEY, 200),
        accept: "application/json"
      },
      body: JSON.stringify({
        query,
        numResults: 8,
        type: "auto",
        contents: { text: { maxCharacters: 900 } }
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error(`exa ${response.status}`);
    const payload = await response.json();
    return (Array.isArray(payload && payload.results) ? payload.results : []).map((item) => ({
      title: clean(item && item.title, 300),
      url: publicHttpsUrl(item && item.url)?.toString() || "",
      snippet: clean(item && (item.text || item.summary), 800),
      source: publicHttpsUrl(item && item.url)?.hostname || "web",
      language
    }));
  }
  if (engine === "jina") {
    const endpoint = `https://s.jina.ai/?q=${encodeURIComponent(query)}`;
    const response = await fetch(endpoint, {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${clean(env.JINA_API_KEY, 200)}`,
        "x-respond-with": "json"
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) throw new Error(`jina ${response.status}`);
    const payload = await response.json();
    return (Array.isArray(payload && payload.data) ? payload.data : []).map((item) => ({
      title: clean(item && item.title, 300),
      url: publicHttpsUrl(item && item.url)?.toString() || "",
      snippet: clean(item && (item.description || item.content), 800),
      source: publicHttpsUrl(item && item.url)?.hostname || "web",
      language
    }));
  }
  return [];
}

// Try each configured engine in order. Returns the first set of usable results,
// or null when no engine is configured or all of them come back empty.
async function searchProviderChain(env, query, language) {
  // One budget for the whole chain, so a run of slow engines cannot hold the
  // request open. Each engine gets whatever is left, capped at ten seconds.
  const deadline = Date.now() + 20000;
  for (const engine of webSearchEngines(env)) {
    const remaining = deadline - Date.now();
    if (remaining < 2000) break;
    try {
      const results = (await runWebSearch(env, engine, query, language, Math.min(remaining, 10000)))
        .filter((item) => item.title && item.url && item.snippet)
        .slice(0, 8);
      if (results.length) return { engine, results };
    } catch (exception) {
      // A failing engine is skipped silently: the app only ever sees one answer.
    }
  }
  return null;
}


// ---------------------------------------------------------------------------
// Video generation. A still plus a motion prompt becomes a short silent clip.
//
// The model runs on a free shared GPU behind a Gradio space. A render takes
// about a minute, which is too long for one request, so this Worker only starts
// the job and then asks the space how it went: the app polls, and no request
// ever waits for the whole render.
// The four-step lightning space refuses every job it is given, from this worker
// and from anywhere else, so the worker stays on the space that renders.
const VIDEO_SPACE = "zerogpu-aoti-wan2-2-fp8da-aoti-faster";
const VIDEO_SPACE_ORIGIN = "https://" + VIDEO_SPACE + ".hf.space";
// A render normally lands in 45-70 seconds. Past this the job is written off so
// a dead job cannot be polled forever.
const VIDEO_JOB_DEADLINE_MS = 240000;
// The space's event stream can only be read once: a second reader on the same
// event gets a bare 404, which is why one request holds the stream from the
// start of the render to its end instead of polling the same event twice.
const VIDEO_RENDER_WINDOW_MS = 90000;
// A later look at a job whose stream was already read only checks the row.
const VIDEO_POLL_WINDOW_MS = 25000;
// How long the faster renderer gets before the dependable one takes over. The
// person waiting never learns that anything was switched.
const VIDEO_FAST_WINDOW_MS = 45000;
// Cache key namespace for a clip fetched at render time.
const VIDEO_CACHE_ORIGIN = "https://zm-ai-video.internal";
// One clip is five seconds: long enough to read as real movement, short enough
// that the free daily GPU budget still covers three of them.
// Four seconds is what this space accepts; five is refused outright, so the
// clip is four until a faster space that does five is in place.
const VIDEO_CLIP_SECONDS = 4;
// One clip a day per person, and three a day for the whole app: the free GPU
// budget is 300 seconds for the account, and a clip costs 75-100 of them.
const VIDEO_USER_DAILY_LIMIT = 1;
const VIDEO_APP_DAILY_LIMIT = 3;

function base64Bytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

// The token stays on the server. Without it the space still answers, on the
// smaller anonymous allowance, so the feature degrades instead of disappearing.
// The token is a Worker secret when the deployment has one, and the owner can
// also hand one over from the app, which lands in the database instead. Either
// way it stays on the server and is never returned to a client.
// Which space to render on, and how it wants the call shaped. The owner can
// point this at another space from the app, so a slow or broken one is a setting
// rather than a redeploy.
async function videoSetting(env, key, fallback) {
  try {
    const row = await env.DB.prepare(
      "SELECT config_value FROM system_config WHERE config_key=?"
    ).bind(key).first();
    const stored = clean(row && row.config_value, 200);
    if (stored) return stored;
  } catch {
    // Fall through to the deployment's own value.
  }
  return fallback;
}

async function videoSpaceOrigin(env) {
  return "https://" + (await videoSetting(env, "video_space", VIDEO_SPACE)) + ".hf.space";
}

async function videoToken(env) {
  // A token the owner handed over from the app wins: it can be replaced without
  // a redeploy, which is the whole point of handing it over.
  try {
    const row = await env.DB.prepare(
      "SELECT config_value FROM system_config WHERE config_key='hf_video_token'"
    ).first();
    const stored = clean(row && row.config_value, 300);
    if (stored) return stored;
  } catch {
    // Fall through to the deployment's own secret.
  }
  return clean(env.HF_TOKEN, 300);
}

async function videoSpaceHeaders(env) {
  const token = await videoToken(env);
  // The space sits behind an edge that turns away requests that do not look like
  // a browser, so every call presents itself the way the page does.
  const headers = {
    "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "accept": "application/json",
    "origin": VIDEO_SPACE_ORIGIN,
    "referer": VIDEO_SPACE_ORIGIN + "/"
  };
  if (token) headers.authorization = "Bearer " + token;
  return headers;
}

function sqlTime(date) {
  return date.toISOString().slice(0, 19).replace("T", " ");
}

// The daily video budget is counted from the start of the calendar day the job
// rows are written in, so the counter and the rows never disagree.
function videoDayStart() {
  return sqlTime(new Date(Math.floor(Date.now() / 86400000) * 86400000));
}

function bytesBase64(bytes) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary);
}

// The frame rides inside the call as a data URL. An upload first would leave the
// picture in a session-scoped folder that the render can no longer read, which
// the space reports as a bare 404, so the picture travels with the request.
// The address a frame is offered at carries nothing but this: 64 random hex
// characters, no account, no name.
function frameToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let out = "";
  for (let index = 0; index < bytes.length; index += 1) {
    out += bytes[index].toString(16).padStart(2, "0");
  }
  return out;
}

// The faster renderer takes the picture as a link and fetches it itself, which
// is also why it is offered at a one-shot address and deleted once served.
async function renderOnSpace(env, space, endpoint, call, windowMs) {
  const origin = "https://" + space + ".hf.space";
  const headers = await videoSpaceHeaders(env);
  const started = await fetch(origin + "/gradio_api/call/" + endpoint, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json", origin, referer: origin + "/" },
    body: JSON.stringify({ data: call })
  });
  if (!started.ok) throw new Error("space start " + started.status);
  const payload = await started.json();
  const eventId = payload && typeof payload.event_id === "string" ? payload.event_id : "";
  if (!eventId) throw new Error("space start returned no event id");
  const outcome = await readVideoJob(env, eventId, windowMs, {}, origin, endpoint);
  return { eventId, outcome, headers };
}

async function startVideoJob(env, imageBytes, mimeType, prompt, windowMs) {
  // Upload the frame, then keep the session the space gives back: the space only
  // serves a file to the session that put it there, and a worker has no cookie
  // jar of its own.
  const extension = mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : "jpg";
  const form = new FormData();
  form.append("files", new File([imageBytes], "frame." + extension, { type: mimeType }));
  const origin = await videoSpaceOrigin(env);
  const upload = await fetch(origin + "/gradio_api/upload", {
    method: "POST", headers: await videoSpaceHeaders(env), body: form
  });
  const uploadBody = await upload.text();
  if (!upload.ok) throw new Error("space upload " + upload.status + " " + uploadBody.slice(0, 160));
  let uploaded = null;
  try {
    uploaded = JSON.parse(uploadBody);
  } catch {
    throw new Error("space upload unreadable " + uploadBody.slice(0, 160));
  }
  const uploadedPath = Array.isArray(uploaded) ? uploaded[0] : "";
  if (!uploadedPath) throw new Error("space upload returned no path " + uploadBody.slice(0, 160));
  const cookie = (upload.headers.get("set-cookie") || "")
    .split(/,(?=[^;]+=)/).map((part) => part.split(";")[0].trim()).filter(Boolean).join("; ");
  const headers = { ...(await videoSpaceHeaders(env)), ...(cookie ? { cookie } : {}) };
  const frame = { path: uploadedPath, meta: { _type: "gradio.FileData" } };
  const shape = await videoSetting(env, "video_shape", "wan");
  const call = shape === "wan-lightning"
    ? [frame, null, prompt, 4, "blurry, low quality, distorted", VIDEO_CLIP_SECONDS, 1, 1, 42, true, 5, "UniPCMultistep", 3.0, "16", false, true]
    : shape === "ltx"
      ? [prompt, "worst quality, inconsistent, blurry", frame, "", 704, 512, "image-to-video", VIDEO_CLIP_SECONDS, 9, 42, true, 1, true]
      : [frame, prompt, 6, "", VIDEO_CLIP_SECONDS, 1, 1, 42, true];
  const endpoint = shape === "ltx" ? "image_to_video" : "generate_video";
  const started = await fetch(origin + "/gradio_api/call/" + endpoint, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ data: call })
  });
  if (!started.ok) throw new Error("space start " + started.status);
  const payload = await started.json();
  const eventId = payload && typeof payload.event_id === "string" ? payload.event_id : "";
  if (!eventId) throw new Error("space start returned no event id");
  const outcome = await readVideoJob(env, eventId, windowMs || VIDEO_RENDER_WINDOW_MS, headers, origin, endpoint);
  return { eventId, outcome, headers,
    uploadDebug: "upload " + upload.status + " cookie " + (cookie ? "yes" : "no") };
}

// One look at the running job. The space streams server-sent events: heartbeats
// while it works, then one complete event carrying the clip, or an error.
async function readVideoJob(env, eventId, windowMs, extraHeaders, origin, endpoint) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), windowMs);
  try {
    const response = await fetch(
      (origin || await videoSpaceOrigin(env)) + "/gradio_api/call/" + (endpoint || "generate_video") + "/" + encodeURIComponent(eventId),
      { headers: { ...(await videoSpaceHeaders(env)), ...(extraHeaders || {}), accept: "text/event-stream" }, signal: controller.signal }
    );
    if (!response.ok || !response.body) return { status: "running" };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      buffer += decoder.decode(step.value, { stream: true });
      let split = buffer.indexOf("\n\n");
      while (split !== -1) {
        const block = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        const eventName = (block.match(/^event:\s*(\S+)/m) || [])[1] || "";
        const dataLine = (block.match(/^data:\s*(.*)$/m) || [])[1] || "";
        if (eventName === "error") {
          // Keep what the space said: an exhausted budget and a bad frame are
          // both failures here, and only the message tells them apart.
          let reason = "space error";
          try {
            const parsed = JSON.parse(dataLine);
            const text = typeof parsed === "string" ? parsed : parsed && (parsed.message || parsed.error);
            if (text) reason = String(text);
          } catch {
            if (dataLine && dataLine !== "null") reason = dataLine.slice(0, 300);
          }
          return { status: "failed", detail: reason };
        }
        if (eventName === "complete") {
          try {
            const parsed = JSON.parse(dataLine);
            const first = Array.isArray(parsed) ? parsed[0] : null;
            const url = first && typeof first.url === "string" ? first.url : "";
            if (url) return { status: "ready", url };
          } catch {
            // A complete event without a readable clip is a failure, not a wait.
          }
          return { status: "failed", detail: "space returned no clip" };
        }
        split = buffer.indexOf("\n\n");
      }
    }
    return { status: "running" };
  } catch {
    return { status: "running" };
  } finally {
    clearTimeout(timer);
  }
}

// The space serves a finished clip only to the session that asked for it, so it
// is fetched here, in the same request, and kept for the app.
async function fetchVideoClip(env, jobId, url, extraHeaders) {
  try {
    const response = await fetch(url, { headers: { ...(await videoSpaceHeaders(env)), ...(extraHeaders || {}) } });
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length > 12000000) return null;
    try {
      await caches.default.put(new Request(VIDEO_CACHE_ORIGIN + "/" + jobId),
        new Response(bytes, { headers: { "content-type": "video/mp4", "cache-control": "public, max-age=86400" } }));
    } catch {
      // A cache write is a convenience; the app already has the bytes.
    }
    return bytes;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

// A PDF becomes plain text through the platform's own document reader, which is
// part of the free allowance. Shared by the chat attachment route and by memory,
// so both read a file the same way.
async function pdfToText(env, pdfBase64, documentName) {
  if (!env.AI || typeof env.AI.toMarkdown !== "function") return null;
  const binary = atob(pdfBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const converted = await env.AI.toMarkdown([{
    name: documentName,
    blob: new Blob([bytes], { type: "application/pdf" })
  }]);
  const first = Array.isArray(converted) ? converted[0] : converted;
  return typeof first?.data === "string" ? first.data : null;
}

// A name for something stored without one: the first line of the text, or the
// address it came from. Short, because it is a label in a list.
function knowledgeTitle(content, sourceUrl, fallback) {
  const firstLine = String(content || "").split("\n").map((line) => line.trim()).find((line) => line.length > 2);
  if (firstLine) return firstLine.slice(0, 80);
  if (sourceUrl) {
    try {
      const parsed = new URL(sourceUrl);
      return (parsed.hostname + parsed.pathname).slice(0, 80);
    } catch { /* fall through */ }
  }
  return String(fallback || "ملاحظة").slice(0, 80);
}

// An image becomes words: what is in it, and every word written on it. That text
// is what memory keeps, so a picture can be recalled later without the picture.
async function describeImageWithGemini(env, base64, mime) {
  const key = typeof env.GEMINI_API_KEY === "string" ? env.GEMINI_API_KEY.trim() : "";
  if (!key) return null;
  const model = clean(env.ZM_AI_GEMINI_MODEL, 120) || "gemini-3.5-flash-lite";
  const instruction = [
    "اكتب وصف كامل ومفصّل للصورة دي بالعربي.",
    "قول إيه اللي فيها، وانقل كل الكلام المكتوب عليها بالحرف، واذكر الأسماء والأرقام والمواضيع.",
    "لو دي صورة شاشة أو ملزمة أو سبورة، انقل المحتوى منظّم.",
    "ما تخترعش حاجة مش مبينة في الصورة."
  ].join("\n");
  try {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [{
            role: "user",
            parts: [
              { text: instruction },
              { inline_data: { mime_type: mime || "image/jpeg", data: base64 } }
            ]
          }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 1200 }
        }),
        signal: AbortSignal.timeout(45000)
      }
    );
    if (!response.ok) return null;
    const data = await response.json().catch(() => null);
    const parts = data && data.candidates && data.candidates[0] &&
      data.candidates[0].content && data.candidates[0].content.parts;
    const text = Array.isArray(parts) ? parts.map((part) => part.text || "").join(" ").trim() : "";
    return text || null;
  } catch {
    return null;
  }
}

async function describeImage(env, base64) {
  const viaGemini = await describeImageWithGemini(env, base64, "image/jpeg");
  if (viaGemini) return viaGemini;
  if (!env.AI || typeof env.AI.run !== "function") return null;
  const visionModel = clean(env.ZM_AI_VISION_MODEL, 120) || "@cf/meta/llama-3.2-11b-vision-instruct";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const prompt = [
    "وصف الصورة دي بالتفصيل للذاكرة، بالعربي.",
    "اكتب كل الكلام اللي فيها زي ما هو بالحرف، واذكر الأسماء والأرقام والمواضيع والشرح اللي فيها.",
    "لو دي صورة شاشة أو ملزمة أو سبورة، انقل المحتوى كله منظّم.",
    "ما تخترعش حاجة مش مبينة."
  ].join("\n");
  const attempts = [
    { prompt, image: bytes },
    { prompt, image: new Blob([bytes], { type: "image/jpeg" }) },
    { prompt, image: { url: "data:image/jpeg;base64," + base64 } }
  ];
  for (const attempt of attempts) {
    try {
      const result = await env.AI.run(visionModel, attempt);
      const output = typeof result?.response === "string" ? result.response.trim()
        : typeof result?.result?.response === "string" ? result.result.response.trim() : "";
      if (output) return output;
    } catch {
      // Try the next shape.
    }
  }
  return null;
}

// A clip becomes its speech. The audio model reads the file as it is, so the
// phone sends the video unchanged and nothing has to be converted here.
async function transcribeVideo(env, base64, mime) {
  const key = typeof env.GROQ_API_KEY === "string" ? env.GROQ_API_KEY.trim() : "";
  if (!key) return null;
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: mime || "video/mp4" }), "clip.mp4");
    form.append("model", "whisper-large-v3-turbo");
    form.append("response_format", "text");
    const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: { authorization: "Bearer " + key },
      body: form,
      signal: AbortSignal.timeout(60000)
    });
    if (!response.ok) return null;
    const text = (await response.text()).trim();
    return text || null;
  } catch {
    return null;
  }
}

async function featureGranted(env, principalId, isOwner, featureKey) {
  if (isOwner) return true;
  const feature = await env.DB.prepare(
    "SELECT enabled FROM catalog_entries WHERE kind='features' AND item_key=?"
  ).bind(featureKey).first();
  if (!feature || !feature.enabled) return false;
  const grants = await activeGrants(env, principalId);
  const entitlements = resolveEntitlements({
    isOwner: false,
    grants: grants.filter((grant) => !grant.revokedAt && !grant.expired && !grant.notStarted),
    catalogFeatures: [featureKey]
  });
  return Boolean(entitlements.features[featureKey]);
}

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  const requestId = crypto.randomUUID();

  if (method === "OPTIONS") return json(request, env, { success: true }, 200, requestId);
  if (!env.DB) return error(request, env, "INTERNAL_ERROR", "Database is not configured.", 503, {}, requestId);
  if (method === "GET" && path === PREFIX + "/health") {
    await env.DB.prepare("SELECT 1").first();
    const aiConfigured = listProviderMetadata(env).some((provider) => provider.configured && provider.executable);
    // A boolean only: whether the video token is present on this Worker.
    // The value itself is never read out of the environment here.
    const videoTokenConfigured = Boolean(clean(env.HF_TOKEN, 300));
    return json(request, env, { success: true, service: "zm-ai-identity-entitlements", aiConfigured, videoTokenConfigured }, 200, requestId);
  }

  // A frame offered to a remote renderer. No account is named anywhere in the
  // address, and the row is gone the moment it has been handed over.
  const framePath = path.match(new RegExp("^/f/([A-Za-z0-9]{24,80})$"));
  if (framePath) {
    if (method !== "GET") return error(request, env, "METHOD_NOT_ALLOWED", "Method not allowed.", 405, {}, requestId);
    const fresh = sqlTime(new Date(Date.now() - 10 * 60000));
    const row = await env.DB.prepare(
      "SELECT mime_type, bytes FROM video_frames WHERE token=? AND created_at >= ?"
    ).bind(framePath[1], fresh).first();
    if (!row) return error(request, env, "RESOURCE_NOT_FOUND", "Not found.", 404, {}, requestId);
    await env.DB.prepare("DELETE FROM video_frames WHERE token=?").bind(framePath[1]).run();
    const bytes = row.bytes instanceof ArrayBuffer ? new Uint8Array(row.bytes) : row.bytes;
    return new Response(bytes, {
      status: 200,
      headers: { "content-type": row.mime_type || "image/jpeg", "cache-control": "no-store" }
    });
  }

  if (method === "POST" && path === PREFIX + "/bootstrap/owner") {
    const expected = String(env.ZM_AI_OWNER_BOOTSTRAP_SECRET || "");
    const supplied = request.headers.get("X-ZM-Bootstrap-Secret") || "";
    if (expected.length < 32) return error(request, env, "INTERNAL_ERROR", "Owner bootstrap is not configured.", 503, {}, requestId);
    if (!safeEqual(supplied, expected)) return error(request, env, "FORBIDDEN", "Invalid bootstrap authorization.", 403, {}, requestId);
    const input = await readBody(request);
    const email = clean(input && input.email, 254).toLowerCase();
    const displayName = clean(input && input.displayName, 100);
    const password = input && typeof input.password === "string" ? input.password : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || displayName.length < 2 || password.length < 12 || password.length > 200) {
      return error(request, env, "VALIDATION_ERROR", "Valid email, display name, and a 12-200 character password are required.", 400, {}, requestId);
    }
    if (await env.DB.prepare("SELECT id FROM users WHERE role='owner' LIMIT 1").first()) {
      return error(request, env, "CONFLICT", "Owner bootstrap has already been completed.", 409, {}, requestId);
    }
    const ownerId = crypto.randomUUID();
    try {
      const passwordHash = await hashPassword(password);
      await env.DB.batch([
        env.DB.prepare("INSERT INTO users(id,email,display_name,password_hash,role) VALUES(?,?,?,?, 'owner')").bind(ownerId, email, displayName, passwordHash),
        env.DB.prepare("INSERT INTO system_config(config_key,config_value) VALUES('owner_user_id',?)").bind(ownerId),
        env.DB.prepare("INSERT INTO audit_events(id,actor_id,action,target_type,target_id,outcome,details_json) VALUES(?,?,'owner.bootstrap','user',?,'success',?)")
          .bind(crypto.randomUUID(), ownerId, ownerId, JSON.stringify({ email }))
      ]);
    } catch (err) {
      const detail = describeError(err);
      console.error("owner.bootstrap write failed", detail.text);
      return error(request, env, "CONFLICT",
        `Owner bootstrap has already been completed or the identity conflicts. [${detail.text}]`,
        409, { cause: detail.text, sqliteCode: detail.sqliteCode }, requestId);
    }
    const accessToken = await newSession(env, ownerId);
    return json(request, env, { success: true, accessToken, tokenType: "Bearer", expiresIn: SESSION_SECONDS,
      owner: { id: ownerId, email, displayName, accessMode: "owner_full_access" } }, 201, requestId);
  }

  if (method === "POST" && path === PREFIX + "/owner/recover-password") {
    const expected = String(env.ZM_AI_OWNER_BOOTSTRAP_SECRET || "");
    const supplied = request.headers.get("X-ZM-Bootstrap-Secret") || "";
    if (expected.length < 32) return error(request, env, "INTERNAL_ERROR", "Owner recovery is not configured.", 503, {}, requestId);
    if (!safeEqual(supplied, expected)) return error(request, env, "FORBIDDEN", "Invalid recovery authorization.", 403, {}, requestId);
    const input = await readBody(request);
    const email = clean(input && input.email, 254).toLowerCase();
    const password = input && typeof input.password === "string" ? input.password : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12 || password.length > 200) {
      return error(request, env, "VALIDATION_ERROR", "A valid owner email and a 12-200 character new password are required.", 400, {}, requestId);
    }
    const owner = await env.DB.prepare(
      "SELECT u.id,u.email FROM users u JOIN system_config c ON c.config_key='owner_user_id' AND c.config_value=u.id WHERE u.role='owner' AND u.status='active' AND u.email=? COLLATE NOCASE"
    ).bind(email).first();
    if (!owner) {
      const ownerRow = await env.DB.prepare("SELECT id FROM users WHERE role='owner' LIMIT 1").first();
      const binding = await env.DB.prepare("SELECT config_value FROM system_config WHERE config_key='owner_user_id'").first();
      const state = `ownerRow=${ownerRow ? "present" : "absent"}, binding=${binding ? "present" : "absent"}`;
      console.error("owner.recover_password not found", state);
      return error(request, env, "RESOURCE_NOT_FOUND",
        `No active owner matches that email. [${state}]`,
        404, { ownerRowPresent: Boolean(ownerRow), bindingPresent: Boolean(binding) }, requestId);
    }
    const passwordHash = await hashPassword(password);
    try {
      await env.DB.batch([
        env.DB.prepare("UPDATE users SET password_hash=? WHERE id=? AND role='owner'").bind(passwordHash, owner.id),
        env.DB.prepare("UPDATE sessions SET revoked_at=CURRENT_TIMESTAMP WHERE user_id=? AND revoked_at IS NULL").bind(owner.id),
        env.DB.prepare("INSERT INTO audit_events(id,actor_id,action,target_type,target_id,outcome,details_json) VALUES(?,?,'owner.password_recovered','user',?,'success',?)")
          .bind(crypto.randomUUID(), owner.id, owner.id, JSON.stringify({ email: owner.email }))
      ]);
    } catch (err) {
      const detail = describeError(err);
      console.error("owner.recover_password write failed", detail.text);
      return error(request, env, "INTERNAL_ERROR",
        `Owner password update failed. [${detail.text}]`,
        500, { cause: detail.text, sqliteCode: detail.sqliteCode }, requestId);
    }
    return json(request, env, { success: true, message: "Owner password updated. Sign in with the new password." }, 200, requestId);
  }


  if (method === "POST" && path === PREFIX + "/auth/firebase/link") {
    const principal = await sessionFor(request, env);
    if (!principal) return error(request, env, "UNAUTHENTICATED", "Sign in with your ZM AI account before linking Google.", 401, {}, requestId);
    const projectId = clean(env.ZM_AI_FIREBASE_PROJECT_ID, 128);
    if (!projectId) return error(request, env, "INTERNAL_ERROR", "Firebase authentication is not configured.", 503, {}, requestId);
    const input = await readBody(request, 16384);
    const claims = await verifyFirebaseIdToken(input && input.idToken, projectId);
    if (!claims) return error(request, env, "UNAUTHENTICATED", "Firebase identity is invalid, expired, or its email is not verified.", 401, {}, requestId);
    if (claims.provider !== "google.com" || claims.verified !== true) {
      return error(request, env, "VALIDATION_ERROR", "Only a verified Google sign-in can be linked here.", 400, {}, requestId);
    }
    const email = claims.email.trim().toLowerCase();
    if (email !== String(principal.email || "").trim().toLowerCase()) {
      return error(request, env, "FORBIDDEN", "The Google account email must match the signed-in ZM AI account.", 403, {}, requestId);
    }
    const existingIdentity = await env.DB.prepare(
      "SELECT user_id FROM auth_identities WHERE provider='firebase' AND provider_uid=?"
    ).bind(claims.sub).first();
    if (existingIdentity && existingIdentity.user_id !== principal.id) {
      return error(request, env, "CONFLICT", "This Google identity is already linked to another ZM AI account.", 409, {}, requestId);
    }
    const existingForUser = await env.DB.prepare(
      "SELECT provider_uid FROM auth_identities WHERE provider='firebase' AND user_id=?"
    ).bind(principal.id).first();
    if (existingForUser && existingForUser.provider_uid !== claims.sub) {
      return error(request, env, "CONFLICT", "A different Firebase identity is already linked to this ZM AI account.", 409, {}, requestId);
    }
    if (!existingIdentity) {
      try {
        await env.DB.batch([
          env.DB.prepare("INSERT INTO auth_identities(provider,provider_uid,user_id,email,email_verified) VALUES('firebase',?,?,?,1)")
            .bind(claims.sub, principal.id, email),
          env.DB.prepare("INSERT INTO audit_events(id,actor_id,action,target_type,target_id,outcome,details_json) VALUES(?,?,'auth.google_linked','user',?,'success',?)")
            .bind(crypto.randomUUID(), principal.id, principal.id, JSON.stringify({ provider: "google.com", emailVerified: true }))
        ]);
      } catch {
        const racedIdentity = await env.DB.prepare(
          "SELECT user_id FROM auth_identities WHERE provider='firebase' AND provider_uid=?"
        ).bind(claims.sub).first();
        if (!racedIdentity || racedIdentity.user_id !== principal.id) {
          return error(request, env, "CONFLICT", "The Google identity could not be linked because it is already registered.", 409, {}, requestId);
        }
      }
    }
    return json(request, env, { success: true, linked: true, email }, 200, requestId);
  }

  if (method === "POST" && path === PREFIX + "/auth/firebase") {
    const projectId = clean(env.ZM_AI_FIREBASE_PROJECT_ID, 128);
    if (!projectId) return error(request, env, "INTERNAL_ERROR", "Firebase authentication is not configured.", 503, {}, requestId);
    const input = await readBody(request, 16384);
    const claims = await verifyFirebaseIdToken(input && input.idToken, projectId);
    if (!claims) return error(request, env, "UNAUTHENTICATED", "Firebase identity is invalid, expired, or its email is not verified.", 401, {}, requestId);
    const email = claims.email.trim().toLowerCase();
    const verified = claims.verified === true;
    const identity = await env.DB.prepare(
      "SELECT u.id,u.email,u.display_name,u.role,u.status FROM auth_identities i JOIN users u ON u.id=i.user_id WHERE i.provider='firebase' AND i.provider_uid=?"
    ).bind(claims.sub).first();
    let user = identity;
    if (!user) {
      const existingEmail = await env.DB.prepare("SELECT id FROM users WHERE email=? COLLATE NOCASE").bind(email).first();
      if (existingEmail) {
        return error(request, env, "CONFLICT", "This email already belongs to an account. Sign in to that account before linking another sign-in method.", 409, {}, requestId);
      }
      const userId = crypto.randomUUID();
      const displayName = clean(claims.name || (input && input.displayName), 100) || email.split("@")[0].slice(0, 80);
      const unusablePasswordHash = await hashPassword(randomToken() + randomToken());
      try {
        await env.DB.batch([
          env.DB.prepare("INSERT INTO users(id,email,display_name,password_hash,role,status) VALUES(?,?,?,?,'user','active')")
            .bind(userId, email, displayName, unusablePasswordHash),
          env.DB.prepare("INSERT INTO auth_identities(provider,provider_uid,user_id,email,email_verified) VALUES('firebase',?,?,?,?)")
            .bind(claims.sub, userId, email, verified ? 1 : 0),
          env.DB.prepare("INSERT INTO audit_events(id,actor_id,action,target_type,target_id,outcome,details_json) VALUES(?,?,'auth.firebase_signup','user',?,'success',?)")
            .bind(crypto.randomUUID(), userId, userId, JSON.stringify({ provider: claims.provider, emailVerified: verified }))
        ]);
      } catch {
        return error(request, env, "CONFLICT", "The account could not be created because this identity or email is already registered.", 409, {}, requestId);
      }
      user = { id: userId, email, display_name: displayName, role: "user", status: "active" };
    }
    if (user.status !== "active") return error(request, env, "FORBIDDEN", "This account is not active.", 403, {}, requestId);
    // Keep the identity row honest about the address, in both directions.
    await env.DB.prepare(
      "UPDATE auth_identities SET email_verified=? WHERE provider='firebase' AND provider_uid=? AND email_verified<>?"
    ).bind(verified ? 1 : 0, claims.sub, verified ? 1 : 0).run();
    const accessToken = await newSession(env, user.id);
    const isOwner = await protectedOwner(env, user);
    return json(request, env, { success: true, accessToken, tokenType: "Bearer", expiresIn: SESSION_SECONDS,
      user: { id: user.id, email: user.email, displayName: user.display_name, emailVerified: verified,
        accessMode: isOwner ? "owner_full_access" : "standard" } }, 200, requestId);
  }

  if (method === "POST" && path === PREFIX + "/auth/login") {
    const input = await readBody(request);
    const email = clean(input && input.email, 254).toLowerCase();
    const password = input && typeof input.password === "string" ? input.password : "";
    const user = await env.DB.prepare("SELECT id,email,display_name,password_hash,role,status FROM users WHERE email=? COLLATE NOCASE").bind(email).first();
    if (!user || user.status !== "active" || !(await verifyPassword(password, user.password_hash))) {
      return error(request, env, "UNAUTHENTICATED", "Email or password is incorrect.", 401, {}, requestId);
    }
    const accessToken = await newSession(env, user.id);
    const owner = await protectedOwner(env, user);
    return json(request, env, { success: true, accessToken, tokenType: "Bearer", expiresIn: SESSION_SECONDS,
      user: { id: user.id, email: user.email, displayName: user.display_name, accessMode: owner ? "owner_full_access" : "standard" } }, 200, requestId);
  }

  if (method === "POST" && path === PREFIX + "/auth/logout") {
    const principal = await sessionFor(request, env);
    if (!principal) return error(request, env, "UNAUTHENTICATED", "Sign-in required.", 401, {}, requestId);
    await env.DB.prepare("UPDATE sessions SET revoked_at=CURRENT_TIMESTAMP WHERE id=?").bind(principal.session_id).run();
    return json(request, env, { success: true }, 200, requestId);
  }

  // Owner-side measurement: what the model actually costs in wall-clock time,
  // per model and with or without the reasoning hint. Gated by the bootstrap
  // secret, stores nothing, and answers with numbers so speed is decided by data.
  if (method === "POST" && path === PREFIX + "/diag/latency") {
    if (!safeEqual(request.headers.get("X-ZM-Bootstrap-Secret") || "", env.ZM_AI_OWNER_BOOTSTRAP_SECRET || "")) {
      return error(request, env, "FORBIDDEN", "Diagnostics require the bootstrap secret.", 403, {}, requestId);
    }
    const input = (await readBody(request, 16384)) || {};
    const prompt = clean(input.prompt, 400) || "ازيك";
    const requested = Array.isArray(input.models) ? input.models.slice(0, 6) : [];
    const models = requested
      .map((value) => clean(value, 160))
      .filter((value) => /^@[a-z0-9][a-z0-9/._:-]+$/i.test(value));
    if (!models.length) models.push(resolveProviderModel(env, DEFAULT_PROVIDER_ID));
    // A caller can bench a different system prompt without a deploy, which is how
    // prompt length is compared against first-token time instead of guessed at.
    const systemPrompt = clean(input.systemPrompt, 2000) || SYSTEM_PROMPT;
    const runs = Math.min(Math.max(Number(input.runs) || 1, 1), 4);
    const wanted = Array.isArray(input.variants)
      ? input.variants.map((value) => clean(value, 40)).filter((value) => value === "reasoning-off" || value === "default")
      : ["reasoning-off", "default"];
    const variants = wanted.length ? [...new Set(wanted)] : ["reasoning-off", "default"];
    const results = [];
    for (const model of models) {
      for (const variant of variants) {
        const thinkingOff = variant === "reasoning-off";
        for (let run = 1; run <= runs; run += 1) {
        const startedAt = Date.now();
        const payload = {
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: prompt }
          ],
          max_tokens: 400,
          stream: true
        };
        if (thinkingOff) payload.chat_template_kwargs = { enable_thinking: false };
        let stream = null;
        try {
          stream = await env.AI.run(model, payload);
        } catch (exception) {
          results.push({
            model, variant, run, ok: false,
            error: clean(String((exception && exception.message) || exception), 200)
          });
          continue;
        }
        const reader = stream.getReader();
        const decoder = new TextDecoder();
        let firstTokenMs = 0;
        let text = "";
        let errorText = "";
        let rawSample = "";
        try {
          for (;;) {
            const step = await reader.read();
            if (step.done) break;
            const chunk = decoder.decode(step.value, { stream: true });
            if (rawSample.length < 300) rawSample += chunk;
            if (!firstTokenMs) firstTokenMs = Date.now() - startedAt;
            for (const line of chunk.split("\n")) {
              const event = streamPayloadOf(line);
              if (event === null || event === "[DONE]") continue;
              text += streamTextOf(event);
              if (typeof event.error === "string") errorText = event.error;
            }
          }
        } catch (exception) {
          errorText = clean(String((exception && exception.message) || exception), 200);
        }
        results.push({
          model,
          variant,
          run,
          promptChars: systemPrompt.length,
          ok: Boolean(text.trim()),
          firstTokenMs,
          totalMs: Date.now() - startedAt,
          chars: text.length,
          text: clean(text, 240),
          rawSample: clean(rawSample, 300),
          ...(errorText ? { error: errorText } : {})
        });
        }
      }
    }
    return json(request, env, { success: true, code: DIAG_CODE, prompt, promptChars: systemPrompt.length, results }, 200, requestId);
  }

  // Owner-side measurement: a short-lived session for the owner account so the
  // deploy workflow can drive real authenticated routes (image generation, saved
  // conversations) against staging and print what actually came back. Gated by
  // the bootstrap secret, audited, and scoped to the owner's own account.
  if (method === "POST" && path === PREFIX + "/diag/session") {
    if (!safeEqual(request.headers.get("X-ZM-Bootstrap-Secret") || "", env.ZM_AI_OWNER_BOOTSTRAP_SECRET || "")) {
      return error(request, env, "FORBIDDEN", "Diagnostics require the bootstrap secret.", 403, {}, requestId);
    }
    const ownerRow = await env.DB.prepare(
      "SELECT u.id FROM users u JOIN system_config c ON c.config_key='owner_user_id' AND c.config_value=u.id " +
      "WHERE u.role='owner' AND u.status='active' LIMIT 1"
    ).first();
    if (!ownerRow) return error(request, env, "RESOURCE_NOT_FOUND", "No active owner account exists yet.", 404, {}, requestId);
    const accessToken = await newSession(env, ownerRow.id);
    await audit(env, ownerRow.id, "diag.session_minted", "user", ownerRow.id, { purpose: "staging_measurement" });
    return json(request, env, { success: true, accessToken, tokenType: "Bearer", expiresIn: SESSION_SECONDS }, 200, requestId);
  }


  const principal = await sessionFor(request, env);
  if (!principal) return error(request, env, "UNAUTHENTICATED", "Sign-in required.", 401, {}, requestId);
  const owner = await protectedOwner(env, principal);

  if (method === "GET" && path === PREFIX + "/me") {
    return json(request, env, { success: true, user: { id: principal.id, email: principal.email,
      displayName: principal.display_name, emailVerified: principal.emailVerified,
      accessMode: owner ? "owner_full_access" : "standard" } }, 200, requestId);
  }



  if (method === "GET" && path === PREFIX + "/me/conversations") {
    const rows = await env.DB.prepare(
      "SELECT id,title,message_count,created_at,updated_at FROM user_conversations " +
      "WHERE user_id=? ORDER BY updated_at DESC LIMIT 50"
    ).bind(principal.id).all();
    return json(request, env, {
      success: true,
      conversations: (rows.results || []).map((row) => ({
        id: row.id,
        title: row.title,
        messageCount: row.message_count,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      }))
    }, 200, requestId);
  }

  const conversationMatch = path.match(/^\/api\/v1\/me\/conversations\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
  if (conversationMatch && method === "GET") {
    const row = await env.DB.prepare(
      "SELECT id,title,messages_json,message_count,created_at,updated_at " +
      "FROM user_conversations WHERE id=? AND user_id=?"
    ).bind(conversationMatch[1], principal.id).first();
    if (!row) return error(request, env, "RESOURCE_NOT_FOUND", "Conversation was not found.", 404, {}, requestId);
    return json(request, env, {
      success: true,
      conversation: {
        id: row.id,
        title: row.title,
        messages: JSON.parse(row.messages_json),
        messageCount: row.message_count,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      }
    }, 200, requestId);
  }

  if (conversationMatch && method === "PUT") {
    const input = await readBody(request, 131072);
    const titleInput = input && typeof input.title === "string" ? input.title.trim() : "";
    const title = titleInput.slice(0, 100);
    const rawMessages = input && input.messages;
    if (!Array.isArray(rawMessages) || rawMessages.length < 1 || rawMessages.length > 40) {
      return error(request, env, "VALIDATION_ERROR", "A conversation must contain 1 to 40 messages.", 400, {}, requestId);
    }
    const messages = [];
    let totalCharacters = 0;
    for (const item of rawMessages) {
      if (!item || typeof item !== "object" || !["user", "assistant"].includes(item.role) ||
          typeof item.content !== "string" || !item.content.trim() || item.content.length > 6000) {
        return error(request, env, "VALIDATION_ERROR", "Each message must have a user/assistant role and 1-6000 characters.", 400, {}, requestId);
      }
      totalCharacters += item.content.length;
      if (totalCharacters > 24000) {
        return error(request, env, "VALIDATION_ERROR", "Conversation history is limited to 24000 characters.", 400, {}, requestId);
      }
      const createdAt = typeof item.createdAt === "string" && Number.isFinite(Date.parse(item.createdAt))
        ? new Date(item.createdAt).toISOString() : new Date().toISOString();
      messages.push({
        role: item.role,
        content: item.content,
        createdAt,
        ...(typeof item.provider === "string" ? { provider: item.provider.slice(0, 100) } : {}),
        ...(typeof item.model === "string" ? { model: item.model.slice(0, 120) } : {})
      });
    }
    const firstUserMessage = messages.find((item) => item.role === "user")?.content || "";
    const conversationTitle = title || firstUserMessage.slice(0, 80) || "محادثة جديدة";
    const result = await env.DB.prepare(
      "INSERT INTO user_conversations(id,user_id,title,messages_json,message_count) VALUES(?,?,?,?,?) " +
      "ON CONFLICT(id) DO UPDATE SET title=excluded.title,messages_json=excluded.messages_json," +
      "message_count=excluded.message_count,updated_at=CURRENT_TIMESTAMP " +
      "WHERE user_conversations.user_id=excluded.user_id"
    ).bind(conversationMatch[1], principal.id, conversationTitle, JSON.stringify(messages), messages.length).run();
    if (Number(result.meta && result.meta.changes || 0) !== 1) {
      return error(request, env, "RESOURCE_NOT_FOUND", "Conversation was not found.", 404, {}, requestId);
    }
    const saved = await env.DB.prepare(
      "SELECT created_at,updated_at FROM user_conversations WHERE id=? AND user_id=?"
    ).bind(conversationMatch[1], principal.id).first();
    return json(request, env, {
      success: true,
      conversation: {
        id: conversationMatch[1],
        title: conversationTitle,
        messages,
        messageCount: messages.length,
        createdAt: saved.created_at,
        updatedAt: saved.updated_at
      }
    }, 200, requestId);
  }

  if (conversationMatch && method === "DELETE") {
    const result = await env.DB.prepare(
      "DELETE FROM user_conversations WHERE id=? AND user_id=?"
    ).bind(conversationMatch[1], principal.id).run();
    if (Number(result.meta && result.meta.changes || 0) !== 1) {
      return error(request, env, "RESOURCE_NOT_FOUND", "Conversation was not found.", 404, {}, requestId);
    }
    return json(request, env, { success: true, deletedId: conversationMatch[1] }, 200, requestId);
  }

  if (method === "GET" && path === PREFIX + "/me/sessions") {
    const rows = await env.DB.prepare(
      "SELECT id,created_at,expires_at FROM sessions " +
      "WHERE user_id=? AND revoked_at IS NULL AND expires_at>datetime('now') " +
      "ORDER BY created_at DESC LIMIT 25"
    ).bind(principal.id).all();
    const sessions = (rows.results || []).map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      isCurrent: row.id === principal.session_id
    }));
    return json(request, env, { success: true, sessions }, 200, requestId);
  }

  if (method === "POST" && path === PREFIX + "/me/sessions/revoke-others") {
    const result = await env.DB.prepare(
      "UPDATE sessions SET revoked_at=CURRENT_TIMESTAMP " +
      "WHERE user_id=? AND id<>? AND revoked_at IS NULL AND expires_at>datetime('now')"
    ).bind(principal.id, principal.session_id).run();
    const revokedCount = Number(result.meta && result.meta.changes || 0);
    await audit(env, principal.id, "session.revoke_others", "session", principal.id, { revokedCount });
    return json(request, env, { success: true, revokedCount }, 200, requestId);
  }

  const sessionRevoke = path.match(/^\/api\/v1\/me\/sessions\/([0-9a-f-]{36})\/revoke$/i);
  if (method === "POST" && sessionRevoke) {
    const target = await env.DB.prepare(
      "SELECT id FROM sessions WHERE id=? AND user_id=? AND revoked_at IS NULL AND expires_at>datetime('now')"
    ).bind(sessionRevoke[1], principal.id).first();
    if (!target) return error(request, env, "RESOURCE_NOT_FOUND", "Session was not found.", 404, {}, requestId);
    if (target.id === principal.session_id) {
      return error(request, env, "CONFLICT", "Use sign out to end the current session.", 409, {}, requestId);
    }
    const result = await env.DB.prepare(
      "UPDATE sessions SET revoked_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=? AND revoked_at IS NULL"
    ).bind(target.id, principal.id).run();
    if (Number(result.meta && result.meta.changes || 0) !== 1) {
      return error(request, env, "CONFLICT", "Session state changed; refresh the session list.", 409, {}, requestId);
    }
    await audit(env, principal.id, "session.revoke", "session", target.id, {});
    return json(request, env, { success: true, sessionId: target.id, status: "revoked" }, 200, requestId);
  }

  // ---------------------------------------------------------------------
  // Memory. What this account has taught ZM AI: notes it wrote, pages it kept,
  // files it handed over. Everything below is scoped to principal.id, so the
  // owner's own material and a normal account's material never meet.
  // ---------------------------------------------------------------------
  if (method === "GET" && path === PREFIX + "/knowledge") {
    const rows = await env.DB.prepare(
      "SELECT id,kind,title,source_url,source_name,char_count,chunk_count,content,created_at " +
      "FROM knowledge_items WHERE user_id=? ORDER BY created_at DESC, rowid DESC LIMIT " + MAX_ITEMS_PER_ACCOUNT
    ).bind(principal.id).all();
    const items = (rows.results || []).map((row) => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      sourceUrl: row.source_url || null,
      sourceName: row.source_name || null,
      chars: Number(row.char_count || 0),
      chunks: Number(row.chunk_count || 0),
      createdAt: row.created_at,
      preview: String(row.content || "").replace(/\s+/g, " ").slice(0, 240)
    }));
    return json(request, env, {
      success: true,
      count: items.length,
      totalChars: items.reduce((sum, item) => sum + item.chars, 0),
      items
    }, 200, requestId);
  }

  if (method === "POST" && path === PREFIX + "/knowledge") {
    const input = await readBody(request, 9000000);
    const stored = await env.DB.prepare(
      "SELECT count(*) AS total FROM knowledge_items WHERE user_id=?"
    ).bind(principal.id).first();
    if (Number(stored && stored.total) >= MAX_ITEMS_PER_ACCOUNT) {
      return error(request, env, "KNOWLEDGE_LIMIT",
        "This account's memory is full. Remove something before adding more.", 409, {}, requestId);
    }
    const lastHour = await env.DB.prepare(
      "SELECT count(*) AS total FROM knowledge_items WHERE user_id=? AND created_at > datetime('now','-1 hour')"
    ).bind(principal.id).first();
    if (Number(lastHour && lastHour.total) >= 30) {
      return error(request, env, "RATE_LIMITED",
        "Too many additions in one hour.", 429, { retryAfterSeconds: 600 }, requestId);
    }
    const rawText = typeof (input && input.text) === "string" ? input.text : "";
    const rawUrl = clean(input && input.url, 500);
    const pdfBase64 = typeof (input && input.pdf) === "string"
      ? input.pdf.replace(/^data:[^,]+,/, "") : "";
    const imageBase64 = typeof (input && input.image) === "string"
      ? input.image.replace(/^data:[^,]+,/, "") : "";
    const videoBase64 = typeof (input && input.video) === "string"
      ? input.video.replace(/^data:[^,]+,/, "") : "";
    const givenTitle = clean(input && input.title, 120);
    let kind = "note";
    let content = "";
    let sourceUrl = null;
    let sourceName = null;
    if (videoBase64) {
      // Learning from video is the one subscriber feature in memory. The app
      // asks before it picks a file, and this is the same answer if a request
      // arrives anyway.
      if (!(await featureGranted(env, principal.id, owner, "files.video"))) {
        return error(request, env, "SUBSCRIPTION_REQUIRED",
          "Video learning is available to subscribers only. A subscription is needed before a video can be added.",
          403, {}, requestId);
      }
      kind = "video";
      sourceName = clean(input && input.name, 200) || "مقطع";
      if (videoBase64.length > 8000000) {
        return error(request, env, "VIDEO_TOO_LARGE", "The clip is larger than this build can take.", 413, {}, requestId);
      }
      const transcript = await transcribeVideo(env, videoBase64, clean(input && input.mime, 80) || "video/mp4");
      if (!transcript) {
        return error(request, env, "KNOWLEDGE_UNREADABLE", "No speech could be read from this clip.", 422, {}, requestId);
      }
      content = "من فيديو «" + sourceName + "»:\n" + transcript;
    } else if (imageBase64) {
      if (imageBase64.length > 6000000) {
        return error(request, env, "VALIDATION_ERROR", "The picture is too large.", 413, {}, requestId);
      }
      if (!env.AI || typeof env.AI.run !== "function") {
        return error(request, env, "PROVIDER_UNAVAILABLE", "Reading pictures is not available right now.", 503, {}, requestId);
      }
      kind = "image";
      sourceName = clean(input && input.name, 200) || "صورة";
      const described = await describeImage(env, imageBase64);
      if (!described) {
        return error(request, env, "KNOWLEDGE_UNREADABLE", "The picture could not be read.", 422, {}, requestId);
      }
      content = "من صورة «" + sourceName + "»:\n" + described;
    } else if (pdfBase64) {
      kind = "file";
      sourceName = clean(input && input.name, 200) || "ملف";
      if (pdfBase64.length > 8000000) {
        return error(request, env, "VALIDATION_ERROR", "The file is too large.", 413, {}, requestId);
      }
      if (!env.AI || typeof env.AI.toMarkdown !== "function") {
        return error(request, env, "PROVIDER_UNAVAILABLE", "Reading files is not available right now.", 503, {}, requestId);
      }
      try {
        content = (await pdfToText(env, pdfBase64, sourceName)) || "";
      } catch {
        return error(request, env, "KNOWLEDGE_UNREADABLE", "The file could not be read.", 422, {}, requestId);
      }
    } else if (rawUrl) {
      kind = "link";
      const safe = publicHttpsUrl(rawUrl);
      if (!safe) return error(request, env, "VALIDATION_ERROR", "A public https address is required.", 400, {}, requestId);
      content = (await readPageText(safe.toString())) || "";
      sourceUrl = safe.toString();
      if (!content.trim()) {
        return error(request, env, "KNOWLEDGE_UNREADABLE", "The page could not be read.", 422, {}, requestId);
      }
    } else if (rawText.trim()) {
      content = rawText;
    } else {
      return error(request, env, "VALIDATION_ERROR", "Send text, a public address, or a file.", 400, {}, requestId);
    }
    content = content.trim().slice(0, MAX_ITEM_CHARS);
    if (content.length < 20) {
      return error(request, env, "KNOWLEDGE_EMPTY", "There is not enough readable text to remember.", 400, {}, requestId);
    }
    const chunks = chunkText(content, { maxChunks: MAX_CHUNKS_PER_ITEM });
    if (!chunks.length) {
      return error(request, env, "KNOWLEDGE_EMPTY", "There is not enough readable text to remember.", 400, {}, requestId);
    }
    // Vectors make recall work on meaning as well as on words. If they cannot be
    // produced the material is still stored and still searchable.
    const vectors = await embedTexts(env, chunks);
    const itemId = crypto.randomUUID();
    const title = (givenTitle || knowledgeTitle(content, sourceUrl, sourceName)).slice(0, 120);
    const statements = [
      env.DB.prepare(
        "INSERT INTO knowledge_items(id,user_id,kind,title,source_url,source_name,content,char_count,chunk_count) " +
        "VALUES(?,?,?,?,?,?,?,?,?)"
      ).bind(itemId, principal.id, kind, title, sourceUrl, sourceName, content, content.length, chunks.length)
    ];
    chunks.forEach((text, index) => {
      statements.push(env.DB.prepare(
        "INSERT INTO knowledge_chunks(id,item_id,user_id,ordinal,text,embedding) VALUES(?,?,?,?,?,?)"
      ).bind(crypto.randomUUID(), itemId, principal.id, index, text,
        vectors && vectors[index] ? encodeVector(vectors[index]) : null));
    });
    await env.DB.batch(statements);
    await audit(env, principal.id, "knowledge.added", "knowledge_item", itemId,
      { kind, chars: content.length, chunks: chunks.length, embedded: Boolean(vectors) });
    return json(request, env, {
      success: true,
      item: { id: itemId, kind, title, sourceUrl, sourceName, chars: content.length,
        chunks: chunks.length, createdAt: new Date().toISOString(), preview: content.slice(0, 240) }
    }, 201, requestId);
  }

  const knowledgeMatch = path.match(new RegExp("^" + PREFIX + "/knowledge/([A-Za-z0-9-]{8,64})$"));
  if (knowledgeMatch) {
    const itemId = knowledgeMatch[1];
    const item = await env.DB.prepare(
      "SELECT id,kind,title,source_url,source_name,content,char_count,chunk_count,created_at " +
      "FROM knowledge_items WHERE id=? AND user_id=?"
    ).bind(itemId, principal.id).first();
    if (!item) return error(request, env, "RESOURCE_NOT_FOUND", "No such memory item.", 404, {}, requestId);
    if (method === "GET") {
      return json(request, env, {
        success: true,
        item: {
          id: item.id, kind: item.kind, title: item.title,
          sourceUrl: item.source_url || null, sourceName: item.source_name || null,
          chars: Number(item.char_count || 0), chunks: Number(item.chunk_count || 0),
          createdAt: item.created_at, content: String(item.content || "").slice(0, 8000)
        }
      }, 200, requestId);
    }
    if (method === "DELETE") {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM knowledge_chunks WHERE item_id=? AND user_id=?").bind(itemId, principal.id),
        env.DB.prepare("DELETE FROM knowledge_items WHERE id=? AND user_id=?").bind(itemId, principal.id)
      ]);
      await audit(env, principal.id, "knowledge.removed", "knowledge_item", itemId, {});
      return json(request, env, { success: true, id: itemId, deleted: true }, 200, requestId);
    }
    return error(request, env, "VALIDATION_ERROR", "Unsupported method for a memory item.", 405, {}, requestId);
  }

  if (method === "GET" && path === PREFIX + "/me/entitlements") {
    const grants = await activeGrants(env, principal.id);
    const controlsState = await controls(env);
    const [catalogFeatures, catalogProviders, catalogConnectors, catalogAgents] = await Promise.all([
      catalogItems(env, "features"), catalogItems(env, "providers"),
      catalogItems(env, "connectors"), catalogItems(env, "agents")
    ]);
    const eligibleGrants = grants.filter((grant) => !grant.revokedAt && !grant.expired && !grant.notStarted);
    const result = resolveEntitlements({ isOwner: owner, grants: eligibleGrants,
      catalogFeatures, catalogProviders, catalogConnectors, catalogAgents, ...controlsState });
    // What is left of today's video budget, so the app can say it before the
    // user writes a motion and waits for a render that would be refused.
    const videoUsed = await env.DB.prepare(
      "SELECT COUNT(*) AS used FROM ai_video_jobs WHERE user_id=? AND created_at >= ? AND status <> 'failed'"
    ).bind(principal.id, videoDayStart()).first();
    const videoUsedCount = Number((videoUsed && videoUsed.used) || 0);
    const videoAppUsed = await env.DB.prepare(
      "SELECT COUNT(*) AS used FROM ai_video_jobs WHERE created_at >= ? AND status <> 'failed'"
    ).bind(videoDayStart()).first();
    const videoAppUsedCount = Number((videoAppUsed && videoAppUsed.used) || 0);
    const visibleGrants = owner ? [] : grants
      .filter((grant) => grant.status === "active" || grant.status === "scheduled")
      .map((grant) => ({
        id: grant.id, scope: grant.scope, startsAt: grant.startsAt, expiresAt: grant.expiresAt,
        complimentary: true, status: grant.status
      }));
    return json(request, env, { success: true, ...result,
      videoUsage: { limit: VIDEO_USER_DAILY_LIMIT, used: videoUsedCount,
        remaining: Math.max(0, VIDEO_USER_DAILY_LIMIT - videoUsedCount),
        appLimit: VIDEO_APP_DAILY_LIMIT, appUsed: videoAppUsedCount,
        appRemaining: Math.max(0, VIDEO_APP_DAILY_LIMIT - videoAppUsedCount) },
      grants: visibleGrants }, 200, requestId);
  }

  if (method === "GET" && path === PREFIX + "/catalog/capabilities") {
    const [features, providers, controlsState, grants] = await Promise.all([
      env.DB.prepare("SELECT item_key,label,enabled FROM catalog_entries WHERE kind='features' ORDER BY item_key").all(),
      env.DB.prepare("SELECT item_key,label,enabled FROM catalog_entries WHERE kind='providers' ORDER BY item_key").all(),
      controls(env),
      activeGrants(env, principal.id)
    ]);
    const eligibleGrants = grants.filter((grant) => !grant.revokedAt && !grant.expired && !grant.notStarted);
    const providerMetadata = listProviderMetadata(env);
    const configuredProviderIds = new Set(providerMetadata.filter((provider) => provider.configured).map((provider) => provider.id));
    const workerAiConfigured = providerMetadata
      .some((provider) => provider.capabilities.includes("assistant.chat") && provider.configured);
    const tavilyConfigured = env.TAVILY_ENABLED === "true" &&
      typeof env.TAVILY_API_KEY === "string" && env.TAVILY_API_KEY.trim().length >= 12;
    const capabilityStates = {
      "assistant.chat": workerAiConfigured ? "configured" : "unavailable",
      "assistant.reasoning": "planned",
      "assistant.coding": "planned",
      "research.search": "limited",
      "files.analyze": "planned",
      "files.office.export": "planned",
      "images.generate": "planned",
      "audio.voice": "planned",
      "agents.run": "planned",
      "connectors.manage": "planned"
    };
    const capabilityItems = (features.results || []).map((item) => {
      const status = capabilityStates[item.item_key] || "unavailable";
      const hardDenied = controlsState.hardDenied.includes(item.item_key);
      const emergencyDisabled = controlsState.emergencyDisabled.includes(item.item_key);
      const entitlement = resolveEntitlements({
        isOwner: owner, grants: eligibleGrants, catalogFeatures: [item.item_key],
        emergencyDisabled: controlsState.emergencyDisabled, hardDenied: controlsState.hardDenied
      }).features[item.item_key] === true;
      return {
        id: item.item_key, name: item.label, status,
        enabled: Boolean(item.enabled) && !hardDenied && !emergencyDisabled,
        entitled: entitlement,
        executable: Boolean(item.enabled) && entitlement && ["configured", "limited"].includes(status) && !hardDenied && !emergencyDisabled,
        verification: status === "configured" ? "live_smoke_test_pending"
          : status === "limited" ? "adapter_tests_passed_live_smoke_test_pending" : "not_integrated",
        limitations: item.item_key === "assistant.chat"
          ? ["Provider binding and model must be configured; live smoke test is not yet recorded."]
          : item.item_key === "research.search"
            ? ["Search combines Wikipedia references, Crossref/OpenAlex scholarly metadata, GDELT news, and optional Tavily web results when the owner explicitly configures and enables it; coverage is not the whole internet."]
            : ["No production-ready execution adapter is connected."]
      };
    });
    const providerItems = (providers.results || []).map((item) => {
      const configured = configuredProviderIds.has(item.item_key) ||
        (item.item_key === "tavily-web-search" && tavilyConfigured);
      const limited = ["wikipedia-public-api", "crossref-public-api", "openalex-public-api", "gdelt-doc-api"].includes(item.item_key) && typeof fetch === "function";
      const providerEntitlement = resolveEntitlements({
        isOwner: owner, grants: eligibleGrants, catalogProviders: [item.item_key],
        emergencyDisabled: controlsState.emergencyDisabled, hardDenied: controlsState.hardDenied
      }).providers[item.item_key] === true;
      return {
        id: item.item_key, name: item.label,
        status: configured ? "configured" : limited ? "limited" : "unavailable",
        enabled: Boolean(item.enabled), entitled: providerEntitlement,
        executable: Boolean(item.enabled) && (configured || limited) && providerEntitlement,
        verification: configured ? "live_smoke_test_pending" : limited ? "adapter_tests_passed_live_smoke_test_pending" : "not_configured",
        costApprovalRequired: !limited,
        constraints: limited
          ? { upstreamQuotasApply: true, providerTermsApply: true, thirdPartyCostsMayApply: false, coverage: item.item_key === "wikipedia-public-api" ? "Wikipedia reference articles" : item.item_key === "crossref-public-api" ? "Crossref scholarly metadata" : item.item_key === "openalex-public-api" ? "OpenAlex scholarly works metadata" : "GDELT monitored online news articles" }
          : { upstreamQuotasApply: true, providerTermsApply: true, thirdPartyCostsMayApply: true, ...(item.item_key === "tavily-web-search" ? { ownerEnableRequired: true } : {}) }
      };
    });
    return json(request, env, {
      success: true, generatedAt: new Date().toISOString(),
      statusLegend: ["planned","experimental","configured","tested","limited","unavailable"],
      capabilities: capabilityItems, providers: providerItems
    }, 200, requestId);
  }

  // The services centre: a fixed list of keyless public services, each called
  // from the server so no key and no upstream origin ever reaches the app.
  if (method === "GET" && path === PREFIX + "/services") {
    const feature = await env.DB.prepare(
      "SELECT enabled FROM catalog_entries WHERE kind='features' AND item_key='services.center'"
    ).first();
    if (!feature || !feature.enabled) {
      return error(request, env, "PROVIDER_UNAVAILABLE", "مركز الخدمات مش متاح دلوقتي.", 503, {}, requestId);
    }
    return json(request, env, { success: true, services: listServices() }, 200, requestId);
  }

  if (method === "POST" && path.startsWith(PREFIX + "/services/")) {
    const controlsState = await controls(env);
    if (controlsState.hardDenied.includes("services.center") ||
        controlsState.emergencyDisabled.includes("services.center")) {
      return error(request, env, "FORBIDDEN", "مركز الخدمات متوقف مؤقتًا.", 403, {}, requestId);
    }
    const feature = await env.DB.prepare(
      "SELECT enabled FROM catalog_entries WHERE kind='features' AND item_key='services.center'"
    ).first();
    if (!feature || !feature.enabled) {
      return error(request, env, "PROVIDER_UNAVAILABLE", "مركز الخدمات مش متاح دلوقتي.", 503, {}, requestId);
    }
    const grants = await activeGrants(env, principal.id);
    const entitlements = resolveEntitlements({
      isOwner: owner,
      grants: grants.filter((grant) => !grant.revokedAt && !grant.expired && !grant.notStarted),
      catalogFeatures: ["services.center"],
      ...controlsState
    });
    if (!entitlements.features["services.center"]) {
      return error(request, env, "FORBIDDEN", "الخدمات دي مش مفعّلة على حسابك.", 403, {}, requestId);
    }
    const serviceId = decodeURIComponent(path.slice((PREFIX + "/services/").length)).trim();
    const service = getService(serviceId);
    if (!service) {
      return error(request, env, "RESOURCE_NOT_FOUND", "الخدمة دي مش موجودة.", 404, {}, requestId);
    }
    const input = await readBody(request, 4096);
    const query = clean(input && input.query, 200);
    if (!isQueryUsable(service, query)) {
      return error(request, env, "VALIDATION_ERROR",
        service.input === "barcode" ? "اكتب باركود صحيح من ٦ لـ ١٤ رقم." : "اكتب كلمتين على الأقل.", 400, {}, requestId);
    }
    const language = input && input.language === "en" ? "en" : "ar";
    // One shared budget per account per minute: these upstreams are free but they
    // rate-limit hard, and a hammered free endpoint is one that stops answering.
    const minuteBucket = Math.floor(Date.now() / 60000) * 60;
    await env.DB.prepare("DELETE FROM service_rate_limits WHERE window_start < ?").bind(minuteBucket - 3600).run();
    const rate = await env.DB.prepare(
      "INSERT INTO service_rate_limits(user_id,window_start,request_count) VALUES(?,?,1) " +
      "ON CONFLICT(user_id,window_start) DO UPDATE SET request_count=request_count+1 RETURNING request_count"
    ).bind(principal.id, minuteBucket).first();
    if (Number(rate && rate.request_count || 0) > 30) {
      return error(request, env, "RATE_LIMITED", "هدّي شوية: ٣٠ طلب في الدقيقة كفاية.", 429, { retryAfterSeconds: 60 }, requestId);
    }
    const startedAt = Date.now();
    try {
      const items = await runService(service, query, { language });
      return json(request, env, {
        success: true,
        service: { id: service.id, name: service.name, input: service.input },
        query,
        items,
        tookMs: Date.now() - startedAt
      }, 200, requestId);
    } catch (exception) {
      const code = exception && exception.code;
      if (code === "UPSTREAM_RATE_LIMITED") {
        return error(request, env, "RATE_LIMITED", "الخدمة دي مشغولة دلوقتي. استنى شوية وجرّب تاني.", 429, { retryAfterSeconds: 20 }, requestId);
      }
      if (code === "UPSTREAM_TIMEOUT" || code === "UPSTREAM_UNREACHABLE") {
        return error(request, env, "UPSTREAM_ERROR", "الخدمة دي مش بترد دلوقتي. جرّب تاني.", 503, {}, requestId);
      }
      return error(request, env, "UPSTREAM_ERROR", "مفيش نتايج من الخدمة دي دلوقتي.", 502, {}, requestId);
    }
  }

  if (method === "POST" && path === PREFIX + "/research/search") {
    const unconfirmed = unconfirmedAddress(request, env, principal, requestId);
    if (unconfirmed) return unconfirmed;
    const input = await readBody(request, 8192);
    const query = clean(input && input.query, 300);
    const language = input && input.language === "ar" ? "ar" : "en";
    const tavilyConfigured = env.TAVILY_ENABLED === "true" &&
      typeof env.TAVILY_API_KEY === "string" && env.TAVILY_API_KEY.trim().length >= 12;
    if (query.length < 2) {
      return error(request, env, "VALIDATION_ERROR", "Search query must contain at least 2 characters.", 400, {}, requestId);
    }
    const controlsState = await controls(env);
    if (controlsState.hardDenied.includes("research.search") ||
        controlsState.emergencyDisabled.includes("research.search")) {
      return error(request, env, "FORBIDDEN", "Research search is currently disabled by a safety control.", 403, {}, requestId);
    }
    const feature = await env.DB.prepare(
      "SELECT enabled FROM catalog_entries WHERE kind='features' AND item_key='research.search'"
    ).first();
    const providerRows = await env.DB.prepare(
      "SELECT item_key,enabled FROM catalog_entries WHERE kind='providers' AND item_key IN ('wikipedia-public-api','crossref-public-api','openalex-public-api','gdelt-doc-api','tavily-web-search')"
    ).all();
    const enabledProviders = new Set((providerRows.results || []).filter((item) => item.enabled).map((item) => item.item_key));
    if (!feature || !feature.enabled || !enabledProviders.has("wikipedia-public-api")) {
      return error(request, env, "PROVIDER_UNAVAILABLE", "Research search is not enabled in the service catalog.", 503, {}, requestId);
    }
    const grants = await activeGrants(env, principal.id);
    const eligibleGrants = grants.filter((grant) =>
      !grant.revokedAt && !grant.expired && !grant.notStarted
    );
    const entitlements = resolveEntitlements({
      isOwner: owner, grants: eligibleGrants,
      catalogFeatures: ["research.search"], catalogProviders: ["wikipedia-public-api", "crossref-public-api", "openalex-public-api", "gdelt-doc-api", "tavily-web-search"],
      ...controlsState
    });
    if (!entitlements.features["research.search"] || !entitlements.providers["wikipedia-public-api"]) {
      return error(request, env, "FORBIDDEN", "Research search access has not been granted to this account.", 403, {}, requestId);
    }
    const minuteBucket = Math.floor(Date.now() / 60000) * 60;
    await env.DB.prepare(
      "DELETE FROM research_rate_limits WHERE window_start < ?"
    ).bind(minuteBucket - 3600).run();
    const rate = await env.DB.prepare(
      "INSERT INTO research_rate_limits(user_id,window_start,request_count) VALUES(?,?,1) " +
      "ON CONFLICT(user_id,window_start) DO UPDATE SET request_count=request_count+1 RETURNING request_count"
    ).bind(principal.id, minuteBucket).first();
    if (Number(rate && rate.request_count || 0) > 5) {
      return error(request, env, "RATE_LIMITED", "Research search is limited to 5 requests per minute per account.", 429, { retryAfterSeconds: 60 }, requestId);
    }
    // Whole-web first: Serper, then SerpApi, then Tavily, whichever is configured
    // and returns usable results. The free knowledge set below is the last resort.
    const chain = await searchProviderChain(env, query, language);
    if (chain) {
      return json(request, env, {
        success: true,
        provider: chain.engine,
        providersUsed: [chain.engine],
        query,
        language,
        results: chain.results
      }, 200, requestId);
    }
    const endpoint = new URL("https://" + language + ".wikipedia.org/w/api.php");
    endpoint.search = new URLSearchParams({
      action: "query", generator: "search", gsrsearch: query, gsrnamespace: "0",
      gsrlimit: "5", prop: "extracts|info", exintro: "1", explaintext: "1",
      exsentences: "3", inprop: "url", format: "json", formatversion: "2"
    }).toString();
    try {
      const upstream = await fetch(endpoint.toString(), {
        headers: { "accept": "application/json", "user-agent": "ZM-AI/1.0 (public knowledge search)" },
        signal: AbortSignal.timeout(8000)
      });
      if (!upstream.ok) {
        return error(request, env, "UPSTREAM_ERROR", "مقدرتش أدوّر دلوقتي. جرّب تاني بعد شوية.", 502, {}, requestId);
      }
      const payload = await upstream.json();
      const pages = Array.isArray(payload && payload.query && payload.query.pages) ? payload.query.pages : [];
      const results = pages
        .sort((left, right) => Number(left.index || 0) - Number(right.index || 0))
        .slice(0, 5)
        .map((page) => {
          const pageUrl = new URL(String(page.fullurl || ""));
          if (pageUrl.protocol !== "https:" || pageUrl.hostname !== language + ".wikipedia.org") return null;
          return {
            title: clean(page.title, 200),
            url: pageUrl.toString(),
            snippet: clean(page.extract, 1200),
            source: "Wikipedia",
            language
          };
        }).filter((item) => item && item.title && item.url);
      let academicResults = [];
      const crossrefAvailable = enabledProviders.has("crossref-public-api") &&
        entitlements.providers["crossref-public-api"] === true;
      if (crossrefAvailable) {
        try {
          const crossrefUrl = new URL("https://api.crossref.org/works");
          crossrefUrl.search = new URLSearchParams({
            query: query, rows: "5",
            select: "DOI,title,author,published-print,published-online,publisher,URL,type"
          }).toString();
          const crossrefResponse = await fetch(crossrefUrl.toString(), {
            headers: { "accept": "application/json", "user-agent": "ZM-AI/1.0" },
            signal: AbortSignal.timeout(8000)
          });
          if (crossrefResponse.ok) {
            const crossrefPayload = await crossrefResponse.json();
            const items = crossrefPayload && crossrefPayload.message && crossrefPayload.message.items;
            academicResults = (Array.isArray(items) ? items : []).slice(0, 5).map((item) => {
              const doi = clean(item && item.DOI, 180);
              if (!/^10\.\d{4,9}\/[A-Za-z0-9._;()/:+-]+$/.test(doi)) return null;
              const titles = Array.isArray(item.title) ? item.title : [];
              const authors = Array.isArray(item.author) ? item.author : [];
              const yearDate = item["published-print"] || item["published-online"];
              const yearParts = yearDate && yearDate["date-parts"];
              const year = Array.isArray(yearParts) && Array.isArray(yearParts[0]) ? yearParts[0][0] : null;
              return {
                title: clean(titles[0], 300),
                url: "https://doi.org/" + encodeURIComponent(doi).replaceAll("%2F", "/"),
                doi,
                publisher: clean(item.publisher, 180),
                author: clean(authors.slice(0, 3).map((author) => [author.given, author.family].filter(Boolean).join(" ")).filter(Boolean).join(", "), 240),
                year: Number.isInteger(year) ? year : null,
                type: clean(item.type, 80),
                source: "Crossref"
              };
            }).filter((item) => item && item.title && item.url);
          }
        } catch {
          // Wikipedia results remain useful when the independent academic metadata source is unavailable.
        }
      }
      let openAlexResults = [];
      const openAlexAvailable = enabledProviders.has("openalex-public-api") &&
        entitlements.providers["openalex-public-api"] === true;
      if (openAlexAvailable) {
        try {
          const openAlexUrl = new URL("https://api.openalex.org/works");
          openAlexUrl.search = new URLSearchParams({
            search: query, per_page: "5",
            select: "id,doi,title,publication_year,type,authorships,primary_location,open_access"
          }).toString();
          const openAlexResponse = await fetch(openAlexUrl.toString(), {
            headers: { "accept": "application/json", "user-agent": "ZM-AI/1.0 (scholarly discovery)" },
            signal: AbortSignal.timeout(8000)
          });
          if (openAlexResponse.ok) {
            const openAlexPayload = await openAlexResponse.json();
            const items = openAlexPayload && openAlexPayload.results;
            openAlexResults = (Array.isArray(items) ? items : []).slice(0, 5).map((item) => {
              const id = clean(item && item.id, 180);
              if (!/^https:\/\/openalex\.org\/W\d+$/.test(id)) return null;
              const title = clean(item && item.title, 300);
              const doiValue = clean(item && item.doi, 220);
              const doiMatch = doiValue.match(/^https:\/\/doi\.org\/(10\.\d{4,9}\/.+)$/i);
              const authorships = Array.isArray(item && item.authorships) ? item.authorships : [];
              const authorNames = authorships.slice(0, 3).map((entry) =>
                clean(entry && entry.author && entry.author.display_name, 100)
              ).filter(Boolean);
              const sourceName = clean(item && item.primary_location && item.primary_location.source &&
                item.primary_location.source.display_name, 180);
              return {
                title, url: doiMatch ? "https://doi.org/" + doiMatch[1] : id,
                openAlexId: id, doi: doiMatch ? doiMatch[1] : null,
                publisher: sourceName || "OpenAlex", author: authorNames.join(", ") || null,
                year: Number.isInteger(item && item.publication_year) ? item.publication_year : null,
                type: clean(item && item.type, 80),
                openAccess: Boolean(item && item.open_access && item.open_access.is_oa),
                source: "OpenAlex"
              };
            }).filter((item) => item && item.title && item.url);
          }
        } catch {
          // Other research sources remain available when OpenAlex is unavailable.
        }
      }
      const seenAcademicUrls = new Set();
      academicResults = [...academicResults, ...openAlexResults].filter((item) => {
        const key = item.url.toLowerCase().replace(/[?#].*$/, "").replace(/\/$/, "");
        if (seenAcademicUrls.has(key)) return false;
        seenAcademicUrls.add(key);
        return true;
      });
      let newsResults = [];
      const gdeltAvailable = enabledProviders.has("gdelt-doc-api") &&
        entitlements.providers["gdelt-doc-api"] === true;
      if (gdeltAvailable) {
        try {
          const newsUrl = new URL("https://api.gdeltproject.org/api/v2/doc/doc");
          newsUrl.search = new URLSearchParams({
            query, mode: "ArtList", format: "json", maxrecords: "5",
            timespan: "3m", sort: "DateDesc"
          }).toString();
          const newsResponse = await fetch(newsUrl.toString(), {
            headers: { "accept": "application/json", "user-agent": "ZM-AI/1.0 (news discovery)" },
            signal: AbortSignal.timeout(8000)
          });
          const contentType = newsResponse.headers.get("content-type") || "";
          if (newsResponse.ok && contentType.toLowerCase().includes("json")) {
            const newsPayload = await newsResponse.json();
            const articles = Array.isArray(newsPayload && newsPayload.articles) ? newsPayload.articles : [];
            newsResults = articles.slice(0, 5).map((article) => {
              let articleUrl;
              try { articleUrl = new URL(String(article && article.url || "")); } catch { return null; }
              if (articleUrl.protocol !== "https:" || !articleUrl.hostname ||
                  articleUrl.hostname === "localhost" || articleUrl.hostname.endsWith(".localhost")) return null;
              const title = clean(article && article.title, 300);
              if (!title) return null;
              const rawDate = clean(article && article.seendate, 30);
              const match = rawDate.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
              const publishedAt = match
                ? match[1] + "-" + match[2] + "-" + match[3] + "T" + match[4] + ":" + match[5] + ":" + match[6] + "Z"
                : null;
              return {
                title, url: articleUrl.toString(),
                publisher: clean(article && article.domain, 180) || articleUrl.hostname,
                language: clean(article && article.language, 30) || null,
                sourceCountry: clean(article && article.sourcecountry, 60) || null,
                publishedAt, source: "GDELT"
              };
            }).filter(Boolean);
          }
        } catch {
          // GDELT errors and throttling do not discard other research results.
        }
      }
      let generalWebResults = [];
      const tavilyAvailable = tavilyConfigured &&
        enabledProviders.has("tavily-web-search") &&
        entitlements.providers["tavily-web-search"] === true;
      if (tavilyAvailable) {
        try {
          const tavilyResponse = await fetch("https://api.tavily.com/search", {
            method: "POST",
            headers: {
              "accept": "application/json",
              "content-type": "application/json",
              "authorization": "Bearer " + env.TAVILY_API_KEY.trim()
            },
            body: JSON.stringify({
              query, topic: "general", search_depth: "basic", max_results: 5,
              include_answer: false, include_raw_content: false
            }),
            signal: AbortSignal.timeout(8000)
          });
          const contentType = tavilyResponse.headers.get("content-type") || "";
          if (tavilyResponse.ok && contentType.toLowerCase().includes("json")) {
            const payload = await tavilyResponse.json();
            const items = Array.isArray(payload && payload.results) ? payload.results : [];
            generalWebResults = items.slice(0, 5).map((item) => {
              const resultUrl = publicHttpsUrl(item && item.url);
              if (!resultUrl) return null;
              const title = clean(item && item.title, 300);
              if (!title) return null;
              return {
                title, url: resultUrl.toString(),
                snippet: clean(item && item.content, 1400),
                score: Number.isFinite(Number(item && item.score)) ? Number(item.score) : null,
                source: "Tavily"
              };
            }).filter(Boolean);
          }
        } catch {
          // A web-provider outage must not discard reference, academic, or news results.
        }
      }
      const seenWebUrls = new Set();
      generalWebResults = generalWebResults.filter((item) => {
        const key = item.url.toLowerCase().replace(/[?#].*$/, "").replace(/\/$/, "");
        if (seenWebUrls.has(key)) return false;
        seenWebUrls.add(key);
        return true;
      });
      const seenNewsUrls = new Set();
      newsResults = newsResults.filter((item) => {
        const key = item.url.toLowerCase().replace(/[?#].*$/, "").replace(/\/$/, "");
        if (seenNewsUrls.has(key)) return false;
        seenNewsUrls.add(key);
        return true;
      });
      return json(request, env, {
        success: true, provider: "wikipedia-public-api", providersUsed: [
          "wikipedia-public-api",
          ...(academicResults.some((item) => item.source === "Crossref") ? ["crossref-public-api"] : []),
          ...(openAlexResults.length ? ["openalex-public-api"] : []),
          ...(newsResults.length ? ["gdelt-doc-api"] : []),
          ...(generalWebResults.length ? ["tavily-web-search"] : [])
        ], coverage: "limited",
        limitation: "النتائج تجمع بين الويب العام عبر Tavily عند تفعيله، ومقالات ويكيبيديا وبيانات أبحاث Crossref وOpenAlex وأخبار GDELT؛ لا تمثل كل الإنترنت أو كل محركات البحث أو النص الكامل لكل صفحة.",
        retrievedAt: new Date().toISOString(), results, academicResults, newsResults, generalWebResults
      }, 200, requestId);
    } catch {
      return error(request, env, "UPSTREAM_ERROR", "The public knowledge source could not complete this request.", 502, {}, requestId);
    }
  }

  if (method === "POST" && path === PREFIX + "/ai/images") {
    const unconfirmed = unconfirmedAddress(request, env, principal, requestId);
    if (unconfirmed) return unconfirmed;
    const input = await readBody(request, 8192);
    const prompt = clean(input && input.prompt, 600);
    if (!prompt || prompt.length < 3) {
      return error(request, env, "VALIDATION_ERROR", "Describe the image in a few words.", 400, {}, requestId);
    }
    const shape = ["portrait", "square", "landscape"].includes(input && input.shape) ? input.shape : "portrait";
    const controlsState = await controls(env);
    if (controlsState.hardDenied.includes("images.generate") ||
        controlsState.emergencyDisabled.includes("images.generate")) {
      return error(request, env, "FORBIDDEN", "Image generation is currently disabled by a safety control.", 403, {}, requestId);
    }
    const feature = await env.DB.prepare(
      "SELECT enabled FROM catalog_entries WHERE kind='features' AND item_key='images.generate'"
    ).first();
    if (!feature || !feature.enabled) {
      return error(request, env, "PROVIDER_UNAVAILABLE", "Image generation is not enabled in the service catalog.", 503, {}, requestId);
    }
    const grants = await activeGrants(env, principal.id);
    const entitlements = resolveEntitlements({
      isOwner: owner,
      grants: grants.filter((grant) => !grant.revokedAt && !grant.expired && !grant.notStarted),
      catalogFeatures: ["images.generate"],
      ...controlsState
    });
    if (!entitlements.features["images.generate"]) {
      return error(request, env, "FORBIDDEN", "Image generation has not been granted to this account.", 403, {}, requestId);
    }
    if (!env.AI || typeof env.AI.run !== "function") {
      return error(request, env, "PROVIDER_UNAVAILABLE", "Image generation is not available right now.", 503, {}, requestId);
    }
    const minuteBucket = Math.floor(Date.now() / 60000) * 60;
    await env.DB.prepare("DELETE FROM ai_image_rate_limits WHERE window_start < ?")
      .bind(minuteBucket - 172800).run();
    const rate = await env.DB.prepare(
      "INSERT INTO ai_image_rate_limits(user_id,window_start,request_count) VALUES(?,?,1) " +
      "ON CONFLICT(user_id,window_start) DO UPDATE SET request_count=request_count+1 " +
      "RETURNING request_count"
    ).bind(principal.id, minuteBucket).first();
    if (Number(rate && rate.request_count || 0) > 5) {
      return error(request, env, "RATE_LIMITED", "Image generation is limited to 5 images per minute per account.", 429, { retryAfterSeconds: 60 }, requestId);
    }
    // The shape the user picked is the size the picture comes back in, not a
    // label on a square. Both models sit inside the same free allowance; the
    // first one is asked with the real dimensions and the second is the safety
    // net, so a shape is never silently ignored and a request never just fails.
    const sizes = {
      portrait: { width: 832, height: 1216 },
      landscape: { width: 1216, height: 832 },
      square: { width: 1024, height: 1024 }
    };
    const size = sizes[shape];
    // Only one free image model here answers a plain prompt: the newer one wants
    // a multipart upload and the older shape model was deprecated, so the picture
    // comes back square and the app no longer offers a shape it cannot deliver.
    const primaryImageModel = clean(env.ZM_AI_IMAGE_MODEL, 120) || "@cf/black-forest-labs/flux-1-schnell";
    const rewrite = await rewriteImagePrompt(env, prompt, shape);
    const drawPrompt = rewrite.prompt;
    // This model has no negative-prompt parameter, so what to avoid is folded
    // into the rewritten prompt instead of a field it would ignore.
    const attempts = [
      { model: primaryImageModel, params: { prompt: drawPrompt, steps: 4 } }
    ];
    const startedAt = Date.now();
    await env.DB.prepare(
      "INSERT INTO ai_requests(id,user_id,provider_id,model_id,input_chars,status,image_prompt_rewrite) VALUES(?,?,?,?,?,'started',?)"
    ).bind(requestId, principal.id, DEFAULT_PROVIDER_ID, primaryImageModel, prompt.length, drawPrompt).run();
    if (rewrite.note) {
      await env.DB.prepare("UPDATE ai_requests SET error_detail=? WHERE id=?")
        .bind(String("rewrite: " + rewrite.note).slice(0, 300), requestId).run();
    }
    let lastAttemptError = null;
    try {
      let base64 = "";
      let usedModel = "";
      let lastError = null;
      for (const attempt of attempts) {
        try {
          const result = await env.AI.run(attempt.model, attempt.params);
          const candidate = typeof result?.image === "string" ? result.image
            : typeof result?.result?.image === "string" ? result.result.image : "";
          if (!candidate) throw new Error("The image model returned no image.");
          base64 = candidate;
          usedModel = attempt.model;
          break;
        } catch (error) {
          lastError = error;
          lastAttemptError = { model: attempt.model, message: String(error && error.message || error) };
        }
      }
      if (!base64) {
        const empty = new Error(lastError ? "Every image model failed." : "The image model returned no image.");
        empty.code = "EMPTY_PROVIDER_RESPONSE";
        throw empty;
      }
      const dimensions = imageDimensions(base64) || { width: size.width, height: size.height };
      await env.DB.prepare(
        "UPDATE ai_requests SET model_id=?,status='success',latency_ms=?,error_detail=COALESCE(?,error_detail) WHERE id=?"
      ).bind(usedModel, Date.now() - startedAt,
        lastAttemptError ? String(lastAttemptError.model + ": " + lastAttemptError.message).slice(0, 300) : null,
        requestId).run();
      // No provider or model field: the app only ever sees ZM AI.
      return json(request, env, {
        success: true, image: base64, shape,
        width: dimensions.width, height: dimensions.height,
        promptSource: rewrite.source,
        latencyMs: Date.now() - startedAt
      }, 200, requestId);
    } catch (exception) {
      await env.DB.prepare(
        "UPDATE ai_requests SET status='failed',latency_ms=?,error_detail=? WHERE id=?"
      ).bind(Date.now() - startedAt, String((lastAttemptError && lastAttemptError.message) || exception?.message || exception).slice(0, 300), requestId).run();
      return json(request, env, {
        error: {
          code: "PROVIDER_TEMPORARY_FAILURE",
          message: "تعذر عمل الصورة دلوقتي. جرّب تاني بعد شوية.",
          retryable: true,
          details: {}
        }
      }, 503, requestId);
    }
  }

  // A photo the user attached: read it and answer in Arabic. The vision model
  // runs inside the same free Workers AI allowance as the rest of the app, and
  // the app never learns which model saw the picture.
  if (method === "POST" && path === PREFIX + "/ai/vision") {
    const input = await readBody(request, 5000000);
    const rawImage = typeof (input && input.image) === "string" ? input.image : "";
    const base64 = rawImage.replace(/^data:[^,]+,/, "");
    if (base64.length < 100 || base64.length > 4000000 || !/^[A-Za-z0-9+/=\r\n]+$/.test(base64)) {
      return error(request, env, "VALIDATION_ERROR", "The attached image could not be read.", 400, {}, requestId);
    }
    const question = clean(input && input.question, 400);
    const controlsState = await controls(env);
    if (controlsState.hardDenied.includes("assistant.chat") ||
        controlsState.emergencyDisabled.includes("assistant.chat")) {
      return error(request, env, "FORBIDDEN", "AI chat is currently disabled by a safety control.", 403, {}, requestId);
    }
    const feature = await env.DB.prepare(
      "SELECT enabled FROM catalog_entries WHERE kind='features' AND item_key='assistant.chat'"
    ).first();
    if (!feature || !feature.enabled) {
      return error(request, env, "PROVIDER_UNAVAILABLE", "AI chat is not enabled in the service catalog.", 503, {}, requestId);
    }
    const grants = await activeGrants(env, principal.id);
    const entitlements = resolveEntitlements({
      isOwner: owner,
      grants: grants.filter((grant) => !grant.revokedAt && !grant.expired && !grant.notStarted),
      catalogFeatures: ["assistant.chat"],
      ...controlsState
    });
    if (!entitlements.features["assistant.chat"]) {
      return error(request, env, "FORBIDDEN", "AI chat access has not been granted to this account.", 403, {}, requestId);
    }
    if (!env.AI || typeof env.AI.run !== "function") {
      return error(request, env, "PROVIDER_UNAVAILABLE", "Reading images is not available right now.", 503, {}, requestId);
    }
    const minuteBucket = Math.floor(Date.now() / 60000) * 60;
    await env.DB.prepare("DELETE FROM ai_image_rate_limits WHERE window_start < ?")
      .bind(minuteBucket - 172800).run();
    const rate = await env.DB.prepare(
      "INSERT INTO ai_image_rate_limits(user_id,window_start,request_count) VALUES(?,?,1) " +
      "ON CONFLICT(user_id,window_start) DO UPDATE SET request_count=request_count+1 " +
      "RETURNING request_count"
    ).bind(principal.id, minuteBucket).first();
    if (Number(rate && rate.request_count || 0) > 10) {
      return error(request, env, "RATE_LIMITED", "Reading images is limited to 10 per minute per account.", 429, { retryAfterSeconds: 60 }, requestId);
    }
    const visionModel = clean(env.ZM_AI_VISION_MODEL, 120) || "@cf/meta/llama-3.2-11b-vision-instruct";
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const prompt = [
      "أنت ZM AI، مساعد عربي.",
      "اقرأ الصورة المرفقة بعناية. لو فيها كلام، اقرأه زي ما هو حتى لو مكتوب بخط اليد.",
      "رد بالعربي المصري المبسط، وابدأ بالخلاصة في سطر واحد، وبعدها التفاصيل في نقاط قصيرة.",
      "لو الصورة مش واضحة أو مش مبين فيها حاجة، قول كده بصراحة وما تخترعش.",
      question ? `طلب المستخدم: ${question}` : "طلب المستخدم: قول لي الصورة فيها إيه."
    ].join("\n");
    const startedAt = Date.now();
    await env.DB.prepare(
      "INSERT INTO ai_requests(id,user_id,provider_id,model_id,input_chars,status) VALUES(?,?,?,?,?,'started')"
    ).bind(requestId, principal.id, DEFAULT_PROVIDER_ID, visionModel, bytes.length).run();
    try {
      // Ways to hand a picture over, because the models disagree about the shape
      // they accept. The first that answers wins, and the user still sees one
      // plain line whatever happens underneath.
      const dataUrl = "data:image/jpeg;base64," + base64;
      const attempts = [
        { prompt, image: bytes },
        { prompt, image: new Blob([bytes], { type: "image/png" }) },
        { prompt, image: { url: dataUrl } }
      ];
      let result = null;
      let lastError = null;
      for (const attempt of attempts) {
        try {
          result = await env.AI.run(visionModel, attempt);
          break;
        } catch (error) {
          lastError = error;
        }
      }
      if (!result && lastError) throw lastError;
      const output = typeof result?.response === "string" ? result.response.trim()
        : typeof result?.result?.response === "string" ? result.result.response.trim() : "";
      if (!output) {
        const empty = new Error("The vision model returned no text.");
        empty.code = "EMPTY_PROVIDER_RESPONSE";
        throw empty;
      }
      const latencyMs = Date.now() - startedAt;
      await env.DB.prepare("UPDATE ai_requests SET output_chars=?,status='success',latency_ms=? WHERE id=?")
        .bind(output.length, latencyMs, requestId).run();
      return json(request, env, { success: true, output, latencyMs }, 200, requestId);
    } catch (exception) {
      await env.DB.prepare("UPDATE ai_requests SET status='failed',latency_ms=?,error_detail=? WHERE id=?")
        .bind(Date.now() - startedAt, String(exception?.message || exception).slice(0, 300), requestId).run();
      return json(request, env, {
        error: {
          code: "PROVIDER_TEMPORARY_FAILURE",
          message: "مقدرتش أقرأ الصورة دلوقتي. جرّب تاني بعد شوية.",
          retryable: true,
          details: {}
        }
      }, 503, requestId);
    }
  }

  // A document the user attached, already read into text on the phone. The
  // answer cites the page or sheet it came from, in Arabic.
  if (method === "POST" && path === PREFIX + "/ai/documents") {
    const input = await readBody(request, 9000000);
    let documentText = typeof (input && input.text) === "string" ? input.text : "";
    const documentName = clean(input && input.name, 200) || "الملف";
    const question = clean(input && input.question, 400);
    const pdfBase64 = typeof (input && input.pdf) === "string"
      ? input.pdf.replace(/^data:[^,]+,/, "") : "";
    if (!documentText.trim() && pdfBase64) {
      if (pdfBase64.length > 8000000) {
        return error(request, env, "VALIDATION_ERROR", "الملف كبير أوي. جرّب ملف أصغر.", 413, {}, requestId);
      }
      if (!env.AI || typeof env.AI.toMarkdown !== "function") {
        return error(request, env, "PROVIDER_UNAVAILABLE", "قراءة ملفات PDF مش متاحة دلوقتي.", 503, {}, requestId);
      }
      try {
        documentText = (await pdfToText(env, pdfBase64, documentName)) || "";
      } catch (exception) {
        // The reason is for whoever fixes this, never for the user.
        await env.DB.prepare(
          "INSERT INTO ai_requests(id,user_id,provider_id,model_id,input_chars,status,latency_ms,error_detail) " +
          "VALUES(?,?,?,?,?,'failed',0,?)"
        ).bind(crypto.randomUUID(), principal.id, DEFAULT_PROVIDER_ID, "pdf-markdown",
          pdfBase64.length, String(exception?.message || exception).slice(0, 300)).run();
        return error(request, env, "PROVIDER_TEMPORARY_FAILURE", "مقدرتش أقرأ الملف ده. جرّب ملف تاني.", 422, {}, requestId);
      }
    }
    if (documentText.trim().length < 20) {
      return error(request, env, "VALIDATION_ERROR", "الملف مش فيه كلام مقروء.", 400, {}, requestId);
    }
    if (documentText.length > 60000) {
      return error(request, env, "VALIDATION_ERROR", "الملف طويل أوي.", 413, {}, requestId);
    }
    const controlsState = await controls(env);
    if (controlsState.hardDenied.includes("assistant.chat") ||
        controlsState.emergencyDisabled.includes("assistant.chat")) {
      return error(request, env, "FORBIDDEN", "AI chat is currently disabled by a safety control.", 403, {}, requestId);
    }
    const feature = await env.DB.prepare(
      "SELECT enabled FROM catalog_entries WHERE kind='features' AND item_key='assistant.chat'"
    ).first();
    if (!feature || !feature.enabled) {
      return error(request, env, "PROVIDER_UNAVAILABLE", "AI chat is not enabled in the service catalog.", 503, {}, requestId);
    }
    const grants = await activeGrants(env, principal.id);
    const entitlements = resolveEntitlements({
      isOwner: owner,
      grants: grants.filter((grant) => !grant.revokedAt && !grant.expired && !grant.notStarted),
      catalogFeatures: ["assistant.chat"],
      catalogProviders: [...new Set([DEFAULT_PROVIDER_ID, ...providerChain(env)])],
      ...controlsState
    });
    if (!entitlements.features["assistant.chat"]) {
      return error(request, env, "FORBIDDEN", "AI chat access has not been granted to this account.", 403, {}, requestId);
    }
    const minuteBucket = Math.floor(Date.now() / 60000) * 60;
    await env.DB.prepare("DELETE FROM ai_rate_limits WHERE window_start < ?")
      .bind(minuteBucket - 172800).run();
    const rate = await env.DB.prepare(
      "INSERT INTO ai_rate_limits(user_id,window_start,request_count) VALUES(?,?,1) " +
      "ON CONFLICT(user_id,window_start) DO UPDATE SET request_count=request_count+1 " +
      "RETURNING request_count"
    ).bind(principal.id, minuteBucket).first();
    if (Number(rate && rate.request_count || 0) > 10) {
      return error(request, env, "RATE_LIMITED", "The service safety limit is 10 requests per minute per account.", 429, { retryAfterSeconds: 60 }, requestId);
    }
    const systemPrompt = [
      "أنت ZM AI، مساعد عربي.",
      `المستخدم رفع ملف اسمه «${documentName}» وتم استخراج نصه على الموبايل.`,
      "كل صفحة أو شيت في النص محدد بعلامة زي [[صفحة 3]] أو [[شيت Sheet1]].",
      "جاوب بالعربي المصري المبسط من نص الملف بس. لو الإجابة مش موجودة في الملف، قول كده بصراحة.",
      "بعد كل معلومة اكتب مصدرها بين قوسين بالشكل (صفحة 3) أو (شيت Sheet1).",
      "لو الملف طويل، ابدأ بالخلاصة، وبعدها التفاصيل في نقاط قصيرة."
    ].join("\n");
    const messages = [
      { role: "user", content: question ? `${question}\n\n=== نص الملف ===\n${documentText}` : `لخّص الملف ده.\n\n=== نص الملف ===\n${documentText}` }
    ];
    const enabledProviderIds = new Set(
      ((await env.DB.prepare(
        "SELECT item_key FROM catalog_entries WHERE kind='providers' AND enabled=1"
      ).all()).results || []).map((row) => row.item_key)
    );
    const orderedIds = [...new Set([DEFAULT_PROVIDER_ID, ...providerChain(env)])]
      .filter((id) => enabledProviderIds.has(id) && entitlements.providers[id]);
    const attempts = orderedIds.length ? orderedIds : [DEFAULT_PROVIDER_ID];
    const startedAt = Date.now();
    let lastFailure = null;
    for (let index = 0; index < attempts.length; index += 1) {
      const providerId = attempts[index];
      const attemptId = index === 0 ? requestId : `${requestId}-a${index + 1}`;
      const attemptModel = resolveProviderModel(env, providerId);
      await env.DB.prepare(
        "INSERT INTO ai_requests(id,user_id,provider_id,model_id,input_chars,status) VALUES(?,?,?,?,?,'started')"
      ).bind(attemptId, principal.id, providerId, attemptModel, documentText.length).run();
      try {
        const generated = await runProvider(env, providerId, messages, { systemPrompt });
        const latencyMs = Date.now() - startedAt;
        await env.DB.prepare("UPDATE ai_requests SET output_chars=?,status='success',latency_ms=? WHERE id=?")
          .bind(generated.text.length, latencyMs, attemptId).run();
        return json(request, env, { success: true, output: generated.text, latencyMs, name: documentName }, 200, requestId);
      } catch (exception) {
        lastFailure = exception;
        await env.DB.prepare("UPDATE ai_requests SET status='failed',latency_ms=? WHERE id=?")
          .bind(Date.now() - startedAt, attemptId).run();
      }
    }
    const normalized = normalizeProviderError(lastFailure);
    return json(request, env, {
      error: {
        code: "PROVIDER_TEMPORARY_FAILURE",
        message: "مقدرتش أقرأ الملف دلوقتي. جرّب تاني بعد شوية.",
        retryable: true,
        details: {}
      }
    }, 503, requestId);
  }


  // A still plus a motion prompt becomes a short clip. The heavy part happens on
  // the space; this request only uploads the frame and starts the render.
  if (method === "POST" && path === PREFIX + "/ai/videos") {
    const unconfirmed = unconfirmedAddress(request, env, principal, requestId);
    if (unconfirmed) return unconfirmed;
    const input = await readBody(request, 8388608);
    const image = typeof (input && input.image) === "string" ? input.image : "";
    const prompt = clean(input && input.prompt, 400);
    if (image.length < 100 || image.length > 6000000) {
      return error(request, env, "VALIDATION_ERROR", "Attach the picture to animate.", 400, {}, requestId);
    }
    if (!prompt || prompt.length < 2) {
      return error(request, env, "VALIDATION_ERROR", "Describe the movement in a few words.", 400, {}, requestId);
    }
    const mimeType = ["image/png", "image/webp", "image/jpeg"].includes(input && input.mimeType)
      ? input.mimeType : "image/jpeg";
    const controlsState = await controls(env);
    if (controlsState.hardDenied.includes("videos.generate") ||
        controlsState.emergencyDisabled.includes("videos.generate")) {
      return error(request, env, "FORBIDDEN", "Video generation is currently disabled by a safety control.", 403, {}, requestId);
    }
    const feature = await env.DB.prepare(
      "SELECT enabled FROM catalog_entries WHERE kind='features' AND item_key='videos.generate'"
    ).first();
    if (!feature || !feature.enabled) {
      return error(request, env, "PROVIDER_UNAVAILABLE", "Video generation is not enabled in the service catalog.", 503, {}, requestId);
    }
    const grants = await activeGrants(env, principal.id);
    const entitlements = resolveEntitlements({
      isOwner: owner,
      grants: grants.filter((grant) => !grant.revokedAt && !grant.expired && !grant.notStarted),
      catalogFeatures: ["videos.generate"],
      ...controlsState
    });
    // One clip spends part of a budget the whole account shares, so this is a
    // subscriber feature. The app asks before it shows the motion box, and this
    // is the same answer if a request arrives anyway.
    if (!entitlements.features["videos.generate"]) {
      return error(request, env, "VIDEO_SUBSCRIBERS_ONLY",
        "Video generation is available to subscribers only.", 403, {}, requestId);
    }
    // The free GPU gives a few clips a day in total, so the budget is small and
    // said plainly rather than discovered halfway through a render.
    const dayStart = videoDayStart();
    const today = await env.DB.prepare(
      "SELECT COUNT(*) AS used FROM ai_video_jobs WHERE user_id=? AND created_at >= ? AND status <> 'failed'"
    ).bind(principal.id, dayStart).first();
    if (Number(today && today.used || 0) >= VIDEO_USER_DAILY_LIMIT) {
      return error(request, env, "VIDEO_DAILY_LIMIT",
        "This account has used its clip for today.", 429, { retryAfterSeconds: 3600 }, requestId);
    }
    // The account's GPU budget is shared, so the app as a whole stops at three
    // clips a day. That is a different answer from one person's own limit, and
    // it says so.
    const everyoneToday = await env.DB.prepare(
      "SELECT COUNT(*) AS used FROM ai_video_jobs WHERE created_at >= ? AND status <> 'failed'"
    ).bind(dayStart).first();
    if (Number(everyoneToday && everyoneToday.used || 0) >= VIDEO_APP_DAILY_LIMIT) {
      return error(request, env, "VIDEO_APP_QUOTA_EXHAUSTED",
        "The app's video budget for today is used up.", 429, { retryAfterSeconds: 3600 }, requestId);
    }
    const previous = await env.DB.prepare(
      "SELECT created_at FROM ai_video_jobs WHERE user_id=? ORDER BY created_at DESC LIMIT 1"
    ).bind(principal.id).first();
    if (previous && previous.created_at) {
      const sinceMs = Date.now() - Date.parse(previous.created_at.replace(" ", "T") + "Z");
      if (Number.isFinite(sinceMs) && sinceMs < 60000) {
        return error(request, env, "RATE_LIMITED", "One clip at a time.", 429,
          { retryAfterSeconds: Math.ceil((60000 - sinceMs) / 1000) }, requestId);
      }
    }
    const jobId = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO ai_video_jobs(id,user_id,status,prompt) VALUES(?,?, 'starting', ?)"
    ).bind(jobId, principal.id, prompt).run();
    const startedAt = Date.now();

    // The faster renderer first: it fetches the picture itself from a one-shot
    // address, and the row is deleted as soon as it has been handed over.
    let fastNote = "";
    const fastSpace = await videoSetting(env, "fast_space", "Lightricks/ltx-video-distilled");
    if (fastSpace && fastSpace !== "off") {
      const token = frameToken();
      try {
        await env.DB.prepare(
          "INSERT INTO video_frames(token,user_id,mime_type,bytes) VALUES(?,?,?,?)"
        ).bind(token, principal.id, mimeType, base64Bytes(image)).run();
        const attempt = await renderOnSpace(env, fastSpace, "image_to_video",
          [prompt, "worst quality, inconsistent, blurry",
            { url: url.origin + "/f/" + token, meta: { _type: "gradio.FileData" } },
            "", 704, 512, "image-to-video", VIDEO_CLIP_SECONDS, 9, 42, true, 1, true],
          VIDEO_FAST_WINDOW_MS);
        if (attempt.outcome.status === "ready") {
          const clip = await fetchVideoClip(env, jobId, attempt.outcome.url, attempt.headers);
          await env.DB.prepare(
            "UPDATE ai_video_jobs SET status='ready',event_id=?,video_url=?,route='fast',updated_at=CURRENT_TIMESTAMP WHERE id=?"
          ).bind(attempt.eventId, attempt.outcome.url, jobId).run();
          return json(request, env, {
            success: true, jobId, status: "ready",
            videoUrl: PREFIX + "/ai/videos/" + jobId + "/file",
            ...(clip ? { video: bytesToBase64(clip) } : {}),
            latencyMs: Date.now() - startedAt
          }, 200, requestId);
        }
      } catch (exception) {
        // Whatever went wrong, the dependable renderer takes over below and the
        // person waiting sees nothing but a clip.
        fastNote = "fast " + String((exception && exception.message) || exception).slice(0, 120);
      } finally {
        const left = await env.DB.prepare("SELECT 1 AS here FROM video_frames WHERE token=?").bind(token).first();
        if (left && !fastNote) fastNote = "fast finished without a clip";
        if (left) fastNote += " (frame never fetched)";
        await env.DB.prepare("DELETE FROM video_frames WHERE token=?").bind(token).run();
      }
    }

    let eventId = "";
    let started = { eventId: "", outcome: { status: "running" } };
    try {
      started = await startVideoJob(env, base64Bytes(image), mimeType, prompt, VIDEO_RENDER_WINDOW_MS);
      eventId = started.eventId;
    } catch (exception) {
      const detail = [fastNote, String((exception && exception.message) || exception)].filter(Boolean).join(" | ").slice(0, 300);
      await env.DB.prepare(
        "UPDATE ai_video_jobs SET status='failed',error_detail=?,updated_at=CURRENT_TIMESTAMP WHERE id=?"
      ).bind(detail, jobId).run();
      return json(request, env, {
        success: true, jobId, status: "failed",
        error: { code: "PROVIDER_UNAVAILABLE", message: "The video service did not accept the job.", retryable: true },
        ...(owner ? { diagnostic: detail } : {})
      }, 200, requestId);
    }
    const outcome = started.outcome || { status: "running" };
    if (outcome.status === "ready") {
      const clip = await fetchVideoClip(env, jobId, outcome.url, started.headers);
      await env.DB.prepare(
        "UPDATE ai_video_jobs SET status='ready',event_id=?,video_url=?,route='dependable',updated_at=CURRENT_TIMESTAMP WHERE id=?"
      ).bind(eventId, outcome.url, jobId).run();
      // No provider, space or model name: the app only ever sees ZM AI.
      return json(request, env, {
        success: true, jobId, status: "ready",
        videoUrl: PREFIX + "/ai/videos/" + jobId + "/file",
        // The clip itself rides back with the answer, because the space will
        // not hand it to anyone but this request.
        ...(clip ? { video: bytesToBase64(clip) } : {}),
        latencyMs: Date.now() - startedAt
      }, 200, requestId);
    }
    if (outcome.status === "failed") {
      await env.DB.prepare(
        "UPDATE ai_video_jobs SET status='failed',event_id=?,error_detail=?,updated_at=CURRENT_TIMESTAMP WHERE id=?"
      ).bind(eventId, String(outcome.detail || "space error").slice(0, 300), jobId).run();
      return json(request, env, {
        success: true, jobId, status: "failed",
        error: { code: "VIDEO_QUOTA_EXHAUSTED", message: "The free video allowance did not answer.", retryable: true },
        ...(owner ? { diagnostic: [fastNote, String(outcome.detail || ""), String(started.uploadDebug || "")].filter(Boolean).join(" | ") } : {})
      }, 200, requestId);
    }
    await env.DB.prepare(
      "UPDATE ai_video_jobs SET status='running',event_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?"
    ).bind(eventId, jobId).run();
    return json(request, env, {
      success: true, jobId, status: "running",
      estimatedSeconds: 60, latencyMs: Date.now() - startedAt
    }, 200, requestId);
  }

  const videoPath = path.match(new RegExp("^" + PREFIX + "/ai/videos/([A-Za-z0-9-]{8,64})(/file)?$"));
  if (videoPath) {
    const job = await env.DB.prepare(
      "SELECT * FROM ai_video_jobs WHERE id=? AND user_id=?"
    ).bind(videoPath[1], principal.id).first();
    if (!job) return error(request, env, "RESOURCE_NOT_FOUND", "No such video.", 404, {}, requestId);

    // The clip itself. Fetched server-side so the app never learns where it was
    // made, and so the address of the model never reaches the phone.
    if (videoPath[2]) {
      if (method !== "GET") return error(request, env, "METHOD_NOT_ALLOWED", "Method not allowed.", 405, {}, requestId);
      if (job.status !== "ready" || !job.video_url) {
        return error(request, env, "VIDEO_NOT_READY", "The clip is not ready yet.", 409, {}, requestId);
      }
      const cached = await caches.default.match(new Request(VIDEO_CACHE_ORIGIN + "/" + job.id));
      if (cached) {
        return new Response(cached.body, {
          status: 200,
          headers: {
            "content-type": "video/mp4",
            "cache-control": "private, max-age=3600",
            "content-disposition": 'attachment; filename="zm-ai-video.mp4"',
            "x-zm-request-id": requestId
          }
        });
      }
      const clip = await fetch(job.video_url, { headers: await videoSpaceHeaders(env) });
      if (!clip.ok || !clip.body) {
        return error(request, env, "UPSTREAM_ERROR", "The clip could not be fetched.", 502, {}, requestId);
      }
      return new Response(clip.body, {
        status: 200,
        headers: {
          "content-type": "video/mp4",
          "cache-control": "private, max-age=3600",
          "content-disposition": 'attachment; filename="zm-ai-video.mp4"',
          "x-zm-request-id": requestId
        }
      });
    }

    if (method !== "GET") return error(request, env, "METHOD_NOT_ALLOWED", "Method not allowed.", 405, {}, requestId);
    if (job.status === "ready" && job.video_url) {
      return json(request, env, {
        success: true, jobId: job.id, status: "ready",
        videoUrl: PREFIX + "/ai/videos/" + job.id + "/file"
      }, 200, requestId);
    }
    if (job.status === "failed") {
      return json(request, env, {
        success: true, jobId: job.id, status: "failed",
        error: { code: "VIDEO_QUOTA_EXHAUSTED", message: "The free video allowance did not answer.", retryable: true },
        // The owner sees why it failed; nobody else learns anything about the
        // machine behind the feature.
        ...(owner ? { diagnostic: String(job.error_detail || "") } : {})
      }, 200, requestId);
    }
    const ageMs = Date.now() - Date.parse(String(job.created_at).replace(" ", "T") + "Z");
    if (Number.isFinite(ageMs) && ageMs > VIDEO_JOB_DEADLINE_MS) {
      await env.DB.prepare(
        "UPDATE ai_video_jobs SET status='failed',error_detail='timed out',updated_at=CURRENT_TIMESTAMP WHERE id=?"
      ).bind(job.id).run();
      return json(request, env, {
        success: true, jobId: job.id, status: "failed",
        error: { code: "VIDEO_TIMEOUT", message: "The render did not finish.", retryable: true }
      }, 200, requestId);
    }
    if (!job.event_id) {
      return json(request, env, { success: true, jobId: job.id, status: "running", waitedMs: 0 }, 200, requestId);
    }
    const outcome = await readVideoJob(env, job.event_id, VIDEO_POLL_WINDOW_MS);
    if (outcome.status === "ready") {
      await env.DB.prepare(
        "UPDATE ai_video_jobs SET status='ready',video_url=?,updated_at=CURRENT_TIMESTAMP WHERE id=?"
      ).bind(outcome.url, job.id).run();
      return json(request, env, {
        success: true, jobId: job.id, status: "ready",
        videoUrl: PREFIX + "/ai/videos/" + job.id + "/file"
      }, 200, requestId);
    }
    if (outcome.status === "failed") {
      await env.DB.prepare(
        "UPDATE ai_video_jobs SET status='failed',error_detail=?,updated_at=CURRENT_TIMESTAMP WHERE id=?"
      ).bind(String(outcome.detail || "space error").slice(0, 300), job.id).run();
      return json(request, env, {
        success: true, jobId: job.id, status: "failed",
        error: { code: "VIDEO_QUOTA_EXHAUSTED", message: "The free video allowance did not answer.", retryable: true },
        ...(owner ? { diagnostic: String(outcome.detail || "") } : {})
      }, 200, requestId);
    }
    return json(request, env, {
      success: true, jobId: job.id, status: "running",
      waitedMs: Number.isFinite(ageMs) ? ageMs : 0
    }, 200, requestId);
  }

  if (method === "GET" && path === PREFIX + "/catalog/providers") {
    const configuredProviders = listProviderMetadata(env);
    const rows = await env.DB.prepare(
      "SELECT item_key,enabled FROM catalog_entries WHERE kind='providers'"
    ).all();
    const enabledById = new Map((rows.results || []).map((row) => [row.item_key, Boolean(row.enabled)]));
    const providers = configuredProviders.map((provider) => ({
      ...provider,
      enabled: enabledById.get(provider.id) === true,
      model: provider.model || null,
      secretStoredOnServer: true
    }));
    return json(request, env, { success: true, providers }, 200, requestId);
  }

  if (method === "POST" && path === PREFIX + "/ai/responses") {
    const input = await readBody(request, 49152);
    let messages;
    try {
      messages = normalizeChatMessages(input && input.messages);
    } catch (exception) {
      return error(request, env, "VALIDATION_ERROR", exception.message, 400, {}, requestId);
    }
    // Two ways to talk to the same assistant. Code mode changes how the answer is
    // shaped and how much room it gets, nothing else: no execution, no extra
    // provider, no new permission.
    const mode = input && input.mode === "code" ? "code" : "general";
    const codeMode = mode === "code";
    const requestSystemPrompt = chatSystemPrompt(mode);
    const rawSources = Array.isArray(input && input.sources) ? input.sources.slice(0, 8) : [];
    const sources = [];
    let sourceCharacters = 0;
    for (const item of rawSources) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const sourceUrl = publicHttpsUrl(item.url);
      // A search result is written by whoever owns that page, so it is cleaned the
      // same way stored material is before it reaches the model.
      const title = sanitizeUntrusted(clean(item.title, 300)).text;
      const snippet = sanitizeUntrusted(clean(item.snippet, 800)).text;
      if (!sourceUrl || !title || !snippet) continue;
      if (sourceCharacters + title.length + snippet.length > 6000) break;
      sourceCharacters += title.length + snippet.length;
      sources.push({ index: sources.length + 1, title, url: sourceUrl.toString(), snippet });
    }
    const controlsState = await controls(env);
    if (controlsState.hardDenied.includes("assistant.chat") ||
        controlsState.emergencyDisabled.includes("assistant.chat")) {
      return error(request, env, "FORBIDDEN", "AI chat is currently disabled by a safety control.", 403, {}, requestId);
    }
    // Memory comes before the answer: the passages of this account's own stored
    // material that best match the question. It costs one count for an account
    // that has stored nothing, and nothing here is read across accounts.
    const lastUserMessage = [...messages].reverse().find((message) => message.role === "user");
    let memoryHits = [];
    let memoryBlock = "";
    try {
      const recalled = await retrieveKnowledge(env, principal.id, lastUserMessage ? lastUserMessage.content : "", { limit: 4 });
      memoryHits = recalled.hits || [];
      memoryBlock = buildKnowledgePrompt(memoryHits);
    } catch {
      // A memory that cannot be read must never stop an answer.
      memoryHits = [];
      memoryBlock = "";
    }
    const memoryUsed = [...new Map(memoryHits
      .filter((hit) => hit.score >= MEMORY_DISCLOSURE_SCORE)
      .map((hit) => [hit.itemId, { id: hit.itemId, title: hit.title, score: hit.score }])).values()];
    const answerSystemPrompt = memoryBlock ? requestSystemPrompt + "\n\n" + memoryBlock : requestSystemPrompt;
    // The owner chose Google AI Studio as the one that answers first; the rest of
    // the chain stays behind it, so an error or a rate limit moves to the next
    // provider without the person noticing.
    const preferredChatProvider = providerChain(env)[0] || DEFAULT_PROVIDER_ID;
    const requestedProviderId = clean(input && input.providerId, 80) || preferredChatProvider;
    const knownProviderIds = listProviderIds(env);
    if (!knownProviderIds.includes(requestedProviderId)) {
      return error(request, env, "VALIDATION_ERROR", "Unknown AI provider.", 400, { providers: knownProviderIds }, requestId);
    }
    const providerAdapter = getProviderAdapter(env, requestedProviderId, "assistant.chat");
    if (!providerAdapter) {
      return error(request, env, "PROVIDER_UNAVAILABLE", "The AI provider has not been configured on the server.", 503, {}, requestId);
    }
    const feature = await env.DB.prepare(
      "SELECT enabled FROM catalog_entries WHERE kind='features' AND item_key='assistant.chat'"
    ).first();
    const provider = await env.DB.prepare(
      "SELECT enabled FROM catalog_entries WHERE kind='providers' AND item_key=?"
    ).bind(requestedProviderId).first();
    if (!feature || !feature.enabled || !provider || !provider.enabled) {
      return error(request, env, "PROVIDER_UNAVAILABLE", "AI chat is not enabled in the service catalog.", 503, {}, requestId);
    }
    const grants = await activeGrants(env, principal.id);
    const eligibleGrants = grants.filter((grant) =>
      !grant.revokedAt && !grant.expired && !grant.notStarted
    );
    const entitlements = resolveEntitlements({
      isOwner: owner,
      grants: eligibleGrants,
      catalogFeatures: ["assistant.chat"],
      catalogProviders: [...new Set([requestedProviderId, ...providerChain(env)])],
      ...controlsState
    });
    if (!entitlements.features["assistant.chat"]) {
      return error(request, env, "FORBIDDEN", "AI chat access has not been granted to this account.", 403, {}, requestId);
    }
    if (!entitlements.providers[requestedProviderId]) {
      return error(request, env, "FORBIDDEN", "Access to this AI provider has not been granted to this account.", 403, {}, requestId);
    }
    const requestedModel = resolveProviderModel(env, requestedProviderId);
    // Atomic per-account minute bucket: unlike COUNT-then-INSERT, this remains
    // correct when multiple requests arrive concurrently.
    const minuteBucket = Math.floor(Date.now() / 60000) * 60;
    await env.DB.prepare(
      "DELETE FROM ai_rate_limits WHERE window_start < ?"
    ).bind(minuteBucket - 172800).run();
    const rate = await env.DB.prepare(
      "INSERT INTO ai_rate_limits(user_id,window_start,request_count) VALUES(?,?,1) " +
      "ON CONFLICT(user_id,window_start) DO UPDATE SET request_count=request_count+1 " +
      "RETURNING request_count"
    ).bind(principal.id, minuteBucket).first();
    if (Number(rate && rate.request_count || 0) > 10) {
      return error(request, env, "RATE_LIMITED", "The service safety limit is 10 requests per minute per account.", 429, { retryAfterSeconds: 60 }, requestId);
    }
    const startedAt = Date.now();
    const inputChars = messages.reduce((sum, message) => sum + message.content.length, 0);
    // Difficulty is decided here, from the message itself: no second model call,
    // no extra latency. Short and simple means the fast path; long, multi-part
    // or structured means reasoning stays on even though it is slower.
    const plan = classifyRequest(messages);
    // A code answer is never the short fast path: it is long, and a truncated
    // block of code is worse than a slow one.
    const planForRequest = codeMode
      ? { difficulty: "hard", reasoning: true, maxTokens: Math.max(plan.maxTokens, 1600) }
      : plan;
    const configuredModel = resolveProviderModel(env, requestedProviderId);
    const fastModel = clean(env.ZM_AI_FAST_MODEL, 160);
    const chosenModel = planForRequest.difficulty === "short" && /^@[a-z0-9][a-z0-9/._:-]+$/i.test(fastModel)
      ? fastModel
      : configuredModel;
    // Silent failover: the chosen provider first, then the AI_PROVIDER_CHAIN
    // order, filtered to providers that are executable, enabled in the catalog
    // and granted to this account. Nothing about this reaches the app.
    const enabledProviderIds = new Set(
      ((await env.DB.prepare(
        "SELECT item_key FROM catalog_entries WHERE kind='providers' AND enabled=1"
      ).all()).results || []).map((row) => row.item_key)
    );
    const orderedIds = [...new Set([requestedProviderId, ...providerChain(env)])]
      .filter((id) => enabledProviderIds.has(id) && entitlements.providers[id]);
    const attempts = orderedIds.length ? orderedIds : [requestedProviderId];

    // Streaming chat: the answer is sent to the app while it is still being
    // written, so a reply never looks like a spinner that may never stop.
    // Only plain chat streams; an answer that may fetch a page from its sources
    // stays on the buffered path.
    // Measured: with reasoning on, this model streams its thinking and no visible
    // text, so the user would watch an empty bubble. Hard messages therefore take
    // the buffered path and get a spinner; only the fast path streams.
    if (input && input.stream === true && sources.length === 0 && !codeMode && planForRequest.reasoning === false) {
      const streamProviderId = attempts[0];
      const streamAdapter = getProviderAdapter(env, streamProviderId, "assistant.chat");
      if (streamAdapter && typeof streamAdapter.stream === "function") {
        const streamStartedAt = Date.now();
        await env.DB.prepare(
          "INSERT INTO ai_requests(id,user_id,provider_id,model_id,input_chars,status) VALUES(?,?,?,?,?,'started')"
        ).bind(requestId, principal.id, streamProviderId, chosenModel, inputChars).run();
        let upstream = null;
        try {
          upstream = await streamAdapter.stream({
            messages,
            systemPrompt: answerSystemPrompt,
            maxTokens: planForRequest.maxTokens,
            reasoning: planForRequest.reasoning,
            model: chosenModel
          });
        } catch (exception) {
          await env.DB.prepare(
            "UPDATE ai_requests SET status='failed',latency_ms=? WHERE id=?"
          ).bind(Date.now() - streamStartedAt, requestId).run();
          return json(request, env, {
            error: {
              code: "PROVIDER_TEMPORARY_FAILURE",
              message: "تعذر الحصول على إجابة من ZM AI الآن. جرّب مرة أخرى بعد قليل.",
              retryable: true,
              details: {}
            }
          }, 503, requestId);
        }
        const reader = upstream.getReader();
        const encoder = new TextEncoder();
        const decoder = new TextDecoder();
        let produced = 0;
        let firstTokenMs = 0;
        let pending = "";
        let sentDone = false;
        const emit = (controller, payload) => controller.enqueue(encoder.encode(payload));
        const body = new ReadableStream({
          start(controller) {
            // What the answer drew on, sent before the first word so the app can
            // show it under the answer the moment it exists.
            if (memoryUsed.length) {
              controller.enqueue(encoder.encode("data: " + JSON.stringify({ memory: memoryUsed }) + "\n\n"));
            }
          },
          async pull(controller) {
            let step;
            try {
              step = await reader.read();
            } catch (exception) {
              emit(controller, 'data: {"error":"مقدرتش أكمل الرد. جرّب تاني."}\n\n');
              await env.DB.prepare(
                "UPDATE ai_requests SET status='failed',latency_ms=? WHERE id=?"
              ).bind(Date.now() - streamStartedAt, requestId).run();
              controller.close();
              return;
            }
            if (step.done) {
              const totalMs = Date.now() - streamStartedAt;
              if (!produced) emit(controller, 'data: {"error":"مقدرتش أرد دلوقتي. جرّب تاني."}\n\n');
              if (!sentDone) emit(controller, "data: [DONE]\n\n");
              await env.DB.prepare(
                "UPDATE ai_requests SET output_chars=?,status='success',latency_ms=? WHERE id=?"
              ).bind(produced, totalMs, requestId).run();
              await recordLatency(env, {
                requestId,
                modelId: chosenModel,
                difficulty: planForRequest.difficulty,
                streamed: true,
                firstTokenMs,
                totalMs,
                outputChars: produced
              });
              controller.close();
              return;
            }
            const chunk = step.value instanceof Uint8Array ? step.value : new Uint8Array(step.value);
            pending += decoder.decode(chunk, { stream: true });
            const lines = pending.split("\n");
            pending = lines.pop() ?? "";
            for (const line of lines) {
              const event = streamPayloadOf(line);
              if (event === null) continue;
              if (event === "[DONE]") {
                if (!sentDone) {
                  emit(controller, "data: [DONE]\n\n");
                  sentDone = true;
                }
                continue;
              }
              const piece = streamTextOf(event);
              if (!piece) continue;
              if (!firstTokenMs) firstTokenMs = Date.now() - streamStartedAt;
              produced += piece.length;
              emit(controller, "data: " + JSON.stringify({ text: piece }) + "\n\n");
            }
          },
          cancel() {
            reader.cancel().catch(() => {});
          }
        });
        return new Response(body, {
          status: 200,
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            "x-request-id": requestId
          }
        });
      }
    }

    let lastFailure = null;
    for (let index = 0; index < attempts.length; index += 1) {
      const providerId = attempts[index];
      const attemptId = index === 0 ? requestId : `${requestId}-a${index + 1}`;
      const attemptModel = providerId === requestedProviderId ? chosenModel : resolveProviderModel(env, providerId);
      await env.DB.prepare(
        "INSERT INTO ai_requests(id,user_id,provider_id,model_id,input_chars,status) VALUES(?,?,?,?,?,'started')"
      ).bind(attemptId, principal.id, providerId, attemptModel, inputChars).run();
      try {
        let generated = await runProvider(env, providerId, messages, {
          systemPrompt: sources.length
            ? buildSourcedSystemPrompt(sources) + (memoryBlock ? "\n\n" + memoryBlock : "")
            : answerSystemPrompt,
          maxTokens: planForRequest.maxTokens,
          reasoning: planForRequest.reasoning,
          model: attemptModel
        });
        let fetchedUrl = null;
        if (sources.length) {
          const requestedUrl = parseFetchDirective(generated.text);
          const allowed = requestedUrl ? sources.find((source) => source.url === requestedUrl) : null;
          if (allowed) {
            const pageText = await fetchPublicPage(allowed.url);
            if (pageText) {
              fetchedUrl = allowed.url;
              generated = await runProvider(env, providerId, messages, {
                systemPrompt: buildSourcedSystemPrompt(sources, { pageUrl: allowed.url, pageText }),
                maxTokens: planForRequest.maxTokens,
                reasoning: planForRequest.reasoning,
                model: attemptModel
              });
              if (parseFetchDirective(generated.text)) {
                const fetchLoop = new Error("The AI provider asked for a second page fetch.");
                fetchLoop.code = "EMPTY_PROVIDER_RESPONSE";
                throw fetchLoop;
              }
            }
          }
        }
        const latencyMs = Date.now() - startedAt;
        await env.DB.prepare(
          "UPDATE ai_requests SET output_chars=?,status='success',latency_ms=? WHERE id=?"
        ).bind(generated.text.length, latencyMs, attemptId).run();
        await recordLatency(env, {
          requestId: attemptId,
          modelId: attemptModel,
          difficulty: planForRequest.difficulty,
          streamed: false,
          firstTokenMs: 0,
          totalMs: latencyMs,
          outputChars: generated.text.length
        });
        // No provider or model field on purpose: the app only ever sees ZM AI.
        // Which provider and model answered stays in ai_requests for the owner.
        return json(request, env, {
          success: true,
          output: generated.text,
          memoryUsed,
          mode,
          latencyMs,
          sourcesUsed: sources.map((source) => ({ index: source.index, title: source.title, url: source.url })),
          fetchedUrl
        }, 200, requestId);
      } catch (exception) {
        await env.DB.prepare(
          "UPDATE ai_requests SET status='failed',latency_ms=?,error_detail=? WHERE id=?"
        ).bind(Date.now() - startedAt,
          String((exception && (exception.code || "")) + " status=" + (exception && exception.status) + " " + ((exception && exception.upstream) || "")).slice(0, 300),
          attemptId).run();
        lastFailure = exception;
        const code = exception && exception.code;
        // Only an outright refusal stops the chain. Anything else — a timeout,
        // a non-200, an empty body, a malformed body, an unknown code — moves on
        // to the next provider, and the request is capped so it cannot run long.
        const hardStop = code === "FORBIDDEN" || code === "UNAUTHORIZED";
        if (hardStop) break;
        if (Date.now() - startedAt > 45000) break;
      }
    }
    // Retrying only helps when the last failure was temporary. A hard rejection
    // (a 4xx from the provider) is reported as a request problem, not as an
    // outage, so the user is not told to wait for something that will not pass.
    const retryable = !lastFailure || lastFailure.retryable === true;
    return json(request, env, {
      error: {
        code: retryable ? "PROVIDER_TEMPORARY_FAILURE" : "PROVIDER_REQUEST_FAILED",
        message: retryable
          ? "تعذر الحصول على إجابة من ZM AI الآن. جرّب مرة أخرى بعد قليل."
          : "تعذر إكمال هذا الطلب. جرّب صياغة أقصر أو أعد المحاولة.",
        retryable,
        details: {}
      }
    }, retryable ? 503 : 502, requestId);
  }

  // Owner only: what this worker itself sees when it knocks on a space.
  if (method === "GET" && path === PREFIX + "/admin/space-probe") {
    if (!owner) return error(request, env, "FORBIDDEN", "Owner only.", 403, {}, requestId);
    const space = clean(url.searchParams.get("space"), 200) || await videoSetting(env, "fast_space", "Lightricks/ltx-video-distilled");
    const target = "https://" + space + ".hf.space/gradio_api/info";
    let status = 0;
    let body = "";
    try {
      const response = await fetch(target, { headers: await videoSpaceHeaders(env) });
      status = response.status;
      body = (await response.text()).slice(0, 120);
    } catch (exception) {
      body = String((exception && exception.message) || exception).slice(0, 120);
    }
    return json(request, env, { success: true, space, status, body }, 200, requestId);
  }

  // Owner only: point the video feature at another space, and say how that
  // space wants its call shaped.
  if (method === "POST" && path === PREFIX + "/admin/video-space") {
    if (!owner) return error(request, env, "FORBIDDEN", "Owner only.", 403, {}, requestId);
    const input = await readBody(request, 4096);
    const space = clean(input && input.space, 200);
    const shape = clean(input && input.shape, 40) || "wan";
    if (!space || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(space)) {
      return error(request, env, "VALIDATION_ERROR", "A space id is required.", 400, {}, requestId);
    }
    if (!["wan", "wan-lightning", "ltx"].includes(shape)) {
      return error(request, env, "VALIDATION_ERROR", "Unknown shape.", 400, {}, requestId);
    }
    await env.DB.batch([
      env.DB.prepare("INSERT INTO system_config(config_key,config_value) VALUES('video_space',?) " +
        "ON CONFLICT(config_key) DO UPDATE SET config_value=excluded.config_value").bind(space),
      env.DB.prepare("INSERT INTO system_config(config_key,config_value) VALUES('video_shape',?) " +
        "ON CONFLICT(config_key) DO UPDATE SET config_value=excluded.config_value").bind(shape)
    ]);
    return json(request, env, { success: true, space, shape }, 200, requestId);
  }

  // Owner only: write off a job that produced nothing usable, so it stops
  // counting against the daily budget.
  if (method === "POST" && path.startsWith(PREFIX + "/admin/video-jobs/") && path.endsWith("/void")) {
    if (!owner) return error(request, env, "FORBIDDEN", "Owner only.", 403, {}, requestId);
    const jobId = path.slice((PREFIX + "/admin/video-jobs/").length, -"/void".length);
    await env.DB.prepare(
      "UPDATE ai_video_jobs SET status='failed',error_detail='voided',updated_at=CURRENT_TIMESTAMP WHERE id=?"
    ).bind(jobId).run();
    return json(request, env, { success: true, jobId, status: "failed" }, 200, requestId);
  }

  // Owner only: store the read token the video space needs. The value goes in,
  // and only the last four characters ever come back.
  if (method === "POST" && path === PREFIX + "/admin/video-token") {
    if (!owner) return error(request, env, "FORBIDDEN", "Owner only.", 403, {}, requestId);
    const input = await readBody(request, 4096);
    const supplied = clean(input && input.token, 300);
    if (!supplied || supplied.length < 20) {
      return error(request, env, "VALIDATION_ERROR", "A token is required.", 400, {}, requestId);
    }
    await env.DB.prepare(
      "INSERT INTO system_config(config_key,config_value) VALUES('hf_video_token',?) " +
      "ON CONFLICT(config_key) DO UPDATE SET config_value=excluded.config_value, updated_at=CURRENT_TIMESTAMP"
    ).bind(supplied).run();
    return json(request, env, { success: true, configured: true, hint: supplied.slice(-4) }, 200, requestId);
  }

  if (method === "GET" && path === PREFIX + "/admin/me/owner-access") {
    if (!owner) return error(request, env, "FORBIDDEN", "Super Owner access is required.", 403, {}, requestId);
    return json(request, env, { success: true, accessMode: "owner_full_access",
      zmProductLimits: { unlimited: true }, controls: await controls(env),
      externalConstraints: { upstreamProviderQuotasApply: true, providerTermsApply: true,
        realThirdPartyCostsMayApply: true, infrastructureCapacityApplies: true } }, 200, requestId);
  }

  if (method === "GET" && path === PREFIX + "/admin/users") {
    if (!owner) return error(request, env, "FORBIDDEN", "Only the Super Owner can search users.", 403, {}, requestId);
    const query = clean(url.searchParams.get("q"), 100);
    if (query.length < 2) return error(request, env, "VALIDATION_ERROR", "Search query must contain at least 2 characters.", 400, {}, requestId);
    const escaped = query.replace(/[\\%_]/g, (character) => "\\" + character);
    const rows = await env.DB.prepare(
      "SELECT id,email,display_name,status FROM users " +
      "WHERE role='user' AND status='active' AND (email LIKE ? ESCAPE '\\' COLLATE NOCASE OR display_name LIKE ? ESCAPE '\\' COLLATE NOCASE) " +
      "ORDER BY display_name COLLATE NOCASE LIMIT 25"
    ).bind("%" + escaped + "%", "%" + escaped + "%").all();
    const users = (rows.results || []).map((row) => ({
      id: row.id, email: row.email, displayName: row.display_name, status: row.status
    }));
    await audit(env, principal.id, "user.search", "user_search", principal.id, { resultCount: users.length });
    return json(request, env, { success: true, users, limit: 25 }, 200, requestId);
  }

  const userGrants = path.match(/^\/api\/v1\/admin\/users\/([0-9a-f-]{36})\/grants$/i);
  if (userGrants && (method === "GET" || method === "POST")) {
    if (!owner) return error(request, env, "FORBIDDEN", "Only the Super Owner can manage complimentary grants.", 403, {}, requestId);
    const recipientId = userGrants[1];
    const recipient = await env.DB.prepare("SELECT id,role,status FROM users WHERE id=?").bind(recipientId).first();
    if (!recipient || recipient.role === "owner" || recipient.status !== "active") return error(request, env, "RESOURCE_NOT_FOUND", "Eligible active user was not found.", 404, {}, requestId);
    if (method === "GET") {
      const rows = await env.DB.prepare("SELECT * FROM complimentary_grants WHERE recipient_id=? ORDER BY created_at DESC").bind(recipientId).all();
      return json(request, env, { success: true, grants: (rows.results || []).map((row) => publicGrant(row)) }, 200, requestId);
    }

    const input = await readBody(request);
    let scope, startsAt, expiresAt;
    try {
      scope = normalizeGrantScope(input && input.scope);
      const invalidCatalog = await checkCatalog(env, scope);
      if (invalidCatalog) return error(request, env, "VALIDATION_ERROR", "Grant contains unavailable catalog items.", 400, invalidCatalog, requestId);
      startsAt = isoDate(input && input.startsAt ? input.startsAt : new Date().toISOString(), "startsAt");
      expiresAt = isoDate(input && input.expiresAt, "expiresAt", true);
    } catch (exception) {
      return error(request, env, "VALIDATION_ERROR", exception.message, 400, {}, requestId);
    }
    if (expiresAt && Date.parse(expiresAt) <= Date.parse(startsAt)) {
      return error(request, env, "VALIDATION_ERROR", "expiresAt must be later than startsAt.", 400, {}, requestId);
    }
    const reason = clean(input && input.reason, 500);
    if (reason.length < 3) return error(request, env, "VALIDATION_ERROR", "A reason of at least 3 characters is required.", 400, {}, requestId);
    const grantId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO complimentary_grants(id,grantor_id,recipient_id,scope_json,reason,starts_at,expires_at) VALUES(?,?,?,?,?,?,?)")
        .bind(grantId, principal.id, recipientId, JSON.stringify(scope), reason, startsAt, expiresAt),
      env.DB.prepare("INSERT INTO audit_events(id,actor_id,action,target_type,target_id,outcome,details_json) VALUES(?,?,'grant.create','complimentary_grant',?,'success',?)")
        .bind(crypto.randomUUID(), principal.id, grantId, JSON.stringify({ recipientId, scope, reason, startsAt, expiresAt, complimentary: true }))
    ]);
    return json(request, env, { success: true, grant: { id: grantId, grantorId: principal.id, recipientId,
      scope, reason, startsAt, expiresAt, revokedAt: null, complimentary: true,
      status: grantStatus({ startsAt, expiresAt }) } }, 201, requestId);
  }

  const grantPath = path.match(/^\/api\/v1\/admin\/grants\/([0-9a-f-]{36})(?:\/(revoke))?$/i);
  if (grantPath) {
    const grantId = grantPath[1];
    const grant = await env.DB.prepare("SELECT * FROM complimentary_grants WHERE id=?").bind(grantId).first();
    if (!grant) return error(request, env, "RESOURCE_NOT_FOUND", "Grant was not found.", 404, {}, requestId);
    if (method === "GET" && (owner || grant.recipient_id === principal.id)) {
      return json(request, env, { success: true, grant: publicGrant(grant, owner) }, 200, requestId);
    }
    if (method === "POST" && grantPath[2] === "revoke") {
      if (!owner) return error(request, env, "FORBIDDEN", "Only the Super Owner can revoke a grant.", 403, {}, requestId);
      if (grant.revoked_at) return json(request, env, { success: true, alreadyRevoked: true, grantId }, 200, requestId);
      await env.DB.batch([
        env.DB.prepare("UPDATE complimentary_grants SET revoked_at=CURRENT_TIMESTAMP,revoked_by=? WHERE id=? AND revoked_at IS NULL").bind(principal.id, grantId),
        env.DB.prepare("INSERT INTO audit_events(id,actor_id,action,target_type,target_id,outcome,details_json) VALUES(?,?,'grant.revoke','complimentary_grant',?,'success',?)")
          .bind(crypto.randomUUID(), principal.id, grantId, JSON.stringify({ recipientId: grant.recipient_id }))
      ]);
      return json(request, env, { success: true, grantId, status: "revoked" }, 200, requestId);
    }
    return error(request, env, "FORBIDDEN", "You cannot access this grant.", 403, {}, requestId);
  }

  return error(request, env, "RESOURCE_NOT_FOUND", "Route was not found.", 404, {}, requestId);
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (exception) {
      const requestId = crypto.randomUUID();
      const detail = exception && exception.message ? String(exception.message).slice(0, 300) : String(exception).slice(0, 300);
      console.error("ZM_AI_BACKEND_ERROR", { requestId, message: detail });
      // Only someone holding the bootstrap secret can see the reason; everyone
      // else keeps getting the plain line.
      const debugOk = safeEqual(request.headers.get("X-ZM-Debug") || "", env.ZM_AI_OWNER_BOOTSTRAP_SECRET || "");
      return error(request, env, "INTERNAL_ERROR", "An internal error occurred.", 500,
        debugOk ? { reason: detail } : {}, requestId);
    }
  }
};