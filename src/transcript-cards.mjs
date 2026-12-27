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
const QUESTION_TOOL_RE = /\b(?:momento__)?ask_user_question\b/i;
const APPROVAL_TOOL_RE = /\b(?:secret_request|agent[-_]resource(?:\s+raise)?|momento__request_approval|approval_request)\b/i;
const APPROVAL_PHRASE_RE = /\bapproval\s+(?:requested|required|pending|granted|approved|denied|declined|rejected|expired|needed)\b/i;
const TITLE_FIELD_RE = /["']?(?:title|question|summary|prompt|reason|label)["']?\s*[:=]\s*["']([^"'\n]{3,160})["']/i;
const PLAIN_TITLE_LINE_RE = /^(?:title|question|summary|reason|label)\s*:\s*(.{3,160})$/im;
const REQUEST_ID_FIELD_RE = /["']?(?:question_id|questionId|request_id|requestId|approval_id|approvalId)["']?\s*[:=]\s*["']?([A-Za-z0-9_.:-]{3,120})["']?/i;
const DECISION_FIELD_RE = /["']?decision["']?\s*[:=]\s*["']?(approved|granted|denied|declined|rejected|expired|timed_out|timed-out|cancelled|canceled|dismissed)["']?/i;
const STATUS_FIELD_RE = /["']?(?:status|state|decision)["']?\s*[:=]\s*["']?(open|pending|waiting|answered|approved|granted|denied|declined|rejected|expired|timed_out|timed-out|closed|cancelled|canceled|resolved)["']?/i;

const MAX_TITLE_LENGTH = 110;
const DEFAULT_JUMP_TTL_MS = 12_000;
const DEFAULT_JUMP_TIMEOUT_MS = 8_000;
const DEFAULT_HIGHLIGHT_DURATION_MS = 2_400;
const SVG_NS = "http://www.w3.org/2000/svg";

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
const ANSWERED_EVENT_RE = /\b(?:question[._-]answered|status\s*[:=]\s*["']?answered["']?)\b/i;
const CANCELLED_EVENT_RE = /\b(?:question[._-](?:cancelled|canceled|dismissed)|approval[._-](?:cancelled|canceled|dismissed))\b/i;
const APPROVED_EVENT_RE = /\b(?:approval\s+(?:approved|granted)|approval[._-](?:approved|granted|resolved)|decision\s*[:=]\s*["']?(?:approved|granted)["']?|approved(?=\s*(?:·|$|\n|\)|\])))/i;
const DECLINED_EVENT_RE = /\b(?:approval\s+(?:denied|declined|rejected)|approval[._-](?:denied|declined|rejected)|decision\s*[:=]\s*["']?(?:denied|declined|rejected)["']?|(?:declined|denied|rejected)(?=\s*(?:·|$|\n|\)|\])))/i;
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

function tryExtractTitleFromJson(text) {
  const trimmed = text.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start || end - start > 16_000) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const candidate = parsed.title
      ?? parsed.summary
      ?? parsed.question
      ?? parsed.label
      ?? parsed.reason
      ?? (Array.isArray(parsed.prompts) ? parsed.prompts[0]?.question ?? parsed.prompts[0]?.title : null)
      ?? (Array.isArray(parsed.questions) ? parsed.questions[0]?.question ?? parsed.questions[0]?.title : null);
    const id = parsed.question_id
      ?? parsed.questionId
      ?? parsed.request_id
      ?? parsed.requestId
      ?? parsed.approval_id
      ?? parsed.approvalId
      ?? (typeof parsed.id === "string" && (QUESTION_ID_RE.test(parsed.id) || APPROVAL_ID_RE.test(parsed.id)) ? parsed.id : null);
    const status = parsed.decision ?? parsed.status ?? parsed.state ?? null;
    const rawKind = String(
      parsed.kind
      ?? parsed.type
      ?? parsed.category
      ?? parsed.request_kind
      ?? parsed.requestKind
      ?? "",
    ).trim().toLowerCase();
    const isApproval = rawKind === "approval"
      || rawKind === "secret_request"
      || rawKind === "approval_request"
      || parsed.is_approval === true
      || parsed.isApproval === true
      || (parsed.approval != null && typeof parsed.approval === "object")
      || parsed.approval_spec != null
      || parsed.approvalSpec != null
      || parsed.duration_select != null
      || parsed.grant_scope != null
      || (Array.isArray(parsed.prompts) && parsed.prompts.some((p) => {
        const pk = String(p?.kind ?? p?.type ?? "").trim().toLowerCase();
        return pk === "approval" || p?.input_type === "duration_select";
      }))
      || (Array.isArray(parsed.questions) && parsed.questions.some((q) => {
        const qk = String(q?.kind ?? q?.type ?? "").trim().toLowerCase();
        return qk === "approval";
      }));
    return {
      title: typeof candidate === "string" && candidate.trim() ? candidate.trim() : null,
      id: typeof id === "string" && id.trim() ? id.trim() : null,
      status: typeof status === "string" && status.trim() ? status.trim() : null,
      isApproval,
    };
  } catch {
    return null;
  }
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

/**
 * Detect whether a transcript tool block or message describes a Momento question
 * or approval request. Returns a normalized card descriptor or `null`.
 */
export function detectTranscriptCard(rawText, options = {}) {
  if (typeof rawText !== "string") return null;
  const text = rawText.trim();
  if (!text) return null;

  const toolName = typeof options.toolName === "string" ? options.toolName.trim() : "";
  const explicitId = normaliseKeyPart(options.explicitId);
  const explicitStatus = normaliseKeyPart(options.explicitStatus);
  const explicitEventType = normaliseKeyPart(options.eventType);
  const combined = [toolName, explicitEventType, text].filter(Boolean).join("\n");

  const jsonMeta = tryExtractTitleFromJson(text);
  const hasQuestionTool = QUESTION_TOOL_RE.test(combined);
  const questionIdMatch = QUESTION_ID_RE.exec(combined);
  const hasApprovalTool = APPROVAL_TOOL_RE.test(combined);
  const approvalIdMatch = APPROVAL_ID_RE.exec(combined);
  const hasApprovalPhrase = APPROVAL_PHRASE_RE.test(combined);
  const hasApprovalPayload = Boolean(jsonMeta?.isApproval) || APPROVAL_PAYLOAD_FIELD_RE.test(combined);

  // Require an explicit tool name, Momento question/approval ID, approval payload, or clear approval phrase.
  if (!hasQuestionTool && !questionIdMatch && !hasApprovalTool && !approvalIdMatch && !hasApprovalPhrase && !hasApprovalPayload && !explicitId) {
    return null;
  }

  // Classify Momento approvals as "approval" even when their ID starts with `moq-`.
  const hasAnyApprovalSignal = hasApprovalPayload
    || hasApprovalTool
    || Boolean(approvalIdMatch)
    || hasApprovalPhrase
    || APPROVED_EVENT_RE.test(combined)
    || DECLINED_EVENT_RE.test(combined)
    || EXPIRED_EVENT_RE.test(combined);

  const kind = hasAnyApprovalSignal ? "approval" : "question";

  const fieldIdMatch = REQUEST_ID_FIELD_RE.exec(combined);
  const id = explicitId
    ?? jsonMeta?.id
    ?? (kind === "approval" ? (approvalIdMatch?.[1] ?? questionIdMatch?.[1]) : questionIdMatch?.[1])
    ?? fieldIdMatch?.[1]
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

  const decisionFieldMatch = DECISION_FIELD_RE.exec(combined);
  const statusFieldMatch = STATUS_FIELD_RE.exec(combined);
  const statusText = explicitStatus ?? decisionFieldMatch?.[1] ?? jsonMeta?.status ?? (
    APPROVED_EVENT_RE.test(combined)
      ? "approved"
      : DECLINED_EVENT_RE.test(combined)
        ? "declined"
        : EXPIRED_EVENT_RE.test(combined)
          ? "expired"
          : CANCELLED_EVENT_RE.test(combined)
            ? "closed"
            : statusFieldMatch?.[1] ?? (
              ANSWERED_EVENT_RE.test(combined)
                ? "answered"
                : "open"
            )
  );
  const status = normaliseStatusLabel(statusText, "Open");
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
        return normaliseStatusLabel(resolved, card.status);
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

  const handleClick = (event) => {
    event?.stopPropagation?.();
    const resolvedChatKey = resolveCardChatKey(button, initialChatKey);
    const liveKind = button.getAttribute?.("data-t3-transcript-card") === "approval" ? "approval" : kind;
    const liveId = normaliseKeyPart(button.getAttribute?.("data-t3-card-id")) ?? card.id ?? null;
    const liveEntryKey = normaliseKeyPart(button.getAttribute?.("data-t3-card-entry-key")) ?? card.entryKey ?? null;
    const payload = {
      kind: liveKind,
      id: liveId,
      entryKey: liveEntryKey,
      chatKey: resolvedChatKey,
      title: card.title ?? "",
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

/**
 * Update an already-rendered transcript card element's explicit status badge in place.
 */
export function updateTranscriptCardStatus(el, status) {
  if (!el) return;
  const label = normaliseStatusLabel(status, "Open");
  const tone = STATUS_TONE_MAP[label] ?? "open";
  el.setAttribute("data-t3-card-status", label);
  el.setAttribute("data-t3-card-status-tone", tone);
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
}

export function subscribeTranscriptCardsLiveState(listener) {
  if (typeof listener !== "function") return () => {};
  liveStatusListeners.add(listener);
  return () => {
    liveStatusListeners.delete(listener);
  };
}

export function notifyTranscriptCardsLiveStateChanged() {
  for (const listener of liveStatusListeners) {
    try {
      listener();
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

export function highlightAndScrollCard(el, { durationMs = DEFAULT_HIGHLIGHT_DURATION_MS, setTimeoutImpl = globalThis.setTimeout, clearTimeoutImpl = globalThis.clearTimeout } = {}) {
  if (!el) return () => {};
  try {
    if (typeof el.scrollIntoView === "function") {
      // Align near the top (`block: "start"`) so the expanded bottom pill cannot obscure
      // the highlighted card on narrow/mobile viewports (360px+).
      el.scrollIntoView({ behavior: "smooth", block: "start", inline: "nearest" });
    }
  } catch {
    // Ignore scrollIntoView errors in headless/stub DOMs.
  }
  el.setAttribute?.("data-t3-card-highlighted", "true");
  el.classList?.add?.("t3-transcript-card--highlight");
  const timer = typeof setTimeoutImpl === "function"
    ? setTimeoutImpl(() => {
      el.removeAttribute?.("data-t3-card-highlighted");
      el.classList?.remove?.("t3-transcript-card--highlight");
    }, durationMs)
    : null;
  return () => {
    if (timer !== null && typeof clearTimeoutImpl === "function") {
      clearTimeoutImpl(timer);
    }
    el.removeAttribute?.("data-t3-card-highlighted");
    el.classList?.remove?.("t3-transcript-card--highlight");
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
    });
    onFound?.(match);
    return true;
  };

  if (tryMatch()) {
    return cancel;
  }

  if (typeof MutationObserverImpl === "function") {
    observer = new MutationObserverImpl(() => {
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
  "[data-message-role='assistant']",
  "[data-timeline-row-id]",
  "button[aria-expanded]",
  "[role='button'][aria-expanded]",
  "summary",
  "pre",
].join(", ");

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

function bindRawJsonTarget(rawToggle, node) {
  const isExpanded = rawToggle.getAttribute?.("aria-expanded") === "true";
  node.setAttribute?.("data-t3-card-raw-hidden", isExpanded ? "false" : "true");
  node.hidden = !isExpanded;
  rawToggleTargets.set(rawToggle, node);
}

function attachRawJsonToggle(doc, host, node) {
  const rawToggle = doc.createElement("button");
  rawToggle.type = "button";
  rawToggle.className = "t3-transcript-card-raw-toggle";
  rawToggle.setAttribute("data-t3-card-raw-toggle", "true");
  rawToggle.setAttribute("aria-expanded", "false");
  rawToggle.textContent = "Show raw JSON";
  bindRawJsonTarget(rawToggle, node);
  const onToggleRaw = (event) => {
    event?.stopPropagation?.();
    const targetNode = rawToggleTargets.get(rawToggle) ?? node;
    if (!targetNode) return;
    const isHidden = targetNode.getAttribute?.("data-t3-card-raw-hidden") !== "false";
    if (isHidden) {
      targetNode.setAttribute?.("data-t3-card-raw-hidden", "false");
      targetNode.hidden = false;
      rawToggle.setAttribute("aria-expanded", "true");
      rawToggle.textContent = "Hide raw JSON";
    } else {
      targetNode.setAttribute?.("data-t3-card-raw-hidden", "true");
      targetNode.hidden = true;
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
  let cur = node;
  while (cur) {
    if (root && cur === root) return true;
    if (!cur.parentNode) return false;
    cur = cur.parentNode;
  }
  return false;
}

function normaliseMatchTitle(value) {
  if (typeof value !== "string") return "";
  return value
    .replace(/^(?:momento__)?(?:ask_user_question|secret_request|agent[-_]resource(?:\s+raise)?|request_approval|approval_request)\s*[·:–-]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function resolveCardIdentityFromLiveState(card, liveState) {
  if (!card || !liveState || typeof liveState !== "object" || card.id) return card;
  const targetTitle = normaliseMatchTitle(card.title);
  if (!targetTitle || targetTitle === "needs your input" || targetTitle === "pending review") {
    return card;
  }
  const matches = [];
  const { regularQuestions = [], momentoApprovals = [], hostApprovals = [] } = liveState;
  if (Array.isArray(regularQuestions)) {
    for (const q of regularQuestions) {
      if (q?.id && normaliseMatchTitle(q.title) === targetTitle) {
        matches.push({ kind: "question", id: q.id, entryKey: null });
      }
    }
  }
  if (Array.isArray(momentoApprovals)) {
    for (const q of momentoApprovals) {
      if (q?.id && normaliseMatchTitle(q.title) === targetTitle) {
        matches.push({ kind: "approval", id: q.id, entryKey: `momento:${q.id}` });
      }
    }
  }
  if (Array.isArray(hostApprovals)) {
    for (const h of hostApprovals) {
      const hTitle = h?.title ?? h?.summary ?? h?.reason ?? "";
      if (h?.requestId && normaliseMatchTitle(hTitle) === targetTitle) {
        matches.push({ kind: "approval", id: h.requestId, entryKey: `host:${h.requestId}` });
      }
    }
  }
  if (matches.length !== 1) return card;
  const exact = matches[0];
  return {
    ...card,
    kind: exact.kind,
    id: exact.id,
    entryKey: exact.entryKey,
  };
}

function findMatchingExistingCardHostForRawNode(node, detected, root = null) {
  if (!shouldCollapseRawNode(node) || !node) return null;
  const hostMatches = (host) => {
    if (!host || typeof host.querySelector !== "function") return false;
    const card = host.querySelector("[data-t3-transcript-card]");
    if (!card) return false;
    const existingKind = card.getAttribute?.("data-t3-transcript-card") === "approval" ? "approval" : "question";
    if (existingKind !== detected.kind) return false;
    const existingId = normaliseKeyPart(card.getAttribute?.("data-t3-card-id"));
    if (existingId && detected.id && existingId !== detected.id) return false;
    // Never steal a host whose raw JSON toggle is still bound to a different live mounted node.
    const existingToggle = host.querySelector("[data-t3-card-raw-toggle]");
    if (existingToggle) {
      const boundTarget = rawToggleTargets.get(existingToggle);
      if (boundTarget && boundTarget !== node && isNodeConnected(boundTarget, root)) {
        return false;
      }
    }
    return true;
  };

  // 1. Walk backwards from `node` inside its immediate parent to match the closest preceding
  // card host for this tool item (never jumping across to a sibling tool's card host).
  const parent = node.parentNode;
  if (parent) {
    const childList = [...(parent.children ?? parent.childNodes ?? [])];
    const idx = childList.indexOf(node);
    const startIdx = idx > 0 ? idx - 1 : childList.length - 1;
    for (let i = startIdx; i >= 0; i -= 1) {
      const sibling = childList[i];
      if (!sibling || sibling === node) continue;
      if (sibling.getAttribute?.("data-t3-card-host") === "true") {
        return hostMatches(sibling) ? sibling : null;
      }
    }
  }

  // 2. Fallback to the enclosing timeline row ONLY when it represents a single tool item
  // (i.e. at most one card host and no multiple sibling tool items / toggle buttons).
  const enclosingRow = node.closest?.("[data-timeline-row-id]") ?? null;
  if (!enclosingRow || typeof enclosingRow.querySelectorAll !== "function") return null;
  const rowHosts = [...enclosingRow.querySelectorAll("[data-t3-card-host]")];
  if (rowHosts.length !== 1) return null;
  const rowToggleButtons = [...enclosingRow.querySelectorAll("button[aria-expanded], [role='button'][aria-expanded]")].filter(
    (btn) => !btn.closest?.("[data-t3-card-host]"),
  );
  if (rowToggleButtons.length > 1) return null;
  const candidateHost = rowHosts[0];
  return hostMatches(candidateHost) ? candidateHost : null;
}

function enrichExistingRowCard(cardEl, detected) {
  if (!cardEl || !detected) return;
  const existingId = cardEl.getAttribute?.("data-t3-card-id");
  if (!existingId && detected.id) {
    cardEl.setAttribute("data-t3-card-id", detected.id);
    if (typeof cardEl.querySelector === "function" && !cardEl.querySelector(".t3-transcript-card-id")) {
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
  if (!cardEl.getAttribute?.("data-t3-card-entry-key") && detected.entryKey) {
    cardEl.setAttribute("data-t3-card-entry-key", detected.entryKey);
  }
  if (detected.title && typeof cardEl.querySelector === "function") {
    const titleEl = cardEl.querySelector(".t3-transcript-card-title");
    const nextLabel = formatCardLabel(detected);
    if (titleEl && nextLabel && titleEl.textContent !== nextLabel) {
      titleEl.textContent = nextLabel;
      titleEl.setAttribute?.("title", nextLabel);
      const status = cardEl.getAttribute?.("data-t3-card-status") || detected.status || "Open";
      cardEl.setAttribute?.("aria-label", `${nextLabel} (${status})`);
    }
  }
  const currentStatus = cardEl.getAttribute?.("data-t3-card-status") || "Open";
  if (detected.status && detected.status !== currentStatus && (currentStatus === "Open" || TERMINAL_STATUS_LABELS.has(detected.status))) {
    updateTranscriptCardStatus(cardEl, detected.status);
  }
}

/**
 * Scan a transcript container and attach compact interactive cards for detected
 * Momento questions and approval requests. Idempotent and safe to run repeatedly.
 */
export function enhanceTranscriptContainer(root, { doc = globalThis.document, liveState = null, onOpenItem = null, chatKey = null } = {}) {
  if (!root || !doc || typeof root.querySelectorAll !== "function") return 0;
  let enhancedCount = 0;

  // Refresh status badges on already-rendered cards.
  const existingCards = [...root.querySelectorAll("[data-t3-transcript-card]")];
  const cardsById = new Map();
  for (const cardEl of existingCards) {
    const kind = cardEl.getAttribute?.("data-t3-transcript-card") === "approval" ? "approval" : "question";
    const id = cardEl.getAttribute?.("data-t3-card-id") || null;
    const entryKey = cardEl.getAttribute?.("data-t3-card-entry-key") || null;
    const currentStatus = cardEl.getAttribute?.("data-t3-card-status") || "Open";
    if (id) {
      if (!cardsById.has(id)) cardsById.set(id, []);
      cardsById.get(id).push(cardEl);
    }
    const nextStatus = resolveCardStatus({ kind, id, entryKey, status: currentStatus }, liveState);
    if (nextStatus !== currentStatus) {
      updateTranscriptCardStatus(cardEl, nextStatus);
    }
  }

  const candidates = root.querySelectorAll(CANDIDATE_SELECTOR);
  for (const node of candidates) {
    if (!node || node.getAttribute?.("data-t3-card-enhanced") === "true") continue;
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

    const toolName = node.getAttribute?.("data-tool-name")
      ?? node.getAttribute?.("data-tool-title")
      ?? "";
    const explicitId = node.getAttribute?.("data-question-id")
      ?? node.getAttribute?.("data-approval-id")
      ?? node.getAttribute?.("data-request-id")
      ?? node.getAttribute?.("data-card-id")
      ?? null;
    const explicitStatus = node.getAttribute?.("data-decision")
      ?? node.getAttribute?.("data-status")
      ?? null;
    const eventType = node.getAttribute?.("data-event-type")
      ?? node.getAttribute?.("data-t3-system-event")
      ?? null;
    const ariaLabel = node.getAttribute?.("aria-label") ?? "";
    const cleanText = extractCleanNodeText(node);
    const text = ariaLabel && !cleanText.includes(ariaLabel)
      ? `${ariaLabel}\n${cleanText}`.trim()
      : cleanText;
    const nodeChatKey = resolveCardChatKey(node, chatKey);

    const detectedRaw = detectTranscriptCard(text, {
      toolName,
      explicitId,
      explicitStatus,
      eventType,
      chatKey: nodeChatKey,
    });
    if (!detectedRaw) continue;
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
        attachRawJsonToggle(doc, existingRowHost, node);
      } else {
        bindRawJsonTarget(existingToggle, node);
      }
      node.setAttribute?.("data-t3-card-enhanced", "true");
      enhancedCount += 1;
      continue;
    }

    const cardEl = buildTranscriptCardElement(doc, detected, { onOpenItem, chatKey: nodeChatKey });
    if (!cardEl) continue;

    const host = doc.createElement("div");
    host.className = "t3-transcript-card-host";
    host.setAttribute("data-t3-card-host", "true");
    if (nodeChatKey) {
      host.setAttribute("data-t3-chat-key", nodeChatKey);
    }
    host.appendChild(cardEl);

    // Hide full raw JSON / tool payload by default with an explicit expandable toggle.
    if (shouldCollapseRawNode(node)) {
      attachRawJsonToggle(doc, host, node);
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

  const unsubLive = subscribeTranscriptCardsLiveState(runScan);

  if (typeof MutationObserverImpl !== "function") {
    return () => {
      unsubLive();
    };
  }

  let scheduled = false;
  const observer = new MutationObserverImpl(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      runScan();
    });
  });
  observer.observe(root, { childList: true, subtree: true });

  return () => {
    unsubLive();
    observer.disconnect();
  };
}
