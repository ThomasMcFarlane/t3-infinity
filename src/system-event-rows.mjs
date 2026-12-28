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

function answerText(value) {
  if (typeof value === "string") return value.trim();
  return typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}

function answerValue(value, depth = 0) {
  if (Array.isArray(value)) {
    if (depth >= MAX_ANSWER_DEPTH) return { labels: [], text: "[…]" };
    const labels = value.flatMap((item) => {
      const part = answerValue(item, depth + 1);
      return [...part.labels, part.text].filter(Boolean);
    });
    return { labels, text: "" };
  }
  const labels = Array.isArray(value?.selected_labels)
    ? value.selected_labels.map(answerText).filter(Boolean)
    : [];
  const text = answerText(value?.free_text) || answerText(value?.text)
    || answerText(value?.value) || answerText(value);
  return { labels, text };
}

// Only display human-readable answers. Option IDs and unknown object fields
// belong in the disclosure, including when the producer supplies no labels.
function answerRows(answers, rawAnswers) {
  if (answers == null) {
    const plain = rawAnswers.trim();
    return plain && !plain.startsWith("{") && !plain.startsWith("[") ? [{ key: "", labels: [], text: plain }] : [];
  }
  if (typeof answers !== "object" || Array.isArray(answers)
      || Object.hasOwn(answers, "selected_labels") || Object.hasOwn(answers, "selected_option_ids")) {
    return [{ key: "", ...answerValue(answers) }];
  }
  return Object.entries(answers).map(([key, value]) => ({ key, ...answerValue(value) }));
}

function summariseRows(rows) {
  return truncateInline(rows.map(({ key, labels, text }) => {
    const value = [labels.join(", "), text].filter(Boolean).join(" · ");
    return key && value ? `${promptLabel(key)}: ${value}` : value;
  }).filter(Boolean).join(", "));
}

export function summariseAnswers(answers, rawAnswers = "") {
  return summariseRows(answerRows(answers, rawAnswers));
}

