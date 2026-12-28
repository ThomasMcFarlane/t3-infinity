/**
 * Compact transcript cards for Momento questions and approval requests,
 * plus left-sidebar "needs you" jump-to-card and highlight coordination.
 *
 * - Zero `innerHTML`: all DOM nodes and static SVG icons are built with
 *   `createElement` / `createElementNS` / `textContent` (XSS-safe).
 * - Works identically across T3 Desktop 0.1.17 and 0.1.19 bundles without
 *   fragile regex anchors on minified `ReadOnlyThreadTimeline` code.
 * - Clicking a specific transcript card opens `NativeBottomPill` directly to
 *   that question or approval detail view (with `< All (N)` back control).
 *   Pill bar tab/counter clicks remain strictly list-first per `AGENTS.md`.
 */

const QUESTION_ID_RE = /\b(moq-[A-Za-z0-9_-]{3,})\b/;
const APPROVAL_ID_RE = /\b((?:moa|apr)-[A-Za-z0-9_-]{3,}|req_[A-Za-z0-9_-]{3,})\b/;
const QUESTION_TOOL_RE = /\b(?:(?:momento|cloudwarden)__)?ask_user_question\b/i;
const APPROVAL_TOOL_RE = /\b(?:(?:(?:momento|cloudwarden)__)?secret_request|agent[-_]resource(?:\s+raise)?(?![-_][A-Za-z0-9])|(?:(?:momento|cloudwarden)__)?request_approval|approval_request)\b/i;
const TOOL_DISCOVERY_RE = /(?:^|__)(?:list_tools|tool_search|tool_servers|describe_tool|get_tool_schema|search_tools|mcp_list_tools)$/i;
const TOOL_LABEL_PREFIX_RE = /^((?:(?:momento|cloudwarden)__)?(?:ask_user_question|secret_request|agent[-_]resource(?:\s+raise)?(?![-_][A-Za-z0-9])|request_approval|approval_request))\s*[·:–-]/i;
const EXPLICIT_APPROVAL_EVENT_RE = /(?:approval|secret_request|agent[-_]resource(?:\s+raise)?(?![-_][A-Za-z0-9]))/i;
const EXPLICIT_QUESTION_EVENT_RE = /(?:question|ask_user_question|momento[_-]?input|user[_-]?input)/i;
const STEER_OR_PEER_PREFIX_RE = /^\[T3 Code:/i;
const APPROVAL_PHRASE_RE = /\bapproval\s+(?:requested|required|pending|granted|approved|denied|declined|rejected|expired|needed)\b/i;
const TITLE_FIELD_RE = /["']?(?:title|question|summary|prompt|reason|label)["']?\s*[:=]\s*["']([^"'\n]{3,160})["']/i;
const PLAIN_TITLE_LINE_RE = /^(?:title|question|summary|reason|label)\s*:\s*(.{3,160})$/im;
const REQUEST_ID_FIELD_RE = /["']?(?:question_id|questionId|request_id|requestId|approval_id|approvalId|secret_request_id|secretRequestId)["']?\s*[:=]\s*["']?([A-Za-z0-9_.:-]{3,120})["']?/i;
const LINE_REQUEST_ID_FIELD_RE = /(?:^|\n)\s*["']?(?:id|question_id|questionId|request_id|requestId|approval_id|approvalId|secret_request_id|secretRequestId)["']?\s*[:=]\s*["']?([A-Za-z0-9_.:-]{3,120})["']?\s*(?:[,}]|$)/im;
const DECISION_FIELD_RE = /(?:^|\n)\s*["']?decision["']?\s*[:=]\s*["']?(approved|granted|denied|declined|rejected|expired|timed_out|timed-out|cancelled|canceled|dismissed)["']?(?:\s*[,}]|\s*$)/im;
const STATUS_FIELD_RE = /(?:^|\n)\s*["']?(?:status|state|decision)["']?\s*[:=]\s*["']?(open|pending|waiting|answered|approved|granted|denied|declined|rejected|expired|timed_out|timed-out|closed|cancelled|canceled|resolved)["']?(?:\s*[,}]|\s*$)/im;

const MAX_TITLE_LENGTH = 110;
const DEFAULT_JUMP_TTL_MS = 12_000;
const DEFAULT_JUMP_TIMEOUT_MS = 8_000;
const DEFAULT_HIGHLIGHT_DURATION_MS = 2_400;
const DEFAULT_SCROLL_CLEARANCE_MARGIN_PX = 16;
const SVG_NS = "http://www.w3.org/2000/svg";
const activeScrollClearances = new WeakMap();

const STATUS_MAP = Object.freeze({
  open: "Open",
  pending: "Open",
  waiting: "Open",
  answered: "Answered",
  resolved: "Answered",
  approved: "Approved",
  granted: "Approved",
  denied: "Declined",
  declined: "Declined",
  rejected: "Declined",
  expired: "Expired",
  timed_out: "Expired",
  "timed-out": "Expired",
  closed: "Closed",
  cancelled: "Closed",
  canceled: "Closed",
  dismissed: "Closed",
});

const TERMINAL_STATUS_LABELS = new Set(["Answered", "Approved", "Declined", "Denied", "Expired", "Closed"]);

const APPROVAL_PAYLOAD_FIELD_RE = /["']?(?:kind|type|category|request_kind|requestKind)["']?\s*[:=]\s*["']?approval["']?|["']?(?:approval_spec|approvalSpec|grant_scope|duration_select|is_approval|isApproval)["']?\s*[:=]/i;
const ANSWERED_EVENT_RE = /(?:^|\n)\s*["']?status["']?\s*[:=]\s*["']?answered["']?(?:\s*[,}]|\s*$)|\bquestion[._-]answered\b/im;
const CANCELLED_EVENT_RE = /\b(?:question[._-](?:cancelled|canceled|dismissed)|approval[._-](?:cancelled|canceled|dismissed))\b/i;
const APPROVED_EVENT_RE = /(?:^|\n|·\s*)\s*(?:approval\s+(?:approved|granted)|approval[._-](?:approved|granted|resolved)|approved(?=\s*(?:·|$|\n|\)|\])))|(?:^|\n)\s*["']?decision["']?\s*[:=]\s*["']?(?:approved|granted)["']?(?:\s*[,}]|\s*$)/im;
const DECLINED_EVENT_RE = /(?:^|\n|·\s*)\s*(?:approval\s+(?:denied|declined|rejected)|approval[._-](?:denied|declined|rejected)|(?:declined|denied|rejected)(?=\s*(?:·|$|\n|\)|\])))|(?:^|\n)\s*["']?decision["']?\s*[:=]\s*["']?(?:denied|declined|rejected)["']?(?:\s*[,}]|\s*$)/im;
const EXPIRED_EVENT_RE = /\b(?:approval\s+(?:expired|timed[_\s-]?out)|approval[._-](?:expired|timed[._-]?out))\b/i;
const CHAT_KEY_ATTRS = ["data-t3-split-chat", "data-t3-chat-key", "data-chat-key", "data-thread-key", "data-t3-pill-chat-key"];

const STATUS_TONE_MAP = Object.freeze({
  Open: "open",
  Answered: "done",
  Approved: "done",
  Declined: "denied",
  Denied: "denied",
  Expired: "expired",
  Closed: "closed",
});

const openPillListeners = new Set();
const transcriptJumpListeners = new Set();
const liveStatusListeners = new Set();
let pendingJump = null;
let jumpGeneration = 0;

function truncateText(value, maxLen = MAX_TITLE_LENGTH) {
  const collapsed = String(value ?? "").replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function normaliseStatusLabel(raw, fallback = "Open") {
  if (typeof raw !== "string") return fallback;
  const key = raw.trim().toLowerCase();
  return STATUS_MAP[key] ?? fallback;
}

function normaliseKeyPart(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isVerifiedMomentoOrApprovalId(id) {
  if (typeof id !== "string") return false;
  return QUESTION_ID_RE.test(id) || APPROVAL_ID_RE.test(id);
}

function isCardEligibleToolName(name) {
  if (typeof name !== "string") return false;
  const trimmed = name.trim();
  if (!trimmed || TOOL_DISCOVERY_RE.test(trimmed)) return false;
  return QUESTION_TOOL_RE.test(trimmed) || APPROVAL_TOOL_RE.test(trimmed);
}

function isToolSchemaDescriptor(val) {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  return (
    val.inputSchema != null
    || val.input_schema != null
    || val.outputSchema != null
    || val.output_schema != null
    || val.parameters != null
    || (typeof val.description === "string" && typeof val.name === "string")
  );
}

function extractStructuredObjId(obj) {
  if (!obj || typeof obj !== "object") return null;
  const raw = obj.question_id
    ?? obj.questionId
    ?? obj.approval_id
    ?? obj.approvalId
    ?? obj.secret_request_id
    ?? obj.secretRequestId
    ?? obj.request_id
    ?? obj.requestId
    ?? (typeof obj.id === "string" && isVerifiedMomentoOrApprovalId(obj.id.trim()) ? obj.id.trim() : null);
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

function isStructuredApprovalObject(obj) {
  if (!obj || typeof obj !== "object") return false;
  const rawKind = String(
    obj.kind
    ?? obj.type
    ?? obj.category
    ?? obj.request_kind
    ?? obj.requestKind
    ?? "",
  ).trim().toLowerCase();
  const hasExplicitApprovalIdField = (typeof obj.approval_id === "string" && obj.approval_id.trim().length > 0)
    || (typeof obj.approvalId === "string" && obj.approvalId.trim().length > 0)
    || (typeof obj.secret_request_id === "string" && obj.secret_request_id.trim().length > 0)
    || (typeof obj.secretRequestId === "string" && obj.secretRequestId.trim().length > 0);
  return rawKind === "approval"
    || rawKind === "secret_request"
    || rawKind === "approval_request"
    || obj.is_approval === true
    || obj.isApproval === true
    || hasExplicitApprovalIdField
    || (obj.approval != null && typeof obj.approval === "object")
    || obj.approval_spec != null
    || obj.approvalSpec != null
    || obj.duration_select != null
    || obj.grant_scope != null
    || (Array.isArray(obj.prompts) && obj.prompts.some((p) => {
      const pk = String(p?.kind ?? p?.type ?? "").trim().toLowerCase();
      return pk === "approval" || p?.input_type === "duration_select";
    }))
    || (Array.isArray(obj.questions) && obj.questions.some((q) => {
      const qk = String(q?.kind ?? q?.type ?? "").trim().toLowerCase();
      return qk === "approval";
    }));
}

const STRUCTURED_CONTAINER_KEYS = [
  "result",
  "output",
  "data",
  "structuredContent",
  "structured_content",
  "question",
  "approval",
  "request",
  "payload",
];

// Only envelope/wrapper keys may legitimately contain JSON-stringified payloads.
// Entity keys (`question`, `approval`, `request`) are prose/display text when strings
// and must only be traversed as structured containers when they are plain objects.
const STRUCTURED_STRING_CONTAINER_KEYS = new Set([
  "result",
  "output",
  "data",
  "structuredContent",
  "structured_content",
  "payload",
]);

function parseStrictJsonValue(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 20_000) return null;
  if (!(
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
    || (trimmed.startsWith("[") && trimmed.endsWith("]"))
  )) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function isMcpContentBlockArray(arr) {
  return (
    Array.isArray(arr)
    && arr.length > 0
    && arr.every((item) => item && typeof item === "object" && !Array.isArray(item) && (typeof item.text === "string" || typeof item.type === "string"))
  );
}

function scoreStructuredMeta(meta) {
  if (!meta) return -1;
  let score = 0;
  if (meta.id && isVerifiedMomentoOrApprovalId(meta.id)) score += 8;
  else if (meta.id) score += 2;
  if (meta.isApproval) score += 4;
  if (meta.toolName) score += 2;
  if (meta.status) score += 1;
  if (meta.title) score += 1;
  return score;
}

function mergeStructuredMeta(target, source, statusHolder) {
  if (!source) return;
  if (source.isToolDiscovery) {
    target.isToolDiscovery = true;
    return;
  }
  if (!target.id && source.id) target.id = source.id;
  if (!target.title && source.title) target.title = source.title;
  if (!target.toolName && source.toolName) target.toolName = source.toolName;
  if (source.isApproval) target.isApproval = true;
  if (source.status) mergeFiberStatus(statusHolder, source.status);
}

function extractStructuredObjectMeta(val, depth = 0, seen = new WeakSet()) {
  if (val == null || depth > 8) return null;
  if (typeof val === "string") {
    const parsed = parseStrictJsonValue(val);
    if (!parsed) return null;
    return extractStructuredObjectMeta(parsed, depth + 1, seen);
  }
  if (typeof val !== "object") return null;
  if (seen.has(val)) return null;
  if (val.nodeType || typeof val.getAttribute === "function" || val === globalThis.window || val === globalThis.document) {
    return null;
  }
  seen.add(val);

  if (Array.isArray(val)) {
    if (!isMcpContentBlockArray(val)) return null;
    const blockMetas = [];
    for (let i = 0; i < val.length; i += 1) {
      const block = val[i];
      if (block && typeof block === "object" && typeof block.text === "string") {
        const bm = extractStructuredObjectMeta(block.text, depth + 1, seen);
        if (bm && !bm.isToolDiscovery) {
          blockMetas.push({ meta: bm, index: i, score: scoreStructuredMeta(bm) });
        }
      }
    }
    if (blockMetas.length === 0) return null;
    blockMetas.sort((a, b) => (b.score - a.score) || (a.index - b.index));
    const statusHolder = { status: null };
    const merged = {
      title: null,
      id: null,
      status: null,
      toolName: null,
      isApproval: false,
      isToolDiscovery: false,
    };
    for (const entry of blockMetas) {
      mergeStructuredMeta(merged, entry.meta, statusHolder);
    }
    merged.status = typeof statusHolder.status === "string" && statusHolder.status.trim()
      ? statusHolder.status.trim()
      : null;
    return merged;
  }

  if (isToolSchemaDescriptor(val)) return null;

  const jsonToolName = typeof (val.tool ?? val.tool_name ?? val.toolName) === "string"
    ? String(val.tool ?? val.tool_name ?? val.toolName).trim()
    : null;
  if (jsonToolName && !isCardEligibleToolName(jsonToolName)) {
    return {
      title: null,
      id: null,
      status: null,
      toolName: null,
      isApproval: false,
      isToolDiscovery: true,
    };
  }

  // Never recurse into list/collection payloads from non-card tools even if unnamed.
  for (const listKey of ["files", "events", "items", "entries", "tools", "toolCalls", "rows", "workEntries", "matches", "records"]) {
    if (Array.isArray(val[listKey])) return null;
  }

  let candidate = val.title
    ?? val.summary
    ?? val.question
    ?? val.label
    ?? val.reason
    ?? (Array.isArray(val.prompts) ? val.prompts[0]?.question ?? val.prompts[0]?.title : null)
    ?? (Array.isArray(val.questions) ? val.questions[0]?.question ?? val.questions[0]?.title : null);
  if (typeof candidate !== "string") candidate = null;

  const statusHolder = { status: null };
  mergeFiberStatus(statusHolder, val.decision);
  mergeFiberStatus(statusHolder, val.status);
  mergeFiberStatus(statusHolder, val.state);

  const merged = {
    title: typeof candidate === "string" && candidate.trim() ? candidate.trim() : null,
    id: null,
    status: null,
    toolName: jsonToolName || null,
    isApproval: isStructuredApprovalObject(val),
    isToolDiscovery: false,
  };

  // Extract nested container metadata identically for live JS objects and JSON strings.
  const nestedMetas = [];
  for (const key of STRUCTURED_CONTAINER_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(val, key)) continue;
    const rawNested = val[key];
    if (rawNested == null) continue;
    const isPlainObj = typeof rawNested === "object" && !Array.isArray(rawNested);
    const isAllowedJsonStr = typeof rawNested === "string" && STRUCTURED_STRING_CONTAINER_KEYS.has(key);
    if (isPlainObj || isAllowedJsonStr) {
      const nm = extractStructuredObjectMeta(rawNested, depth + 1, seen);
      if (nm) nestedMetas.push(nm);
    }
  }
  if (Object.prototype.hasOwnProperty.call(val, "content")) {
    const rawContent = val.content;
    if (typeof rawContent === "string" || Array.isArray(rawContent)) {
      const cm = extractStructuredObjectMeta(rawContent, depth + 1, seen);
      if (cm) nestedMetas.push(cm);
    }
  }

  // Prefer nested container IDs over outer wrapper IDs (matching prior object/JSON priority).
  for (const nm of nestedMetas) {
    if (nm.isToolDiscovery) {
      merged.isToolDiscovery = true;
      return merged;
    }
    if (!merged.id && nm.id) merged.id = nm.id;
  }
  if (!merged.id) {
    merged.id = extractStructuredObjId(val);
  }
  for (const nm of nestedMetas) {
    mergeStructuredMeta(merged, nm, statusHolder);
  }

  merged.status = typeof statusHolder.status === "string" && statusHolder.status.trim()
    ? statusHolder.status.trim()
    : null;
  return merged;
}

function tryExtractTitleFromJson(text, depth = 0) {
  const parsed = parseStrictJsonValue(text);
  if (!parsed) return null;
  const meta = extractStructuredObjectMeta(parsed, depth);
  if (!meta || meta.isToolDiscovery) return null;
  return meta;
}

/**
 * Extract readable text from a DOM node without concatenating adjacent child elements
 * (which otherwise corrupts IDs like `moq-abc123` + `answered` -> `moq-abc123answered`).
 */
function extractCleanNodeText(node) {
  if (!node) return "";
  const children = node.childNodes && node.childNodes.length > 0
    ? node.childNodes
    : node.children;
  if (!children || children.length === 0) {
    return String(node.textContent ?? "");
  }
  const parts = [];
  for (const child of children) {
    const part = extractCleanNodeText(child).trim();
    if (part) parts.push(part);
  }
  // Fall back to direct textContent if childNodes was empty/unpopulated in a stub DOM.
  if (parts.length === 0) {
    return String(node.textContent ?? "");
  }
  const directOwn = typeof node._textContent === "string" ? node._textContent.trim() : "";
  if (directOwn) parts.unshift(directOwn);
  return parts.join(" ");
}

/**
 * Walk DOM ancestors to find the owning split-pane chatKey, falling back to `fallback`.
 */
export function resolveCardChatKey(el, fallback = null) {
  // First walk ancestors for the enclosing split-pane container so a real
  // `data-t3-split-chat` always wins over any fallback attribute stamped on a card.
  let cur = el;
  while (cur) {
    const splitVal = normaliseKeyPart(cur?.getAttribute?.("data-t3-split-chat") ?? cur?.dataset?.t3SplitChat);
    if (splitVal) return splitVal;
    cur = cur.parentNode ?? null;
  }
  cur = el;
  while (cur) {
    if (typeof cur.getAttribute === "function") {
      for (const attr of CHAT_KEY_ATTRS) {
        const val = normaliseKeyPart(cur.getAttribute(attr));
        if (val) return val;
      }
    }
    cur = cur.parentNode ?? null;
  }
  return normaliseKeyPart(fallback);
}

function tryExtractToolPrefixedJson(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  const m = /^((?:(?:momento|cloudwarden)__)?(?:ask_user_question|secret_request|agent[-_]resource(?:\s+raise)?(?![-_][A-Za-z0-9])|request_approval|approval_request))\s+([\[{][\s\S]*[\]}])$/i.exec(trimmed);
  if (!m) return null;
  return tryExtractTitleFromJson(m[2]);
}

function detectTranscriptCardJsonMeta(text) {
  return tryExtractTitleFromJson(text) ?? tryExtractToolPrefixedJson(text);
}

/**
 * Detect whether a transcript tool block or message describes a Momento question
 * or approval request. Returns a normalized card descriptor or `null`.
 */
export function detectTranscriptCard(rawText, options = {}) {
  if (typeof rawText !== "string") return null;
  const text = rawText.trim();
  if (!text) return null;

  const toolName = typeof options.toolName === "string" ? options.toolName.trim() : "";
  if (toolName && !isCardEligibleToolName(toolName)) return null;
  const explicitId = normaliseKeyPart(options.explicitId);
  const explicitStatus = normaliseKeyPart(options.explicitStatus);
  const explicitEventType = normaliseKeyPart(options.eventType);
  const combined = [toolName, explicitEventType, text].filter(Boolean).join("\n");

  const jsonMeta = detectTranscriptCardJsonMeta(text);
  const hasExplicitToolName = Boolean(toolName) && (QUESTION_TOOL_RE.test(toolName) || APPROVAL_TOOL_RE.test(toolName));
  const hasJsonQuestionTool = Boolean(jsonMeta?.toolName) && QUESTION_TOOL_RE.test(jsonMeta.toolName);
  const hasJsonApprovalTool = Boolean(jsonMeta?.toolName) && APPROVAL_TOOL_RE.test(jsonMeta.toolName);
  const hasJsonToolName = hasJsonQuestionTool || hasJsonApprovalTool;
  const hasExplicitQuestionTool = Boolean(toolName) && QUESTION_TOOL_RE.test(toolName);
  const hasExplicitApprovalTool = Boolean(toolName) && APPROVAL_TOOL_RE.test(toolName);
  const toolPrefixMatch = TOOL_LABEL_PREFIX_RE.exec(text);
  const hasToolPrefixLabel = Boolean(toolPrefixMatch);
  const toolPrefixSegment = toolPrefixMatch ? toolPrefixMatch[1].trim() : "";
  const hasPrefixQuestionTool = Boolean(toolPrefixSegment) && QUESTION_TOOL_RE.test(toolPrefixSegment);
  const hasPrefixApprovalTool = Boolean(toolPrefixSegment) && APPROVAL_TOOL_RE.test(toolPrefixSegment);
  const hasExplicitApprovalEvent = Boolean(
    explicitEventType && EXPLICIT_APPROVAL_EVENT_RE.test(explicitEventType),
  );
  const hasExplicitQuestionEvent = Boolean(
    explicitEventType && EXPLICIT_QUESTION_EVENT_RE.test(explicitEventType),
  );
  const hasRecognizedEventType = hasExplicitApprovalEvent || hasExplicitQuestionEvent;
  const hasVerifiedJsonId = Boolean(jsonMeta?.id && isVerifiedMomentoOrApprovalId(jsonMeta.id));
  const hasStructuredJson = Boolean(hasVerifiedJsonId || jsonMeta?.isApproval || hasJsonToolName);
  const isSteerOrPeerText = STEER_OR_PEER_PREFIX_RE.test(text);

  // Never scrape ordinary steer / peer-agent messages unless backed by an explicit tool name or recognized event type.
  if (isSteerOrPeerText && !hasExplicitToolName && !hasRecognizedEventType) {
    return null;
  }

  // Never extract IDs or approval classification from prose fields (title/prompt/reason/summary).
  // For JSON payloads, rely strictly on `jsonMeta`; for recognized system events without JSON
  // accept only explicit key-value ID lines (e.g. `question_id: moq-...`, `id: moq-...`) or
  // compact `<id> <status>` event tokens (e.g. `<span>moq-clean1</span><span>answered</span>`).
  const extractEventNonProseId = (src) => {
    const lineMatch = LINE_REQUEST_ID_FIELD_RE.exec(src);
    if (lineMatch?.[1] && isVerifiedMomentoOrApprovalId(lineMatch[1])) {
      return lineMatch[1];
    }
    const trimmed = src.trim();
    const compactStatusMatch = /^((?:moq|moa|apr)-[A-Za-z0-9_-]{3,}|req_[A-Za-z0-9_-]{3,})\s+(?:·\s+)?(?:open|pending|waiting|answered|approved|granted|denied|declined|rejected|expired|timed[_\s-]?out|closed|cancelled|canceled|dismissed|resolved)$/i.exec(trimmed);
    if (compactStatusMatch?.[1] && isVerifiedMomentoOrApprovalId(compactStatusMatch[1])) {
      return compactStatusMatch[1];
    }
    return null;
  };
  const extractJsonExplicitFieldId = (src) => {
    const parsed = parseStrictJsonValue(src);
    if (!parsed || Array.isArray(parsed)) return null;
    const cid = extractStructuredObjId(parsed);
    return cid && isVerifiedMomentoOrApprovalId(cid) ? cid : null;
  };
  const envelopeId = jsonMeta
    ? null
    : (extractStructuredEnvelopeId(text)
      ?? (hasRecognizedEventType ? extractEventNonProseId(text) : null)
      ?? extractJsonExplicitFieldId(text));
  const structuredId = jsonMeta ? (jsonMeta.id ?? null) : envelopeId;
  const hasVerifiedStructuredId = Boolean(structuredId && isVerifiedMomentoOrApprovalId(structuredId));
  const hasVerifiedExplicitId = Boolean(explicitId && isVerifiedMomentoOrApprovalId(explicitId));
  const hasStructuredApprovalId = Boolean(structuredId && APPROVAL_ID_RE.test(structuredId));
  const hasApprovalPayload = Boolean(jsonMeta?.isApproval);
  const hasAnyVerifiedId = Boolean(hasVerifiedExplicitId || hasVerifiedJsonId || hasVerifiedStructuredId);

  // Strict gate: NEVER fabricate a card from prose heuristics or routine system events
  // (e.g. `build.finished`, `issue.updated`, `agent-resource-broker`, `approval requested`).
  // Require a real tool name/prefix, recognized question/approval event type, structured JSON payload, or verified ID.
  if (
    !hasExplicitToolName
    && !hasToolPrefixLabel
    && !hasRecognizedEventType
    && !hasStructuredJson
    && !hasVerifiedExplicitId
    && !hasStructuredApprovalId
    && !hasVerifiedStructuredId
  ) {
    return null;
  }

  // Classify Momento approvals as "approval" even when their ID starts with `moq-`,
  // without letting prose words or prose-referenced IDs inside a question title flip
  // a question card into an approval.
  const hasAnyApprovalSignal = hasApprovalPayload
    || hasExplicitApprovalTool
    || hasJsonApprovalTool
    || hasPrefixApprovalTool
    || hasStructuredApprovalId
    || hasExplicitApprovalEvent
    || (hasAnyVerifiedId && !jsonMeta && !hasExplicitQuestionTool && !hasJsonQuestionTool && !hasPrefixQuestionTool && (
      DECISION_FIELD_RE.test(combined)
      || (hasExplicitApprovalEvent && (APPROVED_EVENT_RE.test(combined) || DECLINED_EVENT_RE.test(combined) || EXPIRED_EVENT_RE.test(combined)))
    ));

  const kind = hasAnyApprovalSignal ? "approval" : "question";

  const id = explicitId
    ?? structuredId
    ?? null;

  let rawTitle = jsonMeta?.title ?? null;
  if (!rawTitle) {
    const plainMatch = PLAIN_TITLE_LINE_RE.exec(text);
    if (plainMatch?.[1]) {
      rawTitle = plainMatch[1].trim();
    } else {
      const titleFieldMatch = TITLE_FIELD_RE.exec(text);
      if (titleFieldMatch?.[1]) {
        rawTitle = titleFieldMatch[1].trim();
      }
    }
  }
  if (!rawTitle) {
    // Fallback to the first concise non-empty non-brace line.
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const cleaned = line.trim();
      if (!cleaned || cleaned === "{" || cleaned === "}" || cleaned.startsWith("```")) continue;
      if (QUESTION_TOOL_RE.test(cleaned) && cleaned.length < 40) continue;
      if (APPROVAL_TOOL_RE.test(cleaned) && cleaned.length < 40) continue;
      if (id && cleaned === id) continue;
      rawTitle = cleaned.replace(/^\[momento-bridge[^\]]*\]\s*/i, "").trim();
      if (rawTitle) break;
    }
  }

  const fallbackTitle = id
    ? id
    : kind === "question"
      ? "Needs your input"
      : "Pending review";
  const title = truncateText(rawTitle || fallbackTitle);

  const statusHolder = { status: null };
  mergeFiberStatus(statusHolder, explicitStatus);
  mergeFiberStatus(statusHolder, jsonMeta?.status);
  if (!jsonMeta) {
    for (const m of combined.matchAll(new RegExp(DECISION_FIELD_RE.source, "gim"))) {
      if (m[1]) mergeFiberStatus(statusHolder, m[1]);
    }
    for (const m of combined.matchAll(new RegExp(STATUS_FIELD_RE.source, "gim"))) {
      if (m[1]) mergeFiberStatus(statusHolder, m[1]);
    }
    if (APPROVED_EVENT_RE.test(combined)) mergeFiberStatus(statusHolder, "approved");
    if (DECLINED_EVENT_RE.test(combined)) mergeFiberStatus(statusHolder, "declined");
    if (EXPIRED_EVENT_RE.test(combined)) mergeFiberStatus(statusHolder, "expired");
    if (CANCELLED_EVENT_RE.test(combined)) mergeFiberStatus(statusHolder, "closed");
    if (ANSWERED_EVENT_RE.test(combined)) mergeFiberStatus(statusHolder, "answered");
  }
  const status = normaliseStatusLabel(statusHolder.status ?? "open", "Open");
  const entryKey = kind === "approval" && id
    ? (id.startsWith("host:") || id.startsWith("momento:") ? id : (id.startsWith("moq-") || id.startsWith("moa-") ? `momento:${id}` : `host:${id}`))
    : null;

  return {
    kind,
    id,
    entryKey,
    chatKey: normaliseKeyPart(options.chatKey),
    title,
    status,
    statusTone: STATUS_TONE_MAP[status] ?? "open",
  };
}

/**
 * Format the compact single-line summary label shown on the transcript card.
 */
export function formatCardLabel(card) {
  if (!card || typeof card !== "object") return "";
  const prefix = card.kind === "approval" ? "Approval requested" : "Momento question";
  const title = typeof card.title === "string" && card.title.trim() ? card.title.trim() : "";
  if (!title) return prefix;
  return `${prefix}: ${title}`;
}

/**
 * Reconcile a card's parsed text status against live pill state.
 */
export function resolveCardStatus(card, liveState = null) {
  if (!card || typeof card !== "object") return "Open";
  if (!liveState || typeof liveState !== "object") {
    return normaliseStatusLabel(card.status, "Open");
  }

  const {
    regularQuestions = [],
    momentoApprovals = [],
    hostApprovals = [],
    settledQuestionIds = null,
    resolvedStatuses = null,
  } = liveState;

  if (resolvedStatuses) {
    const keys = [card.id, card.entryKey].filter(Boolean);
    for (const key of keys) {
      const resolved = resolvedStatuses instanceof Map
        ? resolvedStatuses.get(key)
        : resolvedStatuses[key];
      if (typeof resolved === "string" && resolved.trim()) {
        const status = normaliseStatusLabel(resolved, card.status);
        return status === "Answered" && TERMINAL_STATUS_LABELS.has(card.status) ? card.status : status;
      }
    }
  }

  if (card.kind === "question") {
    if (card.id && Array.isArray(regularQuestions) && regularQuestions.some((q) => q?.id === card.id)) {
      return "Open";
    }
    if (card.id && settledQuestionIds && typeof settledQuestionIds.has === "function" && settledQuestionIds.has(card.id)) {
      return "Answered";
    }
    if (liveState.questionsLoaded === true && !liveState.hasLoadError) {
      const current = normaliseStatusLabel(card.status, "Open");
      return current !== "Open" ? current : "Closed";
    }
    return normaliseStatusLabel(card.status, "Open");
  }

  if (card.kind === "approval") {
    if (card.id) {
      const momentoMatch = Array.isArray(momentoApprovals)
        ? momentoApprovals.find((q) => q?.id === card.id)
        : null;
      if (momentoMatch) {
        if (momentoMatch.expired) return "Expired";
        const matchStatus = momentoMatch.status ?? momentoMatch.decision ?? null;
        return matchStatus ? normaliseStatusLabel(matchStatus, "Open") : "Open";
      }
      const hostMatch = Array.isArray(hostApprovals)
        ? hostApprovals.find((item) => item?.requestId === card.id || `host:${item?.requestId}` === card.entryKey)
        : null;
      if (hostMatch) {
        if (hostMatch.expired) return "Expired";
        const matchStatus = hostMatch.status ?? hostMatch.decision ?? null;
        return matchStatus ? normaliseStatusLabel(matchStatus, "Open") : "Open";
      }
      const expiredApprovals = liveState.expiredApprovals ?? null;
      if (expiredApprovals) {
        const isExpiredMatch = expiredApprovals instanceof Set
          ? (expiredApprovals.has(card.id) || (card.entryKey && expiredApprovals.has(card.entryKey)))
          : Array.isArray(expiredApprovals)
            && expiredApprovals.some((item) => {
              if (typeof item === "string") return item === card.id || item === card.entryKey;
              return item?.id === card.id
                || item?.requestId === card.id
                || (card.entryKey && (item?.entryKey === card.entryKey || `momento:${item?.id}` === card.entryKey || `host:${item?.requestId}` === card.entryKey));
            });
        if (isExpiredMatch) return "Expired";
      }
      if (settledQuestionIds && typeof settledQuestionIds.has === "function" && settledQuestionIds.has(card.id)) {
        const current = normaliseStatusLabel(card.status, "Open");
        return current !== "Open" ? current : "Closed";
      }
      if (liveState.questionsLoaded === true && !liveState.hasLoadError) {
        const current = normaliseStatusLabel(card.status, "Open");
        return current !== "Open" ? current : "Expired";
      }
    }
    return normaliseStatusLabel(card.status, "Open");
  }

  return normaliseStatusLabel(card.status, "Open");
}

function createSvgIcon(doc, kind) {
  const createNS = typeof doc.createElementNS === "function"
    ? (tag) => doc.createElementNS(SVG_NS, tag)
    : (tag) => doc.createElement(tag);

  const svg = createNS("svg");
  svg.setAttribute("class", `t3-transcript-card-icon-svg t3-transcript-card-icon-svg--${kind}`);
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");

  if (kind === "approval") {
    const shield = createNS("path");
    shield.setAttribute("d", "M10 2.5L4 5v4.5c0 4 2.55 6.85 6 8 3.45-1.15 6-4 6-8V5l-6-2.5z");
    svg.appendChild(shield);
    const check = createNS("path");
    check.setAttribute("d", "M10 7.25v3.25M10 13.25h.01");
    svg.appendChild(check);
  } else {
    const circle = createNS("circle");
    circle.setAttribute("cx", "10");
    circle.setAttribute("cy", "10");
    circle.setAttribute("r", "7.25");
    svg.appendChild(circle);
    const qMark = createNS("path");
    qMark.setAttribute("d", "M7.75 7.75a2.25 2.25 0 014.37.75c0 1.4-2.12 1.7-2.12 3.1");
    svg.appendChild(qMark);
    const dot = createNS("path");
    dot.setAttribute("d", "M10 14.25h.01");
    svg.appendChild(dot);
  }
  return svg;
}

/**
 * Build a compact, accessible, XSS-safe DOM button for a transcript card.
 */
const cardClickMeta = new WeakMap();

export function buildTranscriptCardElement(doc, card, { onOpenItem = null, chatKey = null } = {}) {
  if (!doc || !card) return null;
  const kind = card.kind === "approval" ? "approval" : "question";
  const status = normaliseStatusLabel(card.status, "Open");
  const statusTone = STATUS_TONE_MAP[status] ?? "open";
  const label = formatCardLabel(card);
  const initialChatKey = normaliseKeyPart(chatKey ?? card.chatKey);

  const button = doc.createElement("button");
  button.type = "button";
  button.className = `t3-transcript-card t3-transcript-card--${kind}`;
  button.setAttribute("data-t3-transcript-card", kind);
  button.setAttribute("data-t3-card-status", status);
  button.setAttribute("data-t3-card-status-tone", statusTone);
  if (card.id) {
    button.setAttribute("data-t3-card-id", card.id);
  }
  if (card.entryKey) {
    button.setAttribute("data-t3-card-entry-key", card.entryKey);
  }
  if (initialChatKey) {
    button.setAttribute("data-t3-chat-key", initialChatKey);
  }
  button.setAttribute("aria-label", `${label} (${status})`);

  const iconWrap = doc.createElement("span");
  iconWrap.className = `t3-transcript-card-icon t3-transcript-card-icon--${kind}`;
  iconWrap.setAttribute("data-t3-card-icon", kind);
  iconWrap.appendChild(createSvgIcon(doc, kind));

  const body = doc.createElement("span");
  body.className = "t3-transcript-card-body";

  const titleEl = doc.createElement("span");
  titleEl.className = "t3-transcript-card-title";
  titleEl.setAttribute("title", label);
  titleEl.textContent = label;
  body.appendChild(titleEl);

  if (card.id) {
    const idEl = doc.createElement("span");
    idEl.className = "t3-transcript-card-id";
    idEl.textContent = card.id;
    body.appendChild(idEl);
  }

  const badgeEl = doc.createElement("span");
  badgeEl.className = `t3-transcript-card-status t3-transcript-card-status--${statusTone}`;
  badgeEl.setAttribute("data-t3-card-status-badge", "true");
  badgeEl.textContent = status;

  button.appendChild(iconWrap);
  button.appendChild(body);
  button.appendChild(badgeEl);

  const hasTarget = Boolean(card.id || card.entryKey);
  const isOpenable = typeof card.openable === "boolean"
    ? (card.openable && hasTarget && !TERMINAL_STATUS_LABELS.has(status))
    : (hasTarget && !TERMINAL_STATUS_LABELS.has(status));
  button.setAttribute("data-t3-card-openable", isOpenable ? "true" : "false");

  cardClickMeta.set(button, {
    title: card.title ?? "",
    openable: typeof card.openable === "boolean"
      ? card.openable
      : (TERMINAL_STATUS_LABELS.has(status) ? false : null),
  });

  const handleClick = (event) => {
    event?.stopPropagation?.();
    const reconciler = cardReconcilers.get(button);
    if (typeof reconciler === "function") {
      const reconciled = reconciler();
      if (reconciled?.handled) {
        if (reconciled.payload) {
          if (typeof onOpenItem === "function") {
            onOpenItem(reconciled.payload);
          } else {
            requestOpenPillItem(reconciled.payload);
          }
        }
        return;
      }
    }
    if (!isCardElementOpenable(button)) return;
    const resolvedChatKey = resolveCardChatKey(button, initialChatKey);
    const liveKind = button.getAttribute?.("data-t3-transcript-card") === "approval" ? "approval" : kind;
    const liveId = normaliseKeyPart(button.getAttribute?.("data-t3-card-id")) ?? card.id ?? null;
    const liveEntryKey = normaliseKeyPart(button.getAttribute?.("data-t3-card-entry-key")) ?? card.entryKey ?? null;
    const liveStatus = button.getAttribute?.("data-t3-card-status") ?? status;
    // Never dispatch an open event without a real ID/entryKey or when already in a terminal status
    // (Answered, Approved, Declined, Denied, Expired, Closed), so clicking a stale, terminal, or
    // ID-less card can never fall back to an unrelated Questions list or dispatch a null target.
    if ((!liveId && !liveEntryKey) || TERMINAL_STATUS_LABELS.has(liveStatus)) {
      return;
    }
    const meta = cardClickMeta.get(button);
    const payload = {
      kind: liveKind,
      id: liveId,
      entryKey: liveEntryKey,
      chatKey: resolvedChatKey,
      title: meta?.title ?? card.title ?? "",
    };
    if (typeof onOpenItem === "function") {
      onOpenItem(payload);
    } else {
      requestOpenPillItem(payload);
    }
  };
  if (typeof button.addEventListener === "function") {
    button.addEventListener("click", handleClick);
  } else {
    button.onclick = handleClick;
  }

  return button;
}

function isCardElementOpenable(el) {
  if (!el) return false;
  const meta = cardClickMeta.get(el);
  if (meta?.openable === false) return false;
  if (el.getAttribute?.("data-t3-card-openable") === "false") return false;
  const statusAttr = el.getAttribute?.("data-t3-card-status");
  if (statusAttr && TERMINAL_STATUS_LABELS.has(statusAttr)) return false;
  return true;
}

/**
 * Update an already-rendered transcript card element's explicit status badge in place.
 */
export function updateTranscriptCardStatus(el, status) {
  if (!el) return;
  const label = normaliseStatusLabel(status, "Open");
  const tone = STATUS_TONE_MAP[label] ?? "open";
  el.setAttribute("data-t3-card-status", label);
  el.setAttribute("data-t3-card-status-tone", tone);
  if (TERMINAL_STATUS_LABELS.has(label)) {
    el.setAttribute("data-t3-card-openable", "false");
    const prevMeta = cardClickMeta.get(el);
    if (prevMeta) {
      cardClickMeta.set(el, { ...prevMeta, openable: false });
    }
  }
  const badge = typeof el.querySelector === "function"
    ? el.querySelector("[data-t3-card-status-badge]")
    : null;
  if (badge) {
    badge.textContent = label;
    badge.className = `t3-transcript-card-status t3-transcript-card-status--${tone}`;
  }
  const titleEl = typeof el.querySelector === "function"
    ? el.querySelector(".t3-transcript-card-title")
    : null;
  const titleText = typeof titleEl?.textContent === "string" ? titleEl.textContent.trim() : "";
  if (titleText) {
    el.setAttribute("aria-label", `${titleText} (${label})`);
  } else {
    const existingAria = typeof el.getAttribute === "function" ? el.getAttribute("aria-label") : null;
    if (typeof existingAria === "string" && existingAria.trim()) {
      const nextAria = /\([^)]*\)\s*$/.test(existingAria)
        ? existingAria.replace(/\([^)]*\)\s*$/, `(${label})`)
        : `${existingAria.trim()} (${label})`;
      el.setAttribute("aria-label", nextAria);
    }
  }
  const cardKind = typeof el.getAttribute === "function" ? el.getAttribute("data-t3-transcript-card") : null;
  if (cardKind === "approval" || cardKind === "question") {
    const hasId = Boolean(
      normaliseKeyPart(el.getAttribute?.("data-t3-card-id"))
      || normaliseKeyPart(el.getAttribute?.("data-t3-card-entry-key")),
    );
    el.setAttribute("data-t3-card-openable", hasId && !TERMINAL_STATUS_LABELS.has(label) ? "true" : "false");
  }
}

export function subscribeTranscriptCardsLiveState(listener) {
  if (typeof listener !== "function") return () => {};
  liveStatusListeners.add(listener);
  return () => {
    liveStatusListeners.delete(listener);
  };
}

export function notifyTranscriptCardsLiveStateChanged(chatKey = null) {
  for (const listener of liveStatusListeners) {
    try {
      listener(chatKey);
    } catch {
      // Isolate listener errors.
    }
  }
}

/* ---- Direct-open pill event bus (separate from list-first tab clicks) ---- */

export function subscribeOpenPillItem(listener) {
  if (typeof listener !== "function") return () => {};
  openPillListeners.add(listener);
  return () => {
    openPillListeners.delete(listener);
  };
}

export function requestOpenPillItem(payload) {
  if (!payload || typeof payload !== "object") return false;
  const kind = payload.kind === "approval" ? "approval" : "question";
  const normalized = {
    kind,
    id: normaliseKeyPart(payload.id),
    entryKey: normaliseKeyPart(payload.entryKey),
    chatKey: normaliseKeyPart(payload.chatKey),
    title: typeof payload.title === "string" ? payload.title : "",
  };
  let delivered = false;
  for (const listener of openPillListeners) {
    try {
      listener(normalized);
      delivered = true;
    } catch {
      // Isolate listener errors.
    }
  }
  const win = globalThis.window;
  if (win && typeof win.dispatchEvent === "function" && typeof globalThis.CustomEvent === "function") {
    try {
      win.dispatchEvent(new globalThis.CustomEvent("t3:open-pill-item", { detail: normalized }));
      delivered = true;
    } catch {
      // Ignore synthetic environment dispatch errors.
    }
  }
  return delivered;
}

/* ---- Sidebar "needs you" -> jump to transcript card & highlight ---- */

export function subscribeTranscriptJump(listener) {
  if (typeof listener !== "function") return () => {};
  transcriptJumpListeners.add(listener);
  return () => {
    transcriptJumpListeners.delete(listener);
  };
}

export function requestTranscriptJump(target, { now = Date.now(), ttlMs = DEFAULT_JUMP_TTL_MS } = {}) {
  if (!target || typeof target !== "object") return null;
  const environmentId = normaliseKeyPart(target.environmentId);
  const threadId = normaliseKeyPart(target.threadId);
  const chatKey = normaliseKeyPart(target.chatKey)
    ?? (environmentId && threadId ? `${environmentId}:${threadId}` : null);
  if (!chatKey && !threadId) return null;

  jumpGeneration += 1;
  pendingJump = {
    generation: jumpGeneration,
    chatKey,
    environmentId,
    threadId,
    kind: target.kind === "approval" ? "approval" : "question",
    id: normaliseKeyPart(target.id),
    entryKey: normaliseKeyPart(target.entryKey),
    label: typeof target.label === "string" ? target.label.trim() : null,
    expiresAt: now + ttlMs,
  };
  for (const listener of transcriptJumpListeners) {
    try {
      listener(pendingJump);
    } catch {
      // Isolate listener errors.
    }
  }
  return pendingJump;
}

export function getPendingTranscriptJump(now = Date.now()) {
  if (!pendingJump) return null;
  if (now > pendingJump.expiresAt) {
    pendingJump = null;
    return null;
  }
  return pendingJump;
}

export function matchesJumpThread(jump, { chatKey = null, threadId = null } = {}) {
  if (!jump) return false;
  const cKey = normaliseKeyPart(chatKey);
  const tId = normaliseKeyPart(threadId);
  if (jump.chatKey && cKey && jump.chatKey === cKey) return true;
  if (jump.threadId && tId && jump.threadId === tId) return true;
  if (jump.chatKey && tId && jump.chatKey.endsWith(`:${tId}`)) return true;
  return false;
}

export function consumeTranscriptJump(currentTarget = {}, { now = Date.now(), generation = null } = {}) {
  const current = getPendingTranscriptJump(now);
  if (!current) return null;
  if (generation !== null && current.generation !== generation) {
    return null;
  }
  if (currentTarget && !matchesJumpThread(current, currentTarget)) {
    return null;
  }
  pendingJump = null;
  return current;
}

export function cancelTranscriptJump() {
  jumpGeneration += 1;
  pendingJump = null;
}

export function findMatchingTranscriptCard(root, jumpTarget) {
  if (!root || typeof root.querySelectorAll !== "function") return null;
  const cards = [...root.querySelectorAll("[data-t3-transcript-card]")];
  if (cards.length === 0) return null;

  const exactId = normaliseKeyPart(jumpTarget?.id);
  if (exactId) {
    return cards.find((el) => {
      const cardId = el.getAttribute?.("data-t3-card-id");
      const entryKey = el.getAttribute?.("data-t3-card-entry-key");
      return cardId === exactId
        || entryKey === exactId
        || (entryKey && (entryKey === `momento:${exactId}` || entryKey === `host:${exactId}`));
    }) ?? null;
  }

  const targetKind = jumpTarget?.kind === "approval" ? "approval" : (jumpTarget?.kind === "question" ? "question" : null);
  if (targetKind) {
    const openMatch = cards.find(
      (el) => el.getAttribute?.("data-t3-transcript-card") === targetKind
        && el.getAttribute?.("data-t3-card-status") === "Open",
    );
    if (openMatch) return openMatch;
    const anyKind = cards.find((el) => el.getAttribute?.("data-t3-transcript-card") === targetKind);
    if (anyKind) return anyKind;
  }

  const anyOpen = cards.find((el) => el.getAttribute?.("data-t3-card-status") === "Open");
  return anyOpen ?? cards[cards.length - 1] ?? null;
}

function findScrollContainer(el) {
  if (!el) return null;
  const win = el.ownerDocument?.defaultView ?? globalThis.window ?? null;
  let cur = el.parentNode ?? null;
  while (cur) {
    if (typeof cur.scrollTop === "number") {
      const style = typeof win?.getComputedStyle === "function" ? win.getComputedStyle(cur) : null;
      const overflowY = String(style?.overflowY ?? cur.style?.overflowY ?? "").toLowerCase();
      const isScrollableOverflow = overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay";
      const hasOverflow = typeof cur.scrollHeight === "number"
        && typeof cur.clientHeight === "number"
        && cur.scrollHeight > cur.clientHeight;
      if (isScrollableOverflow || hasOverflow || cur.getAttribute?.("data-t3-scroll-container") !== null) {
        return cur;
      }
    }
    cur = cur.parentNode ?? null;
  }
  const doc = el.ownerDocument ?? globalThis.document ?? null;
  return doc?.scrollingElement ?? doc?.documentElement ?? null;
}

const PILL_OVERLAY_SELECTOR = ".ast-shell, .ast-panel, [data-t3-pill-popover]";

function isHiddenOrCollapsingOverlay(node, root, win) {
  if (!node) return true;
  if (node.getAttribute?.("hidden") !== null && node.getAttribute?.("hidden") !== undefined) return true;
  if (node.getAttribute?.("aria-hidden") === "true") return true;
  let cur = node;
  while (cur) {
    if (cur.classList?.contains?.("is-collapsing")) return true;
    if (cur === root) break;
    cur = cur.parentNode ?? null;
  }
  if (typeof win?.getComputedStyle === "function") {
    try {
      const style = win.getComputedStyle(node);
      if (style && (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")) {
        return true;
      }
    } catch {
      // Ignore computed style errors in stub DOMs.
    }
  }
  return false;
}

function readVisibleOverlayRect(node, root, win) {
  if (!node || typeof node.getBoundingClientRect !== "function") return null;
  if (isHiddenOrCollapsingOverlay(node, root, win)) return null;
  const rect = node.getBoundingClientRect();
  if (!rect || !Number.isFinite(rect.top) || !Number.isFinite(rect.bottom)) return null;
  if (!(rect.height > 0)) return null;
  if (typeof rect.width === "number" && Number.isFinite(rect.width) && rect.width <= 0) return null;
  return rect;
}

function measureBottomPillOverlayRect(pill, win) {
  if (!pill) return null;
  const candidates = [];
  const seen = new Set();
  const pushCandidate = (node) => {
    if (!node || seen.has(node)) return;
    seen.add(node);
    candidates.push(node);
  };

  pushCandidate(pill);
  if (typeof pill.querySelectorAll === "function") {
    for (const child of pill.querySelectorAll(PILL_OVERLAY_SELECTOR)) {
      pushCandidate(child);
    }
  } else if (typeof pill.querySelector === "function") {
    for (const sel of [".ast-shell", ".ast-panel", "[data-t3-pill-popover]"]) {
      const child = pill.querySelector(sel);
      if (child) pushCandidate(child);
    }
  }

  let top = Infinity;
  let bottom = -Infinity;
  let left = Infinity;
  let right = -Infinity;
  let found = false;

  for (const node of candidates) {
    const rect = readVisibleOverlayRect(node, pill, win);
    if (!rect) continue;
    found = true;
    if (rect.top < top) top = rect.top;
    if (rect.bottom > bottom) bottom = rect.bottom;
    if (typeof rect.left === "number" && Number.isFinite(rect.left) && rect.left < left) left = rect.left;
    if (typeof rect.right === "number" && Number.isFinite(rect.right) && rect.right > right) right = rect.right;
  }

  if (!found || !(bottom > top)) return null;
  return {
    top,
    bottom,
    left: Number.isFinite(left) ? left : 0,
    right: Number.isFinite(right) ? right : 0,
    width: Number.isFinite(left) && Number.isFinite(right) ? Math.max(0, right - left) : 0,
    height: bottom - top,
  };
}

function findBottomPillElement(el) {
  if (!el) return null;
  const pane = el.closest?.("[data-t3-split-chat]")
    ?? el.closest?.("[data-pane-id]")
    ?? el.closest?.("[data-split-pane]")
    ?? null;
  let ancestorRoot = el;
  while (ancestorRoot?.parentNode) {
    ancestorRoot = ancestorRoot.parentNode;
  }
  const searchRoots = [pane, el.ownerDocument ?? globalThis.document ?? null, ancestorRoot].filter(Boolean);
  for (const searchRoot of searchRoots) {
    if (typeof searchRoot.querySelector !== "function") continue;
    const pill = searchRoot.querySelector("[data-t3-native-bottom-pill]")
      ?? searchRoot.querySelector(".t3-native-bottom-pill")
      ?? searchRoot.querySelector(".ast-shell");
    if (pill) return pill;
  }
  return null;
}

export function highlightAndScrollCard(el, {
  durationMs = DEFAULT_HIGHLIGHT_DURATION_MS,
  marginPx = DEFAULT_SCROLL_CLEARANCE_MARGIN_PX,
  scrollContainer = null,
  pillEl = null,
  setTimeoutImpl = globalThis.setTimeout,
  clearTimeoutImpl = globalThis.clearTimeout,
  requestAnimationFrameImpl = globalThis.requestAnimationFrame,
  cancelAnimationFrameImpl = globalThis.cancelAnimationFrame,
  MutationObserverImpl = globalThis.MutationObserver,
} = {}) {
  if (!el) return () => {};

  const container = scrollContainer ?? findScrollContainer(el);
  const pill = pillEl ?? findBottomPillElement(el);
  const win = el.ownerDocument?.defaultView ?? globalThis.window ?? null;
  let clearanceAcquired = false;
  let rafId = null;
  let pillObserver = null;

  const acquireClearance = (requiredPaddingBottom) => {
    if (!container || !container.style || requiredPaddingBottom <= 0) return;
    const needed = Math.ceil(requiredPaddingBottom);
    let state = activeScrollClearances.get(container);
    if (!state) {
      const baselinePaddingBottom = typeof win?.getComputedStyle === "function"
        ? Number.parseFloat(win.getComputedStyle(container)?.paddingBottom) || 0
        : Number.parseFloat(container.style.paddingBottom) || 0;
      if (needed <= baselinePaddingBottom) return;
      state = {
        count: 0,
        originalPaddingBottom: container.style.paddingBottom ?? "",
        baselinePaddingBottom,
      };
      activeScrollClearances.set(container, state);
    } else if (needed <= state.baselinePaddingBottom) {
      releaseClearance();
      return;
    }
    if (!clearanceAcquired) {
      state.count += 1;
      clearanceAcquired = true;
    }
    const nextPad = Math.max(state.baselinePaddingBottom, needed);
    container.style.paddingBottom = `${nextPad}px`;
    container.setAttribute?.("data-t3-highlight-clearance", String(nextPad));
  };

  const releaseClearance = () => {
    if (!clearanceAcquired || !container) return;
    clearanceAcquired = false;
    const state = activeScrollClearances.get(container);
    if (!state) return;
    state.count = Math.max(0, state.count - 1);
    if (state.count === 0) {
      activeScrollClearances.delete(container);
      if (container.style) {
        container.style.paddingBottom = state.originalPaddingBottom;
      }
      container.removeAttribute?.("data-t3-highlight-clearance");
    }
  };

  const measurePillRect = () => {
    const activePill = pill ?? findBottomPillElement(el);
    return measureBottomPillOverlayRect(activePill, win);
  };

  const computeObscuredBottom = (pRect = measurePillRect()) => {
    if (!pRect || !(pRect.height > 0)) return 0;
    const cRect = typeof container?.getBoundingClientRect === "function"
      ? container.getBoundingClientRect()
      : null;
    if (cRect) {
      return Math.max(0, cRect.bottom - pRect.top);
    }
    return pRect.height;
  };

  const ensureCardAbovePill = () => {
    if (!container) return;
    const pRect = measurePillRect();
    const obscuredBottom = computeObscuredBottom(pRect);
    if (obscuredBottom > 0) {
      acquireClearance(obscuredBottom + marginPx);
    } else {
      releaseClearance();
      return;
    }
    if (typeof el.getBoundingClientRect !== "function" || typeof container.scrollTop !== "number") return;
    if (!pRect || !(pRect.height > 0)) return;
    const cRect = typeof container.getBoundingClientRect === "function"
      ? container.getBoundingClientRect()
      : null;
    const cardRect = el.getBoundingClientRect();
    const safeBottom = (cRect ? Math.min(cRect.bottom, pRect.top) : pRect.top) - marginPx;
    if (cardRect.bottom > safeBottom) {
      const delta = cardRect.bottom - safeBottom;
      const maxTop = typeof container.scrollHeight === "number" && typeof container.clientHeight === "number"
        ? Math.max(0, container.scrollHeight - container.clientHeight)
        : container.scrollTop + delta;
      const minTopEdge = (cRect ? cRect.top : 0) + marginPx;
      const availableHeight = safeBottom - minTopEdge;
      const appliedDelta = availableHeight > 0 && cardRect.height <= availableHeight
        ? delta
        : Math.min(delta, Math.max(0, cardRect.top - minTopEdge));
      if (appliedDelta > 0) {
        container.scrollTop = Math.min(maxTop, container.scrollTop + appliedDelta);
      }
    }
  };

  // Apply bottom scroll clearance BEFORE scrollIntoView so the scroll container's
  // maxScrollTop can lift even the final transcript card completely above the pill.
  const initialObscured = computeObscuredBottom();
  if (initialObscured > 0) {
    acquireClearance(initialObscured + marginPx);
  }

  try {
    if (typeof el.scrollIntoView === "function") {
      // Align near the top (`block: "start"`) so the expanded bottom pill cannot obscure
      // the highlighted card on narrow/mobile viewports (360px+).
      el.scrollIntoView({ behavior: "smooth", block: "start", inline: "nearest" });
    }
  } catch {
    // Ignore scrollIntoView errors in headless/stub DOMs.
  }

  ensureCardAbovePill();

  if (typeof requestAnimationFrameImpl === "function") {
    rafId = requestAnimationFrameImpl(() => {
      rafId = null;
      ensureCardAbovePill();
    });
  }

  if (pill && typeof MutationObserverImpl === "function") {
    try {
      pillObserver = new MutationObserverImpl(() => {
        ensureCardAbovePill();
      });
      pillObserver.observe(pill, {
        attributes: true,
        childList: true,
        subtree: true,
        attributeFilter: ["class", "data-expanded", "hidden", "aria-hidden", "style"],
      });
    } catch {
      pillObserver = null;
    }
  }

  el.setAttribute?.("data-t3-card-highlighted", "true");
  el.classList?.add?.("t3-transcript-card--highlight");
  let cleaned = false;
  const cleanupHighlight = () => {
    if (cleaned) return;
    cleaned = true;
    if (rafId !== null && typeof cancelAnimationFrameImpl === "function") {
      cancelAnimationFrameImpl(rafId);
      rafId = null;
    }
    if (pillObserver) {
      pillObserver.disconnect();
      pillObserver = null;
    }
    releaseClearance();
    el.removeAttribute?.("data-t3-card-highlighted");
    el.classList?.remove?.("t3-transcript-card--highlight");
  };
  const timer = typeof setTimeoutImpl === "function"
    ? setTimeoutImpl(() => {
      cleanupHighlight();
    }, durationMs)
    : null;
  return () => {
    if (timer !== null && typeof clearTimeoutImpl === "function") {
      clearTimeoutImpl(timer);
    }
    cleanupHighlight();
  };
}

/**
 * Bounded MutationObserver that waits for a matching transcript card to mount
 * after navigating to a thread, scrolls & highlights it, then cleans up.
 */
export function startTranscriptJumpObserver({
  root,
  target,
  onFound = null,
  onCancel = null,
  timeoutMs = DEFAULT_JUMP_TIMEOUT_MS,
  highlightDurationMs = DEFAULT_HIGHLIGHT_DURATION_MS,
  MutationObserverImpl = globalThis.MutationObserver,
  setTimeoutImpl = globalThis.setTimeout,
  clearTimeoutImpl = globalThis.clearTimeout,
} = {}) {
  if (!root || !target) return () => {};
  let cancelled = false;
  let observer = null;
  let timeoutId = null;
  let stopHighlight = () => {};

  const cleanup = () => {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (timeoutId !== null && typeof clearTimeoutImpl === "function") {
      clearTimeoutImpl(timeoutId);
      timeoutId = null;
    }
  };

  const cancel = () => {
    stopHighlight();
    if (cancelled) return;
    cancelled = true;
    cleanup();
    onCancel?.();
  };

  const tryMatch = () => {
    if (cancelled) return true;
    const match = findMatchingTranscriptCard(root, target);
    if (!match) return false;
    cancelled = true;
    cleanup();
    stopHighlight = highlightAndScrollCard(match, {
      durationMs: highlightDurationMs,
      setTimeoutImpl,
      clearTimeoutImpl,
      MutationObserverImpl,
    });
    onFound?.(match);
    return true;
  };

  if (tryMatch()) {
    return cancel;
  }

  if (typeof MutationObserverImpl === "function") {
    observer = new MutationObserverImpl((records) => {
      // A pending jump only needs another lookup when a card appears or
      // receives an identity. Streaming text cannot satisfy it.
      const selector = "[data-t3-transcript-card]";
      if (records?.length && !records.some(record =>
        record.type === "attributes" || Array.from(record.addedNodes).some(
          node => node.matches?.(selector) || node.querySelector?.(selector),
        ))) return;
      tryMatch();
    });
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-t3-card-id", "data-t3-card-entry-key", "data-t3-transcript-card"],
    });
  }

  if (typeof setTimeoutImpl === "function" && timeoutMs > 0) {
    timeoutId = setTimeoutImpl(() => {
      cancel();
    }, timeoutMs);
  }

  return cancel;
}

/* ---- Idempotent transcript DOM scanner & enhancer ---- */

const CANDIDATE_SELECTOR = [
  "[data-tool-call]",
  "[data-tool-name]",
  "[data-tool-result]",
  "[data-tool-row]",
  "[data-tool-summary]",
  "[data-t3-system-event]",
  "[data-message-role='tool']",
  "button[aria-expanded]",
  "[role='button'][aria-expanded]",
  "summary",
  "pre",
].join(", ");

function hasExplicitToolOrSystemAttrs(node) {
  if (!node || typeof node.getAttribute !== "function") return false;
  return (
    node.getAttribute("data-tool-call") !== null
    || node.getAttribute("data-tool-name") !== null
    || node.getAttribute("data-tool-result") !== null
    || node.getAttribute("data-tool-row") !== null
    || node.getAttribute("data-tool-summary") !== null
    || node.getAttribute("data-t3-system-event") !== null
    || node.getAttribute("data-message-role") === "tool"
  );
}

function isInsideProseOrSteerMessage(node) {
  if (!node || typeof node.closest !== "function") return false;
  return Boolean(
    node.closest("[data-message-role='assistant']")
    || node.closest("[data-message-role='user']")
    || node.closest("[data-steer-row]")
    || node.closest("[data-steer]"),
  );
}

function shouldCollapseRawNode(node) {
  if (!node) return false;
  const tag = String(node.tagName ?? "").toUpperCase();
  if (tag === "PRE") return true;
  if (typeof node.getAttribute === "function") {
    if (
      node.getAttribute("data-tool-call") !== null
      || node.getAttribute("data-tool-result") !== null
      || node.getAttribute("data-tool-name") !== null
      || node.getAttribute("data-tool-row") !== null
      || node.getAttribute("data-message-role") === "tool"
    ) {
      return true;
    }
  }
  return false;
}

const rawToggleTargets = new WeakMap();
const rawToggleTargetKeys = new WeakMap();
const rawNodePriorHidden = new WeakMap();

function getConnectedRawTargets(rawToggle, root = null) {
  const existing = rawToggleTargets.get(rawToggle);
  if (!existing) return [];
  const list = existing instanceof Set ? [...existing] : [existing];
  const connected = list.filter((target) => isNodeConnected(target, root));
  if (existing instanceof Set && connected.length !== existing.size) {
    const connectedSet = new Set(connected);
    rawToggleTargets.set(rawToggle, connectedSet);
    const keyMap = rawToggleTargetKeys.get(rawToggle);
    if (keyMap) {
      for (const target of keyMap.keys()) {
        if (!connectedSet.has(target)) keyMap.delete(target);
      }
    }
  }
  return connected;
}

function bindRawJsonTarget(rawToggle, node, root = null) {
  if (!rawNodePriorHidden.has(node) && node.getAttribute?.("data-t3-card-raw-hidden") === null) {
    const hasAttr = typeof node.hasAttribute === "function"
      ? node.hasAttribute("hidden")
      : (node.getAttribute?.("hidden") !== null && node.getAttribute?.("hidden") !== undefined);
    rawNodePriorHidden.set(node, {
      hidden: Boolean(node.hidden),
      hasAttr,
      attrValue: hasAttr ? (node.getAttribute?.("hidden") ?? "") : null,
    });
  }
  const isExpanded = rawToggle.getAttribute?.("aria-expanded") === "true";
  node.setAttribute?.("data-t3-card-raw-hidden", isExpanded ? "false" : "true");
  node.hidden = !isExpanded;
  const connected = getConnectedRawTargets(rawToggle, root);
  const nextSet = new Set(connected);
  nextSet.add(node);
  rawToggleTargets.set(rawToggle, nextSet);
  let keyMap = rawToggleTargetKeys.get(rawToggle);
  if (!keyMap) {
    keyMap = new Map();
    rawToggleTargetKeys.set(rawToggle, keyMap);
  }
  keyMap.set(node, getCardSourceKeyFromNode(node, root));
}

function attachRawJsonToggle(doc, host, node, root = null) {
  const rawToggle = doc.createElement("button");
  rawToggle.type = "button";
  rawToggle.className = "t3-transcript-card-raw-toggle";
  rawToggle.setAttribute("data-t3-card-raw-toggle", "true");
  rawToggle.setAttribute("aria-expanded", "false");
  rawToggle.textContent = "Show raw JSON";
  bindRawJsonTarget(rawToggle, node, root);
  const onToggleRaw = (event) => {
    event?.stopPropagation?.();
    const targets = getConnectedRawTargets(rawToggle);
    const liveTargets = targets.length > 0 ? targets : (node ? [node] : []);
    if (liveTargets.length === 0) return;
    const isHidden = rawToggle.getAttribute?.("aria-expanded") !== "true";
    for (const targetNode of liveTargets) {
      targetNode.setAttribute?.("data-t3-card-raw-hidden", isHidden ? "false" : "true");
      targetNode.hidden = !isHidden;
    }
    if (isHidden) {
      rawToggle.setAttribute("aria-expanded", "true");
      rawToggle.textContent = "Hide raw JSON";
    } else {
      rawToggle.setAttribute("aria-expanded", "false");
      rawToggle.textContent = "Show raw JSON";
    }
  };
  if (typeof rawToggle.addEventListener === "function") {
    rawToggle.addEventListener("click", onToggleRaw);
  } else {
    rawToggle.onclick = onToggleRaw;
  }
  host.appendChild(rawToggle);
  return rawToggle;
}

function isNodeConnected(node, root = null) {
  if (!node) return false;
  if (typeof node.isConnected === "boolean" && !node.isConnected) return false;
  if (root && typeof root.contains === "function") {
    return root.contains(node);
  }
  if (!root) {
    return Boolean(node.parentNode);
  }
  let cur = node;
  while (cur) {
    if (cur === root) return true;
    cur = cur.parentNode ?? null;
  }
  return false;
}

const FIBER_SKIP_KEYS = new Set([
  "_owner",
  "_store",
  "stateNode",
  "return",
  "child",
  "sibling",
  "alternate",
  "ref",
  "style",
  "className",
  "classList",
  "ownerDocument",
  "parentNode",
  "childNodes",
  "children",
]);

const FIBER_PROSE_SKIP_KEYS = new Set([
  "title",
  "summary",
  "prompt",
  "reason",
  "description",
  "label",
  "message",
  "body",
  "heading",
  "subtitle",
  "displayName",
  "display_name",
  "questionText",
  "question_text",
  "placeholder",
  "ariaLabel",
  "aria-label",
  "text",
]);

const FIBER_PAYLOAD_SKIP_KEYS = new Set([
  "result",
  "results",
  "output",
  "outputs",
  "data",
  "items",
  "events",
  "files",
  "entries",
  "content",
  "tools",
  "toolCalls",
  "rows",
  "workEntries",
  "matches",
  "records",
]);

const FIBER_IDENTITY_KEYS = [
  "item",
  "entry",
  "workEntry",
  "tool",
  "toolCall",
  "call",
  "toolResult",
  "question",
  "approval",
];

const FIBER_RESULT_KEYS = [
  "result",
  "output",
  "data",
  "structuredContent",
  "structured_content",
  "content",
];

const FIBER_WRAPPER_KEYS = [
  "payload",
  "detail",
  "metadata",
  "meta",
  "raw",
];

const FIBER_CALL_INPUT_KEYS = [
  "input",
  "args",
  "arguments",
];

function mergeFiberStatus(out, rawStatus) {
  const st = normaliseKeyPart(rawStatus);
  if (!st) return;
  const key = st.toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(STATUS_MAP, key)) return;
  const nextLabel = STATUS_MAP[key];
  if (!out.status) {
    out.status = st;
    return;
  }
  const curLabel = normaliseStatusLabel(out.status, "");
  if (!TERMINAL_STATUS_LABELS.has(curLabel) && TERMINAL_STATUS_LABELS.has(nextLabel)) {
    out.status = st;
  }
}

function hasTerminalFiberStatus(out) {
  return Boolean(out.status && TERMINAL_STATUS_LABELS.has(normaliseStatusLabel(out.status, "")));
}

function extractStructuredEnvelopeId(str) {
  const fm = LINE_REQUEST_ID_FIELD_RE.exec(str);
  if (fm?.[1] && isVerifiedMomentoOrApprovalId(fm[1])) return fm[1];
  return null;
}

function inspectFiberStringForIdAndStatus(str, out) {
  if (typeof str !== "string" || str.length === 0 || str.length > 20_000) return;
  const jsonMeta = tryExtractTitleFromJson(str);
  if (jsonMeta) {
    if (!out.id && jsonMeta.id && isVerifiedMomentoOrApprovalId(jsonMeta.id)) {
      out.id = jsonMeta.id;
    }
    if (jsonMeta.isApproval) out.isApproval = true;
    if (jsonMeta.status) {
      mergeFiberStatus(out, jsonMeta.status);
    }
    // Structured JSON is authoritative: do not scan prose/title/reason fields with regexes.
    return;
  }
  for (const m of str.matchAll(new RegExp(DECISION_FIELD_RE.source, "gim"))) {
    if (m[1]) mergeFiberStatus(out, m[1]);
  }
  for (const m of str.matchAll(new RegExp(STATUS_FIELD_RE.source, "gim"))) {
    if (m[1]) mergeFiberStatus(out, m[1]);
  }
  if (!out.id) {
    out.id = extractStructuredEnvelopeId(str);
  }
}

function inspectEligibleToolResult(val, depth, seen, out) {
  if (val == null || depth > 8 || out.isToolDiscovery) return;
  if (typeof val === "string") {
    inspectFiberStringForIdAndStatus(val, out);
    return;
  }
  if (typeof val !== "object") return;
  if (seen.has(val)) return;
  if (val.nodeType || typeof val.getAttribute === "function" || val === globalThis.window || val === globalThis.document) {
    return;
  }

  // Run the canonical structured extractor with its own fresh depth budget and cycle set
  // so live JS objects at any Fiber nesting depth take the exact same unwrapping path as
  // their JSON-stringified equivalents.
  const meta = extractStructuredObjectMeta(val, 0, new WeakSet());
  if (meta) {
    if (meta.isToolDiscovery) {
      out.isToolDiscovery = true;
      return;
    }
    if (!out.id && meta.id && isVerifiedMomentoOrApprovalId(meta.id)) {
      out.id = meta.id;
    }
    if (meta.isApproval) out.isApproval = true;
    if (meta.status) mergeFiberStatus(out, meta.status);
    if (meta.id || meta.isApproval || meta.status) {
      return;
    }
  }

  // Fall back to non-JSON text blocks in MCP content arrays only when no pure JSON block exists.
  if (isMcpContentBlockArray(val)) {
    for (const block of val) {
      if (typeof block.text === "string" && !parseStrictJsonValue(block.text)) {
        inspectFiberStringForIdAndStatus(block.text, out);
      }
    }
  }
}

function inspectFiberValue(val, depth, seen, out, opts = null) {
  if (val == null || depth > 5 || out.isToolDiscovery) return;
  const allowIdAndStatus = opts?.allowIdAndStatus !== false;
  if (typeof val === "string") {
    if (val.length === 0 || val.length > 20_000) return;
    const jsonMeta = tryExtractTitleFromJson(val);
    if (jsonMeta) {
      if (allowIdAndStatus && !out.id && jsonMeta.id && isVerifiedMomentoOrApprovalId(jsonMeta.id)) {
        out.id = jsonMeta.id;
      }
      if (jsonMeta.isApproval) out.isApproval = true;
      if (jsonMeta.toolName) {
        if (APPROVAL_TOOL_RE.test(jsonMeta.toolName)) {
          if (!out.toolName) out.toolName = jsonMeta.toolName;
          out.isApproval = true;
        } else if (QUESTION_TOOL_RE.test(jsonMeta.toolName) && !out.toolName) {
          out.toolName = jsonMeta.toolName;
        }
      }
      if (allowIdAndStatus && jsonMeta.status) mergeFiberStatus(out, jsonMeta.status);
    }
    return;
  }
  if (typeof val !== "object") return;
  if (seen.has(val)) return;
  if (val.nodeType || typeof val.getAttribute === "function" || val === globalThis.window || val === globalThis.document) {
    return;
  }
  seen.add(val);

  if (Array.isArray(val)) {
    // Only descend into single-element arrays; multi-item arrays in parent fibers
    // belong to grouped tool lists and must never leak a sibling tool's ID.
    if (val.length === 1) {
      inspectFiberValue(val[0], depth + 1, seen, out, opts);
    }
    return;
  }

  // Command output and API request IDs are not approval requests. Read the
  // result of the specific tool first, before its generic lifecycle status.
  if (val.type === "command_execution") {
    out.isToolDiscovery = true;
    return;
  }
  if (val.type === "dynamic_tool") {
    const rawTool = normaliseKeyPart(val.toolName ?? val.tool_name ?? val.tool);
    if (!rawTool || !isCardEligibleToolName(rawTool)) {
      out.isToolDiscovery = true;
      return;
    }
    if (!out.toolName) out.toolName = rawTool;
    if (APPROVAL_TOOL_RE.test(rawTool)) out.isApproval = true;
    const result = val.output?.question ?? val.output;
    if (!out.title) {
      const candidateTitle = result?.title ?? val.input?.title;
      if (typeof candidateTitle === "string" && candidateTitle.trim()) {
        out.title = candidateTitle.trim();
      }
    }
    const decision = result?.decision ?? result?.status;
    if (allowIdAndStatus && typeof decision === "string" && Object.hasOwn(STATUS_MAP, decision.toLowerCase())) {
      mergeFiberStatus(out, decision);
    }
    if (allowIdAndStatus && val.output !== undefined) {
      inspectEligibleToolResult(val.output, depth + 1, seen, out);
      if (out.isToolDiscovery) return;
    }
    if (val.input !== undefined) {
      inspectFiberValue(val.input, depth + 1, seen, out, { allowIdAndStatus: false });
    }
    return;
  }

  // Check this object's OWN top-level tool identity FIRST.
  // If it names any non-Momento/non-approval tool (e.g. list_files, list_events,
  // shell_exec, list_tools, tool_search), immediately reject it and never recurse
  // into its output/result/items/events/files payloads.
  const explicitToolName = normaliseKeyPart(
    val.tool_name
    ?? val.toolName
    ?? val.tool,
  );
  const fallbackToolName = !explicitToolName && !isToolSchemaDescriptor(val)
    ? normaliseKeyPart(val.name)
    : null;
  const directToolName = explicitToolName ?? fallbackToolName;
  if (directToolName) {
    if (!isCardEligibleToolName(directToolName)) {
      if (explicitToolName || TOOL_DISCOVERY_RE.test(directToolName) || /^[a-z][a-z0-9]*(?:__|-|_)[a-z0-9_-]+$/i.test(directToolName)) {
        out.isToolDiscovery = true;
        return;
      }
    } else if (APPROVAL_TOOL_RE.test(directToolName)) {
      if (!out.toolName) out.toolName = directToolName;
      out.isApproval = true;
    } else if (QUESTION_TOOL_RE.test(directToolName) && !out.toolName) {
      out.toolName = directToolName;
    }
  }

  if (allowIdAndStatus) {
    const explicitFieldId = normaliseKeyPart(
      val.question_id
      ?? val.questionId
      ?? val.approval_id
      ?? val.approvalId,
    );
    const requestFieldId = normaliseKeyPart(val.request_id ?? val.requestId);
    if (!out.id && explicitFieldId && isVerifiedMomentoOrApprovalId(explicitFieldId)) {
      out.id = explicitFieldId;
    } else if (!out.id && requestFieldId && isVerifiedMomentoOrApprovalId(requestFieldId)) {
      out.id = requestFieldId;
    } else if (!out.id && typeof val.id === "string") {
      const trimmedId = val.id.trim();
      if (QUESTION_ID_RE.test(trimmedId) || APPROVAL_ID_RE.test(trimmedId)) {
        out.id = trimmedId;
      }
    }
  }

  const rawKind = String(
    val.kind
    ?? val.type
    ?? val.category
    ?? val.request_kind
    ?? val.requestKind
    ?? "",
  ).trim().toLowerCase();
  if (
    rawKind === "approval"
    || rawKind === "secret_request"
    || rawKind === "approval_request"
    || val.is_approval === true
    || val.isApproval === true
    || (val.approval != null && typeof val.approval === "object")
    || val.approval_spec != null
    || val.approvalSpec != null
  ) {
    out.isApproval = true;
  }

  if (allowIdAndStatus) {
    mergeFiberStatus(out, val.decision);
    mergeFiberStatus(out, val.status);
    mergeFiberStatus(out, val.state);
  }

  const visitedKeys = new Set();
  for (const key of FIBER_IDENTITY_KEYS) {
    if (Object.prototype.hasOwnProperty.call(val, key)) {
      visitedKeys.add(key);
      const nestedVal = val[key];
      if ((key === "question" || key === "approval") && typeof nestedVal === "string") {
        continue;
      }
      inspectFiberValue(nestedVal, depth + 1, seen, out, opts);
      if (out.isToolDiscovery) return;
    }
  }

  // Inspect genuine tool result/output/data/content fields AFTER identity keys
  // (so non-eligible tool names in `tool`/`toolCall`/`item` already aborted above)
  // and BEFORE wrappers/inputs (so result IDs beat earlier input IDs).
  if (allowIdAndStatus) {
    for (const key of FIBER_RESULT_KEYS) {
      if (Object.prototype.hasOwnProperty.call(val, key)) {
        visitedKeys.add(key);
        inspectEligibleToolResult(val[key], depth + 1, seen, out);
        if (out.isToolDiscovery) return;
      }
    }
  }

  for (const key of FIBER_WRAPPER_KEYS) {
    if (Object.prototype.hasOwnProperty.call(val, key)) {
      visitedKeys.add(key);
      inspectFiberValue(val[key], depth + 1, seen, out, opts);
      if (out.isToolDiscovery) return;
    }
  }

  // Tool call arguments (`input`, `args`, `arguments`) may reference earlier IDs in
  // prompt/context prose; inspect them only for tool identity / approval shape,
  // never for created request IDs or terminal status.
  for (const key of FIBER_CALL_INPUT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(val, key)) {
      visitedKeys.add(key);
      inspectFiberValue(val[key], depth + 1, seen, out, { allowIdAndStatus: false });
      if (out.isToolDiscovery) return;
    }
  }

  if (out.id && hasTerminalFiberStatus(out) && out.toolName) return;

  let scanned = 0;
  for (const key of Object.keys(val)) {
    if (
      visitedKeys.has(key)
      || FIBER_SKIP_KEYS.has(key)
      || FIBER_PROSE_SKIP_KEYS.has(key)
      || FIBER_PAYLOAD_SKIP_KEYS.has(key)
      || key.startsWith("__react")
    ) {
      continue;
    }
    const childVal = val[key];
    if (typeof childVal === "function") continue;
    if ((key === "question" || key === "name") && typeof childVal === "string") continue;
    scanned += 1;
    if (scanned > 24) break;
    inspectFiberValue(childVal, depth + 1, seen, out, opts);
    if (out.isToolDiscovery || (out.id && hasTerminalFiberStatus(out) && out.toolName)) return;
  }
}

function isGroupedListProps(props) {
  if (!props || typeof props !== "object") return false;
  for (const key of ["entries", "items", "tools", "toolCalls", "rows", "workEntries"]) {
    if (Array.isArray(props[key]) && props[key].length > 1) return true;
  }
  return false;
}

function extractReactFiberMetadataFromSingleNode(node, seen, out) {
  if (!node || typeof node !== "object") return;
  const ownKeys = Object.keys(node);

  for (const key of ownKeys) {
    if (/^__reactProps(?:\$|$)/.test(key)) {
      if (isGroupedListProps(node[key])) continue;
      inspectFiberValue(node[key], 0, seen, out);
    }
  }
  if (out.isToolDiscovery || (out.id && out.toolName)) return;

  for (const key of ownKeys) {
    if (/^__react(?:Fiber|InternalInstance)(?:\$|$)/.test(key)) {
      let fiber = node[key];
      // The host node can still point at the previous commit after React
      // reuses a live activity row. Read the current side of the tree.
      if (fiber?.alternate) {
        let rootFiber = fiber;
        while (rootFiber.return) rootFiber = rootFiber.return;
        if (rootFiber.stateNode?.current === rootFiber.alternate) fiber = fiber.alternate;
      }
      let hops = 0;
      while (fiber && typeof fiber === "object" && hops < 12 && !out.isToolDiscovery && (!out.id || !out.toolName)) {
        const props = fiber.memoizedProps;
        if (isGroupedListProps(props)) break;
        if (props && typeof props === "object") {
          const work = props.workEntry ?? props.entry;
          const item = work?.projectedItem?.item ?? work?.structuredPayload;
          if (item?.type === "command_execution" || item?.type === "dynamic_tool") {
            inspectFiberValue(item, 0, seen, out);
            return;
          }
          inspectFiberValue(props, 0, seen, out);
        }
        if (!out.isToolDiscovery && (!out.id || !out.toolName) && fiber.pendingProps && fiber.pendingProps !== props && !isGroupedListProps(fiber.pendingProps)) {
          inspectFiberValue(fiber.pendingProps, 0, seen, out);
        }
        fiber = fiber.return ?? null;
        hops += 1;
      }
    }
  }
}

function extractReactFiberMetadata(node, root = null) {
  const out = { id: null, isApproval: false, status: null, toolName: null, isToolDiscovery: false, title: null };
  if (!node || typeof node !== "object") return out;
  const seen = new WeakSet();
  extractReactFiberMetadataFromSingleNode(node, seen, out);
  if (out.isToolDiscovery) {
    return { id: null, isApproval: false, status: null, toolName: null, isToolDiscovery: true, title: null };
  }
  if (out.id && out.toolName) return out;

  // Walk up bounded single-tool ancestors when React attaches updated fiber/props
  // on the row wrapper rather than the leaf element. Never cross grouped rows.
  let cur = node.parentNode ?? null;
  let depth = 0;
  while (cur && cur !== root && depth < 4 && !out.isToolDiscovery && (!out.id || !out.toolName)) {
    if (typeof cur.querySelectorAll === "function") {
      const toggles = [...cur.querySelectorAll("button[aria-expanded], [role='button'][aria-expanded]")].filter(
        (btn) => !btn.closest?.("[data-t3-card-host]"),
      );
      if (toggles.length > 1) break;
    }
    extractReactFiberMetadataFromSingleNode(cur, seen, out);
    if (cur.getAttribute?.("data-timeline-row-id") !== null) break;
    cur = cur.parentNode ?? null;
    depth += 1;
  }
  if (out.isToolDiscovery) {
    return { id: null, isApproval: false, status: null, toolName: null, isToolDiscovery: true, title: null };
  }
  return out;
}

function extractToolNameFromNodeAndAncestors(node, root = null) {
  let cur = node;
  let depth = 0;
  while (cur && cur !== root && depth < 4) {
    const direct = normaliseKeyPart(
      cur.getAttribute?.("data-tool-name")
      ?? cur.getAttribute?.("data-tool-title"),
    );
    if (direct) return direct;
    const callAttr = normaliseKeyPart(cur.getAttribute?.("data-tool-call"));
    if (callAttr && (QUESTION_TOOL_RE.test(callAttr) || APPROVAL_TOOL_RE.test(callAttr))) {
      return callAttr;
    }
    if (cur.getAttribute?.("data-timeline-row-id") !== null) break;
    const nextParent = cur.parentNode ?? null;
    if (!nextParent || nextParent === root) break;
    if (typeof nextParent.querySelectorAll === "function") {
      const toggles = [...nextParent.querySelectorAll("button[aria-expanded], [role='button'][aria-expanded]")].filter(
        (btn) => !btn.closest?.("[data-t3-card-host]"),
      );
      if (toggles.length > 1) break;
    }
    cur = nextParent;
    depth += 1;
  }
  return "";
}

function extractExplicitIdFromNodeAndAncestors(node, root = null) {
  let cur = node;
  let depth = 0;
  while (cur && cur !== root && depth < 4) {
    const direct = normaliseKeyPart(
      cur.getAttribute?.("data-question-id")
      ?? cur.getAttribute?.("data-approval-id")
      ?? cur.getAttribute?.("data-card-id"),
    );
    if (direct) return direct;
    const reqAttr = normaliseKeyPart(cur.getAttribute?.("data-request-id"));
    if (reqAttr && isVerifiedMomentoOrApprovalId(reqAttr)) return reqAttr;
    for (const genericAttr of ["data-item-id", "data-tool-call-id", "data-id"]) {
      const val = normaliseKeyPart(cur.getAttribute?.(genericAttr));
      if (val && (QUESTION_ID_RE.test(val) || APPROVAL_ID_RE.test(val))) {
        return val;
      }
    }
    if (cur.getAttribute?.("data-timeline-row-id") !== null) break;
    // Never walk up into a parent container that holds multiple sibling tool toggles.
    const nextParent = cur.parentNode ?? null;
    if (!nextParent || nextParent === root) break;
    if (typeof nextParent.querySelectorAll === "function") {
      const toggles = [...nextParent.querySelectorAll("button[aria-expanded], [role='button'][aria-expanded]")].filter(
        (btn) => !btn.closest?.("[data-t3-card-host]"),
      );
      if (toggles.length > 1) break;
    }
    cur = nextParent;
    depth += 1;
  }
  return null;
}

function resolveCardIdentityFromLiveState(card, liveState) {
  if (!card || !liveState || typeof liveState !== "object" || card.id) return card;
  // Never match/bind transcript cards by title/prompt text; only exact entryKey or ID
  // is safe so historical decisions cannot open unrelated live requests.
  if (!card.entryKey) return card;
  const { momentoApprovals = [], hostApprovals = [] } = liveState;
  if (card.kind === "approval") {
    if (Array.isArray(momentoApprovals)) {
      for (const q of momentoApprovals) {
        if (q?.id && `momento:${q.id}` === card.entryKey) {
          return { ...card, id: q.id, entryKey: card.entryKey };
        }
      }
    }
    if (Array.isArray(hostApprovals)) {
      for (const h of hostApprovals) {
        if (h?.requestId && `host:${h.requestId}` === card.entryKey) {
          return { ...card, id: h.requestId, entryKey: card.entryKey };
        }
      }
    }
  }
  return card;
}

function isToolToggleElement(el) {
  if (!el || typeof el.getAttribute !== "function") return false;
  if (el.closest?.("[data-t3-card-host]")) return false;
  const tag = String(el.tagName ?? "").toUpperCase();
  return (tag === "BUTTON" || el.getAttribute("role") === "button") && el.getAttribute("aria-expanded") !== null;
}

function hasEnhancedAncestor(node, root = null) {
  let cur = node?.parentNode ?? null;
  while (cur && cur !== root) {
    if (cur.getAttribute?.("data-t3-card-enhanced") === "true") return true;
    cur = cur.parentNode ?? null;
  }
  return false;
}

function findMatchingExistingCardHostForRawNode(node, detected, root = null) {
  if (!shouldCollapseRawNode(node) || !node) return null;
  const hostMatches = (host, { allowAdditionalRawNode = false } = {}) => {
    if (!host || typeof host.querySelector !== "function") return false;
    const card = host.querySelector("[data-t3-transcript-card]");
    if (!card) return false;
    const existingKind = card.getAttribute?.("data-t3-transcript-card") === "approval" ? "approval" : "question";
    if (existingKind !== detected.kind) return false;
    const existingId = normaliseKeyPart(card.getAttribute?.("data-t3-card-id"));
    if (existingId && detected.id && existingId !== detected.id) return false;
    // Never steal a host whose raw JSON toggle is already bound to a different tool item's
    // live mounted node, unless we have confirmed this raw node belongs to the same tool item
    // (e.g. an input <pre> and output <pre> inside the same expanded tool block).
    if (!allowAdditionalRawNode) {
      const existingToggle = host.querySelector("[data-t3-card-raw-toggle]");
      if (existingToggle) {
        const connectedTargets = getConnectedRawTargets(existingToggle, root);
        if (connectedTargets.some((t) => t !== node)) {
          return false;
        }
      }
    }
    return true;
  };

  const enclosingRow = node.closest?.("[data-timeline-row-id]") ?? null;

  // 1. Walk up from `node` through its local tool item wrappers (stopping at `enclosingRow`
  // or `root`), scanning preceding siblings at each level to locate the card host belonging
  // to THIS tool item — even when the expanded <pre> is wrapped in a body/panel container
  // or when the tool item renders both an input <pre> and an output <pre>.
  let cur = node;
  let depth = 0;
  while (cur && cur !== root && depth < 6) {
    const parent = cur.parentNode;
    if (!parent) break;
    const childList = [...(parent.children ?? parent.childNodes ?? [])];
    const idx = childList.indexOf(cur);
    if (idx > 0) {
      let togglesCrossed = 0;
      for (let i = idx - 1; i >= 0; i -= 1) {
        const sibling = childList[i];
        if (!sibling || sibling === cur) continue;
        if (sibling.getAttribute?.("data-t3-card-host") === "true") {
          return hostMatches(sibling, { allowAdditionalRawNode: true }) ? sibling : null;
        }
        if (typeof sibling.querySelectorAll === "function") {
          const nestedHosts = [...sibling.querySelectorAll("[data-t3-card-host]")];
          if (nestedHosts.length === 1) {
            return hostMatches(nestedHosts[0], { allowAdditionalRawNode: true }) ? nestedHosts[0] : null;
          }
          if (nestedHosts.length > 1) {
            return null;
          }
        }
        if (isToolToggleElement(sibling)) {
          togglesCrossed += 1;
          // Crossing a second toggle button means we stepped past this tool's own button
          // into a preceding sibling tool's territory.
          if (togglesCrossed > 1) break;
        }
      }
    }
    if (parent === enclosingRow) break;
    // Once `parent` already encloses this tool's own toggle button, `parent` is the
    // boundary of this tool item — never walk above it into sibling tool items.
    if (
      typeof parent.querySelectorAll === "function"
      && [...parent.querySelectorAll("button[aria-expanded], [role='button'][aria-expanded]")].some((btn) => !btn.closest?.("[data-t3-card-host]"))
    ) {
      break;
    }
    cur = parent;
    depth += 1;
  }

  // 2. Fallback to the enclosing timeline row ONLY when it represents a single tool item
  // (i.e. at most one card host and no multiple sibling tool items / toggle buttons).
  if (!enclosingRow || typeof enclosingRow.querySelectorAll !== "function") return null;
  const rowHosts = [...enclosingRow.querySelectorAll("[data-t3-card-host]")];
  if (rowHosts.length !== 1) return null;
  const rowToggleButtons = [...enclosingRow.querySelectorAll("button[aria-expanded], [role='button'][aria-expanded]")].filter(
    (btn) => !btn.closest?.("[data-t3-card-host]"),
  );
  if (rowToggleButtons.length > 1) return null;
  const candidateHost = rowHosts[0];
  return hostMatches(candidateHost, { allowAdditionalRawNode: true }) ? candidateHost : null;
}

function enrichExistingRowCard(cardEl, detected) {
  if (!cardEl || !detected) return;
  const nextKind = detected.kind === "approval" ? "approval" : (detected.kind === "question" ? "question" : null);
  const currentKind = cardEl.getAttribute?.("data-t3-transcript-card") ?? null;
  if (nextKind && nextKind !== currentKind) {
    cardEl.setAttribute("data-t3-transcript-card", nextKind);
    cardEl.className = `t3-transcript-card t3-transcript-card--${nextKind}`;
    const iconWrap = cardEl.querySelector?.("[data-t3-card-icon]");
    if (iconWrap) {
      iconWrap.className = `t3-transcript-card-icon t3-transcript-card-icon--${nextKind}`;
      iconWrap.setAttribute?.("data-t3-card-icon", nextKind);
    }
  }
  const existingId = cardEl.getAttribute?.("data-t3-card-id");
  if (detected.id && detected.id !== existingId) {
    cardEl.setAttribute("data-t3-card-id", detected.id);
    if (typeof cardEl.querySelector === "function") {
      const existingIdEl = cardEl.querySelector(".t3-transcript-card-id");
      if (existingIdEl) {
        existingIdEl.textContent = detected.id;
      } else {
        const bodyEl = cardEl.querySelector(".t3-transcript-card-body");
        const ownerDoc = cardEl.ownerDocument ?? globalThis.document;
        if (bodyEl && ownerDoc && typeof ownerDoc.createElement === "function") {
          const idEl = ownerDoc.createElement("span");
          idEl.className = "t3-transcript-card-id";
          idEl.textContent = detected.id;
          bodyEl.appendChild(idEl);
        }
      }
    }
  }
  if (detected.entryKey) {
    if (cardEl.getAttribute?.("data-t3-card-entry-key") !== detected.entryKey) {
      cardEl.setAttribute("data-t3-card-entry-key", detected.entryKey);
    }
  } else if (detected.id && detected.id !== existingId && cardEl.getAttribute?.("data-t3-card-entry-key") !== null) {
    cardEl.removeAttribute?.("data-t3-card-entry-key");
  }
  const hasTarget = Boolean(
    normaliseKeyPart(cardEl.getAttribute?.("data-t3-card-id"))
    || normaliseKeyPart(cardEl.getAttribute?.("data-t3-card-entry-key")),
  );
  const cardStatusForOpen = cardEl.getAttribute?.("data-t3-card-status") || detected.status || "Open";
  const nextOpenable = hasTarget
    && !TERMINAL_STATUS_LABELS.has(cardStatusForOpen)
    && (typeof detected.openable === "boolean" ? detected.openable : true);
  cardEl.setAttribute?.("data-t3-card-openable", nextOpenable ? "true" : "false");
  if (detected.title && typeof cardEl.querySelector === "function") {
    const titleEl = cardEl.querySelector(".t3-transcript-card-title");
    const nextLabel = formatCardLabel(detected);
    if (titleEl && nextLabel && titleEl.textContent !== nextLabel) {
      titleEl.textContent = nextLabel;
      titleEl.setAttribute?.("title", nextLabel);
      const status = cardEl.getAttribute?.("data-t3-card-status") || detected.status || "Open";
      cardEl.setAttribute?.("aria-label", `${nextLabel} (${status})`);
    }
    const prevMeta = cardClickMeta.get(cardEl);
    cardClickMeta.set(cardEl, {
      title: detected.title,
      openable: typeof detected.openable === "boolean" ? detected.openable : (prevMeta?.openable ?? null),
    });
  }
  const currentStatus = cardEl.getAttribute?.("data-t3-card-status") || "Open";
  if (detected.status && detected.status !== currentStatus && (currentStatus === "Open" || TERMINAL_STATUS_LABELS.has(detected.status))) {
    updateTranscriptCardStatus(cardEl, detected.status);
  }
}

const cardSources = new WeakMap();
const cardReconcilers = new WeakMap();
const sourceNodeCardEls = new WeakMap();

function buildCardPayloadFromElement(button, fallbackChatKey = null) {
  if (!button) return null;
  const resolvedChatKey = resolveCardChatKey(button, fallbackChatKey);
  const liveKind = button.getAttribute?.("data-t3-transcript-card") === "approval" ? "approval" : "question";
  const liveId = normaliseKeyPart(button.getAttribute?.("data-t3-card-id")) ?? null;
  const liveEntryKey = normaliseKeyPart(button.getAttribute?.("data-t3-card-entry-key")) ?? null;
  const meta = cardClickMeta.get(button);
  return {
    kind: liveKind,
    id: liveId,
    entryKey: liveEntryKey,
    chatKey: resolvedChatKey,
    title: meta?.title ?? "",
  };
}

function hasConnectedSameKeyReplacement(host, node, targetNode, savedKey, root) {
  const rowScope = host?.closest?.("[data-timeline-row-id]") ?? host?.parentNode ?? null;
  if (!rowScope || typeof rowScope.querySelectorAll !== "function") return false;
  for (const cand of rowScope.querySelectorAll(CANDIDATE_SELECTOR)) {
    if (!cand || cand === node || cand === targetNode) continue;
    if (cand.closest?.("[data-t3-card-host]")) continue;
    if (typeof root.contains === "function" && !root.contains(cand)) continue;
    if (getCardSourceKeyFromNode(cand, root) === savedKey) {
      return true;
    }
  }
  return false;
}

function computeCardSourceKey(cleanText, ariaLabel, toolName, explicitId, eventType, fiberTitle, explicitStatus) {
  return JSON.stringify([
    cleanText ?? "",
    ariaLabel ?? "",
    toolName ?? "",
    explicitId ?? "",
    eventType ?? "",
    fiberTitle ?? "",
    explicitStatus ?? "",
  ]);
}

function getCardSourceKeyFromNode(node, root) {
  const fiberMeta = extractReactFiberMetadata(node, root);
  const toolName = extractToolNameFromNodeAndAncestors(node, root)
    || fiberMeta.toolName
    || "";
  const explicitId = extractExplicitIdFromNodeAndAncestors(node, root)
    ?? fiberMeta.id
    ?? null;
  const explicitStatus = node.getAttribute?.("data-decision")
    ?? fiberMeta.status
    ?? node.getAttribute?.("data-status")
    ?? null;
  const eventType = node.getAttribute?.("data-event-type")
    ?? node.getAttribute?.("data-t3-system-event")
    ?? (fiberMeta.isApproval ? "approval_request" : null);
  const ariaLabel = node.getAttribute?.("aria-label") ?? "";
  const cleanText = extractCleanNodeText(node);
  return computeCardSourceKey(cleanText, ariaLabel, toolName, explicitId, eventType, fiberMeta.title, explicitStatus);
}

const RAW_PAYLOAD_SELECTOR = "pre, [data-tool-result], [data-tool-call]";

function isRawPayloadNode(el) {
  if (!el) return false;
  if (String(el.tagName ?? "").toUpperCase() === "PRE") return true;
  if (typeof el.getAttribute === "function") {
    return el.getAttribute("data-tool-result") !== null || el.getAttribute("data-tool-call") !== null;
  }
  return false;
}

function hasOnlyNonCardSiblingPayloads(node, root) {
  if (!node || isRawPayloadNode(node)) return false;
  const tag = String(node.tagName ?? "").toUpperCase();
  const isHeaderLike = tag === "BUTTON" || tag === "SUMMARY" || node.getAttribute?.("role") === "button";
  if (!isHeaderLike) return false;
  const parent = node.parentNode;
  if (!parent || typeof parent.querySelectorAll !== "function") return false;

  const payloadNodes = [];
  const childList = [...(parent.children ?? parent.childNodes ?? [])];
  const idx = childList.indexOf(node);
  if (idx >= 0) {
    for (let i = idx + 1; i < childList.length; i += 1) {
      const sibling = childList[i];
      if (!sibling) continue;
      if (sibling.getAttribute?.("data-t3-card-host") === "true") continue;
      if (isToolToggleElement(sibling)) break;
      if (isRawPayloadNode(sibling)) {
        payloadNodes.push(sibling);
      } else if (typeof sibling.querySelectorAll === "function") {
        for (const inner of sibling.querySelectorAll(RAW_PAYLOAD_SELECTOR)) {
          if (!inner.closest?.("[data-t3-card-host]")) {
            payloadNodes.push(inner);
          }
        }
      }
    }
  }
  if (payloadNodes.length === 0) return false;

  for (const payload of payloadNodes) {
    const pText = extractCleanNodeText(payload);
    if (!pText.trim()) continue;
    const pFiber = extractReactFiberMetadata(payload, root);
    const pExplicitId = extractExplicitIdFromNodeAndAncestors(payload, root) ?? pFiber.id ?? null;
    const pExplicitStatus = payload.getAttribute?.("data-decision")
      ?? pFiber.status
      ?? payload.getAttribute?.("data-status")
      ?? null;
    const pEventType = payload.getAttribute?.("data-event-type")
      ?? payload.getAttribute?.("data-t3-system-event")
      ?? (pFiber.isApproval ? "approval_request" : null);
    const pDetected = detectTranscriptCard(pText, {
      toolName: "",
      explicitId: pExplicitId,
      explicitStatus: pExplicitStatus,
      eventType: pEventType,
    });
    if (pDetected) {
      return false;
    }
  }
  return true;
}

/**
 * Scan a transcript container and attach compact interactive cards for detected
 * Momento questions and approval requests. Idempotent and safe to run repeatedly.
 */
export function enhanceTranscriptContainer(root, {
  doc = globalThis.document, liveState = null, onOpenItem = null, chatKey = null, dirtyRows = null,
} = {}) {
  if (!root || !doc || typeof root.querySelectorAll !== "function") return 0;
  let enhancedCount = 0;

  // React reuses live tool rows. Retire the previous tool's card as soon as
  // the source text, bound payload, or identity changes, including transitions
  // to non-interactive rows.
  for (const host of root.querySelectorAll("[data-t3-card-host]")) {
    const source = cardSources.get(host);
    if (!source) continue;
    const { node, key } = source;
    const rawToggle = host.querySelector?.("[data-t3-card-raw-toggle]");
    let boundPayloadChanged = false;
    if (rawToggle) {
      const targetKeys = rawToggleTargetKeys.get(rawToggle);
      if (targetKeys) {
        for (const [targetNode, savedKey] of targetKeys.entries()) {
          if (targetNode === node) continue;
          if (!root.contains(targetNode)) {
            if (hasConnectedSameKeyReplacement(host, node, targetNode, savedKey, root)) {
              targetKeys.delete(targetNode);
              continue;
            }
            boundPayloadChanged = true;
            break;
          }
          if (getCardSourceKeyFromNode(targetNode, root) !== savedKey) {
            boundPayloadChanged = true;
            break;
          }
        }
      }
    }
    if (!boundPayloadChanged && root.contains(node) && getCardSourceKeyFromNode(node, root) === key) continue;
    const restoreRawNode = (target) => {
      if (!target) return;
      if (target.getAttribute?.("data-t3-card-raw-hidden") !== null) {
        target.removeAttribute?.("data-t3-card-raw-hidden");
        const prior = rawNodePriorHidden.get(target);
        if (prior) {
          target.hidden = prior.hidden;
          if (prior.hasAttr) {
            target.setAttribute?.("hidden", prior.attrValue ?? "");
          } else {
            target.removeAttribute?.("hidden");
          }
          rawNodePriorHidden.delete(target);
        } else {
          target.hidden = false;
          target.removeAttribute?.("hidden");
        }
      }
      target.removeAttribute?.("data-t3-card-enhanced");
    };
    restoreRawNode(node);
    if (rawToggle) {
      const boundTargets = rawToggleTargets.get(rawToggle);
      const targetList = boundTargets instanceof Set ? [...boundTargets] : (boundTargets ? [boundTargets] : []);
      for (const targetNode of targetList) {
        restoreRawNode(targetNode);
      }
      rawToggleTargets.delete(rawToggle);
      rawToggleTargetKeys.delete(rawToggle);
    }
    cardSources.delete(host);
    if (sourceNodeCardEls.get(node) === host.querySelector?.("[data-t3-transcript-card]")) {
      sourceNodeCardEls.delete(node);
    }
    host.remove();
    // A retired source may release a raw payload in a different scope.
    dirtyRows = null;
  }

  // Refresh status badges (and backfill exact IDs from liveState when uniquely matched by kind)
  // on already-rendered cards.
  const existingCards = [...root.querySelectorAll("[data-t3-transcript-card]")];
  const cardsById = new Map();
  for (const cardEl of existingCards) {
    const kind = cardEl.getAttribute?.("data-t3-transcript-card") === "approval" ? "approval" : "question";
    let id = cardEl.getAttribute?.("data-t3-card-id") || null;
    let entryKey = cardEl.getAttribute?.("data-t3-card-entry-key") || null;
    const currentStatus = cardEl.getAttribute?.("data-t3-card-status") || "Open";
    if (!id && liveState) {
      const titleText = cardEl.querySelector?.(".t3-transcript-card-title")?.textContent ?? "";
      const rawTitle = titleText.replace(/^(?:Momento question|Approval requested)\s*:\s*/i, "").trim();
      const resolved = resolveCardIdentityFromLiveState({ kind, id: null, entryKey: null, title: rawTitle, status: currentStatus }, liveState);
      if (resolved.id) {
        id = resolved.id;
        entryKey = resolved.entryKey ?? entryKey;
        enrichExistingRowCard(cardEl, resolved);
      }
    }
    if (id) {
      if (!cardsById.has(id)) cardsById.set(id, []);
      cardsById.get(id).push(cardEl);
    }
    const nextStatus = resolveCardStatus({ kind, id, entryKey, status: currentStatus }, liveState);
    if (nextStatus !== currentStatus) {
      updateTranscriptCardStatus(cardEl, nextStatus);
    }
  }

  // Keep the pane-wide card index for terminal events that close an earlier
  // request. Only walk candidate Fibers in rows touched by this frame.
  const candidates = dirtyRows
    ? collectRowCandidates(root, dirtyRows)
    : root.querySelectorAll(CANDIDATE_SELECTOR);
  for (const node of candidates) {
    if (!node || node.getAttribute?.("data-t3-card-enhanced") === "true") continue;
    if (node.closest?.(".t3-system-event-row") || node.querySelector?.(".t3-system-event-row")) continue;
    if (hasEnhancedAncestor(node, root)) continue;
    if (
      node.closest?.("[data-t3-transcript-card]")
      || node.closest?.("[data-t3-card-host]")
      || node.closest?.("[data-t3-native-bottom-pill]")
      || node.closest?.("[data-sidebar-row]")
    ) {
      continue;
    }
    if (node.querySelector?.("[data-t3-transcript-card]")) continue;
    const nodeTag = String(node.tagName ?? "").toUpperCase();
    // Skip interactive toggles inside system-event rows (the system-event row itself is the candidate).
    if (
      (nodeTag === "BUTTON" || node.getAttribute?.("role") === "button")
      && node.closest?.("[data-t3-system-event]")
    ) {
      continue;
    }
    // If a tool wrapper (e.g. `[data-tool-row]`, `[data-tool-call]`) already contains
    // a specific collapsible toggle or raw JSON node, let the inner node handle mounting
    // so we never mount a duplicate card for both the wrapper and its inner <pre>/toggle.
    if (
      (
        node.getAttribute?.("data-tool-row") !== null
        || node.getAttribute?.("data-tool-call") !== null
        || node.getAttribute?.("data-tool-result") !== null
        || node.getAttribute?.("data-tool-name") !== null
        || node.getAttribute?.("data-tool-summary") !== null
      )
      && nodeTag !== "PRE"
      && nodeTag !== "BUTTON"
      && node.getAttribute?.("role") !== "button"
      && node.querySelector?.("pre, button[aria-expanded], [role='button'][aria-expanded]")
    ) {
      continue;
    }
    // Skip outer assistant message or timeline row wrappers that already contain specific tool/pre/button nodes.
    if (
      (node.getAttribute?.("data-message-role") === "assistant" || node.getAttribute?.("data-timeline-row-id") !== null)
      && node.querySelector?.("pre, button[aria-expanded], [role='button'][aria-expanded], [data-tool-call], [data-tool-result], [data-tool-name], [data-tool-row], [data-t3-system-event]")
    ) {
      continue;
    }
    // Skip <summary> inside a <details> whose body already has a detectable tool/pre card.
    if (
      nodeTag === "SUMMARY"
      && node.parentNode
      && String(node.parentNode.tagName ?? "").toUpperCase() === "DETAILS"
      && node.parentNode.querySelector?.("[data-t3-transcript-card], pre[data-tool-result], pre[data-tool-call], pre[data-tool-name], [data-tool-result], [data-tool-call]")
    ) {
      continue;
    }

    const hasExplicitAttrs = hasExplicitToolOrSystemAttrs(node);
    // Never scrape ordinary assistant prose, user messages, or steer rows.
    if (!hasExplicitAttrs && isInsideProseOrSteerMessage(node)) {
      continue;
    }

    const fiberMeta = extractReactFiberMetadata(node, root);
    if (fiberMeta.isToolDiscovery) continue;
    const toolName = extractToolNameFromNodeAndAncestors(node, root)
      || fiberMeta.toolName
      || "";
    const explicitId = extractExplicitIdFromNodeAndAncestors(node, root)
      ?? fiberMeta.id
      ?? null;
    const explicitStatus = node.getAttribute?.("data-decision")
      ?? fiberMeta.status
      ?? node.getAttribute?.("data-status")
      ?? null;
    const eventType = node.getAttribute?.("data-event-type")
      ?? node.getAttribute?.("data-t3-system-event")
      ?? (fiberMeta.isApproval ? "approval_request" : null);
    const ariaLabel = node.getAttribute?.("aria-label") ?? "";
    const cleanText = extractCleanNodeText(node);
    const text = ariaLabel && !cleanText.includes(ariaLabel)
      ? `${ariaLabel}\n${cleanText}`.trim()
      : cleanText;

    // For generic collapsible toggles or <summary> without explicit data-tool-* attrs,
    // require a real tool-name prefix or structured React Fiber metadata — never match
    // Steer toggles or prose sentences that happen to mention `agent-resource-broker`.
    if (
      !hasExplicitAttrs
      && (nodeTag === "BUTTON" || node.getAttribute?.("role") === "button" || nodeTag === "SUMMARY")
      && !TOOL_LABEL_PREFIX_RE.test(cleanText)
      && !TOOL_LABEL_PREFIX_RE.test(ariaLabel)
      && !toolName
      && !fiberMeta.id
      && !fiberMeta.isApproval
    ) {
      continue;
    }

    // For generic <pre> blocks without explicit data-tool-* attrs, require structured JSON
    // payload with a real ID, approval metadata, or verified tool name so ordinary code
    // blocks never trigger cards.
    if (!hasExplicitAttrs && nodeTag === "PRE") {
      const preJson = tryExtractTitleFromJson(cleanText);
      const hasVerifiedPreTool = Boolean(
        preJson?.toolName && (QUESTION_TOOL_RE.test(preJson.toolName) || APPROVAL_TOOL_RE.test(preJson.toolName)),
      );
      const hasVerifiedPreId = Boolean(preJson?.id && isVerifiedMomentoOrApprovalId(preJson.id));
      if (!preJson || (!hasVerifiedPreId && !preJson.isApproval && !hasVerifiedPreTool)) {
        continue;
      }
    }

    const nodeChatKey = resolveCardChatKey(node, chatKey);

    const detectedRaw = detectTranscriptCard(text, {
      toolName,
      explicitId,
      explicitStatus,
      eventType,
      chatKey: nodeChatKey,
    });
    if (!detectedRaw) continue;
    if (!detectedRaw.id && hasOnlyNonCardSiblingPayloads(node, root)) continue;
    if (typeof fiberMeta.title === "string" && fiberMeta.title.trim()) detectedRaw.title = truncateText(fiberMeta.title);
    const detected = resolveCardIdentityFromLiveState(detectedRaw, liveState);

    // Reconcile terminal statuses discovered in later transcript events back onto earlier cards.
    if (detected.id && TERMINAL_STATUS_LABELS.has(detected.status)) {
      const priorCards = cardsById.get(detected.id);
      if (priorCards) {
        for (const prior of priorCards) {
          if (prior.getAttribute?.("data-t3-card-status") === "Open") {
            updateTranscriptCardStatus(prior, detected.status);
          }
        }
      }
    }

    detected.status = resolveCardStatus(detected, liveState);
    detected.statusTone = STATUS_TONE_MAP[detected.status] ?? "open";

    // If a collapsed native tool item already mounted its own card and now its expanded
    // raw JSON node appeared (or re-mounted after collapse/re-expand), bind/re-bind the
    // live raw JSON node to that tool item's toggle and enrich its card — never crossing
    // into a sibling tool item in a grouped timeline row.
    const existingRowHost = findMatchingExistingCardHostForRawNode(node, detected, root);
    if (existingRowHost) {
      const existingRowCard = existingRowHost.querySelector?.("[data-t3-transcript-card]") ?? null;
      enrichExistingRowCard(existingRowCard, detected);
      if (existingRowCard && detected.id) {
        if (!cardsById.has(detected.id)) cardsById.set(detected.id, []);
        if (!cardsById.get(detected.id).includes(existingRowCard)) {
          cardsById.get(detected.id).push(existingRowCard);
        }
      }
      const existingToggle = existingRowHost.querySelector?.("[data-t3-card-raw-toggle]") ?? null;
      if (!existingToggle) {
        attachRawJsonToggle(doc, existingRowHost, node, root);
      } else {
        bindRawJsonTarget(existingToggle, node, root);
      }
      node.setAttribute?.("data-t3-card-enhanced", "true");
      enhancedCount += 1;
      continue;
    }

    const cardEl = buildTranscriptCardElement(doc, detected, { onOpenItem, chatKey: nodeChatKey });
    if (!cardEl) continue;

    const host = doc.createElement("div");
    if (typeof root.contains === "function") {
      const sourceKey = computeCardSourceKey(cleanText, ariaLabel, toolName, explicitId, eventType, fiberMeta.title, explicitStatus);
      cardSources.set(host, {
        node,
        key: sourceKey,
      });
      sourceNodeCardEls.set(node, cardEl);
      cardReconcilers.set(cardEl, () => {
        const hostConnected = typeof root.contains === "function" ? root.contains(host) : true;
        const nodeConnected = typeof root.contains === "function" ? root.contains(node) : true;
        const keyChanged = nodeConnected && getCardSourceKeyFromNode(node, root) !== sourceKey;
        if (hostConnected && nodeConnected && !keyChanged) {
          return { handled: false, payload: null };
        }
        enhanceTranscriptContainer(root, { doc, liveState, onOpenItem, chatKey });
        const replacement = sourceNodeCardEls.get(node) ?? null;
        if (replacement && replacement !== cardEl && (typeof root.contains !== "function" || root.contains(replacement))) {
          if (!isCardElementOpenable(replacement)) {
            return { handled: true, payload: null };
          }
          return { handled: true, payload: buildCardPayloadFromElement(replacement, nodeChatKey) };
        }
        return { handled: true, payload: null };
      });
    }
    host.className = "t3-transcript-card-host";
    host.setAttribute("data-t3-card-host", "true");
    if (nodeChatKey) {
      host.setAttribute("data-t3-chat-key", nodeChatKey);
    }
    host.appendChild(cardEl);

    // Hide full raw JSON / tool payload by default with an explicit expandable toggle.
    if (shouldCollapseRawNode(node)) {
      attachRawJsonToggle(doc, host, node, root);
    }

    // If the candidate lives inside a collapsed <details>, mount the card host before
    // the <details> element so the card remains visible while the raw block is collapsed.
    const parent = node.parentNode;
    const isInsideDetails = parent
      && String(parent.tagName ?? "").toUpperCase() === "DETAILS"
      && String(node.tagName ?? "").toUpperCase() !== "SUMMARY"
      && parent.parentNode
      && typeof parent.parentNode.insertBefore === "function";

    if (isInsideDetails) {
      parent.parentNode.insertBefore(host, parent);
      node.setAttribute?.("data-t3-card-enhanced", "true");
      if (detected.id) {
        if (!cardsById.has(detected.id)) cardsById.set(detected.id, []);
        cardsById.get(detected.id).push(cardEl);
      }
      enhancedCount += 1;
    } else if (parent && typeof parent.insertBefore === "function") {
      parent.insertBefore(host, node);
      node.setAttribute?.("data-t3-card-enhanced", "true");
      if (detected.id) {
        if (!cardsById.has(detected.id)) cardsById.set(detected.id, []);
        cardsById.get(detected.id).push(cardEl);
      }
      enhancedCount += 1;
    }
  }

  return enhancedCount;
}

function collectRowCandidates(root, rows) {
  const nodes = new Set();
  for (const row of rows) {
    if (!root.contains(row)) continue;
    if (row.matches?.(CANDIDATE_SELECTOR)) nodes.add(row);
    for (const node of row.querySelectorAll(CANDIDATE_SELECTOR)) nodes.add(node);
  }
  // Rows can be prepended or delivered out of order. Process terminal
  // statuses after the requests they resolve, as in a full pane scan.
  return [...nodes].sort((a, b) => {
    const position = a.compareDocumentPosition?.(b);
    return position & 2 ? 1 : position & 4 ? -1 : 0;
  });
}

const SOURCE_SELECTOR = CANDIDATE_SELECTOR + ", [data-t3-card-enhanced]";

function affectsTranscriptCards(record, target, row) {
  if (target.closest?.("[data-t3-card-host]") || target.closest?.("[data-t3-native-bottom-pill]")
    || target.closest?.("[data-sidebar-row]")) return false;
  if (record.type === "childList" && record.addedNodes.length === 1 && !record.removedNodes.length
    && record.addedNodes[0].matches?.("[data-t3-card-host]")) return false;
  if (target.matches?.(SOURCE_SELECTOR) || target.closest?.(SOURCE_SELECTOR)) return true;
  // React can replace a sibling label while reusing a tool button whose
  // parent Fiber now holds a different tool call. Check the enclosing row
  // for a source, keeping ordinary streaming rows out of the frame queue.
  if (row?.querySelector?.(SOURCE_SELECTOR)) return true;
  if (record.type === "attributes") {
    // Identity can live on a wrapper. A removed tool attribute can also
    // leave the source matching only our enhancement marker.
    return Boolean(target.querySelector?.(SOURCE_SELECTOR));
  }
  if (record.type === "characterData") return false;
  for (const list of [record.addedNodes, record.removedNodes]) {
    for (const node of list) {
      if (!node.matches || node.matches("[data-t3-card-host]")) continue;
      if (node.matches(SOURCE_SELECTOR) || node.querySelector(SOURCE_SELECTOR)) return true;
    }
  }
  return false;
}

/**
 * Observe a transcript container for newly hydrated tool/message rows and enhance them.
 */
export function startTranscriptCardObserver({
  root,
  doc = globalThis.document,
  getLiveState = () => null,
  onOpenItem = null,
  chatKey = null,
  MutationObserverImpl = globalThis.MutationObserver,
} = {}) {
  if (!root || !doc) return () => {};

  const runScan = () => {
    enhanceTranscriptContainer(root, { doc, liveState: getLiveState(), onOpenItem, chatKey });
  };

  runScan();

  const unsubLive = subscribeTranscriptCardsLiveState((changedChatKey) => {
    if (!changedChatKey || !chatKey || changedChatKey === chatKey) runScan();
  });

  const interactionEvents = ["pointerdown", "focusin", "click"];
  const onInteraction = (event) => {
    const targetCard = typeof event?.target?.closest === "function"
      ? event.target.closest("[data-t3-transcript-card]")
      : null;
    // Never detach/replace an active card button during pointerdown, focusin, or
    // capture-phase click; doing so drops the first pointer click and keyboard focus.
    // The card's own handleClick runs cardReconcilers.get(button)() synchronously.
    if (targetCard && cardReconcilers.has(targetCard)) {
      return;
    }
    runScan();
  };
  const hasRootEvents = typeof root.addEventListener === "function";
  if (hasRootEvents) {
    for (const type of interactionEvents) {
      root.addEventListener(type, onInteraction, true);
    }
  }
  const removeRootListeners = () => {
    if (!hasRootEvents || typeof root.removeEventListener !== "function") return;
    for (const type of interactionEvents) {
      root.removeEventListener(type, onInteraction, true);
    }
  };

  if (typeof MutationObserverImpl !== "function") {
    return () => {
      unsubLive();
      removeRootListeners();
    };
  }

  const win = doc.defaultView ?? globalThis;
  const dirtyRows = new Set();
  let fullScan = false;
  let disposed = false;
  let scheduled = false;
  let frame = null;
  const flush = () => {
    frame = null;
    scheduled = false;
    if (disposed) return;
    const rows = fullScan ? null : new Set(dirtyRows);
    dirtyRows.clear();
    fullScan = false;
    enhanceTranscriptContainer(root, { doc, liveState: getLiveState(), onOpenItem, chatKey, dirtyRows: rows });
  };
  const observer = new MutationObserverImpl((records) => {
    if (disposed || fullScan) return;
    for (const record of records) {
      const target = record.type === "characterData" ? record.target.parentNode : record.target;
      if (!target) continue;
      const row = target.closest?.("[data-timeline-row-id]");
      if (dirtyRows.has(row) || !affectsTranscriptCards(record, target, row)) continue;
      // Ungrouped headers and raw payloads can be siblings. Keep the
      // existing full reconciliation when there is no safe row boundary.
      if (!row && record.type === "childList" && !record.removedNodes.length
        && Array.from(record.addedNodes).every(node => node.matches?.("[data-timeline-row-id]"))) {
        for (const added of record.addedNodes) dirtyRows.add(added);
        continue;
      }
      if (!row || !root.contains(row)) {
        dirtyRows.clear();
        fullScan = true;
        break;
      }
      dirtyRows.add(row);
    }
    if (scheduled || (!fullScan && !dirtyRows.size)) return;
    scheduled = true;
    if (typeof win.requestAnimationFrame === "function") frame = win.requestAnimationFrame(flush);
    else queueMicrotask(flush);
  });
  observer.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      "data-tool-name",
      "data-tool-title",
      "data-question-id",
      "data-approval-id",
      "data-request-id",
      "data-card-id",
      "data-item-id",
      "data-tool-call-id",
      "data-id",
      "data-event-type",
      "data-t3-system-event",
      "data-decision",
      "data-status",
      "aria-label",
      "data-tool-call",
      "data-tool-result",
      "data-tool-row",
      "data-tool-summary",
      "data-message-role",
      "data-timeline-row-id",
      "aria-expanded",
    ],
  });

  return () => {
    disposed = true;
    if (frame !== null) win.cancelAnimationFrame?.(frame);
    dirtyRows.clear();
    unsubLive();
    removeRootListeners();
    observer.disconnect();
  };
}
