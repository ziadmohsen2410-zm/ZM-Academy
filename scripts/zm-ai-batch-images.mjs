// Generate a batch of pictures through the ZM AI Worker in one run.
//
// The Worker already holds the model, the entitlements and the rate limit, so
// this script only has to be polite: one request at a time, wait when the
// per-minute limit says to, and stop immediately when the day's free allowance
// is spent instead of hammering a door that will not open until midnight UTC.
//
// Usage:
//   STAGING_URL=https://... BOOTSTRAP_SECRET=... PROMPTS_FILE=prompts.json \
//     node scripts/zm-ai-batch-images.mjs
//
// PROMPTS is a JSON array; each item is either a string or {name, prompt}.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const stagingUrl = String(process.env.STAGING_URL || "").replace(/\/+$/, "");
const bootstrapSecret = String(process.env.BOOTSTRAP_SECRET || "");
const outDir = process.env.OUT_DIR || "out";
const quality = process.env.QUALITY === "high" ? "high" : "standard";
const shape = ["portrait", "square", "landscape"].includes(process.env.SHAPE) ? process.env.SHAPE : "square";

if (!stagingUrl.startsWith("https://")) {
  console.error("STAGING_URL must be the https origin of the staging Worker");
  process.exit(1);
}
if (bootstrapSecret.length < 32) {
  console.error("BOOTSTRAP_SECRET is missing");
  process.exit(1);
}

async function loadPrompts() {
  const raw = process.env.PROMPTS_FILE
    ? await readFile(process.env.PROMPTS_FILE, "utf8")
    : String(process.env.PROMPTS || "");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("prompts must be a JSON array");
  return parsed.map((item, index) => {
    if (typeof item === "string") return { name: `image-${index + 1}`, prompt: item };
    if (item && typeof item.prompt === "string") {
      return { name: String(item.name || `image-${index + 1}`), prompt: item.prompt };
    }
    throw new Error(`prompt ${index + 1} has no prompt text`);
  });
}

function safeName(name) {
  return name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "image";
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function ownerToken() {
  const response = await fetch(`${stagingUrl}/api/v1/diag/session`, {
    method: "POST",
    headers: { "X-ZM-Bootstrap-Secret": bootstrapSecret }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.accessToken) {
    throw new Error(`no owner session: ${response.status} ${JSON.stringify(data).slice(0, 200)}`);
  }
  return data.accessToken;
}

async function draw(token, prompt) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await fetch(`${stagingUrl}/api/v1/ai/images`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ prompt, shape, quality })
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && typeof data.image === "string" && data.image) {
      return { image: data.image, width: data.width, height: data.height, latencyMs: data.latencyMs };
    }
    const code = data?.error?.code || `HTTP_${response.status}`;
    if (code === "QUOTA_EXHAUSTED") {
      const spent = new Error("the day's free allowance is spent; it returns after midnight UTC");
      spent.fatal = true;
      throw spent;
    }
    // The Worker allows five pictures a minute per account; the sixth answers
    // 429 and says how long to wait, so wait exactly that.
    if (response.status === 429 || code === "RATE_LIMITED") {
      const wait = Number(data?.error?.details?.retryAfterSeconds || 60);
      console.log(`   rate limited, waiting ${wait}s`);
      await sleep(wait * 1000);
      continue;
    }
    throw new Error(`${code}: ${data?.error?.message || "no image came back"}`);
  }
  throw new Error("gave up after four attempts");
}

const prompts = await loadPrompts();
await mkdir(outDir, { recursive: true });
const token = await ownerToken();
const manifest = [];
console.log(`generating ${prompts.length} picture(s) at ${quality} quality, ${shape}`);

for (const [index, item] of prompts.entries()) {
  const label = `${String(index + 1).padStart(2, "0")}-${safeName(item.name)}`;
  try {
    const result = await draw(token, item.prompt);
    const file = join(outDir, `${label}.jpg`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(result.image, "base64"));
    manifest.push({
      name: item.name,
      prompt: item.prompt,
      file,
      bytes: Buffer.from(result.image, "base64").length,
      width: result.width,
      height: result.height,
      latencyMs: result.latencyMs
    });
    console.log(`${label}: ${manifest[manifest.length - 1].bytes} bytes in ${result.latencyMs} ms`);
  } catch (error) {
    console.error(`${label} failed: ${error.message}`);
    manifest.push({ name: item.name, prompt: item.prompt, error: error.message });
    if (error.fatal) break;
  }
}

await writeFile(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
const made = manifest.filter((item) => item.file).length;
console.log(`done: ${made} of ${prompts.length} written to ${outDir}`);
if (made === 0) process.exit(1);
