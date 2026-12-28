// Compact, muted system/event row renderer for MCP and Momento bridge deliveries.

import { readEventEnvelope, readPartialAnswer } from "./structured-envelopes.mjs";
import { parseLegacyEvent, parsePartialAnswer } from "./legacy/system-event-rows.mjs";
import { answeredEvent, promptLabel, summariseAnswers } from "./event-answers.mjs";
import { getInboxCatalogue, subscribeInboxCatalogue } from "./t3-transcript-rail.mjs";
import { normaliseQuestionBlockMetadata, questionBlockLinksJsx } from "./question-block-links.mjs";

export { getMessageOriginMeta } from "./legacy/system-event-rows.mjs";
export { summariseAnswers };

function eventFromEnvelope(envelope) {
  const rawText = JSON.stringify(envelope, null, 2);
  if (envelope.kind !== "momento.question.answered") return { ...envelope, envelope, rawText };
  const answer = answeredEvent({
    prefix: envelope.schema, rawText, fields: envelope.fields, answers: envelope.answers,
  });
  return { ...envelope, ...answer, envelope, title: answer.title || envelope.summary, answersJson: rawText };
}

// Defer reading message text until we know there is no complete envelope.
function parseDelivery(options, legacyText) {
  const envelope = readEventEnvelope(options);
  if (envelope === undefined) return parseLegacyEvent(legacyText(), options);
  if (envelope) return eventFromEnvelope(envelope);
  const partial = readPartialAnswer(options);
  return partial ? { ...parsePartialAnswer(legacyText(), options, partial), questionMetadata: partial } : null;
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
    return parsed.title || parsed.questionId || "Momento question";
  }
  return parsed.summary || parsed.eventType || parsed.prefix;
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
  const catalogue = React.useSyncExternalStore?.(subscribeInboxCatalogue, getInboxCatalogue, getInboxCatalogue);
  const questionLinks = isQuestionAnswered
    ? questionBlockLinksJsx(jsx, normaliseQuestionBlockMetadata(parsed.envelope ?? parsed.questionMetadata, catalogue, {
      displayedQuestionId: parsed.questionId,
    }))
    : null;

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
  if (questionLinks) pillChildren.push(questionLinks);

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
