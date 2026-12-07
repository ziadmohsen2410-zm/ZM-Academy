const WORKERS_AI_ID = "cloudflare-workers-ai";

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
  [WORKERS_AI_ID]: (env) => env.ZM_AI_MODEL
};

export function resolveProviderModel(env, providerId) {
  const resolver = PROVIDER_MODELS[providerId];
  if (typeof resolver !== "function") return "";
  const model = resolver(env || {});
  return validModel(model) ? String(model).trim() : "";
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

  return [workersAi];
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
