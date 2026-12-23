"use client";

import { type MutableRefObject, useEffect, useRef } from "react";
import type { AvatarState } from "@/lib/types";
import { RollLabel } from "./RollLabel";

interface BeatOverlaysProps {
  progressRef: MutableRefObject<number>;
  avatarState: AvatarState;
  calm: boolean;
  isDesktop: boolean;
  reducedMotion: boolean;
  mumble: string | null;
  wakeError: string | null;
  talkBtnRef: MutableRefObject<HTMLButtonElement | null>;
  onTalkClick: () => void;
}

/**
 * Editorial overlays with ZERO top bar and ZERO React re-renders during scroll:
 * - Always mounted (pre-rasterized Reggae One glyphs prevent first-scroll hitch)
 * - Opacities and Beat 2 word-by-word brightening update directly on DOM refs in rAF
 */
export function BeatOverlays({
  progressRef,
  avatarState,
  calm,
  isDesktop,
  reducedMotion,
  mumble,
  wakeError,
  talkBtnRef,
  onTalkClick,
}: BeatOverlaysProps) {
  const b2WrapRef = useRef<HTMLDivElement | null>(null);
  const b2HintRef = useRef<HTMLDivElement | null>(null);
  const outerHintRef = useRef<HTMLDivElement | null>(null);
  const wordRefs = useRef<Array<HTMLSpanElement | null>>([]);

  // Split title phrases for Beat 2 (left / right of her head on desktop)
  const [leftPhrase, rightPhrase] = calm
    ? ["Right here", "with you."]
    : avatarState === "awake"
      ? ["Closer", "now."]
      : avatarState === "stirring"
        ? ["Waking", "up now."]
        : ["Still half", "asleep."];

  const leftWords = leftPhrase.split(" ");
  const rightWords = rightPhrase.split(" ");
  const totalWords = leftWords.length + rightWords.length;

  const quietHint = wakeError
    ? "Couldn't wake her. Tap her to try again."
    : mumble
      ? mumble
      : avatarState === "stirring"
        ? "She's a heavy sleeper. This can take about two minutes."
        : avatarState === "asleep" && !calm
          ? "tap her to wake her"
          : null;

  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      const p = progressRef.current;

      // Beat 1 "Talk to her"
      const b1Op = Math.max(0, 1 - p / 0.25);
      const talk = talkBtnRef.current;
      if (talk) {
        talk.style.opacity = b1Op.toFixed(3);
        talk.style.pointerEvents = b1Op > 0.2 ? "auto" : "none";
      }

      // Beat 2 split Reggae One glass title
      const b2Op =
        p < 0.28 || p > 0.84
          ? 0
          : p < 0.44
            ? (p - 0.28) / 0.16
            : p > 0.74
              ? (0.84 - p) / 0.1
              : 1;
      if (b2WrapRef.current) {
        b2WrapRef.current.style.opacity = b2Op.toFixed(3);
      }
      if (b2HintRef.current) {
        b2HintRef.current.style.opacity = b2Op > 0.05 ? b2Op.toFixed(3) : "0";
      }
      if (outerHintRef.current) {
        outerHintRef.current.style.opacity = b2Op <= 0.05 ? "1" : "0";
      }

      // Word-by-word brighten strictly from scroll progress
      const span = 0.24 / Math.max(1, totalWords);
      for (let i = 0; i < totalWords; i += 1) {
        const el = wordRefs.current[i];
        if (!el) continue;
        if (reducedMotion) {
          el.style.opacity = "1";
        } else {
          const start = 0.34 + i * span;
          const raw = Math.max(0, Math.min(1, (p - start) / Math.max(0.05, span * 1.15)));
          el.style.opacity = (0.28 + raw * 0.72).toFixed(3);
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [progressRef, talkBtnRef, reducedMotion, totalWords]);

  return (
    <div className="pointer-events-none fixed inset-0 z-20">
      {/* Beat 1: Glass "Talk to her" over the front of her hoodie */}
      <button
        ref={talkBtnRef}
        type="button"
        onClick={onTalkClick}
        style={{
          opacity: 1,
          pointerEvents: "auto",
          top: isDesktop ? "54%" : "49%",
          left: "50%",
          transform: "translate3d(-50%, -50%, 0)",
        }}
        className={[
          "group/roll glass-cta-text fixed whitespace-nowrap font-normal tracking-[0.03em] focus-visible:outline-2 focus-visible:outline-white focus-visible:outline-offset-4",
          isDesktop ? "text-[30px]" : "text-[24px]",
        ].join(" ")}
      >
        <RollLabel>Talk to her</RollLabel>
      </button>

      {/* Beat 2: Always mounted & layer-promoted (hidden at opacity 0) so glyphs pre-rasterize before first scroll */}
      {isDesktop ? (
        <div
          ref={b2WrapRef}
          style={{ opacity: 0, willChange: "opacity", transform: "translateZ(0)" }}
          className="pointer-events-none fixed inset-0 flex items-center justify-between px-[4.5vw]"
        >
          <p className="glass-title-text flex max-w-[30vw] flex-wrap gap-x-[0.26em] text-[clamp(34px,4.3vw,58px)] font-normal leading-[1.12] tracking-[0.01em]">
            {leftWords.map((w, i) => (
              <span
                key={`l-${w}-${i}`}
                className="glass-title-word"
                ref={(el) => {
                  wordRefs.current[i] = el;
                }}
              >
                {w}
              </span>
            ))}
          </p>

          <p className="glass-title-text flex max-w-[30vw] flex-wrap justify-end gap-x-[0.26em] text-right text-[clamp(34px,4.3vw,58px)] font-normal leading-[1.12] tracking-[0.01em]">
            {rightWords.map((w, i) => (
              <span
                key={`r-${w}-${i}`}
                className="glass-title-word"
                ref={(el) => {
                  wordRefs.current[leftWords.length + i] = el;
                }}
              >
                {w}
              </span>
            ))}
          </p>
        </div>
      ) : (
        <div
          ref={b2WrapRef}
          style={{ opacity: 0, willChange: "opacity", transform: "translateZ(0)" }}
          className="pointer-events-none fixed top-[9vh] right-4 left-4 flex justify-center"
        >
          <p className="glass-title-text flex flex-wrap justify-center gap-x-[0.24em] text-center text-[clamp(26px,7.6vw,38px)] font-normal leading-tight tracking-[0.01em]">
            {[...leftWords, ...rightWords].map((w, i) => (
              <span
                key={`m-${w}-${i}`}
                className="glass-title-word"
                ref={(el) => {
                  wordRefs.current[i] = el;
                }}
              >
                {w}
              </span>
            ))}
          </p>
        </div>
      )}

      {/* Quiet hint / mumble / failed-wake retry message near her in Beat 2 */}
      <div
        ref={b2HintRef}
        style={{ opacity: 0, willChange: "opacity" }}
        className="pointer-events-none fixed right-4 bottom-[3.5vh] left-4 flex justify-center"
      >
        {quietHint && (
          <p
            className="text-center text-xs tracking-[0.06em] text-[#eef2f8]/82 md:text-[13px]"
            style={{ textShadow: "0 2px 10px rgba(3,5,10,0.85)" }}
          >
            {quietHint}
          </p>
        )}
      </div>

      {/* Brief quiet mumble / wake-error feedback outside Beat 2 */}
      <div
        ref={outerHintRef}
        style={{ opacity: 1 }}
        className="pointer-events-none fixed right-4 bottom-[5vh] left-4 flex justify-center"
      >
        {(mumble || wakeError) && (
          <p className="text-center text-xs tracking-[0.06em] text-[#eef2f8]/78 md:text-[13px]">
            {wakeError ? "Couldn't wake her. Tap her to try again." : mumble}
          </p>
        )}
      </div>
    </div>
  );
}
