// Compact, muted system/event row renderer for MCP and Momento bridge deliveries.

import { readEventEnvelope, readPartialAnswer, validateEventEnvelope } from "./structured-envelopes.mjs";
import { parseLegacyEvent, parsePartialAnswer, getMessageOriginMeta } from "./legacy/system-event-rows.mjs";
import { answeredEvent, promptLabel, summariseAnswers } from "./event-answers.mjs";
import {
  formatStopHookLabel,
  formatStopHookSeverity,
  getStopHookCopy,
  isStopHookEvent,
  normalizeStopHookEvent,
  parseStopHookTextEnvelope,
  STOP_HOOK_EVENT_KIND,
} from "./stop-hook-event.mjs";

export { getMessageOriginMeta, summariseAnswers };

function eventFromEnvelope(envelope) {
  const rawText = JSON.stringify(envelope, null, 2);
  if (isStopHookEvent(envelope)) {
    const stopHook = normalizeStopHookEvent(envelope);
    return {
      ...envelope,
      kind: STOP_HOOK_EVENT_KIND,
      eventType: STOP_HOOK_EVENT_KIND,
      badge: "Stop hook blocked",
      summary: stopHook.reason || stopHook.gateId || "Stop hook blocked",
      stopHook,
      gateId: stopHook.gateId,
      severity: stopHook.severity,
      reason: stopHook.reason,
      runId: stopHook.runId,
      createdAt: stopHook.createdAt,
      envelope,
      rawText,
    };
  }
  if (envelope.kind !== "momento.question.answered") return { ...envelope, envelope, rawText };
  const answer = answeredEvent({
    prefix: envelope.schema, rawText, fields: envelope.fields, answers: envelope.answers,
  });
  return { ...envelope, ...answer, envelope, title: answer.title || envelope.summary, answersJson: rawText };
}

const KNOWN_STOP_HOOK_TOP_KEYS = new Set([
  "schema",
  "kind",
  "eventType",
  "badge",
  "summary",
  "gateId",
  "gate_id",
  "severity",
  "reason",
  "message",
  "runId",
  "run_id",
  "createdAt",
  "created_at",
  "source",
  "payload",
  "fields",
]);

const KNOWN_STOP_HOOK_NESTED_KEYS = new Set([
  "eventType",
  "gateId",
  "gate_id",
  "severity",
  "reason",
  "summary",
  "message",
  "runId",
  "run_id",
  "createdAt",
  "created_at",
]);

function hasExtraStopHookFields(envelope) {
  if (!envelope || typeof envelope !== "object") return false;
  for (const key of Object.keys(envelope)) {
    if (!KNOWN_STOP_HOOK_TOP_KEYS.has(key)) return true;
  }
  for (const slot of ["payload", "fields"]) {
    const nested = Object.getOwnPropertyDescriptor(envelope, slot)?.value;
    if (!nested || typeof nested !== "object" || Array.isArray(nested)) continue;
    for (const key of Object.keys(nested)) {
      if (!KNOWN_STOP_HOOK_NESTED_KEYS.has(key)) return true;
    }
  }
  return false;
}

function isUserAuthoredWebMessage(options) {
  const { creationSource, createdBy } = getMessageOriginMeta(options?.message, options?.projectedItem);
  return creationSource === "web" || createdBy === "user";
}

// Defer reading message text until we know there is no complete envelope.
function parseDelivery(options, legacyText) {
  const envelope = readEventEnvelope(options);
  if (envelope === undefined) {
    const text = legacyText();
    if (!isUserAuthoredWebMessage(options)) {
      const rawStopHook = parseStopHookTextEnvelope(text);
      if (rawStopHook) {
        const validated = validateEventEnvelope(rawStopHook);
        return validated ? eventFromEnvelope(validated) : null;
      }
    }
    return parseLegacyEvent(text, options);
  }
  if (envelope) return eventFromEnvelope(envelope);
  const partial = readPartialAnswer(options);
  return partial ? parsePartialAnswer(legacyText(), options, partial) : null;
}

export function parseSystemEventMessage(text, options = {}) {
  return parseDelivery(options, () => text);
}

export function isSystemEventMessage(message, projectedItem = null, parsedMessage = null) {
  return parseDelivery({ message, projectedItem }, () =>
    typeof parsedMessage?.text === "string" ? parsedMessage.text : message?.text) !== null;
}

function buildCompactSummaryText(parsed) {
  if (parsed.kind === STOP_HOOK_EVENT_KIND) return parsed.reason || "";
  if (parsed.envelope) return parsed.summary;
  if (parsed.kind === "momento-question-answered") {
    return parsed.title || parsed.questionId || "Momento question";
  }
  return parsed.summary || parsed.eventType || parsed.prefix;
}

