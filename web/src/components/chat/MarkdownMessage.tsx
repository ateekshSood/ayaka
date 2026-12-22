"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  type BlockNode,
  type InlineNode,
  parseMarkdown,
} from "@/lib/markdown";

export interface MarkdownMessageProps {
  content: string;
  calm?: boolean;
}

interface CodeBlockProps {
  lang: string;
  value: string;
}

function CodeBlock({ lang, value }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 2000);
    } catch {
      // Clipboard API can be unavailable in restricted contexts.
    }
  };

  return (
    <div className="my-2.5 overflow-hidden rounded-2xl border border-[#eef2f8]/12 bg-[#07090f]/82 text-[#eef2f8]">
      <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-1.5 text-xs">
        <span className="font-mono text-white/65">{lang || "code"}</span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? "Code copied" : "Copy code"}
          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-white/75 transition-colors hover:bg-white/10 hover:text-white"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3" aria-hidden="true" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="vn-scroll overflow-x-auto p-3.5 text-xs leading-relaxed">
        <code className="font-mono">{value}</code>
      </pre>
    </div>
  );
}

function renderInlineNodes(nodes: InlineNode[], keyPrefix: string) {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.type) {
      case "text":
        return <span key={key}>{node.value}</span>;
      case "code":
        return (
          <code
            key={key}
            className="rounded-md bg-current/10 px-1.5 py-0.5 font-mono text-[0.86em]"
          >
            {node.value}
          </code>
        );
      case "bold":
        return (
          <strong key={key} className="font-semibold">
            {renderInlineNodes(node.children, key)}
          </strong>
        );
      case "italic":
        return (
          <em key={key} className="italic">
            {renderInlineNodes(node.children, key)}
          </em>
        );
      case "link":
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all underline decoration-white/65 decoration-1 underline-offset-2 transition-opacity hover:opacity-75"
          >
            {node.label}
          </a>
        );
    }
  });
}

function renderBlock(block: BlockNode, calm: boolean, index: number) {
  const key = `block-${index}`;
  switch (block.type) {
    case "code":
      return <CodeBlock key={key} lang={block.lang} value={block.value} />;
    case "heading": {
      const sizeClass =
        block.level === 1
          ? "text-[1.15em] font-semibold"
          : "text-[1.05em] font-semibold";
      return (
        <h3 key={key} className={`${sizeClass} leading-snug`}>
          {renderInlineNodes(block.children, key)}
        </h3>
      );
    }
    case "blockquote":
      return (
        <blockquote
          key={key}
          className={[
            "border-l-2 pl-3 italic opacity-80",
            calm ? "border-current/40" : "border-white/70",
          ].join(" ")}
        >
          {renderInlineNodes(block.children, key)}
        </blockquote>
      );
    case "list": {
      const ListTag = block.ordered ? "ol" : "ul";
      const listClass = block.ordered ? "list-decimal" : "list-disc";
      return (
        <ListTag key={key} className={`${listClass} space-y-1 pl-5`}>
          {block.items.map((item, itemIndex) => (
            <li key={`${key}-item-${itemIndex}`} className="break-words">
              {renderInlineNodes(item, `${key}-item-${itemIndex}`)}
            </li>
          ))}
        </ListTag>
      );
    }
    case "paragraph":
      return (
        <p key={key} className="whitespace-pre-wrap break-words">
          {renderInlineNodes(block.children, key)}
        </p>
      );
  }
}

export function MarkdownMessage({
  content,
  calm = false,
}: MarkdownMessageProps) {
  const blocks = parseMarkdown(content);
  return (
    <div className="space-y-2.5 text-current">
      {blocks.map((block, index) => renderBlock(block, calm, index))}
    </div>
  );
}
