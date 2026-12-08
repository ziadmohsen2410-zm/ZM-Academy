#!/usr/bin/env python3
"""Measure how a streaming AI answer arrives: first chunk, last chunk, total chars.

Usage: ai-stream-probe.py <url> <token> <prompt> [mode]
Prints one JSON line. Times are seconds from the moment the request was sent.
"""
import json, sys, time, http.client, urllib.parse

url, token, prompt = sys.argv[1], sys.argv[2], sys.argv[3]
mode = sys.argv[4] if len(sys.argv) > 4 else ""
u = urllib.parse.urlsplit(url)
body = json.dumps({"prompt": prompt, "stream": True, **({"mode": mode} if mode else {})}).encode()
conn = http.client.HTTPConnection(u.hostname, u.port or 80, timeout=120)
start = time.time()
conn.request("POST", u.path, body=body, headers={
    "Content-Type": "application/json",
    "Authorization": "Bearer " + token,
    "Accept": "text/event-stream",
})
resp = conn.getresponse()
ctype = resp.getheader("Content-Type") or ""
first = None
text = []
chunks = 0
buf = b""
while True:
    block = resp.read(1)
    if not block:
        break
    buf += block
    while b"\n" in buf:
        line, buf = buf.split(b"\n", 1)
        line = line.strip()
        if not line.startswith(b"data:"):
            continue
        payload = line[5:].strip()
        if payload == b"[DONE]":
            continue
        try:
            d = json.loads(payload)
        except Exception:
            continue
        delta = (((d.get("choices") or [{}])[0].get("delta") or {}).get("content")) or ""
        if delta:
            if first is None:
                first = time.time() - start
            chunks += 1
            text.append(delta)
last = time.time() - start
print(json.dumps({
    "status": resp.status,
    "content_type": ctype,
    "first_s": round(first, 3) if first is not None else None,
    "last_s": round(last, 3),
    "chunks": chunks,
    "chars": len("".join(text)),
    "text_head": "".join(text)[:40],
}, ensure_ascii=False))
