const WORKERS_AI_ID = "cloudflare-workers-ai";
const GEMINI_ID = "google-ai-studio";
const GROQ_ID = "groq";
const NVIDIA_ID = "nvidia";
// NVIDIA's free API catalog is licensed for trial, development and research only:
// its terms say neither the service nor the generated content may be used in
// production. So the key may stay configured and the model may stay listed, but
// the adapter is not executable unless someone turns it on deliberately with
// ZM_AI_ALLOW_TRIAL_PROVIDERS=true on a non-production Worker.
const trialProvidersAllowed = (env) =>
  String((env && env.ZM_AI_ALLOW_TRIAL_PROVIDERS) || "").trim().toLowerCase() === "true";

export const DEFAULT_PROVIDER_ID = WORKERS_AI_ID;

export function normalizeProviderError(error, providerId = WORKERS_AI_ID) {
  const status = Number(error && (error.status ?? error.statusCode));
  const networkCodes = new Set(["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ECONNREFUSED"]);
  const networkFailure = Boolean(error && (
    error.name === "TypeError" || networkCodes.has(String(error.code || "").toUpperCase())
  ));
  const message = String((error && (error.message || error.error || error.detail)) || "");
  // Providers signal an exhausted free tier in the body, not only in the status:
  // Workers AI reports daily Neuron quota, others report their own limit text.
  const quotaFailure = /quota|rate.?limit|too many requests|exceeded|insufficient|neurons|capacity|limit reached/i.test(message);
  const retryable = networkFailure || quotaFailure || status === 408 || status === 425 || status === 429 || status >= 500;
  const normalized = new Error(
    retryable ? "The AI provider is temporarily unavailable." : "The AI provider rejected the request."
  );
  normalized.name = "ProviderExecutionError";
  normalized.code = retryable ? "PROVIDER_TEMPORARY_FAILURE" : "PROVIDER_REQUEST_FAILED";
  normalized.providerId = providerId;
  normalized.retryable = retryable;
  normalized.status = Number.isInteger(status) && status >= 400 && status <= 599 ? status : null;
  // Server-side only: the first words of what the provider said, for the owner's log.
  normalized.upstream = message.replace(/\s+/g, " ").slice(0, 160);
  return normalized;
}
// A chat reply must never sit on the wire for a minute. When the model has not
// answered inside this window the attempt fails and the route reports it in
// Arabic instead of leaving the user watching a spinner.
export const CHAT_TIMEOUT_MS = 25000;

