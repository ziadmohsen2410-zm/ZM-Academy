// Measures time-to-first-token and total time per candidate model, with the user's own Gemini key.
// Usage: AI_KEY_FILE=/path/to/key node tests/ai-latency.mjs --list
//        AI_KEY_FILE=/path/to/key node tests/ai-latency.mjs --models a,b --runs 2
import fs from 'node:fs';

const BASE = process.env.AI_BASE || 'https://generativelanguage.googleapis.com/v1beta/openai';
const KEY = fs.readFileSync(process.env.AI_KEY_FILE, 'utf8').trim();
const PROMPT = process.env.AI_PROMPT || 'اشرح لي قانون نيوتن الأول ببساطة وبمثال من حياتي اليومية.';
const args = process.argv.slice(2);
const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const RUNS = Number(arg('--runs', '2'));

async function listModels() {
  const r = await fetch(BASE + '/models', { headers: { Authorization: 'Bearer ' + KEY } });
  const body = await r.text();
  if (!r.ok) throw new Error('models ' + r.status + ' ' + body.slice(0, 200));
  return (JSON.parse(body).data || []).map((m) => m.id);
}

async function measure(model) {
  const rows = [];
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    let r;
    try {
      r = await fetch(BASE + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: PROMPT }], max_tokens: 500, stream: true, temperature: 0.4 }),
      });
    } catch (e) {
      rows.push({ ok: false, error: String(e.message || e) });
      break;
    }
    if (!r.ok) { rows.push({ ok: false, status: r.status, error: (await r.text()).slice(0, 160) }); break; }
    let first = null, text = '', buf = '';
    const dec = new TextDecoder();
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const p = line.slice(5).trim();
        if (!p || p === '[DONE]') continue;
        let d; try { d = JSON.parse(p); } catch { continue; }
        const delta = d.choices?.[0]?.delta?.content;
        if (delta) { if (first === null) first = performance.now() - t0; text += delta; }
      }
    }
    const total = performance.now() - t0;
    rows.push({
      ok: true,
      ttft_s: +(first === null ? -1 : first / 1000).toFixed(2),
      total_s: +(total / 1000).toFixed(2),
      chars: text.length,
      arabic: /[\u0600-\u06FF]/.test(text),
      sample: text.replace(/\s+/g, ' ').slice(0, 50),
    });
  }
  return rows;
}

const models = arg('--models', '') ? arg('--models', '').split(',').map((s) => s.trim()).filter(Boolean) : null;
if (args.includes('--list')) {
  const all = await listModels();
  console.log(JSON.stringify({ count: all.length, models: all }, null, 1));
  process.exit(0);
}
if (!models) { console.error('pass --list or --models a,b'); process.exit(2); }

const out = [];
for (const m of models) {
  const rows = await measure(m);
  const ok = rows.filter((r) => r.ok);
  const avg = (k) => ok.length ? +(ok.reduce((s, r) => s + r[k], 0) / ok.length).toFixed(2) : null;
  const rec = { model: m, runs: rows.length, ok: ok.length, ttft_s: avg('ttft_s'), total_s: avg('total_s'), chars: avg('chars'), arabic: ok.every((r) => r.arabic), sample: ok[0]?.sample || '', errors: rows.filter((r) => !r.ok).map((r) => r.status || r.error) };
  out.push(rec);
  console.log([m, 'ttft=' + rec.ttft_s, 'total=' + rec.total_s, 'chars=' + rec.chars, 'ok=' + rec.ok + '/' + rec.runs, rec.errors.length ? 'err=' + rec.errors.join('|') : ''].join(' '));
}
const good = out.filter((r) => r.ok && r.arabic && r.chars > 80 && r.ttft_s > 0).sort((a, b) => a.ttft_s - b.ttft_s);
console.log('RECOMMENDED:', good.length ? good[0].model + ' (ttft ' + good[0].ttft_s + 's, total ' + good[0].total_s + 's)' : 'none qualified');
