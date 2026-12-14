import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import worker from "../zm-control-room/backend/worker.js";

globalThis.crypto ??= webcrypto;

const schema = readFileSync(new URL("../zm-control-room/backend/schema.sql", import.meta.url), "utf8");
const bootstrapSecret = "test-only-secret-with-at-least-32-characters";
const encoder = new TextEncoder();

function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
async function tokenHash(token) {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(token))));
}
function makeDb() {
  const raw = new (globalThis.DatabaseSync || requireDatabaseSync())(":memory:");
  raw.exec(schema);
  const statement = (sql, values = []) => ({
    bind(...boundValues) { return statement(sql, boundValues); },
    first: async () => raw.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...values) }),
    run: async () => {
      const result = raw.prepare(sql).run(...values);
      return { meta: { changes: Number(result.changes) } };
    }
  });
  const db = {
    prepare(sql) { return statement(sql); },
    async batch(statements) {
      raw.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) {
          const result = await statement.run();
          results.push(result);
        }
        raw.exec("COMMIT");
        return results;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
    raw
  };
  return db;
}
function requireDatabaseSync() {
  // Loaded dynamically so the test gives a clear runtime error on unsupported Node versions.
  return DatabaseSync;
}
import { DatabaseSync } from "node:sqlite";

test("CORS preflight permits the methods used by cloud conversation sync", async () => {
  const db = makeDb(), env = makeEnv(db);
  const response = await worker.fetch(new Request("https://api.example.test/api/v1/me/conversations/00000000-0000-4000-8000-000000000000", {
    method: "OPTIONS",
    headers: {
      Origin: "https://app.example.test",
      "Access-Control-Request-Method": "PUT",
      "Access-Control-Request-Headers": "authorization,content-type"
    }
  }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://app.example.test");
  const methods = response.headers.get("access-control-allow-methods") || "";
  assert.ok(methods.split(",").map((method) => method.trim()).includes("PUT"));
  assert.ok(methods.split(",").map((method) => method.trim()).includes("DELETE"));
});

function makeEnv(DB) {
  return { DB, ZM_AI_OWNER_BOOTSTRAP_SECRET: bootstrapSecret, ALLOWED_ORIGINS: "https://app.example.test" };
}
async function call(env, path, { method = "GET", token, secret, body, origin } = {}) {
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  if (secret) headers["X-ZM-Bootstrap-Secret"] = secret;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (origin) headers.Origin = origin;
  const response = await worker.fetch(new Request("https://api.example.test/api/v1" + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  }), env);
  return { response, data: await response.json() };
}
async function createOwner(env) {
  const result = await call(env, "/bootstrap/owner", {
    method: "POST", secret: bootstrapSecret,
    body: { email: "owner@example.test", displayName: "ZM Owner", password: "a-very-long-test-password" }
  });
  assert.equal(result.response.status, 201);
  return result.data.accessToken;
}
async function createMember(db, email = "member@example.test") {
  const id = crypto.randomUUID();
  const token = "member-token-for-integration-test-" + id;
  const hash = await tokenHash(token);
  db.raw.prepare("INSERT INTO users(id,email,display_name,password_hash,role,status) VALUES(?,?,?,?, 'user','active')")
    .run(id, email, "Test Member", "unused");
  db.raw.prepare("INSERT INTO sessions(id,user_id,token_hash,expires_at) VALUES(?,?,?,datetime('now','+1 day'))")
    .run(crypto.randomUUID(), id, hash);
  return { id, token };
}
function grantAiAccess(db, grantorId, recipientId) {
  const scope = {
    allFeatures: false,
    features: ["assistant.chat"],
    providers: ["cloudflare-workers-ai"],
    connectors: [],
    agents: []
  };
  db.raw.prepare(
    "INSERT INTO complimentary_grants(id,grantor_id,recipient_id,scope_json,reason,starts_at) VALUES(?,?,?,?,?,?)"
  ).run(crypto.randomUUID(), grantorId, recipientId, JSON.stringify(scope),
    "Approved AI gateway integration test", new Date().toISOString());
}


test("Firebase sign-in accepts only verified signed tokens and creates standard users", async () => {
  const db = makeDb(), env = makeEnv(db);
  env.ZM_AI_FIREBASE_PROJECT_ID = "zm-ai-test-project";
  const keys = await crypto.subtle.generateKey({
    name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]), hash: "SHA-256"
  }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  jwk.kid = "test-firebase-kid";
  jwk.alg = "RS256";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }), {
    status: 200, headers: { "content-type": "application/json", "cache-control": "public, max-age=3600" }
  });
  const makeIdToken = async (overrides = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const header = base64url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "test-firebase-kid" })));
    const claims = {
      aud: "zm-ai-test-project",
      iss: "https://securetoken.google.com/zm-ai-test-project",
      sub: "firebase-uid-test-001",
      email: "verified.user@example.test",
      email_verified: true,
      iat: now,
      auth_time: now,
      exp: now + 3600,
      name: "Verified User",
      firebase: { sign_in_provider: "google.com" },
      ...overrides
    };
    const payload = base64url(encoder.encode(JSON.stringify(claims)));
    const signingInput = header + "." + payload;
    const signature = new Uint8Array(await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5", keys.privateKey, encoder.encode(signingInput)
    ));
    return signingInput + "." + base64url(signature);
  };
  try {
    const unverified = await call(env, "/auth/firebase", {
      method: "POST", body: { idToken: await makeIdToken({ email_verified: false }) }
    });
    assert.equal(unverified.response.status, 401);

    const wrongAudience = await call(env, "/auth/firebase", {
      method: "POST", body: { idToken: await makeIdToken({ aud: "another-project" }) }
    });
    assert.equal(wrongAudience.response.status, 401);

    const signedIn = await call(env, "/auth/firebase", {
      method: "POST", body: { idToken: await makeIdToken() }
    });
    assert.equal(signedIn.response.status, 200);
    assert.equal(signedIn.data.user.email, "verified.user@example.test");
    assert.equal(signedIn.data.user.accessMode, "standard");
    assert.ok(signedIn.data.accessToken);

    const member = db.raw.prepare("SELECT id,role FROM users WHERE email=?").get("verified.user@example.test");
    assert.equal(member.role, "user");
    const identity = db.raw.prepare("SELECT provider_uid,email_verified FROM auth_identities WHERE user_id=?").get(member.id);
    assert.equal(identity.provider_uid, "firebase-uid-test-001");
    assert.equal(identity.email_verified, 1);

    const repeatSignIn = await call(env, "/auth/firebase", {
      method: "POST", body: { idToken: await makeIdToken() }
    });
    assert.equal(repeatSignIn.response.status, 200);
    assert.equal(db.raw.prepare("SELECT COUNT(*) AS count FROM users WHERE email=?").get("verified.user@example.test").count, 1);

    await createOwner(env);
    const ownerEmailCollision = await call(env, "/auth/firebase", {
      method: "POST", body: { idToken: await makeIdToken({
        sub: "another-firebase-uid", email: "owner@example.test"
      }) }
    });
    assert.equal(ownerEmailCollision.response.status, 409);
    assert.equal(db.raw.prepare("SELECT role FROM users WHERE email='owner@example.test'").get().role, "owner");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("owner can recover password only with bootstrap secret and sign in with new password", async () => {
  const db = makeDb(), env = makeEnv(db);
  await createOwner(env);
  const denied = await call(env, "/owner/recover-password", {
    method: "POST", secret: "incorrect-secret",
    body: { email: "owner@example.test", password: "a-new-long-owner-password" }
  });
  assert.equal(denied.response.status, 403);
  const recovered = await call(env, "/owner/recover-password", {
    method: "POST", secret: bootstrapSecret,
    body: { email: "owner@example.test", password: "a-new-long-owner-password" }
  });
  assert.equal(recovered.response.status, 200);
  const oldLogin = await call(env, "/auth/login", {
    method: "POST", body: { email: "owner@example.test", password: "a-very-long-test-password" }
  });
  assert.equal(oldLogin.response.status, 401);
  const newLogin = await call(env, "/auth/login", {
    method: "POST", body: { email: "owner@example.test", password: "a-new-long-owner-password" }
  });
  assert.equal(newLogin.response.status, 200);
  assert.equal(newLogin.data.user.accessMode, "owner_full_access");
});

test("owner bootstrap is protected and one-time; login and session identity work", async () => {
  const db = makeDb(), env = makeEnv(db);
  const denied = await call(env, "/bootstrap/owner", { method: "POST", secret: "wrong", body: {} });
  assert.equal(denied.response.status, 403);
  const ownerToken = await createOwner(env);
  const duplicate = await call(env, "/bootstrap/owner", {
    method: "POST", secret: bootstrapSecret,
    body: { email: "second@example.test", displayName: "Second Owner", password: "another-long-password" }
  });
  assert.equal(duplicate.response.status, 409);
  const loginBad = await call(env, "/auth/login", {
    method: "POST", body: { email: "owner@example.test", password: "wrong-password" }
  });
  assert.equal(loginBad.response.status, 401);
  const login = await call(env, "/auth/login", {
    method: "POST", body: { email: "owner@example.test", password: "a-very-long-test-password" }
  });
  assert.equal(login.response.status, 200);
  assert.equal(login.data.user.accessMode, "owner_full_access");
  const me = await call(env, "/me", { token: ownerToken });
  assert.equal(me.response.status, 200);
  assert.equal(me.data.user.accessMode, "owner_full_access");
  const ownerAccess = await call(env, "/admin/me/owner-access", { token: ownerToken });
  assert.equal(ownerAccess.response.status, 200);
  assert.equal(ownerAccess.data.zmProductLimits.unlimited, true);
  const expiredToken = "expired-member-session-token";
  db.raw.prepare("INSERT INTO users(id,email,display_name,password_hash,role,status) VALUES(?,?,?,?, 'user','active')")
    .run(crypto.randomUUID(), "expired@example.test", "Expired Member", "unused");
  const expiredUser = db.raw.prepare("SELECT id FROM users WHERE email=?").get("expired@example.test");
  db.raw.prepare("INSERT INTO sessions(id,user_id,token_hash,expires_at) VALUES(?,?,?,datetime('now','-1 day'))")
    .run(crypto.randomUUID(), expiredUser.id, await tokenHash(expiredToken));
  const expiredSession = await call(env, "/me", { token: expiredToken });
  assert.equal(expiredSession.response.status, 401);
  const logout = await call(env, "/auth/logout", { method: "POST", token: ownerToken });
  assert.equal(logout.response.status, 200);
  const revokedSession = await call(env, "/me", { token: ownerToken });
  assert.equal(revokedSession.response.status, 401);
  const badSession = await call(env, "/me", { token: "not-a-real-token" });
  assert.equal(badSession.response.status, 401);
});


test("users can inspect and revoke only their own sessions without revoking the current session", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const member = await createMember(db);
  const otherToken = "second-member-session-token";
  const otherSessionId = crypto.randomUUID();
  db.raw.prepare("INSERT INTO sessions(id,user_id,token_hash,expires_at) VALUES(?,?,?,datetime('now','+1 day'))")
    .run(otherSessionId, member.id, await tokenHash(otherToken));

  const listed = await call(env, "/me/sessions", { token: member.token });
  assert.equal(listed.response.status, 200);
  assert.equal(listed.data.sessions.length, 2);
  assert.equal(listed.data.sessions.filter((session) => session.isCurrent).length, 1);
  const ownerSessions = await call(env, "/me/sessions", { token: ownerToken });
  assert.equal(ownerSessions.response.status, 200);
  assert.equal(ownerSessions.data.sessions.length, 1);

  const current = listed.data.sessions.find((session) => session.isCurrent);
  const currentRevoke = await call(env, "/me/sessions/" + current.id + "/revoke", {
    method: "POST", token: member.token, body: {}
  });
  assert.equal(currentRevoke.response.status, 409);

  const revoked = await call(env, "/me/sessions/" + otherSessionId + "/revoke", {
    method: "POST", token: member.token, body: {}
  });
  assert.equal(revoked.response.status, 200);
  const revokedToken = await call(env, "/me", { token: otherToken });
  assert.equal(revokedToken.response.status, 401);
  const remaining = await call(env, "/me/sessions", { token: member.token });
  assert.equal(remaining.data.sessions.length, 1);
  assert.equal(remaining.data.sessions[0].isCurrent, true);
});

