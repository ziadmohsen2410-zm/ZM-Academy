import { DEFAULT_PROVIDER_ID, getProviderAdapter, resolveProviderModel } from "./provider_registry.js";

export const SYSTEM_PROMPT = "You are ZM AI, a helpful, accurate assistant. Respond in the user's language. Be clear about uncertainty. Do not claim to have used tools, browsed, or changed external data unless that actually happened.";

export function normalizeChatMessages(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 20) {
    throw new TypeError("messages must contain between 1 and 20 entries");
  }
  let total = 0;
  const messages = input.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new TypeError("each message must be an object");
    }
    if (item.role !== "user" && item.role !== "assistant") {
      throw new TypeError("message role must be user or assistant");
    }
    if (typeof item.content !== "string") {
      throw new TypeError("message content must be text");
    }
    const content = item.content.trim();
    if (!content || content.length > 6000) {
      throw new TypeError("message content must contain 1 to 6000 characters");
    }
    total += content.length;
    return { role: item.role, content };
  });
  if (total > 12000) throw new TypeError("conversation exceeds the 12000 character limit");
  if (!messages.some((message) => message.role === "user")) {
    throw new TypeError("at least one user message is required");
  }
  return messages;
}

export async function runProvider(env, providerId, messages, options = {}) {
  const systemPrompt = typeof options.systemPrompt === "string" ? options.systemPrompt : SYSTEM_PROMPT;
  const maxTokens = Number.isInteger(options.maxTokens) ? options.maxTokens : 1024;
  const adapter = getProviderAdapter(env, providerId, "assistant.chat");
  if (!adapter) {
    const error = new Error(`${providerId} is not configured as an executable provider.`);
    error.code = "PROVIDER_NOT_CONFIGURED";
    throw error;
  }
  const model = resolveProviderModel(env, providerId);
  const result = await adapter.generate({ messages, systemPrompt, maxTokens });
  const text = typeof result === "string" ? result :
    typeof result?.response === "string" ? result.response :
    typeof result?.result?.response === "string" ? result.result.response :
    typeof result?.choices?.[0]?.message?.content === "string" ? result.choices[0].message.content : "";
  if (!text.trim()) {
    const error = new Error("The configured AI provider returned no text.");
    error.code = "EMPTY_PROVIDER_RESPONSE";
    throw error;
  }
  return { text: text.trim(), model, providerId };
}

export async function runWorkersAi(env, messages) {
  return runProvider(env, DEFAULT_PROVIDER_ID, messages);
}

/**
 * Numbered web sources for the model, with a citation requirement and one
 * optional page fetch. The model asks for a page by replying with a single
 * FETCH line; the caller fetches it once and answers again with the text.
 */
export function buildSourcedSystemPrompt(sources, options = {}) {
  const lines = [
    SYSTEM_PROMPT,
    "",
    "Web search results are provided below as numbered sources. Use them when they are relevant and cite them inline as [1], [2] and so on. Never cite a source you were not given and never invent a URL. If the sources do not answer the question, say so plainly and answer from general knowledge without citations.",
    ""
  ];
  for (const source of sources) {
    lines.push(`[${source.index}] ${source.title}`);
    lines.push(`URL: ${source.url}`);
    lines.push(source.snippet);
    lines.push("");
  }
  if (options.pageUrl && options.pageText) {
    lines.push(`Full text of ${options.pageUrl}, already fetched. Use it and do not ask for another page.`);
    lines.push(options.pageText);
    lines.push("");
    lines.push("Answer now, citing the sources you used.");
  } else {
    lines.push("If these snippets are not enough and you need the full text of exactly one listed source, reply with a single line and nothing else: FETCH: <url of that source>");
  }
  return lines.join("\n");
}

export function parseFetchDirective(text) {
  const match = String(text || "").trim().match(/^FETCH:\s*(\S+)$/);
  return match ? match[1] : null;
}
