"use strict";
const task = document.getElementById("task");
const feedback = document.getElementById("feedback");
const DRAFT_KEY = "zm_control_room_task_v1";
const savedDraft = localStorage.getItem(DRAFT_KEY);
if (savedDraft) task.value = savedDraft;
task.addEventListener("input", () => {
  try { localStorage.setItem(DRAFT_KEY, task.value); } catch {}
});
document.getElementById("copy").addEventListener("click", async () => {
  const value = task.value.trim();
  if (!value) { feedback.textContent = "اكتب المهمة أولًا."; return; }
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
    } else {
      task.focus(); task.select();
      const copied = document.execCommand("copy");
      if (!copied) throw new Error("copy unavailable");
    }
    feedback.textContent = "تم نسخ المهمة.";
  } catch {
    feedback.textContent = "تعذر النسخ تلقائيًا؛ حدّد النص وانسخه يدويًا.";
  }
});
document.getElementById("clear").addEventListener("click", () => {
  task.value = "";
  try { localStorage.removeItem(DRAFT_KEY); } catch {}
  feedback.textContent = "تم مسح المسودة.";
});
let installPrompt = null;
const installButton = document.getElementById("installApp");
window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  installPrompt = event;
  installButton.hidden = false;
});
installButton.addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  installButton.hidden = true;
});
window.addEventListener("appinstalled", () => {
  installButton.hidden = true;
  feedback.textContent = "تم تثبيت غرفة التحكم.";
});
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
}