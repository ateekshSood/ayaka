import type { ChatMessage } from "./types";

const STORAGE_KEY = "ayaka.chat.v1";

export interface StoredChatState {
  messages: ChatMessage[];
  calm: boolean;
  lowPower: boolean;
}

const DEFAULT_STATE: StoredChatState = {
  messages: [],
  calm: false,
  lowPower: false,
};

function isValidMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    (item.role === "user" || item.role === "assistant") &&
    typeof item.content === "string" &&
    typeof item.createdAt === "number" &&
    Number.isFinite(item.createdAt)
  );
}

export function loadChatState(): StoredChatState {
  if (typeof window === "undefined") return DEFAULT_STATE;

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_STATE;

    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return DEFAULT_STATE;

    const record = parsed as Record<string, unknown>;
    const rawMessages = Array.isArray(record.messages) ? record.messages : [];
    const messages: ChatMessage[] = [];

    for (const item of rawMessages) {
      if (!isValidMessage(item)) continue;
      const syntheticProp =
        (item as { synthetic?: unknown }).synthetic === true
          ? { synthetic: true }
          : {};
      // Recover cleanly if a previous session closed mid-stream.
      if (item.status === "streaming") {
        if (!item.content.trim()) continue;
        messages.push({ ...item, status: "done", ...syntheticProp });
      } else {
        messages.push({
          ...item,
          status: item.status === "error" ? "error" : "done",
          ...syntheticProp,
        });
      }
    }

    return {
      messages: messages.slice(-200),
      calm: Boolean(record.calm),
      lowPower: Boolean(record.lowPower),
    };
  } catch {
    return DEFAULT_STATE;
  }
}

export function saveChatState(state: StoredChatState): boolean {
  if (typeof window === "undefined") return false;

  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        messages: state.messages.slice(-200),
        calm: state.calm,
        lowPower: state.lowPower,
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export function clearChatStorage(lowPower: boolean): void {
  saveChatState({ messages: [], calm: false, lowPower });
}
