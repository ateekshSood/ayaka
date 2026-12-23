"use client";

const TURNSTILE_SCRIPT_URL =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const SCRIPT_TIMEOUT_MS = 15_000;
const TOKEN_TIMEOUT_MS = 30_000;
const INTERACTIVE_TIMEOUT_MS = 120_000;

interface TurnstileRenderOptions {
  sitekey: string;
  appearance?: "always" | "execute" | "interaction-only";
  theme?: "auto" | "light" | "dark";
  size?: "normal" | "flexible" | "compact";
  callback?: (token: string) => void;
  "error-callback"?: (errorCode?: string) => boolean | void;
  "expired-callback"?: () => void;
  "timeout-callback"?: () => void;
  "before-interactive-callback"?: () => void;
  "after-interactive-callback"?: () => void;
}

interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<TurnstileApi> | null = null;

function makeAbortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

function loadTurnstileScript(signal: AbortSignal): Promise<TurnstileApi> {
  if (signal.aborted) return Promise.reject(makeAbortError());
  if (typeof window === "undefined") {
    return Promise.reject(new Error("I couldn't check you're human just now. Try again?"));
  }
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }

  if (!scriptPromise) {
    scriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
      const existing = document.querySelector<HTMLScriptElement>(
        `script[src="${TURNSTILE_SCRIPT_URL}"]`,
      );
      if (existing && window.turnstile) {
        resolve(window.turnstile);
        return;
      }

      const script = existing ?? document.createElement("script");
      let settled = false;

      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        scriptPromise = null;
        reject(new Error("I couldn't check you're human just now. Try again?"));
      }, SCRIPT_TIMEOUT_MS);

      const onLoad = () => {
        if (settled) return;
        if (!window.turnstile) {
          settled = true;
          cleanup();
          scriptPromise = null;
          reject(new Error("I couldn't check you're human just now. Try again?"));
          return;
        }
        settled = true;
        cleanup();
        resolve(window.turnstile);
      };

      const onError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        scriptPromise = null;
        script.remove();
        reject(new Error("I couldn't check you're human just now. Try again?"));
      };

      const cleanup = () => {
        window.clearTimeout(timer);
        script.removeEventListener("load", onLoad);
        script.removeEventListener("error", onError);
      };

      script.addEventListener("load", onLoad);
      script.addEventListener("error", onError);

      if (!existing) {
        script.src = TURNSTILE_SCRIPT_URL;
        script.async = true;
        script.defer = true;
        document.head.appendChild(script);
      }
    });
  }

  return new Promise<TurnstileApi>((resolve, reject) => {
    const onAbort = () => reject(makeAbortError());
    signal.addEventListener("abort", onAbort, { once: true });
    scriptPromise!
      .then((api) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) reject(makeAbortError());
        else resolve(api);
      })
      .catch((err) => {
        signal.removeEventListener("abort", onAbort);
        reject(signal.aborted ? makeAbortError() : err);
      });
  });
}

/**
 * Loads Cloudflare Turnstile on demand and resolves with a single-use token.
 * Normally invisible ("interaction-only", dark theme). If Cloudflare asks for
 * a click, the widget becomes visible, centered near the bottom, above all UI,
 * and keyboard reachable. Always cleans up the widget and container afterward.
 */
export async function getTurnstileToken(signal: AbortSignal): Promise<string> {
  if (signal.aborted) throw makeAbortError();

  const sitekey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim();
  if (!sitekey) {
    throw new Error("The quick human check isn't set up right now.");
  }

  const turnstile = await loadTurnstileScript(signal);
  if (signal.aborted) throw makeAbortError();

  return new Promise<string>((resolve, reject) => {
    const host = document.createElement("div");
    host.setAttribute("role", "dialog");
    host.setAttribute("aria-label", "Quick human check");
    host.style.position = "fixed";
    host.style.left = "50%";
    host.style.bottom = "24px";
    host.style.transform = "translateX(-50%)";
    host.style.zIndex = "1000";
    host.style.opacity = "0";
    host.style.pointerEvents = "none";
    host.style.transition = "opacity 0.2s ease";
    host.style.borderRadius = "8px";
    host.style.overflow = "hidden";
    host.style.boxShadow = "0 18px 48px rgba(0, 0, 0, 0.6)";

    document.body.appendChild(host);

    let widgetId: string | null = null;
    let settled = false;
    let timerId = 0;

    const armTimeout = (ms: number) => {
      if (timerId) window.clearTimeout(timerId);
      timerId = window.setTimeout(() => {
        finishError(new Error("The human check timed out. Mind trying again?"));
      }, ms);
    };

    const cleanup = () => {
      if (timerId) {
        window.clearTimeout(timerId);
        timerId = 0;
      }
      signal.removeEventListener("abort", onAbort);
      if (widgetId !== null) {
        try {
          turnstile.remove(widgetId);
        } catch {
          // Widget may already be torn down
        }
        widgetId = null;
      }
      host.remove();
    };

    const finishSuccess = (token: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(token);
    };

    const finishError = (err: Error | DOMException) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      finishError(makeAbortError());
    };

    signal.addEventListener("abort", onAbort, { once: true });
    armTimeout(TOKEN_TIMEOUT_MS);

    try {
      widgetId = turnstile.render(host, {
        sitekey,
        appearance: "interaction-only",
        theme: "dark",
        size: "normal",
        callback: (token) => {
          if (!token) {
            finishError(new Error("I couldn't check you're human just now. Try again?"));
            return;
          }
          finishSuccess(token);
        },
        "error-callback": () => {
          finishError(new Error("I couldn't check you're human just now. Try again?"));
          return true;
        },
        "expired-callback": () => {
          finishError(new Error("That quick check expired. Mind trying again?"));
        },
        "timeout-callback": () => {
          finishError(new Error("The human check timed out. Mind trying again?"));
        },
        "before-interactive-callback": () => {
          host.style.opacity = "1";
          host.style.pointerEvents = "auto";
          armTimeout(INTERACTIVE_TIMEOUT_MS);
        },
        "after-interactive-callback": () => {
          host.style.opacity = "0";
          host.style.pointerEvents = "none";
        },
      });
    } catch {
      finishError(new Error("I couldn't check you're human just now. Try again?"));
    }
  });
}
