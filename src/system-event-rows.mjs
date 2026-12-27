// Compact, muted system/event row renderer for MCP and Momento bridge deliveries.

const MOMENTO_BRIDGE_PREFIX = "[momento-bridge]";
const MOMENTO_BRIDGE_COLON_PREFIX = "[momento-bridge:";
const MOMENTO_BRIDGE_BRACKET_RE = /^\[momento-bridge\]/i;
const MOMENTO_BRIDGE_COLON_RE = /^\[momento-bridge:/i;
const MOMENTO_AUTOMATED_DELIVERY_RE = /^\[momento-bridge:\s*automated delivery\b[^\]]*\]/i;
const MOMENTO_KNOWN_ENVELOPE_RE = /^\[momento-bridge:\s*(?:alert|escalation|question|approval|decision|notification|bridge|event|delivery|status|reminder|digest|update|board|task|momento)(?:\s*\]|\s*[:—–|,][^\]]*\])/i;
const MOMENTO_KNOWN_HEADER_WORD_RE = /^(?:automated|alert|escalation|question|approval|decision|notification|bridge|event|delivery|status|reminder|digest|update|board|task|momento)\s*[:—–|]/i;
const T3_RELAY_WRAPPER_RE = /^\[T3 Code:[^\]]*\]\s*/i;
const BARE_EVENT_TYPE_RE = /^[a-z][a-z0-9_-]*\.[a-z][a-z0-9_-]*$/i;
const DOTTED_EVENT_HEADER_RE = /^([a-z][a-z0-9_-]*\.[a-z][a-z0-9_-]*)(?:\s*$|\s*[:—–|])/i;
const KNOWN_BRIDGE_HEADER_KEYS = new Set([
  "action",
  "actor",
  "answer_source",
  "answered_by",
  "answers",
  "approval",
  "approval_id",
  "bridge",
  "decision",
  "delivery",
  "environment",
  "event",
  "from",
  "id",
  "issue",
  "kind",
  "link",
  "priority",
  "project",
  "question",
  "question_id",
  "reason",
  "scope",
  "severity",
  "source",
  "state",
  "status",
  "summary",
  "thread",
  "thread_id",
  "timestamp",
  "title",
  "to",
  "ts",
  "type",
  "url",
]);
const GENERIC_PROSE_HEADER_KEYS = new Set([
  "from",
  "link",
  "reason",
  "summary",
  "title",
  "to",
  "url",
]);
const STRUCTURED_BRIDGE_HEADER_KEYS = new Set(
  [...KNOWN_BRIDGE_HEADER_KEYS].filter((key) => !GENERIC_PROSE_HEADER_KEYS.has(key)),
);
const KNOWN_EVENT_ACTIONS = new Set([
  "acked",
  "acknowledged",
  "added",
  "answered",
  "approved",
  "assigned",
  "blocked",
  "canceled",
  "cancelled",
  "changed",
  "claimed",
  "closed",
  "commented",
  "completed",
  "confirmed",
  "created",
  "deferred",
  "deleted",
  "delivered",
  "denied",
  "dismissed",
  "done",
  "escalated",
  "expired",
  "failed",
  "finished",
  "fired",
  "flagged",
  "granted",
  "ignored",
  "linked",
  "merged",
  "moved",
  "muted",
  "opened",
  "passed",
  "paused",
  "pending",
  "posted",
  "promoted",
  "queued",
  "raised",
  "received",
  "recovered",
  "rejected",
  "removed",
  "reopened",
  "requested",
  "resolved",
  "restarted",
  "resumed",
  "retried",
  "revoked",
  "running",
  "scheduled",
  "sent",
  "skipped",
  "snoozed",
  "started",
  "stopped",
  "submitted",
  "succeeded",
  "synced",
  "triggered",
  "unblocked",
  "updated",
  "verified",
  "warning",
]);
const KNOWN_EVENT_NAMESPACES = new Set([
  "alert",
  "approval",
  "board",
  "bridge",
  "build",
  "ci",
  "decision",
  "delivery",
  "deploy",
  "digest",
  "escalation",
  "event",
  "incident",
  "issue",
  "momento",
  "notification",
  "pr",
  "question",
  "reminder",
  "status",
  "task",
  "update",
]);
const COMMON_DOMAIN_TLDS = new Set([
  "ai",
  "app",
  "arpa",
  "biz",
  "cloud",
  "co",
  "com",
  "dev",
  "edu",
  "gov",
  "info",
  "internal",
  "io",
  "lan",
  "local",
  "me",
  "net",
  "online",
  "org",
  "site",
  "tech",
  "uk",
  "us",
  "xyz",
]);
const URL_SCHEME_KEYS = new Set([
  "about",
  "blob",
  "data",
  "file",
  "ftp",
  "ftps",
  "git",
  "http",
  "https",
  "javascript",
  "mailto",
  "s3",
  "ssh",
  "tel",
  "urn",
  "ws",
  "wss",
]);
const SYSTEM_EVENT_PREFIX = "[system-event]";

