// Frozen compatibility path for historical rows without UI envelopes.
import { summariseAnswers, truncateInline } from "../event-answers.mjs";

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
export function parseLegacyEvent(text, options = {}) {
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
