#!/usr/bin/env node
import { performance } from "node:perf_hooks";
import { readFileSync, writeFileSync } from "node:fs";

const target = process.env.CAPACITY_TARGET_URL || "";
const tokenFile = process.env.STUDENT_TOKENS_FILE || "student-capacity-tokens.json";
let base;
try { base = new URL(target); } catch { console.error("Missing Preview URL"); process.exit(2); }
if (base.protocol !== "https:" || !base.hostname.includes("preview") || !base.hostname.endsWith(".workers.dev")) {
  console.error("Safety stop: only HTTPS Preview Worker is allowed."); process.exit(2);
}
const students = JSON.parse(readFileSync(tokenFile, "utf8"));
if (!Array.isArray(students) || students.length < 2 || students.some(x => typeof x.token !== "string" || x.token.length < 20)) {
  console.error("Expected at least two independent student sessions."); process.exit(2);
}
const pdfEnabled = process.env.PDF_TEST_ENABLED === "1";
const routes = [
  {name:"profile",path:"/api/student/me",check:async r=>{const d=await r.json();return d?.success===true&&!!d?.student;}},
  {name:"materials",path:"/api/materials?subject_id=990001",check:async r=>{const d=await r.json();return d?.success===true&&Array.isArray(d?.materials)&&d.materials.some(x=>Number(x.id)===990003);}},
  {name:"purchases",path:"/api/student/purchases",check:async r=>{const d=await r.json();return d?.success===true&&Array.isArray(d?.purchases);}}
];
if (pdfEnabled) routes.push({name:"pdf_view",path:"/api/student/materials/990003/view",check:async r=>{
  if (!r.ok || !(r.headers.get("content-type")||"").includes("application/pdf")) return false;
  const bytes=new Uint8Array(await r.arrayBuffer());
  return bytes.length>100 && new TextDecoder().decode(bytes.slice(0,5))==="%PDF-";
}});
const perRoute=150, levels=[5,10,20,30,50,100,250,500];
const report={target:base.hostname,scenario:"multi-account authenticated student capacity",independent_student_accounts:students.length,distinct_tokens: new Set(students.map(x=>x.token)).size,routes:routes.map(x=>x.path),pdf_test:pdfEnabled?"executed":"skipped_storage_secret_or_fixture_unavailable",requests_per_route_per_stage:perRoute,stages:[],stopped_early:false};
if(report.distinct_tokens!==students.length){console.error("Duplicate student tokens detected.");process.exit(2);}
async function stage(concurrency){
 const jobs=routes.flatMap(route=>Array.from({length:perRoute},(_,i)=>({route,student:students[(i+routes.indexOf(route))%students.length]})));
 const stats=Object.fromEntries(routes.map(r=>[r.name,{latencies:[],errors:0,failures:[]}]));
 let next=0;const start=performance.now();
 async function worker(){while(true){const i=next++;if(i>=jobs.length)return;const {route,student}=jobs[i],t=performance.now();
  try{const response=await fetch(new URL(route.path,base),{headers:{Authorization:"Bearer "+student.token,Accept:"application/pdf, application/json","Cache-Control":"no-cache"},signal:AbortSignal.timeout(20000)});
   stats[route.name].latencies.push(performance.now()-t);
   const valid = response.ok && await route.check(response);
   if(!valid) {
    stats[route.name].errors++;
    const detail = await response.clone().text().catch(()=> "");
    stats[route.name].failures.push({status:response.status,body_preview:detail.slice(0,180)});
   }
  }catch(error){
   stats[route.name].latencies.push(performance.now()-t);
   stats[route.name].errors++;
   stats[route.name].failures.push({error_name:String(error?.name||"Error"),error_message:String(error?.message||"Request failed").slice(0,180)});
  }
 }}
 await Promise.all(Array.from({length:concurrency},worker));
 const duration=(performance.now()-start)/1000,all=Object.values(stats).flatMap(x=>x.latencies).sort((a,b)=>a-b);
 const p=q=>all.length?all[Math.min(all.length-1,Math.ceil(q*all.length)-1)]:0;
 const routesOut={};for(const r of routes){const x=stats[r.name],v=x.latencies.sort((a,b)=>a-b);routesOut[r.name]={requests:v.length,errors:x.errors,p95_ms:Number((v[Math.min(v.length-1,Math.ceil(.95*v.length)-1)]||0).toFixed(1)),failure_samples:x.failures.slice(0,5)};}
 const errors=Object.values(stats).reduce((n,x)=>n+x.errors,0),attempted=jobs.length;
 return {concurrency,attempted,duration_seconds:Number(duration.toFixed(2)),requests_per_second:Number((attempted/Math.max(duration,.001)).toFixed(2)),latency_ms:{average:Number((all.reduce((a,b)=>a+b,0)/Math.max(all.length,1)).toFixed(1)),p50:Number(p(.5).toFixed(1)),p95:Number(p(.95).toFixed(1)),max:Number((all.at(-1)||0).toFixed(1))},errors,routes:routesOut};
}
for(const level of levels){const result=await stage(level);report.stages.push(result);console.log(JSON.stringify(result));if(result.errors/result.attempted>.02||result.latency_ms.p95>5000){report.stopped_early=true;report.stop_reason=result.errors/result.attempted>.02?"error_rate_above_2_percent":"p95_above_5000ms";break;}await new Promise(r=>setTimeout(r,2500));}
writeFileSync("preview-multi-student-capacity-report.json",JSON.stringify(report,null,2));
if(report.stopped_early||report.stages.some(s=>s.errors))process.exitCode=1;
