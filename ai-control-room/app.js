"use strict";
const task = document.getElementById("task");
const feedback = document.getElementById("feedback");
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
  feedback.textContent = "تم مسح المسودة.";
});