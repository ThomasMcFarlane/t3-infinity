// Agent-to-user message reply chips and assistant widget pin directives:
// line-level marker parser, timeline resolver, scroll-to-highlight controller,
// and React block renderer.

import { getPinnedWidgetStore, parseAllowedWidgetUrl } from "./composer-widget-slot.mjs";
import { parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import {
  getAttentionFeedRegistry,
  normaliseAttentionSourceId,
  parseAllowedAttentionFeedUrl,
} from "./widget-attention.mjs";

const FENCE_OPEN_RE = /^\s*(?:(`{3,})[^`]*$|(~{3,}))/;
const HTML_PRE_OPEN_RE = /^[ ]{0,3}<pre(?:\s|>|$)/i;
const HTML_PRE_CLOSE_RE = /<\/pre\s*>/i;
const JEV_DROPPED_PREFIX_RE = /^\[\s*jev\s+dropped\s+/i;
const JEV_DROPPED_GROUPED_BODY_RE = /^(\d+)\s+calls?(?:\s*[:\u2014-]\s*([\s\S]*))?$/i;
const INDENTED_CODE_LINE_RE = /^(?: {4}|\t)/;
const JEV_DROPPED_COPY = Object.freeze({
  "en-GB": Object.freeze({
    summary: (totalCalls, lineCount) => {
      const callLabel = totalCalls === 1 ? "1 dropped tool call" : `${totalCalls} dropped tool calls`;
      return lineCount > 1 ? `${callLabel} (${lineCount} entries)` : callLabel;
    },
    ariaLabel: (totalCalls, lineCount) => {
      const callLabel = totalCalls === 1 ? "1 dropped tool call" : `${totalCalls} dropped tool calls`;
      return lineCount > 1
        ? `Toggle ${callLabel} across ${lineCount} entries`
        : `Toggle ${callLabel}`;
    },
  }),
  th: Object.freeze({
    summary: (totalCalls, lineCount) => {
      const callLabel = `การเรียกเครื่องมือที่ถูกตัดออก ${totalCalls} รายการ`;
      return lineCount > 1 ? `${callLabel} (${lineCount} บรรทัด)` : callLabel;
    },
    ariaLabel: (totalCalls, lineCount) =>
      lineCount > 1
        ? `สลับแสดงการเรียกเครื่องมือที่ถูกตัดออก ${totalCalls} รายการ (${lineCount} บรรทัด)`
        : `สลับแสดงการเรียกเครื่องมือที่ถูกตัดออก ${totalCalls} รายการ`,
  }),
});
const LIST_MARKER_RE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/;
const LINK_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const LINK_WHITESPACE_RE = /\s/;
const LINK_TEMPLATE_CHAR_RE = /[<>{}]/;
const MAX_UNWRAP_HREF_LENGTH = 2048;
const MAX_UNWRAP_LABEL_LENGTH = 512;
// U+0085 is the only Unicode White_Space character missing from JavaScript's \s.
const REPLY_SEPARATOR_RE = /^(?:[\s\u0085]*:[\s\u0085]*|[\s\u0085]+|$)/;
const REPLY_START_RE = /\\?\[\\?\[reply:/gi;
const REPLY_PREFIX_AT_END_RE = /\\?\[\\?\[(?:r|re|rep|repl|reply)?$/i;
const REPLY_END_RE = /^[^\S\r\n]*\\?\]\\?\]/;
const WIDGET_DIRECTIVE_START_RE = /^\[\[(pin-widget|unpin-widget|register-attention-feed|unregister-attention-feed):/;
const WIDGET_ATTR_RE = /\s*([A-Za-z_][\w-]*)\s*=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s"'\]=]+))/y;

const HIGHLIGHT_ATTR = "data-trial-reply-highlight";
export const EXCERPT_HIGHLIGHT_NAME = "t3-reply-excerpt";
const HIGHLIGHT_DURATION_MS = 2000;
const MAX_MOUNT_POLL_FRAMES = 24;

export const REPLY_CHIP_CLASS =
  "t3-reply-chip block w-full max-w-full min-w-0 overflow-hidden rounded-lg " +
  "bg-black/10 px-2.5 py-1.5 text-start text-sm text-muted-foreground! " +
  "no-underline! wrap-break-word hover:bg-black/14 dark:bg-black/35 dark:hover:bg-black/50";

const activeHighlightTimers = new WeakMap();
let activeExcerptHighlight = null;
let activeScrollPoll = null;

function unescapeQuote(raw) {
  return raw.replace(/\\(["'\\])/g, "$1");
}

function parseWidgetDirectiveAttributes(body) {
  const attrs = {};
  let pos = 0;
  while (pos < body.length) {
    while (pos < body.length && /\s/.test(body[pos])) pos += 1;
    if (pos >= body.length) break;
    WIDGET_ATTR_RE.lastIndex = pos;
    const match = WIDGET_ATTR_RE.exec(body);
    if (!match) return null;
    const key = match[1].toLowerCase();
    const rawValue = match[2] !== undefined
      ? unescapeQuote(match[2])
      : match[3] !== undefined
        ? unescapeQuote(match[3])
        : match[4];
    attrs[key] = rawValue;
    pos = WIDGET_ATTR_RE.lastIndex;
  }
  return attrs;
}

function findDirectiveClosingIndex(line, bodyStart) {
  let quote = null;
  let escaped = false;
  for (let i = bodyStart; i < line.length - 1; i += 1) {
    const ch = line[i];
    if (quote !== null) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "]" && line[i + 1] === "]") {
      return i;
    }
  }
  return -1;
}

function buildWidgetDirective(kind, attrs) {
  if (!attrs || typeof attrs !== "object") return null;
  const widgetId = typeof attrs.id === "string" && attrs.id.trim()
    ? attrs.id.trim()
    : typeof attrs.widgetid === "string" && attrs.widgetid.trim()
      ? attrs.widgetid.trim()
      : null;

  if (kind === "unpin-widget") {
    return {
      action: "unpin",
      payload: widgetId ? { widgetId } : {},
    };
  }

  const rawUrl = typeof attrs.url === "string" ? attrs.url.trim() : "";
  const rawHtml = typeof attrs.html === "string" ? attrs.html : "";
  const payload = {};
  if (widgetId) payload.widgetId = widgetId;
  if (typeof attrs.title === "string" && attrs.title.trim()) {
    payload.title = attrs.title.trim();
  }
  if (attrs.height !== undefined) {
    const height = Number(attrs.height);
    if (Number.isFinite(height) && height > 0) payload.height = height;
  }
  if (attrs.collapsed === "true") payload.collapsed = true;
  else if (attrs.collapsed === "false") payload.collapsed = false;
  if (attrs.expanded === "true") payload.expanded = true;
  else if (attrs.expanded === "false") payload.expanded = false;

  if (rawUrl) {
    const parsed = parseAllowedWidgetUrl(rawUrl);
    if (!parsed) return null;
    payload.url = parsed.url;
    return { action: "pin", payload };
  }

  if (rawHtml.trim()) {
    payload.html = rawHtml;
    return { action: "pin", payload };
  }

  return null;
}

function parseAttentionFeedDirective(kind, body) {
  const trimmed = body.trim();
  if (!trimmed) return null;

  if (kind === "unregister-attention-feed") {
    const attrs = parseWidgetDirectiveAttributes(trimmed);
    const rawId = attrs && (attrs.id ?? attrs.feedid) ? (attrs.id ?? attrs.feedid) : trimmed;
    const id = normaliseAttentionSourceId(rawId);
    if (!id) return null;
    return {
      action: "unregister_attention_feed",
      payload: { id },
    };
  }

  // register-attention-feed supports both `id|url` and `id="..." url="..."` forms.
  let rawId = null;
  let rawUrl = null;
  const pipeIndex = trimmed.indexOf("|");
  if (pipeIndex > 0) {
    rawId = trimmed.slice(0, pipeIndex).trim();
    rawUrl = trimmed.slice(pipeIndex + 1).trim();
  } else {
    const attrs = parseWidgetDirectiveAttributes(trimmed);
    if (attrs) {
      rawId = attrs.id ?? attrs.feedid ?? null;
      rawUrl = attrs.url ?? null;
    }
  }
  const id = normaliseAttentionSourceId(rawId);
  const parsedUrl = parseAllowedAttentionFeedUrl(rawUrl);
  if (!id || !parsedUrl) return null;
  return {
    action: "register_attention_feed",
    payload: { id, url: parsedUrl.url },
  };
}

function stripWidgetDirectivesFromLine(line, { isStreaming = false, isLastLine = false } = {}) {
  if (
    line.indexOf("[[pin-widget:") < 0 &&
    line.indexOf("[[unpin-widget:") < 0 &&
    line.indexOf("[[register-attention-feed:") < 0 &&
    line.indexOf("[[unregister-attention-feed:") < 0
  ) {
    return { line, directives: [], stripped: false, removedWholeLine: false };
  }

  const directives = [];
  let out = "";
  let pos = 0;
  let inCodeSpan = 0;
  let stripped = false;

  while (pos < line.length) {
    const ch = line[pos];
    if (ch === "`") {
      let ticks = 1;
      while (pos + ticks < line.length && line[pos + ticks] === "`") ticks += 1;
      if (inCodeSpan === 0) {
        inCodeSpan = ticks;
      } else if (inCodeSpan === ticks) {
        inCodeSpan = 0;
      }
      out += line.slice(pos, pos + ticks);
      pos += ticks;
      continue;
    }

    if (inCodeSpan === 0 && ch === "[" && line[pos + 1] === "[") {
      const headMatch = WIDGET_DIRECTIVE_START_RE.exec(line.slice(pos));
      if (headMatch) {
        const kind = headMatch[1];
        const bodyStart = pos + headMatch[0].length;
        const closeIndex = findDirectiveClosingIndex(line, bodyStart);
        if (closeIndex >= 0) {
          const body = line.slice(bodyStart, closeIndex);
          if (kind === "register-attention-feed" || kind === "unregister-attention-feed") {
            const directive = parseAttentionFeedDirective(kind, body);
            if (directive) directives.push(directive);
            stripped = true;
            pos = closeIndex + 2;
            continue;
          }
          const attrs = parseWidgetDirectiveAttributes(body);
          if (attrs !== null) {
            const directive = buildWidgetDirective(kind, attrs);
            if (directive) directives.push(directive);
            stripped = true;
            pos = closeIndex + 2;
            continue;
          }
        } else if (isStreaming && isLastLine) {
          stripped = true;
          pos = line.length;
          break;
        }
      }
    }

    out += ch;
    pos += 1;
  }

  if (!stripped) {
    return { line, directives: [], stripped: false, removedWholeLine: false };
  }

  const removedWholeLine = out.trim().length === 0;
  return {
    line: removedWholeLine ? "" : out.replace(/[ \t]{2,}/g, " ").trimEnd(),
    directives,
    stripped: true,
    removedWholeLine,
  };
}

/**
 * Extract `[[pin-widget:...]]`, `[[unpin-widget:...]]`,
 * `[[register-attention-feed:...]]`, and `[[unregister-attention-feed:...]]`
 * directives outside fenced and inline code blocks and return both the cleaned
 * markdown and the ordered list of validated directives.
 */
export function extractWidgetDirectives(text, { isStreaming = false, messageId = null } = {}) {
  if (typeof text !== "string" || text.length === 0) {
    return { text: typeof text === "string" ? text : "", directives: [], stripped: false };
  }
  if (
    text.indexOf("[[pin-widget:") < 0 &&
    text.indexOf("[[unpin-widget:") < 0 &&
    text.indexOf("[[register-attention-feed:") < 0 &&
    text.indexOf("[[unregister-attention-feed:") < 0
  ) {
    return { text, directives: [], stripped: false };
  }

  const lines = text.split(/\r?\n/);
  const outputLines = [];
  const directives = [];
  let activeFence = null;
  let stripped = false;
  let directiveIndex = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const isLastLine = i === lines.length - 1;

    if (activeFence !== null) {
      outputLines.push(line);
      if (isClosingFence(line, activeFence)) {
        activeFence = null;
      }
      continue;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      activeFence = fenceMatch[1] ?? fenceMatch[2];
      outputLines.push(line);
      continue;
    }

    const result = stripWidgetDirectivesFromLine(line, { isStreaming, isLastLine });
    if (result.stripped) {
      stripped = true;
      for (const directive of result.directives) {
        const targetId = directive.payload.widgetId ?? directive.payload.id ?? "*";
        const key = `${messageId ?? "msg"}:${directiveIndex}:${directive.action}:${targetId}`;
        directiveIndex += 1;
        directives.push({ ...directive, key });
      }
      if (!result.removedWholeLine) {
        outputLines.push(result.line);
      }
      continue;
    }

    outputLines.push(line);
  }

  if (!stripped) {
    return { text, directives: [], stripped: false };
  }

  return {
    text: trimBlockMarkdown(outputLines),
    directives,
    stripped: true,
  };
}

/**
 * Collect chronological widget pin/unpin directives across all completed
 * assistant messages in a timeline.
 */
export function collectTimelineWidgetDirectives(timelineEntries) {
  const entries = Array.isArray(timelineEntries) ? timelineEntries : [];
  const all = [];
  for (let i = 0; i < entries.length; i += 1) {
    const msg = extractEntryMessage(entries[i]);
    if (!msg || msg.role !== "assistant" || msg.streaming) continue;
    if (typeof msg.text !== "string" || msg.text.length === 0) continue;
    const extracted = extractWidgetDirectives(msg.text, {
      isStreaming: false,
      messageId: typeof msg.id === "string" && msg.id ? msg.id : `idx-${i}`,
    });
    for (const directive of extracted.directives) {
      all.push(directive);
    }
  }
  return all;
}

export function normalizeWhitespace(text) {
  if (typeof text !== "string") return "";
  return text.trim().replace(/\s+/g, " ");
}

function escapeAttrValue(value) {
  const str = String(value);
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(str);
  }
  return str.replace(/["\\]/g, "\\$&");
}

function isClosingFence(line, fence) {
  const trimmed = line.trim();
  if (trimmed.length < fence.length) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== fence[0]) return false;
  }
  return true;
}

function isUnwrappableLinkHref(rawHref) {
  if (typeof rawHref !== "string") return false;
  const trimmed = rawHref.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_UNWRAP_HREF_LENGTH) return false;
  if (LINK_CONTROL_CHAR_RE.test(trimmed) || LINK_WHITESPACE_RE.test(trimmed)) return false;
  if (trimmed.includes("...") || trimmed.includes("\u2026") || LINK_TEMPLATE_CHAR_RE.test(trimmed)) {
    return false;
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith("t3-thread://")) {
    return parseT3ThreadHref(trimmed).ok;
  }

  if (!lower.startsWith("https://")) {
    return false;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsedUrl.protocol !== "https:") return false;
  const host = parsedUrl.hostname;
  if (!host || host.startsWith(".") || host.endsWith(".") || host.includes("..")) {
    return false;
  }
  return host === "localhost" || host.includes(".");
}

function skipOptionalMarkdownLinkTitle(text, start) {
  const len = text.length;
  let k = start;
  while (k < len && (text[k] === " " || text[k] === "\t")) k += 1;
  if (k >= len) return k;
  const quote = text[k];
  if (quote !== '"' && quote !== "'") return k;
  k += 1;
  while (k < len) {
    const ch = text[k];
    if (ch === "\\" && k + 1 < len) {
      k += 2;
      continue;
    }
    if (ch === "\n" || ch === "\r") return -1;
    if (ch === quote) {
      k += 1;
      while (k < len && (text[k] === " " || text[k] === "\t")) k += 1;
      return k;
    }
    k += 1;
  }
  return -1;
}

/**
 * Parse a single Markdown link `[label](url)` that must span the entire string `inner`.
 * Linear-time scan supporting nested/escaped brackets in labels and balanced parens in URLs.
 */
function parseFullMarkdownLink(inner) {
  const len = inner.length;
  if (len < 6 || inner[0] !== "[") return null;

  let i = 1;
  let bracketDepth = 1;
  const maxLabelEnd = Math.min(len, 1 + MAX_UNWRAP_LABEL_LENGTH + 1);
  while (i < maxLabelEnd && bracketDepth > 0) {
    const ch = inner[i];
    if (ch === "\\" && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === "\n" || ch === "\r") return null;
    if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      bracketDepth -= 1;
      if (bracketDepth === 0) break;
    }
    i += 1;
  }
  if (bracketDepth !== 0) return null;

  const label = inner.slice(1, i);
  if (label.trim().length === 0) return null;
  if (label.includes("](") || label.includes("![") || label.includes("<")) return null;
  if (i + 1 >= len || inner[i + 1] !== "(") return null;

  let k = i + 2;
  while (k < len && (inner[k] === " " || inner[k] === "\t")) k += 1;
  if (k >= len) return null;

  const destStart = k;
  const hrefLimit = Math.min(len, destStart + MAX_UNWRAP_HREF_LENGTH + 2);
  let parenDepth = 0;
  while (k < hrefLimit) {
    const ch = inner[k];
    if (ch === "\\" && k + 1 < len) {
      k += 2;
      continue;
    }
    if (ch === "\n" || ch === "\r") return null;
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      if (parenDepth === 0) break;
      parenDepth -= 1;
    } else if (ch === " " || ch === "\t") {
      break;
    }
    k += 1;
  }
  if (parenDepth !== 0) return null;

  const rawHref = inner.slice(destStart, k);
  if (rawHref.length === 0) return null;

  if (k < len && (inner[k] === " " || inner[k] === "\t")) {
    k = skipOptionalMarkdownLinkTitle(inner, k);
  }
  if (k < 0 || k >= len || inner[k] !== ")") return null;
  if (k + 1 !== len) return null;

  return { label, rawHref };
}

function buildBacktickRunIndex(text) {
  const len = text.length;
  const runsByLen = new Map();
  let i = 0;
  while (i < len) {
    if (text[i] === "`") {
      let runEnd = i + 1;
      while (runEnd < len && text[runEnd] === "`") runEnd += 1;
      const runLen = runEnd - i;
      let positions = runsByLen.get(runLen);
      if (!positions) {
        positions = [];
        runsByLen.set(runLen, positions);
      }
      positions.push(i);
      i = runEnd;
      continue;
    }
    i += 1;
  }
  return { runsByLen, cursors: new Map() };
}

function findMatchingBacktickRun(start, runLen, index) {
  const positions = index.runsByLen.get(runLen);
  if (!positions) return -1;
  let cursor = index.cursors.get(runLen) ?? 0;
  while (cursor < positions.length && positions[cursor] <= start) {
    cursor += 1;
  }
  index.cursors.set(runLen, cursor);
  if (cursor >= positions.length) return -1;
  return positions[cursor];
}

function isPrecededByUnescapedBang(text, index) {
  if (index <= 0 || text[index - 1] !== "!") return false;
  let backslashes = 0;
  for (let j = index - 2; j >= 0 && text[j] === "\\"; j -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 0;
}

// An opener must start in the requested range. Its matching delimiter may
// be on a later line of the same paragraph. Escapes only apply outside code.
function* codeSpans(text, index, start = 0, end = text.length) {
  let i = start;
  while (i < end) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < end) {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let runEnd = i + 1;
      while (runEnd < end && text[runEnd] === "`") runEnd += 1;
      const runLen = runEnd - i;
      const closePos = findMatchingBacktickRun(i, runLen, index);
      if (closePos === -1) {
        i = runEnd;
        continue;
      }
      yield { start: i, length: runLen, end: closePos + runLen };
      i = closePos + runLen;
      continue;
    }
    i += 1;
  }
}

function unwrapBacktickedLinksInText(text) {
  if (!text.includes("`") || !text.includes("](")) {
    return text;
  }
  const index = buildBacktickRunIndex(text);
  let out = "";
  let plainStart = 0;
  let changed = false;
  for (const span of codeSpans(text, index)) {
    if (span.length !== 1 || isPrecededByUnescapedBang(text, span.start)) continue;
    const rawInner = text.slice(span.start + 1, span.end - 1);
    const trimmedInner = rawInner.trim();
    const parsed = rawInner.includes("\n") || rawInner.includes("\r") ? null : parseFullMarkdownLink(trimmedInner);
    if (parsed && isUnwrappableLinkHref(parsed.rawHref)) {
      out += text.slice(plainStart, span.start);
      out += trimmedInner;
      plainStart = span.end;
      changed = true;
    }
  }

  if (!changed) return text;
  out += text.slice(plainStart);
  return out;
}

function parseBlockquotePrefix(line, maxDepth = Infinity) {
  let i = 0;
  let depth = 0;
  while (i < line.length && depth < maxDepth) {
    let j = i;
    while (j < line.length && (line[j] === " " || line[j] === "\t")) j += 1;
    if (line[j] === ">") {
      depth += 1;
      i = j + 1;
      if (i < line.length && (line[i] === " " || line[i] === "\t")) {
        i += 1;
      }
      continue;
    }
    break;
  }
  return { depth, rest: line.slice(i) };
}

function stripListMarker(text) {
  let rest = text;
  while (true) {
    const match = LIST_MARKER_RE.exec(rest);
    if (!match) break;
    rest = rest.slice(match[0].length);
  }
  return rest;
}

function hasIndentedCodeIndent(line) {
  let cols = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === " ") {
      cols += 1;
      if (cols >= 4) return true;
    } else if (ch === "\t") {
      return true;
    } else {
      return false;
    }
  }
  return false;
}

