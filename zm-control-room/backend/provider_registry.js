const WORKERS_AI_ID = "cloudflare-workers-ai";
const MODEL_PATTERN = /^@[a-z0-9][a-z0-9/._:-]+$/i;

function validModel(value) {
  return typeof value === "string" && value.length <= 160 && MODEL_PATTERN.test(value.trim());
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
  const model = typeof env.ZM_AI_MODEL === "string" ? env.ZM_AI_MODEL.trim() : "";
  const configured = Boolean(env.AI && typeof env.AI.run === "function" && validModel(model));

  const workersAi = {
    id: WORKERS_AI_ID,
    name: "Cloudflare Workers AI",
    status: configured ? "configured" : "unavailable",
    configured,
    executable: configured,
    capabilities: ["assistant.chat"],
    costApprovalRequired: true,
    constraints: {
      upstreamQuotasApply: true,
      providerTermsApply: true,
      thirdPartyCostsMayApply: true
    },
    ...(configured ? {
      generate: async ({ messages, systemPrompt, maxTokens = 1024 }) =>
        env.AI.run(model, {
          messages: [{ role: "system", content: systemPrompt }, ...messages],
          max_tokens: maxTokens
        })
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
  return createProviderRegistry(env).map(({ generate, ...metadata }) => metadata);
}