export function withDeadline(promise, providerId = WORKERS_AI_ID, timeoutMs = CHAT_TIMEOUT_MS) {
  let timer = null;
  const deadline = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error("The AI provider did not answer within the deadline.");
      error.code = "PROVIDER_TIMEOUT";
      error.providerId = providerId;
      error.retryable = true;
      reject(error);
    }, timeoutMs);
  });
  return Promise.race([promise, deadline]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

const MODEL_PATTERN = /^@[a-z0-9][a-z0-9/._:-]+$/i;

function validModel(value) {
  return typeof value === "string" && value.length <= 160 && MODEL_PATTERN.test(value.trim());
}

// Provider -> model resolver. Adding a provider means adding one entry here and
// one adapter below; nothing else in the route has to change.
const PROVIDER_MODELS = {
  [WORKERS_AI_ID]: (env) => env.ZM_AI_MODEL,
  // gemini-2.5-flash answers 404 "no longer available to new users" for keys
  // created after the 2.5 retirement, and a 404 is not retryable, so every chat
  // failed over with "rejected". The current Flash-Lite answers the same prompt.
  [GEMINI_ID]: (env) => env.ZM_AI_GEMINI_MODEL || "gemini-3.5-flash-lite",
  // llama-3.3-70b-versatile was shut down on 2026-08-16; requests to the retired
  // id return 404 for free and developer tiers. gpt-oss-120b is the replacement
  // Groq names for it. (qwen/qwen3.6-27b, the other suggestion, was itself
  // retired on 2026-09-14.)
  [GROQ_ID]: (env) => env.ZM_AI_GROQ_MODEL || "openai/gpt-oss-120b",
  // NVIDIA NIM. Thinking is switched off per request, so a short question is
  // answered in a few hundred milliseconds instead of spending the whole token
  // budget on hidden reasoning and handing back an empty answer.
  [NVIDIA_ID]: (env) => env.ZM_AI_NVIDIA_MODEL || "nvidia/nemotron-3.5-lightning-30b-a3b"
};

// The other providers name their models plainly, not with the Workers AI @vendor/
// prefix, so each provider validates its own naming.
const PLAIN_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;

function validModelFor(providerId, value) {
  if (providerId === WORKERS_AI_ID) return validModel(value);
  return typeof value === "string" && value.length <= 120 && PLAIN_MODEL_PATTERN.test(value.trim());
}

export function resolveProviderModel(env, providerId) {
  const resolver = PROVIDER_MODELS[providerId];
  if (typeof resolver !== "function") return "";
  const model = resolver(env || {});
  return validModelFor(providerId, model) ? String(model).trim() : "";
}

export function listProviderIds(env = {}) {
  return createProviderRegistry(env).map((provider) => provider.id);
}

/**
 * Server-side provider registry.
 *
 * Only adapters returned here can execute. Catalog rows alone never create an
 * adapter, and credentials/bindings are never serialized into public metadata.
 * Additional vendors must implement this contract and pass their own tests
 * before being added to this registry.
 */
export function createProviderRegistry(env = {}) {
  const model = resolveProviderModel(env, WORKERS_AI_ID);
  const configured = Boolean(env.AI && typeof env.AI.run === "function" && model);

  const workersAi = {
    id: WORKERS_AI_ID,
    name: "Cloudflare Workers AI",
    status: configured ? "configured" : "unavailable",
    configured,
    executable: configured,
    capabilities: ["assistant.chat"],
    model: configured ? model : null,
    costApprovalRequired: true,
    constraints: {
      upstreamQuotasApply: true,
      providerTermsApply: true,
      thirdPartyCostsMayApply: true
    },
    ...(configured ? {
      generate: async ({ messages, systemPrompt, maxTokens = 1024, model: modelOverride, reasoning = false }) => {
        const conversation = [{ role: "system", content: systemPrompt }, ...messages];
        const activeModel = validModel(modelOverride) ? String(modelOverride).trim() : model;
        // This model reasons before it answers. Left on, a short greeting spends
        // most of the wait in hidden chain-of-thought tokens before a single
        // visible word, which is what made simple replies take a minute.
        // Thinking is off so the answer starts at once; the prompt still carries
        // the sources and the citation rules, so the answer itself is unchanged.
        try {
          return await withDeadline(env.AI.run(activeModel, {
            messages: conversation,
            max_tokens: maxTokens,
            ...(reasoning ? {} : { chat_template_kwargs: { enable_thinking: false } })
          }), WORKERS_AI_ID);
        } catch (error) {
          if (error && error.code === "PROVIDER_TIMEOUT") throw error;
          const text = String((error && (error.message || error.error || error.detail)) || "");
          // A runtime that rejects the tuning hint instead of ignoring it must not
          // cost us chat: retry once without it.
          if (/chat_template|unexpected|unknown|invalid/i.test(text)) {
            try {
              return await withDeadline(env.AI.run(activeModel, {
                messages: conversation,
                max_tokens: maxTokens
              }), WORKERS_AI_ID);
            } catch (retryError) {
              throw normalizeProviderError(retryError, WORKERS_AI_ID);
            }
          }
          throw normalizeProviderError(error, WORKERS_AI_ID);
        }
      },
      // Same model and the same tuning, but the binding hands back a stream so
      // the app can show the answer while it is still being written.
      stream: async ({ messages, systemPrompt, maxTokens = 1024, model: modelOverride, reasoning = false }) => {
        try {
          return await withDeadline(env.AI.run(validModel(modelOverride) ? String(modelOverride).trim() : model, {
            messages: [{ role: "system", content: systemPrompt }, ...messages],
            max_tokens: maxTokens,
            ...(reasoning ? {} : { chat_template_kwargs: { enable_thinking: false } }),
            stream: true
          }), WORKERS_AI_ID);
        } catch (error) {
          throw normalizeProviderError(error, WORKERS_AI_ID);
        }
      }
    } : {})
  };

  // Google AI Studio (Gemini), official free tier, key set by the owner as a secret.
  const geminiKey = typeof env.GEMINI_API_KEY === "string" ? env.GEMINI_API_KEY.trim() : "";
  const geminiModel = resolveProviderModel(env, GEMINI_ID);
  const geminiConfigured = geminiKey.length >= 12 && Boolean(geminiModel);
  const geminiGenerate = async ({ messages, systemPrompt, maxTokens = 1024, model: modelOverride }) => {
    const activeModel = validModelFor(GEMINI_ID, modelOverride) ? String(modelOverride).trim() : geminiModel;
    const contents = messages.map((message) => ({
      role: message.role === "assistant" ? "model" : "user",
      parts: [{ text: String(message.content || "") }]
    }));
    let response;
    try {
      response = await withDeadline(fetch(
        "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(activeModel) + ":generateContent",
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": geminiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents,
            generationConfig: { maxOutputTokens: maxTokens }
          })
        }
      ), GEMINI_ID);
    } catch (error) {
      throw normalizeProviderError(error, GEMINI_ID);
    }
    const raw = await response.text();
    if (!response.ok) throw normalizeProviderError({ status: response.status, message: raw }, GEMINI_ID);
    let data = {};
    try { data = JSON.parse(raw); } catch { throw normalizeProviderError({ message: "unreadable answer" }, GEMINI_ID); }
    const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    return { response: parts.map((part) => part.text || "").join("") };
  };
  const gemini = {
    id: GEMINI_ID,
    name: "Google AI Studio",
    status: geminiConfigured ? "configured" : "unavailable",
    configured: geminiConfigured,
    executable: geminiConfigured,
    capabilities: ["assistant.chat"],
    model: geminiConfigured ? geminiModel : null,
    costApprovalRequired: false,
    constraints: { upstreamQuotasApply: true, providerTermsApply: true, thirdPartyCostsMayApply: false },
    ...(geminiConfigured ? {
      generate: geminiGenerate,
      stream: async (options) => bufferedStream(await geminiGenerate(options))
    } : {})
  };

  // Groq, official free tier, OpenAI-shaped API.
  const groqKey = typeof env.GROQ_API_KEY === "string" ? env.GROQ_API_KEY.trim() : "";
  const groqModel = resolveProviderModel(env, GROQ_ID);
  const groqConfigured = groqKey.length >= 12 && Boolean(groqModel);
  const groqGenerate = async ({ messages, systemPrompt, maxTokens = 1024, model: modelOverride }) => {
    const activeModel = validModelFor(GROQ_ID, modelOverride) ? String(modelOverride).trim() : groqModel;
    let response;
    try {
      response = await withDeadline(fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + groqKey },
        body: JSON.stringify({
          model: activeModel,
          messages: [{ role: "system", content: systemPrompt }, ...messages.map((message) => ({
            role: message.role === "assistant" ? "assistant" : "user",
            content: String(message.content || "")
          }))],
          max_tokens: maxTokens
        })
      }), GROQ_ID);
    } catch (error) {
      throw normalizeProviderError(error, GROQ_ID);
    }
    const raw = await response.text();
    if (!response.ok) throw normalizeProviderError({ status: response.status, message: raw }, GROQ_ID);
    let data = {};
    try { data = JSON.parse(raw); } catch { throw normalizeProviderError({ message: "unreadable answer" }, GROQ_ID); }
    return { response: String((data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "") };
  };
  const groq = {
    id: GROQ_ID,
    name: "Groq",
    status: groqConfigured ? "configured" : "unavailable",
    configured: groqConfigured,
    executable: groqConfigured,
    capabilities: ["assistant.chat"],
    model: groqConfigured ? groqModel : null,
    costApprovalRequired: false,
    constraints: { upstreamQuotasApply: true, providerTermsApply: true, thirdPartyCostsMayApply: false },
    ...(groqConfigured ? {
      generate: groqGenerate,
      stream: async (options) => bufferedStream(await groqGenerate(options))
    } : {})
  };

  // NVIDIA NIM, official free tier, OpenAI-shaped API, key set by the owner as a secret.
  const nvidiaKey = typeof env.NVIDIA_API_KEY === "string" ? env.NVIDIA_API_KEY.trim() : "";
  const nvidiaModel = resolveProviderModel(env, NVIDIA_ID);
  const nvidiaConfigured = nvidiaKey.length >= 12 && Boolean(nvidiaModel);
  const nvidiaPost = async (payload) => {
    const response = await withDeadline(fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + nvidiaKey },
      body: JSON.stringify(payload)
    }), NVIDIA_ID);
    const raw = await response.text();
    if (!response.ok) throw normalizeProviderError({ status: response.status, message: raw }, NVIDIA_ID);
    let data = {};
    try { data = JSON.parse(raw); } catch { throw normalizeProviderError({ message: "unreadable answer" }, NVIDIA_ID); }
    return { response: String((data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "") };
  };
  const nvidiaGenerate = async ({ messages, systemPrompt, maxTokens = 1024, model: modelOverride }) => {
    const activeModel = validModelFor(NVIDIA_ID, modelOverride) ? String(modelOverride).trim() : nvidiaModel;
    const payload = {
      model: activeModel,
      messages: [{ role: "system", content: systemPrompt }, ...messages.map((message) => ({
        role: message.role === "assistant" ? "assistant" : "user",
        content: String(message.content || "")
      }))],
      max_tokens: maxTokens,
      stream: false
    };
    try {
      return await nvidiaPost({ ...payload, chat_template_kwargs: { enable_thinking: false } });
    } catch (error) {
      if (error && error.code === "PROVIDER_TIMEOUT") throw error;
      const text = String((error && (error.upstream || error.message)) || "");
      // A model that rejects the tuning hint instead of ignoring it must not cost
      // us the answer: retry once with the plain request.
      if (/chat_template|unexpected|unknown|invalid/i.test(text)) {
        try {
          return await nvidiaPost(payload);
        } catch (retryError) {
          throw normalizeProviderError(retryError, NVIDIA_ID);
        }
      }
      throw error;
    }
  };
  const nvidiaTrialOnly = nvidiaConfigured && !trialProvidersAllowed(env);
  const nvidia = {
    id: NVIDIA_ID,
    name: "NVIDIA NIM",
    status: nvidiaConfigured ? (nvidiaTrialOnly ? "trial_only" : "configured") : "unavailable",
    configured: nvidiaConfigured,
    executable: nvidiaConfigured && trialProvidersAllowed(env),
    capabilities: ["assistant.chat"],
    model: nvidiaConfigured ? nvidiaModel : null,
    costApprovalRequired: false,
    constraints: { upstreamQuotasApply: true, providerTermsApply: true, thirdPartyCostsMayApply: false },
    ...(nvidiaConfigured ? {
      generate: nvidiaGenerate,
      stream: async (options) => bufferedStream(await nvidiaGenerate(options))
    } : {})
  };

  return [workersAi, gemini, groq, nvidia];
}

