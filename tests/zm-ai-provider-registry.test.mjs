import test from "node:test";
import assert from "node:assert/strict";
import {
  CHAT_TIMEOUT_MS,
  createProviderRegistry,
  getProviderAdapter,
  listProviderMetadata,
  normalizeProviderError,
  withDeadline
} from "../zm-control-room/backend/provider_registry.js";
import { SHORT_MESSAGE_MAX_CHARS, SYSTEM_PROMPT, classifyRequest } from "../zm-control-room/backend/ai_gateway.js";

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
  // The model identifier is part of the owner-facing catalog entry, but it is
  // never a credential and never reaches the app: the chat route returns no
  // provider or model field.
  assert.equal(metadata[0].model, "@cf/test-model");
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


test("the chat prompt keeps the assistant to ZM AI, plain text and its own three tabs", () => {
  assert.match(SYSTEM_PROMPT, /ZM AI/);
  assert.match(SYSTEM_PROMPT, /Never name, compare, recommend or suggest any other AI tool/);
  assert.match(SYSTEM_PROMPT, /No markdown at all/);
  assert.match(SYSTEM_PROMPT, /صوّر/);
  assert.match(SYSTEM_PROMPT, /ابحث/);
  assert.match(SYSTEM_PROMPT, /اسأل/);
  // Every request carries this prompt, so it has to stay short.
  assert.equal(SYSTEM_PROMPT.length < 1400, true);
});

test("difficulty routing keeps short messages fast and hard ones thoughtful", () => {
  const short = classifyRequest([{ role: "user", content: "ازيك" }]);
  assert.equal(short.difficulty, "short");
  assert.equal(short.reasoning, false);
  assert.equal(short.maxTokens, 350);

  const long = classifyRequest([{
    role: "user",
    content: "اشرح لي خطة تسويق لمشروع صغير لمدة ثلاثة أشهر مع الميزانية والمخاطر والجدول الزمني" + " بالتفصيل وبالمخاطر والبدائل والجدول الزمني".repeat(6)
  }]);
  assert.equal(long.difficulty, "hard");
  assert.equal(long.reasoning, true);
  assert.equal(long.maxTokens, 1200);

  // Two questions or a list count as hard even when the text is short.
  assert.equal(classifyRequest([{ role: "user", content: "أول حاجة؟ وتاني حاجة؟" }]).difficulty, "hard");
  assert.equal(classifyRequest([{ role: "user", content: "عندي:\n- مهمة\n- مهمة" }]).difficulty, "hard");
  assert.equal(SHORT_MESSAGE_MAX_CHARS > 0, true);
});

test("chat turns reasoning off so a short answer starts at once", async () => {
  let received;
  const env = {
    AI: { run: async (model, options) => { received = { model, options }; return { response: "أهلاً" }; } },
    ZM_AI_MODEL: "@cf/zai-org/glm-4.7-flash"
  };
  const adapter = getProviderAdapter(env, "cloudflare-workers-ai", "assistant.chat");
  await adapter.generate({ messages: [{ role: "user", content: "ازيك" }], systemPrompt: "system" });
  assert.deepEqual(received.options.chat_template_kwargs, { enable_thinking: false });
  assert.equal(received.options.max_tokens, 1024);
});

test("a runtime that rejects the reasoning hint still answers without it", async () => {
  const calls = [];
  const env = {
    AI: { run: async (model, options) => {
      calls.push(options);
      if (calls.length === 1) throw new Error("unexpected field chat_template_kwargs");
      return { response: "أهلاً" };
    } },
    ZM_AI_MODEL: "@cf/zai-org/glm-4.7-flash"
  };
  const adapter = getProviderAdapter(env, "cloudflare-workers-ai", "assistant.chat");
  const result = await adapter.generate({ messages: [{ role: "user", content: "ازيك" }], systemPrompt: "system" });
  assert.deepEqual(result, { response: "أهلاً" });
  assert.equal(calls.length, 2);
  assert.equal("chat_template_kwargs" in calls[1], false);
});

test("a provider that never answers is cut off by the chat deadline", async () => {
  assert.equal(CHAT_TIMEOUT_MS <= 30000, true);
  const startedAt = Date.now();
  await assert.rejects(
    () => withDeadline(new Promise(() => {}), "cloudflare-workers-ai", 25),
    (error) => error.code === "PROVIDER_TIMEOUT" && error.retryable === true
  );
  assert.equal(Date.now() - startedAt < 5000, true);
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
