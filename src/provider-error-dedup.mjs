/**
 * Pure shared helper for extracting real failure reasons on Provider error cards
 * and deduplicating paired `[Turn failed: <reason>]` messages across Desktop,
 * Web, and Android timelines.
 *
 * Referential identity guarantee: when no entry needs enrichment or
 * deduplication, the exact same `entries` array reference is returned.
 */

const GENERIC_PROVIDER_ERROR_MESSAGES = new Set([
  "",
  "provider turn failed",
  "provider turn failed.",
  "turn execution failed",
  "turn execution failed.",
  "provider error",
  "provider error.",
  "unknown error",
  "unknown error.",
]);

const TURN_FAILED_PREFIX_RE = /^\[\s*turn failed\s*:/i;
const TURN_FAILED_BOILERPLATE_RE =
  /\s*this reply was not completed\b[\s\S]*$/i;
const TRAILING_TURN_EXECUTION_RE = /\s*\(turn execution failed\)\s*\.?$/i;

function normalizeForCompare(value) {
  if (typeof value !== "string") return "";
  return value
    .trim()
    .replace(/\s+/g, " ")
    .replace(TRAILING_TURN_EXECUTION_RE, "")
    .replace(/[.!?]+$/, "")
    .toLowerCase();
}

function asNonEmptyString(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : "";
}

/**
 * Return `true` when `message` is empty or a generic fallback placeholder
 * such as `"Provider turn failed."`.
 */
export function isGenericProviderErrorMessage(message) {
  if (typeof message !== "string") return true;
  const normalized = message.trim().replace(/\s+/g, " ").toLowerCase();
  return GENERIC_PROVIDER_ERROR_MESSAGES.has(normalized);
}

/**
 * Parse a message whose ENTIRE content is a `[Turn failed: <reason>]` notice
 * (with optional trailing `"This reply was not completed..."` boilerplate).
 *
 * Returns `{ reason, rawText }` or `null` if the message is not solely a
 * `[Turn failed: ...]` notice (for example, if real assistant prose appears
 * before or after the bracketed notice).
 */
export function parseTurnFailedNotice(text) {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed.endsWith("]")) return null;
  const prefixMatch = TURN_FAILED_PREFIX_RE.exec(trimmed);
  if (!prefixMatch) return null;

  // Track bracket depth from index 0 so we reject messages that have real
  // assistant text after a closing `]`.
  let depth = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0 && i < trimmed.length - 1) {
        return null;
      }
    }
  }
  if (depth !== 0) return null;

  const inner = trimmed.slice(prefixMatch[0].length, -1);
  const withoutBoilerplate = inner.replace(TURN_FAILED_BOILERPLATE_RE, "").trim();
  const reason = withoutBoilerplate.replace(/\s+/g, " ").trim();
  if (!reason) return null;

  return { reason, rawText: trimmed };
}

/**
 * Extract the most specific failure reason string from a provider error turn
 * item (and optional work entry), preferring any non-generic detail over
 * `"Provider turn failed."`.
 */
export function extractProviderErrorReason(item, workEntry = null) {
  const failure = item && typeof item === "object" ? item.failure : null;
  const candidates = [
    failure?.message,
    failure?.detail,
    failure?.reason,
    typeof failure?.cause === "string" ? failure.cause : failure?.cause?.message,
    failure?.raw,
    failure?.error,
    item?.detail,
    item?.reason,
    typeof item?.error === "string" ? item.error : item?.error?.message,
    item?.message,
    workEntry?.detail,
  ];

  let firstNonEmpty = "";
  for (let i = 0; i < candidates.length; i += 1) {
    const text = asNonEmptyString(candidates[i]);
    if (!text) continue;
    if (!firstNonEmpty) firstNonEmpty = text;
    if (!isGenericProviderErrorMessage(text)) {
      return text;
    }
  }

  const code = asNonEmptyString(failure?.code);
  if (code && !isGenericProviderErrorMessage(code)) {
    return firstNonEmpty ? `${firstNonEmpty} (${code})` : code;
  }

  return firstNonEmpty;
}

function hasAttachments(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (Array.isArray(entry.attachments) && entry.attachments.length > 0) return true;
  if (Array.isArray(entry.message?.attachments) && entry.message.attachments.length > 0) {
    return true;
  }
  if (Array.isArray(entry.pendingMessage?.attachments) && entry.pendingMessage.attachments.length > 0) {
    return true;
  }
  if (
    Array.isArray(entry.projectedItem?.item?.attachments) &&
    entry.projectedItem.item.attachments.length > 0
  ) {
    return true;
  }
  return false;
}

