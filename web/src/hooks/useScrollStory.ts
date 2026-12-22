"use client";

import Lenis from "lenis";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  JUMP_DURATION,
  LENIS_DURATION,
  LENIS_EASING,
  readDevMotion,
} from "@/lib/motion";

export type StoryBeat = 1 | 2 | 3;

function beatFromProgress(p: number): StoryBeat {
  if (p < 0.28) return 1;
  if (p < 0.78) return 2;
  return 3;
}

/**
 * Single source of truth for scroll progress p in [0, 1] across the three story beats.
 * Only updates React state when the discrete beat (1, 2, or 3) changes — at most
 * 2 renders across an entire scroll. Per-frame UI visuals read progressRef directly.
 */
export function useScrollStory({
  reducedMotion,
  startAtTalk,
  ready,
  onUserScroll,
}: {
  reducedMotion: boolean;
  startAtTalk: boolean;
  ready: boolean;
  onUserScroll?: () => void;
}) {
  const progressRef = useRef(0);
  const [beat, setBeat] = useState<StoryBeat>(1);
  const lenisRef = useRef<Lenis | null>(null);
  const jumpedRef = useRef(false);
  const onUserScrollRef = useRef(onUserScroll);

  useEffect(() => {
    onUserScrollRef.current = onUserScroll;
  }, [onUserScroll]);

  useEffect(() => {
    const computeProgress = () => {
      if (process.env.NODE_ENV === "development") {
        const dm = readDevMotion();
        if (dm && typeof dm.scrollProgress === "number") {
          return Math.max(0, Math.min(1, dm.scrollProgress));
        }
      }
      const maxScroll = Math.max(
        1,
        document.documentElement.scrollHeight - window.innerHeight,
      );
      return Math.max(0, Math.min(1, window.scrollY / maxScroll));
    };

    const sync = () => {
      const p = computeProgress();
      progressRef.current = p;
      const nextBeat = beatFromProgress(p);
      setBeat((prev) => (prev === nextBeat ? prev : nextBeat));
    };

    const cancelGlide = () => {
      onUserScrollRef.current?.();
    };

    window.addEventListener("wheel", cancelGlide, { passive: true });
    window.addEventListener("touchmove", cancelGlide, { passive: true });

    if (reducedMotion) {
      lenisRef.current?.destroy();
      lenisRef.current = null;
      sync();
      window.addEventListener("scroll", sync, { passive: true });
      window.addEventListener("resize", sync);
      return () => {
        window.removeEventListener("wheel", cancelGlide);
        window.removeEventListener("touchmove", cancelGlide);
        window.removeEventListener("scroll", sync);
        window.removeEventListener("resize", sync);
      };
    }

    const lenis = new Lenis({
      duration: LENIS_DURATION,
      easing: LENIS_EASING,
      smoothWheel: true,
      touchMultiplier: 1.2,
    });
    lenisRef.current = lenis;

    lenis.on("scroll", () => {
      sync();
    });

    let rafId = 0;
    const raf = (time: number) => {
      lenis.raf(time);
      if (process.env.NODE_ENV === "development") {
        const dm = readDevMotion();
        if (dm && typeof dm.scrollProgress === "number") {
          sync();
        }
      }
      rafId = window.requestAnimationFrame(raf);
    };
    rafId = window.requestAnimationFrame(raf);

    sync();
    window.addEventListener("resize", sync);

    return () => {
      window.removeEventListener("wheel", cancelGlide);
      window.removeEventListener("touchmove", cancelGlide);
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", sync);
      lenis.destroy();
      if (lenisRef.current === lenis) lenisRef.current = null;
    };
  }, [reducedMotion]);

  // Returning visitors with a saved chat start at beat 3 (Talk).
  useEffect(() => {
    if (!ready || !startAtTalk || jumpedRef.current) return;
    jumpedRef.current = true;
    const maxScroll = Math.max(
      0,
      document.documentElement.scrollHeight - window.innerHeight,
    );
    window.scrollTo({ top: maxScroll, behavior: "auto" });
    progressRef.current = 1;
    const id = window.requestAnimationFrame(() => setBeat(3));
    return () => window.cancelAnimationFrame(id);
  }, [ready, startAtTalk]);

  const jumpToProgress = useCallback(
    (targetFrac: number) => {
      const clamped = Math.max(0, Math.min(1, targetFrac));
      const maxScroll = Math.max(
        0,
        document.documentElement.scrollHeight - window.innerHeight,
      );
      const top = maxScroll * clamped;
      if (reducedMotion || !lenisRef.current) {
        window.scrollTo({ top, behavior: "auto" });
        progressRef.current = clamped;
        setBeat(beatFromProgress(clamped));
      } else {
        lenisRef.current.scrollTo(top, {
          duration: JUMP_DURATION,
          easing: LENIS_EASING,
        });
      }
    },
    [reducedMotion],
  );

  const jumpToCloseup = useCallback(() => jumpToProgress(0.62), [jumpToProgress]);
  const jumpToTalk = useCallback(() => jumpToProgress(1.0), [jumpToProgress]);
  const jumpToTop = useCallback(() => jumpToProgress(0.0), [jumpToProgress]);

  return { beat, progressRef, jumpToCloseup, jumpToTalk, jumpToTop };
}
