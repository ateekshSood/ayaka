import type { ApiMessage, AyakaBackend, SendMessageInput } from "./types";

/** Only the most recent turns are sent to the model backend. */
export const MAX_CONTEXT_MESSAGES = 20;

const WAKE_DELAY_MS = 2600;
const TOKEN_DELAY_MS = 22;

let shouldFailNextErrorDemo = true;

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError());

  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      window.clearTimeout(timer);
      reject(abortError());
    };

    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function pickMockReply(messages: ApiMessage[], calm: boolean): string {
  // Collect consecutive trailing user messages (e.g. when more than one arrived while waking).
  const trailingUser: string[] = [];
  for (let i = messages.length - 1; i >= 0 && messages[i].role === "user"; i -= 1) {
    trailingUser.unshift(messages[i].content);
  }
  const combined = trailingUser.join(" ").toLowerCase();
  const last = (messages[messages.length - 1]?.content ?? "").toLowerCase();

  if (calm) {
    if (combined.includes("sleep") || combined.includes("tired") || combined.includes("exhausted")) {
      return [
        "That sounds really heavy to carry right now. You don't have to figure everything out tonight ^_^",
        "",
        "If you'd like, we can take it one small step at a time, or you can just talk through whatever is sitting on your chest. I'm listening :3",
      ].join("\n");
    }
    return [
      "I hear you. Thank you for telling me instead of holding it all inside ^_^",
      "",
      "I'm right here with you. Take a slow breath if you want, and tell me what's weighing on you most right now — we don't have to rush anything.",
    ].join("\n");
  }

  if (trailingUser.length > 1) {
    const joined = trailingUser.map((m) => `"${m.trim()}"`).join(" and ");
    return `Okay, I'm awake now! I caught both of your messages — ${joined} ^_^ Pull up a chair, what should we dive into first? :3`;
  }

  // Dedicated mock triggers so every expression & layout state can be tested easily.
  if (last.includes("sad") || last.includes("cry") || last.includes("spilled") || last.includes("lost")) {
    return "Oh nooo, my heart just dropped for you T_T Come sit under the desk lamp for a second, okay? We'll patch things up together ^_^";
  }
  if (last.includes("laugh") || last.includes("joke") || last.includes("funny") || last.includes("hilarious")) {
    return "STOP I literally almost knocked my mug over XD That was way too good — you actually caught me completely off guard ^_^ :3";
  }
  if (last.includes("wink") || last.includes("secret") || last.includes("smooth")) {
    return "Ooh, keeping late-night secrets now? Don't worry, my lips are sealed ;) Well... unless snacks are involved :3";
  }
  if (last.includes("blush") || last.includes("fluster") || last.includes("cute") || last.includes("compliment")) {
    return "H-hey, don't just say that out of nowhere >_< My desk lamp is already warm enough, you know! ^_^";
  }
  if (last.includes("surprise") || last.includes("shock") || last.includes("whoa") || last.includes("plot twist")) {
    return "Wait — seriously?! o_o Okay, drop everything, I need the entire backstory right this second!";
  }
  if (last.includes("sleepy") || last.includes("nap") || last.includes("yawn") || last.includes("tired")) {
    return "Mm, late-night brain fog is so real -_- Even the dust motes look like they're drifting off... maybe grab some water and stretch? uwu";
  }
  if (last.includes("think") || last.includes("hmm") || last.includes("unsure") || last.includes("maybe")) {
    return "Hmm :/ that's actually a tricky one. Let's list the pros and cons side by side before picking a lane, yeah?";
  }
  if (last.includes("excited") || last.includes("yay") || last.includes("awesome") || last.includes("finished")) {
    return "YESS you actually pulled it off :D I knew you had it in you! Treat yourself to something cozy tonight ^_^";
  }
  if (last.includes("uwu") || last.includes("cozy") || last.includes("blanket") || last.includes("tea")) {
    return "Warm tea, dim amber lamp, and rain tapping on the window — peak cozy hours uwu :3";
  }
  if (last.includes("smug") || last.includes("cat") || last.includes("clever")) {
    return "Heh, I mean, I *did* call it from the very start :3";
  }
  if (last.includes("code") || last.includes("function") || last.includes("snippet") || last.includes("typescript")) {
    return [
      "Here's a tiny helper you can drop right in ^_^ Notice how the emoticons *inside* the code block won't mess with my face:",
      "",
      "```ts",
      "export function clamp(value: number, min: number, max: number) {",
      "  // XD T_T >_< inside code should be ignored!",
      "  return Math.min(Math.max(value, min), max);",
      "}",
      "```",
      "",
      "Also check https://example.com/notes:/test if you want a neat reference :3",
    ].join("\n");
  }
  if (last.includes("long") || last.includes("story") || last.includes("explain") || last.includes("homework")) {
    return [
      "Okay, pull up a chair — here's the cozy late-night breakdown :3",
      "",
      "### Step 1: Break the monster into tiny pieces",
      "When a problem looks huge at 1 AM, it's usually just **four small problems** wearing a trench coat. Pick the easiest one first just to get momentum rolling.",
      "",
      "### Step 2: Set a 20-minute timer",
      "- Close the tabs you don't need right now",
      "- Write a messy first version before polishing",
      "- Take a quick sip of water when the timer rings",
      "",
      "### Step 3: Check the edge cases",
      "1. Empty or missing input",
      "2. Unexpected formatting or long lines",
      "3. Resetting state cleanly when someone starts over",
      "",
      "> Small steady progress beats staring at a blank screen every single time.",
      "",
      "I'm keeping watch over the desk lamp while you tackle it ^_^",
    ].join("\n");
  }
  if (last.includes("expressions") || last.includes("faces") || last.includes("demo")) {
    return "Try typing keywords like `laugh`, `wink`, `blush`, `sad`, `surprise`, `sleepy`, `think`, `excited`, `uwu`, `smug`, `code`, or `long` — or `simulate error` to test retry :3 ^_^";
  }
  if (last.includes("hi") || last.includes("hello") || last.includes("hey") || last.includes("wake")) {
    return "Hey! Good to see you stop by the desk tonight ^_^ How's your evening going? :3";
  }

  return [
    "Ooh, tell me more about that ^_^ I just poured myself a mug and I'm all ears :3",
    "",
    "(Tip: send `code`, `long`, `laugh`, `wink`, `blush`, `sad`, `surprise`, `sleepy`, `think`, `uwu`, or `simulate error` to try different states!)",
  ].join("\n");
}