test("only the owner can search active users and search results expose safe identity fields", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const member = await createMember(db);
  const ownerSearch = await call(env, "/admin/users?q=Test", { token: ownerToken });
  assert.equal(ownerSearch.response.status, 200);
  assert.equal(ownerSearch.data.users.length, 1);
  assert.equal(ownerSearch.data.users[0].id, member.id);
  assert.equal(ownerSearch.data.users[0].email, "member@example.test");
  assert.equal(ownerSearch.data.users[0].password_hash, undefined);
  assert.equal(ownerSearch.data.users[0].role, undefined);
  const tooShort = await call(env, "/admin/users?q=x", { token: ownerToken });
  assert.equal(tooShort.response.status, 400);
  const forbidden = await call(env, "/admin/users?q=Test", { token: member.token });
  assert.equal(forbidden.response.status, 403);
});

test("owner grants exact features, recipient sees complimentary access, and revocation is immediate", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const member = await createMember(db);
  const forbidden = await call(env, `/admin/users/${member.id}/grants`, {
    method: "POST", token: member.token,
    body: { scope: { features: ["assistant.chat"] }, reason: "Test access" }
  });
  assert.equal(forbidden.response.status, 403);

  const created = await call(env, `/admin/users/${member.id}/grants`, {
    method: "POST", token: ownerToken,
    body: { scope: { features: ["assistant.chat"] }, reason: "Approved test access" }
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.data.grant.status, "active");
  const grantId = created.data.grant.id;

  const entitlements = await call(env, "/me/entitlements", { token: member.token });
  assert.equal(entitlements.response.status, 200);
  assert.equal(entitlements.data.accessMode, "complimentary_grant");
  assert.equal(entitlements.data.features["assistant.chat"], true);
  assert.equal(entitlements.data.features["assistant.coding"], false);
  assert.equal(entitlements.data.grants[0].complimentary, true);
  assert.equal(entitlements.data.grants[0].status, "active");
  assert.equal(entitlements.data.grants[0].expiresAt, null);

  const visibleGrant = await call(env, `/admin/grants/${grantId}`, { token: member.token });
  assert.equal(visibleGrant.response.status, 200);
  assert.equal(visibleGrant.data.grant.complimentary, true);
  assert.equal(visibleGrant.data.grant.reason, undefined);

  const memberCannotRevoke = await call(env, `/admin/grants/${grantId}/revoke`, {
    method: "POST", token: member.token, body: {}
  });
  assert.equal(memberCannotRevoke.response.status, 403);
  const revoked = await call(env, `/admin/grants/${grantId}/revoke`, {
    method: "POST", token: ownerToken, body: {}
  });
  assert.equal(revoked.response.status, 200);
  assert.equal(revoked.data.status, "revoked");
  const afterRevoke = await call(env, "/me/entitlements", { token: member.token });
  assert.equal(afterRevoke.data.accessMode, "free");
  assert.equal(afterRevoke.data.features["assistant.chat"], false);
});

