# Student assistant: voice input, saved conversations, provider switch

Branch: `feat/ai-voice-and-history` (off `main` at `a2647ac`). Not merged, not deployed.

## What this adds

0. **Services panel, mobile first.** One entry only: the «مساعد AI» card, which
   opens the assistant as its own full-screen view (with «رجوع» to come back).
   «الاختبارات» moved into the home icon row beside تقديمي / المواد / ترتيب المواد,
   styled as the same tile and opening the same exams screen. The rest lives in the header that was
   already there: notifications stay on the bell, and a new settings (gear) control
   next to the theme toggle opens the same customization screen as before, with its
   swatches, save and reset untouched. One screen shows at a time, and the floating
   launcher no longer overlaps the panel, the composer or the notifications sheet.
   No entry was removed: all four screens are reachable.

1. **Voice input in the student assistant.** A labelled mic button (icon + «اتكلم»)
   next to the question box. While it records it fills gold, the icon changes, the
   label reads «بسمعك…» and a line under the input says so; both reset when it stops.
   It fills the box with Arabic speech (`ar-EG`) and stops there: the student reads
   the text, edits it and presses send. Nothing is sent automatically.
   When the browser has no speech recognition, the button says so plainly and the
   student types instead.

2. **Saved conversations per student.** Every answer is stored server-side against
   the student's own account:
   - the AI tab lists past conversations (title from the first question + date),
   - opening one restores its messages in order and continues it,
   - "محادثة جديدة" starts a fresh one without deleting the old,
   - every read and delete is scoped by `student_id`; another student gets
     `404 AI_CONVERSATION_NOT_FOUND` and an empty list,
   - the newest 100 conversations per student are kept; older ones are trimmed.

3. **Provider switch (Gemini / NVIDIA).** The assistant can call NVIDIA NIM
   (OpenAI-shaped endpoint) behind the same route. `AI_PROVIDER` picks the default,
   the student page can pick per question, and if the chosen provider has no key the
   worker falls back to the other one and reports which provider answered.

## Migration `migrations/009_student_ai_conversations.sql`

Two new tables and three indexes. Nothing existing is altered.

| table | columns | notes |
| --- | --- | --- |
| `ai_conversations` | `id`, `student_id`, `title`, `message_count`, `created_at`, `updated_at`, `last_message_at` | one row per conversation |
| `ai_conversation_messages` | `id`, `conversation_id`, `student_id`, `role`, `content`, `provider`, `model`, `created_at` | one row per message |

Indexes: `(student_id, updated_at DESC)`, `(conversation_id, id)`, `(student_id, id DESC)`.

### Impact review

- **Existing data:** untouched. No `ALTER`, no `UPDATE`, no `DELETE`, no backfill.
  No foreign keys, so no cascade can reach existing rows.
- **Existing behaviour:** unchanged until the migration is applied. The worker probes
  `SELECT 1 FROM ai_conversations LIMIT 1`; if the table is missing, the assistant
  answers exactly as it does today and saves nothing.
- **Writes added:** one conversation row per new chat, two message rows per question
  (question + answer), plus a touch of `updated_at`/`message_count`. A 60-message
  daily limit per student is already enforced, so growth is bounded.
- **Storage estimate:** an answer is capped at 8000 characters. A heavy student at
  the 60/day limit writes roughly 1 MB/day at most, before the 100-conversation trim.
- **Reads added:** one indexed list query (50 rows) and one indexed message query
  per opened conversation.
- **Rollback:** `DROP TABLE ai_conversation_messages; DROP TABLE ai_conversations;`
  returns the database to today's shape. The worker then falls back to the
  no-history behaviour by itself, with no code change.
- **Order of work:** apply on staging first, verify the AI tab, then production
  through `apply-prod-migrations.yml` (production D1 has no wrangler ledger).

## Enabling NVIDIA

Variables are already in `wrangler.toml` (`AI_PROVIDER`, `NVIDIA_API_URL`,
`NVIDIA_MODEL`). The key is a secret and never goes in the file:

```
npx wrangler secret put NVIDIA_API_KEY --name zm-academy-api
```

or Dashboard → Workers → `zm-academy-api` → Settings → Variables → add
`NVIDIA_API_KEY` as an encrypted secret. Without it the assistant keeps answering on
Gemini and says so in the response (`provider: "gemini"`).

## Verification on this branch

- `npm test` → 197 tests, 197 pass, 0 fail.
- `npm run check:html` → `HTML_CHECK_OK`; `npm run check:migrations` → `MIGRATION_CHECK_OK`.
- Local end-to-end run (real Worker code on `wrangler dev --local`, local D1 with
  migration 009 applied, real model calls): voice fills the field, two questions in
  one conversation, new chat, reload, reopen with all four messages in order, and a
  second student gets 404 plus an empty list. Not run on staging or production.

## Known limits

- Speech recognition depends on `window.SpeechRecognition` in the browser. Chrome on
  Android supports it, but this branch does not prove it inside a built Capacitor
  WebView: the repo has no `android/` project to build. The code checks for the API
  and tells the student when it is missing instead of failing silently.
  If the WebView turns out not to expose it, the options are a native speech plugin
  or recording audio and transcribing it on the worker.
- Answers render light markdown (bold, inline code, headings, rules) after escaping
  the text. Tables and nested lists still show as plain lines.

## إصلاح 2026-12-08 (بعد النشر الأول)

- **خطأ في مسار الأخطاء:** `worker.js` في مسار الطالب كان بينادي `aiErrorDetail(resp,data,key)` والمتغير اسمه `provider.key`، فكان بيرمي `ReferenceError: key is not defined` ويضيع سبب رفض المزود. اتصلح.
- **بديل تلقائي:** لو المزود المختار مسجّل بس رفض الطلب (أو الشبكة فشلت)، الوركر بيجرب المزود التاني المسجّل قبل ما يرجّع خطأ للطالب. الرد بيقول مين رد فعلاً: `provider` في JSON، و`x-ai-provider` في الستريم. الفشل بيتسجل في `x-ai-fallback-from` و`x-ai-fallback-detail` (مشفّر) عشان يبان من عندنا من غير ما الطالب يشوفه، وبيفضل في `ai_logs` كـ`error`.
- **هيدرز مقروءة من الصفحة:** `access-control-expose-headers` بقى بيكشف `x-ai-conversation` و`x-ai-model` و`x-ai-provider` و`x-ai-fallback-*`. قبل كده الصفحة على أصل تاني مكانتش بتقدر تقرا رقم المحادثة، فكان كل سؤال بيفتح محادثة جديدة بدل ما يكمل نفس المحادثة.
