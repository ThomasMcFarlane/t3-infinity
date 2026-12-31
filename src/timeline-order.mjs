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

import { deduplicateProviderErrorEntries } from "./provider-error-dedup.mjs";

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
  } else if (entry.kind === "event") {
    runId = entry.projectedItem?.item?.runId ?? null;
  } else if (entry.kind === "proposed-plan") {
    runId = entry.proposedPlan?.runId ?? null;
  } else if (entry.runId !== undefined) {
    runId = entry.runId;
  }
  return typeof runId === "string" && runId.length > 0 ? runId : null;
}

function isSteerMessage(entry) {
  const intent = entry?.message?.inputIntent;
  return isUserMessage(entry) && (intent === "steer" || intent === "promoted_queued_to_steer");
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
function shouldMoveBefore(
  userTs,
  userRunId,
  userIsSteer,
  userIsFloating,
  userIsFirstForRun,
  candidate,
  candidateTs,
  candidateRunId,
) {
  // Rule 1: Equal createdAt tie-break — user strictly precedes assistant.
  // For projected messages, scope to matching or missing runId so imported
  // multi-run histories with identical timestamps do not collapse across runs.
  if (
    isAssistantMessage(candidate) &&
    userTs !== null &&
    candidateTs !== null &&
    candidateTs === userTs &&
    (userIsFloating || userRunId === null || candidateRunId === null || candidateRunId === userRunId)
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

  if (userRunId !== null && candidateRunId === userRunId) {
    // Rule 3: Same-runId initial (non-steer) prompt must precede the first
    // assistant message and same-runId work entry of that run, even with clock skew.
    if (
      !userIsSteer &&
      userIsFirstForRun &&
      (isAssistantMessage(candidate) || candidate?.kind === "work")
    ) {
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
 * Bounded backward scan: stops at any earlier user message, at any earlier
 * assistant message with `createdAt < user.createdAt` (for steer/floating),
 * or once outside the current run / equal-timestamp cluster. This keeps
 * already-ordered timelines strictly O(N).
 */
function findInsertionIndex(
  result,
  idx,
  userTs,
  userRunId,
  userIsSteer,
  userIsFloating,
  userIsFirstForRun,
) {
  let target = idx;

  for (let i = idx - 1; i >= 0; i -= 1) {
    const candidate = result[i];

    // Hard barrier: never reorder a user message ahead of an earlier user message.
    if (isUserMessage(candidate)) {
      break;
    }

    const candidateTs = getEntryTimestampMs(candidate);
    const candidateRunId = getRunId(candidate);

    if (
      (userIsSteer || userIsFloating) &&
      isAssistantMessage(candidate) &&
      userTs !== null &&
      candidateTs !== null &&
      candidateTs < userTs
    ) {
      // Mid-run steer / floating barrier: never jump before an earlier assistant message.
      break;
    }

    if (
      shouldMoveBefore(
        userTs,
        userRunId,
        userIsSteer,
        userIsFloating,
        userIsFirstForRun,
        candidate,
        candidateTs,
        candidateRunId,
      )
    ) {
      target = i;
      continue;
    }

    // Stop scanning once outside the active run / equal-timestamp cluster so
    // normal timelines do O(1) work per user message instead of scanning to 0.
    const sameEqualTs = userTs !== null && candidateTs !== null && candidateTs === userTs;
    if (sameEqualTs) {
      continue;
    }

    if (!userIsFloating) {
      if (userRunId === null || candidateRunId !== userRunId) {
        break;
      }
    }
  }

  return target;
}

const JEV_DROPPED_PREFIX_RE = /^\[\s*jev\s+dropped\s+/i;
const JEV_DROPPED_GROUPED_BODY_RE = /^(\d+)\s+calls?(?:\s*[:\u2014-]\s*([\s\S]*))?$/i;
const INDENTED_CODE_LINE_RE = /^(?: {4}|\t)/;

/**
 * Linear-time check for a standalone `[jev dropped ...]` compaction marker line.
 * Kept self-contained so `timeline-order.mjs` has no cross-module import coupling
 * between source tests and bundled filenames.
 */
function isJevDroppedMarkerLine(line) {
  if (typeof line !== "string") return false;
  if (INDENTED_CODE_LINE_RE.test(line)) return false;
  const trimmed = line.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return false;
  const prefixMatch = JEV_DROPPED_PREFIX_RE.exec(trimmed);
  if (!prefixMatch) return false;
  const body = trimmed.slice(prefixMatch[0].length, -1);
  const groupedMatch = JEV_DROPPED_GROUPED_BODY_RE.exec(body);
  if (groupedMatch) {
    const count = Number.parseInt(groupedMatch[1], 10);
    return Number.isFinite(count) && count >= 0;
  }
  const colonIdx = body.indexOf(":");
  if (colonIdx <= 0) return false;
  const tool = body.slice(0, colonIdx).trim();
  return tool.length > 0 && !tool.includes("]") && !tool.includes("\r") && !tool.includes("\n");
}

function isCompactionBoundary(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (entry.kind === "work") {
    const itemType = entry.entry?.itemType;
    if (typeof itemType === "string" && /compact/i.test(itemType)) return true;
    const label = entry.entry?.label;
    if (typeof label === "string" && /context\s+compacted/i.test(label)) return true;
    const text = entry.entry?.text;
    if (typeof text === "string" && /context\s+compacted/i.test(text)) return true;
  } else if (entry.kind === "event") {
    const item = entry.projectedItem?.item;
    if (typeof item?.type === "string" && /compact/i.test(item.type)) return true;
    const label = item?.label ?? item?.title ?? entry.label;
    if (typeof label === "string" && /context\s+compacted/i.test(label)) return true;
    if (typeof item?.text === "string" && /context\s+compacted/i.test(item.text)) return true;
  } else if (entry.kind === "message") {
    const role = entry.message?.role;
    if (role !== "assistant" && role !== "user") return true;
    if (role === "assistant") {
      const text = entry.message?.text;
      if (typeof text === "string" && /^\s*context\s+compacted\b/i.test(text)) return true;
    }
  }
  return false;
}

/**
 * Return trimmed marker lines when `entry` is a marker-only `[jev dropped ...]`
 * assistant message (no prose, no attachments); otherwise return `null`.
 */
function getMarkerOnlyJevLines(entry) {
  if (!isAssistantMessage(entry)) return null;
  const msg = entry.message;
  if (msg?.streaming === true) return null;
  if (Array.isArray(msg?.attachments) && msg.attachments.length > 0) return null;
  const text = msg?.text;
  if (typeof text !== "string" || text.length === 0) return null;
  if (!/jev\s+dropped/i.test(text)) return null;

  const rawLines = text.split(/\r?\n/);
  const markerLines = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (line.trim() === "") continue;
    if (!isJevDroppedMarkerLine(line)) return null;
    markerLines.push(line.trim());
  }
  return markerLines.length > 0 ? markerLines : null;
}

/**
 * Fold marker-only `[jev dropped ...]` assistant messages within each
 * contiguous assistant/compaction turn segment (bounded by user messages or
 * `Context compacted` boundaries) into a single consolidated entry placed at
 * the position of the first marker in that segment. Redundant marker-only
 * entries are removed completely so zero empty row gaps remain, while all
 * prose messages keep their exact original order.
 *
 * Returns the exact same array reference when no folding is needed.
 */
export function collapseJevDroppedEntries(entries) {
  if (!Array.isArray(entries) || entries.length < 2) {
    return entries;
  }

  let replacements = null;
  let removals = null;
  let segmentMarkers = [];

  const flushSegment = () => {
    if (segmentMarkers.length >= 2) {
      if (replacements === null) replacements = new Map();
      if (removals === null) removals = new Set();
      const first = segmentMarkers[0];
      const combinedLines = [];
      for (let i = 0; i < segmentMarkers.length; i += 1) {
        const lines = segmentMarkers[i].lines;
        for (let j = 0; j < lines.length; j += 1) {
          combinedLines.push(lines[j]);
        }
        if (i > 0) {
          removals.add(segmentMarkers[i].index);
        }
      }
      const combinedText = combinedLines.join("\n");
      replacements.set(first.index, {
        ...first.entry,
        message: {
          ...first.entry.message,
          text: combinedText,
        },
        __t3JevFoldedKey: combinedText,
      });
    }
    segmentMarkers = [];
  };

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (isUserMessage(entry) || isCompactionBoundary(entry)) {
      flushSegment();
      continue;
    }
    const markerLines = getMarkerOnlyJevLines(entry);
    if (markerLines !== null) {
      segmentMarkers.push({ index: i, entry, lines: markerLines });
    }
  }
  flushSegment();

  if (replacements === null) {
    return entries;
  }

  const out = [];
  for (let i = 0; i < entries.length; i += 1) {
    if (removals.has(i)) continue;
    out.push(replacements.has(i) ? replacements.get(i) : entries[i]);
  }
  return out;
}

/**
 * Return `entries` normalized according to T3 timeline ordering invariants,
 * with marker-only `[jev dropped ...]` assistant messages consolidated per
 * turn segment.
 *
 * Returns the exact same array reference when no reordering or folding is needed
 * so downstream React memoization and list virtualization do zero extra work.
 */
export function normalizeTimelineEntries(entries) {
  if (!Array.isArray(entries) || entries.length < 2) {
    return entries;
  }

  let result = null;
  const len = entries.length;
  const seenUserRunIds = new Set();

  if (isUserMessage(entries[0])) {
    const firstRunId = getRunId(entries[0]);
    if (firstRunId !== null) {
      seenUserRunIds.add(firstRunId);
    }
  }

  for (let i = 1; i < len; i += 1) {
    const active = result ?? entries;
    const entry = active[i];
    if (!isUserMessage(entry)) continue;

    const userTs = getEntryTimestampMs(entry);
    const userRunId = getRunId(entry);
    const userIsSteer = isSteerMessage(entry);
    const userIsFloating = isOptimisticOrAnchored(entry);
    const userIsFirstForRun = userRunId !== null && !seenUserRunIds.has(userRunId);
    if (userRunId !== null) {
      seenUserRunIds.add(userRunId);
    }

    const target = findInsertionIndex(
      active,
      i,
      userTs,
      userRunId,
      userIsSteer,
      userIsFloating,
      userIsFirstForRun,
    );

    if (target < i) {
      if (result === null) {
        result = entries.slice();
      }
      result.splice(i, 1);
      result.splice(target, 0, entry);
    }
  }

  return deduplicateProviderErrorEntries(collapseJevDroppedEntries(result ?? entries));
}