test("future grants are scheduled and suspended recipients cannot receive grants", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const member = await createMember(db);
  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const scheduled = await call(env, `/admin/users/${member.id}/grants`, {
    method: "POST", token: ownerToken,
    body: { scope: { allFeatures: true }, reason: "Future access", startsAt: future }
  });
  assert.equal(scheduled.response.status, 201);
  assert.equal(scheduled.data.grant.status, "scheduled");

  db.raw.prepare("UPDATE users SET status='suspended' WHERE id=?").run(member.id);
  const blocked = await call(env, `/admin/users/${member.id}/grants`, {
    method: "POST", token: ownerToken,
    body: { scope: { features: ["assistant.chat"] }, reason: "Should be blocked" }
  });
  assert.equal(blocked.response.status, 404);
});

test("owner grants provider, connector, and agent scopes and search treats wildcards literally", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const member = await createMember(db);
  db.raw.prepare("INSERT INTO catalog_entries(kind,item_key,label,enabled) VALUES(?,?,?,1)")
    .run("providers", "provider.free.test", "Free test provider");
  db.raw.prepare("INSERT INTO catalog_entries(kind,item_key,label,enabled) VALUES(?,?,?,1)")
    .run("connectors", "connector.github.read", "GitHub read-only");
  db.raw.prepare("INSERT INTO catalog_entries(kind,item_key,label,enabled) VALUES(?,?,?,1)")
    .run("agents", "agent.reviewer", "Code reviewer");

  const created = await call(env, `/admin/users/${member.id}/grants`, {
    method: "POST", token: ownerToken,
    body: {
      scope: {
        providers: ["provider.free.test"],
        connectors: ["connector.github.read"],
        agents: ["agent.reviewer"]
      },
      reason: "Approved scoped integrations"
    }
  });
  assert.equal(created.response.status, 201);
  const access = await call(env, "/me/entitlements", { token: member.token });
  assert.equal(access.data.providers["provider.free.test"], true);
  assert.equal(access.data.connectors["connector.github.read"], true);
  assert.equal(access.data.agents["agent.reviewer"], true);
  assert.equal(access.data.providers["unknown.provider"], undefined);

  const literalWildcard = await call(env, "/admin/users?q=Test%25", { token: ownerToken });
  assert.equal(literalWildcard.response.status, 200);
  assert.equal(literalWildcard.data.users.length, 0);
});

