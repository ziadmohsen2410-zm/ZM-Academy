const SYSTEM_PROMPT = "You are ZM AI, a helpful, accurate assistant. Respond in the user's language. Be clear about uncertainty. Do not claim to have used tools, browsed, or changed external data unless that actually happened.";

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

export async function runWorkersAi(env, messages) {
  if (!env.AI || typeof env.AI.run !== "function") {
    const error = new Error("Cloudflare Workers AI binding is not configured.");
    error.code = "PROVIDER_NOT_CONFIGURED";
    throw error;
  }
  const model = typeof env.ZM_AI_MODEL === "string" ? env.ZM_AI_MODEL.trim() : "";
  if (!model || model.length > 160 || !/^@[a-z0-9][a-z0-9/._:-]+$/i.test(model)) {
    const error = new Error("A valid ZM_AI_MODEL binding value is required.");
    error.code = "PROVIDER_NOT_CONFIGURED";
    throw error;
  }
  const result = await env.AI.run(model, {
    messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages],
    max_tokens: 1024
  });
  const text = typeof result === "string" ? result :
    typeof result?.response === "string" ? result.response :
    typeof result?.result?.response === "string" ? result.result.response :
    typeof result?.choices?.[0]?.message?.content === "string" ? result.choices[0].message.content : "";
  if (!text.trim()) {
    const error = new Error("The configured AI provider returned no text.");
    error.code = "EMPTY_PROVIDER_RESPONSE";
    throw error;
  }
  return { text: text.trim(), model };
}
