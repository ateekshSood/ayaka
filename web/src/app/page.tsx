"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import type { HeadScreenBounds, TapReaction } from "@/components/scene/avatarTypes";
import { BeatOverlays } from "@/components/ui/BeatOverlays";
import { GlassCursor } from "@/components/ui/GlassCursor";
import { SvgGlassFilters } from "@/components/ui/SvgGlassFilters";
import { VisualNovelPanel } from "@/components/ui/VisualNovelPanel";
import { useAyakaChat } from "@/hooks/useAyakaChat";
import { useScrollStory } from "@/hooks/useScrollStory";
import { useViewport } from "@/hooks/useViewport";

function NightLoadingFallback() {
  return (
    <div
      aria-hidden="true"
      className="fixed inset-0"
      style={{
        background:
          "radial-gradient(ellipse 68% 62% at 50% 48%, #121a2c 0%, #07090f 100%)",
      }}
    />
  );
}

const AyakaScene = dynamic(
  () => import("@/components/scene/AyakaScene").then((mod) => mod.AyakaScene),
  {
    ssr: false,
    loading: () => <NightLoadingFallback />,
  },
);

const STIR_MUMBLES = [
  "mm… five more minutes…",
  "ngh… too early…",
  "okay… okay, I'm up…",
  "one second…",
] as const;

const AWAKE_REACTIONS: ReadonlyArray<TapReaction["kind"]> = [
  "awake-blink",
  "awake-surprised",
  "awake-pout",
];

