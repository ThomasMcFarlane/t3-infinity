export type InlineNode =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "bold"; children: InlineNode[] }
  | { type: "italic"; children: InlineNode[] }
  | { type: "strike"; children: InlineNode[] }
  | { type: "link"; text: string; href: string }
  | { type: "mdx_blocked"; tag: string }
  | {
      type: "mdx_badge";
      tagName: string;
      variant?: string;
      label: string;
    };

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
  | { type: "frontmatter"; entries: Array<{ key: string; value: string }> }
  | { type: "mdx_imports"; lines: string[] }
  | {
      type: "mdx_component";
      tagName: string;
      variant?: string;
      title?: string;
      href?: string;
      children: MarkdownBlock[];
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
      case "mdx_badge":
        out += node.label;
        break;
      case "mdx_blocked":
        out += "[Blocked HTML element]";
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

const MDX_BLOCKED_HTML_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "link",
  "meta",
  "form",
]);

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function sanitizeMdxAttrUrl(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return undefined;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("data:") ||
    lower.startsWith("file:")
  ) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto !== "https:" && proto !== "http:" && proto !== "t3-thread:") return undefined;
    if (parsed.username || parsed.password) return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

export function stripMdxJsxComments(source: string): string {
  if (!source || !source.includes("{/*")) return source;
  const out: string[] = [];
  let i = 0;
  const len = source.length;
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let lastCloseSearch = -1;
  let nextCloseIdx = -1;

  while (i < len) {
    const atLineStart = i === 0 || source[i - 1] === "\n";
    if (atLineStart) {
      let ws = i;
      while (ws < len && (source[ws] === " " || source[ws] === "\t")) ws += 1;
      if (!inFence && (source[ws] === "`" || source[ws] === "~")) {
        let run = ws;
        while (run < len && source[run] === source[ws]) run += 1;
        if (run - ws >= 3) {
          inFence = true;
          fenceChar = source[ws] ?? "`";
          fenceLen = run - ws;
          let lineEnd = source.indexOf("\n", run);
          if (lineEnd < 0) lineEnd = len;
          out.push(source.slice(i, lineEnd));
          i = lineEnd;
          continue;
        }
      } else if (inFence && source[ws] === fenceChar) {
        let run = ws;
        while (run < len && source[run] === fenceChar) run += 1;
        if (run - ws >= fenceLen) {
          let lineEnd = source.indexOf("\n", run);
          if (lineEnd < 0) lineEnd = len;
          const tail = source.slice(run, lineEnd).trim();
          if (!tail) {
            inFence = false;
            out.push(source.slice(i, lineEnd));
            i = lineEnd;
            continue;
          }
        }
      }
    }
    if (!inFence && source[i] === "`") {
      let tickEnd = i;
      while (tickEnd < len && source[tickEnd] === "`") tickEnd += 1;
      const fence = source.slice(i, tickEnd);
      const closeTick = source.indexOf(fence, tickEnd);
      if (closeTick !== -1) {
        out.push(source.slice(i, closeTick + fence.length));
        i = closeTick + fence.length;
        continue;
      }
    }
    if (!inFence && source.startsWith("{/*", i)) {
      const searchFrom = i + 3;
      if (lastCloseSearch === -1 || (nextCloseIdx !== -1 && nextCloseIdx < searchFrom)) {
        nextCloseIdx = source.indexOf("*/}", searchFrom);
        lastCloseSearch = searchFrom;
      }
      if (nextCloseIdx !== -1) {
        i = nextCloseIdx + 3;
        continue;
      }
      // Unclosed `{/*`: preserve literal token and subsequent text.
      out.push("{/*");
      i += 3;
      continue;
    }
    out.push(source[i] ?? "");
    i += 1;
  }
  return out.join("");
}

function isFrontmatterFenceLine(line: string): boolean {
  if (!line.startsWith("---")) return false;
  for (let i = 3; i < line.length; i += 1) {
    const ch = line[i];
    if (ch !== " " && ch !== "\t") return false;
  }
  return true;
}

function parseYamlKeyValueLine(line: string): { key: string; value: string } | null {
  if (!line) return null;
  if (line[0] === " " || line[0] === "\t" || line[0] === "-" || line[0] === "#") return null;
  const colonIdx = line.indexOf(":");
  if (colonIdx <= 0) return null;
  if (colonIdx + 1 < line.length && line[colonIdx + 1] !== " " && line[colonIdx + 1] !== "\t") {
    return null;
  }
  const key = line.slice(0, colonIdx).trim();
  if (!key || !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) return null;
  let value = line.slice(colonIdx + 1).trim();
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    value = value.slice(1, -1);
  }
  return { key, value };
}

export function parseMdxFrontmatter(source: string): {
  entries: Array<{ key: string; value: string }>;
  body: string;
} {
  const normalized = source.replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n")) return { entries: [], body: normalized };
  const lines = normalized.split("\n");
  let closeLineIdx = -1;
  for (let idx = 1; idx < lines.length; idx += 1) {
    if (isFrontmatterFenceLine(lines[idx] ?? "")) {
      closeLineIdx = idx;
      break;
    }
  }
  if (closeLineIdx === -1) return { entries: [], body: normalized };
  const entries: Array<{ key: string; value: string }> = [];
  let hasValidKeyValue = false;
  let currentEntry: { key: string; value: string } | null = null;
  for (let idx = 1; idx < closeLineIdx; idx += 1) {
    const rawLine = lines[idx] ?? "";
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const kv = parseYamlKeyValueLine(rawLine);
    if (kv) {
      hasValidKeyValue = true;
      currentEntry = { key: kv.key, value: kv.value };
      entries.push(currentEntry);
      continue;
    }
    if (currentEntry) {
      const extra = rawLine.trimStart();
      currentEntry.value = currentEntry.value ? `${currentEntry.value}\n${extra}` : extra;
    }
  }
  if (!hasValidKeyValue || entries.length === 0) return { entries: [], body: normalized };
  return { entries, body: lines.slice(closeLineIdx + 1).join("\n") };
}