function splitIntoChunks(text: string): string[] {
  // Stream ~3-6 characters per tick so typing feels lively without hammering renders.
  return text.match(/.{1,5}|\n/g) ?? [text];
}

const mockBackend: AyakaBackend = {
  async wake(signal: AbortSignal): Promise<void> {
    await wait(WAKE_DELAY_MS, signal);
  },

  async sendMessage(
    input: SendMessageInput,
    onToken: (chunk: string) => void,
    signal: AbortSignal,
  ): Promise<void> {
    // Slice to the last ~20 turns to mirror the real API contract.
    const trimmedMessages = input.messages.slice(-MAX_CONTEXT_MESSAGES);
    const lastText = (trimmedMessages[trimmedMessages.length - 1]?.content ?? "").toLowerCase();

    await wait(320, signal);

    if (lastText.includes("simulate error") && shouldFailNextErrorDemo) {
      shouldFailNextErrorDemo = false;
      throw new Error("Connection hiccup while waiting for Ayaka. Please retry.");
    }

    // Re-arm the error demo for future separate error tests after a retry succeeds.
    if (lastText.includes("simulate error")) {
      shouldFailNextErrorDemo = true;
    }

    const fullReply = pickMockReply(trimmedMessages, input.calm);
    const chunks = splitIntoChunks(fullReply);

    for (const chunk of chunks) {
      await wait(TOKEN_DELAY_MS, signal);
      onToken(chunk);
    }
  },
};

/**
 * Swap this single export with the real FastAPI-on-Modal implementation
 * when the backend is ready. No UI components need to change.
 */
export const ayakaBackend: AyakaBackend = mockBackend;
