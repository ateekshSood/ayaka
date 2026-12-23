"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ayakaBackend, MAX_CONTEXT_MESSAGES, MAX_USER_CHARS } from "@/lib/backend";
import { shouldEnableCalmMode } from "@/lib/calm";
import { detectBestExpression, stripEmoticons } from "@/lib/emoticons";
import { clearChatStorage, loadChatState, saveChatState } from "@/lib/storage";
import type {
  ApiMessage,
  AvatarState,
  ChatMessage,
  ExpressionTrigger,
} from "@/lib/types";

const noopSubscribe = () => () => {};
const getClientTrue = () => true;
const getServerFalse = () => false;

function makeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

const SYNTHETIC_STOPPED_TEXT = "Response stopped.";
const SYNTHETIC_CANCELLED_TEXT = "Message cancelled before sending.";
const LEGACY_SYNTHETIC_TEXTS = new Set([
  SYNTHETIC_STOPPED_TEXT,
  SYNTHETIC_CANCELLED_TEXT,
]);

function toApiMessages(messages: ChatMessage[]): ApiMessage[] {
  const filtered = messages.filter((m) => {
    if (m.status === "error" || m.synthetic) return false;
    const trimmed = m.content.trim();
    if (!trimmed) return false;
    if (m.role === "assistant" && LEGACY_SYNTHETIC_TEXTS.has(trimmed)) {
      return false;
    }
    return true;
  });
  const recent = filtered.slice(-MAX_CONTEXT_MESSAGES);
  const firstUserIdx = recent.findIndex((m) => m.role === "user");
  if (firstUserIdx === -1) return [];
  return recent
    .slice(firstUserIdx)
    .map(({ role, content }) => ({ role, content }));
}

