import { getTurnstileToken } from "./turnstile";
import type { AyakaBackend, SendMessageInput } from "./types";

/** Only the most recent turns are sent to the model backend. */
export const MAX_CONTEXT_MESSAGES = 20;
/** Server character limit for a single user message. */
export const MAX_USER_CHARS = 4000;

const WAKE_TIMEOUT_MS = 5 * 60 * 1000;
const IDLE_REWAKE_MS = 4 * 60 * 1000;
const REWAKE_NOTICE_DELAY_MS = 3000;
const SESSION_RENEW_BUFFER_MS = 60 * 1000;

const NETWORK_ERROR = "I couldn't reach you just now. Mind trying again?";
const HICCUP_ERROR = "I lost my train of thought there. Mind trying again?";
const WAKE_TIMEOUT_ERROR =
  "I'm taking way too long to wake up. Tap me again in a moment?";
const CONFIG_ERROR = "I'm not connected properly right now. Try refreshing?";

class ApiHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
  }
}

function makeAbortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.name === "TimeoutError")
  );
}

function getApiBaseUrl(): string {
  const raw = process.env.NEXT_PUBLIC_AYAKA_API_URL?.trim();
  if (!raw) {
    throw new Error(CONFIG_ERROR);
  }
  return raw.replace(/\/+$/, "");
}

interface SharedSession {
  promise: Promise<string>;
  controller: AbortController;
  waiters: number;
}

let sessionToken: string | null = null;
let sessionExpiresAt = 0;
let sharedSession: SharedSession | null = null;
let lastActiveAt = 0;

function invalidateSession(failedToken: string): void {
  if (sessionToken === failedToken) {
    sessionToken = null;
    sessionExpiresAt = 0;
  }
}

async function readDetailOrDefault(
  res: Response,
  fallback: string,
): Promise<string> {
  try {
    const data: unknown = await res.json();
    if (
      data &&
      typeof data === "object" &&
      "detail" in data &&
      typeof (data as { detail: unknown }).detail === "string"
    ) {
      const detail = (data as { detail: string }).detail.trim();
      if (detail) return detail;
    }
  } catch {
    // Non-JSON error body; fall back to friendly copy.
  }
  return fallback;
}

async function fetchNewSession(signal: AbortSignal): Promise<string> {
  const baseUrl = getApiBaseUrl();
  const turnstileToken = await getTurnstileToken(signal);
  if (signal.aborted) throw makeAbortError();

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnstile_token: turnstileToken }),
      signal,
    });
  } catch (err) {
    if (signal.aborted) throw makeAbortError();
    if (isAbortError(err)) throw new Error(NETWORK_ERROR);
    throw new Error(NETWORK_ERROR);
  }

  if (!res.ok) {
    const detail = await readDetailOrDefault(res, NETWORK_ERROR);
    throw new ApiHttpError(res.status, detail);
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new Error(HICCUP_ERROR);
  }

  const token =
    data && typeof data === "object" && "token" in data
      ? (data as { token: unknown }).token
      : null;
  const expiresIn =
    data && typeof data === "object" && "expires_in" in data
      ? (data as { expires_in: unknown }).expires_in
      : null;

  if (typeof token !== "string" || !token) {
    throw new Error(HICCUP_ERROR);
  }

  const ttlSeconds =
    typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn > 0
      ? expiresIn
      : 3600;

  sessionToken = token;
  sessionExpiresAt = Date.now() + ttlSeconds * 1000;
  return token;
}

/**
 * Returns a valid in-memory pass, renewing it shortly before expiry and sharing
 * one in-flight request across simultaneous callers. Each caller's AbortSignal
 * only cancels its own wait (and aborts the shared fetch if no waiters remain).
 */
async function getSessionToken(signal: AbortSignal): Promise<string> {
  if (signal.aborted) throw makeAbortError();

  if (sessionToken && Date.now() < sessionExpiresAt - SESSION_RENEW_BUFFER_MS) {
    return sessionToken;
  }

  if (!sharedSession) {
    const controller = new AbortController();
    const entry: SharedSession = {
      controller,
      waiters: 0,
      promise: fetchNewSession(controller.signal).finally(() => {
        if (sharedSession === entry) sharedSession = null;
      }),
    };
    sharedSession = entry;
  }

  const entry = sharedSession;
  entry.waiters += 1;

  return new Promise<string>((resolve, reject) => {
    let released = false;
    const releaseWaiter = () => {
      if (released) return;
      released = true;
      signal.removeEventListener("abort", onAbort);
      entry.waiters = Math.max(0, entry.waiters - 1);
      if (entry.waiters === 0 && sharedSession === entry) {
        sharedSession = null;
        entry.controller.abort();
      }
    };

    const onAbort = () => {
      releaseWaiter();
      reject(makeAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });

    entry.promise.then(
      (token) => {
        const wasAborted = signal.aborted;
        releaseWaiter();
        if (wasAborted) reject(makeAbortError());
        else resolve(token);
      },
      (err) => {
        const wasAborted = signal.aborted;
        releaseWaiter();
        reject(wasAborted ? makeAbortError() : err);
      },
    );
  });
}