/**
 * Unwrap single-backtick inline code spans whose entire trimmed content is a
 * valid `[label](t3-thread://...)` or `[label](https://...)` Markdown link so
 * T3's native Markdown renderer displays them as real clickable links.
 *
 * Strictly O(n) (no ReDoS). Preserves fenced code blocks (``` / ~~~), indented
 * code blocks, HTML `<pre>` blocks, multi-backtick code spans (including across
 * lines within a paragraph), surrounding-text code spans, template/placeholder
 * URLs, image prefixes, unsafe labels, and non-https/unsafe schemes untouched.
 */
export function unwrapBacktickedLinks(text) {
  if (typeof text !== "string" || text.length === 0) {
    return typeof text === "string" ? text : "";
  }
  if (!text.includes("`") || !text.includes("](")) {
    return text;
  }

  const lineEnding = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  let activeFence = null;
  let inPreBlock = false;
  let inIndentedCode = false;
  let prevLineBlank = true;
  let changed = false;
  let paraStart = -1;

  const flushParagraph = (endExclusive) => {
    if (paraStart < 0 || paraStart >= endExclusive) {
      paraStart = -1;
      return;
    }
    if (endExclusive - paraStart === 1) {
      const line = lines[paraStart];
      const unwrapped = unwrapBacktickedLinksInText(line);
      if (unwrapped !== line) {
        lines[paraStart] = unwrapped;
        changed = true;
      }
    } else {
      const chunk = lines.slice(paraStart, endExclusive).join("\n");
      const unwrapped = unwrapBacktickedLinksInText(chunk);
      if (unwrapped !== chunk) {
        const updatedLines = unwrapped.split("\n");
        for (let j = 0; j < updatedLines.length; j += 1) {
          lines[paraStart + j] = updatedLines[j];
        }
        changed = true;
      }
    }
    paraStart = -1;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const bq = parseBlockquotePrefix(line);
    const blockLine = stripListMarker(bq.rest);
    const isBlank = bq.rest.trim().length === 0;

    if (activeFence !== null) {
      if (bq.depth === activeFence.quoteDepth && isClosingFence(bq.rest, activeFence.marker)) {
        activeFence = null;
      }
      prevLineBlank = false;
      continue;
    }

    if (inPreBlock) {
      if (HTML_PRE_CLOSE_RE.test(line)) {
        inPreBlock = false;
      }
      prevLineBlank = false;
      continue;
    }

    if (isBlank) {
      flushParagraph(i);
      prevLineBlank = true;
      continue;
    }

    if (inIndentedCode) {
      if (hasIndentedCodeIndent(bq.rest)) {
        prevLineBlank = false;
        continue;
      }
      inIndentedCode = false;
    } else if (prevLineBlank && hasIndentedCodeIndent(bq.rest)) {
      flushParagraph(i);
      inIndentedCode = true;
      prevLineBlank = false;
      continue;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(blockLine);
    if (fenceMatch) {
      flushParagraph(i);
      activeFence = {
        marker: fenceMatch[1] ?? fenceMatch[2],
        quoteDepth: bq.depth,
      };
      prevLineBlank = false;
      continue;
    }

    if (HTML_PRE_OPEN_RE.test(blockLine)) {
      flushParagraph(i);
      if (!HTML_PRE_CLOSE_RE.test(blockLine)) {
        inPreBlock = true;
      }
      prevLineBlank = false;
      continue;
    }

    if (paraStart < 0) {
      paraStart = i;
    }
    prevLineBlank = false;
  }

  flushParagraph(lines.length);
  return changed ? lines.join(lineEnding) : text;
}

const REPLY_QUOTE_PAIRS = new Map([
  ['"', '"'],
  ["'", "'"],
  ["“", "”"],
]);

function parseReplyToken(text, match, streamingTail = false) {
  let cursor = match.index + match[0].length;
  // Only brackets outside the excerpt can end the marker. Search from the
  // parser's current position, after any quoted text it already consumed.
  const unfinished = () => streamingTail && !/\\?\]\\?\]/.test(text.slice(cursor))
    ? { start: match.index, marker: null }
    : null;
  while (/\s/.test(text[cursor] ?? "")) cursor += 1;
  let id = null;
  if (text.slice(cursor, cursor + 3).toLowerCase() === "id=") {
    cursor += 3;
    const idStart = cursor;
    while (cursor < text.length && !/[\s"'\]“”]/.test(text[cursor])) {
      if (text[cursor] === "\\" && /[\]"'“]/.test(text[cursor + 1])) break;
      cursor += 1;
    }
    if (cursor === idStart) return unfinished();
    id = text.slice(idStart, cursor);
    while (/\s/.test(text[cursor] ?? "")) cursor += 1;
  }

  const escapedQuote = text[cursor] === "\\" && REPLY_QUOTE_PAIRS.has(text[cursor + 1]);
  const quoteStart = escapedQuote ? cursor + 1 : cursor;
  const opening = text[quoteStart];
  const closing = REPLY_QUOTE_PAIRS.get(opening);
  let quote = null;
  if (closing) {
    cursor = quoteStart + 1;
    let value = "";
    let escaped = false;
    while (cursor < text.length) {
      const ch = text[cursor];
      if (escaped) {
        value += `\\${ch}`;
        escaped = false;
        cursor += 1;
        continue;
      }
      if (ch === "\\") {
        // An escaped quote can delimit the value only at the end of the
        // marker. Keep interior escaped quotes as part of the excerpt.
        if (escapedQuote && text[cursor + 1] === closing && REPLY_END_RE.test(text.slice(cursor + 2))) {
          cursor += 1;
          break;
        }
        escaped = true;
        cursor += 1;
        continue;
      }
      if (ch === closing) break;
      if (ch === "\n" || ch === "\r") return null;
      value += ch;
      cursor += 1;
    }
    if (text[cursor] !== closing) return unfinished();
    quote = unescapeQuote(value).trim() || null;
    if (!quote) return unfinished();
    cursor += 1;
  } else if (id === null) {
    return unfinished();
  }

  const end = REPLY_END_RE.exec(text.slice(cursor));
  if (!end) return unfinished();
  return {
    start: match.index,
    end: cursor + end[0].length,
    marker: { id, quote },
  };
}

function parseReplyPrefix(line) {
  if (typeof line !== "string") return null;
  const match = line.matchAll(REPLY_START_RE).next().value;
  if (!match || line.slice(0, match.index).trim()) return null;
  const token = parseReplyToken(line, match);
  if (!token) return null;
  return { marker: token.marker, rest: line.slice(token.end) };
}

/** Parse a standalone `[[reply:...]]` marker, without a colon or body. */
export function parseReplyMarkerLine(line) {
  if (typeof line !== "string") return null;
  const prefix = parseReplyPrefix(line);
  return prefix?.rest.trim() === "" ? prefix.marker : null;
}

function trimBlockMarkdown(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start += 1;
  while (end > start && lines[end - 1].trim() === "") end -= 1;
  return lines.slice(start, end).join("\n");
}

/**
 * Parse a leading `[[reply:...]]` marker at the start of a line, allowing
 * optional body text on the same line after whitespace or `:`.
 * Returns `{ marker: { id, quote }, rest }` or `null`.
 */
export function parseLeadingReplyMarker(line) {
  if (typeof line !== "string" || /[\r\n]/.test(line)) return null;

  const prefix = parseReplyPrefix(line);
  if (!prefix) return null;
  const separator = REPLY_SEPARATOR_RE.exec(prefix.rest);
  if (!separator) return null;
  return { marker: prefix.marker, rest: prefix.rest.slice(separator[0].length) };
}

// CommonMark blank lines and block indentation use spaces and tabs only.
// Unicode whitespace still separates a reply marker from its body.
const MARKDOWN_BLANK_RE = /^[ \t]*$/;
const HEADING_RE = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|(?:=+|-+)[ \t]*$)/;
const THEMATIC_BREAK_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const REPLY_FENCE_RE = /^ {0,3}(?:(`{3,})[^`]*$|(~{3,}))/;
const REPLY_FENCE_CLOSE_RE = /^(`{3,}|~{3,})[ \t]*$/;

function markdownColumns(prefix) {
  let columns = 0;
  for (const ch of prefix) columns += ch === "\t" ? 4 - columns % 4 : 1;
  return columns;
}

function replyFence(line) {
  // Each quote can have its own outer list. Its continuation indent must
  // appear before that quote, even when another list follows it.
  const quoteIndents = [];
  let rest = line;
  while (true) {
    const content = stripListMarker(rest);
    const indent = markdownColumns(rest.slice(0, rest.length - content.length));
    const quote = parseBlockquotePrefix(content, 1);
    if (!quote.depth) {
      const match = REPLY_FENCE_RE.exec(content);
      return match ? { marker: match[1] ?? match[2], indent, quoteIndents } : null;
    }
    quoteIndents.push(indent);
    rest = quote.rest;
  }
}

function replyFenceContinuation(line, fence) {
  let rest = line;
  for (const indent of fence.quoteIndents) {
    const quote = parseBlockquotePrefix(rest, 1);
    if (!quote.depth || markdownColumns(rest.slice(0, rest.indexOf(">"))) < indent) return null;
    rest = quote.rest;
  }
  const [prefix] = /^[ \t]*/.exec(rest);
  const indent = markdownColumns(prefix);
  if (indent < fence.indent && prefix.length !== rest.length) return null;
  const close = REPLY_FENCE_CLOSE_RE.exec(rest.slice(prefix.length));
  return {
    indent: indent - fence.indent,
    closed: indent <= fence.indent + 3 && close?.[1].startsWith(fence.marker),
  };
}

function isReplyBlockBoundary(line) {
  return MARKDOWN_BLANK_RE.test(line) || HEADING_RE.test(line) || THEMATIC_BREAK_RE.test(line);
}

function consumeReplySeparator(text, end) {
  let cursor = end;
  while (/[\s\u0085]/.test(text[cursor] ?? "")) cursor += 1;
  if (text[cursor] === ":") {
    cursor += 1;
    while (/[\s\u0085]/.test(text[cursor] ?? "")) cursor += 1;
  }
  return cursor;
}

// Mask marker metadata before matching backticks, preserving source offsets.
// Complete and unfinished markers must respect the same multiline code spans.
function replyParagraph(lines, start, isStreaming) {
  const candidates = [];
  const masked = [];
  let offset = 0;
  let end = start;
  while (end < lines.length) {
    const line = lines[end];
    const boundary = isReplyBlockBoundary(line) || replyFence(line);
    if (end > start && boundary) break;
    const streamingTail = isStreaming && end === lines.length - 1;
    const tokens = [];
    let cursor = 0;
    let content = "";
    for (const match of line.matchAll(REPLY_START_RE)) {
      if (match.index < cursor) continue;
      const token = parseReplyToken(line, match, streamingTail);
      if (!token) continue;
      tokens.push(token);
      if (token.marker) {
        content += line.slice(cursor, token.start) + " ".repeat(token.end - token.start);
        cursor = token.end;
      }
    }
    const partial = streamingTail && REPLY_PREFIX_AT_END_RE.exec(line);
    if (partial) tokens.push({ start: partial.index, marker: null });
    candidates.push({ offset, tokens });
    masked.push(content + line.slice(cursor));
    offset += line.length + 1;
    end += 1;
    if (boundary) break;
  }

  const text = masked.join("\n");
  const spans = codeSpans(text, buildBacktickRunIndex(text));
  let span = spans.next().value;
  const byLine = candidates.map(({ offset, tokens }) => tokens.filter(({ start }) => {
    const position = offset + start;
    while (span && span.end <= position) span = spans.next().value;
    return !span || position < span.start;
  }));
  return { start, end, byLine };
}

/**
 * Split assistant markdown on standalone or inline `[[reply:...]]`
 * markers into ordered `{ reply, markdown }` blocks.
 *
 * Markers inside fenced or indented code blocks and inline backtick spans are
 * ignored. While streaming, hold only an unfinished trailing marker so that
 * earlier prose, code and complete replies remain visible.
 */
export function parseReplyBlocks(text, { isStreaming = false } = {}) {
  if (typeof text !== "string") {
    return [{ reply: null, markdown: "" }];
  }
  if (text.search(REPLY_START_RE) < 0 && !(isStreaming && REPLY_PREFIX_AT_END_RE.test(text))) {
    return [{ reply: null, markdown: text }];
  }

  const lines = text.split(/\r?\n/);
  const blocks = [];
  let currentReply = null;
  let currentLines = [];
  let hasMarker = false;
  let suppressedTrailing = false;
  let activeFence = null;
  let listContext = null;
  let paragraph = null;
  // A paragraph can continue with four spaces even before its first backtick.
  let paragraphQuoteDepth = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (activeFence !== null) {
      // Leaving the quote or list ends even an unclosed fence. A deeper
      // quote prefix inside the fence is literal, never a closing delimiter.
      const continuation = replyFenceContinuation(line, activeFence);
      if (continuation) {
        currentLines.push(line);
        if (continuation.closed) {
          // The list may continue after its fence. Only indentation beyond
          // the list's content column counts towards indented code.
          if (activeFence.indent || activeFence.quoteIndents.some(Boolean)) listContext = activeFence;
          activeFence = null;
        }
        continue;
      }
      activeFence = null;
    }

    const quote = parseBlockquotePrefix(line);
    const continuation = listContext && replyFenceContinuation(line, listContext);
    if (!continuation) listContext = null;
    const indented = continuation
      ? continuation.indent >= 4
      : hasIndentedCodeIndent(line) || hasIndentedCodeIndent(quote.rest);
    if (paragraphQuoteDepth !== quote.depth && indented) {
      currentLines.push(line);
      paragraphQuoteDepth = null;
      paragraph = null;
      continue;
    }

    if (!paragraph || i >= paragraph.end) paragraph = replyParagraph(lines, i, isStreaming);
    let cursor = 0;
    activeFence = replyFence(line);
    for (const token of paragraph.byLine[i - paragraph.start]) {
      if (activeFence) break;
      const before = line.slice(cursor, token.start);
      if (before) currentLines.push(before.replace(/[\s\u0085]+$/u, ""));
      if (!token.marker) {
        suppressedTrailing = true;
        cursor = line.length;
        break;
      }
      if (currentReply !== null || currentLines.some((item) => item.trim().length > 0)) {
        blocks.push({
          reply: currentReply,
          markdown: trimBlockMarkdown(currentLines),
        });
      }
      currentReply = token.marker;
      currentLines = [];
      hasMarker = true;
      cursor = consumeReplySeparator(line, token.end);
      activeFence = replyFence(line.slice(cursor));
    }
    const body = line.slice(cursor);
    if (!cursor || body) currentLines.push(body);
    const bodyQuote = cursor ? parseBlockquotePrefix(body) : quote;
    paragraphQuoteDepth = activeFence || isReplyBlockBoundary(bodyQuote.rest) ? null : bodyQuote.depth;
    if (activeFence || (body && paragraphQuoteDepth === null)) paragraph = null;
  }

  if (!hasMarker && !suppressedTrailing) {
    return [{ reply: null, markdown: text }];
  }

  if (currentReply !== null || currentLines.some((item) => item.trim().length > 0)) {
    blocks.push({
      reply: currentReply,
      markdown: trimBlockMarkdown(currentLines),
    });
  }

  if (blocks.length === 0) {
    return [{ reply: null, markdown: "" }];
  }

  return blocks;
}

function extractEntryMessage(entry) {
  if (!entry || typeof entry !== "object") return null;
  if (entry.kind === "message" && entry.message && typeof entry.message === "object") {
    return entry.message;
  }
  if (typeof entry.role === "string" && typeof entry.id === "string") {
    return entry;
  }
  return null;
}

/**
 * Resolve a parsed `{ id, quote }` reply marker against `timelineEntries`.
 *
 * Searches only prior user messages relative to `assistantMessageId` when that
 * assistant message is present in `timelineEntries`, otherwise searches all
 * user messages. Quote matching runs newest-first using case-insensitive
 * whitespace-normalized substring matching.
 */
export function resolveReplyTarget(reply, timelineEntries, assistantMessageId = null) {
  if (!reply || typeof reply !== "object") {
    return { messageId: null, rowIndex: -1, previewText: "", quote: null, resolved: false };
  }

  const entries = Array.isArray(timelineEntries) ? timelineEntries : [];
  let upperBound = entries.length;

  if (typeof assistantMessageId === "string" && assistantMessageId.length > 0) {
    const assistantIndex = entries.findIndex((entry) => {
      if (entry?.kind === "sent-message" && entry.id === assistantMessageId) {
        return true;
      }
      const msg = extractEntryMessage(entry);
      return msg?.role === "assistant" && msg?.id === assistantMessageId;
    });
    if (assistantIndex >= 0) {
      upperBound = assistantIndex;
    }
  }

  const candidates = [];
  for (let i = 0; i < upperBound; i += 1) {
    const msg = extractEntryMessage(entries[i]);
    if (msg && msg.role === "user") {
      candidates.push({ rowIndex: i, message: msg });
    }
  }

  const excerpt = typeof reply.quote === "string" ? reply.quote.trim() : "";
  const quote = excerpt.length > 0 ? excerpt : null;

  if (typeof reply.id === "string" && reply.id.length > 0) {
    const match = candidates.find(({ message }) => message.id === reply.id);
    if (match) {
      const preview = quote || normalizeWhitespace(match.message.text) || match.message.id;
      return {
        messageId: match.message.id,
        rowIndex: match.rowIndex,
        previewText: preview,
        quote,
        resolved: true,
      };
    }
    return {
      messageId: reply.id,
      rowIndex: -1,
      previewText: quote || reply.id,
      quote,
      resolved: false,
    };
  }

  if (quote !== null) {
    const normalizedQuote = normalizeWhitespace(quote).toLowerCase();
    if (normalizedQuote.length > 0) {
      for (let i = candidates.length - 1; i >= 0; i -= 1) {
        const candidate = candidates[i];
        const normalizedText = normalizeWhitespace(candidate.message.text).toLowerCase();
        if (normalizedText.includes(normalizedQuote)) {
          return {
            messageId: candidate.message.id,
            rowIndex: candidate.rowIndex,
            previewText: quote,
            quote,
            resolved: true,
          };
        }
      }
    }
    return {
      messageId: null,
      rowIndex: -1,
      previewText: quote,
      quote,
      resolved: false,
    };
  }

  return { messageId: null, rowIndex: -1, previewText: "", quote: null, resolved: false };
}

function findUserMessageElement(root, messageId) {
  if (!messageId) return null;
  const selector = `[data-message-id="${escapeAttrValue(messageId)}"][data-message-role="user"]`;
  if (root && typeof root.querySelector === "function") {
    const scoped = root.querySelector(selector);
    if (scoped) return scoped;
  }
  if (typeof document !== "undefined" && typeof document.querySelector === "function") {
    return document.querySelector(selector);
  }
  return null;
}

function collectTextNodes(root) {
  const nodes = [];
  if (!root) return nodes;
  const doc = root.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  if (doc && typeof doc.createTreeWalker === "function") {
    const walker = doc.createTreeWalker(root, 4);
    let current = walker.nextNode();
    while (current) {
      nodes.push(current);
      current = walker.nextNode();
    }
    return nodes;
  }
  const visit = (node) => {
    if (!node) return;
    if (node.nodeType === 3) {
      nodes.push(node);
      return;
    }
    const children = node.childNodes;
    if (children && typeof children.length === "number") {
      for (let i = 0; i < children.length; i += 1) {
        visit(children[i]);
      }
    }
  };
  visit(root);
  return nodes;
}

/**
 * Locate the first case-insensitive, whitespace-normalized DOM Range matching
 * `quote` within `element`, or `null` when unavailable or unmatched.
 */
export function findQuoteRangeInElement(element, quote) {
  if (!element || typeof quote !== "string") return null;
  const normalizedQuote = normalizeWhitespace(quote).toLowerCase();
  if (normalizedQuote.length === 0) return null;

  const doc = element.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  if (!doc || typeof doc.createRange !== "function") return null;

  const textNodes = collectTextNodes(element);
  if (textNodes.length === 0) return null;

  let normalized = "";
  const charMap = [];
  let inWhitespace = false;

  for (let n = 0; n < textNodes.length; n += 1) {
    const node = textNodes[n];
    const value = typeof node.nodeValue === "string" ? node.nodeValue : "";
    for (let i = 0; i < value.length; i += 1) {
      const ch = value[i];
      if (/\s/.test(ch)) {
        if (normalized.length > 0 && !inWhitespace) {
          normalized += " ";
          charMap.push({ node, start: i, end: i + 1 });
          inWhitespace = true;
        }
      } else {
        normalized += ch.toLowerCase();
        charMap.push({ node, start: i, end: i + 1 });
        inWhitespace = false;
      }
    }
  }

  const matchIndex = normalized.indexOf(normalizedQuote);
  if (matchIndex < 0) return null;

  const startPos = charMap[matchIndex];
  const endPos = charMap[matchIndex + normalizedQuote.length - 1];
  if (!startPos || !endPos) return null;

  try {
    const range = doc.createRange();
    range.setStart(startPos.node, startPos.start);
    range.setEnd(endPos.node, endPos.end);
    return range;
  } catch {
    return null;
  }
}

function clearExcerptHighlight() {
  if (activeExcerptHighlight) {
    clearTimeout(activeExcerptHighlight.timer);
    activeExcerptHighlight = null;
  }
  if (typeof CSS !== "undefined" && CSS.highlights && typeof CSS.highlights.delete === "function") {
    CSS.highlights.delete(EXCERPT_HIGHLIGHT_NAME);
  }
}

function tryPulseExcerptHighlight(element, quote, durationMs) {
  if (
    typeof quote !== "string" ||
    quote.trim().length === 0 ||
    typeof CSS === "undefined" ||
    !CSS.highlights ||
    typeof CSS.highlights.set !== "function" ||
    typeof Highlight !== "function"
  ) {
    return false;
  }

  const range = findQuoteRangeInElement(element, quote);
  if (!range) return false;

  try {
    clearExcerptHighlight();
    const highlight = new Highlight(range);
    CSS.highlights.set(EXCERPT_HIGHLIGHT_NAME, highlight);
    const entry = { timer: null };
    entry.timer = setTimeout(() => {
      if (activeExcerptHighlight === entry) {
        activeExcerptHighlight = null;
        if (typeof CSS !== "undefined" && CSS.highlights && typeof CSS.highlights.delete === "function") {
          CSS.highlights.delete(EXCERPT_HIGHLIGHT_NAME);
        }
      }
    }, durationMs);
    activeExcerptHighlight = entry;
    return true;
  } catch {
    return false;
  }
}

/**
 * Apply the 2-second highlight pulse to a target message element.
 *
 * When `quote` is provided and matches text inside `element` (and the CSS
 * Custom Highlight API is available), highlights the matched excerpt range.
 * Otherwise falls back to pulsing `data-trial-reply-highlight` on `element`.
 */
export function pulseReplyHighlight(element, durationMs = HIGHLIGHT_DURATION_MS, quote = null) {
  if (!element) return;

  if (tryPulseExcerptHighlight(element, quote, durationMs)) {
    return;
  }

  clearExcerptHighlight();

  if (typeof element.setAttribute !== "function") return;
  const previousTimer = activeHighlightTimers.get(element);
  if (previousTimer !== undefined) {
    clearTimeout(previousTimer);
  }
  if (typeof element.removeAttribute === "function") {
    element.removeAttribute(HIGHLIGHT_ATTR);
  }
  // Trigger style recalculation if available so repeated clicks restart the animation.
  void element.offsetWidth;
  element.setAttribute(HIGHLIGHT_ATTR, "true");
  const timer = setTimeout(() => {
    if (typeof element.removeAttribute === "function") {
      element.removeAttribute(HIGHLIGHT_ATTR);
    }
    activeHighlightTimers.delete(element);
  }, durationMs);
  activeHighlightTimers.set(element, timer);
}

/**
 * Scroll to a resolved user message and highlight it once mounted in the DOM.
 */
export function scrollToAndHighlightReply({
  target,
  listRef = null,
  requestFrame = typeof requestAnimationFrame === "function"
    ? requestAnimationFrame
    : (cb) => setTimeout(cb, 0),
  cancelFrame = typeof cancelAnimationFrame === "function"
    ? cancelAnimationFrame
    : (id) => clearTimeout(id),
  durationMs = HIGHLIGHT_DURATION_MS,
  maxFrames = MAX_MOUNT_POLL_FRAMES,
}) {
  if (!target || !target.resolved || target.rowIndex < 0 || !target.messageId) {
    return false;
  }

  if (activeScrollPoll) {
    activeScrollPoll.cancel();
    activeScrollPoll = null;
  }

  const list = listRef?.current ?? null;
  const scrollRoot = typeof list?.getScrollableNode === "function" ? list.getScrollableNode() : null;

  let usedListScroll = false;
  if (list && typeof list.scrollToIndex === "function") {
    try {
      const result = list.scrollToIndex({
        index: target.rowIndex,
        animated: true,
        viewPosition: 0.3,
      });
      if (result && typeof result.catch === "function") {
        result.catch(() => {});
      }
      usedListScroll = true;
    } catch {
      // Fall through to DOM fallback below.
    }
  }

  if (!usedListScroll) {
    const immediateEl = findUserMessageElement(scrollRoot, target.messageId);
    if (immediateEl && typeof immediateEl.scrollIntoView === "function") {
      immediateEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  let cancelled = false;
  let frameHandle = null;
  const pollState = {
    cancel() {
      cancelled = true;
      if (frameHandle !== null && typeof cancelFrame === "function") {
        cancelFrame(frameHandle);
        frameHandle = null;
      }
    },
  };
  activeScrollPoll = pollState;

  let frames = 0;
  const poll = () => {
    frameHandle = null;
    if (cancelled || activeScrollPoll !== pollState) {
      return;
    }
    const el = findUserMessageElement(scrollRoot, target.messageId);
    if (el) {
      if (activeScrollPoll === pollState) {
        activeScrollPoll = null;
      }
      if (!usedListScroll && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      pulseReplyHighlight(el, durationMs, target.quote ?? null);
      return;
    }
    frames += 1;
    if (frames < maxFrames) {
      frameHandle = requestFrame(poll);
    } else if (activeScrollPoll === pollState) {
      activeScrollPoll = null;
    }
  };

  frameHandle = requestFrame(poll);
  return true;
}

function makeElementFactory(jsx) {
  if (jsx && typeof jsx.jsx === "function") {
    return {
      jsx: jsx.jsx,
      jsxs: typeof jsx.jsxs === "function" ? jsx.jsxs : jsx.jsx,
    };
  }
  if (typeof jsx === "function") {
    const wrap = (type, props, key) => {
      const nextProps = key !== undefined ? { ...props, key } : props;
      const { children, ...rest } = nextProps ?? {};
      if (Array.isArray(children)) return jsx(type, rest, ...children);
      if (children !== undefined) return jsx(type, rest, children);
      return jsx(type, rest);
    };
    return { jsx: wrap, jsxs: wrap };
  }
  const fallback = (type, props, key) => ({ type, props: props ?? {}, key });
  return { jsx: fallback, jsxs: fallback };
}

function renderReplyIcon(factory) {
  return factory.jsx("svg", {
    "aria-hidden": "true",
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "1.6",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    className: "t3-reply-chip-icon size-3.5 shrink-0 opacity-75",
    children: factory.jsx("path", {
      d: "M6.5 4.5 3 8l3.5 3.5M3.5 8H9.5a3.5 3.5 0 0 1 3.5 3.5V12",
    }),
  });
}

function renderReplyChip(factory, target, listRef, key) {
  const canJump = Boolean(target.resolved && target.rowIndex >= 0 && target.messageId);
  const label = target.previewText || target.messageId || "Referenced message";
  const chipClass = canJump
    ? `${REPLY_CHIP_CLASS} cursor-pointer`
    : `${REPLY_CHIP_CLASS} t3-reply-chip-unresolved cursor-default opacity-75`;

  return factory.jsx(
    "button",
    {
      type: "button",
      disabled: !canJump,
      "aria-disabled": !canJump ? "true" : undefined,
      "aria-label": canJump ? `Jump to replied message: ${label}` : `Replied message: ${label}`,
      "data-trial-reply-chip": "true",
      "data-trial-reply-resolved": canJump ? "true" : "false",
      "data-trial-reply-target-id": target.messageId ?? undefined,
      className: chipClass,
      onClick: canJump
        ? (event) => {
            event?.stopPropagation?.();
            scrollToAndHighlightReply({ target, listRef });
          }
        : undefined,
      children: factory.jsxs("span", {
        className: "t3-reply-chip-inner flex w-full min-w-0 items-start gap-1.5",
        children: [
          renderReplyIcon(factory),
          factory.jsx("span", {
            className: "t3-reply-chip-preview line-clamp-2 min-w-0 flex-1",
            children: label,
          }),
        ],
      }),
    },
    key,
  );
}

export function resolveJevDroppedLocale(rawLocale) {
  const value = typeof rawLocale === "string" && rawLocale.trim()
    ? rawLocale.trim().toLowerCase()
    : (typeof globalThis?.document?.documentElement?.lang === "string" && globalThis.document.documentElement.lang.trim()
      ? globalThis.document.documentElement.lang.trim().toLowerCase()
      : (typeof globalThis?.navigator?.language === "string"
        ? globalThis.navigator.language.trim().toLowerCase()
        : "en-gb"));
  if (value === "th" || value.startsWith("th-")) return "th";
  return "en-GB";
}

/**
 * Parse a standalone `[jev dropped ...]` compaction marker line in linear time.
 * Rejects Markdown indented code lines (4+ leading spaces or leading tab).
 * Returns `{ kind, count, tool, detail, raw }` or `null`.
 */
export function parseJevDroppedLine(line) {
  if (typeof line !== "string") return null;
  if (INDENTED_CODE_LINE_RE.test(line)) return null;
  const trimmed = line.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
  const prefixMatch = JEV_DROPPED_PREFIX_RE.exec(trimmed);
  if (!prefixMatch) return null;

  const body = trimmed.slice(prefixMatch[0].length, -1);

  const groupedMatch = JEV_DROPPED_GROUPED_BODY_RE.exec(body);
  if (groupedMatch) {
    const count = Number.parseInt(groupedMatch[1], 10);
    if (!Number.isFinite(count) || count < 0) return null;
    const detail = (groupedMatch[2] ?? "").trim();
    return {
      kind: "grouped",
      count,
      tool: null,
      detail,
      raw: trimmed,
    };
  }

  const colonIdx = body.indexOf(":");
  if (colonIdx <= 0) return null;
  const tool = body.slice(0, colonIdx).trim();
  if (!tool || tool.includes("]") || tool.includes("\r") || tool.includes("\n")) {
    return null;
  }
  const detail = body.slice(colonIdx + 1).trim();
  return {
    kind: "single",
    count: 1,
    tool,
    detail,
    raw: trimmed,
  };
}

/**
 * Extract standalone `[jev dropped ...]` compaction lines outside fenced code
 * blocks, HTML `<pre>` blocks, and 4-space indented code lines. Collapses extra
 * blank lines only adjacent to removed marker lines, leaving fenced code and
 * `<pre>` contents verbatim.
 */
export function extractJevDroppedLines(text) {
  if (typeof text !== "string" || text.length === 0) {
    return { text: typeof text === "string" ? text : "", items: [], totalCalls: 0 };
  }
  if (!/jev\s+dropped/i.test(text)) {
    return { text, items: [], totalCalls: 0 };
  }

  const lines = text.split(/\r?\n/);
  const output = [];
  const items = [];
  let totalCalls = 0;
  let activeFence = null;
  let inHtmlPre = false;
  let sawRemoval = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (activeFence !== null) {
      output.push({ line, protected: true, blank: false, nearRemoved: false });
      sawRemoval = false;
      if (isClosingFence(line, activeFence)) {
        activeFence = null;
      }
      continue;
    }

    if (inHtmlPre) {
      output.push({ line, protected: true, blank: false, nearRemoved: false });
      sawRemoval = false;
      if (HTML_PRE_CLOSE_RE.test(line)) {
        inHtmlPre = false;
      }
      continue;
    }

    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch) {
      activeFence = fenceMatch[1] ?? fenceMatch[2];
      output.push({ line, protected: true, blank: false, nearRemoved: false });
      sawRemoval = false;
      continue;
    }

    if (HTML_PRE_OPEN_RE.test(line)) {
      if (!HTML_PRE_CLOSE_RE.test(line)) {
        inHtmlPre = true;
      }
      output.push({ line, protected: true, blank: false, nearRemoved: false });
      sawRemoval = false;
      continue;
    }

    const parsed = parseJevDroppedLine(line);
    if (parsed) {
      items.push(parsed);
      totalCalls += parsed.count;
      sawRemoval = true;
      for (let j = output.length - 1; j >= 0; j -= 1) {
        if (!output[j].blank || output[j].protected) break;
        output[j].nearRemoved = true;
      }
      continue;
    }

    const blank = line.trim() === "";
    output.push({
      line,
      protected: false,
      blank,
      nearRemoved: blank && sawRemoval,
    });
    if (!blank) {
      sawRemoval = false;
    }
  }

  if (items.length === 0) {
    return { text, items: [], totalCalls: 0 };
  }

  const collapsedLines = [];
  let previousBlank = false;
  for (let i = 0; i < output.length; i += 1) {
    const entry = output[i];
    if (entry.protected) {
      collapsedLines.push(entry.line);
      previousBlank = false;
      continue;
    }
    if (entry.blank && previousBlank && entry.nearRemoved) continue;
    collapsedLines.push(entry.line);
    previousBlank = entry.blank;
  }

  return {
    text: trimBlockMarkdown(collapsedLines),
    items,
    totalCalls,
  };
}

function renderJevDroppedIcon(factory) {
  return factory.jsx("svg", {
    "aria-hidden": "true",
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "1.6",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    className: "t3-jev-dropped-chevron",
    children: factory.jsx("path", { d: "M6 4l4 4-4 4" }),
  });
}

/**
 * Render collapsed `[jev dropped ...]` compaction markers as a single muted,
 * native `<details>` disclosure row.
 */
export function renderJevDroppedSummary(jsx, dropped, { key = "jev-dropped", locale = null } = {}) {
  if (!dropped || !Array.isArray(dropped.items) || dropped.items.length === 0) {
    return null;
  }
  const factory = makeElementFactory(jsx);
  const resolvedLocale = resolveJevDroppedLocale(locale);
  const copy = JEV_DROPPED_COPY[resolvedLocale] ?? JEV_DROPPED_COPY["en-GB"];
  const totalCalls = Number.isFinite(dropped.totalCalls) ? dropped.totalCalls : dropped.items.length;
  const lineCount = dropped.items.length;
  const summaryLabel = copy.summary(totalCalls, lineCount);
  const ariaLabel = copy.ariaLabel(totalCalls, lineCount);

  return factory.jsxs(
    "details",
    {
      className: "t3-jev-dropped",
      "data-t3-jev-dropped": "true",
      "data-t3-jev-dropped-count": String(totalCalls),
      "data-t3-jev-dropped-entries": String(lineCount),
      "data-t3-jev-dropped-locale": resolvedLocale,
      children: [
        factory.jsxs("summary", {
          className: "t3-jev-dropped-summary",
          "aria-label": ariaLabel,
          title: summaryLabel,
          children: [
            renderJevDroppedIcon(factory),
            factory.jsx("span", {
              className: "t3-jev-dropped-label",
              children: summaryLabel,
            }),
          ],
        }),
        factory.jsx("ul", {
          className: "t3-jev-dropped-list",
          "data-thread-find-text": "true",
          children: dropped.items.map((item, idx) =>
            factory.jsx(
              "li",
              {
                className: "t3-jev-dropped-item",
                "data-t3-jev-dropped-kind": item.kind,
                title: item.raw,
                children: item.raw,
              },
              `${key}:item:${idx}`,
            ),
          ),
        }),
      ],
    },
    key,
  );
}

/**
 * Render assistant markdown split into optional reply-chip blocks and
 * collapsible `[jev dropped ...]` compaction summaries.
 *
 * When no reply markers or dropped compaction lines are present (and no
 * trailing marker was suppressed), delegates directly to `renderMarkdown(text)`
 * with zero extra wrapper nodes.
 */
export function AssistantReplyBlocks({
  jsx,
  text,
  messageId = null,
  isStreaming = false,
  timelineEntries = [],
  listRef = null,
  chatKey = null,
  locale = null,
  pinnedStore = getPinnedWidgetStore(),
  attentionFeedRegistry = getAttentionFeedRegistry(),
  renderMarkdown,
}) {
  const cleaned = extractWidgetDirectives(text, { isStreaming, messageId });
  const visibleText = cleaned.text;

  if (typeof chatKey === "string" && chatKey.trim()) {
    const timelineDirectives = collectTimelineWidgetDirectives(timelineEntries);
    const directivesToApply = timelineDirectives.length > 0
      ? timelineDirectives
      : (!isStreaming ? cleaned.directives : []);
    if (directivesToApply.length > 0) {
      const targetChatKey = chatKey.trim();
      const pinDirectives = directivesToApply.filter((d) => d.action === "pin" || d.action === "unpin");
      const feedDirectives = directivesToApply.filter(
        (d) => d.action === "register_attention_feed" || d.action === "unregister_attention_feed",
      );
      queueMicrotask(() => {
        if (pinDirectives.length > 0) {
          pinnedStore?.applyDirectives?.(targetChatKey, pinDirectives);
        }
        if (feedDirectives.length > 0) {
          attentionFeedRegistry?.applyDirectives?.(targetChatKey, feedDirectives);
        }
      });
    }
  }

  const rawBlocks = parseReplyBlocks(visibleText, { isStreaming });
  const droppedItems = [];
  let droppedCalls = 0;
  const blocks = rawBlocks.map((block) => {
    const extracted = extractJevDroppedLines(block.markdown);
    if (extracted.items.length > 0) {
      droppedItems.push(...extracted.items);
      droppedCalls += extracted.totalCalls;
    }
    return { reply: block.reply, markdown: extracted.text };
  });
  const hasDropped = droppedItems.length > 0;

  if (!hasDropped && blocks.length === 1 && blocks[0].reply === null) {
    return renderMarkdown(unwrapBacktickedLinks(blocks[0].markdown), { blockIndex: 0 });
  }

  const factory = makeElementFactory(jsx);
  const children = [];

  if (hasDropped) {
    children.push(
      renderJevDroppedSummary(
        jsx,
        { items: droppedItems, totalCalls: droppedCalls },
        { key: `${messageId ?? "msg"}:jev-dropped`, locale },
      ),
    );
  }

  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    const blockKey = `${messageId ?? "msg"}:reply-block:${index}`;
    const chip = block.reply
      ? renderReplyChip(
          factory,
          resolveReplyTarget(block.reply, timelineEntries, messageId),
          listRef,
          `${blockKey}:chip`,
        )
      : null;
    const body =
      block.markdown.length > 0
        ? renderMarkdown(unwrapBacktickedLinks(block.markdown), { blockIndex: index })
        : null;

    if (!chip && !body) continue;

    if (!chip) {
      children.push(
        factory.jsx(
          "div",
          {
            className: "t3-reply-block min-w-0 max-w-full",
            "data-trial-reply-block": String(index),
            children: body,
          },
          blockKey,
        ),
      );
      continue;
    }

    children.push(
      factory.jsxs(
        "div",
        {
          className: "t3-reply-block min-w-0 max-w-full",
          "data-trial-reply-block": String(index),
          children: [chip, body],
        },
        blockKey,
      ),
    );
  }

  if (children.length === 1 && hasDropped) {
    return children[0];
  }

  return factory.jsxs("div", {
    className: "t3-reply-blocks flex min-w-0 max-w-full flex-col gap-2.5",
    "data-trial-reply-blocks": "true",
    children,
  });
}
