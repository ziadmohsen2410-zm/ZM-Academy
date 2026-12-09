import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fcmSignedJwt } from "../worker.js";

const read = (name) => fs.readFileSync(path.join(import.meta.dirname, "..", name), "utf8");
const decode = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

function serviceAccount() {
  const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = pair.privateKey.export({ type: "pkcs8", format: "pem" });
  return {
    account: {
      client_email: "zm-academy@zm-academy-zm24.iam.gserviceaccount.com",
      private_key: pem,
      project_id: "zm-academy-zm24",
    },
    publicKey: pair.publicKey,
  };
}

test("the FCM token request is signed the way Google expects (RS256 JWT)", async () => {
  const { account, publicKey } = serviceAccount();
  const now = 1765000000;
  const jwt = await fcmSignedJwt(account, now);
  const [header, claims, signature] = jwt.split(".");
  assert.deepEqual(decode(header), { alg: "RS256", typ: "JWT" });
  const payload = decode(claims);
  assert.equal(payload.iss, account.client_email);
  assert.equal(payload.aud, "https://oauth2.googleapis.com/token");
  assert.equal(payload.scope, "https://www.googleapis.com/auth/firebase.messaging");
  assert.equal(payload.iat, now);
  assert.equal(payload.exp, now + 3600);
  const verified = crypto.verify(
    "sha256",
    Buffer.from(`${header}.${claims}`),
    publicKey,
    Buffer.from(signature, "base64url")
  );
  assert.equal(verified, true, "the signature must verify against the service account public key");
});

test("a broken service-account key yields no token request instead of throwing", async () => {
  const jwt = await fcmSignedJwt({ client_email: "x@y", private_key: "not a pem" }, 1);
  assert.equal(jwt, null);
});

test("in-app push stays off until both the flag and the key are in place", () => {
  const worker = read("worker.js");
  assert.match(worker, /function fcmEnabled\(env\)\{ return String\(env\?\.FCM_ENABLED\|\|'0'\)==='1'; \}/);
  assert.match(read("wrangler.toml"), /FCM_ENABLED = "1"/, "production runs with push on now that the key is in app_secrets");
  assert.match(read("wrangler.preview.toml"), /FCM_ENABLED = "0"/);
  const sender = worker.slice(worker.indexOf("async function sendFcmForRecipients"), worker.indexOf("async function saveFcmToken"));
  assert.match(sender, /if\(!fcmEnabled\(env\)\) return 0;/, "no FCM traffic while the flag is off");
  assert.match(sender, /const account=await fcmServiceAccount\(env\);\n    if\(!account\) return 0;/, "no FCM traffic without the service-account key");
  assert.match(worker, /name='fcm_service_account'/, "the key lives in app_secrets, never in the code");
});

test("one event fans out to the bell, the browser push and the app push", () => {
  const worker = read("worker.js");
  assert.match(worker, /INSERT OR IGNORE INTO user_notifications/);
  const fanout = worker.slice(worker.indexOf("if(pushTargets.length){"), worker.indexOf("return sent;"));
  assert.match(fanout, /await sendWebPushForRecipients\(env, pushTargets, pushPayload, ctx\);/);
  assert.match(fanout, /await sendFcmForRecipients\(env, pushTargets, pushPayload, ctx\);/);
});

test("each role can hand its own device token in", () => {
  const worker = read("worker.js");
  assert.match(worker, /path==='\/api\/student\/platform\/push\/fcm'/);
  assert.match(worker, /path==='\/api\/parent\/push\/fcm'/);
  assert.match(worker, /path==='\/api\/admin\/platform\/push\/fcm'/);
  assert.match(worker, /CREATE TABLE IF NOT EXISTS fcm_tokens/);
  assert.match(worker, /UNIQUE\(user_type,user_id,token\)/);
});

test("the pages register for push only inside the installed app", () => {
  for (const page of ["admin.html", "student.html", "parent.html"]) {
    const html = read(page);
    assert.match(html, /Capacitor\.Plugins\.PushNotifications/, `${page} must look for the native plugin`);
    assert.match(html, /zmNativePushSetup\('/, `${page} must attach the native listeners at load`);
    assert.match(html, /zmNativePushEnable\('/, `${page} must register from the button, never at startup`);
  }
  assert.match(read("student.html"), /if\(!plugin\) return false;/, "a browser must skip the native path entirely");
});

test("the Android build takes google-services.json from the repo, and a secret still overrides it", () => {
  const workflow = read(".github/workflows/mobile-build.yml");
  assert.match(workflow, /node scripts\/configure-android-push\.mjs student/);
  assert.match(workflow, /node scripts\/configure-android-push\.mjs admin/);
  assert.doesNotMatch(workflow, /secrets\.GOOGLE_SERVICES_JSON/, "public app config needs no build secret");
  const packages = (file) => file.client.map((client) => client.client_info.android_client_info.package_name);
  assert.ok(packages(JSON.parse(read("mobile/firebase/student.json"))).includes("com.zmacademy.app"));
  assert.ok(packages(JSON.parse(read("mobile/firebase/admin.json"))).includes("com.zmacademy.admin"));
  const script = read("scripts/configure-android-push.mjs");
  assert.match(script, /mobile', 'firebase'/, "the build reads the committed file");
  assert.match(script, /ships without push/, "no file and no secret still builds an APK");
  assert.match(read("package.json"), /@capacitor\/push-notifications/);
});

test("no page carries a stray async keyword that would kill the rest of its script", () => {
  for (const page of ["admin.html", "student.html", "parent.html"]) {
    const html = read(page);
    const bad = html.split("\n").filter((line) => /^\s*async\s*(\/\/.*)?$/.test(line));
    assert.deepEqual(bad, [], `${page} has a bare async line, which throws ReferenceError and stops every handler after it`);
  }
});

test("registering for push never happens while the app is opening", () => {
  for (const page of ["admin.html", "student.html", "parent.html"]) {
    const html = read(page);
    assert.doesNotMatch(html, /zmNativePushRegister/, `${page} must not call the old startup register`);
    const loadCall = html.match(/const nativePush=zmNativePushSetup\('([^']+)'/);
    assert.ok(loadCall, `${page} must only attach listeners at load`);
    assert.match(html, new RegExp(`zmNativePushEnable\\('${loadCall[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`), `${page} must register from the tap`);
  }
});
