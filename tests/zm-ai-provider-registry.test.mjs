import test from "node:test";
import assert from "node:assert/strict";
import {
  createProviderRegistry,
  getProviderAdapter,
  listProviderMetadata,
  normalizeProviderError
} from "../zm-control-room/backend/provider_registry.js";

test("provider registry exposes only configured server-side adapters", () => {
  const registry = createProviderRegistry({});
  assert.equal(registry.length, 1);
  assert.equal(registry[0].id, "cloudflare-workers-ai");
  assert.equal(registry[0].configured, false);
  assert.equal(registry[0].executable, false);
  assert.equal(getProviderAdapter({}, "cloudflare-workers-ai"), null);
});

test("configured Workers AI adapter supports chat only and keeps credentials private", () => {
  const env = {
    AI: { run: async () => ({ response: "ok" }) },
    ZM_AI_MODEL: "@cf/test-model",
    API_KEY: "must-never-be-returned"
  };
  const registry = createProviderRegistry(env);
  assert.equal(registry.length, 1);
  assert.equal(registry[0].configured, true);
  assert.equal(registry[0].executable, true);
  assert.deepEqual(registry[0].capabilities, ["assistant.chat"]);
  assert.equal(registry[0].costApprovalRequired, true);

  const metadata = listProviderMetadata(env);
  assert.equal(metadata.length, 1);
  assert.equal("generate" in metadata[0], false);
  assert.equal(JSON.stringify(metadata).includes("must-never-be-returned"), false);
  assert.equal(JSON.stringify(metadata).includes("@cf/test-model"), false);
});

test("provider registry rejects malformed model configuration and unsupported capabilities", () => {
  const env = { AI: { run: async () => ({ response: "must not run" }) }, ZM_AI_MODEL: "https://attacker.invalid" };
  assert.equal(createProviderRegistry(env)[0].executable, false);
  assert.equal(getProviderAdapter(env, "cloudflare-workers-ai"), null);

  const configured = {
    AI: { run: async () => ({ response: "ok" }) },
    ZM_AI_MODEL: "@cf/test-model"
  };
  assert.equal(getProviderAdapter(configured, "unknown-provider"), null);
  assert.equal(getProviderAdapter(configured, "cloudflare-workers-ai", "images.generate"), null);
});

test("provider adapter invokes only its server-side binding with normalized dispatch options", async () => {
  let received;
  const env = {
    AI: { run: async (model, options) => {
      received = { model, options };
      return { response: "generated" };
    } },
    ZM_AI_MODEL: "@cf/test-model"
  };
  const adapter = getProviderAdapter(env, "cloudflare-workers-ai", "assistant.chat");
  const result = await adapter.generate({
    messages: [{ role: "user", content: "hello" }],
    systemPrompt: "system",
    maxTokens: 256
  });
  assert.deepEqual(result, { response: "generated" });
  assert.equal(received.model, "@cf/test-model");
  assert.deepEqual(received.options.messages, [
    { role: "system", content: "system" },
    { role: "user", content: "hello" }
  ]);
  assert.equal(received.options.max_tokens, 256);
});


test("provider failures are normalized without leaking upstream messages", () => {
  const temporary = normalizeProviderError(Object.assign(new Error("secret upstream payload"), { status: 503 }));
  assert.equal(temporary.code, "PROVIDER_TEMPORARY_FAILURE");
  assert.equal(temporary.retryable, true);
  assert.equal(temporary.status, 503);
  assert.equal(temporary.providerId, "cloudflare-workers-ai");
  assert.equal(temporary.message.includes("secret upstream payload"), false);

  for (const status of [408, 425, 429, 500, 502, 504]) {
    assert.equal(normalizeProviderError({ status }).retryable, true);
  }
  assert.equal(normalizeProviderError(new TypeError("network unavailable")).retryable, true);
  assert.equal(normalizeProviderError({ code: "ETIMEDOUT" }).retryable, true);
  for (const status of [400, 401, 403, 404, 422]) {
    const rejected = normalizeProviderError({ status });
    assert.equal(rejected.retryable, false);
    assert.equal(rejected.code, "PROVIDER_REQUEST_FAILED");
  }
});

test("provider adapter normalizes thrown upstream errors", async () => {
  const env = {
    AI: { run: async () => { throw Object.assign(new Error("private upstream detail"), { status: 429 }); } },
    ZM_AI_MODEL: "@cf/test-model"
  };
  const adapter = getProviderAdapter(env, "cloudflare-workers-ai");
  await assert.rejects(
    adapter.generate({ messages: [{ role: "user", content: "hello" }], systemPrompt: "system" }),
    (error) => error.code === "PROVIDER_TEMPORARY_FAILURE" &&
      error.retryable === true && !error.message.includes("private upstream detail")
  );
});
