export type InlineNode =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "bold"; children: InlineNode[] }
  | { type: "italic"; children: InlineNode[] }
  | { type: "strike"; children: InlineNode[] }
  | { type: "link"; text: string; href: string };

export type MarkdownBlock =
  | { type: "paragraph"; children: InlineNode[] }
  | { type: "heading"; level: number; children: InlineNode[] }
  | { type: "code_block"; lang: string; code: string }
  | { type: "blockquote"; children: InlineNode[] }
  | { type: "list"; ordered: boolean; items: Array<{ marker: string; children: InlineNode[] }> }
  | { type: "hr" };

type LinkPart = { text: string; href?: string };

// Safe URL/Markdown link scanner matching questionLinks.ts (blocks javascript:, file:, credentials).
function splitSafeLinks(source: string): LinkPart[] {
  const parts: LinkPart[] = [];
  let start = 0;
  const url = /(?:https?|t3-thread):\/\//gi;
  for (;;) {
    const match = url.exec(source);
    if (!match) break;
    const offset = match.index;
    const markdown = source.slice(offset - 2, offset) === "](";
    const bracket = markdown ? source.lastIndexOf("[", offset - 2) : -1;
    if (offset > 0 && /[\w@]/.test(source.charAt(offset - 1))) continue;
    let end = url.lastIndex;
    let depth = 0;
    let square = 0;
    for (; end < source.length; end++) {
      const c = source.charAt(end);
      if (/\s|[<>"`]/.test(c)) break;
      if (c === "(") depth++;
      if (c === ")" && --depth < 0) break;
      if (c === "[") square++;
      if (c === "]" && --square < 0) break;
    }
    url.lastIndex = end;
    const labelStart = bracket >= start ? bracket : -1;
    const labelled = labelStart >= start && source.charAt(end) === ")";
    if (!labelled) while (end > offset && ".,;:!?".includes(source.charAt(end - 1))) end--;
    const href = source.slice(offset, end);
    try {
      const parsed = new URL(href);
      if (!parsed.hostname || parsed.username || parsed.password) continue;
    } catch {
      continue;
    }
    const before = labelled ? labelStart : offset;
    if (before > start) parts.push({ text: source.slice(start, before) });
    parts.push({ text: labelled ? source.slice(labelStart + 1, offset - 2) || href : href, href });
    start = labelled ? end + 1 : end;
  }
  if (start < source.length) parts.push({ text: source.slice(start) });
  return parts;
}

function parseTextWithLinks(text: string): InlineNode[] {
  if (!text) return [];
  const parts = splitSafeLinks(text);
  const out: InlineNode[] = [];
  for (const part of parts) {
    if (part.href) {
      out.push({ type: "link", text: part.text, href: part.href });
    } else if (part.text) {
      out.push({ type: "text", text: part.text });
    }
  }
  return out;
}

const INLINE_TOKEN_SOURCE =
  "(`[^`\\n]+`|\\*\\*[^*\\n](?:[\\s\\S]*?[^*\\n])?\\*\\*|__[^_\\n](?:[\\s\\S]*?[^_\\n])?__|~~[^~\\n]+~~|(?<!\\*)\\*[^*\\n]+?\\*(?!\\*)|(?<![\\w])_[^_\\n]+?_(?![\\w]))";

export function parseInlineMarkdown(source: string, depth = 0): InlineNode[] {
  if (!source) return [];
  if (depth > 6) return parseTextWithLinks(source);
  const out: InlineNode[] = [];
  // First protect links (including [label](url) with underscores/asterisks inside URLs).
  const linkParts = splitSafeLinks(source);
  for (const part of linkParts) {
    if (part.href) {
      out.push({ type: "link", text: part.text, href: part.href });
      continue;
    }
    const text = part.text;
    let last = 0;
    const tokenRe = new RegExp(INLINE_TOKEN_SOURCE, "g");
    for (;;) {
      const match = tokenRe.exec(text);
      if (!match) break;
      if (match.index > last) {
        out.push({ type: "text", text: text.slice(last, match.index) });
      }
      const token = match[0];
      if (token.startsWith("`") && token.endsWith("`")) {
        out.push({ type: "code", text: token.slice(1, -1) });
      } else if (
        (token.startsWith("**") && token.endsWith("**")) ||
        (token.startsWith("__") && token.endsWith("__"))
      ) {
        out.push({ type: "bold", children: parseInlineMarkdown(token.slice(2, -2), depth + 1) });
      } else if (token.startsWith("~~") && token.endsWith("~~")) {
        out.push({ type: "strike", children: parseInlineMarkdown(token.slice(2, -2), depth + 1) });
      } else if (
        (token.startsWith("*") && token.endsWith("*")) ||
        (token.startsWith("_") && token.endsWith("_"))
      ) {
        out.push({ type: "italic", children: parseInlineMarkdown(token.slice(1, -1), depth + 1) });
      } else {
        out.push({ type: "text", text: token });
      }
      last = match.index + token.length;
    }
    if (last < text.length) {
      out.push({ type: "text", text: text.slice(last) });
    }
  }
  return out;
}

const UNORDERED_LIST_RE = /^\s*[-*•]\s+(.*)$/;
const ORDERED_LIST_RE = /^\s*(\d+)[.)]\s+(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const FENCE_RE = /^(`{3,}|~{3,})\s*([A-Za-z0-9_+#.-]*)[^~`]*$/;
const HR_RE = /^(?:-{3,}|\*{3,}|_{3,})$/;

function isBlockBoundary(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (FENCE_RE.test(trimmed)) return true;
  if (HEADING_RE.test(trimmed)) return true;
  if (HR_RE.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (UNORDERED_LIST_RE.test(line) || ORDERED_LIST_RE.test(line)) return true;
  return false;
}

export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const normalized = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
  if (!normalized.trim()) return [];
  const lines =
    !normalized.includes("\n") && !normalized.includes("```") && /\\n(?:\d+[.)]|[-*])\s/.test(normalized)
      ? normalized.split("\\n")
      : normalized.split("\n");

  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    const fenceMatch = trimmed.match(FENCE_RE);
    if (fenceMatch) {
      const fence = fenceMatch[1] ?? "```";
      const lang = fenceMatch[2] ?? "";
      const closing = new RegExp(`^${fence[0]}{${fence.length},}$`);
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length && !closing.test((lines[i] ?? "").trim())) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: "code_block", lang, code: codeLines.join("\n") });
      continue;
    }

    const headingMatch = trimmed.match(HEADING_RE);
    if (headingMatch) {
      blocks.push({
        type: "heading",
        level: Math.min(6, Math.max(1, headingMatch[1]?.length ?? 1)),
        children: parseInlineMarkdown(headingMatch[2] ?? ""),
      });
      i += 1;
      continue;
    }

    if (HR_RE.test(trimmed)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test((lines[i] ?? "").trim())) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({
        type: "blockquote",
        children: parseInlineMarkdown(quoteLines.join("\n")),
      });
      continue;
    }

    const unorderedMatch = line.match(UNORDERED_LIST_RE);
    if (unorderedMatch) {
      const items: Array<{ marker: string; children: InlineNode[] }> = [];
      while (i < lines.length) {
        const m = (lines[i] ?? "").match(UNORDERED_LIST_RE);
        if (!m) break;
        items.push({ marker: "•", children: parseInlineMarkdown(m[1] ?? "") });
        i += 1;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    const orderedMatch = line.match(ORDERED_LIST_RE);
    if (orderedMatch) {
      const items: Array<{ marker: string; children: InlineNode[] }> = [];
      while (i < lines.length) {
        const m = (lines[i] ?? "").match(ORDERED_LIST_RE);
        if (!m) break;
        items.push({ marker: `${m[1]}.`, children: parseInlineMarkdown(m[2] ?? "") });
        i += 1;
      }
      blocks.push({ type: "list", ordered: true, items });
      continue;
    }

    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length && !isBlockBoundary(lines[i] ?? "")) {
      paraLines.push(lines[i] ?? "");
      i += 1;
    }
    blocks.push({
      type: "paragraph",
      children: parseInlineMarkdown(paraLines.join("\n")),
    });
  }

  return blocks;
}