export default function HomePage() {
  const chat = useAyakaChat();
  const viewport = useViewport();

  const [tapReaction, setTapReaction] = useState<TapReaction | null>(null);
  const [mumble, setMumble] = useState<string | null>(null);
  const [fallbackActive, setFallbackActive] = useState(false);

  const headBtnRef = useRef<HTMLButtonElement | null>(null);
  const talkBtnRef = useRef<HTMLButtonElement | null>(null);
  const headBoundsRef = useRef<HeadScreenBounds | null>(null);
  const tapSeqRef = useRef(0);
  const stirCountRef = useRef(0);
  const awakeCountRef = useRef(0);
  const mumbleTimerRef = useRef<number | null>(null);
  const glideTimerRef = useRef<number | null>(null);
  const prevStateRef = useRef(chat.avatarState);
  const userScrolledSinceWakeRef = useRef(false);

  const cancelAutoGlide = useCallback(() => {
    userScrolledSinceWakeRef.current = true;
    if (glideTimerRef.current !== null) {
      window.clearTimeout(glideTimerRef.current);
      glideTimerRef.current = null;
    }
  }, []);

  const startAtTalk = chat.hydrated && chat.messages.length > 0;
  const scroll = useScrollStory({
    reducedMotion: chat.reducedMotion,
    startAtTalk,
    ready: chat.hydrated,
    onUserScroll: cancelAutoGlide,
  });

  // Track render count during scroll checks in development only
  useEffect(() => {
    if (process.env.NODE_ENV !== "development") return;
    const g = window as unknown as { __ayakaRenders?: number };
    g.__ayakaRenders = (g.__ayakaRenders ?? 0) + 1;
  });

  // When wake finishes (stirring -> awake), smile and glide to Beat 3 ~1.5s later
  // unless the user scrolled in the meantime.
  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = chat.avatarState;

    if (prev === "stirring" && chat.avatarState === "awake") {
      if (mumbleTimerRef.current !== null) {
        window.clearTimeout(mumbleTimerRef.current);
        mumbleTimerRef.current = null;
      }
      const clearId = window.setTimeout(() => setMumble(null), 0);

      if (!userScrolledSinceWakeRef.current && scroll.progressRef.current < 0.85) {
        if (glideTimerRef.current !== null) window.clearTimeout(glideTimerRef.current);
        glideTimerRef.current = window.setTimeout(() => {
          glideTimerRef.current = null;
          if (!userScrolledSinceWakeRef.current && scroll.progressRef.current < 0.85) {
            scroll.jumpToTalk();
          }
        }, 1500);
      }
      return () => window.clearTimeout(clearId);
    }

    if (chat.avatarState === "asleep" && prev === "stirring") {
      const clearId = window.setTimeout(() => setMumble(null), 0);
      return () => window.clearTimeout(clearId);
    }
  }, [chat.avatarState, scroll]);

  useEffect(() => {
    return () => {
      if (mumbleTimerRef.current !== null) window.clearTimeout(mumbleTimerRef.current);
      if (glideTimerRef.current !== null) window.clearTimeout(glideTimerRef.current);
    };
  }, []);

  const showMumble = useCallback((text: string) => {
    setMumble(text);
    if (mumbleTimerRef.current !== null) window.clearTimeout(mumbleTimerRef.current);
    mumbleTimerRef.current = window.setTimeout(() => {
      setMumble(null);
      mumbleTimerRef.current = null;
    }, 2400);
  }, []);

  const handleTapFace = useCallback(() => {
    // Calm mode disables playful taps when awake (never prevents waking if asleep).
    if (chat.avatarState === "awake") {
      if (chat.calm) return;
      const idx = awakeCountRef.current++;
      const kind = AWAKE_REACTIONS[idx % AWAKE_REACTIONS.length];
      setTapReaction({ seq: ++tapSeqRef.current, kind, variant: idx });
      return;
    }

    if (chat.avatarState === "stirring") {
      // Extra taps give small different reactions and NEVER send another wake request.
      const idx = stirCountRef.current++;
      setTapReaction({ seq: ++tapSeqRef.current, kind: "stir", variant: idx });
      showMumble(STIR_MUMBLES[idx % STIR_MUMBLES.length]);
      return;
    }

    // Asleep -> first tap starts backend immediately + instant scrunch/mumble!
    userScrolledSinceWakeRef.current = false;
    stirCountRef.current = 0;
    setTapReaction({ seq: ++tapSeqRef.current, kind: "stir", variant: 0 });
    showMumble(STIR_MUMBLES[0]);
    void chat.wake();
  }, [chat, showMumble]);

  // Direct DOM positioning of head hitbox & "Talk to her" hoodie link — zero React re-renders per frame!
  const handleHeadBounds = useCallback((bounds: HeadScreenBounds) => {
    headBoundsRef.current = bounds;
    const btn = headBtnRef.current;
    if (btn) {
      btn.style.left = `${bounds.left.toFixed(1)}px`;
      btn.style.top = `${bounds.top.toFixed(1)}px`;
      btn.style.width = `${bounds.width.toFixed(1)}px`;
      btn.style.height = `${bounds.height.toFixed(1)}px`;
    }
    const talk = talkBtnRef.current;
    if (talk && scroll.progressRef.current < 0.25) {
      talk.style.top = `${bounds.hoodieTop.toFixed(1)}px`;
      talk.style.left = `${bounds.hoodieCenterX.toFixed(1)}px`;
    }
  }, [scroll.progressRef]);

  const handleTalkClick = useCallback(() => {
    if (chat.avatarState === "awake") {
      scroll.jumpToTalk();
    } else {
      scroll.jumpToCloseup();
    }
  }, [chat.avatarState, scroll]);

  return (
    <>
      <SvgGlassFilters />
      <GlassCursor reducedMotion={chat.reducedMotion} />

      {/* Accessible page heading (visual wordmark renders inside 3D behind Ayaka) */}
      <h1 className="sr-only">Ayaka</h1>

      {/* Fixed full-bleed 3D stage (fades softly in 0.6s once avatar is ready) */}
      <AyakaScene
        avatarState={chat.avatarState}
        calm={chat.calm}
        lowPower={chat.lowPower}
        reducedMotion={chat.reducedMotion}
        isDesktop={viewport.isDesktop}
        scrollProgressRef={scroll.progressRef}
        expressionTrigger={chat.expressionTrigger}
        tapReaction={tapReaction}
        wakeError={chat.wakeError}
        mumble={mumble}
        onHeadBounds={handleHeadBounds}
        onTapFallbackFace={handleTapFace}
        onFallbackChange={setFallbackActive}
      />

      {/* Real accessible head/face hitbox following her head bone at every beat & screen size.
          Omitted in no-WebGL fallback mode so only one wake button exists. */}
      {!fallbackActive && (
        <button
          ref={headBtnRef}
          type="button"
          id="ayaka-face-hitbox"
          aria-label={
            chat.avatarState === "awake"
              ? chat.calm
                ? "Ayaka"
                : "Tap Ayaka"
              : chat.avatarState === "stirring"
                ? "Ayaka is waking up"
                : "Wake Ayaka"
          }
          onClick={handleTapFace}
          className="fixed z-25 rounded-full bg-transparent focus-visible:outline-2 focus-visible:outline-white focus-visible:outline-offset-2"
          style={{ left: "40%", top: "10%", width: "20%", height: "30%" }}
        />
      )}

      {/* Beat 1 glass "Talk to her" over hoodie + Beat 2 split Reggae One glass title */}
      <BeatOverlays
        progressRef={scroll.progressRef}
        avatarState={chat.avatarState}
        calm={chat.calm}
        isDesktop={viewport.isDesktop}
        reducedMotion={chat.reducedMotion}
        mumble={mumble}
        wakeError={chat.wakeError}
        talkBtnRef={talkBtnRef}
        onTalkClick={handleTalkClick}
      />

      {/* Beat 3 liquid-glass visual-novel dialogue panel (always mounted, zero scroll re-renders) */}
      <VisualNovelPanel
        messages={chat.messages}
        avatarState={chat.avatarState}
        calm={chat.calm}
        isStreaming={chat.isStreaming}
        isRewaking={chat.isRewaking}
        hasQueuedReply={chat.hasQueuedReply}
        isDesktop={viewport.isDesktop}
        wakeError={chat.wakeError}
        progressRef={scroll.progressRef}
        onSend={chat.sendMessage}
        onStop={chat.stop}
        onRetry={chat.retry}
        onClear={chat.clearChat}
      />

      {/* Screen-reader live region announces finished replies, not tokens */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {chat.announcement}
      </div>

      {/* Scrollable runway driving the 3 continuous story beats */}
      <div aria-hidden="true" className="pointer-events-none relative z-10 h-[340vh] w-full" />
    </>
  );
}
