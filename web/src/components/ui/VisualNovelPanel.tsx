"use client";

import { ArrowUp, RotateCcw, Square } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type MutableRefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { MarkdownMessage } from "@/components/chat/MarkdownMessage";
import { MAX_USER_CHARS } from "@/lib/backend";
import { stripEmoticons } from "@/lib/emoticons";
import type { AvatarState, ChatMessage } from "@/lib/types";
import { RollLabel } from "./RollLabel";

export interface VisualNovelPanelProps {
  messages: ChatMessage[];
  avatarState: AvatarState;
  calm: boolean;
  isStreaming: boolean;
  isRewaking?: boolean;
  hasQueuedReply: boolean;
  isDesktop: boolean;
  wakeError: string | null;
  progressRef: MutableRefObject<number>;
  onSend: (text: string) => void;
  onStop: () => void;
  onRetry: (messageId: string) => void;
  onClear: () => void;
}

/**
 * Beat 3 chat framed like a visual novel in dark midnight liquid glass:
 * - No footer row, no credits, no "Wake her" button
 * - While asleep: shows only "She's asleep. Tap her to wake her." and saved history
 * - Input appears once she is awake; zero outline/box, underline turns white on focus
 */
export function VisualNovelPanel({
  messages,
  avatarState,
  calm,
  isStreaming,
  isRewaking = false,
  hasQueuedReply,
  isDesktop,
  wakeError,
  progressRef,
  onSend,
  onStop,
  onRetry,
  onClear,
}: VisualNovelPanelProps) {
  const [draft, setDraft] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const inputId = useId();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);

  const ink = "text-[#eef2f8]";
  const inkMuted = "text-[#9aa7bd]";
  const hairline = "border-[#eef2f8]/16";

  const isAwake = avatarState === "awake";

  const lastAssistantIdx = (() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === "assistant") return i;
    }
    return -1;
  })();

  const currentAssistant =
    lastAssistantIdx >= 0 ? messages[lastAssistantIdx] : null;
  const lastUser = (() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === "user") return messages[i];
    }
    return null;
  })();

  const historyCutoff =
    lastAssistantIdx >= 0
      ? Math.max(0, lastAssistantIdx - 1)
      : Math.max(0, messages.length - 1);
  const olderMessages = messages.slice(0, historyCutoff);

  const activeText = currentAssistant
    ? calm
      ? stripEmoticons(currentAssistant.content)
      : currentAssistant.content
    : "";

  useEffect(() => {
    if (!showHistory && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [activeText.length, showHistory, currentAssistant?.status]);

  const submit = () => {
    const trimmed = draft.trim();
    if (!trimmed || isStreaming || !isAwake) return;
    onSend(trimmed);
    setDraft("");
    setShowHistory(false);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    submit();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  // Dark liquid glass keeping >= 4.5:1 contrast even with brighter Beat 3 city lights behind it.
  const panelBg = isDesktop
    ? calm
      ? "rgba(14, 21, 36, 0.62)"
      : "rgba(14, 21, 36, 0.58)"
    : "rgba(14, 21, 36, 0.88)";

  // Drive panel visibility & vertical condense directly on DOM ref (zero React renders on scroll).
  useEffect(() => {
    let rafId = 0;
    const offsetMax = isDesktop ? 28 : 36;
    const tick = () => {
      const el = sectionRef.current;
      if (el) {
        const vis = Math.max(0, Math.min(1, (progressRef.current - 0.78) / 0.2));
        el.style.opacity = vis.toFixed(3);
        el.style.transform = `translate3d(0, ${((1 - vis) * offsetMax).toFixed(1)}px, 0)`;
        el.style.pointerEvents = vis > 0.25 ? "auto" : "none";
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [progressRef, isDesktop]);

  return (
    <section
      ref={sectionRef}
      aria-label="Talk with Ayaka"
      style={{
        opacity: 0,
        transform: `translate3d(0, ${isDesktop ? 28 : 36}px, 0)`,
        pointerEvents: "none",
        willChange: "transform, opacity",
      }}
      className={[
        "fixed z-30 transition-colors duration-700",
        isDesktop
          ? "right-[6vw] bottom-[11vh] w-[min(540px,45vw)]"
          : "right-3 bottom-3 left-3",
      ].join(" ")}
    >
      <div
        className={[
          "liquid-glass-panel flex flex-col rounded-[24px] border border-[#eef2f8]/16 transition-colors duration-700",
          isDesktop ? "liquid-glass-panel-refract px-8 py-7" : "px-5 py-4",
          ink,
        ].join(" ")}
        style={{
          backgroundColor: panelBg,
          maxHeight: isDesktop ? "62vh" : "44vh",
        }}
      >
        {/* Quiet top row: speaker name + History / Clear when relevant */}
        <div className="mb-3 flex items-baseline justify-between gap-4">
          <span className="font-display glass-title-word text-[21px] font-normal tracking-[0.02em]">
            Ayaka
          </span>

          <div className={`flex items-center gap-4 text-xs ${inkMuted}`}>
            {olderMessages.length > 0 && (
              <button
                type="button"
                onClick={() => setShowHistory((prev) => !prev)}
                className="group/roll underline-offset-4 transition-colors hover:text-white hover:underline"
              >
                <RollLabel>
                  {showHistory ? "Current" : `History (${olderMessages.length})`}
                </RollLabel>
              </button>
            )}
            {(messages.length > 0 || isStreaming || hasQueuedReply) && (
              <button
                type="button"
                onClick={() => {
                  setShowHistory(false);
                  onClear();
                }}
                className="group/roll underline-offset-4 transition-colors hover:text-white hover:underline"
              >
                <RollLabel>Clear</RollLabel>
              </button>
            )}
          </div>
        </div>

        {/* Scrollable dialogue body */}
        <div ref={scrollRef} className="vn-scroll flex-1 overflow-y-auto pr-1">
          {showHistory ? (
            <div className="space-y-4 pb-2">
              {olderMessages.map((msg) => (
                <div
                  key={msg.id}
                  className={`border-b pb-3 last:border-b-0 ${hairline}`}
                >
                  <p className={`mb-1 text-[11px] uppercase tracking-[0.08em] ${inkMuted}`}>
                    {msg.role === "user" ? "You" : "Ayaka"}
                  </p>
                  {msg.role === "assistant" ? (
                    <div className="text-sm leading-relaxed text-[#eef2f8]">
                      <MarkdownMessage
                        content={calm ? stripEmoticons(msg.content) : msg.content}
                        calm={calm}
                      />
                    </div>
                  ) : (
                    <p className="text-sm leading-relaxed text-[#eef2f8]">{msg.content}</p>
                  )}
                </div>
              ))}
            </div>
          ) : !isAwake ? (
            <div className="space-y-3 py-1">
              <p
                className={[
                  "text-[#eef2f8]",
                  isDesktop ? "text-[18px] leading-[1.6]" : "text-[15.5px] leading-[1.55]",
                ].join(" ")}
              >
                {wakeError
                  ? wakeError
                  : avatarState === "stirring"
                    ? "She's a heavy sleeper. This can take about two minutes."
                    : "She's asleep. Tap her to wake her."}
              </p>

              {/* Show saved history preview cleanly if returning visitor is asleep */}
              {messages.length > 0 && lastUser && (
                <p className={`text-xs leading-relaxed ${inkMuted}`}>
                  Last saved: {lastUser.content}
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-2.5 pb-2">
              {lastUser && (
                <p className={`text-xs leading-relaxed ${inkMuted}`}>
                  You: {lastUser.content}
                </p>
              )}

              {!currentAssistant ? (
                <div className="py-1">
                  <p
                    className={[
                      "text-[#eef2f8]",
                      isDesktop ? "text-[19px] leading-[1.6]" : "text-[15.5px] leading-[1.55]",
                    ].join(" ")}
                  >
                    {calm
                      ? "I'm here and listening. Take your time."
                      : "Hey. Glad you're still up."}
                  </p>
                </div>
              ) : currentAssistant.status === "streaming" && !activeText ? (
                <div className="flex flex-wrap items-center gap-1.5 py-3" aria-label={isRewaking ? "Ayaka is waking back up" : "Ayaka is typing"}>
                  <span
                    aria-hidden="true"
                    className="typing-dot h-1.5 w-1.5 rounded-full bg-[#eef2f8]/80"
                  />
                  <span
                    aria-hidden="true"
                    className="typing-dot h-1.5 w-1.5 rounded-full bg-[#eef2f8]/80"
                    style={{ animationDelay: "160ms" }}
                  />
                  <span
                    aria-hidden="true"
                    className="typing-dot h-1.5 w-1.5 rounded-full bg-[#eef2f8]/80"
                    style={{ animationDelay: "320ms" }}
                  />
                  {isRewaking && (
                    <span className={`ml-1.5 text-xs ${inkMuted}`}>
                      I dozed off. Give me about two minutes…
                    </span>
                  )}
                </div>
              ) : (
                <div
                  className={[
                    "vn-dialogue text-[#eef2f8]",
                    isDesktop ? "text-[18px] leading-[1.62]" : "text-[15.5px] leading-[1.58]",
                  ].join(" ")}
                >
                  <MarkdownMessage content={activeText} calm={calm} />
                </div>
              )}

              {currentAssistant?.status === "error" && (
                <div className="flex items-center justify-between gap-3 pt-1 text-sm">
                  <span className={inkMuted}>
                    {currentAssistant.error || "Couldn't finish that reply."}
                  </span>
                  <button
                    type="button"
                    onClick={() => onRetry(currentAssistant.id)}
                    className="inline-flex shrink-0 items-center gap-1 font-medium text-white underline-offset-4 hover:underline"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Retry
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* One clean line-style input (appears once awake; underline turns white on focus, zero outline/box) */}
        {isAwake && (
          <form
            onSubmit={handleSubmit}
            className="mt-3 flex items-center gap-3 border-b border-white/22 pb-2 transition-colors duration-200 focus-within:border-white"
          >
            <label htmlFor={inputId} className="sr-only">
              Say something to Ayaka
            </label>
            <textarea
              id={inputId}
              rows={1}
              maxLength={MAX_USER_CHARS}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={calm ? "Take your time…" : "Say something…"}
              className="max-h-[84px] min-h-[26px] flex-1 resize-none border-0 bg-transparent text-base leading-6 text-[#eef2f8] placeholder:text-[#9aa7bd]/75 focus:outline-none focus-visible:outline-none lg:text-[15px]"
            />

            {isStreaming || hasQueuedReply ? (
              <button
                type="button"
                onClick={onStop}
                aria-label={hasQueuedReply && !isStreaming ? "Cancel queued reply" : "Stop generating"}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-white transition-opacity hover:opacity-75"
              >
                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!draft.trim()}
                aria-label="Send message"
                className={[
                  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors",
                  draft.trim()
                    ? "bg-white text-[#07090f] hover:bg-white/90"
                    : "text-[#9aa7bd]/55",
                ].join(" ")}
              >
                <ArrowUp className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </form>
        )}
      </div>
    </section>
  );
}