function isProtectedUserOrStreamingMessage(entry) {
  const msg = entry?.message;
  if (!msg || typeof msg !== "object") return true;
  if (msg.role === "user") return true;
  if (msg.creationSource === "web") return true;
  if (msg.createdBy === "user") return true;
  if (msg.streaming === true) return true;
  if (hasAttachments(entry)) return true;
  return false;
}

function getEntryRunId(entry) {
  if (!entry || typeof entry !== "object") return null;
  let runId = null;
  if (entry.type === "message" || entry.kind === "message") {
    runId = entry.message?.runId ?? entry.runId ?? null;
  } else if (entry.type === "activity-group") {
    runId = entry.runId ?? entry.activities?.[0]?.runId ?? null;
  } else if (entry.kind === "event") {
    runId = entry.projectedItem?.item?.runId ?? entry.runId ?? null;
  } else if (entry.kind === "work") {
    runId = entry.entry?.runId ?? entry.entry?.structuredPayload?.runId ?? entry.runId ?? null;
  } else {
    runId = entry.runId ?? null;
  }
  return typeof runId === "string" && runId.length > 0 ? runId : null;
}

function runIdsCompatible(a, b) {
  const runA = getEntryRunId(a);
  const runB = getEntryRunId(b);
  if (runA !== null && runB !== null) {
    return runA === runB;
  }
  return true;
}

function reasonsMatchOrDuplicate(existing, noticeReason) {
  const normExisting = normalizeForCompare(existing);
  const normNotice = normalizeForCompare(noticeReason);
  if (!normExisting || !normNotice) return false;
  return (
    normExisting === normNotice ||
    normExisting.includes(normNotice) ||
    normNotice.includes(normExisting)
  );
}

function getTurnFailedNotice(entry) {
  if (!entry || typeof entry !== "object") return null;
  if (entry.kind !== "message" && entry.type !== "message") return null;
  if (isProtectedUserOrStreamingMessage(entry)) return null;
  const text = entry.message?.text;
  return parseTurnFailedNotice(text);
}

/**
 * Inspect an entry to determine if it represents a Provider error card.
 * Supports both Desktop/Web (`kind: "event" | "work"`) and Android
 * (`type: "activity-group"`) feed shapes.
 */
function inspectProviderErrorEntry(entry) {
  if (!entry || typeof entry !== "object") return null;

  // Android ThreadFeedEntry shape: activity-group containing an error activity.
  if (entry.type === "activity-group" && Array.isArray(entry.activities)) {
    const idx = entry.activities.findIndex((activity) => {
      const item = activity?.projectedItem?.item;
      return (
        item?.type === "error" &&
        item?.status === "failed" &&
        item?.failure?.class !== "usage_limit"
      );
    });
    if (idx === -1) return null;
    const activity = entry.activities[idx];
    const item = activity.projectedItem.item;
    const reason = extractProviderErrorReason(item, activity.workEntry);
    return { shape: "android-activity-group", activityIndex: idx, item, workEntry: activity.workEntry ?? null, reason };
  }

  // Desktop/Web shape: event entry with projectedItem.item.type === "error".
  if (entry.kind === "event") {
    const item = entry.projectedItem?.item;
    if (item?.type === "error" && item?.status === "failed" && item?.failure?.class !== "usage_limit") {
      const reason = extractProviderErrorReason(item, null);
      return { shape: "desktop-event", item, workEntry: null, reason };
    }
    return null;
  }

  // Desktop/Web shape: work entry representing an error item.
  if (entry.kind === "work" && entry.entry && typeof entry.entry === "object") {
    const work = entry.entry;
    const payload = work.structuredPayload;
    const isErrorWork =
      payload?.type === "error" && payload?.status === "failed" && payload?.failure?.class !== "usage_limit"
        ? true
        : work.itemType === "error" && payload?.failure?.class !== "usage_limit";
    if (!isErrorWork) return null;
    const reason = extractProviderErrorReason(payload ?? null, work);
    return { shape: "desktop-work", item: payload ?? null, workEntry: work, reason };
  }

  return null;
}

