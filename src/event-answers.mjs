const MAX_SUMMARY_LENGTH = 180;
const MAX_ANSWER_DEPTH = 12;

export function truncateInline(value, maxLen = MAX_SUMMARY_LENGTH) {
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

export function answeredEvent({ fields, prefix, rawText, meta, rawAnswers = "", answers, trailingSection = "" }) {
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

export function promptLabel(key) {
  const label = key.replace(/[_-]+/g, " ").trim();
  return label ? label[0].toUpperCase() + label.slice(1) : "Answer";
}