function stopHookDetails(parsed, jsx, locale) {
  const { jsx: el, jsxs: group = el } = jsx;
  const copy = getStopHookCopy(locale);
  const stopHook = parsed.stopHook ?? normalizeStopHookEvent(parsed);
  const metaRows = [];
  if (stopHook.gateId) {
    metaRows.push({ key: "gate", label: copy.gateLabel, value: stopHook.gateId });
  }
  metaRows.push({
    key: "severity",
    label: copy.severityLabel,
    value: formatStopHookSeverity(stopHook.severity, locale),
  });
  if (stopHook.runId) {
    metaRows.push({ key: "run", label: copy.runLabel, value: stopHook.runId });
  }
  if (stopHook.createdAt) {
    metaRows.push({ key: "time", label: copy.timeLabel, value: stopHook.createdAt });
  }
  const hasExtras = hasExtraStopHookFields(parsed.envelope ?? parsed);
  const details = [
    el("p", {
      className: "t3-stop-hook-reason",
      children: stopHook.reason || copy.noReason,
    }),
    el("dl", {
      className: "t3-stop-hook-meta",
      children: metaRows.map(({ key, label, value }) => group("div", {
        className: "t3-stop-hook-meta-row",
        children: [
          el("dt", { children: label }),
          el("dd", { children: value }),
        ],
      }, key)),
    }),
  ];
  if (hasExtras && parsed.rawText) {
    details.push(group("details", {
      className: "t3-answered-debug",
      children: [
        el("summary", { children: "Raw JSON" }),
        el("pre", { className: "t3-system-event-raw", children: parsed.rawText }),
      ],
    }));
  }
  return details;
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
  locale = undefined,
}) {
  const [expanded, setExpanded] = React.useState(Boolean(defaultExpanded));
  const jsxFn = jsx.jsx;
  const jsxsFn = jsx.jsxs ?? jsx.jsx;

  const isQuestionAnswered = parsed.kind === "momento-question-answered";
  const isStopHook = parsed.kind === STOP_HOOK_EVENT_KIND;
  const stopHookCopy = isStopHook ? getStopHookCopy(locale) : null;
  const stopHookData = isStopHook ? (parsed.stopHook ?? normalizeStopHookEvent(parsed)) : null;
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
  }) : isStopHook ? jsxsFn("svg", {
    className: "t3-system-event-icon t3-stop-hook-icon",
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "1.5",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    children: [
      jsxFn("path", { d: "M8 1.75l4.75 1.85v3.65c0 3.05-2.05 5.45-4.75 6.9-2.7-1.45-4.75-3.85-4.75-6.9V3.6L8 1.75z" }),
      jsxFn("path", { d: "M8 5.25v3.25" }),
      jsxFn("circle", { cx: "8", cy: "10.75", r: "0.45", fill: "currentColor" }),
    ],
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
      children: isQuestionAnswered
        ? "Answered"
        : isStopHook
          ? formatStopHookLabel(stopHookData.gateId, locale)
          : parsed.badge,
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

  const toggleLabel = isStopHook
    ? (expanded ? stopHookCopy.hideReason : stopHookCopy.showReason)
    : undefined;
  const pillChildren = [
    jsxsFn("button", {
      type: "button",
      className: "t3-system-event-toggle",
      "aria-expanded": expanded,
      ...(toggleLabel ? { "aria-label": `${formatStopHookLabel(stopHookData.gateId, locale)} — ${toggleLabel}`, title: toggleLabel } : {}),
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
          : isStopHook
            ? stopHookDetails(parsed, jsx, locale)
            : jsxFn("pre", { className: "t3-system-event-raw", children: parsed.rawText }),
      }),
    );
  }

  const pillClasses = ["t3-system-event-pill"];
  if (expanded) pillClasses.push("t3-system-event-pill--expanded");
  if (isQuestionAnswered) pillClasses.push("t3-answered");
  if (isStopHook) pillClasses.push("t3-stop-hook");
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
    ...(isStopHook && stopHookData.severity ? { "data-stop-hook-severity": stopHookData.severity } : {}),
    ...(isStopHook && stopHookData.gateId ? { "data-stop-hook-gate": stopHookData.gateId } : {}),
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
  parseMessage = null,
  renderAutomation,
  renderUser,
}) {
  const message = row?.message ?? null;
  const getParsedMessage = () => (parsedMessage ??= parseMessage?.());
  if (hasMessageAttachments(message, row)) {
    if (getParsedMessage()?.attribution === "automation") {
      return renderAutomation();
    }
    return renderUser();
  }
  const parsed = parseDelivery(row ?? {}, () =>
    typeof message?.text === "string" && message.text.trim() ? message.text : getParsedMessage()?.text);

  if (parsed) {
    return jsx.jsx(SystemEventRow, {
      React,
      jsx,
      parsed,
      note,
      state: getSteerState(message, row?.projectedItem ?? null),
    });
  }

  if (getParsedMessage()?.attribution === "automation") {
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
  const parsed = parseDelivery({ message }, () =>
    typeof message?.text === "string" && message.text.trim() ? message.text : previewText);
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
