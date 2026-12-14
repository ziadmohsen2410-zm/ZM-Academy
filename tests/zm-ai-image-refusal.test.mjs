import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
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
  const raw = new DatabaseSync(":memory:");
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
  return {
    prepare(sql) { return statement(sql); },
    async batch(statements) {
      const results = [];
      for (const item of statements) results.push(await item.run());
      return results;
    },
    raw
  };
}

function makeEnv(DB) {
  return { DB, ZM_AI_OWNER_BOOTSTRAP_SECRET: bootstrapSecret, ALLOWED_ORIGINS: "https://app.example.test" };
}

async function call(env, path, { method = "GET", token, secret, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  if (secret) headers["X-ZM-Bootstrap-Secret"] = secret;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await worker.fetch(new Request("https://api.example.test/api/v1" + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  }), env);
  return { response, data: await response.json() };
}

async function createMember(db, email = "member@example.test") {
  const id = crypto.randomUUID();
  const token = "member-token-for-refusal-test-" + id;
  const hash = await tokenHash(token);
  db.raw.prepare("INSERT INTO users(id,email,display_name,password_hash,role,status) VALUES(?,?,?,?, 'user','active')")
    .run(id, email, "Test Member", "unused");
  db.raw.prepare("INSERT INTO sessions(id,user_id,token_hash,expires_at) VALUES(?,?,?,datetime('now','+1 day'))")
    .run(crypto.randomUUID(), id, hash);
  return { id, token };
}

function grantChatOnly(db, grantorId, recipientId) {
  const scope = { allFeatures: false, features: ["assistant.chat"], providers: ["cloudflare-workers-ai"], connectors: [], agents: [] };
  db.raw.prepare(
    "INSERT INTO complimentary_grants(id,grantor_id,recipient_id,scope_json,reason,starts_at) VALUES(?,?,?,?,?,?)"
  ).run(crypto.randomUUID(), grantorId, recipientId, JSON.stringify(scope),
    "chat only, for the refusal test", new Date().toISOString());
}

function rows(db, sql, ...params) {
  return db.raw.prepare(sql).all(...params);
}

// A refusal that leaves no row is why one generic sentence in the app could not
// be traced back to anything. These two are the exact shapes Ziad's build hit.
test("an account without the image grant is refused, and the refusal is recorded", async () => {
  const db = makeDb(), env = makeEnv(db);
  const owner = await call(env, "/bootstrap/owner", {
    method: "POST", secret: bootstrapSecret,
    body: { email: "owner@example.test", displayName: "ZM Owner", password: "a-very-long-test-password" }
  });
  assert.equal(owner.response.status, 201);
  const member = await createMember(db);
  grantChatOnly(db, owner.data.owner.id, member.id);

  const result = await call(env, "/ai/images", { method: "POST", token: member.token, body: { prompt: "تخيلي", shape: "square" } });
  assert.equal(result.response.status, 403);
  assert.equal(result.data.error.code, "FORBIDDEN");

  const recorded = rows(db, "SELECT model_id,status,error_detail FROM ai_requests WHERE user_id=?", member.id);
  assert.equal(recorded.length, 1, "the refusal must leave one row behind");
  assert.equal(recorded[0].model_id, "images.generate");
  assert.equal(recorded[0].status, "failed");
  assert.match(recorded[0].error_detail, /refused:entitlement FORBIDDEN 403/);
});

test("an unconfirmed address is refused before the model, and the refusal is recorded", async () => {
  const db = makeDb(), env = makeEnv(db);
  const member = await createMember(db, "unconfirmed@example.test");
  db.raw.prepare("INSERT INTO auth_identities(provider,provider_uid,user_id,email,email_verified) VALUES('firebase',?,?,?,0)")
    .run("uid-" + member.id, member.id, "unconfirmed@example.test");

  const result = await call(env, "/ai/images", { method: "POST", token: member.token, body: { prompt: "تخيلي", shape: "square" } });
  assert.equal(result.response.status, 403);
  assert.equal(result.data.error.code, "EMAIL_NOT_VERIFIED");

  const recorded = rows(db, "SELECT model_id,error_detail FROM ai_requests WHERE user_id=?", member.id);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].model_id, "images.generate");
  assert.match(recorded[0].error_detail, /refused:email EMAIL_NOT_VERIFIED 403/);
});
