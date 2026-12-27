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
const APPROVAL_PHRASE_RE = /\bapproval\s+(?:requested|required|pending|granted|approved|denied|expired|needed)\b/i;
const TITLE_FIELD_RE = /["']?(?:title|question|summary|prompt|reason|label)["']?\s*[:=]\s*["']([^"'\n]{3,160})["']/i;
const PLAIN_TITLE_LINE_RE = /^(?:title|question|summary|reason|label)\s*:\s*(.{3,160})$/im;
const REQUEST_ID_FIELD_RE = /["']?(?:question_id|questionId|request_id|requestId|approval_id|approvalId)["']?\s*[:=]\s*["']?([A-Za-z0-9_.:-]{3,120})["']?/i;
const STATUS_FIELD_RE = /["']?(?:status|state|decision)["']?\s*[:=]\s*["']?(open|pending|waiting|answered|approved|granted|denied|rejected|expired|closed|cancelled|canceled|resolved)["']?/i;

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
  denied: "Denied",
  rejected: "Denied",
  expired: "Expired",
  closed: "Closed",
  cancelled: "Closed",
  canceled: "Closed",
});

const STATUS_TONE_MAP = Object.freeze({
  Open: "open",
  Answered: "done",
  Approved: "done",
  Denied: "denied",
  Expired: "expired",
  Closed: "closed",
});

const openPillListeners = new Set();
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
    const status = parsed.status ?? parsed.state ?? parsed.decision ?? null;
    return {
      title: typeof candidate === "string" && candidate.trim() ? candidate.trim() : null,
      id: typeof id === "string" && id.trim() ? id.trim() : null,
      status: typeof status === "string" && status.trim() ? status.trim() : null,
    };
  } catch {
    return null;
  }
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
  const combined = toolName ? `${toolName}\n${text}` : text;

  const hasQuestionTool = QUESTION_TOOL_RE.test(combined);
  const questionIdMatch = QUESTION_ID_RE.exec(combined);
  const hasApprovalTool = APPROVAL_TOOL_RE.test(combined);
  const approvalIdMatch = APPROVAL_ID_RE.exec(combined);
  const hasApprovalPhrase = APPROVAL_PHRASE_RE.test(combined);

  // Require an explicit tool name, Momento question/approval ID, or clear approval phrase.
  if (!hasQuestionTool && !questionIdMatch && !hasApprovalTool && !approvalIdMatch && !hasApprovalPhrase) {
    return null;
  }

  // Prefer approval classification when explicit approval tool/id is present and no question tool/id.
  let kind;
  if (hasQuestionTool || (questionIdMatch && !hasApprovalTool && !approvalIdMatch)) {
    kind = "question";
  } else {
    kind = "approval";
  }

  const jsonMeta = tryExtractTitleFromJson(text);
  const fieldIdMatch = REQUEST_ID_FIELD_RE.exec(combined);
  const id = jsonMeta?.id
    ?? (kind === "question" ? questionIdMatch?.[1] : approvalIdMatch?.[1])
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

  const statusFieldMatch = STATUS_FIELD_RE.exec(combined);
  const statusText = jsonMeta?.status ?? statusFieldMatch?.[1] ?? (
    /\bquestion\.answered\b/i.test(combined)
      ? "answered"
      : /\bapproval\s+(?:approved|granted)\b/i.test(combined)
        ? "approved"
        : /\bapproval\s+(?:denied|rejected)\b/i.test(combined)
          ? "denied"
          : /\bapproval\s+expired\b/i.test(combined)
            ? "expired"
            : "open"
  );
  const status = normaliseStatusLabel(statusText, "Open");
  const entryKey = kind === "approval" && id
    ? (id.startsWith("host:") || id.startsWith("momento:") ? id : (id.startsWith("moq-") || id.startsWith("moa-") ? `momento:${id}` : `host:${id}`))
    : null;

  return {
    kind,
    id,
    entryKey,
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

  if (card.id && resolvedStatuses) {
    const resolved = resolvedStatuses instanceof Map
      ? resolvedStatuses.get(card.id)
      : resolvedStatuses[card.id];
    if (typeof resolved === "string" && resolved.trim()) {
      return normaliseStatusLabel(resolved, card.status);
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
        return momentoMatch.expired ? "Expired" : "Open";
      }
      const hostMatch = Array.isArray(hostApprovals)
        ? hostApprovals.find((item) => item?.requestId === card.id || `host:${item?.requestId}` === card.entryKey)
        : null;
      if (hostMatch) {
        return hostMatch.expired ? "Expired" : "Open";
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
export function buildTranscriptCardElement(doc, card, { onOpenItem = null } = {}) {
  if (!doc || !card) return null;
  const kind = card.kind === "approval" ? "approval" : "question";
  const status = normaliseStatusLabel(card.status, "Open");
  const statusTone = STATUS_TONE_MAP[status] ?? "open";
  const label = formatCardLabel(card);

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
    const payload = {
      kind,
      id: card.id ?? null,
      entryKey: card.entryKey ?? null,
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
    label: typeof target.label === "string" ? target.label.trim() : null,
    expiresAt: now + ttlMs,
  };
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

export function consumeTranscriptJump(currentTarget = {}, { now = Date.now() } = {}) {
  const current = getPendingTranscriptJump(now);
  if (!current) return null;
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

  if (jumpTarget?.id) {
    const byId = cards.find((el) => el.getAttribute?.("data-t3-card-id") === jumpTarget.id);
    if (byId) return byId;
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
      el.scrollIntoView({ behavior: "smooth", block: "center" });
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
    observer.observe(root, { childList: true, subtree: true });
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
  "[data-t3-system-event]",
  "[data-message-role='tool']",
  "[data-message-role='assistant']",
  "pre",
].join(", ");

/**
 * Scan a transcript container and attach compact interactive cards for detected
 * Momento questions and approval requests. Idempotent and safe to run repeatedly.
 */
export function enhanceTranscriptContainer(root, { doc = globalThis.document, liveState = null, onOpenItem = null } = {}) {
  if (!root || !doc || typeof root.querySelectorAll !== "function") return 0;
  let enhancedCount = 0;

  // Refresh status badges on already-rendered cards.
  const existingCards = root.querySelectorAll("[data-t3-transcript-card]");
  for (const cardEl of existingCards) {
    const kind = cardEl.getAttribute?.("data-t3-transcript-card") === "approval" ? "approval" : "question";
    const id = cardEl.getAttribute?.("data-t3-card-id") || null;
    const entryKey = cardEl.getAttribute?.("data-t3-card-entry-key") || null;
    const currentStatus = cardEl.getAttribute?.("data-t3-card-status") || "Open";
    const nextStatus = resolveCardStatus({ kind, id, entryKey, status: currentStatus }, liveState);
    if (nextStatus !== currentStatus) {
      updateTranscriptCardStatus(cardEl, nextStatus);
    }
  }

  const candidates = root.querySelectorAll(CANDIDATE_SELECTOR);
  for (const node of candidates) {
    if (!node || node.getAttribute?.("data-t3-card-enhanced") === "true") continue;
    if (node.closest?.("[data-t3-transcript-card]") || node.closest?.("[data-t3-card-host]")) continue;
    if (node.querySelector?.("[data-t3-transcript-card]")) continue;

    const toolName = node.getAttribute?.("data-tool-name") ?? "";
    const text = node.textContent ?? "";
    const detected = detectTranscriptCard(text, { toolName });
    if (!detected) continue;

    detected.status = resolveCardStatus(detected, liveState);
    detected.statusTone = STATUS_TONE_MAP[detected.status] ?? "open";

    const cardEl = buildTranscriptCardElement(doc, detected, { onOpenItem });
    if (!cardEl) continue;

    const host = doc.createElement("div");
    host.className = "t3-transcript-card-host";
    host.setAttribute("data-t3-card-host", "true");
    host.appendChild(cardEl);

    if (node.parentNode && typeof node.parentNode.insertBefore === "function") {
      node.parentNode.insertBefore(host, node);
      node.setAttribute?.("data-t3-card-enhanced", "true");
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
  MutationObserverImpl = globalThis.MutationObserver,
} = {}) {
  if (!root || !doc) return () => {};

  const runScan = () => {
    enhanceTranscriptContainer(root, { doc, liveState: getLiveState(), onOpenItem });
  };

  runScan();

  if (typeof MutationObserverImpl !== "function") {
    return () => {};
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
    observer.disconnect();
  };
}
