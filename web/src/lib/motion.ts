/**
 * Shared motion tokens and deterministic easing curves from DESIGN.md
 * (borrowed from safecua.ateekshsood.dev).
 */

export const EASE_CSS = "cubic-bezier(0.16, 1, 0.3, 1)";

/** Lenis scroll config */
export const LENIS_DURATION = 0.85;
export const LENIS_EASING = (t: number): number => 1 - Math.pow(1 - t, 4);
export const JUMP_DURATION = 1.4;

/** Smoothed progress rate: current += (target - current) * min(1, dt * 10) */
export const SMOOTH_PROGRESS_RATE = 10;

/** Opening sequence timings (seconds) */
export const OPENING_LETTERS = ["A", "y", "a", "k", "a"] as const;
export const OPENING_LETTER_DURATION_S = 0.5;
export const OPENING_LETTER_STAGGER_S = 0.04;
export const OPENING_WIPE_START_S = 0.78;
export const OPENING_WIPE_DURATION_S = 0.6;
export const OPENING_TOTAL_S = OPENING_WIPE_START_S + OPENING_WIPE_DURATION_S + 0.06;

/** Masked line reveal & element rise timings (seconds) */
export const MASK_LINE_DURATION_S = 1.2;
export const MASK_LINE_STAGGER_S = 0.06;
export const RISE_DURATION_S = 1.0;
export const LINK_ROLL_DURATION_S = 0.7;

/** Cursor spring parameters */
export const CURSOR_STIFFNESS = 500;
export const CURSOR_DAMPING = 40;
export const CURSOR_OPEN_DURATION_S = 0.4;
export const CURSOR_DOT_SIZE = 8;
export const CURSOR_LENS_SIZE = 64;

export function smoothstep01(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

/**
 * Evaluates CSS cubic-bezier(0.16, 1, 0.3, 1) deterministically using Newton/bisection
 * so dev clock frames match real browser CSS transitions identically.
 */
export function evalEaseAyaka(x: number): number {
  const tClamp = Math.max(0, Math.min(1, x));
  if (tClamp === 0 || tClamp === 1) return tClamp;
  const x1 = 0.16;
  const y1 = 1.0;
  const x2 = 0.3;
  const y2 = 1.0;

  const sampleX = (u: number) =>
    3 * (1 - u) * (1 - u) * u * x1 +
    3 * (1 - u) * u * u * x2 +
    u * u * u;
  const sampleY = (u: number) =>
    3 * (1 - u) * (1 - u) * u * y1 +
    3 * (1 - u) * u * u * y2 +
    u * u * u;

  let lo = 0;
  let hi = 1;
  let u = tClamp;
  for (let i = 0; i < 16; i += 1) {
    u = 0.5 * (lo + hi);
    const sx = sampleX(u);
    if (sx < tClamp) lo = u;
    else hi = u;
  }
  return sampleY(u);
}

/**
 * Hold, then move: each beat rests for the first 55% of its scroll range,
 * then travels to the next in the last 45% with a smoothstep.
 *
 * Output is mapped beat progress b in [0, 1]:
 *   p in [0.000, 0.275] -> b = 0.0 (Beat 1 hold)
 *   p in [0.275, 0.500] -> b smoothstep 0.0 -> 0.5 (Beat 1 -> 2 move)
 *   p in [0.500, 0.775] -> b = 0.5 (Beat 2 hold)
 *   p in [0.775, 1.000] -> b smoothstep 0.5 -> 1.0 (Beat 2 -> 3 move)
 */
export function mapHoldThenMove(p: number): number {
  const clamped = Math.max(0, Math.min(1, p));
  if (clamped <= 0.5) {
    const local = clamped / 0.5;
    if (local <= 0.55) return 0;
    return smoothstep01((local - 0.55) / 0.45) * 0.5;
  }
  const local = (clamped - 0.5) / 0.5;
  if (local <= 0.55) return 0.5;
  return 0.5 + smoothstep01((local - 0.55) / 0.45) * 0.5;
}

export interface DevMotionState {
  scrollProgress?: number;
  openingTimeS?: number;
  revealTimeS?: number;
  pointerX?: number;
  pointerY?: number;
  clickNudge?: number;
  cursorX?: number;
  cursorY?: number;
  cursorLens?: boolean;
  cursorVisible?: boolean;
  reducedMotion?: boolean;
}

/**
 * Reads the dev-only motion override object. Strictly guarded by NODE_ENV
 * so Next.js / Turbopack removes it completely from production static builds.
 */
export function readDevMotion(): DevMotionState | null {
  if (process.env.NODE_ENV !== "development") return null;
  if (typeof window === "undefined") return null;
  const g = window as unknown as { __ayakaMotionDebug?: DevMotionState };
  return g.__ayakaMotionDebug ?? null;
}