const MAX_SUMMARY_LENGTH = 180;
const MAX_ANSWER_DEPTH = 12;
const HEADER_KEY_RE = /^[a-zA-Z0-9_-]+$/;

function normaliseLower(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function isKnownEventAction(action) {
  if (!action) return false;
  if (KNOWN_EVENT_ACTIONS.has(action)) return true;
  return /^[a-z][a-z0-9]*_[a-z0-9_]+$/.test(action);
}

function isDottedEventType(token) {
  if (typeof token !== "string") return false;
  const trimmed = token.trim();
  if (!BARE_EVENT_TYPE_RE.test(trimmed)) return false;
  const parts = trimmed.toLowerCase().split(".");
  if (parts.length !== 2) return false;
  if (COMMON_DOMAIN_TLDS.has(parts[1])) return false;
  return KNOWN_EVENT_NAMESPACES.has(parts[0]) && isKnownEventAction(parts[1]);
}

function extractDottedEventHeader(restHeader) {
  if (typeof restHeader !== "string") return null;
  const match = DOTTED_EVENT_HEADER_RE.exec(restHeader.trim());
  if (!match) return null;
  return isDottedEventType(match[1]) ? match[1] : null;
}

function parseHeaderLine(line) {
  if (typeof line !== "string") return null;
  const colonIdx = line.indexOf(":");
  if (colonIdx <= 0) return null;
  const rawKey = line.slice(0, colonIdx);
  if (!HEADER_KEY_RE.test(rawKey)) return null;
  const key = rawKey.toLowerCase();
  const rawAfterColon = line.slice(colonIdx + 1);
  if (URL_SCHEME_KEYS.has(key) || rawAfterColon.startsWith("//")) return null;
  return {
    key,
    value: rawAfterColon.trim(),
  };
}

function truncateInline(value, maxLen = MAX_SUMMARY_LENGTH) {
  const collapsed = String(value ?? "").replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatAnswerValue(val, depth = 0) {
  if (val === null || val === undefined) return "";
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (depth >= MAX_ANSWER_DEPTH) return "[…]";
  if (Array.isArray(val)) {
    return val.map((item) => formatAnswerValue(item, depth + 1)).filter(Boolean).join(", ");
  }
  if (typeof val === "object") {
    const hasWidgetShape =
      Object.prototype.hasOwnProperty.call(val, "selected_labels") ||
      Object.prototype.hasOwnProperty.call(val, "selected_option_ids") ||
      Object.prototype.hasOwnProperty.call(val, "free_text");
    if (hasWidgetShape) {
      const labels = Array.isArray(val.selected_labels)
        ? val.selected_labels.map((item) => formatAnswerValue(item, depth + 1)).filter(Boolean)
        : [];
      const optionIds = labels.length === 0 && Array.isArray(val.selected_option_ids)
        ? val.selected_option_ids.map((item) => formatAnswerValue(item, depth + 1)).filter(Boolean)
        : [];
      const chosen = labels.length > 0 ? labels : optionIds;
      const freeText = typeof val.free_text === "string" ? val.free_text.trim() : "";
      const parts = [];
      if (chosen.length > 0) parts.push(chosen.join(", "));
      if (freeText) parts.push(freeText);
      return parts.join(" · ");
    }
    try {
      return JSON.stringify(val);
    } catch {
      return "[object]";
    }
  }
  return String(val);
}

/**
 * Summarise parsed JSON or raw answer content into a concise single-line string.
 */
export function summariseAnswers(answers, rawAnswers = "") {
  if (answers !== undefined && answers !== null) {
    if (typeof answers === "string") {
      return truncateInline(answers);
    }
    if (typeof answers === "number" || typeof answers === "boolean") {
      return String(answers);
    }
    if (Array.isArray(answers)) {
      const joined = answers.map((item) => formatAnswerValue(item, 1)).filter(Boolean).join(", ");
      return truncateInline(joined || `${answers.length} items`);
    }
    if (typeof answers === "object") {
      const entries = Object.entries(answers);
      if (entries.length === 0) return "{}";
      const parts = entries.map(([k, v]) => {
        const formatted = formatAnswerValue(v, 1);
        return formatted ? `${k}: ${formatted}` : `${k}: ""`;
      });
      return truncateInline(parts.join(", "));
    }
  }
  return truncateInline(rawAnswers);
}

/**
 * Extract origin metadata safely from either the message or projected timeline item.
 */
export function getMessageOriginMeta(message, projectedItem = null) {
  const item = projectedItem?.item ?? projectedItem ?? null;
  const creationSource = normaliseLower(message?.creationSource ?? item?.creationSource);
  const createdBy = normaliseLower(message?.createdBy ?? item?.createdBy);
  return {
    creationSource: creationSource || null,
    createdBy: createdBy || null,
  };
}

function stripLeadingRelayWrappers(text) {
  let rest = text;
  // Unwrap leading `[T3 Code: ...]` relay envelopes (at most 3) before bridge detection.
  for (let i = 0; i < 3; i += 1) {
    const match = T3_RELAY_WRAPPER_RE.exec(rest);
    if (!match) break;
    rest = rest.slice(match[0].length).replace(/^\s+/, "");
  }
  return rest;
}

function hasLeadingStructuredHeader(bodyLines) {
  let sawAny = false;
  for (let i = 0; i < bodyLines.length; i += 1) {
    const line = bodyLines[i];
    if (line.trim() === "") {
      if (sawAny) break;
      continue;
    }
    const header = parseHeaderLine(line);
    if (!header || !KNOWN_BRIDGE_HEADER_KEYS.has(header.key)) return false;
    sawAny = true;
    if (STRUCTURED_BRIDGE_HEADER_KEYS.has(header.key)) return true;
  }
  return false;
}

/**
 * Parse a user timeline or queued message string as a system/event delivery.
 * `[system-event]` and unrecognized `[momento-bridge: <custom>]` headers require
 * `creationSource === "mcp"`. Known `[momento-bridge]` / `[momento-bridge: ...]`
 * automated bridge envelopes (including alerts, escalations, questions, approvals,
 * and messages wrapped in leading `[T3 Code: ...]` relay lines) are accepted without
 * `creationSource === "mcp"` because queued, optimistic, promoted-steer, and
 * rehydrated deliveries frequently omit MCP origin metadata.
 * Returns null if the message should render as a normal user chat bubble.
 */
export function parseSystemEventMessage(text, options = {}) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  const unwrapped = stripLeadingRelayWrappers(trimmed);
  if (!unwrapped) return null;

  const isMomentoBracket = MOMENTO_BRIDGE_BRACKET_RE.test(unwrapped);
  const isMomentoColon = !isMomentoBracket && MOMENTO_BRIDGE_COLON_RE.test(unwrapped);
  const isMomento = isMomentoBracket || isMomentoColon;
  const isSystem = unwrapped.startsWith(SYSTEM_EVENT_PREFIX);
  if (!isMomento && !isSystem) return null;

  const meta = getMessageOriginMeta(options.message ?? null, options.projectedItem ?? null);
  const lines = unwrapped.split(/\r?\n/);
  const firstLine = lines[0] ?? "";
  const closeBracketIdx = isMomentoColon ? firstLine.indexOf("]") : -1;
  const hasClosedColonBracket = closeBracketIdx > MOMENTO_BRIDGE_COLON_PREFIX.length;
  if (isMomentoColon && !hasClosedColonBracket) return null;

  const isAutomatedDeliveryEnvelope = hasClosedColonBracket && MOMENTO_AUTOMATED_DELIVERY_RE.test(firstLine);
  const isKnownColonEnvelope = hasClosedColonBracket && MOMENTO_KNOWN_ENVELOPE_RE.test(firstLine);

  let prefix = SYSTEM_EVENT_PREFIX;
  let restHeader = "";
  if (isMomentoBracket) {
    prefix = firstLine.slice(0, MOMENTO_BRIDGE_PREFIX.length);
    restHeader = firstLine.slice(prefix.length).trim();
  } else if (isMomentoColon) {
    prefix = firstLine.slice(0, closeBracketIdx + 1);
    restHeader = firstLine.slice(closeBracketIdx + 1).trim();
  } else {
    prefix = SYSTEM_EVENT_PREFIX;
    restHeader = firstLine.slice(prefix.length).trim();
  }

  let bodyLines = lines.slice(1);
  if (isMomento && !restHeader && bodyLines.length > 0) {
    let firstBodyIdx = 0;
    while (firstBodyIdx < bodyLines.length && bodyLines[firstBodyIdx].trim() === "") {
      firstBodyIdx += 1;
    }
    const candidate = (bodyLines[firstBodyIdx] ?? "").trim();
    if (MOMENTO_BRIDGE_BRACKET_RE.test(candidate)) {
      restHeader = candidate.slice(MOMENTO_BRIDGE_PREFIX.length).trim();
      bodyLines = bodyLines.slice(firstBodyIdx + 1);
    } else if (extractDottedEventHeader(candidate) !== null) {
      restHeader = candidate;
      bodyLines = bodyLines.slice(firstBodyIdx + 1);
    }
  }

  const dottedEventType = extractDottedEventHeader(restHeader);
  const eventType = dottedEventType || (restHeader ? restHeader.split(/\s+/, 1)[0] : "");
  const isStructuredMomentoBracket = isMomentoBracket && (
    dottedEventType !== null ||
    MOMENTO_KNOWN_HEADER_WORD_RE.test(restHeader) ||
    (!restHeader && hasLeadingStructuredHeader(bodyLines))
  );
  const allowWithoutMcp = isAutomatedDeliveryEnvelope || isKnownColonEnvelope || isStructuredMomentoBracket;
  if (!allowWithoutMcp && meta.creationSource !== "mcp") {
    return null;
  }

  const fields = {};
  let answersStartIndex = -1;
  let inlineAnswers = "";

  for (let i = 0; i < bodyLines.length; i += 1) {
    const line = bodyLines[i];
    const header = parseHeaderLine(line);
    if (!header) {
      // Stop parsing top-level key: value fields once freeform text starts.
      if (line.trim() !== "") break;
      continue;
    }
    if (header.key === "answers") {
      answersStartIndex = i;
      inlineAnswers = header.value;
      break;
    }
    fields[header.key] = header.value;
  }

  if (isMomento && eventType === "question.answered") {
    const rawAnswersParts = [];
    let hasTrailingSection = false;
    if (inlineAnswers) rawAnswersParts.push(inlineAnswers);
    if (answersStartIndex >= 0 && answersStartIndex + 1 < bodyLines.length) {
      const answerBlockLines = [];
      for (let i = answersStartIndex + 1; i < bodyLines.length; i += 1) {
        const line = bodyLines[i];
        if (answerBlockLines.length > 0 && line.startsWith("attachments:")) {
          hasTrailingSection = true;
          break;
        }
        answerBlockLines.push(line);
      }
      if (answerBlockLines.length > 0) {
        rawAnswersParts.push(answerBlockLines.join("\n"));
      }
    }
    const rawAnswers = rawAnswersParts.join("\n").trim();
    let answers = null;
    let answersJson = null;
    if (rawAnswers) {
      try {
        answers = JSON.parse(rawAnswers);
        answersJson = JSON.stringify(answers, null, 2);
      } catch {
        answers = null;
        answersJson = null;
      }
    }

    const questionId = fields.question_id || fields.id || "";
    const title = fields.title || "";
    const answeredBy = fields.answered_by || "";
    const decision = fields.decision || "";
    const answerSource = fields.answer_source || "";
    const parsedSummary = summariseAnswers(answers, rawAnswers);
    const answerSummary = decision && parsedSummary
      ? truncateInline(`${decision} · ${parsedSummary}`)
      : decision || parsedSummary;

    return {
      kind: "momento-question-answered",
      prefix,
      eventType,
      badge: "Momento",
      questionId,
      title,
      answeredBy,
      decision,
      answerSource,
      hasTrailingSection,
      fields,
      answers,
      answersJson,
      rawAnswers,
      answerSummary,
      rawText: trimmed,
      meta,
    };
  }

  // Generic [momento-bridge] or [system-event] delivery
  const detailLines = bodyLines.filter((line) => line.trim().length > 0);
  const titleCandidate = fields.title || restHeader || (detailLines[0] ?? prefix);
  const summary = truncateInline(titleCandidate);
  const badge = isMomento ? "Momento" : "System";

  return {
    kind: isMomento ? "momento-bridge" : "system-event",
    prefix,
    eventType,
    badge,
    title: fields.title || "",
    fields,
    summary,
    rawText: trimmed,
    meta,
  };
}

/**
 * Convenience predicate for checking whether a timeline message row is a system event.
 */
export function isSystemEventMessage(message, projectedItem = null, parsedMessage = null) {
  const text = typeof parsedMessage?.text === "string"
    ? parsedMessage.text
    : typeof message?.text === "string"
      ? message.text
      : "";
  return parseSystemEventMessage(text, { message, projectedItem }) !== null;
}

function buildCompactSummaryText(parsed) {
  if (parsed.kind === "momento-question-answered") {
    const labelParts = [];
    if (parsed.title) labelParts.push(parsed.title);
    else if (parsed.questionId) labelParts.push(parsed.questionId);
    else labelParts.push("question.answered");
    return labelParts.join(" · ");
  }
  return parsed.summary || parsed.eventType || parsed.prefix;
}

/**
 * Render the compact, muted, expandable system/event row.
 */
export function SystemEventRow({
  React,
  jsx,
  parsed,
  note = null,
  state = null,
  defaultExpanded = false,
}) {
  const [expanded, setExpanded] = React.useState(Boolean(defaultExpanded));
  const jsxFn = jsx.jsx;
  const jsxsFn = jsx.jsxs ?? jsx.jsx;

  const isQuestionAnswered = parsed.kind === "momento-question-answered";
  const primarySummary = buildCompactSummaryText(parsed);
  const secondaryId = isQuestionAnswered && parsed.title && parsed.questionId
    ? parsed.questionId
    : "";
  const answerSummary = isQuestionAnswered ? parsed.answerSummary : "";

  const iconNode = jsxsFn("svg", {
    className: "t3-system-event-icon",
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "1.6",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    children: [
      jsxFn("rect", { x: "2", y: "3", width: "12", height: "10", rx: "2" }),
      jsxFn("path", { d: "M5 6.5h6M5 9.5h4" }),
    ],
  });

  const chevronNode = jsxFn("svg", {
    className: expanded
      ? "t3-system-event-chevron t3-system-event-chevron--expanded"
      : "t3-system-event-chevron",
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "1.8",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    children: jsxFn("path", { d: "M4 6l4 4 4-4" }),
  });

  const stateLabel = state === "queued"
    ? "Queued"
    : state === "steer" || state === "promoted_queued_to_steer"
      ? "Steer"
      : "";

  const headerChildren = [
    iconNode,
    jsxFn("span", {
      className: "t3-system-event-badge",
      children: parsed.badge,
    }),
  ];

  if (stateLabel) {
    headerChildren.push(
      jsxFn("span", {
        className: "t3-system-event-state",
        children: stateLabel,
      }),
    );
  }

  headerChildren.push(
    jsxFn("span", {
      className: "t3-system-event-summary",
      title: primarySummary,
      children: primarySummary,
    }),
  );

  if (secondaryId) {
    headerChildren.push(
      jsxFn("span", {
        className: "t3-system-event-id",
        children: secondaryId,
      }),
    );
  }

  if (answerSummary) {
    headerChildren.push(
      jsxFn("span", {
        className: "t3-system-event-answer",
        title: answerSummary,
        children: answerSummary,
      }),
    );
  }

  headerChildren.push(chevronNode);

  const detailsChildren = [];
  if (isQuestionAnswered) {
    const metaRows = [];
    if (parsed.questionId) metaRows.push(["question_id", parsed.questionId]);
    if (parsed.answeredBy) metaRows.push(["answered_by", parsed.answeredBy]);
    if (parsed.decision) metaRows.push(["decision", parsed.decision]);
    if (parsed.answerSource) metaRows.push(["answer_source", parsed.answerSource]);
    if (parsed.title) metaRows.push(["title", parsed.title]);
    if (metaRows.length > 0) {
      detailsChildren.push(
        jsxsFn("dl", {
          className: "t3-system-event-meta",
          children: metaRows.map(([k, v]) =>
            jsxsFn("div", {
              className: "t3-system-event-meta-row",
              children: [
                jsxFn("dt", { className: "t3-system-event-meta-key", children: k }),
                jsxFn("dd", { className: "t3-system-event-meta-value", children: v }),
              ],
            }, k),
          ),
        }),
      );
    }
    detailsChildren.push(
      jsxFn("pre", {
        className: "t3-system-event-raw",
        children: parsed.hasTrailingSection
          ? parsed.rawText
          : parsed.answersJson || parsed.rawAnswers || parsed.rawText,
      }),
    );
  } else {
    detailsChildren.push(
      jsxFn("pre", {
        className: "t3-system-event-raw",
        children: parsed.rawText,
      }),
    );
  }

  const pillChildren = [
    jsxsFn("button", {
      type: "button",
      className: "t3-system-event-toggle",
      "aria-expanded": expanded,
      "data-scroll-anchor-ignore": true,
      onClick: () => setExpanded((prev) => !prev),
      children: headerChildren,
    }),
  ];

  if (expanded) {
    pillChildren.push(
      jsxsFn("div", {
        className: "t3-system-event-details",
        "data-thread-find-text": "true",
        children: detailsChildren,
      }),
    );
  }

  const children = [
    jsxsFn("div", {
      className: expanded
        ? "t3-system-event-pill t3-system-event-pill--expanded"
        : "t3-system-event-pill",
      children: pillChildren,
    }),
  ];

  if (note) {
    children.push(
      jsxFn("div", {
        className: "t3-system-event-note",
        children: note,
      }),
    );
  }

  return jsxsFn("div", {
    className: "t3-system-event-row",
    "data-t3-system-event": parsed.kind,
    ...(state ? { "data-t3-system-event-state": state } : {}),
    ...(parsed.questionId ? { "data-question-id": parsed.questionId } : {}),
    ...(parsed.decision ? { "data-decision": parsed.decision } : {}),
    "data-user-message-attribution": "system-event",
    children,
  });
}

function getSteerState(message, projectedItem = null) {
  const intent = message?.inputIntent ?? projectedItem?.item?.inputIntent ?? null;
  if (intent === "steer" || intent === "promoted_queued_to_steer") return intent;
  return null;
}

function hasMessageAttachments(message, row = null, thumbnails = null) {
  if (Array.isArray(thumbnails) && thumbnails.length > 0) return true;
  if (Array.isArray(message?.attachments) && message.attachments.length > 0) return true;
  if (Array.isArray(row?.attachments) && row.attachments.length > 0) return true;
  if (Array.isArray(row?.projectedItem?.item?.attachments) && row.projectedItem.item.attachments.length > 0) return true;
  if (Array.isArray(row?.projectedItem?.attachments) && row.projectedItem.attachments.length > 0) return true;
  return false;
}

/**
 * Dispatcher called from ReadOnlyThreadTimeline's user message row component.
 * Normal user and automation messages pass through untouched.
 * Messages with attachments fall back to the upstream renderer so image previews
 * and expand controls are never dropped in timeline, steer, or promoted-steer rows.
 */
export function renderSystemEventOrUserRow({
  React,
  jsx,
  row,
  note = null,
  parsedMessage = null,
  renderAutomation,
  renderUser,
}) {
  const message = row?.message ?? null;
  if (hasMessageAttachments(message, row)) {
    if (parsedMessage?.attribution === "automation") {
      return renderAutomation();
    }
    return renderUser();
  }
  const text = typeof message?.text === "string" && message.text.trim()
    ? message.text
    : typeof parsedMessage?.text === "string"
      ? parsedMessage.text
      : "";
  const parsed = parseSystemEventMessage(text, {
    message,
    projectedItem: row?.projectedItem ?? null,
  });

  if (parsed) {
    return jsx.jsx(SystemEventRow, {
      React,
      jsx,
      parsed,
      note,
      state: getSteerState(message, row?.projectedItem ?? null),
    });
  }

  if (parsedMessage?.attribution === "automation") {
    return renderAutomation();
  }
  return renderUser();
}

/**
 * Dispatcher called from ChatView's queued/optimistic message bubble component.
 * Keeps queued `[momento-bridge]` and `[system-event]` deliveries collapsed in compact
 * pills while preserving queued action controls (Send now, Edit, Cancel, Reorder).
 * Messages with queued attachments fall back to the upstream bubble so previews
 * and image-expand interactions are never dropped.
 */
export function renderQueuedSystemEventOrBubble({
  React,
  jsx,
  message = null,
  previewText = "",
  thumbnails = null,
  isEditing = false,
  renderBubble,
  renderActions = null,
}) {
  if (isEditing || hasMessageAttachments(message, null, thumbnails)) return renderBubble();
  const text = typeof message?.text === "string" && message.text.trim()
    ? message.text
    : typeof previewText === "string"
      ? previewText
      : "";
  const parsed = parseSystemEventMessage(text, { message });
  if (!parsed) return renderBubble();

  const jsxsFn = jsx.jsxs ?? jsx.jsx;
  const children = [
    jsx.jsx(SystemEventRow, {
      React,
      jsx,
      parsed,
      state: "queued",
    }),
  ];
  const actions = renderActions ? renderActions() : null;
  if (actions) children.push(actions);
  return jsxsFn(React.Fragment, { children });
}
