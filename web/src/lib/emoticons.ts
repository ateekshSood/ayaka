import type { ExpressionName, ExpressionTrigger } from "./types";

interface EmoticonRule {
  token: string;
  regex: RegExp;
  name: ExpressionName;
  weight: number;
  holdMs: number;
  /** Higher wins when a reply has multiple emoticons. ^_^ and :3 stay low so rarer ones shine. */
  priority: number;
}

const EMOTICON_RULES: EmoticonRule[] = [
  {
    token: "T_T",
    regex: /(?<![\w/])T_T(?![\w/])/g,
    name: "sad",
    weight: 0.85,
    holdMs: 3600,
    priority: 5,
  },
  {
    token: ";_;",
    regex: /(?<![\w/]);_;(?![\w/])/g,
    name: "sad",
    weight: 0.85,
    holdMs: 3600,
    priority: 5,
  },
  {
    token: "Q_Q",
    regex: /(?<![\w/])Q_Q(?![\w/])/g,
    name: "sad",
    weight: 0.8,
    holdMs: 3400,
    priority: 5,
  },
  {
    token: ">_<",
    regex: /(?<![\w/])>_<(?![\w/])/g,
    name: "flustered",
    weight: 0.85,
    holdMs: 2800,
    priority: 4,
  },
  {
    token: ">.<",
    regex: /(?<![\w/])>\.<(?![\w/])/g,
    name: "flustered",
    weight: 0.85,
    holdMs: 2800,
    priority: 4,
  },
  {
    token: "o_o",
    regex: /(?<![\w/])o_o(?![\w/])/g,
    name: "surprised",
    weight: 0.85,
    holdMs: 2600,
    priority: 4,
  },
  {
    token: "O_O",
    regex: /(?<![\w/])O_O(?![\w/])/g,
    name: "surprised",
    weight: 0.95,
    holdMs: 2800,
    priority: 4,
  },
  {
    token: "XD",
    regex: /(?<![A-Za-z0-9_])XD(?![A-Za-z0-9_])/g,
    name: "laugh",
    weight: 1.0,
    holdMs: 3000,
    priority: 4,
  },
  {
    token: "xD",
    regex: /(?<![A-Za-z0-9_])xD(?![A-Za-z0-9_])/g,
    name: "laugh",
    weight: 0.95,
    holdMs: 2800,
    priority: 4,
  },
  {
    token: ":D",
    regex: /(?<![A-Za-z0-9:/])\:D(?![A-Za-z0-9_])/g,
    name: "happy",
    weight: 0.6,
    holdMs: 3000,
    priority: 3,
  },
  {
    token: ";)",
    regex: /(?<![A-Za-z0-9:/]);\)(?![A-Za-z0-9_])/g,
    name: "wink",
    weight: 1.0,
    holdMs: 950,
    priority: 3,
  },
  {
    token: ":/",
    regex: /(?<![A-Za-z0-9:/]):\/(?![A-Za-z0-9/])/g,
    name: "thoughtful",
    weight: 0.65,
    holdMs: 2800,
    priority: 2,
  },
  {
    token: "-_-",
    regex: /(?<![\w/])-_-(?![\w/])/g,
    name: "sleepy",
    weight: 0.72,
    holdMs: 3000,
    priority: 2,
  },
  {
    token: "u_u",
    regex: /(?<![\w/])u_u(?![\w/])/g,
    name: "sleepy",
    weight: 0.72,
    holdMs: 3000,
    priority: 2,
  },
  {
    token: "uwu",
    regex: /(?<![A-Za-z0-9_])uwu(?![A-Za-z0-9_])/gi,
    name: "uwu",
    weight: 0.68,
    holdMs: 3000,
    priority: 2,
  },
  {
    token: "^.^",
    regex: /(?<![\w/])\^\.\^(?![\w/])/g,
    name: "smileClosed",
    weight: 0.6,
    holdMs: 950,
    priority: 1,
  },
  {
    token: "^_^",
    regex: /(?<![\w/])\^_\^(?![\w/])/g,
    name: "smileClosed",
    weight: 0.6,
    holdMs: 950,
    priority: 1,
  },
  {
    token: ":3",
    regex: /(?<![A-Za-z0-9:/]):3(?![A-Za-z0-9_])/g,
    name: "smug",
    weight: 0.5,
    holdMs: 2500,
    priority: 1,
  },
];

// Matches fenced code blocks, inline code spans, and URLs so we never touch them.
const PROTECTED_SEGMENT_RE =
  /(```[\s\S]*?```|`[^`\n]*`|https?:\/\/[^\s)>"']+|www\.[^\s)>"']+)/g;

/** Replace protected segments (code blocks, inline code, URLs) with spaces. */
function maskProtected(text: string): string {
  return text.replace(PROTECTED_SEGMENT_RE, (match) => " ".repeat(match.length));
}

export function detectBestExpression(
  text: string,
  now = Date.now(),
): ExpressionTrigger | null {
  const safe = maskProtected(text);
  let best: ExpressionTrigger | null = null;
  let bestIndex = -1;

  for (const rule of EMOTICON_RULES) {
    rule.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = rule.regex.exec(safe)) !== null) {
      const idx = match.index;
      if (
        best === null ||
        rule.priority > best.priority ||
        (rule.priority === best.priority && idx >= bestIndex)
      ) {
        best = {
          name: rule.name,
          token: match[0],
          weight: rule.weight,
          holdMs: rule.holdMs,
          priority: rule.priority,
          triggeredAt: now,
        };
        bestIndex = idx;
      }
    }
  }

  return best;
}

/**
 * Strip emoticons from plain-text segments only, preserving code blocks,
 * inline code, and URLs verbatim. Used when calm mode is active.
 */
export function stripEmoticons(text: string): string {
  const parts = text.split(PROTECTED_SEGMENT_RE);
  const cleaned = parts.map((part, index) => {
    // Odd indices are captured protected segments (code or URLs).
    if (index % 2 === 1) return part;

    let out = part;
    // Remove parenthesized emoticons first so "(^_^)" never leaves empty "()".
    for (const rule of EMOTICON_RULES) {
      const parenRe = new RegExp(
        `\\(\\s*${rule.regex.source.replace(/^\(\?<![^)]+\)/, "").replace(/\(\?![^)]+\)$/, "")}\\s*\\)`,
        rule.regex.flags,
      );
      out = out.replace(parenRe, "");
    }

    // When an emoticon separates a word from a capitalized next sentence ("sealed ;) Well"),
    // turn it into a period so sentences don't run together.
    for (const rule of EMOTICON_RULES) {
      const midSentenceRe = new RegExp(
        `([A-Za-z0-9])[ \\t]+${rule.regex.source}(?=[ \\t]+[A-Z])`,
        rule.regex.flags,
      );
      out = out.replace(midSentenceRe, "$1.");
    }

    for (const rule of EMOTICON_RULES) {
      rule.regex.lastIndex = 0;
      out = out.replace(rule.regex, "");
    }

    return out
      .replace(/[ \t]{2,}/g, " ")
      .replace(/[ \t]+([.,!?;:])/g, "$1")
      .replace(/[ \t]+\n/g, "\n");
  });

  return cleaned.join("").trim();
}
