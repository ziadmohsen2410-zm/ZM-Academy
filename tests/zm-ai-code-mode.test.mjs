import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { CODE_SYSTEM_PROMPT, SYSTEM_PROMPT, chatSystemPrompt } from "../zm-control-room/backend/ai_gateway.js";

test("code mode is the same assistant with one extra permission", () => {
  assert.equal(chatSystemPrompt("general"), SYSTEM_PROMPT);
  assert.equal(chatSystemPrompt("code"), CODE_SYSTEM_PROMPT);
  // Anything unknown falls back to the ordinary assistant, never to code mode.
  assert.equal(chatSystemPrompt(undefined), SYSTEM_PROMPT);
  assert.equal(chatSystemPrompt("CODE"), SYSTEM_PROMPT);
  // The code prompt still carries every rule of the plain one.
  assert.ok(CODE_SYSTEM_PROMPT.startsWith(SYSTEM_PROMPT));
});

test("the code prompt asks for fenced blocks and refuses to pretend it ran anything", () => {
  assert.match(CODE_SYSTEM_PROMPT, /fenced block/);
  assert.match(CODE_SYSTEM_PROMPT, /three backticks/);
  assert.match(CODE_SYSTEM_PROMPT, /cannot run it/);
  assert.match(CODE_SYSTEM_PROMPT, /no other markdown/);
  // It must never advertise another tool or model.
  assert.equal(/claude|chatgpt|openai|copilot|gemini/i.test(CODE_SYSTEM_PROMPT), false);
});

test("the chat route reads the mode, keeps code off the streaming fast path and budgets for it", () => {
  const source = fs.readFileSync(new URL("../zm-control-room/backend/worker.js", import.meta.url), "utf8");
  assert.match(source, /const mode = input && input\.mode === "code" \? "code" : "general";/);
  assert.match(source, /const requestSystemPrompt = chatSystemPrompt\(mode\);/);
  assert.match(source, /!codeMode && planForRequest\.reasoning === false/);
  assert.match(source, /Math\.max\(plan\.maxTokens, 1600\)/);
  assert.match(source, /systemPrompt: requestSystemPrompt,/);
  assert.match(source, /systemPrompt: sources\.length \? buildSourcedSystemPrompt\(sources\) : requestSystemPrompt,/);
  assert.match(source, /output: generated\.text,\n          mode,/);
});

test("the staging config turns the trial provider on deliberately and says when it must go off", () => {
  const toml = fs.readFileSync(
    new URL("../zm-control-room/worker-deploy/wrangler.toml", import.meta.url), "utf8"
  );
  const chain = (toml.match(/^AI_PROVIDER_CHAIN = "(.*)"$/m) || [])[1] || "";
  assert.ok(chain.length > 0, "AI_PROVIDER_CHAIN must be set");
  // Ziad's staging build is a test, so NVIDIA may answer there.
  assert.equal(chain.split(",").includes("nvidia"), true);
  assert.match(toml, /^ZM_AI_ALLOW_TRIAL_PROVIDERS = "true"$/m);
  // The config itself has to carry the condition for turning it back off, so it
  // cannot be lost between sessions.
  assert.match(toml, /STAGING ONLY/);
  assert.match(toml, /must be "false" before real/);
});
