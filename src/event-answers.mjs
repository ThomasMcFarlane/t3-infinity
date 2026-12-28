const MAX_SUMMARY_LENGTH = 180;
const MAX_ANSWER_DEPTH = 12;

export function truncateInline(value, maxLen = MAX_SUMMARY_LENGTH) {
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
