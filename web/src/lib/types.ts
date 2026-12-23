export type ChatRole = "user" | "assistant";

export interface ApiMessage {
  role: ChatRole;
  content: string;
}

export interface ChatMessage extends ApiMessage {
  id: string;
  createdAt: number;
  status: "streaming" | "done" | "error";
  error?: string;
  /** True for local UI placeholders (e.g. stopped/cancelled notices) excluded from API history. */
  synthetic?: boolean;
}

export type AvatarState = "asleep" | "stirring" | "awake";

export type ExpressionName =
  | "neutral"
  | "happy"
  | "smileClosed"
  | "sad"
  | "flustered"
  | "surprised"
  | "sleepy"
  | "thoughtful"
  | "smug"
  | "wink"
  | "laugh"
  | "uwu";

export interface ExpressionTrigger {
  name: ExpressionName;
  token: string;
  weight: number;
  holdMs: number;
  priority: number;
  triggeredAt: number;
}

export interface SendMessageInput {
  messages: ApiMessage[];
  calm: boolean;
}

export interface AyakaBackend {
  /** Resolves when the model runtime is warm and ready for replies. */
  wake(signal: AbortSignal): Promise<void>;
  /** Streams assistant reply tokens. No system prompt is added here. */
  sendMessage(
    input: SendMessageInput,
    onToken: (chunk: string) => void,
    signal: AbortSignal,
    onCalm?: (calm: boolean) => void,
    onWaking?: () => void,
  ): Promise<void>;
}
