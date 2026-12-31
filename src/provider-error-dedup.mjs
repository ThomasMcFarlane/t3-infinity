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
const TURN_FAILED_BOILERPLATE_RE = /this reply was not completed\b[\s\S]*$/i;
const TRAILING_TURN_EXECUTION_RE = / ?\(turn execution failed\) ?\.?$/i;
const TRAILING_ERROR_CODE_RE = /\s+\(([a-z0-9_.:/-]+)\)$/i;

const MAX_PROMOTED_REASON_CACHE = 500;
const promotedReasonCache = new Map();

function rememberPromotedReason(key, reason) {
  if (!key || !reason) return;
  if (promotedReasonCache.has(key)) {
    promotedReasonCache.delete(key);
  } else if (promotedReasonCache.size >= MAX_PROMOTED_REASON_CACHE) {
    const oldestKey = promotedReasonCache.keys().next().value;
    if (oldestKey !== undefined) promotedReasonCache.delete(oldestKey);
  }
  promotedReasonCache.set(key, reason);
}

function getPromotedReasonFromCache(key) {
  if (!key) return "";
  return promotedReasonCache.get(key) ?? "";
}

function trimTrailingPunctuation(text) {
  let end = text.length;
  while (end > 0) {
    const ch = text.charCodeAt(end - 1);
    if (ch === 46 || ch === 33 || ch === 63) {
      end -= 1;
    } else {
      break;
    }
  }
  return end === text.length ? text : text.slice(0, end);
}

function normalizeForCompare(value) {
  if (typeof value !== "string") return "";
  const collapsed = value.trim().replace(/\s+/g, " ");
  const withoutTrailing = collapsed.replace(TRAILING_TURN_EXECUTION_RE, "");
  return trimTrailingPunctuation(withoutTrailing).toLowerCase();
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
  if (GENERIC_PROVIDER_ERROR_MESSAGES.has(normalized)) return true;
  const withoutCode = normalized.replace(TRAILING_ERROR_CODE_RE, "");
  return withoutCode !== normalized && GENERIC_PROVIDER_ERROR_MESSAGES.has(withoutCode);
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
  const collapsedInner = inner.replace(/\s+/g, " ").trim();
  const reason = collapsedInner.replace(TURN_FAILED_BOILERPLATE_RE, "").trim();
  if (!reason) return null;

  return { reason, rawText: trimmed };
}

function resolveProviderErrorReasonInfo(item, workEntry = null) {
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

  const code = asNonEmptyString(failure?.code);
  const isGenericWithCode = (text) => {
    if (isGenericProviderErrorMessage(text)) return true;
    if (!code) return false;
    const suffix = ` (${code})`;
    if (text.length <= suffix.length) return false;
    if (!text.toLowerCase().endsWith(suffix.toLowerCase())) return false;
    return isGenericProviderErrorMessage(text.slice(0, -suffix.length));
  };

  let firstNonEmpty = "";
  for (let i = 0; i < candidates.length; i += 1) {
    const text = asNonEmptyString(candidates[i]);
    if (!text) continue;
    if (!firstNonEmpty) firstNonEmpty = text;
    if (!isGenericWithCode(text)) {
      return { reason: text, isGeneric: false };
    }
  }

  if (code && !isGenericProviderErrorMessage(code)) {
    const suffix = `(${code})`;
    const alreadyHasCode =
      firstNonEmpty.length >= suffix.length &&
      firstNonEmpty.toLowerCase().endsWith(suffix.toLowerCase());
    return {
      reason: firstNonEmpty ? (alreadyHasCode ? firstNonEmpty : `${firstNonEmpty} (${code})`) : code,
      isGeneric: true,
    };
  }

  return { reason: firstNonEmpty, isGeneric: true };
}

/**
 * Extract the most specific failure reason string from a provider error turn
 * item (and optional work entry), preferring any non-generic detail over
 * `"Provider turn failed."`.
 */
