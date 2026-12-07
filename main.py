"""Hello test: one call to Nebius to check the API key, model ID and Ayaka persona."""

import time

from ayaka import MODEL, PERSONA, make_client


USER_MESSAGE = "i failed my exam today"

client = make_client()

start = time.perf_counter()
resp = client.chat.completions.create(
    model=MODEL,
    messages=[
        {"role": "system", "content": PERSONA},
        {"role": "user", "content": USER_MESSAGE},
    ],
    temperature=0.9,
)

elapsed = time.perf_counter() - start
msg = resp.choices[0].message
print("AYAKA:\n" + (msg.content or ""))
print("\nREASONING:", getattr(msg, "reasoning_content", None))

non_ascii = sorted({ch for ch in (msg.content or "") if ord(ch) > 127})
print("NON-ASCII CHARS:", non_ascii or "none")

print("TOKENS:", resp.usage)
print(f"TIME: {elapsed:.2f}s  ->  {resp.usage.completion_tokens / elapsed:.1f} output tokens/sec (end-to-end)")
