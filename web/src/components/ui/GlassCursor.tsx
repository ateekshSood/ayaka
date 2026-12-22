"use client";

import { useEffect, useRef, useState } from "react";
import {
  CURSOR_DAMPING,
  CURSOR_DOT_SIZE,
  CURSOR_LENS_SIZE,
  CURSOR_OPEN_DURATION_S,
  CURSOR_STIFFNESS,
  EASE_CSS,
  readDevMotion,
} from "@/lib/motion";

interface GlassCursorProps {
  reducedMotion: boolean;
}

/**
 * Spring cursor (stiffness 500, damping 40):
 * - Default: small crisp WHITE 8px dot (never orange)
 * - Over clickable things / Ayaka's face: opens into a 64px clear glass lens in 0.4s
 * - NEVER blurs text underneath (zero backdrop blur, crisp subtle optical sheen at rim only)
 * - Over text inputs/code: fades out and yields to native text caret
 * - Touch and reduced motion keep the native cursor
 */
export function GlassCursor({ reducedMotion }: GlassCursorProps) {
  const [enabled, setEnabled] = useState(false);
  const lensRef = useRef<HTMLDivElement | null>(null);
  const dotRef = useRef<HTMLSpanElement | null>(null);
  const stateRef = useRef({
    targetX: -100,
    targetY: -100,
    x: -100,
    y: -100,
    vx: 0,
    vy: 0,
    visible: false,
    interactive: false,
    overText: false,
    pressed: false,
  });

  useEffect(() => {
    if (reducedMotion || typeof window === "undefined") {
      document.documentElement.classList.remove("has-glass-cursor");
      const id = window.requestAnimationFrame(() => setEnabled(false));
      return () => window.cancelAnimationFrame(id);
    }

    const mq = window.matchMedia("(hover: hover) and (pointer: fine)");
    const update = () => {
      const ok = mq.matches;
      setEnabled(ok);
      document.documentElement.classList.toggle("has-glass-cursor", ok);
    };
    update();
    mq.addEventListener("change", update);
    return () => {
      mq.removeEventListener("change", update);
      document.documentElement.classList.remove("has-glass-cursor");
    };
  }, [reducedMotion]);

  useEffect(() => {
    if (!enabled) return;

    const isInteractive = (el: EventTarget | null): boolean => {
      if (!(el instanceof Element)) return false;
      return Boolean(el.closest("a, button, [role='button'], summary"));
    };

    const isTextTarget = (el: EventTarget | null): boolean => {
      if (!(el instanceof Element)) return false;
      return Boolean(
        el.closest("input, textarea, [contenteditable='true'], pre, code"),
      );
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" && e.pointerType !== "pen") {
        stateRef.current.visible = false;
        return;
      }
      stateRef.current.targetX = e.clientX;
      stateRef.current.targetY = e.clientY;
      stateRef.current.visible = true;
      stateRef.current.interactive = isInteractive(e.target);
      stateRef.current.overText = isTextTarget(e.target);
    };

    const onLeave = () => {
      stateRef.current.visible = false;
    };
    const onDown = () => {
      stateRef.current.pressed = true;
    };
    const onUp = () => {
      stateRef.current.pressed = false;
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerleave", onLeave);
    window.addEventListener("pointerdown", onDown, { passive: true });
    window.addEventListener("pointerup", onUp, { passive: true });

    let rafId = 0;
    let lastTime = performance.now();

    const tick = (now: number) => {
      const dt = Math.min((now - lastTime) / 1000, 0.032);
      lastTime = now;
      const s = stateRef.current;

      let show = s.visible && !s.overText;
      let isLens = s.interactive;
      let cx = s.x;
      let cy = s.y;

      if (process.env.NODE_ENV === "development") {
        const dm = readDevMotion();
        if (dm && typeof dm.cursorX === "number" && typeof dm.cursorY === "number") {
          s.x = dm.cursorX;
          s.y = dm.cursorY;
          s.targetX = dm.cursorX;
          s.targetY = dm.cursorY;
          s.vx = 0;
          s.vy = 0;
          cx = dm.cursorX;
          cy = dm.cursorY;
          isLens = Boolean(dm.cursorLens);
          show = dm.cursorVisible !== false;
        } else {
          const ax = (s.targetX - s.x) * CURSOR_STIFFNESS - s.vx * CURSOR_DAMPING;
          const ay = (s.targetY - s.y) * CURSOR_STIFFNESS - s.vy * CURSOR_DAMPING;
          s.vx += ax * dt;
          s.vy += ay * dt;
          s.x += s.vx * dt;
          s.y += s.vy * dt;
          cx = s.x;
          cy = s.y;
        }
      } else {
        const ax = (s.targetX - s.x) * CURSOR_STIFFNESS - s.vx * CURSOR_DAMPING;
        const ay = (s.targetY - s.y) * CURSOR_STIFFNESS - s.vy * CURSOR_DAMPING;
        s.vx += ax * dt;
        s.vy += ay * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        cx = s.x;
        cy = s.y;
      }

      const el = lensRef.current;
      const dot = dotRef.current;
      if (el) {
        const size = isLens
          ? s.pressed
            ? CURSOR_LENS_SIZE - 8
            : CURSOR_LENS_SIZE
          : s.pressed
            ? CURSOR_DOT_SIZE - 2
            : CURSOR_DOT_SIZE;
        el.style.transform = `translate3d(${(cx - size / 2).toFixed(1)}px, ${(cy - size / 2).toFixed(1)}px, 0)`;
        el.style.width = `${size}px`;
        el.style.height = `${size}px`;
        el.style.opacity = show ? "1" : "0";
        el.style.borderColor = isLens
          ? "rgba(255, 255, 255, 0.72)"
          : "rgba(255, 255, 255, 0.95)";
        // Clear crystal interior — NO blur so text underneath stays razor-sharp
        el.style.background = isLens
          ? "radial-gradient(circle at 30% 26%, rgba(255,255,255,0.20) 0%, rgba(255,255,255,0.02) 56%, rgba(95,214,208,0.08) 100%)"
          : "rgba(255, 255, 255, 0.96)";
        el.style.backdropFilter = isLens
          ? "brightness(1.09) contrast(1.04) saturate(112%)"
          : "none";
        el.style.setProperty(
          "-webkit-backdrop-filter",
          isLens ? "brightness(1.09) contrast(1.04) saturate(112%)" : "none",
        );
        el.style.boxShadow = isLens
          ? "inset 0 1px 1.5px rgba(255,255,255,0.82), inset 0 -1px 1.5px rgba(255,255,255,0.22), 0 6px 24px rgba(3,5,10,0.32)"
          : "0 0 0 1px rgba(7,9,15,0.28)";
      }
      if (dot) {
        dot.style.opacity = isLens ? "0.85" : "0";
      }

      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <div
      ref={lensRef}
      aria-hidden="true"
      className="pointer-events-none fixed top-0 left-0 z-[100] rounded-full border"
      style={{
        opacity: 0,
        width: CURSOR_DOT_SIZE,
        height: CURSOR_DOT_SIZE,
        transition: `width ${CURSOR_OPEN_DURATION_S}s ${EASE_CSS}, height ${CURSOR_OPEN_DURATION_S}s ${EASE_CSS}, opacity 0.2s ${EASE_CSS}, background 0.28s ${EASE_CSS}, border-color 0.28s ${EASE_CSS}`,
        willChange: "transform, width, height, opacity",
      }}
    >
      <span
        ref={dotRef}
        className="absolute top-1/2 left-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white transition-opacity duration-200"
        style={{ opacity: 0 }}
      />
    </div>
  );
}
