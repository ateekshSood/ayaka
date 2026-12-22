/**
 * Minimal, safe Markdown block tokenizer for chat replies.
 * Never outputs raw HTML — consumers render nodes directly as React elements.
 */

export type InlineNode =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "bold"; children: InlineNode[] }
  | { type: "italic"; children: InlineNode[] }
  | { type: "link"; href: string; label: string };

export type BlockNode =
  | { type: "code"; lang: string; value: string }
  | { type: "heading"; level: 1 | 2 | 3; children: InlineNode[] }
  | { type: "blockquote"; children: InlineNode[] }
  | { type: "list"; ordered: boolean; items: InlineNode[][] }
  | { type: "paragraph"; children: InlineNode[] };

const SAFE_URL_RE = /^(https?:\/\/|mailto:)/i;

function isSafeHref(url: string): boolean {
  return SAFE_URL_RE.test(url.trim());
}

const INLINE_PATTERN =
  "(`[^`\\n]+`|\\*\\*[^*\\n]+\\*\\*|\\*[^*\\n]+\\*|\\[([^\\]]+)\\]\\(([^)\\s]+)\\)|https?:\\/\\/[^\\s<>\"')]+)";

export function parseInline(text: string): InlineNode[] {
  const inlineRe = new RegExp(INLINE_PATTERN, "g");
  const nodes: InlineNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = inlineRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push({ type: "text", value: text.slice(lastIndex, match.index) });
    }

    const raw = match[0];
    if (raw.startsWith("`") && raw.endsWith("`")) {
      nodes.push({ type: "code", value: raw.slice(1, -1) });
    } else if (raw.startsWith("**") && raw.endsWith("**")) {
      nodes.push({ type: "bold", children: parseInline(raw.slice(2, -2)) });
    } else if (raw.startsWith("*") && raw.endsWith("*")) {
      nodes.push({ type: "italic", children: parseInline(raw.slice(1, -1)) });
    } else if (match[2] !== undefined && match[3] !== undefined) {
      if (isSafeHref(match[3])) {
        nodes.push({ type: "link", href: match[3], label: match[2] });
      } else {
        nodes.push({ type: "text", value: raw });
      }
    } else if (isSafeHref(raw)) {
      nodes.push({ type: "link", href: raw, label: raw });
    } else {
      nodes.push({ type: "text", value: raw });
    }

    lastIndex = match.index + raw.length;
  }

  if (lastIndex < text.length) {
    nodes.push({ type: "text", value: text.slice(lastIndex) });
  }

  return nodes;
}

export function parseMarkdown(markdown: string): BlockNode[] {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const blocks: BlockNode[] = [];
  const lines = normalized.split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block (supports unclosed fences during streaming)
    const fenceMatch = line.match(/^```([\w-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].match(/^```\s*$/)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // skip closing fence
      blocks.push({ type: "code", lang, value: codeLines.join("\n") });
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3;
      blocks.push({ type: "heading", level, children: parseInline(headingMatch[2]) });
      i += 1;
      continue;
    }

    // Blockquote
    if (line.startsWith("> ")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].startsWith("> ")) {
        quoteLines.push(lines[i].slice(2));
        i += 1;
      }
      blocks.push({
        type: "blockquote",
        children: parseInline(quoteLines.join(" ")),
      });
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(line)) {
      const items: InlineNode[][] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        items.push(parseInline(lines[i].replace(/^[-*]\s+/, "")));
        i += 1;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line)) {
      const items: InlineNode[][] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(parseInline(lines[i].replace(/^\d+\.\s+/, "")));
        i += 1;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    // Paragraph (join consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].match(/^```/) &&
      !lines[i].match(/^(#{1,3})\s+/) &&
      !lines[i].startsWith("> ") &&
      !/^[-*]\s+/.test(lines[i]) &&
      !/^\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({
      type: "paragraph",
      children: parseInline(paraLines.join("\n")),
    });
  }

  return blocks;
}
