// Shared stop-hook blocked event contract for Desktop, Web and Android.
// Zero dependencies so mobile/shared.json can copy this byte-for-byte.

export const STOP_HOOK_EVENT_KIND = "stop_hook.blocked";
export const STOP_HOOK_SCHEMA = "t3.event.v1";

const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const KNOWN_SEVERITIES = new Set(["block", "error", "warning", "warn"]);

export const STOP_HOOK_COPY = Object.freeze({
  "en-GB": Object.freeze({
    label: "Stop hook blocked",
    showReason: "Show reason",
    hideReason: "Hide reason",
    gateLabel: "Gate",
    severityLabel: "Severity",
    runLabel: "Run",
    timeLabel: "Time",
    noReason: "No reason provided.",
    severity: Object.freeze({
      block: "Block",
      error: "Error",
      warning: "Warning",
      warn: "Warning",
    }),
  }),
  th: Object.freeze({
    label: "Stop hook บล็อก",
    showReason: "แสดงเหตุผล",
    hideReason: "ซ่อนเหตุผล",
    gateLabel: "เกต",
    severityLabel: "ระดับความรุนแรง",
    runLabel: "รอบการทำงาน",
    timeLabel: "เวลา",
    noReason: "ไม่ได้ระบุเหตุผล",
    severity: Object.freeze({
      block: "บล็อก",
      error: "ข้อผิดพลาด",
      warning: "คำเตือน",
      warn: "คำเตือน",
    }),
  }),
});

export function resolveStopHookLocale(rawLocale) {
  const candidate = typeof rawLocale === "string" && rawLocale.trim()
    ? rawLocale
    : (typeof globalThis.document?.documentElement?.lang === "string" && globalThis.document.documentElement.lang.trim()
      ? globalThis.document.documentElement.lang
      : (typeof globalThis.navigator?.language === "string" ? globalThis.navigator.language : "en-GB"));
  const normalized = candidate.trim().toLowerCase();
  if (normalized === "th" || normalized.startsWith("th-")) return "th";
  return "en-GB";
}

export function getStopHookCopy(locale = "en-GB") {
  const resolved = resolveStopHookLocale(locale);
  return STOP_HOOK_COPY[resolved] ?? STOP_HOOK_COPY["en-GB"];
}

function ownValue(object, key) {
  if (!object || typeof object !== "object" || FORBIDDEN_KEYS.has(key)) return undefined;
  return Object.getOwnPropertyDescriptor(object, key)?.value;
}

function isPlainRecord(value) {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function hasControlChars(text) {
  for (const char of text) {
    if (char < " " && char !== "\n" && char !== "\r" && char !== "\t") return true;
  }
  return false;
}

function readOptionalString(sources, keys) {
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    for (const key of keys) {
      const val = ownValue(source, key);
      if (typeof val === "string") {
        const trimmed = val.trim();
        if (trimmed && !hasControlChars(trimmed)) return trimmed;
      }
    }
  }
  return "";
}

/**
 * Return true when an object matches either:
 * - t3.event.v1 with kind === "stop_hook.blocked"
 * - t3.event.v1 with kind === "system.event" and eventType/payload.eventType/fields.eventType === "stop_hook.blocked"
 */
export function isStopHookEvent(value) {
  if (!isPlainRecord(value)) return false;
  if (ownValue(value, "schema") !== STOP_HOOK_SCHEMA) return false;
  const kind = ownValue(value, "kind");
  if (kind === STOP_HOOK_EVENT_KIND) return true;
  if (kind !== "system.event") return false;
  if (ownValue(value, "eventType") === STOP_HOOK_EVENT_KIND) return true;
  if (ownValue(ownValue(value, "payload"), "eventType") === STOP_HOOK_EVENT_KIND) return true;
  if (ownValue(ownValue(value, "fields"), "eventType") === STOP_HOOK_EVENT_KIND) return true;
  return false;
}

/**
 * Defensively normalise stop_hook.blocked metadata across envelope, payload, and fields.
 */
export function normalizeStopHookEvent(envelope) {
  const payload = isPlainRecord(ownValue(envelope, "payload")) ? ownValue(envelope, "payload") : null;
  const fields = isPlainRecord(ownValue(envelope, "fields")) ? ownValue(envelope, "fields") : null;
  const sources = [envelope, payload, fields].filter(Boolean);

  const gateId = readOptionalString(sources, ["gateId", "gate_id"]);
  const rawSeverity = readOptionalString(sources, ["severity"]).toLowerCase();
  const severity = KNOWN_SEVERITIES.has(rawSeverity)
    ? (rawSeverity === "warn" ? "warning" : rawSeverity)
    : (rawSeverity || "block");
  const reason = readOptionalString(sources, ["reason", "summary", "message"]);
  const runId = readOptionalString(sources, ["runId", "run_id"]);
  const createdAt = readOptionalString(sources, ["createdAt", "created_at"]);

  return Object.freeze({
    gateId,
    severity,
    reason,
    runId,
    createdAt,
  });
}

export function formatStopHookLabel(gateId, locale = "en-GB") {
  const copy = getStopHookCopy(locale);
  const cleanGate = typeof gateId === "string" ? gateId.trim() : "";
  return cleanGate ? `${copy.label} · ${cleanGate}` : copy.label;
}

export function formatStopHookSeverity(severity, locale = "en-GB") {
  const copy = getStopHookCopy(locale);
  const key = typeof severity === "string" ? severity.trim().toLowerCase() : "block";
  return Object.hasOwn(copy.severity, key) ? copy.severity[key] : (key || copy.severity.block);
}

/**
 * Parse raw JSON message / turn_item text that directly carries a t3.event.v1
 * stop_hook.blocked envelope. Returns null for ordinary prose or invalid JSON.
 */
export function parseStopHookTextEnvelope(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  if (!trimmed.includes(STOP_HOOK_EVENT_KIND) || !trimmed.includes(STOP_HOOK_SCHEMA)) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return isStopHookEvent(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
