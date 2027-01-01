export type InlineNode =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "bold"; children: InlineNode[] }
  | { type: "italic"; children: InlineNode[] }
  | { type: "strike"; children: InlineNode[] }
  | { type: "link"; text: string; href: string };

export type TableAlign = "left" | "center" | "right";

export type MarkdownBlock =
  | { type: "paragraph"; children: InlineNode[] }
  | { type: "heading"; level: number; children: InlineNode[] }
  | { type: "code_block"; lang: string; code: string }
  | { type: "blockquote"; children: InlineNode[] }
  | {
      type: "list";
      ordered: boolean;
      items: Array<{ marker: string; checked?: boolean; children: InlineNode[] }>;
    }
  | {
      type: "table";
      alignments: TableAlign[];
      headers: InlineNode[][];
      rows: InlineNode[][][];
    }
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

const INLINE_MARKDOWN_CACHE_LIMIT = 512;
const inlineMarkdownCache = new Map<string, InlineNode[]>();
const BLOCK_MARKDOWN_CACHE_LIMIT = 256;
const blockMarkdownCache = new Map<string, MarkdownBlock[]>();

export function parseInlineMarkdown(source: string, depth = 0): InlineNode[] {
  if (!source) return [];
  if (depth === 0) {
    const cached = inlineMarkdownCache.get(source);
    if (cached) {
      inlineMarkdownCache.delete(source);
      inlineMarkdownCache.set(source, cached);
      return cached;
    }
  }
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
  if (depth === 0) {
    if (inlineMarkdownCache.size >= INLINE_MARKDOWN_CACHE_LIMIT) {
      const oldest = inlineMarkdownCache.keys().next().value;
      if (oldest !== undefined) inlineMarkdownCache.delete(oldest);
    }
    inlineMarkdownCache.set(source, out);
  }
  return out;
}

