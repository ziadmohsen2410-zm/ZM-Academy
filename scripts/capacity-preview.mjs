#!/usr/bin/env node
/**
 * Read-only, database-backed Preview capacity test.
 * Only GET endpoints are used. The target must be the isolated Preview Worker.
 * Hard limits: 1,000 requests per stage and 50 concurrent requests.
 */
import { performance } from "node:perf_hooks";
function arg(name, fallback) { const i=process.argv.indexOf(name); return i>=0?process.argv[i+1]:fallback; }
const target=arg("--url",process.env.CAPACITY_TARGET_URL||"");
const requests=Number(arg("--requests","250"));
const concurrency=Number(arg("--concurrency","10"));
if(!target){console.error("Usage: node scripts/capacity-preview.mjs --url https://<preview>.workers.dev");process.exit(2);}
let base;try{base=new URL(target);}catch{console.error("Invalid target URL.");process.exit(2);}
if(base.protocol!=="https:"||!base.hostname.endsWith(".workers.dev")||!base.hostname.includes("preview")||base.pathname!=="/"||base.search||base.hash||base.username||base.password){console.error("Safety stop: target must be an HTTPS Preview *.workers.dev hostname with no path/query.");process.exit(2);}
if(!Number.isInteger(requests)||requests<1||requests>1000){console.error("--requests must be an integer from 1 to 1000.");process.exit(2);}
if(!Number.isInteger(concurrency)||concurrency<1||concurrency>50||concurrency>requests){console.error("--concurrency must be an integer from 1 to 50 and no greater than --requests.");process.exit(2);}
// Read-only GET routes backed by Preview D1. No accounts, orders, exams, or attendance are created.
const endpoints=["/api/health","/api/public/settings","/api/public/sponsored-posts","/api/public/ads?placement=home","/api/public/pages/home"];
const samples=[];let next=0,failures=0,unhealthy=0;const started=performance.now();
async function worker(){while(true){const index=next++;if(index>=requests)return;const path=endpoints[index%endpoints.length];const start=performance.now();try{const response=await fetch(new URL(path,base),{method:"GET",headers:{"accept":"application/json","cache-control":"no-cache"},signal:AbortSignal.timeout(20000)});samples.push(performance.now()-start);if(!response.ok)failures++;let body;try{body=await response.json();}catch{failures++;continue;}if(body?.success!==true)unhealthy++;if(path==="/api/health"&&body?.database!=="connected")unhealthy++;}catch(error){failures++;samples.push(performance.now()-start);console.error(`Request ${index+1} (${path}) failed: ${error?.message||"network error"}`);}}}
await Promise.all(Array.from({length:concurrency},()=>worker()));
const duration=(performance.now()-started)/1000;samples.sort((a,b)=>a-b);
const percentile=p=>samples.length?samples[Math.min(samples.length-1,Math.ceil(p*samples.length)-1)]:0;
const avg=samples.length?samples.reduce((s,v)=>s+v,0)/samples.length:0;
console.log(JSON.stringify({target:base.hostname,request_profile:"read-only public API + Preview D1",endpoints,requests_attempted:requests,responses_measured:samples.length,concurrency,duration_seconds:Number(duration.toFixed(2)),requests_per_second:Number((requests/Math.max(duration,.001)).toFixed(2)),latency_ms:{average:Number(avg.toFixed(1)),p50:Number(percentile(.5).toFixed(1)),p95:Number(percentile(.95).toFixed(1)),max:Number((samples.at(-1)||0).toFixed(1))},http_or_network_failures:failures,unhealthy_api_responses:unhealthy},null,2));
if(failures||unhealthy)process.exitCode=1;