test("CORS exposes only explicitly allowed origins and all responses are non-cacheable", async () => {
  const db = makeDb(), env = makeEnv(db);
  const allowed = await call(env, "/health", { origin: "https://app.example.test" });
  assert.equal(allowed.response.headers.get("access-control-allow-origin"), "https://app.example.test");
  assert.equal(allowed.response.headers.get("cache-control"), "no-store");
  assert.equal(allowed.data.aiConfigured, false, "backend health must not imply an AI model is configured");
  const denied = await call(env, "/health", { origin: "https://evil.example.test" });
  assert.equal(denied.response.headers.get("access-control-allow-origin"), null);
});



test("cloud conversations are private to their account and support list, save, update, and delete", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const member = await createMember(db);
  const other = await createMember(db, "other-member@example.test");
  const id = crypto.randomUUID();
  const messages = [
    { role: "user", content: "A private cloud-synced question", createdAt: new Date().toISOString() },
    { role: "assistant", content: "A private answer", provider: "cloudflare-workers-ai", model: "@cf/test-model" }
  ];
  const saved = await call(env, "/me/conversations/" + id, {
    method: "PUT", token: member.token, body: { messages }
  });
  assert.equal(saved.response.status, 200);
  assert.equal(saved.data.conversation.id, id);
  assert.equal(saved.data.conversation.messageCount, 2);
  assert.match(saved.data.conversation.title, /^A private cloud-synced question/);

  const listed = await call(env, "/me/conversations", { token: member.token });
  assert.equal(listed.response.status, 200);
  assert.equal(listed.data.conversations.length, 1);
  assert.equal(listed.data.conversations[0].id, id);

  const loaded = await call(env, "/me/conversations/" + id, { token: member.token });
  assert.equal(loaded.response.status, 200);
  assert.equal(loaded.data.conversation.messages[1].content, "A private answer");

  const crossAccountRead = await call(env, "/me/conversations/" + id, { token: other.token });
  assert.equal(crossAccountRead.response.status, 404);
  const crossAccountUpdate = await call(env, "/me/conversations/" + id, {
    method: "PUT", token: other.token, body: { messages }
  });
  assert.equal(crossAccountUpdate.response.status, 404);
  const crossAccountDelete = await call(env, "/me/conversations/" + id, {
    method: "DELETE", token: other.token
  });
  assert.equal(crossAccountDelete.response.status, 404);

  const updated = await call(env, "/me/conversations/" + id, {
    method: "PUT", token: member.token,
    body: { title: "Updated title", messages: [messages[0]] }
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.data.conversation.title, "Updated title");
  assert.equal(updated.data.conversation.messageCount, 1);

  const deleted = await call(env, "/me/conversations/" + id, {
    method: "DELETE", token: member.token
  });
  assert.equal(deleted.response.status, 200);
  const afterDelete = await call(env, "/me/conversations/" + id, { token: member.token });
  assert.equal(afterDelete.response.status, 404);
  const ownerList = await call(env, "/me/conversations", { token: ownerToken });
  assert.equal(ownerList.data.conversations.length, 0);
});

test("cloud conversation endpoint rejects invalid roles, empty messages, and oversized histories", async () => {
  const db = makeDb(), env = makeEnv(db);
  const member = await createMember(db);
  const id = crypto.randomUUID();
  const invalidRole = await call(env, "/me/conversations/" + id, {
    method: "PUT", token: member.token,
    body: { messages: [{ role: "system", content: "Not allowed" }] }
  });
  assert.equal(invalidRole.response.status, 400);
  const tooMany = await call(env, "/me/conversations/" + id, {
    method: "PUT", token: member.token,
    body: { messages: Array.from({ length: 41 }, () => ({ role: "user", content: "x" })) }
  });
  assert.equal(tooMany.response.status, 400);
  const tooLarge = await call(env, "/me/conversations/" + id, {
    method: "PUT", token: member.token,
    body: { messages: [{ role: "user", content: "x".repeat(6001) }] }
  });
  assert.equal(tooLarge.response.status, 400);
});

test("AI response gateway uses a server-side binding and records metadata without prompt text", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const ownerId = db.raw.prepare("SELECT id FROM users WHERE role='owner'").get().id;
  let received;
  env.AI = { run: async (model, options) => {
    received = { model, options };
    return { response: "Hello from the test model." };
  } };
  env.ZM_AI_MODEL = "@cf/test-model";
  const member = await createMember(db);
  grantAiAccess(db, ownerId, member.id);
  const result = await call(env, "/ai/responses", {
    method: "POST", token: member.token,
    body: { messages: [{ role: "user", content: "A private test prompt" }] }
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.output, "Hello from the test model.");
  // No provider or model field reaches the app: it only ever sees ZM AI.
  assert.equal("provider" in result.data, false);
  assert.equal("model" in result.data, false);
  assert.equal(received.model, "@cf/test-model");
  assert.equal(received.options.messages[0].role, "system");
  assert.equal(received.options.messages.at(-1).content, "A private test prompt");
  const usage = db.raw.prepare("SELECT * FROM ai_requests WHERE user_id=?").get(member.id);
  assert.equal(usage.status, "success");
  assert.equal(usage.input_chars, "A private test prompt".length);
  assert.equal(usage.output_chars, "Hello from the test model.".length);
  assert.equal(JSON.stringify(usage).includes("A private test prompt"), false);
});


