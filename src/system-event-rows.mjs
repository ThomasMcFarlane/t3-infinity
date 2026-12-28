// Compact, muted system/event row renderer for MCP and Momento bridge deliveries.

import { readEventEnvelope } from "./structured-envelopes.mjs";
import { parseLegacyEvent } from "./legacy/system-event-rows.mjs";
import { summariseAnswers } from "./event-answers.mjs";

export { getMessageOriginMeta } from "./legacy/system-event-rows.mjs";
export { summariseAnswers };

function eventFromEnvelope(envelope) {
  if (!envelope) return null;
  const { kind, fields, answers } = envelope;
  const field = key => typeof fields[key] === "string" ? fields[key] : "";
  return {
    ...envelope,
    envelope,
    kind: kind === "momento.question.answered" ? "momento-question-answered" : kind,
    questionId: field("question_id") || field("id"),
    title: field("title"),
    decision: field("decision"),
    answeredBy: field("answered_by"),
    answerSource: field("answer_source"),
    answerSummary: summariseAnswers(answers),
    rawText: JSON.stringify(envelope, null, 2),
  };
}

// Defer reading message text until we know there is no persisted envelope.
function parseDelivery(options, legacyText) {
  const envelope = readEventEnvelope(options.message, options.projectedItem, options);
  return envelope === undefined ? parseLegacyEvent(legacyText(), options) : eventFromEnvelope(envelope);
}

export function parseSystemEventMessage(text, options = {}) {
  return parseDelivery(options, () => text);
}

export function isSystemEventMessage(message, projectedItem = null, parsedMessage = null) {
  return parseDelivery({ message, projectedItem }, () =>
    typeof parsedMessage?.text === "string" ? parsedMessage.text : message?.text) !== null;
}

function buildCompactSummaryText(parsed) {
  if (parsed.envelope) return parsed.summary;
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
  const parsed = parseDelivery({ message, projectedItem: row?.projectedItem, item: row?.item }, () =>
    typeof message?.text === "string" && message.text.trim() ? message.text : parsedMessage?.text);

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
