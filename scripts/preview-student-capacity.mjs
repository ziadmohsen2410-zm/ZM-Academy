#!/usr/bin/env node
/**
 * Authenticated student read-journey capacity test for isolated Preview only.
 * GET-only application routes; bounded request count and concurrency.
 */
import { performance } from "node:perf_hooks";
import { writeFileSync } from "node:fs";

const target = process.env.CAPACITY_TARGET_URL || "";
const token = process.env.STUDENT_TEST_TOKEN || "";
let base;
try { base = new URL(target); } catch { console.error("Missing/invalid Preview URL"); process.exit(2); }
if (base.protocol !== "https:" || !base.hostname.endsWith(".workers.dev") ||
    !base.hostname.includes("preview") || base.pathname !== "/" || base.search || base.hash) {
  console.error("Safety stop: only an HTTPS Preview workers.dev origin is allowed.");
  process.exit(2);
}
if (token.length < 20) { console.error("Missing authenticated Preview student token."); process.exit(2); }

const routes = [
  { name: "student_profile", path: "/api/student/me", validate: d => d?.success === true && !!d?.student },
  { name: "student_materials", path: "/api/materials?subject_id=990001", validate: d => d?.success === true && Array.isArray(d?.materials) && d.materials.some(x => Number(x.id) === 990003) },
  { name: "student_purchases", path: "/api/student/purchases", validate: d => d?.success === true && Array.isArray(d?.purchases) }
];
const requestsPerRoute = 60;
const levels = [5, 10, 20, 30];
const report = { target: base.hostname, scenario: "authenticated student GET journey", routes: routes.map(x=>x.path), requests_per_route_per_stage: requestsPerRoute, stages: [], stopped_early: false };

async function runStage(concurrency) {
  const jobs = routes.flatMap(route => Array.from({length:requestsPerRoute}, () => route));
  const latency = Object.fromEntries(routes.map(r => [r.name, []]));
  const errors = Object.fromEntries(routes.map(r => [r.name, 0]));
  let next = 0;
  const started = performance.now();
  async function worker() {
    while (true) {
      const index = next++;
      if (index >= jobs.length) return;
      const route = jobs[index];
      const t0 = performance.now();
      try {
        const response = await fetch(new URL(route.path, base), {
          method: "GET",
          headers: { Authorization: "Bearer " + token, Accept: "application/json", "Cache-Control": "no-cache" },
          signal: AbortSignal.timeout(10000)
        });
        const elapsed = performance.now() - t0;
        latency[route.name].push(elapsed);
        if (!response.ok) { errors[route.name]++; continue; }
        let data;
        try { data = await response.json(); } catch { errors[route.name]++; continue; }
        if (!route.validate(data)) errors[route.name]++;
      } catch {
        latency[route.name].push(performance.now() - t0);
        errors[route.name]++;
      }
    }
  }
  await Promise.all(Array.from({length:concurrency}, () => worker()));
  const duration = (performance.now() - started) / 1000;
  const all = Object.values(latency).flat().sort((a,b)=>a-b);
  const totalErrors = Object.values(errors).reduce((a,b)=>a+b,0);
  const percentile = p => all.length ? all[Math.min(all.length-1, Math.ceil(p*all.length)-1)] : 0;
  const routeStats = {};
  for (const route of routes) {
    const values = latency[route.name].sort((a,b)=>a-b);
    routeStats[route.name] = {
      requests: values.length, errors: errors[route.name],
      p95_ms: Number((values.length ? values[Math.min(values.length-1,Math.ceil(.95*values.length)-1)] : 0).toFixed(1))
    };
  }
  return {
    concurrency, attempted: jobs.length, duration_seconds: Number(duration.toFixed(2)),
    requests_per_second: Number((jobs.length/Math.max(duration,.001)).toFixed(2)),
    latency_ms: {
      average: Number((all.reduce((a,b)=>a+b,0)/Math.max(all.length,1)).toFixed(1)),
      p50: Number(percentile(.50).toFixed(1)), p95: Number(percentile(.95).toFixed(1)),
      max: Number((all.at(-1)||0).toFixed(1))
    },
    errors: totalErrors, routes: routeStats
  };
}

for (const level of levels) {
  const result = await runStage(level);
  report.stages.push(result);
  console.log(JSON.stringify(result));
  const errorRate = result.errors / result.attempted;
  if (errorRate > 0.02 || result.latency_ms.p95 > 2000) {
    report.stopped_early = true;
    report.stop_reason = errorRate > 0.02 ? "error_rate_above_2_percent" : "p95_above_2000ms";
    console.error("Stopping escalation: student-journey safety threshold reached.");
    break;
  }
  await new Promise(resolve => setTimeout(resolve, 3000));
}
writeFileSync("preview-student-capacity-report.json", JSON.stringify(report,null,2));
if (report.stopped_early || report.stages.some(s=>s.errors>0)) process.exitCode=1;