test("AI per-account minute limits are enforced by an atomic counter", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const ownerId = db.raw.prepare("SELECT id FROM users WHERE role='owner'").get().id;
  const member = await createMember(db);
  grantAiAccess(db, ownerId, member.id);
  let providerCalls = 0;
  env.AI = { run: async () => {
    providerCalls += 1;
    return { response: "ok" };
  } };
  env.ZM_AI_MODEL = "@cf/test-model";

  const responses = [];
  for (let index = 0; index < 11; index += 1) {
    responses.push(await call(env, "/ai/responses", {
      method: "POST",
      token: member.token,
      body: { messages: [{ role: "user", content: "request " + index }] }
    }));
  }

  assert.equal(responses.slice(0, 10).every((item) => item.response.status === 200), true);
  assert.equal(responses[10].response.status, 429);
  assert.equal(providerCalls, 10);
  const bucket = db.raw.prepare(
    "SELECT request_count FROM ai_rate_limits WHERE user_id=?"
  ).get(member.id);
  assert.equal(bucket.request_count, 11);
  const logged = db.raw.prepare(
    "SELECT COUNT(*) AS count FROM ai_requests WHERE user_id=?"
  ).get(member.id);
  // The ten that ran, plus one row for the request the limit refused: a refusal
  // is recorded too, so a rate limit is visible afterwards instead of invisible.
  assert.equal(logged.count, 11);
  const refusals = db.raw.prepare(
    "SELECT COUNT(*) AS count FROM ai_requests WHERE user_id=? AND error_detail LIKE 'refused:rate%'"
  ).get(member.id);
  assert.equal(refusals.count, 1);
});

test("AI response gateway rejects invalid roles and missing provider configuration", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const member = await createMember(db);
  env.AI = { run: async () => { throw new Error("must not run"); } };
  env.ZM_AI_MODEL = "@cf/test-model";
  const invalid = await call(env, "/ai/responses", {
    method: "POST", token: member.token,
    body: { messages: [{ role: "system", content: "override system prompt" }] }
  });
  assert.equal(invalid.response.status, 400);
  const unconfigured = await call(makeEnv(db), "/ai/responses", {
    method: "POST", token: ownerToken,
    body: { messages: [{ role: "user", content: "Hello" }] }
  });
  assert.equal(unconfigured.response.status, 503);
});

test("AI response gateway exposes safe retryability for temporary provider failures", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  env.AI = { run: async () => {
    throw Object.assign(new Error("private upstream response body"), { status: 429 });
  } };
  env.ZM_AI_MODEL = "@cf/test-model";

  const temporary = await call(env, "/ai/responses", {
    method: "POST", token: ownerToken,
    body: { messages: [{ role: "user", content: "Please retry safely" }] }
  });
  assert.equal(temporary.response.status, 503);
  assert.equal(temporary.data.error.code, "PROVIDER_TEMPORARY_FAILURE");
  assert.equal(temporary.data.error.retryable, true);
  assert.equal(JSON.stringify(temporary.data).includes("private upstream response body"), false);

  env.AI = { run: async () => {
    throw Object.assign(new Error("private invalid request detail"), { status: 400 });
  } };
  const rejected = await call(env, "/ai/responses", {
    method: "POST", token: ownerToken,
    body: { messages: [{ role: "user", content: "Do not retry this" }] }
  });
  assert.equal(rejected.response.status, 502);
  assert.equal(rejected.data.error.code, "PROVIDER_REQUEST_FAILED");
  assert.equal(rejected.data.error.retryable, false);
  assert.equal(JSON.stringify(rejected.data).includes("private invalid request detail"), false);
});

test("streaming normalises an OpenAI-shaped model stream into one shape", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  env.ZM_AI_MODEL = "@cf/test-model";
  env.AI = { run: async () => new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"أهلاً"}}]}\n\n'));
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":" يا زميلي"}}]}\n\n'));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    }
  }) };
  const response = await worker.fetch(new Request("https://api.example.test/api/v1/ai/responses", {
    method: "POST",
    headers: { Authorization: "Bearer " + ownerToken, "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "ازيك" }], stream: true })
  }), env);
  const text = await response.text();
  assert.match(text, /"text":"أهلاً"/);
  assert.match(text, /"text":" يا زميلي"/);
  assert.match(text, /\[DONE\]/);
});

test("a short message takes the fast path with reasoning off", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  env.ZM_AI_MODEL = "@cf/big-model";
  env.ZM_AI_FAST_MODEL = "@cf/fast-model";
  let received;
  env.AI = { run: async (model, options) => { received = { model, options }; return { response: "أهلاً" }; } };
  const result = await call(env, "/ai/responses", {
    method: "POST", token: ownerToken,
    body: { messages: [{ role: "user", content: "ازيك" }] }
  });
  assert.equal(result.response.status, 200);
  assert.equal(received.model, "@cf/fast-model");
  assert.deepEqual(received.options.chat_template_kwargs, { enable_thinking: false });
  assert.equal(received.options.max_tokens, 350);
  const sample = db.raw.prepare("SELECT * FROM ai_latency_samples ORDER BY created_at DESC LIMIT 1").get();
  assert.equal(sample.difficulty, "short");
  assert.equal(sample.model_id, "@cf/fast-model");
});

test("a long multi-part question keeps reasoning on and the bigger model", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  env.ZM_AI_MODEL = "@cf/big-model";
  env.ZM_AI_FAST_MODEL = "@cf/fast-model";
  let received;
  env.AI = { run: async (model, options) => { received = { model, options }; return { response: "خطة مفصلة" }; } };
  const long = "اشرح لي خطة تسويق لمشروع صغير لمدة ثلاثة أشهر مع الميزانية والمخاطر والجدول الزمني" + " بالتفصيل وبالمخاطر والبدائل والجدول الزمني".repeat(6);
  const result = await call(env, "/ai/responses", {
    method: "POST", token: ownerToken,
    body: { messages: [{ role: "user", content: long }] }
  });
  assert.equal(result.response.status, 200);
  assert.equal(received.model, "@cf/big-model");
  assert.equal("chat_template_kwargs" in received.options, false);
  assert.equal(received.options.max_tokens, 1200);
  const sample = db.raw.prepare("SELECT * FROM ai_latency_samples ORDER BY created_at DESC LIMIT 1").get();
  assert.equal(sample.difficulty, "hard");
});

test("the latency diagnostic needs the bootstrap secret", async () => {
  const db = makeDb(), env = makeEnv(db);
  await createOwner(env);
  const denied = await call(env, "/diag/latency", {
    method: "POST", body: { prompt: "ازيك", models: ["@cf/test-model"] }
  });
  assert.equal(denied.response.status, 403);
});

