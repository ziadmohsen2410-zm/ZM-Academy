// Runs every page's inline and local scripts the way a browser would, and fails on
// any uncaught error.
//
// Compiling a script is not running it. A stray token or a call on an undefined
// function compiles fine and then kills the whole page at runtime, which is how the
// admin login button lost its handler. This catches that class of fault.
//
// Network is stubbed: every request answers 401 with a JSON body, so nothing leaves
// the machine and every page sees the signed-out path.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import jsdomPackage from 'jsdom';
const { JSDOM, VirtualConsole } = jsdomPackage;

const root = path.join(import.meta.dirname, '..');
const pages = readdirSync(root).filter((name) => name.endsWith('.html')).sort();
const SITE = 'https://ziadmohsen2410-zm.github.io/ZM-Academy/';

// Pages pull their shared scripts from the site root (social-pages.js, zm-datetime.js
// and friends). Those are inlined here so the harness runs the real code without any
// network request.
function inlineLocalScripts(html) {
  return html.replace(/<script([^>]*?)\ssrc="([^"]+)"([^>]*)><\/script>/g, (match, before, src, after) => {
    if (/^https?:/i.test(src) || src.startsWith('//')) return match;
    const relative = decodeURIComponent(src.replace(/^\.\//, '').split('?')[0].split('#')[0]);
    const file = path.join(root, relative);
    if (!existsSync(file) || !file.startsWith(root)) return match;
    return `<script${before}${after}>\n${readFileSync(file, 'utf8')}\n</script>`;
  });
}

// jsdom reports things it simply does not implement (navigation, some CSS) through
// the same channel as real page errors. Those are not the page's fault.
const IGNORED = [/Not implemented/i, /Could not parse CSS/i, /^Error: Not implemented/i];

const ignored = (message) => IGNORED.some((pattern) => pattern.test(message));

function stubGlobals(window) {
  const json = (status) => async () => ({ ok: status < 400, status, json: async () => ({ success: false, error: 'stubbed' }), text: async () => '{"success":false,"error":"stubbed"}', headers: new Map() });
  window.fetch = json(401);
  window.XMLHttpRequest = class {
    constructor() { this.readyState = 0; this.status = 0; this.responseText = ''; }
    open() {} setRequestHeader() {} send() { setTimeout(() => { this.readyState = 4; this.status = 401; this.onerror?.(); this.onload?.(); }, 0); }
    abort() {} addEventListener() {} removeEventListener() {}
  };
  window.matchMedia = window.matchMedia || (() => ({ matches: false, media: '', onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; } }));
  window.scrollTo = () => {};
  window.alert = () => {};
  window.confirm = () => false;
  window.prompt = () => '';
  window.print = () => {};
  window.open = () => null;
  window.Notification = function () {};
  window.Notification.permission = 'default';
  window.Notification.requestPermission = async () => 'denied';
  Object.defineProperty(window.navigator, 'serviceWorker', { value: { register: async () => ({}), getRegistration: async () => null, addEventListener() {}, ready: Promise.resolve({}) }, configurable: true });
  for (const name of ['IntersectionObserver', 'ResizeObserver']) {
    if (!window[name]) window[name] = class { observe() {} unobserve() {} disconnect() {} };
  }
  if (window.HTMLMediaElement) window.HTMLMediaElement.prototype.play = async () => {};
  if (window.URL) window.URL.createObjectURL = () => 'blob:stub';
  if (window.navigator && !window.navigator.geolocation) {
    Object.defineProperty(window.navigator, 'geolocation', { value: { getCurrentPosition() {}, watchPosition() { return 0; }, clearWatch() {} }, configurable: true });
  }
  if (!window.indexedDB) window.indexedDB = { open: () => ({ onsuccess: null, onerror: null, onupgradeneeded: null }) };
  if (!window.WebSocket) window.WebSocket = class { constructor() { this.readyState = 3; } send() {} close() {} addEventListener() {} };
}

async function runPage(page) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => {
    const message = error?.message || String(error);
    if (!ignored(message)) errors.push(message);
  });
  virtualConsole.on('error', (...args) => {
    const message = args.map((item) => (item && item.stack) || String(item)).join(' ');
    if (!ignored(message)) errors.push(message);
  });
  const dom = new JSDOM(readFileSyncPage(page), {
    runScripts: 'dangerously',
    url: SITE + page,
    virtualConsole,
    pretendToBeVisual: true,
    beforeParse: stubGlobals,
  });
  dom.window.addEventListener('error', (event) => {
    const message = event?.error?.stack || event?.message || 'unknown error';
    if (!ignored(String(message))) errors.push(String(message));
  });
  dom.window.addEventListener('unhandledrejection', (event) => {
    const reason = event?.reason;
    const message = (reason && (reason.stack || reason.message)) || String(reason);
    if (!ignored(String(message))) errors.push('unhandled rejection: ' + message);
  });
  await new Promise((resolve) => setTimeout(resolve, 700));
  dom.window.close();
  return errors;
}

const readFileSyncPage = (page) => inlineLocalScripts(readFileSync(path.join(root, page), 'utf8'));

let failures = 0;
for (const page of pages) {
  let errors = [];
  try {
    errors = await runPage(page);
  } catch (error) {
    errors = ['harness error: ' + (error?.message || error)];
  }
  if (errors.length) {
    failures++;
    console.error(`not ok ${page}`);
    for (const error of errors.slice(0, 3)) console.error('   ' + String(error).split('\n').slice(0, 4).join('\n   '));
  } else {
    console.log(`ok ${page}`);
  }
}

if (failures) {
  console.error(`RUNTIME_CHECK_FAILED: ${failures} of ${pages.length} pages threw while running`);
  process.exit(1);
}
console.log(`RUNTIME_CHECK_OK: ${pages.length} pages ran without an uncaught error`);
