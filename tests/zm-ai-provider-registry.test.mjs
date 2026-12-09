import test from "node:test";
import assert from "node:assert/strict";
import {
  CHAT_TIMEOUT_MS,
  createProviderRegistry,
  getProviderAdapter,
  listProviderMetadata,
  normalizeProviderError,
  providerChain,
  withDeadline
} from "../zm-control-room/backend/provider_registry.js";
import { SHORT_MESSAGE_MAX_CHARS, SYSTEM_PROMPT, classifyRequest } from "../zm-control-room/backend/ai_gateway.js";

test("provider registry exposes only configured server-side adapters", () => {
  const registry = createProviderRegistry({});
  assert.equal(registry.length, 4);
  assert.equal(registry[0].id, "cloudflare-workers-ai");
  assert.equal(registry[0].configured, false);
  assert.equal(registry[0].executable, false);
  assert.equal(getProviderAdapter({}, "cloudflare-workers-ai"), null);
  assert.equal(getProviderAdapter({}, "nvidia"), null);
});

test("configured Workers AI adapter supports chat only and keeps credentials private", () => {
  const env = {
    AI: { run: async () => ({ response: "ok" }) },
    ZM_AI_MODEL: "@cf/test-model",
    API_KEY: "must-never-be-returned"
  };
  const registry = createProviderRegistry(env);
  assert.equal(registry.length, 4);
  assert.equal(registry[0].configured, true);
  assert.equal(registry[0].executable, true);
  assert.deepEqual(registry[0].capabilities, ["assistant.chat"]);
  assert.equal(registry[0].costApprovalRequired, true);

  const metadata = listProviderMetadata(env);
  assert.equal(metadata.length, 4);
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

test("every provider is listed with its model and none is executable without its key", () => {
  const registry = createProviderRegistry({});
  assert.deepEqual(registry.map((provider) => provider.id), ["cloudflare-workers-ai", "google-ai-studio", "groq", "nvidia"]);
  for (const provider of registry) {
    assert.equal(provider.configured, false);
    assert.equal(provider.executable, false);
    assert.equal(provider.model, null);
  }
});

test("the defaults are model ids that are still served today", () => {
  const env = {
    GEMINI_API_KEY: "gemini-key-long-enough",
    GROQ_API_KEY: "groq-key-long-enough",
    NVIDIA_API_KEY: "nvapi-test-key-0123456789"
  };
  const registry = createProviderRegistry(env);
  const modelOf = (id) => registry.find((provider) => provider.id === id).model;
  // gemini-2.5-flash answers 404 for keys made after the 2.5 retirement, and
  // llama-3.3-70b-versatile was shut down on 2026-08-16.
  assert.equal(modelOf("google-ai-studio"), "gemini-3.5-flash-lite");
  assert.equal(modelOf("groq"), "openai/gpt-oss-120b");
  assert.equal(modelOf("nvidia"), "nvidia/nemotron-3.5-lightning-30b-a3b");
});

test("the NVIDIA adapter calls NIM with the key in the header and thinking off", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return new Response(JSON.stringify({ choices: [{ message: { content: "أهلاً يا زياد" } }] }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const env = { NVIDIA_API_KEY: "nvapi-test-key-0123456789", ZM_AI_ALLOW_TRIAL_PROVIDERS: "true" };
    const adapter = getProviderAdapter(env, "nvidia", "assistant.chat");
    const result = await adapter.generate({
      messages: [{ role: "user", content: "ازيك" }],
      systemPrompt: "system",
      maxTokens: 300
    });
    assert.deepEqual(result, { response: "أهلاً يا زياد" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://integrate.api.nvidia.com/v1/chat/completions");
    assert.equal(calls[0].options.headers.authorization, "Bearer nvapi-test-key-0123456789");
    const body = JSON.parse(calls[0].options.body);
    assert.equal(body.model, "nvidia/nemotron-3.5-lightning-30b-a3b");
    assert.equal(body.max_tokens, 300);
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
    assert.deepEqual(body.messages[0], { role: "system", content: "system" });
    assert.deepEqual(body.messages[1], { role: "user", content: "ازيك" });
    // The key is never part of what the app can read.
    assert.equal(JSON.stringify(listProviderMetadata(env)).includes("nvapi-test-key"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("an NVIDIA model that rejects the thinking hint still answers", async () => {
  const bodies = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    bodies.push(JSON.parse(options.body));
    if (bodies.length === 1) {
      return new Response(JSON.stringify({ error: { message: "unknown field chat_template_kwargs" } }), { status: 400 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: "تمام" } }] }), { status: 200 });
  };
  try {
    const adapter = getProviderAdapter(
      { NVIDIA_API_KEY: "nvapi-test-key-0123456789", ZM_AI_ALLOW_TRIAL_PROVIDERS: "true" },
      "nvidia"
    );
    const result = await adapter.generate({ messages: [{ role: "user", content: "ازيك" }], systemPrompt: "system" });
    assert.deepEqual(result, { response: "تمام" });
    assert.equal(bodies.length, 2);
    assert.equal("chat_template_kwargs" in bodies[1], false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a retired model id is reported as a rejection, not a retry", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    error: { code: 404, message: "models/gemini-2.5-flash is no longer available to new users" }
  }), { status: 404 });
  try {
    const adapter = getProviderAdapter({ GEMINI_API_KEY: "gemini-key-long-enough" }, "google-ai-studio");
    await assert.rejects(
      () => adapter.generate({ messages: [{ role: "user", content: "ازيك" }], systemPrompt: "system" }),
      (error) => error.code === "PROVIDER_REQUEST_FAILED" && error.retryable === false && error.status === 404
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the NVIDIA free endpoint is trial-only, so it is not executable unless it is switched on", () => {
  // NVIDIA's terms allow their free catalog for trials only: neither the service
  // nor its output may be used in production. A key alone must not put it live.
  const withKey = { NVIDIA_API_KEY: "nvapi-test-key-0123456789" };
  assert.equal(getProviderAdapter(withKey, "nvidia"), null);
  assert.equal(providerChain({ ...withKey, AI_PROVIDER_CHAIN: "google-ai-studio,nvidia" }).includes("nvidia"), false);
  const metadata = listProviderMetadata(withKey).find((provider) => provider.id === "nvidia");
  assert.equal(metadata.status, "trial_only");
  assert.equal(metadata.executable, false);

  const allowed = { ...withKey, ZM_AI_ALLOW_TRIAL_PROVIDERS: "true" };
  assert.notEqual(getProviderAdapter(allowed, "nvidia"), null);
  assert.equal(providerChain({ ...allowed, AI_PROVIDER_CHAIN: "google-ai-studio,nvidia" }).includes("nvidia"), true);
});

test("the chain follows AI_PROVIDER_CHAIN and appends providers it does not name", () => {
  const env = {
    AI: { run: async () => ({ response: "ok" }) },
    ZM_AI_MODEL: "@cf/test-model",
    GEMINI_API_KEY: "gemini-key-long-enough",
    NVIDIA_API_KEY: "nvapi-test-key-0123456789",
    AI_PROVIDER_CHAIN: "google-ai-studio,nvidia",
    // This test is about chain order, so the trial-only provider is switched on
    // here; whether it is on by default is a separate test.
    ZM_AI_ALLOW_TRIAL_PROVIDERS: "true"
  };
  assert.deepEqual(providerChain(env), ["google-ai-studio", "nvidia", "cloudflare-workers-ai"]);
  // A provider with no key is skipped even when the chain names it.
  const withoutGroqKey = {
    AI: { run: async () => ({ response: "ok" }) },
    ZM_AI_MODEL: "@cf/test-model",
    AI_PROVIDER_CHAIN: "groq,cloudflare-workers-ai"
  };
  assert.deepEqual(providerChain(withoutGroqKey), ["cloudflare-workers-ai"]);
});
