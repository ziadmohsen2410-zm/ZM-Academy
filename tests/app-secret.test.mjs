import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { normalizeServiceAccount } from "../scripts/write-app-secret.mjs";
import { decodeSecretJson } from "../scripts/secret-json.mjs";

const read = (name) => fs.readFileSync(path.join(import.meta.dirname, "..", name), "utf8");
const account = {
  type: "service_account",
  project_id: "zm-academy-zm24",
  private_key_id: "abc123",
  private_key: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----\n",
  client_email: "firebase-adminsdk@zm-academy-zm24.iam.gserviceaccount.com",
  client_id: "1234567890",
  token_uri: "https://oauth2.googleapis.com/token",
};

test("the key is accepted exactly as the console downloads it", () => {
  const { json, projectId } = normalizeServiceAccount(JSON.stringify(account, null, 2));
  assert.equal(projectId, "zm-academy-zm24");
  assert.equal(JSON.parse(json).private_key, account.private_key);
});

test("a base64 paste still works, so nobody has to re-encode anything", () => {
  const raw = JSON.stringify(account);
  const { json } = normalizeServiceAccount(Buffer.from(raw, "utf8").toString("base64"));
  assert.equal(JSON.parse(json).client_email, account.client_email);
});

test("a wrong or half-pasted key fails before it reaches the database", () => {
  assert.throws(() => normalizeServiceAccount("hello"), /neither JSON nor base64/);
  assert.throws(() => normalizeServiceAccount(""), /empty/);
  const { private_key, ...withoutKey } = account;
  assert.throws(() => normalizeServiceAccount(JSON.stringify(withoutKey)), /missing private_key/);
  assert.throws(() => normalizeServiceAccount(JSON.stringify({ ...account, type: "authorized_user" })), /expected service_account/);
  assert.throws(() => normalizeServiceAccount(JSON.stringify({ ...account, private_key: "-----BEGIN PRIVATE" })), /truncated/);
});

test("google-services.json accepts the raw file too, and rejects the other app's file", () => {
  const student = { project_info: { project_id: "zm-academy-zm24" }, client: [{ client_info: { android_client_info: { package_name: "com.zmacademy.app" } } }] };
  assert.equal(decodeSecretJson(JSON.stringify(student), "GOOGLE_SERVICES_JSON").client[0].client_info.android_client_info.package_name, "com.zmacademy.app");
  const script = read("scripts/configure-android-push.mjs");
  assert.match(script, /decodeSecretJson\(raw, secretName\)/);
  assert.match(script, /belongs to \$\{packageName\}, but this build is \$\{expected\}/);
});

test("the workflow writes only after APPLY and never prints the value", () => {
  const yml = read(".github/workflows/set-app-secret.yml");
  assert.match(yml, /workflow_dispatch/);
  assert.match(yml, /if \[ "\$CONFIRM" != "APPLY" \]/);
  assert.match(yml, /APP_SECRET_VALUE: \$\{\{ secrets\.FCM_SERVICE_ACCOUNT \}\}/);
  assert.match(yml, /node scripts\/write-app-secret\.mjs/);
  assert.doesNotMatch(yml, /echo "\$APP_SECRET_VALUE"/);
  assert.doesNotMatch(yml, /--command/);
  const script = read("scripts/write-app-secret.mjs");
  assert.match(script, /params/);
  assert.match(script, /ON CONFLICT\(name\) DO UPDATE SET value=excluded\.value/);
  assert.doesNotMatch(script, /console\.log\(.*json/);
});