export function extractProviderErrorReason(item, workEntry = null) {
  return resolveProviderErrorReasonInfo(item, workEntry).reason;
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
    runId =
      entry.entry?.runId ??
      entry.entry?.structuredPayload?.runId ??
      entry.projectedItem?.item?.runId ??
      entry.runId ??
      null;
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

function isNoticeMoreSpecific(existing, noticeReason) {
  const normExisting = normalizeForCompare(existing);
  const normNotice = normalizeForCompare(noticeReason);
  if (!normExisting || !normNotice) return false;
  return normNotice.length > normExisting.length && normNotice.includes(normExisting);
}

function getTurnFailedNotice(entry) {
  if (!entry || typeof entry !== "object") return null;
  if (entry.kind !== "message" && entry.type !== "message") return null;
  if (isProtectedUserOrStreamingMessage(entry)) return null;
  const text = entry.message?.text;
  return parseTurnFailedNotice(text);
}

function isErrorActivity(activity) {
  const item = activity?.projectedItem?.item;
  return (
    item?.type === "error" &&
    item?.status === "failed" &&
    item?.failure?.class !== "usage_limit"
  );
}

function getErrorActivityInfo(entry, activityIndex) {
  const activity = entry.activities[activityIndex];
  const item = activity.projectedItem.item;
  const resolved = resolveProviderErrorReasonInfo(item, activity.workEntry);
  return {
    shape: "android-activity-group",
    activityIndex,
    item,
    workEntry: activity.workEntry ?? null,
    reason: resolved.reason,
    isGeneric: resolved.isGeneric,
    cacheKey: asNonEmptyString(item?.id) || asNonEmptyString(activity.workEntry?.id) || asNonEmptyString(activity?.id) || null,
  };
}

/**
 * Inspect an entry to determine if it represents a Provider error card.
 * Supports both Desktop/Web (`kind: "event" | "work"`) and Android
 * (`type: "activity-group"`) feed shapes.
 */
function inspectProviderErrorEntry(entry) {
  if (!entry || typeof entry !== "object") return null;

  // Android ThreadFeedEntry shape: activity-group containing one or more error activities.
  if (entry.type === "activity-group" && Array.isArray(entry.activities)) {
    const errorActivityIndices = [];
    for (let i = 0; i < entry.activities.length; i += 1) {
      if (isErrorActivity(entry.activities[i])) {
        errorActivityIndices.push(i);
      }
    }
    if (errorActivityIndices.length === 0) return null;
    const primary = getErrorActivityInfo(entry, errorActivityIndices[0]);
    return { ...primary, errorActivityIndices };
  }

  // Desktop/Web shape: event entry with projectedItem.item.type === "error".
  if (entry.kind === "event") {
    const item = entry.projectedItem?.item;
    if (item?.type === "error" && item?.status === "failed" && item?.failure?.class !== "usage_limit") {
      const resolved = resolveProviderErrorReasonInfo(item, null);
      return {
        shape: "desktop-event",
        item,
        workEntry: null,
        reason: resolved.reason,
        isGeneric: resolved.isGeneric,
        cacheKey: asNonEmptyString(item?.id) || asNonEmptyString(entry?.id) || null,
      };
    }
    return null;
  }

  // Desktop/Web shape: work entry representing an error item.
  if (entry.kind === "work" && ((entry.entry && typeof entry.entry === "object") || (entry.projectedItem?.item && typeof entry.projectedItem.item === "object"))) {
    const work = entry.entry && typeof entry.entry === "object" ? entry.entry : null;
    const projectedItem = entry.projectedItem?.item && typeof entry.projectedItem.item === "object" ? entry.projectedItem.item : null;
    const payload = work?.structuredPayload && typeof work.structuredPayload === "object" ? work.structuredPayload : null;
    const isProjectedError =
      projectedItem?.type === "error" &&
      projectedItem?.failure?.class !== "usage_limit" &&
      (projectedItem?.status === undefined || projectedItem?.status === "failed");
    const isPayloadError =
      payload?.type === "error" && payload?.status === "failed" && payload?.failure?.class !== "usage_limit";
    const isWorkTypeError =
      work?.itemType === "error" && payload?.failure?.class !== "usage_limit" && projectedItem?.failure?.class !== "usage_limit";
    if (!isProjectedError && !isPayloadError && !isWorkTypeError) return null;
    const primaryItem = projectedItem ?? payload ?? null;
    const primaryResolved = resolveProviderErrorReasonInfo(primaryItem, work);
    const resolved =
      primaryResolved.isGeneric && projectedItem && payload && projectedItem !== payload
        ? resolveProviderErrorReasonInfo(payload, work)
        : primaryResolved;
    return {
      shape: "desktop-work",
      item: primaryItem,
      projectedItem,
      payload,
      workEntry: work,
      reason: resolved.reason,
      isGeneric: resolved.isGeneric,
      cacheKey:
        asNonEmptyString(projectedItem?.id) ||
        asNonEmptyString(payload?.id) ||
        asNonEmptyString(work?.id) ||
        asNonEmptyString(entry?.id) ||
        null,
    };
  }

  return null;
}

function wrapGetCopyText(target, origFn, previousMessage, cleanReason) {
  return function getPromotedCopyText(...args) {
    const original = origFn.apply(target, args);
    if (typeof original === "string" && original.length > 0) {
      if (previousMessage && original.includes(previousMessage)) {
        return original.replace(previousMessage, () => cleanReason);
      }
      if (isGenericProviderErrorMessage(original)) {
        return cleanReason;
      }
    }
    return cleanReason;
  };
}

function updateErrorObject(obj, cleanReason) {
  if (!obj || typeof obj !== "object") return obj;
  const currentFailureMessage = asNonEmptyString(obj.failure?.message);
  const needsFailureUpdate = currentFailureMessage !== cleanReason;
  const hasDetailString = typeof obj.detail === "string";
  const needsDetailUpdate = hasDetailString && asNonEmptyString(obj.detail) !== cleanReason;
  if (!needsFailureUpdate && !needsDetailUpdate) {
    return obj;
  }
  return {
    ...obj,
    ...(needsDetailUpdate ? { detail: cleanReason } : {}),
    ...(needsFailureUpdate
      ? {
          failure: {
            ...(obj.failure && typeof obj.failure === "object" ? obj.failure : {}),
            message: cleanReason,
          },
        }
      : {}),
  };
}

function applyReasonToErrorEntry(entry, info, newReason) {
  const cleanReason = asNonEmptyString(newReason);
  if (!cleanReason) return entry;

  if (info.shape === "android-activity-group") {
    const activity = entry.activities[info.activityIndex];
    const item = activity.projectedItem.item;
    const currentFailureMessage = asNonEmptyString(item.failure?.message);
    const currentActivityDetail = asNonEmptyString(activity.detail);
    const currentWorkDetail = asNonEmptyString(activity.workEntry?.detail);
    if (
      currentFailureMessage === cleanReason &&
      currentActivityDetail === cleanReason &&
      (!activity.workEntry || currentWorkDetail === cleanReason)
    ) {
      return entry;
    }
    const nextItem = {
      ...item,
      failure: {
        ...(item.failure && typeof item.failure === "object" ? item.failure : {}),
        message: cleanReason,
      },
    };
    const previousMessage = currentActivityDetail || currentFailureMessage || currentWorkDetail;
    const nextActivity = {
      ...activity,
      detail: cleanReason,
      projectedItem: {
        ...activity.projectedItem,
        item: nextItem,
      },
      ...(typeof activity.getCopyText === "function"
        ? {
            getCopyText: wrapGetCopyText(
              activity,
              activity.getCopyText,
              previousMessage,
              cleanReason,
            ),
          }
        : {}),
      ...(activity.workEntry && typeof activity.workEntry === "object"
        ? {
            workEntry: {
              ...activity.workEntry,
              detail: cleanReason,
              ...(typeof activity.workEntry.getCopyText === "function"
                ? {
                    getCopyText: wrapGetCopyText(
                      activity.workEntry,
                      activity.workEntry.getCopyText,
                      currentWorkDetail || previousMessage,
                      cleanReason,
                    ),
                  }
                : {}),
            },
          }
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
    const work = entry.entry && typeof entry.entry === "object" ? entry.entry : null;
    const payload = work?.structuredPayload && typeof work.structuredPayload === "object" ? work.structuredPayload : null;
    const projectedItem = entry.projectedItem?.item && typeof entry.projectedItem.item === "object" ? entry.projectedItem.item : null;

    const currentDetail = work ? asNonEmptyString(work.detail) : "";
    const needsWorkDetailUpdate = Boolean(work && currentDetail !== cleanReason);
    const nextPayload = payload ? updateErrorObject(payload, cleanReason) : null;
    const needsPayloadUpdate = Boolean(payload && nextPayload !== payload);
    const nextWorkToolData =
      work?.toolData && typeof work.toolData === "object"
        ? updateErrorObject(work.toolData, cleanReason)
        : null;
    const needsWorkToolDataUpdate = Boolean(nextWorkToolData && nextWorkToolData !== work.toolData);

    const nextProjectedItem = projectedItem ? updateErrorObject(projectedItem, cleanReason) : null;
    const needsProjectedUpdate = Boolean(projectedItem && nextProjectedItem !== projectedItem);

    const nextEntryToolData =
      entry.toolData && typeof entry.toolData === "object"
        ? updateErrorObject(entry.toolData, cleanReason)
        : null;
    const needsEntryToolDataUpdate = Boolean(nextEntryToolData && nextEntryToolData !== entry.toolData);

    if (
      !needsWorkDetailUpdate &&
      !needsPayloadUpdate &&
      !needsWorkToolDataUpdate &&
      !needsProjectedUpdate &&
      !needsEntryToolDataUpdate
    ) {
      return entry;
    }

    return {
      ...entry,
      ...(needsProjectedUpdate
        ? {
            projectedItem: {
              ...entry.projectedItem,
              item: nextProjectedItem,
            },
          }
        : {}),
      ...(needsEntryToolDataUpdate ? { toolData: nextEntryToolData } : {}),
      ...(work && (needsWorkDetailUpdate || needsPayloadUpdate || needsWorkToolDataUpdate)
        ? {
            entry: {
              ...work,
              ...(needsWorkDetailUpdate ? { detail: cleanReason } : {}),
              ...(needsPayloadUpdate ? { structuredPayload: nextPayload } : {}),
              ...(needsWorkToolDataUpdate ? { toolData: nextWorkToolData } : {}),
            },
          }
        : {}),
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
  // when a more specific detail field exists on the item/workEntry itself or
  // in the bounded promoted-reason cache (survives incremental rebuilds).
  const errorInfos = new Array(entries.length);
  for (let i = 0; i < entries.length; i += 1) {
    const info = inspectProviderErrorEntry(entries[i]);
    errorInfos[i] = info;
    if (!info) continue;

    if (info.shape === "android-activity-group") {
      let currentEntry = entries[i];
      for (let m = 0; m < info.errorActivityIndices.length; m += 1) {
        const actInfo = getErrorActivityInfo(currentEntry, info.errorActivityIndices[m]);
        const currentMessage = asNonEmptyString(actInfo.item?.failure?.message);
        const cachedReason = getPromotedReasonFromCache(actInfo.cacheKey);
        if (
          cachedReason &&
          !isGenericProviderErrorMessage(cachedReason) &&
          (actInfo.isGeneric || isNoticeMoreSpecific(actInfo.reason, cachedReason))
        ) {
          currentEntry = applyReasonToErrorEntry(currentEntry, actInfo, cachedReason);
        } else if (
          actInfo.reason &&
          !actInfo.isGeneric &&
          (isGenericProviderErrorMessage(currentMessage) || !currentMessage)
        ) {
          currentEntry = applyReasonToErrorEntry(currentEntry, actInfo, actInfo.reason);
        }
      }
      setReplacement(i, currentEntry);
      continue;
    }

    const currentMessage =
      info.shape === "desktop-work"
        ? asNonEmptyString(info.projectedItem?.failure?.message) ||
          asNonEmptyString(info.workEntry?.detail) ||
          asNonEmptyString(info.payload?.failure?.message)
        : asNonEmptyString(info.item?.failure?.message);
    const cachedReason = getPromotedReasonFromCache(info.cacheKey);
    if (
      cachedReason &&
      !isGenericProviderErrorMessage(cachedReason) &&
      (info.isGeneric || isNoticeMoreSpecific(info.reason, cachedReason))
    ) {
      setReplacement(i, applyReasonToErrorEntry(entries[i], info, cachedReason));
    } else if (
      info.reason &&
      !info.isGeneric &&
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
        const noticeIsGeneric = isGenericProviderErrorMessage(notice.reason);

        if (info.shape === "android-activity-group") {
          // Pick the error activity closest to the notice:
          // notice after group (j < i) -> search from end; notice before group (j > i) -> search from start.
          const indices = info.errorActivityIndices;
          const searchFromEnd = j < i;
          let matched = false;
          for (let step = 0; step < indices.length; step += 1) {
            const actIdx = searchFromEnd
              ? indices[indices.length - 1 - step]
              : indices[step];
            const actInfo = getErrorActivityInfo(targetEntry, actIdx);
            const cardReason = actInfo.reason;
            const cardIsGeneric = actInfo.isGeneric || isGenericProviderErrorMessage(cardReason);
            const cardMatches = reasonsMatchOrDuplicate(cardReason, notice.reason);
            const noticeMoreSpecific =
              !noticeIsGeneric && isNoticeMoreSpecific(cardReason, notice.reason);

            if (cardIsGeneric || cardMatches) {
              if ((cardIsGeneric || noticeMoreSpecific) && !noticeIsGeneric) {
                rememberPromotedReason(actInfo.cacheKey, notice.reason);
                setReplacement(j, applyReasonToErrorEntry(targetEntry, actInfo, notice.reason));
              }
              addRemoval(i);
              matched = true;
              break;
            }
          }
          if (matched) break;
          continue;
        }

        const targetInfo = inspectProviderErrorEntry(targetEntry) ?? info;
        const cardReason = targetInfo.reason;
        const cardIsGeneric = targetInfo.isGeneric || isGenericProviderErrorMessage(cardReason);
        const cardMatches = reasonsMatchOrDuplicate(cardReason, notice.reason);
        const noticeMoreSpecific =
          !noticeIsGeneric && isNoticeMoreSpecific(cardReason, notice.reason);

        if (cardIsGeneric || cardMatches) {
          if ((cardIsGeneric || noticeMoreSpecific) && !noticeIsGeneric) {
            rememberPromotedReason(targetInfo.cacheKey, notice.reason);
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
