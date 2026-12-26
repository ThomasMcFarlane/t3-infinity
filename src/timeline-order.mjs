/**
 * Defence-in-depth timeline ordering helper for T3 Infinity.
 *
 * Fixes three upstream timeline projection ordering bugs that can cause sent
 * `Steer` (and regular user) messages to render below assistant replies:
 *   1. `optimisticMessages` (including `inputIntent: "steer"`) are pushed at
 *      the very end of the entries array, below later assistant replies.
 *   2. `anchoredMessages` are spliced using strict `>`, so on equal `createdAt`
 *      a user message lands after an assistant message.
 *   3. `visibleTurnItems` are rendered in raw server order with no tie-break
 *      or same-run ordering guard.
 *
 * Referential identity guarantee: when `entries` is already properly ordered,
 * the exact same array reference is returned untouched.
 */

function parseTimestampMs(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    if (value.length === 0) return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function getEntryTimestampMs(entry) {
  if (!entry || typeof entry !== "object") return null;
  const direct = parseTimestampMs(entry.createdAt);
  if (direct !== null) return direct;
  if (entry.kind === "message" && entry.message) {
    return parseTimestampMs(entry.message.createdAt);
  }
  if (entry.kind === "work" && entry.entry) {
    return parseTimestampMs(entry.entry.createdAt);
  }
  return null;
}

function isUserMessage(entry) {
  return entry?.kind === "message" && entry.message?.role === "user";
}

function isAssistantMessage(entry) {
  return entry?.kind === "message" && entry.message?.role === "assistant";
}

function getRunId(entry) {
  if (!entry || typeof entry !== "object") return null;
  let runId = null;
  if (entry.kind === "message") {
    runId = entry.message?.runId ?? null;
  } else if (entry.kind === "work") {
    runId = entry.entry?.runId ?? entry.entry?.structuredPayload?.runId ?? null;
  } else if (entry.runId !== undefined) {
    runId = entry.runId;
  }
  return typeof runId === "string" && runId.length > 0 ? runId : null;
}

function isSteerMessage(entry) {
  return isUserMessage(entry) && entry.message?.inputIntent === "steer";
}

function isOptimisticOrAnchored(entry) {
  return entry?.projectedItem === undefined;
}

/**
 * Determine whether `userEntry` should move before `candidate`.
 *
 * Returns true if `candidate` is an entry that violates one of the timeline
 * ordering invariants when positioned ahead of `userEntry`.
 */
function shouldMoveBefore(userEntry, userTs, userRunId, userIsSteer, userIsFloating, candidate, candidateTs) {
  // Rule 1: Equal createdAt tie-break — user strictly precedes assistant.
  if (
    isAssistantMessage(candidate) &&
    userTs !== null &&
    candidateTs !== null &&
    candidateTs === userTs
  ) {
    return true;
  }

  // Rule 2: Optimistic / anchored user message (projectedItem === undefined)
  // must precede any assistant message with createdAt >= user.createdAt.
  // Earlier assistant messages (createdAt < user.createdAt) stay ahead so
  // mid-run steers remain after pre-steer assistant blocks.
  if (
    userIsFloating &&
    isAssistantMessage(candidate) &&
    userTs !== null &&
    candidateTs !== null &&
    candidateTs >= userTs
  ) {
    return true;
  }

  const candidateRunId = getRunId(candidate);
  if (userRunId !== null && candidateRunId === userRunId) {
    // Rule 3: Same-runId initial (non-steer) prompt must precede the first
    // assistant message and same-runId work entry of that run, even with clock skew.
    if (!userIsSteer && (isAssistantMessage(candidate) || candidate?.kind === "work")) {
      return true;
    }

    // Rule 4: Same-runId steer must precede any assistant message of that run
    // with createdAt >= steer.createdAt, but never move before an earlier
    // assistant message with createdAt < steer.createdAt.
    if (
      userIsSteer &&
      isAssistantMessage(candidate) &&
      userTs !== null &&
      candidateTs !== null &&
      candidateTs >= userTs
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Find the earliest index `<= idx` before which `userEntry` must be placed.
 *
 * For equal-timestamp tie-breaks we check the contiguous cluster of entries
 * sharing the exact same timestamp (and tolerate intervening non-assistant
 * entries within that cluster).
 *
 * For floating (optimistic/anchored) and same-runId rules, we scan backward
 * to find the earliest violating entry while respecting the hard boundary
 * that a steer message never jumps past an earlier assistant message whose
 * createdAt < steer.createdAt.
 */
function findInsertionIndex(result, idx, userEntry, userTs, userRunId, userIsSteer, userIsFloating) {
  let target = idx;

  // First check whether any earlier entry violates Rules 2, 3, or 4.
  for (let i = idx - 1; i >= 0; i -= 1) {
    const candidate = result[i];
    const candidateTs = getEntryTimestampMs(candidate);

    if (
      isAssistantMessage(candidate) &&
      userIsSteer &&
      userTs !== null &&
      candidateTs !== null &&
      candidateTs < userTs
    ) {
      // Mid-run steer barrier: never jump before an earlier assistant message.
      break;
    }

    if (
      isAssistantMessage(candidate) &&
      userIsFloating &&
      userTs !== null &&
      candidateTs !== null &&
      candidateTs < userTs
    ) {
      // Optimistic/anchored user message barrier: never jump before an earlier
      // assistant message with a strictly smaller timestamp.
      break;
    }

    if (
      !userIsSteer &&
      userRunId !== null &&
      getRunId(candidate) === userRunId &&
      (isAssistantMessage(candidate) || candidate?.kind === "work")
    ) {
      target = i;
      continue;
    }

    if (
      shouldMoveBefore(
        userEntry,
        userTs,
        userRunId,
        userIsSteer,
        userIsFloating,
        candidate,
        candidateTs,
      )
    ) {
      target = i;
      continue;
    }

    // For non-matching entries: stop the equal-timestamp cluster scan once
    // timestamps differ unless a same-runId initial prompt rule is still active.
    if (
      userRunId === null ||
      userIsSteer
    ) {
      if (candidateTs !== null && userTs !== null && candidateTs !== userTs) {
        if (!userIsFloating && !userIsSteer) {
          break;
        }
      }
      // Keep scanning across work/event entries when a steer or floating user
      // message could still sit after a later assistant message.
      if (!userIsFloating && !userIsSteer && candidateTs !== userTs) {
        break;
      }
    }
  }

  return target;
}

/**
 * Return `entries` normalized according to T3 timeline ordering invariants.
 *
 * Returns the exact same array reference when no reordering is needed so
 * downstream React memoization and list virtualization do zero extra work.
 */
export function normalizeTimelineEntries(entries) {
  if (!Array.isArray(entries) || entries.length < 2) {
    return entries;
  }

  let result = null;
  const len = entries.length;

  for (let i = 1; i < len; i += 1) {
    const active = result ?? entries;
    const entry = active[i];
    if (!isUserMessage(entry)) continue;

    const userTs = getEntryTimestampMs(entry);
    const userRunId = getRunId(entry);
    const userIsSteer = isSteerMessage(entry);
    const userIsFloating = isOptimisticOrAnchored(entry);

    const target = findInsertionIndex(
      active,
      i,
      entry,
      userTs,
      userRunId,
      userIsSteer,
      userIsFloating,
    );

    if (target < i) {
      if (result === null) {
        result = entries.slice();
      }
      result.splice(i, 1);
      result.splice(target, 0, entry);
    }
  }

  return result ?? entries;
}