export function useAyakaChat() {
  const isClient = useSyncExternalStore(
    noopSubscribe,
    getClientTrue,
    getServerFalse,
  );
  const [initial] = useState(() => loadChatState());
  const [messages, setMessages] = useState<ChatMessage[]>(initial.messages);
  const [avatarState, setAvatarState] = useState<AvatarState>("asleep");
  const [calm, setCalm] = useState(initial.calm);
  const [lowPower, setLowPower] = useState(initial.lowPower);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isRewaking, setIsRewaking] = useState(false);
  const [hasQueuedReply, setHasQueuedReply] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [expressionTrigger, setExpressionTrigger] =
    useState<ExpressionTrigger | null>(null);
  const [wakeError, setWakeError] = useState<string | null>(null);

  const wakeAbortRef = useRef<AbortController | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const wakePromiseRef = useRef<Promise<boolean> | null>(null);
  const queuedRunRef = useRef<{
    history: ApiMessage[];
    calm: boolean;
    assistantId: string;
  } | null>(null);
  const avatarStateRef = useRef<AvatarState>("asleep");
  const calmRef = useRef(initial.calm);
  const messagesRef = useRef<ChatMessage[]>(initial.messages);
  const lastTokenExprRef = useRef<string | null>(null);

  useEffect(() => {
    avatarStateRef.current = avatarState;
  }, [avatarState]);

  useEffect(() => {
    calmRef.current = calm;
  }, [calm]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // Track prefers-reduced-motion live.
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // Persist history, calm mode, and low-power setting safely.
  useEffect(() => {
    if (!isClient) return;
    saveChatState({ messages, calm, lowPower });
  }, [isClient, messages, calm, lowPower]);

  // Cleanup any in-flight requests on unmount.
  useEffect(() => {
    return () => {
      wakeAbortRef.current?.abort();
      streamAbortRef.current?.abort();
    };
  }, []);

  const streamReply = useCallback(
    async (history: ApiMessage[], useCalm: boolean, assistantId: string) => {
      streamAbortRef.current?.abort();
      const controller = new AbortController();
      streamAbortRef.current = controller;
      lastTokenExprRef.current = null;
      setIsRewaking(false);
      setIsStreaming(true);

      let accumulated = "";
      let effectiveCalm = useCalm || calmRef.current;

      try {
        await ayakaBackend.sendMessage(
          { messages: history, calm: effectiveCalm },
          (chunk) => {
            if (controller.signal.aborted) return;
            setIsRewaking(false);
            accumulated += chunk;

            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, content: accumulated, status: "streaming" }
                  : m,
              ),
            );

            // Drive avatar expressions from emoticons as they appear (unless calm).
            if (!effectiveCalm && !calmRef.current) {
              const expr = detectBestExpression(accumulated);
              if (
                expr &&
                `${expr.name}:${expr.token}` !== lastTokenExprRef.current
              ) {
                lastTokenExprRef.current = `${expr.name}:${expr.token}`;
                setExpressionTrigger(expr);
              }
            }
          },
          controller.signal,
          (serverCalm) => {
            if (controller.signal.aborted) return;
            // Server can switch calm ON for the rest of the chat; never switch it OFF.
            if (serverCalm) {
              effectiveCalm = true;
              calmRef.current = true;
              setCalm(true);
              setExpressionTrigger(null);
            }
          },
          () => {
            if (!controller.signal.aborted) setIsRewaking(true);
          },
        );

        if (controller.signal.aborted) return;

        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, content: accumulated, status: "done", error: undefined }
              : m,
          ),
        );

        // Announce finished reply to screen readers (not individual tokens).
        const spoken = effectiveCalm ? stripEmoticons(accumulated) : accumulated;
        const preview = spoken.replace(/\s+/g, " ").trim().slice(0, 280);
        setAnnouncement(`Ayaka replied: ${preview}`);
      } catch (err) {
        setIsRewaking(false);
        if (controller.signal.aborted) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? accumulated
                  ? { ...m, content: accumulated, status: "done" }
                  : {
                      ...m,
                      content: SYNTHETIC_STOPPED_TEXT,
                      status: "done",
                      synthetic: true,
                    }
                : m,
            ),
          );
          setAnnouncement(SYNTHETIC_STOPPED_TEXT);
          return;
        }

        const message =
          err instanceof Error && err.name !== "AbortError"
            ? err.message
            : "Something went wrong while reaching Ayaka.";
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, status: "error", error: message }
              : m,
          ),
        );
        setAnnouncement(`Error: ${message}`);
      } finally {
        if (streamAbortRef.current === controller) {
          streamAbortRef.current = null;
          setIsRewaking(false);
          setIsStreaming(false);
        }
      }
    },
    [],
  );

  const wake = useCallback(async (): Promise<boolean> => {
    if (avatarStateRef.current === "awake") return true;
    if (wakePromiseRef.current) return wakePromiseRef.current;

    wakeAbortRef.current?.abort();
    const controller = new AbortController();
    wakeAbortRef.current = controller;

    setWakeError(null);
    setAvatarState("stirring");
    setAnnouncement("Waking Ayaka up.");

    const promise = ayakaBackend
      .wake(controller.signal)
      .then(() => {
        if (controller.signal.aborted) return false;
        setAvatarState("awake");
        setAnnouncement("Ayaka is awake.");
        return true;
      })
      .catch((err) => {
        if (controller.signal.aborted) return false;
        const message =
          err instanceof Error && err.name !== "AbortError"
            ? err.message
            : "Could not wake Ayaka right now.";
        setWakeError(message);
        setAvatarState("asleep");
        setAnnouncement(`Error: ${message}`);
        return false;
      })
      .finally(() => {
        if (wakePromiseRef.current === promise) {
          wakePromiseRef.current = null;
        }
      });

    wakePromiseRef.current = promise;
    return promise;
  }, []);

  const startAssistantTurn = useCallback(
    async (history: ApiMessage[], useCalm: boolean, assistantId: string) => {
      if (avatarStateRef.current !== "awake") {
        const alreadyWaiting = Boolean(wakePromiseRef.current);
        queuedRunRef.current = { history, calm: useCalm, assistantId };
        setHasQueuedReply(true);

        // If wake is already running, let that single waiter pick up the updated queue.
        if (alreadyWaiting) return;

        const ready = await wake();
        const queued = queuedRunRef.current;
        queuedRunRef.current = null;
        setHasQueuedReply(false);

        // Stopped or cleared while stirring.
        if (!queued) return;

        if (!ready) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === queued.assistantId
                ? {
                    ...m,
                    status: "error",
                    error: "Ayaka didn't finish waking up. Tap retry to try again.",
                  }
                : m,
            ),
          );
          return;
        }

        await streamReply(queued.history, queued.calm, queued.assistantId);
        return;
      }

      await streamReply(history, useCalm, assistantId);
    },
    [streamReply, wake],
  );

  const sendMessage = useCallback(
    (rawText: string) => {
      const text = rawText.trim().slice(0, MAX_USER_CHARS);
      if (!text || isStreaming) return;

      const triggersCalm = shouldEnableCalmMode(text);
      const nextCalm = calmRef.current || triggersCalm;
      if (nextCalm && !calmRef.current) {
        setCalm(true);
        calmRef.current = true;
        setExpressionTrigger(null);
      }

      const userMessage: ChatMessage = {
        id: makeId(),
        role: "user",
        content: text,
        createdAt: Date.now(),
        status: "done",
      };

      // If a reply is already queued while stirring, reuse that single placeholder
      // and move it after the new user message so no bubble gets stuck "streaming".
      const pending = queuedRunRef.current;
      if (pending && avatarStateRef.current !== "awake") {
        const withoutPending = messagesRef.current.filter(
          (m) => m.id !== pending.assistantId,
        );
        const placeholder: ChatMessage = {
          id: pending.assistantId,
          role: "assistant",
          content: "",
          createdAt: Date.now() + 1,
          status: "streaming",
        };
        const nextMessages = [...withoutPending, userMessage];
        messagesRef.current = [...nextMessages, placeholder];
        setMessages(messagesRef.current);

        const history = toApiMessages(nextMessages);
        void startAssistantTurn(history, nextCalm, pending.assistantId);
        return;
      }

      const assistantId = makeId();
      const assistantPlaceholder: ChatMessage = {
        id: assistantId,
        role: "assistant",
        content: "",
        createdAt: Date.now() + 1,
        status: "streaming",
      };

      const nextMessages = [...messagesRef.current, userMessage];
      messagesRef.current = [...nextMessages, assistantPlaceholder];
      setMessages(messagesRef.current);

      const history = toApiMessages(nextMessages);
      void startAssistantTurn(history, nextCalm, assistantId);
    },
    [isStreaming, startAssistantTurn],
  );

  const stop = useCallback(() => {
    // Also cancel queued reply if still stirring.
    if (queuedRunRef.current) {
      const queuedId = queuedRunRef.current.assistantId;
      queuedRunRef.current = null;
      setHasQueuedReply(false);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === queuedId
            ? {
                ...m,
                content: SYNTHETIC_CANCELLED_TEXT,
                status: "done",
                synthetic: true,
              }
            : m,
        ),
      );
      setAnnouncement("Stopped waiting for reply.");
      return;
    }

    streamAbortRef.current?.abort();
  }, []);

  const retry = useCallback(
    (errorMessageId: string) => {
      if (isStreaming) return;
      const list = messagesRef.current;
      const idx = list.findIndex((m) => m.id === errorMessageId);
      if (idx === -1) return;

      const priorHistory = toApiMessages(list.slice(0, idx));
      if (priorHistory.length === 0) return;

      setMessages((prev) =>
        prev.map((m) =>
          m.id === errorMessageId
            ? { ...m, content: "", status: "streaming", error: undefined }
            : m,
        ),
      );

      void startAssistantTurn(priorHistory, calmRef.current, errorMessageId);
    },
    [isStreaming, startAssistantTurn],
  );

  const clearChat = useCallback(() => {
    streamAbortRef.current?.abort();
    if (avatarStateRef.current === "stirring") {
      wakeAbortRef.current?.abort();
      wakeAbortRef.current = null;
      wakePromiseRef.current = null;
      setAvatarState("asleep");
      setWakeError(null);
    }
    queuedRunRef.current = null;
    setHasQueuedReply(false);
    lastTokenExprRef.current = null;
    messagesRef.current = [];
    setMessages([]);
    setCalm(false);
    calmRef.current = false;
    setExpressionTrigger(null);
    setAnnouncement("Chat cleared.");
    clearChatStorage(lowPower);
  }, [lowPower]);

  const toggleLowPower = useCallback(() => {
    setLowPower((prev) => !prev);
  }, []);

  return {
    hydrated: isClient,
    messages: isClient ? messages : [],
    avatarState,
    calm: isClient ? calm : false,
    lowPower: isClient ? lowPower : false,
    reducedMotion,
    isStreaming,
    isRewaking,
    hasQueuedReply,
    announcement,
    expressionTrigger,
    wakeError,
    wake,
    sendMessage,
    stop,
    retry,
    clearChat,
    toggleLowPower,
  };
}
