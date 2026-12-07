# Images and saved conversations

Two things the app keeps for the user: the pictures صوّر makes, and the chats in
اسأل. Both survive closing the app. They keep them in different places, and this
note says why.

## Pictures (صوّر tab)

The tab is a list of what it has made, newest first. Each entry is the words that
asked for it plus the picture, with the same actions as before: save it to the
phone, or turn it into a short clip.

Where it lives: the PNG files are written to the app's own documents folder under
`zm_ai_images/`, and `index.json` next to them holds the prompt and the time. The
store is `zm-control-room/lib/image_history.dart`; it keeps the newest 40 and
deletes the file of anything it drops, so the phone does not fill up.

Why on the device and not the account: the picture arrives from the model as
base64 and one picture is far larger than a row in the account database is
allowed to be. Storing pictures on the account needs object storage, which is a
separate piece of infrastructure and a separate decision. Until then the pictures
are per phone: reinstalling the app or switching phones does not bring them back.
That limit is written here rather than papered over.

The words stay in the tab after a picture is made, so a second try is a small
edit away instead of a retype.

## Conversations (اسأل tab)

Conversations are stored on the account, so they follow the sign-in. The API was
already there: `GET/PUT/DELETE /api/v1/me/conversations[/:id]`.

There was a bug worth recording: the app built the conversation id as
`conv-<milliseconds>`, and the route only accepts a v4 UUID. Every save came back
404, and the app swallowed it as "saving is best effort", so nothing was ever
saved and nothing said so. `zm-control-room/lib/ids.dart` now makes a real v4
UUID, and `test/image_history_test.dart` checks the shape against the same
pattern the server uses.

The tab now also has a "محادثة جديدة" button (it clears the screen; the chat on
screen is already saved), and a long press on a recent conversation deletes it.

## How this is proven

- `flutter analyze` and `flutter test` run in the APK workflow on every build.
- The store tests run against a temporary folder, so they cover the restart, the
  cap, deletion, a missing file and a corrupt index without a phone.
- Server-side proof runs from the deploy workflow with `measure: true`:
  `POST /api/v1/diag/session` mints an owner session from the bootstrap secret,
  then the image route and a full conversation round-trip (save, list, read back,
  delete) are called for real and their answers printed.

Not proven from here: how the tab looks and scrolls on his phone.

## What the free image and vision stack actually gave us

Learned the hard way tonight, from the account's own answers rather than from
notes, and worth not re-learning:

- `@cf/stabilityai/stable-diffusion-xl-base-1.0` was **deprecated on 2026-11-20**.
  Calls come back 5028 "see the model catalog for alternatives".
- `@cf/black-forest-labs/flux-2-klein-9b` answers only a multipart upload
  ("required properties at '/' are 'multipart'"), so a plain prompt does not work.
- `@cf/black-forest-labs/flux-1-schnell` works, is free, and **returns a square
  picture**; it treats a size argument as an internal error.
- `@cf/meta/llama-3.2-11b-vision-instruct` is gated behind a licence ("submit the
  prompt 'agree'"). Past the gate it answers, but it does not describe what is in
  the picture: asked about the approved ZM artwork it reported "a car", then in
  English "a man and a woman ... I Love You". That is a wrong reading, not a slow
  one, so picture reading is **not** counted as working.
- `@cf/moondream/moondream3.1-9B-A2B` refuses every shape of image tried (raw
  bytes, Blob, `{url}`, `{data}`, `{base64}`) with the same
  "Type mismatch of '/image', 'string' not in 'object'".

Picture reading therefore stays a plain Arabic failure line in the app
("مقدرتش أقرأ الصورة دلوقتي") rather than a confident wrong answer. Fixing it is a
model decision, not a code one: it needs a free multimodal model that actually
reads images, or a paid one.

Consequence in the app: pictures are square, so the shape control is gone rather
than decorative. Reading a picture is the one path still unproven end to end.
