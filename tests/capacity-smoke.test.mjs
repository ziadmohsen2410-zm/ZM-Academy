import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const script = new URL("../scripts/capacity-smoke.mjs", import.meta.url);

function run(args) {
  return spawnSync(process.execPath, [script.pathname, ...args], {
    encoding: "utf8",
    timeout: 5000
  });
}

test("capacity probe requires an explicit target", () => {
  const result = run([]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage:/);
});

test("capacity probe refuses the production Worker", () => {
  const result = run(["--url", "https://zm-academy-api.ziadmohsen4567.workers.dev"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Safety stop/);
});

test("capacity probe refuses a non-preview workers.dev host", () => {
  const result = run(["--url", "https://example.workers.dev"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Safety stop/);
});

test("capacity probe enforces the request ceiling", () => {
  const result = run([
    "--url", "https://zm-academy-api-preview.example.workers.dev",
    "--requests", "121"
  ]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /1 to 120/);
});

test("capacity probe enforces the concurrency ceiling", () => {
  const result = run([
    "--url", "https://zm-academy-api-preview.example.workers.dev",
    "--requests", "10",
    "--concurrency", "5"
  ]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /1 to 4/);
});
