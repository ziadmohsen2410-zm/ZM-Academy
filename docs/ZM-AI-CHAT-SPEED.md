# ZM AI chat speed

How the assistant decides how hard to think, and the two traps that were fixed
here. Read this before changing anything in the chat path, so neither trap comes
back.

## Routing rule

One constant decides everything: `SHORT_MESSAGE_MAX_CHARS` in
`zm-control-room/backend/ai_gateway.js` (currently 220), read by
`classifyRequest()`.

A message is **short** when it is at most that many characters, asks at most one
question, is no more than two lines, and has no list or code block. Everything
else is **hard**.

| | model call | token budget | delivery |
| --- | --- | --- | --- |
| short | reasoning off | 350 | streamed into the bubble |
| hard | reasoning on | 1200 | buffered, with a spinner |

The decision is made on the message text alone. There is no second model call to
classify, so routing adds no latency of its own.

## Trap 1: a reasoning answer has nothing to stream

The default model (`@cf/zai-org/glm-4.7-flash`) is a reasoning model. With
reasoning on it streams its thinking, and the streamed content the app can render
stays empty until the very end. Measured on a short Arabic greeting: 5,348 ms and
zero visible characters.

So streaming is enabled **only on the fast path** (`plan.reasoning === false` in
the chat route). Hard messages take the buffered path and show a spinner. If a
future change streams hard messages again, the user sees an empty bubble.

## Trap 2: models stream in different shapes

GLM streams OpenAI-shaped chunks:

```
data: {"choices":[{"delta":{"content":"..."}}]}
```

Other models on the same platform send `{"response": "..."}`. The app used to
read one shape only, which meant a whole model family streamed nothing. The
Worker now normalises every shape in one place (`streamPayloadOf()` and
`streamTextOf()`) and sends the phone a single shape:

```
data: {"text": "..."}
data: [DONE]
```

The phone never parses a vendor shape.

## Measuring, not guessing

Every chat answer writes a row to `ai_latency_samples`
(migration `0011_ai_latency_samples.sql`): model, difficulty, streamed,
`first_token_ms`, `total_ms`, `output_chars`. A failed insert never breaks an
answer.

The isolated staging deploy workflow has a `measure` input. Dispatch it with
`measure: true` and it prints the last rows and re-runs the benchmark, including
the prompt-length A/B against `POST /api/v1/diag/latency`. That endpoint is gated
by the owner bootstrap secret and stores nothing.

## What the numbers said (2026-12-07)

Through the deployed staging Worker, short Arabic greeting, `glm-4.7-flash`:

| variant | first token | total | note |
| --- | --- | --- | --- |
| reasoning off | 4,047 ms | 4,444 ms | good Egyptian Arabic |
| reasoning on | n/a | 5,348 ms | no visible text in the stream |
| `@cf/meta/llama-3.1-8b-instruct-fast` | 342 ms | 477 ms | unusable Arabic, rejected |

Before the fix, the same greeting took 16,788 ms server side. The fast model was
rejected on quality, not speed: it is roughly eight times faster and its Arabic
is not acceptable. `@cf/qwen/qwen2.5-7b-instruct` is not available on this
account, and `@cf/google/gemma-3-12b-it` is not allowed on it.
