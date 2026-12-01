#!/usr/bin/env node
/**
 * Bounded, staged load check for the isolated ZM Academy Preview Worker.
 * GET-only: probes /api/health. Never targets production.
 */
import { performance } from "node:perf_hooks";
import { writeFileSync } from "node:fs";

const target = process.env.CAPACITY_TARGET_URL || "";
let base;
try { base = new URL(target); } catch { console.error("Missing or invalid CAPACITY_TARGET_URL"); process.exit(2); }
if (base.protocol !== "https:" || !base.hostname.endsWith(".workers.dev") ||
    !base.hostname.includes("preview") || base.pathname !== "/" ||
    base.search || base.hash || base.username || base.password) {
  console.error("Safety stop: target must be an HTTPS Preview *.workers.dev host, with no path/query.");
  process.exit(2);
}

const endpoint = new URL("/api/health", base).toString();
const levels = [10, 25, 50, 100];
const requestsPerLevel = 200;
const report = { target: base.hostname, endpoint: "/api/health", requests_per_level: requestsPerLevel, stages: [], stopped_early: false };

async function runStage(concurrency) {
  const latencies = [];
  let next = 0, failures = 0, unhealthy = 0;
  const started = performance.now();
  async function worker() {
    while (true) {
      const index = next++;
      if (index >= requestsPerLevel) return;
      const t0 = performance.now();
      try {
        const response = await fetch(endpoint, {
          method: "GET",
          headers: { accept: "application/json", "cache-control": "no-cache" },
          signal: AbortSignal.timeout(10000)
        });
        latencies.push(performance.now() - t0);
        if (!response.ok) failures++;
        let body;
        try { body = await response.json(); } catch { failures++; continue; }
        if (body?.success !== true || body?.database !== "connected") unhealthy++;
      } catch {
        failures++;
        latencies.push(performance.now() - t0);
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const elapsed = (performance.now() - started) / 1000;
  latencies.sort((a,b) => a-b);
  const pct = p => latencies.length ? latencies[Math.min(latencies.length - 1, Math.ceil(p * latencies.length) - 1)] : 0;
  const avg = latencies.length ? latencies.reduce((a,b) => a+b,0) / latencies.length : 0;
  return {
    concurrency, attempted: requestsPerLevel, measured: latencies.length,
    duration_seconds: Number(elapsed.toFixed(2)),
    requests_per_second: Number((requestsPerLevel / Math.max(elapsed,0.001)).toFixed(2)),
    latency_ms: { average: Number(avg.toFixed(1)), p50: Number(pct(.50).toFixed(1)), p95: Number(pct(.95).toFixed(1)), max: Number((latencies.at(-1)||0).toFixed(1)) },
    failures, unhealthy_database_responses: unhealthy
  };
}

for (const level of levels) {
  const result = await runStage(level);
  report.stages.push(result);
  console.log(JSON.stringify(result));
  const errorRate = (result.failures + result.unhealthy_database_responses) / result.attempted;
  if (errorRate > 0.02 || result.latency_ms.p95 > 2500) {
    report.stopped_early = true;
    report.stop_reason = errorRate > 0.02 ? "error_rate_above_2_percent" : "p95_above_2500ms";
    console.error("Stopping escalation: safety threshold reached.");
    break;
  }
  await new Promise(resolve => setTimeout(resolve, 3000));
}
writeFileSync("preview-capacity-report.json", JSON.stringify(report, null, 2));
if (report.stopped_early || report.stages.some(s => s.failures || s.unhealthy_database_responses)) process.exitCode = 1;