function answeredEvent({ fields, prefix, rawText, meta, rawAnswers = "", answers, trailingSection = "" }) {
  let answersJson = null;
  try {
    if (answers === undefined) answers = rawAnswers ? JSON.parse(rawAnswers) : null;
    if (answers !== null || rawAnswers) answersJson = JSON.stringify(answers, null, 2);
  } catch {
    answers = null;
  }
  const rows = answerRows(answers, answersJson ? "" : rawAnswers);
  const decision = answerText(fields.decision);
  return {
    kind: "momento-question-answered",
    prefix,
    eventType: "question.answered",
    badge: "Momento",
    questionId: answerText(fields.question_id ?? fields.questionId ?? fields.id),
    title: answerText(fields.title),
    answeredBy: answerText(fields.answered_by ?? fields.answeredBy),
    decision,
    answerSource: answerText(fields.answer_source),
    hasTrailingSection: Boolean(trailingSection),
    trailingSection,
    fields,
    answers,
    answersJson,
    rawAnswers,
    rows,
    answerSummary: truncateInline([decision, summariseRows(rows)].filter(Boolean).join(" · ")),
    rawText,
    meta,
  };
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
  const { message, projectedItem } = options;
  const envelope = options.envelope ?? message?.envelope
    ?? projectedItem?.item?.envelope ?? projectedItem?.envelope;
  const structuredAnswer = envelope?.schema === "t3.event.v1"
    && (envelope.kind === "momento.question.answered" || envelope.eventType === "question.answered")
    && envelope.answers != null;
  if (structuredAnswer) {
    // During migration a bridge message can carry metadata in the legacy
    // header and a newer answer in its envelope. Prefer the structured value.
    const legacy = parseLegacyEvent(text, options);
    const fields = { ...legacy?.fields, ...envelope, ...envelope.fields };
    fields.title ||= envelope.summary;
    const answers = envelope.answers;
    const encoded = typeof answers === "string" && /^[{\[]/.test(answers.trimStart());
    return answeredEvent({
      fields, prefix: envelope.schema, rawText: typeof text === "string" ? text : "",
      meta: getMessageOriginMeta(message, projectedItem), trailingSection: legacy?.trailingSection,
      ...(encoded ? { rawAnswers: answers } : { answers }),
    });
  }
  return parseLegacyEvent(text, options);
}

function parseLegacyEvent(text, options) {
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
    const lines = answersStartIndex < 0 ? [] : bodyLines.slice(answersStartIndex + 1);
    const end = lines.findIndex((line) => line.startsWith("attachments:"));
    const rawAnswers = [inlineAnswers, ...(end < 0 ? lines : lines.slice(0, end))].join("\n").trim();
    return answeredEvent({
      fields, prefix, rawText: trimmed, meta, rawAnswers,
      trailingSection: end < 0 ? "" : lines.slice(end).join("\n"),
    });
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
    return parsed.title || parsed.questionId || "Momento question";
  }
  return parsed.summary || parsed.eventType || parsed.prefix;
}

function promptLabel(key) {
  const label = key.replace(/[_-]+/g, " ").trim();
  return label ? label[0].toUpperCase() + label.slice(1) : "Answer";
}

function answeredDetails(parsed, jsx) {
  const { jsx: el, jsxs: group = el } = jsx;
  const rows = parsed.decision
    ? [{ key: "Decision", labels: [parsed.decision], text: "" }, ...parsed.rows]
    : parsed.rows;
  const raw = parsed.answersJson ?? parsed.rawAnswers;
  return [
    parsed.title && el("strong", { className: "t3-answered-title", children: parsed.title }),
    rows.length > 0 && el("dl", {
      className: "t3-answered-list",
      children: rows.map(({ key, labels, text }, index) => group("div", {
        className: "t3-answered-row",
        children: [
          el("dt", { children: promptLabel(key) }),
          group("dd", {
            children: [
              labels.map((label, i) => el("span", { className: "t3-answered-label", children: label }, i)),
              text && el("span", { className: "t3-answered-text", children: text }),
              !labels.length && !text && "Answer unavailable",
            ],
          }),
        ],
      }, index)),
    }),
    !rows.length && el("span", { children: "Answer unavailable" }),
    (raw || parsed.trailingSection) && group("details", {
      className: "t3-answered-debug",
      children: [
        el("summary", { children: parsed.answersJson ? "Raw JSON" : "Raw response" }),
        raw && el("pre", { className: "t3-system-event-raw", children: raw }),
        parsed.hasTrailingSection && el("pre", {
          className: "t3-system-event-raw", children: parsed.trailingSection,
        }),
      ],
    }),
  ];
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

  const iconNode = isQuestionAnswered ? jsxFn("span", {
    className: "t3-transcript-card-icon t3-answered-icon",
    "aria-hidden": true,
    children: jsxsFn("svg", {
      className: "t3-transcript-card-icon-svg",
      viewBox: "0 0 20 20", fill: "none", stroke: "currentColor",
      strokeWidth: "1.75", strokeLinecap: "round", strokeLinejoin: "round",
      children: [
        jsxFn("circle", { cx: 10, cy: 10, r: 8 }),
        jsxFn("path", { d: "m6.5 10 2.25 2.25 4.75-4.75" }),
      ],
    }),
  }) : jsxsFn("svg", {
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
      children: isQuestionAnswered ? "Answered" : parsed.badge,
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

  if (isQuestionAnswered && expanded) {
    if (parsed.answeredBy) {
      headerChildren.push(jsxFn("span", { className: "t3-answered-by", children: `by ${parsed.answeredBy}` }));
    }
    if (parsed.questionId) {
      headerChildren.push(jsxFn("code", { className: "t3-answered-id", children: parsed.questionId }));
    }
  } else {
    headerChildren.push(jsxFn("span", {
      className: "t3-system-event-summary", title: primarySummary, children: primarySummary,
    }));
    if (secondaryId) {
      headerChildren.push(jsxFn("span", { className: "t3-system-event-id", children: secondaryId }));
    }
    if (answerSummary) {
      headerChildren.push(jsxFn("span", {
        className: "t3-system-event-answer", title: answerSummary, children: answerSummary,
      }));
    }
  }
  headerChildren.push(chevronNode);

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
        children: isQuestionAnswered
          ? answeredDetails(parsed, jsx)
          : jsxFn("pre", { className: "t3-system-event-raw", children: parsed.rawText }),
      }),
    );
  }

  const pillClasses = ["t3-system-event-pill"];
  if (expanded) pillClasses.push("t3-system-event-pill--expanded");
  if (isQuestionAnswered) pillClasses.push("t3-answered");
  const children = [
    jsxsFn("div", {
      className: pillClasses.join(" "),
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
    envelope: row?.envelope,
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