function applyReasonToErrorEntry(entry, info, newReason) {
  const cleanReason = asNonEmptyString(newReason);
  if (!cleanReason) return entry;

  if (info.shape === "android-activity-group") {
    const activity = entry.activities[info.activityIndex];
    const item = activity.projectedItem.item;
    const currentFailureMessage = asNonEmptyString(item.failure?.message);
    const currentWorkDetail = asNonEmptyString(activity.workEntry?.detail);
    if (currentFailureMessage === cleanReason && currentWorkDetail === cleanReason) {
      return entry;
    }
    const nextItem = {
      ...item,
      failure: {
        ...(item.failure && typeof item.failure === "object" ? item.failure : {}),
        message: cleanReason,
      },
    };
    const nextActivity = {
      ...activity,
      projectedItem: {
        ...activity.projectedItem,
        item: nextItem,
      },
      ...(activity.workEntry && typeof activity.workEntry === "object"
        ? { workEntry: { ...activity.workEntry, detail: cleanReason } }
        : {}),
    };
    const nextActivities = entry.activities.slice();
    nextActivities[info.activityIndex] = nextActivity;
    return { ...entry, activities: nextActivities };
  }

  if (info.shape === "desktop-event") {
    const item = entry.projectedItem.item;
    if (asNonEmptyString(item.failure?.message) === cleanReason) {
      return entry;
    }
    return {
      ...entry,
      projectedItem: {
        ...entry.projectedItem,
        item: {
          ...item,
          failure: {
            ...(item.failure && typeof item.failure === "object" ? item.failure : {}),
            message: cleanReason,
          },
        },
      },
    };
  }

  if (info.shape === "desktop-work") {
    const work = entry.entry;
    const payload = work.structuredPayload;
    const currentDetail = asNonEmptyString(work.detail);
    const currentFailureMessage = asNonEmptyString(payload?.failure?.message);
    const needsPayloadUpdate = Boolean(payload && typeof payload === "object" && currentFailureMessage !== cleanReason);
    if (currentDetail === cleanReason && !needsPayloadUpdate) {
      return entry;
    }
    return {
      ...entry,
      entry: {
        ...work,
        detail: cleanReason,
        ...(needsPayloadUpdate
          ? {
              structuredPayload: {
                ...payload,
                failure: {
                  ...(payload.failure && typeof payload.failure === "object" ? payload.failure : {}),
                  message: cleanReason,
                },
              },
            }
          : {}),
      },
    };
  }

  return entry;
}

/**
 * Enrich Provider error cards with the most specific failure reason available
 * and deduplicate paired `[Turn failed: <reason>]` messages adjacent to a
 * matching `Provider error` card.
 *
 * Returns the exact same array reference when no changes are needed.
 */
export function deduplicateProviderErrorEntries(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return entries;
  }

  let replacements = null;
  let removals = null;

  const setReplacement = (index, nextEntry) => {
    if (nextEntry === entries[index]) return;
    if (replacements === null) replacements = new Map();
    replacements.set(index, nextEntry);
  };

  const addRemoval = (index) => {
    if (removals === null) removals = new Set();
    removals.add(index);
  };

  // Pass 1: enrich any Provider error card whose visible message is generic
  // when a more specific detail field exists on the item/workEntry itself.
  const errorInfos = new Array(entries.length);
  for (let i = 0; i < entries.length; i += 1) {
    const info = inspectProviderErrorEntry(entries[i]);
    errorInfos[i] = info;
    if (!info) continue;
    const currentMessage =
      info.shape === "desktop-work"
        ? asNonEmptyString(info.workEntry?.detail) || asNonEmptyString(info.item?.failure?.message)
        : asNonEmptyString(info.item?.failure?.message);
    if (
      info.reason &&
      !isGenericProviderErrorMessage(info.reason) &&
      (isGenericProviderErrorMessage(currentMessage) || !currentMessage)
    ) {
      setReplacement(i, applyReasonToErrorEntry(entries[i], info, info.reason));
    }
  }

  // Pass 2: pair standalone `[Turn failed: <reason>]` messages with an adjacent
  // Provider error card for the same turn/run.
  if (entries.length >= 2) {
    for (let i = 0; i < entries.length; i += 1) {
      if (removals?.has(i)) continue;
      const notice = getTurnFailedNotice(entries[i]);
      if (!notice) continue;

      const neighborIndices = [i + 1, i - 1];
      for (let k = 0; k < neighborIndices.length; k += 1) {
        const j = neighborIndices[k];
        if (j < 0 || j >= entries.length) continue;
        if (removals?.has(j)) continue;
        const info = errorInfos[j];
        if (!info) continue;
        if (!runIdsCompatible(entries[i], entries[j])) continue;

        const targetEntry = replacements?.get(j) ?? entries[j];
        const targetInfo = inspectProviderErrorEntry(targetEntry) ?? info;
        const cardReason = targetInfo.reason;
        const cardIsGeneric = isGenericProviderErrorMessage(cardReason);
        const cardMatches = reasonsMatchOrDuplicate(cardReason, notice.reason);

        if (cardIsGeneric || cardMatches) {
          if (cardIsGeneric && !isGenericProviderErrorMessage(notice.reason)) {
            setReplacement(j, applyReasonToErrorEntry(targetEntry, targetInfo, notice.reason));
          }
          addRemoval(i);
          break;
        }
      }
    }
  }

  if (replacements === null && removals === null) {
    return entries;
  }

  const out = [];
  for (let i = 0; i < entries.length; i += 1) {
    if (removals?.has(i)) continue;
    out.push(replacements?.has(i) ? replacements.get(i) : entries[i]);
  }
  return out;
}
