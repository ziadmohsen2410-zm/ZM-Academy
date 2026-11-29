#!/usr/bin/env node
/**
 * Low-impact capacity baseline for the isolated Preview Worker only.
 * It probes GET /api/health (including the Preview D1 health check).
 * It intentionally refuses production hosts and has strict request/concurrency caps.
 */
import { performance } from "node:perf_hooks";

function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const target = arg("--url", process.env.CAPACITY_TARGET_URL || "");
const requests = Number(arg("--requests", "60"));
const concurrency = Number(arg("--concurrency", "4"));

if (!target) {
  console.error("Usage: npm run capacity:smoke -- --url https://<preview-worker>.workers.dev");
  process.exit(2);
}
let base;
try { base = new URL(target); } catch {
  console.error("Invalid target URL.");
  process.exit(2);
}
if (base.protocol !== "https:" || !base.hostname.endsWith(".workers.dev") ||
    !base.hostname.includes("preview") || base.pathname !== "/" ||
    base.search || base.hash || base.username || base.password) {
  console.error("Safety stop: target must be an HTTPS *.workers.dev Preview hostname containing 'preview', with no path/query.");
  process.exit(2);
}
if (!Number.isInteger(requests) || requests < 1 || requests > 120) {
  console.error("--requests must be an integer from 1 to 120.");
  process.exit(2);
}
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4 || concurrency > requests) {
  console.error("--concurrency must be an integer from 1 to 4 and no greater than --requests.");
  process.exit(2);
}

const endpoint = new URL("/api/health", base).toString();
const samples = [];
let next = 0;
let failures = 0;
let unhealthy = 0;
const started = performance.now();

async function worker() {
  while (true) {
    const index = next++;
    if (index >= requests) return;
    const start = performance.now();
    try {
      const response = await fetch(endpoint, {
        method: "GET",
        headers: { "accept": "application/json", "cache-control": "no-cache" },
        signal: AbortSignal.timeout(15000)
      });
      const elapsed = performance.now() - start;
      samples.push(elapsed);
      if (!response.ok) failures++;
      let body;
      try { body = await response.json(); } catch { failures++; continue; }
      if (body?.success !== true || body?.database !== "connected") unhealthy++;
    } catch (error) {
      failures++;
      samples.push(performance.now() - start);
      console.error(`Request ${index + 1} failed: ${error?.message || "network error"}`);
    }
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()));
const duration = (performance.now() - started) / 1000;
samples.sort((a, b) => a - b);
const percentile = (p) => samples.length ? samples[Math.min(samples.length - 1, Math.ceil(p * samples.length) - 1)] : 0;
const avg = samples.length ? samples.reduce((sum, value) => sum + value, 0) / samples.length : 0;
const result = {
  target: base.hostname,
  endpoint: "/api/health",
  requests_attempted: requests,
  responses_measured: samples.length,
  concurrency,
  duration_seconds: Number(duration.toFixed(2)),
  requests_per_second: Number((requests / Math.max(duration, 0.001)).toFixed(2)),
  latency_ms: {
    average: Number(avg.toFixed(1)),
    p50: Number(percentile(0.50).toFixed(1)),
    p95: Number(percentile(0.95).toFixed(1)),
    max: Number((samples.at(-1) || 0).toFixed(1))
  },
  http_or_network_failures: failures,
  unhealthy_database_responses: unhealthy
};
console.log(JSON.stringify(result, null, 2));
if (failures || unhealthy) process.exitCode = 1;