function isMdxImportExportLine(trimmed: string): boolean {
  if (!trimmed) return false;
  if (trimmed.startsWith("import")) {
    const after = trimmed[6];
    if (after !== " " && after !== "\t" && after !== '"' && after !== "'" && after !== "{" && after !== "*") {
      return false;
    }
    const rest = trimmed.slice(6).trimStart();
    if (rest.startsWith('"') || rest.startsWith("'")) {
      const quote = rest[0] ?? '"';
      return rest.indexOf(quote, 1) > 1;
    }
    const fromIdx = rest.indexOf(" from ");
    if (fromIdx !== -1) {
      const afterFrom = rest.slice(fromIdx + 6).trimStart();
      if (afterFrom.startsWith('"') || afterFrom.startsWith("'")) {
        const quote = afterFrom[0] ?? '"';
        return afterFrom.indexOf(quote, 1) > 1;
      }
      return false;
    }
    if (rest.startsWith("{") || rest.startsWith("type {") || rest.startsWith("type\t{")) return true;
    if (/^(?:type\s+)?[A-Za-z_$][\w$]*\s*,\s*(?:\{|\*)/.test(rest)) return true;
    return false;
  }
  if (trimmed.startsWith("export")) {
    const after = trimmed[6];
    if (after !== " " && after !== "\t") return false;
    const rest = trimmed.slice(6).trimStart();
    if (/^(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*(?:=|:[^=])/.test(rest)) return true;
    if (/^(?:const|let|var)\s*[\[{]/.test(rest)) return true;
    if (/^default\s+(?:function|class|async\s+function|async\s*\(|\(|\[|\{|[A-Za-z_$][\w$]*\s*(?:=|;|$))/.test(rest)) return true;
    if (/^(?:async\s+)?function\s*(?:\*|\(|[A-Za-z_$][\w$]*\s*[<(])/.test(rest)) return true;
    if (/^class\s+[A-Za-z_$][\w$]*\s*(?:extends\s+|implements\s+|\{|$)/.test(rest)) return true;
    if (/^type\s+[A-Za-z_$][\w$]*\s*(?:<[^>]*>\s*)?=/.test(rest)) return true;
    if (/^interface\s+[A-Za-z_$][\w$]*\s*(?:<[^>]*>\s*)?(?:extends\s+|\{)/.test(rest)) return true;
    if (rest.startsWith("{")) return true;
    return false;
  }
  return false;
}

const MDX_FROM_MODULE_RE = /(?:^|[\s}])from\s*["'][^"']+["']/;

function createMdxScanState(source: string): MdxScanState {
  return {
    lowerSource: source.toLowerCase(),
    noBlockedOpenAngleFrom: Number.POSITIVE_INFINITY,
    noBlockedOpenAngleLimit: Number.POSITIVE_INFINITY,
    noBlockedCloseFrom: new Map(),
    noJsxOpenAngleFrom: Number.POSITIVE_INFINITY,
    noJsxOpenAngleLimit: Number.POSITIVE_INFINITY,
    scanBudgetRemaining: Math.max(4096, source.length * 8),
  };
}

function consumeMdxImportExportBlock(lines: string[], startIdx: number): { text: string; nextIdx: number } {
  const firstLine = lines[startIdx] ?? "";
  const collected: string[] = [firstLine];
  const firstTrim = firstLine.trim();
  const isImport = firstTrim.startsWith("import");
  let braceDepth = 0;
  let bracketDepth = 0;
  let parenDepth = 0;
  const countDelims = (s: string) => {
    let quote = "";
    for (let k = 0; k < s.length; k += 1) {
      const ch = s[k];
      if (quote) {
        if (ch === "\\" && k + 1 < s.length) {
          k += 1;
          continue;
        }
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") quote = ch ?? "";
      else if (ch === "{") braceDepth += 1;
      else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
      else if (ch === "[") bracketDepth += 1;
      else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;
      else if (ch === "(") parenDepth += 1;
      else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    }
  };
  const totalDepth = () => braceDepth + bracketDepth + parenDepth;
  countDelims(firstTrim);
  const firstHasFromModule = MDX_FROM_MODULE_RE.test(firstTrim);
  const needsMoreImport = isImport && totalDepth() === 0 && !firstHasFromModule && !/^import\s+["']/.test(firstTrim);
  let sawFrom = firstHasFromModule;
  const isSideEffectImport = isImport && /^import\s+["']/.test(firstTrim);
  let i = startIdx + 1;
  while (i < lines.length && (totalDepth() > 0 || (needsMoreImport && !sawFrom))) {
    const cur = lines[i] ?? "";
    const curTrim = cur.trim();
    if (!curTrim || isMdxImportExportLine(curTrim)) break;
    collected.push(cur);
    countDelims(cur);
    if (MDX_FROM_MODULE_RE.test(cur)) {
      sawFrom = true;
    }
    i += 1;
    if (totalDepth() === 0) {
      if (!isImport || sawFrom) break;
    }
  }
  if (totalDepth() > 0 || (isImport && !isSideEffectImport && !sawFrom)) {
    return { text: firstLine, nextIdx: startIdx + 1 };
  }
  return { text: collected.join("\n"), nextIdx: i };
}

type MdxScanState = {
  lowerSource: string;
  noBlockedOpenAngleFrom: number;
  noBlockedOpenAngleLimit: number;
  noBlockedCloseFrom: Map<string, number>;
  noJsxOpenAngleFrom: number;
  noJsxOpenAngleLimit: number;
  scanBudgetRemaining: number;
  jsxCloseByOpen?: Map<number, { start: number; end: number }>;
};

const MDX_ALWAYS_BLOCKED_TAGS = new Set(["script", "style", "iframe", "object", "embed"]);
const MDX_LOWERCASE_ONLY_BLOCKED_TAGS = new Set(["svg", "math", "link", "meta", "form", "input", "base"]);

function isBlockedHtmlTagName(rawTagName: string): boolean {
  const lower = rawTagName.toLowerCase();
  if (MDX_ALWAYS_BLOCKED_TAGS.has(lower)) return true;
  if (MDX_LOWERCASE_ONLY_BLOCKED_TAGS.has(lower) && rawTagName === lower) return true;
  return false;
}

type ScannedJsxTag = {
  tagName: string;
  attrString: string;
  selfClosing: boolean;
  endIndex: number;
};

function scanJsxOpenTag(source: string, startIdx: number, scanState: MdxScanState | null = null): ScannedJsxTag | null {
  if (source[startIdx] !== "<") return null;
  if (scanState && scanState.scanBudgetRemaining <= 0) return null;
  if (scanState && startIdx >= scanState.noJsxOpenAngleFrom && startIdx < scanState.noJsxOpenAngleLimit) return null;
  const len = source.length;
  let scanLimit = len;
  const posStart = startIdx + 1;
  if (posStart >= len) return null;
  const firstCh = source.charCodeAt(posStart);
  if (firstCh < 65 || firstCh > 90) return null;
  if (scanState) scanState.scanBudgetRemaining -= 1;
  let nameEnd = posStart + 1;
  while (nameEnd < len) {
    if (scanState) {
      scanState.scanBudgetRemaining -= 1;
      if (scanState.scanBudgetRemaining <= 0) return null;
    }
    const code = source.charCodeAt(nameEnd);
    const isValid =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 95;
    if (!isValid) break;
    nameEnd += 1;
  }
  const tagName = source.slice(posStart, nameEnd);
  if (nameEnd < len) {
    const nextCh = source[nameEnd];
    if (nextCh !== " " && nextCh !== "\t" && nextCh !== "\n" && nextCh !== "\r" && nextCh !== "/" && nextCh !== ">") {
      return null;
    }
  }
  let pos = nameEnd;
  let braceDepth = 0;
  let quote = "";
  while (pos < scanLimit) {
    if (scanState) {
      scanState.scanBudgetRemaining -= 1;
      if (scanState.scanBudgetRemaining <= 0) return null;
    }
    const ch = source[pos] ?? "";
    if (ch === "\n" && pos + 1 < scanLimit && source[pos + 1] === "\n") {
      scanLimit = pos;
      break;
    }
    if (quote) {
      if (ch === "\\" && pos + 1 < scanLimit) {
        if (scanState) scanState.scanBudgetRemaining -= 1;
        pos += 2;
        continue;
      }
      if (ch === quote) quote = "";
      pos += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      pos += 1;
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
      pos += 1;
      continue;
    }
    if (ch === "}" && braceDepth > 0) {
      braceDepth -= 1;
      pos += 1;
      continue;
    }
    if (braceDepth === 0) {
      if (ch === "<") {
        return null;
      }
      if (ch === "/" && source[pos + 1] === ">") {
        return {
          tagName,
          attrString: source.slice(nameEnd, pos),
          selfClosing: true,
          endIndex: pos + 2,
        };
      }
      if (ch === ">") {
        return {
          tagName,
          attrString: source.slice(nameEnd, pos),
          selfClosing: false,
          endIndex: pos + 1,
        };
      }
    }
    pos += 1;
  }
  if (scanState) {
    if (startIdx < scanState.noJsxOpenAngleFrom || scanLimit !== scanState.noJsxOpenAngleLimit) {
      scanState.noJsxOpenAngleFrom = startIdx;
      scanState.noJsxOpenAngleLimit = scanLimit;
    }
  }
  return null;
}

function buildMdxTagPairMap(
  source: string,
  scanState: MdxScanState | null = null,
): Map<number, { start: number; end: number }> {
  const pairMap = new Map<number, { start: number; end: number }>();
  if (!source || !source.includes("<")) return pairMap;
  const stacks = new Map<string, number[]>();
  const len = source.length;
  let pos = 0;
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  while (pos < len) {
    const atLineStart = pos === 0 || source[pos - 1] === "\n";
    if (atLineStart) {
      let ws = pos;
      while (ws < len && (source[ws] === " " || source[ws] === "\t")) ws += 1;
      if (!inFence && (source[ws] === "`" || source[ws] === "~")) {
        let run = ws;
        while (run < len && source[run] === source[ws]) run += 1;
        if (run - ws >= 3) {
          inFence = true;
          fenceChar = source[ws] ?? "`";
          fenceLen = run - ws;
          const nl = source.indexOf("\n", run);
          pos = nl === -1 ? len : nl + 1;
          continue;
        }
      } else if (inFence && source[ws] === fenceChar) {
        let run = ws;
        while (run < len && source[run] === fenceChar) run += 1;
        if (run - ws >= fenceLen) {
          const nl = source.indexOf("\n", run);
          const lineEnd = nl === -1 ? len : nl;
          if (!source.slice(run, lineEnd).trim()) {
            inFence = false;
            pos = nl === -1 ? len : nl + 1;
            continue;
          }
        }
      }
    }
    if (!inFence && source[pos] === "`") {
      let tickEnd = pos;
      while (tickEnd < len && source[tickEnd] === "`") tickEnd += 1;
      const fence = source.slice(pos, tickEnd);
      const closeTick = source.indexOf(fence, tickEnd);
      if (closeTick !== -1) {
        pos = closeTick + fence.length;
        continue;
      }
      pos = tickEnd;
      continue;
    }
    if (!inFence && source[pos] === "<") {
      if (pos + 1 < len && source[pos + 1] === "/") {
        const nameStart = pos + 2;
        if (nameStart < len) {
          const firstCh = source.charCodeAt(nameStart);
          if (firstCh >= 65 && firstCh <= 90) {
            let nameEnd = nameStart + 1;
            while (nameEnd < len) {
              const code = source.charCodeAt(nameEnd);
              const isValid =
                (code >= 65 && code <= 90) ||
                (code >= 97 && code <= 122) ||
                (code >= 48 && code <= 57) ||
                code === 95;
              if (!isValid) break;
              nameEnd += 1;
            }
            const tagName = source.slice(nameStart, nameEnd);
            let cPos = nameEnd;
            while (cPos < len && (source[cPos] === " " || source[cPos] === "\t")) cPos += 1;
            if (source[cPos] === ">") {
              const stack = stacks.get(tagName);
              if (stack && stack.length > 0) {
                const openPos = stack.pop();
                if (openPos !== undefined) {
                  pairMap.set(openPos, { start: pos, end: cPos + 1 });
                }
              }
              pos = cPos + 1;
              continue;
            }
          }
        }
        pos += 1;
        continue;
      }
      if (pos > 0) {
        const prev = source.charCodeAt(pos - 1);
        const isIdent =
          (prev >= 65 && prev <= 90) ||
          (prev >= 97 && prev <= 122) ||
          (prev >= 48 && prev <= 57) ||
          prev === 95;
        if (isIdent) {
          pos += 1;
          continue;
        }
      }
      const scanned = scanJsxOpenTag(source, pos, scanState);
      if (scanned) {
        if (!scanned.selfClosing) {
          let stack = stacks.get(scanned.tagName);
          if (!stack) {
            stack = [];
            stacks.set(scanned.tagName, stack);
          }
          stack.push(pos);
        }
        pos = scanned.endIndex;
        continue;
      }
    }
    pos += 1;
  }
  return pairMap;
}

function scanBlockedHtmlTag(
  source: string,
  startIdx: number,
  scanState: MdxScanState | null = null,
): { tag: string; endIndex: number; closed: boolean; selfClosing: boolean } | null {
  if (source[startIdx] !== "<") return null;
  const len = source.length;
  const pos = startIdx + 1;
  let nameEnd = pos;
  while (nameEnd < len) {
    const code = source.charCodeAt(nameEnd);
    const isAlpha = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    if (!isAlpha) break;
    nameEnd += 1;
  }
  if (nameEnd === pos) return null;
  const rawTag = source.slice(pos, nameEnd);
  if (!isBlockedHtmlTagName(rawTag)) return null;
  const lowerTag = rawTag.toLowerCase();
  if (nameEnd < len) {
    const nextCh = source[nameEnd];
    if (nextCh !== " " && nextCh !== "\t" && nextCh !== "\n" && nextCh !== "\r" && nextCh !== "/" && nextCh !== ">") {
      return null;
    }
  }
  if (scanState && scanState.scanBudgetRemaining <= 0) {
    return { tag: lowerTag, endIndex: nameEnd, closed: false, selfClosing: false };
  }
  if (scanState && startIdx >= scanState.noBlockedOpenAngleFrom && startIdx < scanState.noBlockedOpenAngleLimit) {
    return { tag: lowerTag, endIndex: nameEnd, closed: false, selfClosing: false };
  }
  let scanLimit = len;
  let quote = "";
  let closeAngle = -1;
  let selfClosing = false;
  let stoppedAtAngle = false;
  for (let k = nameEnd; k < scanLimit; k += 1) {
    if (scanState) {
      scanState.scanBudgetRemaining -= 1;
      if (scanState.scanBudgetRemaining <= 0) {
        return { tag: lowerTag, endIndex: nameEnd, closed: false, selfClosing: false };
      }
    }
    const ch = source[k] ?? "";
    if (ch === "\n" && k + 1 < scanLimit && source[k + 1] === "\n") {
      scanLimit = k;
      break;
    }
    if (quote) {
      if (ch === "\\" && k + 1 < scanLimit) {
        if (scanState) scanState.scanBudgetRemaining -= 1;
        k += 1;
        continue;
      }
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "<") {
      stoppedAtAngle = true;
      break;
    }
    if (ch === ">") {
      closeAngle = k;
      if (k > nameEnd && source[k - 1] === "/") selfClosing = true;
      break;
    }
  }
  if (closeAngle === -1) {
    if (scanState && quote === "" && !stoppedAtAngle) {
      if (startIdx < scanState.noBlockedOpenAngleFrom || scanLimit !== scanState.noBlockedOpenAngleLimit) {
        scanState.noBlockedOpenAngleFrom = startIdx;
        scanState.noBlockedOpenAngleLimit = scanLimit;
      }
    }
    return { tag: lowerTag, endIndex: nameEnd, closed: false, selfClosing: false };
  }
  if (selfClosing) {
    return { tag: lowerTag, endIndex: closeAngle + 1, closed: true, selfClosing: true };
  }
  if (scanState) {
    const minUnclosed = scanState.noBlockedCloseFrom.get(lowerTag);
    if (minUnclosed !== undefined && closeAngle + 1 >= minUnclosed) {
      return { tag: lowerTag, endIndex: closeAngle + 1, closed: false, selfClosing: false };
    }
  }
  const lowerSource = scanState ? scanState.lowerSource : source.toLowerCase();
  const closeNeedle = `</${lowerTag}`;
  let searchPos = closeAngle + 1;
  while (searchPos < len) {
    if (scanState && scanState.scanBudgetRemaining <= 0) {
      return { tag: lowerTag, endIndex: closeAngle + 1, closed: false, selfClosing: false };
    }
    const found = lowerSource.indexOf(closeNeedle, searchPos);
    if (found === -1) {
      if (scanState) scanState.scanBudgetRemaining -= (len - searchPos);
      break;
    }
    if (scanState) scanState.scanBudgetRemaining -= (found - searchPos + closeNeedle.length);
    let cPos = found + closeNeedle.length;
    while (cPos < len && (source[cPos] === " " || source[cPos] === "\t" || source[cPos] === "\n" || source[cPos] === "\r")) {
      if (scanState) scanState.scanBudgetRemaining -= 1;
      cPos += 1;
    }
    if (source[cPos] === ">") {
      return { tag: lowerTag, endIndex: cPos + 1, closed: true, selfClosing: false };
    }
    searchPos = found + closeNeedle.length;
  }
  if (scanState) {
    const prev = scanState.noBlockedCloseFrom.get(lowerTag);
    if (prev === undefined || closeAngle + 1 < prev) {
      scanState.noBlockedCloseFrom.set(lowerTag, closeAngle + 1);
    }
  }
  return { tag: lowerTag, endIndex: closeAngle + 1, closed: false, selfClosing: false };
}

export function parseMdxJsxAttributes(attrString: string): Record<string, string | boolean | number> {
  const attrs: Record<string, string | boolean | number> = {};
  if (!attrString || !attrString.trim()) return attrs;
  let i = 0;
  const len = attrString.length;
  while (i < len) {
    while (i < len && /\s/.test(attrString[i] ?? "")) i += 1;
    if (i >= len) break;
    const nameStart = i;
    const first = attrString[i] ?? "";
    if (!/[A-Za-z_]/.test(first)) {
      i += 1;
      continue;
    }
    i += 1;
    while (i < len && /[\w-]/.test(attrString[i] ?? "")) i += 1;
    const name = attrString.slice(nameStart, i);
    while (i < len && /\s/.test(attrString[i] ?? "")) i += 1;
    let hasValue = false;
    let value: string | boolean | number = true;
    if (i < len && attrString[i] === "=") {
      hasValue = true;
      i += 1;
      while (i < len && /\s/.test(attrString[i] ?? "")) i += 1;
      if (i < len && (attrString[i] === '"' || attrString[i] === "'")) {
        const quote = attrString[i];
        i += 1;
        const valStart = i;
        while (i < len && attrString[i] !== quote) {
          if (attrString[i] === "\\" && i + 1 < len) i += 2;
          else i += 1;
        }
        value = attrString.slice(valStart, i);
        if (i < len) i += 1;
      } else if (i < len && attrString[i] === "{") {
        let depth = 1;
        let quote = "";
        i += 1;
        const exprStart = i;
        while (i < len && depth > 0) {
          const ch = attrString[i] ?? "";
          if (quote) {
            if (ch === "\\" && i + 1 < len) {
              i += 2;
              continue;
            }
            if (ch === quote) quote = "";
          } else if (ch === '"' || ch === "'" || ch === "`") {
            quote = ch;
          } else if (ch === "{") {
            depth += 1;
          } else if (ch === "}") {
            depth -= 1;
          }
          i += 1;
        }
        const expr = attrString.slice(exprStart, Math.max(exprStart, i - 1)).trim();
        if (expr === "true") value = true;
        else if (expr === "false") value = false;
        else if (/^-?\d+(?:\.\d+)?$/.test(expr)) value = Number(expr);
        else value = expr;
      } else {
        const valStart = i;
        while (i < len && !/\s/.test(attrString[i] ?? "")) i += 1;
        value = attrString.slice(valStart, i);
      }
    }
    const lowerName = name.toLowerCase();
    if (lowerName.startsWith("on") || lowerName === "dangerouslysetinnerhtml") continue;
    attrs[name] = hasValue ? value : true;
  }
  return attrs;
}

const isMdxDocumentCache = new Map<string, boolean>();
const MAX_MDX_CACHE_ENTRIES = 200;

export function isMdxDocument(content?: string | null, filename?: string | null): boolean {
  if (typeof filename === "string" && filename.trim().toLowerCase().endsWith(".mdx")) return true;
  if (typeof content !== "string" || !content) return false;
  if (content.length <= 200_000 && isMdxDocumentCache.has(content)) {
    return isMdxDocumentCache.get(content) ?? false;
  }
  const normalized = content.replace(/\r\n?/g, "\n");
  let result = false;
  if (parseMdxFrontmatter(normalized).entries.length > 0) {
    result = true;
  } else {
    const lines = normalized.split("\n");
    const docScanState = createMdxScanState(normalized);
    let inFence = false;
    let fenceChar = "";
    let fenceLen = 0;
    for (let idx = 0; idx < lines.length && !result; idx += 1) {
      if (docScanState.scanBudgetRemaining <= 0) break;
      const line = lines[idx] ?? "";
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (!inFence && (trimmed.startsWith("```") || trimmed.startsWith("~~~"))) {
        let run = 0;
        const ch = trimmed[0] ?? "`";
        while (run < trimmed.length && trimmed[run] === ch) run += 1;
        if (run >= 3) {
          inFence = true;
          fenceChar = ch;
          fenceLen = run;
          continue;
        }
      } else if (inFence && trimmed[0] === fenceChar) {
        let run = 0;
        while (run < trimmed.length && trimmed[run] === fenceChar) run += 1;
        if (run >= fenceLen && !trimmed.slice(run).trim()) {
          inFence = false;
          continue;
        }
      }
      if (inFence) continue;
      if (isMdxImportExportLine(trimmed)) {
        result = true;
        break;
      }
      const commentStart = line.indexOf("{/*");
      if (commentStart !== -1 && line.indexOf("*/}", commentStart + 3) !== -1) {
        result = true;
        break;
      }
      let inCode = false;
      docScanState.noJsxOpenAngleFrom = Number.POSITIVE_INFINITY;
      docScanState.noJsxOpenAngleLimit = Number.POSITIVE_INFINITY;
      for (let c = 0; c < line.length; c += 1) {
        if (docScanState.scanBudgetRemaining <= 0) break;
        const ch = line[c];
        if (ch === "`") {
          inCode = !inCode;
          continue;
        }
        if (inCode) continue;
        if (ch === "<") {
          if (c > 0) {
            const prev = line.charCodeAt(c - 1);
            const isIdentChar =
              (prev >= 65 && prev <= 90) ||
              (prev >= 97 && prev <= 122) ||
              (prev >= 48 && prev <= 57) ||
              prev === 95;
            if (isIdentChar) continue;
          }
          if (scanJsxOpenTag(line, c, docScanState)) {
            result = true;
            break;
          }
        }
      }
    }
    if (!result && normalized.includes("{/*") && normalized.includes("*/}")) {
      if (stripMdxJsxComments(normalized) !== normalized) result = true;
    }
  }
  if (content.length <= 200_000) {
    if (isMdxDocumentCache.size >= MAX_MDX_CACHE_ENTRIES) {
      const firstKey = isMdxDocumentCache.keys().next().value;
      if (firstKey !== undefined) isMdxDocumentCache.delete(firstKey);
    }
    isMdxDocumentCache.set(content, result);
  }
  return result;
}

function parseInlineWithMdx(source: string): InlineNode[] {
  if (!source || !source.includes("<")) return parseInlineMarkdown(source);
  const scanState = createMdxScanState(source);
  const jsxCloseByOpen = buildMdxTagPairMap(source, scanState);
  const out: InlineNode[] = [];
  let cursor = 0;
  let inCode = false;
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i];
    if (ch === "`") {
      inCode = !inCode;
      i += 1;
      continue;
    }
    if (inCode || ch !== "<") {
      i += 1;
      continue;
    }
    const blocked = scanBlockedHtmlTag(source, i, scanState);
    if (blocked) {
      if (i > cursor) out.push(...parseInlineMarkdown(source.slice(cursor, i)));
      out.push({ type: "mdx_blocked", tag: blocked.tag });
      i = blocked.endIndex;
      cursor = i;
      continue;
    }
    if (i > 0) {
      const prev = source.charCodeAt(i - 1);
      const isIdent =
        (prev >= 65 && prev <= 90) ||
        (prev >= 97 && prev <= 122) ||
        (prev >= 48 && prev <= 57) ||
        prev === 95;
      if (isIdent) {
        i += 1;
        continue;
      }
    }
    const open = scanJsxOpenTag(source, i, scanState);
    if (!open) {
      i += 1;
      continue;
    }
    if (open.selfClosing) {
      if (i > cursor) out.push(...parseInlineMarkdown(source.slice(cursor, i)));
      const attrs = parseMdxJsxAttributes(open.attrString);
      const label =
        (typeof attrs.label === "string" && attrs.label.trim()) ||
        (typeof attrs.title === "string" && attrs.title.trim()) ||
        (typeof attrs.text === "string" && attrs.text.trim()) ||
        open.tagName;
      const variant =
        typeof attrs.type === "string"
          ? attrs.type.trim().toLowerCase()
          : typeof attrs.variant === "string"
            ? attrs.variant.trim().toLowerCase()
            : undefined;
      out.push({ type: "mdx_badge", tagName: open.tagName, variant, label });
      i = open.endIndex;
      cursor = i;
      continue;
    }
    const close = jsxCloseByOpen.get(i) ?? null;
    if (close) {
      if (i > cursor) out.push(...parseInlineMarkdown(source.slice(cursor, i)));
      const attrs = parseMdxJsxAttributes(open.attrString);
      const bodyLabel = source.slice(open.endIndex, close.start).trim();
      const label =
        bodyLabel ||
        (typeof attrs.label === "string" && attrs.label.trim()) ||
        (typeof attrs.title === "string" && attrs.title.trim()) ||
        (typeof attrs.text === "string" && attrs.text.trim()) ||
        open.tagName;
      const variant =
        typeof attrs.type === "string"
          ? attrs.type.trim().toLowerCase()
          : typeof attrs.variant === "string"
            ? attrs.variant.trim().toLowerCase()
            : undefined;
      out.push({ type: "mdx_badge", tagName: open.tagName, variant, label });
      i = close.end;
      cursor = i;
      continue;
    }
    i = open.endIndex;
  }
  if (cursor < len) out.push(...parseInlineMarkdown(source.slice(cursor)));
  return out;
}

function isBlockBoundary(
  lines: string[],
  idx: number,
  mdx: boolean,
  scanState: MdxScanState | null = null,
): boolean {
  const line = lines[idx] ?? "";
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (FENCE_RE.test(trimmed)) return true;
  if (HEADING_RE.test(trimmed)) return true;
  if (HR_RE.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (mdx && isMdxImportExportLine(trimmed)) return true;
  if (mdx && trimmed.startsWith("<") && (scanJsxOpenTag(trimmed, 0) || scanBlockedHtmlTag(trimmed, 0))) {
    return true;
  }
  if (UNORDERED_LIST_RE.test(line) || ORDERED_LIST_RE.test(line)) return true;
  if (isTableStartAt(lines, idx)) return true;
  return false;
}

export type ParseMarkdownBlocksOptions = {
  mdx?: boolean;
  depth?: number;
};

export function parseMarkdownBlocks(
  source: string,
  optionsOrDepth: ParseMarkdownBlocksOptions | number = {},
): MarkdownBlock[] {
  const mdx = typeof optionsOrDepth === "number" ? false : Boolean(optionsOrDepth.mdx);
  const depth = typeof optionsOrDepth === "number" ? optionsOrDepth : (optionsOrDepth.depth ?? 0);
  const rawNormalized = typeof source === "string" ? source.replace(/\r\n?/g, "\n") : "";
  if (!rawNormalized.trim()) return [];
  const cacheKey = `${mdx ? "1" : "0"}:${depth}:${rawNormalized}`;
  const cached = blockMarkdownCache.get(cacheKey);
  if (cached) {
    blockMarkdownCache.delete(cacheKey);
    blockMarkdownCache.set(cacheKey, cached);
    return cached;
  }
  const frontmatter = mdx && depth === 0 ? parseMdxFrontmatter(rawNormalized) : { entries: [], body: rawNormalized };
  const normalized = mdx ? stripMdxJsxComments(frontmatter.body) : frontmatter.body;
  const lines =
    !normalized.includes("\n") && !normalized.includes("```") && /\\n(?:\d+[.)]|[-*])\s/.test(normalized)
      ? normalized.split("\\n")
      : normalized.split("\n");

  const blocks: MarkdownBlock[] = [];
  if (mdx && frontmatter.entries.length > 0) {
    blocks.push({ type: "frontmatter", entries: frontmatter.entries });
  }
  const importLines: string[] = [];
  let remainingTableCells = MAX_TABLE_CELLS;
  let i = 0;

  const lineOffsets: number[] = new Array(lines.length);
  let docText = "";
  let scanState: MdxScanState | null = null;
  if (mdx) {
    let runningOffset = 0;
    for (let li = 0; li < lines.length; li += 1) {
      lineOffsets[li] = runningOffset;
      runningOffset += (lines[li]?.length ?? 0) + 1;
    }
    docText = lines.join("\n");
    scanState = createMdxScanState(docText);
    scanState.jsxCloseByOpen = buildMdxTagPairMap(docText, scanState);
  }

  const countNewlinesInRange = (str: string, start: number, end: number): number => {
    let count = 0;
    for (let p = start; p < end; p += 1) {
      if (str.charCodeAt(p) === 10) count += 1;
    }
    return count;
  };

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    if (mdx && isMdxImportExportLine(trimmed)) {
      const impBlock = consumeMdxImportExportBlock(lines, i);
      importLines.push(impBlock.text);
      i = impBlock.nextIdx;
      continue;
    }

    if (mdx && trimmed.startsWith("<")) {
      const lineStartOffset = lineOffsets[i] ?? 0;
      const leadingWsLen = line.length - line.trimStart().length;
      const absTagStart = lineStartOffset + leadingWsLen;
      const blocked = scanBlockedHtmlTag(docText, absTagStart, scanState);
      if (blocked) {
        const consumedNewlines = countNewlinesInRange(docText, lineStartOffset, blocked.endIndex);
        blocks.push({
          type: "paragraph",
          children: [{ type: "mdx_blocked", tag: blocked.tag }],
        });
        const endsWithNewline = blocked.endIndex > 0 && docText.charCodeAt(blocked.endIndex - 1) === 10;
        if (!endsWithNewline) {
          const nextNl = docText.indexOf("\n", blocked.endIndex);
          const sameLineEnd = nextNl === -1 ? docText.length : nextNl;
          const sameLineTail = docText.slice(blocked.endIndex, sameLineEnd).trim();
          if (sameLineTail) {
            blocks.push({
              type: "paragraph",
              children: parseInlineWithMdx(sameLineTail),
            });
          }
        }
        i += consumedNewlines + 1;
        continue;
      }

      const openScan = scanJsxOpenTag(docText, absTagStart, scanState);
      if (openScan) {
        if (openScan.selfClosing) {
          const consumedNewlines = countNewlinesInRange(docText, lineStartOffset, openScan.endIndex);
          const afterOnSameLineEnd = docText.indexOf("\n", openScan.endIndex);
          const sameLineEnd = afterOnSameLineEnd === -1 ? docText.length : afterOnSameLineEnd;
          const tailSameLine = docText.slice(openScan.endIndex, sameLineEnd).trim();
          if (tailSameLine) {
            const fullLine = docText.slice(absTagStart, sameLineEnd).trim();
            blocks.push({ type: "paragraph", children: parseInlineWithMdx(fullLine) });
            i += consumedNewlines + 1;
            continue;
          }
          const tagName = openScan.tagName;
          if (isBlockedHtmlTagName(tagName)) {
            blocks.push({
              type: "paragraph",
              children: [{ type: "mdx_blocked", tag: tagName.toLowerCase() }],
            });
          } else {
            const attrs = parseMdxJsxAttributes(openScan.attrString);
            const title =
              typeof attrs.title === "string"
                ? attrs.title.trim()
                : typeof attrs.label === "string"
                  ? attrs.label.trim()
                  : typeof attrs.text === "string"
                    ? attrs.text.trim()
                    : undefined;
            const variant =
              typeof attrs.type === "string"
                ? attrs.type.trim().toLowerCase()
                : typeof attrs.variant === "string"
                  ? attrs.variant.trim().toLowerCase()
                  : undefined;
            const href = typeof attrs.href === "string" ? sanitizeMdxAttrUrl(attrs.href) : undefined;
            blocks.push({ type: "mdx_component", tagName, variant, title, href, children: [] });
          }
          i += consumedNewlines + 1;
          continue;
        }

        const closeMatch = scanState?.jsxCloseByOpen?.get(absTagStart) ?? null;
        if (closeMatch) {
          const afterCloseNl = docText.indexOf("\n", closeMatch.end);
          const sameLineEnd = afterCloseNl === -1 ? docText.length : afterCloseNl;
          const tailAfterClose = docText.slice(closeMatch.end, sameLineEnd).trim();
          const consumedNewlines = countNewlinesInRange(docText, lineStartOffset, closeMatch.end);
          const openNewlines = countNewlinesInRange(docText, lineStartOffset, openScan.endIndex);
          const closeIsSameLine = openNewlines === consumedNewlines;
          if (closeIsSameLine && tailAfterClose) {
            const fullLine = docText.slice(absTagStart, sameLineEnd).trim();
            blocks.push({ type: "paragraph", children: parseInlineWithMdx(fullLine) });
            i += consumedNewlines + 1;
            continue;
          }
          const tagName = openScan.tagName;
          const bodyText = docText.slice(openScan.endIndex, closeMatch.start).trim();
          if (isBlockedHtmlTagName(tagName)) {
            blocks.push({
              type: "paragraph",
              children: [{ type: "mdx_blocked", tag: tagName.toLowerCase() }],
            });
          } else {
            const attrs = parseMdxJsxAttributes(openScan.attrString);
            const lowerTag = tagName.toLowerCase();
            const isBadge = lowerTag === "badge" || lowerTag === "pill" || lowerTag === "tag";
            const title = isBadge
              ? (bodyText || (typeof attrs.label === "string" ? attrs.label.trim() : undefined) || (typeof attrs.title === "string" ? attrs.title.trim() : undefined) || (typeof attrs.text === "string" ? attrs.text.trim() : undefined))
              : (typeof attrs.title === "string" ? attrs.title.trim() : typeof attrs.label === "string" ? attrs.label.trim() : undefined);
            const variant =
              typeof attrs.type === "string"
                ? attrs.type.trim().toLowerCase()
                : typeof attrs.variant === "string"
                  ? attrs.variant.trim().toLowerCase()
                  : undefined;
            const href = typeof attrs.href === "string" ? sanitizeMdxAttrUrl(attrs.href) : undefined;
            const children: MarkdownBlock[] = isBadge || !bodyText
              ? []
              : depth < 6
                ? parseMarkdownBlocks(bodyText, { mdx: true, depth: depth + 1 })
                : [{ type: "paragraph", children: parseInlineMarkdown(bodyText) }];
            blocks.push({
              type: "mdx_component",
              tagName,
              variant,
              title,
              href,
              children,
            });
          }
          if (tailAfterClose) {
            blocks.push({ type: "paragraph", children: parseInlineWithMdx(tailAfterClose) });
          }
          i += consumedNewlines + 1;
          continue;
        }
      }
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
    while (i < lines.length && !isBlockBoundary(lines, i, mdx, scanState)) {
      paraLines.push(lines[i] ?? "");
      i += 1;
    }
    blocks.push({
      type: "paragraph",
      children: mdx ? parseInlineWithMdx(paraLines.join("\n")) : parseInlineMarkdown(paraLines.join("\n")),
    });
  }

  if (mdx && importLines.length > 0) {
    const insertIdx = blocks[0]?.type === "frontmatter" ? 1 : 0;
    blocks.splice(insertIdx, 0, { type: "mdx_imports", lines: importLines });
  }

  if (blockMarkdownCache.size >= BLOCK_MARKDOWN_CACHE_LIMIT) {
    const oldest = blockMarkdownCache.keys().next().value;
    if (oldest !== undefined) blockMarkdownCache.delete(oldest);
  }
  blockMarkdownCache.set(cacheKey, blocks);
  return blocks;
}