async function postAuthed(
  path: string,
  body: unknown,
  signal: AbortSignal,
): Promise<Response> {
  const baseUrl = getApiBaseUrl();
  let token = await getSessionToken(signal);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (signal.aborted) throw makeAbortError();

    let res: Response;
    try {
      res = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (signal.aborted) throw makeAbortError();
      if (isAbortError(err)) throw new Error(NETWORK_ERROR);
      throw new Error(NETWORK_ERROR);
    }

    if (res.status === 401 && attempt === 0) {
      invalidateSession(token);
      token = await getSessionToken(signal);
      continue;
    }

    if (!res.ok) {
      const detail = await readDetailOrDefault(
        res,
        res.status === 401
          ? "Your visit timed out. Refresh the page to keep talking."
          : HICCUP_ERROR,
      );
      throw new ApiHttpError(res.status, detail);
    }

    return res;
  }

  throw new Error(HICCUP_ERROR);
}

function createDeadlineSignal(
  outer: AbortSignal,
  timeoutMs: number,
): { signal: AbortSignal; didTimeout: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;

  const onOuterAbort = () => controller.abort();
  if (outer.aborted) {
    controller.abort();
  } else {
    outer.addEventListener("abort", onOuterAbort, { once: true });
  }

  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      window.clearTimeout(timer);
      outer.removeEventListener("abort", onOuterAbort);
    },
  };
}

async function wakeLoop(outerSignal: AbortSignal): Promise<void> {
  if (outerSignal.aborted) throw makeAbortError();

  const deadline = createDeadlineSignal(outerSignal, WAKE_TIMEOUT_MS);
  try {
    while (true) {
      if (outerSignal.aborted) throw makeAbortError();
      if (deadline.didTimeout()) throw new Error(WAKE_TIMEOUT_ERROR);

      const res = await postAuthed("/wake", {}, deadline.signal);
      let data: unknown;
      try {
        data = await res.json();
      } catch {
        throw new Error(HICCUP_ERROR);
      }

      if (
        !data ||
        typeof data !== "object" ||
        typeof (data as { ready?: unknown }).ready !== "boolean"
      ) {
        throw new Error(HICCUP_ERROR);
      }

      if ((data as { ready: boolean }).ready) {
        lastActiveAt = Date.now();
        return;
      }
      // Server returned { ready: false } after its ~20s wait; poll again immediately.
    }
  } catch (err) {
    if (outerSignal.aborted) throw makeAbortError();
    if (deadline.didTimeout()) throw new Error(WAKE_TIMEOUT_ERROR);
    if (isAbortError(err)) throw new Error(NETWORK_ERROR);
    throw err instanceof Error ? err : new Error(NETWORK_ERROR);
  } finally {
    deadline.cleanup();
  }
}

const realBackend: AyakaBackend = {
  async wake(signal: AbortSignal): Promise<void> {
    await wakeLoop(signal);
  },

  async sendMessage(
    input: SendMessageInput,
    onToken: (chunk: string) => void,
    signal: AbortSignal,
    onCalm?: (calm: boolean) => void,
    onWaking?: () => void,
  ): Promise<void> {
    if (signal.aborted) throw makeAbortError();

    // Ensure the GPU is awake if more than 4 minutes passed since last wake/reply.
    if (lastActiveAt === 0 || Date.now() - lastActiveAt > IDLE_REWAKE_MS) {
      let noticeTimer = 0;
      if (onWaking) {
        noticeTimer = window.setTimeout(() => {
          if (!signal.aborted) onWaking();
        }, REWAKE_NOTICE_DELAY_MS);
      }
      try {
        await wakeLoop(signal);
      } finally {
        if (noticeTimer) window.clearTimeout(noticeTimer);
      }
    }

    const trimmed = input.messages.slice(-MAX_CONTEXT_MESSAGES);
    const res = await postAuthed(
      "/chat",
      { messages: trimmed, calm: input.calm },
      signal,
    );

    if (!res.body) {
      throw new Error(HICCUP_ERROR);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let sawDone = false;

    const onAbort = () => {
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener("abort", onAbort, { once: true });

    const processLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;

      let obj: unknown;
      try {
        obj = JSON.parse(line);
      } catch {
        throw new Error(HICCUP_ERROR);
      }

      if (!obj || typeof obj !== "object") {
        throw new Error(HICCUP_ERROR);
      }

      const ev = obj as Record<string, unknown>;
      if (typeof ev.error === "string") {
        throw new Error(ev.error.trim() || HICCUP_ERROR);
      }
      if (typeof ev.calm === "boolean") {
        onCalm?.(ev.calm);
      }
      if (typeof ev.text === "string" && ev.text.length > 0) {
        onToken(ev.text);
      }
      if (ev.done === true) {
        sawDone = true;
        lastActiveAt = Date.now();
      }
    };

    try {
      while (!sawDone) {
        if (signal.aborted) throw makeAbortError();

        let result: ReadableStreamReadResult<Uint8Array>;
        try {
          result = await reader.read();
        } catch (err) {
          if (signal.aborted) throw makeAbortError();
          if (isAbortError(err)) throw new Error(NETWORK_ERROR);
          throw new Error(NETWORK_ERROR);
        }

        if (result.done) {
          buffer += decoder.decode();
          if (buffer.trim()) {
            processLine(buffer);
          }
          break;
        }

        buffer += decoder.decode(result.value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          processLine(line);
          if (sawDone) break;
        }
      }

      if (!sawDone) {
        throw new Error(HICCUP_ERROR);
      }
    } catch (err) {
      if (signal.aborted) throw makeAbortError();
      if (isAbortError(err)) throw new Error(NETWORK_ERROR);
      throw err instanceof Error ? err : new Error(NETWORK_ERROR);
    } finally {
      signal.removeEventListener("abort", onAbort);
      if (!sawDone) {
        void reader.cancel().catch(() => {});
      }
      try {
        reader.releaseLock();
      } catch {
        // Lock may already be released
      }
    }
  },
};

export const ayakaBackend: AyakaBackend = realBackend;
