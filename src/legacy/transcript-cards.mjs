// Frozen compatibility path for historical rows without UI envelopes.
import {
  STATUS_MAP,
  STATUS_TONE_MAP, TERMINAL_STATUS_LABELS, normaliseStatusLabel, normaliseKeyPart,
  isGroupedListProps, isToolToggleElement, currentFiber,
} from "../transcript-card-common.mjs";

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
const APPROVAL_PAYLOAD_FIELD_RE = /["']?(?:kind|type|category|request_kind|requestKind)["']?\s*[:=]\s*["']?approval["']?|["']?(?:approval_spec|approvalSpec|grant_scope|duration_select|is_approval|isApproval)["']?\s*[:=]/i;
const ANSWERED_EVENT_RE = /(?:^|\n)\s*["']?status["']?\s*[:=]\s*["']?answered["']?(?:\s*[,}]|\s*$)|\bquestion[._-]answered\b/im;
const CANCELLED_EVENT_RE = /\b(?:question[._-](?:cancelled|canceled|dismissed)|approval[._-](?:cancelled|canceled|dismissed))\b/i;
const APPROVED_EVENT_RE = /(?:^|\n|·\s*)\s*(?:approval\s+(?:approved|granted)|approval[._-](?:approved|granted|resolved)|approved(?=\s*(?:·|$|\n|\)|\])))|(?:^|\n)\s*["']?decision["']?\s*[:=]\s*["']?(?:approved|granted)["']?(?:\s*[,}]|\s*$)/im;
const DECLINED_EVENT_RE = /(?:^|\n|·\s*)\s*(?:approval\s+(?:denied|declined|rejected)|approval[._-](?:denied|declined|rejected)|(?:declined|denied|rejected)(?=\s*(?:·|$|\n|\)|\])))|(?:^|\n)\s*["']?decision["']?\s*[:=]\s*["']?(?:denied|declined|rejected)["']?(?:\s*[,}]|\s*$)/im;
const EXPIRED_EVENT_RE = /\b(?:approval\s+(?:expired|timed[_\s-]?out)|approval[._-](?:expired|timed[._-]?out))\b/i;

function truncateText(value, maxLen = MAX_TITLE_LENGTH) {
  const collapsed = String(value ?? "").replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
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
export function detectLegacyCard(rawText, options = {}) {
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
      let fiber = currentFiber(node[key]);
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

export function legacyCardSourceKey(node, root) {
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
    const pDetected = detectLegacyCard(pText, {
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

export function detectLegacyNode(node, root, nodeChatKey) {
  const nodeTag = String(node.tagName ?? "").toUpperCase();
  const hasExplicitAttrs = hasExplicitToolOrSystemAttrs(node);
  // Never scrape ordinary assistant prose, user messages, or steer rows.
  if (!hasExplicitAttrs && isInsideProseOrSteerMessage(node)) {
    return null;
  }

  const fiberMeta = extractReactFiberMetadata(node, root);
  if (fiberMeta.isToolDiscovery) return null;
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
    return null;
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
      return null;
    }
  }

  const detectedRaw = detectLegacyCard(text, {
    toolName,
    explicitId,
    explicitStatus,
    eventType,
    chatKey: nodeChatKey,
  });
  if (!detectedRaw) return null;
  if (!detectedRaw.id && hasOnlyNonCardSiblingPayloads(node, root)) return null;
  if (typeof fiberMeta.title === "string" && fiberMeta.title.trim()) detectedRaw.title = truncateText(fiberMeta.title);
  return {
    card: detectedRaw,
    key: computeCardSourceKey(cleanText, ariaLabel, toolName, explicitId, eventType, fiberMeta.title, explicitStatus),
  };
}