test("streaming chat sends the answer while it is still being generated", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  env.ZM_AI_MODEL = "@cf/test-model";
  let received;
  env.AI = { run: async (model, options) => {
    received = options;
    return new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"response":"أهلاً"}\n\n'));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      }
    });
  } };
  const response = await worker.fetch(new Request("https://api.example.test/api/v1/ai/responses", {
    method: "POST",
    headers: { Authorization: "Bearer " + ownerToken, "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "ازيك" }], stream: true })
  }), env);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /text\/event-stream/);
  const text = await response.text();
  assert.match(text, /أهلاً/);
  assert.equal(received.stream, true);
  assert.deepEqual(received.chat_template_kwargs, { enable_thinking: false });
  const usage = db.raw.prepare("SELECT * FROM ai_requests WHERE user_id=(SELECT id FROM users WHERE role='owner')").get();
  assert.equal(usage.status, "success");
  assert.equal(usage.output_chars > 0, true);
});

test("AI response gateway blocks users without both chat and provider entitlements", async () => {
  const db = makeDb(), env = makeEnv(db);
  const member = await createMember(db);
  let providerCalls = 0;
  env.AI = { run: async () => {
    providerCalls += 1;
    return { response: "must not run" };
  } };
  env.ZM_AI_MODEL = "@cf/test-model";
  const denied = await call(env, "/ai/responses", {
    method: "POST", token: member.token,
    body: { messages: [{ role: "user", content: "Hello" }] }
  });
  assert.equal(denied.response.status, 403);
  assert.equal(providerCalls, 0);
});

test("AI response gateway honors hard-deny and emergency-disable controls", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  env.AI = { run: async () => ({ response: "should not run" }) };
  env.ZM_AI_MODEL = "@cf/test-model";
  db.raw.prepare("INSERT INTO system_config(config_key,config_value) VALUES('emergency_disabled_features',?)")
    .run(JSON.stringify(["assistant.chat"]));
  const result = await call(env, "/ai/responses", {
    method: "POST", token: ownerToken,
    body: { messages: [{ role: "user", content: "Hello" }] }
  });
  assert.equal(result.response.status, 403);
});


// Regression coverage for the authenticated capability registry metadata route.
test("capability registry reports configured versus planned accurately and enforces account entitlements", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const member = await createMember(db);
  const unauthenticated = await call(env, "/catalog/capabilities");
  assert.equal(unauthenticated.response.status, 401);

  const initial = await call(env, "/catalog/capabilities", { token: ownerToken });
  assert.equal(initial.response.status, 200);
  const chat = initial.data.capabilities.find((item) => item.id === "assistant.chat");
  const research = initial.data.capabilities.find((item) => item.id === "research.search");
  const workerProvider = initial.data.providers.find((item) => item.id === "cloudflare-workers-ai");
  assert.equal(chat.status, "unavailable");
  assert.equal(chat.executable, false);
  assert.equal(research.status, "limited");
  assert.equal(research.executable, true);
  assert.equal(workerProvider.status, "unavailable");
  assert.equal(workerProvider.executable, false);

  env.AI = { run: async () => ({ response: "test only" }) };
  env.ZM_AI_MODEL = "@cf/test-model";
  const configured = await call(env, "/catalog/capabilities", { token: ownerToken });
  const configuredChat = configured.data.capabilities.find((item) => item.id === "assistant.chat");
  const configuredProvider = configured.data.providers.find((item) => item.id === "cloudflare-workers-ai");
  assert.equal(configuredChat.status, "configured");
  assert.equal(configuredChat.verification, "live_smoke_test_pending");
  assert.equal(configuredChat.executable, true);
  assert.equal(configuredProvider.status, "configured");
  assert.equal(configuredProvider.costApprovalRequired, true);

  const memberCatalog = await call(env, "/catalog/capabilities", { token: member.token });
  const memberChat = memberCatalog.data.capabilities.find((item) => item.id === "assistant.chat");
  assert.equal(memberChat.entitled, false);
  assert.equal(memberChat.executable, false);

  grantAiAccess(db, db.raw.prepare("SELECT id FROM users WHERE role='owner'").get().id, member.id);
  const grantedCatalog = await call(env, "/catalog/capabilities", { token: member.token });
  const grantedChat = grantedCatalog.data.capabilities.find((item) => item.id === "assistant.chat");
  assert.equal(grantedChat.entitled, true);
  assert.equal(grantedChat.executable, true);

  db.raw.prepare("INSERT OR REPLACE INTO system_config(config_key,config_value) VALUES(?,?)")
    .run("emergency_disabled_features", JSON.stringify(["assistant.chat"]));
  const disabledCatalog = await call(env, "/catalog/capabilities", { token: member.token });
  const disabledChat = disabledCatalog.data.capabilities.find((item) => item.id === "assistant.chat");
  assert.equal(disabledChat.enabled, false);
  assert.equal(disabledChat.executable, false);
});