// The chat route streams. These providers are called whole and handed back in the
// same shape Workers AI streams, so a provider without its own stream never costs
// the app its answer.
function bufferedStream(answer) {
  const text = String((answer && answer.response) || "");
  const pieces = text.match(/[\s\S]{1,80}/g) || [text];
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream({
    pull(controller) {
      if (index < pieces.length) {
        controller.enqueue(encoder.encode("data: " + JSON.stringify({ response: pieces[index] }) + "\n\n"));
        index += 1;
        return;
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    }
  });
}

export function getProviderAdapter(env, providerId, capability = "assistant.chat") {
  const provider = createProviderRegistry(env).find((item) =>
    item.id === providerId && item.executable && item.capabilities.includes(capability)
  );
  return provider || null;
}

export function listProviderMetadata(env) {
  return createProviderRegistry(env).map(({ generate, stream, ...metadata }) => metadata);
}

/**
 * Ordered provider chain for automatic failover.
 *
 * The order comes from the AI_PROVIDER_CHAIN Worker var (comma separated), so
 * it can change without a deploy. Any executable provider that is not named in
 * the var is appended, so a newly configured provider is never silently
 * skipped. Only adapters that are executable on this deployment are returned.
 */
export function providerChain(env = {}) {
  const executable = createProviderRegistry(env)
    .filter((provider) => provider.executable)
    .map((provider) => provider.id);
  const listed = String((env && env.AI_PROVIDER_CHAIN) || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const chain = [];
  for (const id of [...listed, ...executable]) {
    if (executable.includes(id) && !chain.includes(id)) chain.push(id);
  }
  return chain;
}