const UNORDERED_LIST_RE = /^\s*[-*+•]\s+(.*)$/;
const TASK_LIST_ITEM_RE = /^\[([ xX])\]\s+(.*)$/;
const ORDERED_LIST_RE = /^\s*(\d+)[.)]\s+(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const FENCE_RE = /^(`{3,}|~{3,})\s*([A-Za-z0-9_+#.-]*)[^~`]*$/;
const HR_RE = /^(?:-{3,}|\*{3,}|_{3,})$/;
const TABLE_ALIGN_CELL_RE = /^:?-{1,}:?$/;
const BR_TAG_RE = /<br\s*\/?>/gi;

export const MAX_TABLE_COLUMNS = 64;
export const MAX_TABLE_CELLS = 4000;

function inlineNodesToPlainText(nodes: InlineNode[]): string {
  let out = "";
  for (const node of nodes) {
    switch (node.type) {
      case "text":
      case "code":
      case "link":
        out += node.text;
        break;
      case "bold":
      case "italic":
      case "strike":
        out += inlineNodesToPlainText(node.children);
        break;
    }
  }
  return out;
}

export function computeMobileTableColumnWidths(
  headers: InlineNode[][],
  rows: InlineNode[][][],
): number[] {
  let colCount = headers.length;
  for (const row of rows) {
    if (row.length > colCount) colCount = row.length;
  }
  const widths: number[] = [];
  for (let ci = 0; ci < colCount; ci += 1) {
    let maxChars = 0;
    const measureCell = (cell: InlineNode[] | undefined) => {
      if (!cell || cell.length === 0) return;
      const plain = inlineNodesToPlainText(cell);
      for (const part of plain.split("\n")) {
        if (part.length > maxChars) maxChars = part.length;
      }
    };
    measureCell(headers[ci]);
    for (const row of rows) {
      measureCell(row[ci]);
    }
    widths.push(Math.min(240, Math.max(88, Math.ceil(maxChars * 7.5 + 24))));
  }
  return widths;
}

function splitRawTableCells(line: string): string[] {
  const trimmed = line.trim();
  const hasLeadingPipe = trimmed.startsWith("|");
  let start = hasLeadingPipe ? 1 : 0;
  let end = trimmed.length;
  if (end > start && trimmed[end - 1] === "|") {
    let backslashes = 0;
    for (let k = end - 2; k >= start && trimmed[k] === "\\"; k -= 1) {
      backslashes += 1;
    }
    if (backslashes % 2 === 0) end -= 1;
  }
  const lastBacktickRunStart = new Map<number, number>();
  for (let p = start; p < end; ) {
    if (trimmed[p] === "`") {
      let runEnd = p;
      while (runEnd < end && trimmed[runEnd] === "`") runEnd += 1;
      lastBacktickRunStart.set(runEnd - p, p);
      p = runEnd;
    } else {
      p += 1;
    }
  }
  const cells: string[] = [];
  let current = "";
  let inCodeTickLen = 0;
  let i = start;
  while (i < end) {
    const ch = trimmed[i] ?? "";
    if (ch === "\\" && i + 1 < end) {
      if (trimmed[i + 1] === "\\") {
        current += "\\\\";
        i += 2;
        continue;
      }
      if (trimmed[i + 1] === "|") {
        current += "|";
        i += 2;
        continue;
      }
    }
    if (ch === "`") {
      let runEnd = i;
      while (runEnd < end && trimmed[runEnd] === "`") runEnd += 1;
      const tickLen = runEnd - i;
      if (inCodeTickLen === 0) {
        const lastStart = lastBacktickRunStart.get(tickLen) ?? -1;
        if (lastStart > i) {
          inCodeTickLen = tickLen;
        }
      } else if (inCodeTickLen === tickLen) {
        inCodeTickLen = 0;
      }
      current += trimmed.slice(i, runEnd);
      i = runEnd;
      continue;
    }
    if (ch === "|" && inCodeTickLen === 0) {
      cells.push(current.trim());
      current = "";
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  cells.push(current.trim());
  return cells;
}

export function splitTableRow(line: string): string[] {
  return splitRawTableCells(line).map((cell) => cell.replace(BR_TAG_RE, "\n").trim());
}

export function parseTableDelimiterRow(line: string | undefined): TableAlign[] | null {
  if (!line) return null;
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  const rawCells = splitRawTableCells(trimmed);
  if (rawCells.length === 0 || rawCells.length > MAX_TABLE_COLUMNS) return null;
  if (rawCells.length === 1 && !trimmed.startsWith("|") && !trimmed.endsWith("|")) return null;
  const alignments: TableAlign[] = [];
  for (const cell of rawCells) {
    if (!TABLE_ALIGN_CELL_RE.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    alignments.push(left && right ? "center" : right ? "right" : "left");
  }
  return alignments;
}

function isTableStartAt(lines: string[], idx: number): TableAlign[] | null {
  const headerLine = lines[idx] ?? "";
  const delimiterLine = lines[idx + 1];
  if (!headerLine.includes("|") || !delimiterLine) return null;
  const alignments = parseTableDelimiterRow(delimiterLine);
  if (!alignments) return null;
  const headers = splitRawTableCells(headerLine);
  if (headers.length !== alignments.length) return null;
  return alignments;
}

function isBlockBoundary(lines: string[], idx: number): boolean {
  const line = lines[idx] ?? "";
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (FENCE_RE.test(trimmed)) return true;
  if (HEADING_RE.test(trimmed)) return true;
  if (HR_RE.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (UNORDERED_LIST_RE.test(line) || ORDERED_LIST_RE.test(line)) return true;
  if (isTableStartAt(lines, idx)) return true;
  return false;
}

export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const normalized = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
  if (!normalized.trim()) return [];
  const cached = blockMarkdownCache.get(normalized);
  if (cached) {
    blockMarkdownCache.delete(normalized);
    blockMarkdownCache.set(normalized, cached);
    return cached;
  }
  const lines =
    !normalized.includes("\n") && !normalized.includes("```") && /\\n(?:\d+[.)]|[-*])\s/.test(normalized)
      ? normalized.split("\\n")
      : normalized.split("\n");

  const blocks: MarkdownBlock[] = [];
  let remainingTableCells = MAX_TABLE_CELLS;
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

    const tableAlignments = isTableStartAt(lines, i);
    if (tableAlignments) {
      const colCount = tableAlignments.length;
      const rawBodyLines: string[] = [];
      let endIdx = i + 2;
      let exceededBounds = colCount > MAX_TABLE_COLUMNS || colCount > remainingTableCells;
      if (!exceededBounds) {
        while (endIdx < lines.length) {
          const rowLine = lines[endIdx] ?? "";
          if (!rowLine.trim() || !rowLine.includes("|")) break;
          if ((rawBodyLines.length + 2) * colCount > remainingTableCells) {
            exceededBounds = true;
            break;
          }
          rawBodyLines.push(rowLine);
          endIdx += 1;
        }
      }
      if (!exceededBounds) {
        remainingTableCells -= (rawBodyLines.length + 1) * colCount;
        const headerCells = splitTableRow(line);
        const bodyRows: InlineNode[][][] = rawBodyLines.map((rowLine) => {
          const cells = splitTableRow(rowLine);
          const normalizedRow: InlineNode[][] = [];
          for (let ci = 0; ci < colCount; ci += 1) {
            normalizedRow.push(parseInlineMarkdown(cells[ci] ?? ""));
          }
          return normalizedRow;
        });
        blocks.push({
          type: "table",
          alignments: tableAlignments,
          headers: headerCells.map((cell) => parseInlineMarkdown(cell)),
          rows: bodyRows,
        });
        i = endIdx;
        continue;
      }
      while (endIdx < lines.length) {
        const rowLine = lines[endIdx] ?? "";
        if (!rowLine.trim() || !rowLine.includes("|")) break;
        endIdx += 1;
      }
      blocks.push({
        type: "paragraph",
        children: parseInlineMarkdown(lines.slice(i, endIdx).join("\n")),
      });
      i = endIdx;
      continue;
    }

    const unorderedMatch = line.match(UNORDERED_LIST_RE);
    if (unorderedMatch) {
      const items: Array<{ marker: string; checked?: boolean; children: InlineNode[] }> = [];
      while (i < lines.length) {
        const m = (lines[i] ?? "").match(UNORDERED_LIST_RE);
        if (!m) break;
        const itemText = m[1] ?? "";
        const taskMatch = itemText.match(TASK_LIST_ITEM_RE);
        if (taskMatch) {
          const checked = (taskMatch[1] ?? " ").toLowerCase() === "x";
          items.push({
            marker: checked ? "☑" : "☐",
            checked,
            children: parseInlineMarkdown(taskMatch[2] ?? ""),
          });
        } else {
          items.push({ marker: "•", children: parseInlineMarkdown(itemText) });
        }
        i += 1;
      }
      blocks.push({ type: "list", ordered: false, items });
      continue;
    }

    const orderedMatch = line.match(ORDERED_LIST_RE);
    if (orderedMatch) {
      const items: Array<{ marker: string; checked?: boolean; children: InlineNode[] }> = [];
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
    while (i < lines.length && !isBlockBoundary(lines, i)) {
      paraLines.push(lines[i] ?? "");
      i += 1;
    }
    blocks.push({
      type: "paragraph",
      children: parseInlineMarkdown(paraLines.join("\n")),
    });
  }

  if (blockMarkdownCache.size >= BLOCK_MARKDOWN_CACHE_LIMIT) {
    const oldest = blockMarkdownCache.keys().next().value;
    if (oldest !== undefined) blockMarkdownCache.delete(oldest);
  }
  blockMarkdownCache.set(normalized, blocks);
  return blocks;
}