test("limited research combines Wikipedia references and Crossref scholarly metadata with grants and emergency controls", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const member = await createMember(db);
  const originalFetch = globalThis.fetch;
  const requestedUrls = [];
  let tavilyAuthorization = "";
  globalThis.fetch = async (url, options = {}) => {
    const requestedUrl = String(url);
    requestedUrls.push(requestedUrl);
    const parsed = new URL(requestedUrl);
    if (parsed.hostname === "api.crossref.org") {
      return new Response(JSON.stringify({
        message: { items: [
          { DOI: "10.1234/example.2026", title: ["A Study of Artificial Intelligence"],
            author: [{ given: "Ada", family: "Example" }], publisher: "Example Press",
            "published-print": { "date-parts": [[2026, 2, 1]] }, type: "journal-article" },
          { DOI: "invalid-doi", title: ["Invalid result"] }
        ] }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (parsed.hostname === "api.openalex.org") {
      return new Response(JSON.stringify({
        results: [
          { id: "https://openalex.org/W1234567890", doi: "https://doi.org/10.5555/openalex.2026",
            title: "An Open Study of AI Systems", publication_year: 2026, type: "article",
            authorships: [{ author: { display_name: "Grace Researcher" } }],
            primary_location: { source: { display_name: "Open Research Journal" } },
            open_access: { is_oa: true } },
          { id: "https://evil.example/W1", title: "Untrusted result", publication_year: 2026 }
        ]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (parsed.hostname === "api.tavily.com") {
      tavilyAuthorization = options.headers && options.headers.authorization || "";
      const requestBody = JSON.parse(options.body || "{}");
      assert.equal(typeof requestBody.query, "string");
      assert.ok(requestBody.query.length >= 2);
      assert.equal(requestBody.topic, "general");
      return new Response(JSON.stringify({
        results: [
          { title: "General web result", url: "https://www.example.org/overview",
            content: "A short public web summary.", score: 0.91 },
          { title: "Unsafe result", url: "http://localhost/private", content: "must be rejected" }
        ]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (parsed.hostname === "api.gdeltproject.org") {
      return new Response(JSON.stringify({
        articles: [
          { title: "Latest AI Research News", url: "https://news.example.org/ai-story",
            domain: "news.example.org", seendate: "20261207T101500Z",
            language: "English", sourcecountry: "United States" },
          { title: "Unsafe URL", url: "http://localhost/private", domain: "localhost" }
        ]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const language = parsed.hostname.split(".")[0];
    return new Response(JSON.stringify({
      query: { pages: [
        { pageid: 1, index: 1, title: "الذكاء الاصطناعي", fullurl: `https://${language}.wikipedia.org/wiki/Artificial_intelligence`, extract: "مقدمة مختصرة عن الذكاء الاصطناعي." },
        { pageid: 2, index: 2, title: "صفحة غير موثوقة", fullurl: "https://example.invalid/fake", extract: "يجب استبعاد هذا الرابط." }
      ] }
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const catalog = await call(env, "/catalog/capabilities", { token: ownerToken });
    const research = catalog.data.capabilities.find((item) => item.id === "research.search");
    const wikipedia = catalog.data.providers.find((item) => item.id === "wikipedia-public-api");
    const crossref = catalog.data.providers.find((item) => item.id === "crossref-public-api");
    const gdelt = catalog.data.providers.find((item) => item.id === "gdelt-doc-api");
    const tavily = catalog.data.providers.find((item) => item.id === "tavily-web-search");
    assert.equal(tavily.status, "unavailable");
    assert.equal(tavily.executable, false);
    assert.equal(gdelt.status, "limited");
    assert.equal(gdelt.constraints.thirdPartyCostsMayApply, false);
    assert.equal(research.status, "limited");
    assert.equal(research.executable, true);
    assert.match(research.limitations[0], /Crossref\/OpenAlex scholarly metadata/i);
    assert.equal(wikipedia.status, "limited");
    assert.equal(crossref.status, "limited");
    assert.equal(crossref.constraints.thirdPartyCostsMayApply, false);

    env.TAVILY_API_KEY = "test-only-tavily-secret-value";
    env.TAVILY_ENABLED = "true";
    const configuredCatalog = await call(env, "/catalog/capabilities", { token: ownerToken });
    const configuredTavily = configuredCatalog.data.providers.find((item) => item.id === "tavily-web-search");
    assert.equal(configuredTavily.status, "configured");
    assert.equal(configuredTavily.costApprovalRequired, true);
    assert.equal(configuredTavily.constraints.thirdPartyCostsMayApply, true);

    const denied = await call(env, "/research/search", {
      method: "POST", token: member.token, body: { query: "الذكاء الاصطناعي", language: "ar" }
    });
    assert.equal(denied.response.status, 403);

    const ownerSearch = await call(env, "/research/search", {
      method: "POST", token: ownerToken, body: { query: "الذكاء الاصطناعي", language: "ar" }
    });
    assert.equal(ownerSearch.response.status, 200);
    assert.equal(ownerSearch.data.provider, "wikipedia-public-api");
    assert.deepEqual(ownerSearch.data.providersUsed, ["wikipedia-public-api", "crossref-public-api", "openalex-public-api", "gdelt-doc-api", "tavily-web-search"]);
    assert.equal(ownerSearch.data.coverage, "limited");
    assert.equal(ownerSearch.data.results.length, 1);
    assert.equal(ownerSearch.data.results[0].title, "الذكاء الاصطناعي");
    assert.equal(ownerSearch.data.results[0].url, "https://ar.wikipedia.org/wiki/Artificial_intelligence");
    assert.equal(ownerSearch.data.academicResults.length, 2);
    assert.equal(ownerSearch.data.newsResults.length, 1);
    assert.equal(ownerSearch.data.generalWebResults.length, 1);
    assert.equal(ownerSearch.data.generalWebResults[0].title, "General web result");
    assert.equal(ownerSearch.data.generalWebResults[0].url, "https://www.example.org/overview");
    assert.equal(tavilyAuthorization, "Bearer test-only-tavily-secret-value");
    assert.equal(JSON.stringify(ownerSearch.data).includes("test-only-tavily-secret-value"), false);
    assert.equal(ownerSearch.data.newsResults[0].title, "Latest AI Research News");
    assert.equal(ownerSearch.data.newsResults[0].publishedAt, "2026-12-07T10:15:00Z");
    assert.equal(ownerSearch.data.academicResults[0].doi, "10.1234/example.2026");
    assert.equal(ownerSearch.data.academicResults[0].url, "https://doi.org/10.1234/example.2026");
    assert.equal(ownerSearch.data.academicResults[0].year, 2026);
    assert.equal(ownerSearch.data.academicResults.length, 2);
    const openAlex = ownerSearch.data.academicResults.find((item) => item.source === "OpenAlex");
    assert.ok(openAlex);
    assert.equal(openAlex.url, "https://doi.org/10.5555/openalex.2026");
    assert.equal(openAlex.openAccess, true);
    assert.equal(openAlex.author, "Grace Researcher");
    assert.ok(requestedUrls.some((value) => /api\.openalex\.org\/works/.test(value) && /search=/.test(value)));
    assert.ok(requestedUrls.some((value) => /api\.gdeltproject\.org\/api\/v2\/doc\/doc/.test(value) && /mode=ArtList/.test(value)));
    assert.match(ownerSearch.data.limitation, /لا تمثل كل الإنترنت/);
    assert.ok(requestedUrls.some((value) => /ar\.wikipedia\.org\/w\/api\.php/.test(value) && /gsrsearch=/.test(value)));
    assert.ok(requestedUrls.some((value) => /api\.crossref\.org\/works/.test(value)));

    for (let attempt = 0; attempt < 4; attempt++) {
      const allowed = await call(env, "/research/search", {
        method: "POST", token: ownerToken, body: { query: "science", language: "en" }
      });
      assert.equal(allowed.response.status, 200);
    }
    const rateLimited = await call(env, "/research/search", {
      method: "POST", token: ownerToken, body: { query: "science", language: "en" }
    });
    assert.equal(rateLimited.response.status, 429);

    const ownerId = db.raw.prepare("SELECT id FROM users WHERE role='owner'").get().id;
    const scope = {
      allFeatures: false, features: ["research.search"],
      providers: ["wikipedia-public-api", "crossref-public-api", "openalex-public-api", "gdelt-doc-api", "tavily-web-search"],
      connectors: [], agents: []
    };
    db.raw.prepare(
      "INSERT INTO complimentary_grants(id,grantor_id,recipient_id,scope_json,reason,starts_at) VALUES(?,?,?,?,?,?)"
    ).run(crypto.randomUUID(), ownerId, member.id, JSON.stringify(scope),
      "Research adapter integration test", new Date().toISOString());
    const memberSearch = await call(env, "/research/search", {
      method: "POST", token: member.token, body: { query: "science", language: "en" }
    });
    assert.equal(memberSearch.response.status, 200);
    assert.equal(memberSearch.data.results.length, 1);
    assert.equal(memberSearch.data.academicResults.length, 2);

    db.raw.prepare("INSERT OR REPLACE INTO system_config(config_key,config_value) VALUES(?,?)")
      .run("emergency_disabled_features", JSON.stringify(["research.search"]));
    const disabled = await call(env, "/research/search", {
      method: "POST", token: ownerToken, body: { query: "science", language: "en" }
    });
    assert.equal(disabled.response.status, 403);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the services centre lists every keyless service to a signed-in account", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const listed = await call(env, "/services", { token: ownerToken });
  assert.equal(listed.response.status, 200);
  assert.equal(listed.data.services.length >= 11, true);
  // The app is never handed an upstream origin, only the service it may ask.
  assert.equal(JSON.stringify(listed.data.services).includes("http"), false);
  const anonymous = await call(env, "/services");
  assert.equal(anonymous.response.status, 401);
});

test("a service query is answered by the server, not by the phone", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const originalFetch = globalThis.fetch;
  let called = "";
  globalThis.fetch = async (url) => {
    called = String(url);
    return new Response(JSON.stringify({ query: { search: [{ title: "منطق", snippet: "علم <b>المنطق</b>" }] } }), { status: 200 });
  };
  try {
    const answer = await call(env, "/services/wikipedia", { method: "POST", token: ownerToken, body: { query: "منطق" } });
    assert.equal(answer.response.status, 200);
    assert.equal(answer.data.success, true);
    assert.equal(answer.data.items.length, 1);
    assert.equal(answer.data.items[0].title, "منطق");
    assert.equal(answer.data.items[0].subtitle.includes("<b>"), false);
    assert.match(called, /ar\.wikipedia\.org/);
    // The app gets the article link, never the upstream call the server made.
    assert.equal(JSON.stringify(answer.data).includes("api.php"), false);
  } finally { globalThis.fetch = originalFetch; }
});

test("the services centre refuses what it cannot answer", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const unknown = await call(env, "/services/nothing-here", { method: "POST", token: ownerToken, body: { query: "logic" } });
  assert.equal(unknown.response.status, 404);
  const tooShort = await call(env, "/services/wikipedia", { method: "POST", token: ownerToken, body: { query: "a" } });
  assert.equal(tooShort.response.status, 400);
  const badBarcode = await call(env, "/services/openfoodfacts", { method: "POST", token: ownerToken, body: { query: "12" } });
  assert.equal(badBarcode.response.status, 400);
  const anonymous = await call(env, "/services/wikipedia", { method: "POST", body: { query: "logic" } });
  assert.equal(anonymous.response.status, 401);
});

test("an upstream failure is reported in Arabic and never as an empty success", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response("boom", { status: 500 });
    const failed = await call(env, "/services/wikipedia", { method: "POST", token: ownerToken, body: { query: "logic" } });
    assert.equal(failed.response.status, 502);
    assert.equal(failed.data.error.code, "UPSTREAM_ERROR");
    globalThis.fetch = async () => new Response("", { status: 429 });
    const limited = await call(env, "/services/wikipedia", { method: "POST", token: ownerToken, body: { query: "logic" } });
    assert.equal(limited.response.status, 429);
  } finally { globalThis.fetch = originalFetch; }
});

test("one account cannot hammer a free upstream", async () => {
  const db = makeDb(), env = makeEnv(db);
  const ownerToken = await createOwner(env);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ query: { search: [] } }), { status: 200 });
  try {
    let last = null;
    for (let index = 0; index < 31; index += 1) {
      last = await call(env, "/services/wikipedia", { method: "POST", token: ownerToken, body: { query: "logic" } });
    }
    assert.equal(last.response.status, 429);
    assert.equal(last.data.error.code, "RATE_LIMITED");
  } finally { globalThis.fetch = originalFetch; }
});
