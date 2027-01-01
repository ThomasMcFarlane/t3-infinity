/**
 * Native T3 Bottom Pill UI — 1:1 visual parity with Momento `/embed/pinned-feed`
 * (`task-feed-embed.tsx`, `QuestionList.tsx`, `StructuredApprovalCard.tsx`, `HostApprovalCard.tsx`).
 *
 * - Talks directly to Momento's REST & Fetch-SSE API via `createMomentoApiClient`.
 * - Self-contained DOM/CSS scoping (`data-pill-kind="native"` / `.t3-native-bottom-pill`) so it
 *   stacks cleanly alongside the original Momento iframe pill with zero DOM/CSS/event collision.
 * - Questions tab renders the FULL scrollable list of all open questions simultaneously (no stepper).
 * - Approvals tab renders native T3 host command approvals (`HostApprovalCard` parity with hidden-char
 *   scanner) and Momento structured approvals (including `duration_select` slider + custom duration
 *   input `mo-2qrref`) in the exact Momento monochrome `--ast-*` palette.
 * - Embeds T3's compact native voice dock inline directly right of Approvals and left of the
 *   collapse chevron.
 * - Zero `innerHTML`: all SVG icons and DOM nodes are created via React `jsx(...)`.
 * - Never double-submits questions and never sends duplicate user chat messages into the thread.
 */

import {
  LIGHTBOX_ZOOM_MAX,
  LIGHTBOX_ZOOM_MIN,
  buildZoomTransformStyle,
  clampPanOffset,
  createInitialZoomState,
  formatZoomPercent,
  isZoomed,
  stepZoomScale,
  toggleZoomAtPoint,
  wheelZoomScale,
  zoomAtPoint,
} from "./lightbox-zoom.mjs";
import {
  DEFAULT_DRAFT_SAVE_DEBOUNCE_MS,
  DEFAULT_DURATION_STOPS_SECS,
  FETCH_KEEPALIVE_MAX_BYTES,
  GENERAL_COMMENT_QUOTE,
  MAX_ADR_CONTENT_BYTES,
  MAX_ANSWERS_BYTES_DEFAULT,
  MAX_ANSWERS_BYTES_MARKDOWN_REVIEW,
  MAX_MARKDOWN_REVIEW_COMMENTS,
  MAX_MARKDOWN_REVIEW_COMMENT_CHARS,
  MAX_MARKDOWN_REVIEW_CONTENT_BYTES,
  MAX_MARKDOWN_REVIEW_CONTEXT_CHARS,
  MAX_MARKDOWN_REVIEW_QUOTE_CHARS,
  MAX_PROMPT_MEDIA_ITEMS,
  MAX_QUESTION_MEDIA_ITEMS,
  RUNNING_TASK_STATUSES,
  buildApprovalAnswerBody,
  buildPromptDraftPayload,
  buildStructuredAnswers,
  canSyncApprovalReasonDraftToServer,
  canonicalizeMediaComparisonKey,
  collectAuthorizedMediaEntries,
  collectOptionImagePreviewCanonicalKeys,
  collectOptionImagePreviewEntries,
  collectOrderedPromptMediaItems,
  collectParsedThreadRefs,
  collectThreadIdentifiers,
  computeTaskDurationMs,
  createAudioPlaybackCoordinator,
  createMomentoApiClient,
  deepEqualJson,
  extractHostChatKey,
  extractOptionAudioPreview,
  extractPromptAudioMedia,
  extractQuestionDeclaredEnvs,
  extractQuestionThreadCandidates,
  filterAdrsByScope,
  filterIssuesByScope,
  filterQuestionsByScope,
  formatAudioTimestamp,
  formatElapsedDurationMs,
  groupReadyForTestPrompts,
  hasMarkdownReviewDraftContent,
  hydrateDraftsFromQuestion,
  isAdrRefreshEvent,
  isApprovalQuestion,
  isMomentoAuthError,
  isOpaqueThreadId,
  isPendingAdrSignOff,
  isReadyForTestQuestion,
  isTransientMomentoSyncError,
  normalizeAdrComment,
  normalizeAdrConflicts,
  normalizeAdrDetail,
  normalizeAdrSummary,
  parseScopedThreadId,
  partitionScopedIssues,
  pickHighestSeverityMomentoError,
  promptHasMarkdownReview,
  publishHostQuestionSync,
  questionHasMarkdownReview,
  resolveAgentDisplayLabel,
  resolveApprovalOptions,
  resolveApprovalThreadLineage,
  resolveContextProjectIconUrl,
  resolveCpuControlSpec,
  resolveDurationControlSpec,
  resolveEffectiveApprovalControls,
  resolveGrantScopeControlSpec,
  resolveGrantScopeLocale,
  resolveMemoryControlSpec,
  getGrantScopeHeading,
  getGrantScopeHelper,
  getGrantScopeOptionLabel,
  sanitizeAspectRatio,
  sanitizeMarkdownReviewCommentOffsets,
  sanitizeMediaUrl,
  sanitizeProjectIconUrl,
  scopeItemsToThreadTree,
  selectFeedTasks,
  sliceUnicodeChars,
  subscribeHostQuestionSync,
  unicodeCharCount,
  utf8ByteLength as sharedUtf8ByteLength,
  validateAdrDecisionPayload,
  validateQuestionDrafts,
} from "./momento-api-client.mjs";
import {
  executeOpenThreadRequest,
  getHostOpenThreadHandler,
  getHostRightPanelBridge,
  parseChatKey,
  parseT3ThreadHref,
} from "./t3-composer-bridge.mjs";
import {
  getHostApprovalsStore,
} from "./host-approvals.mjs";
import {
  MAX_SECRET_INTAKE_FILE_BYTES,
  bytesToBase64,
  extractSecretIntakeControl,
  getRecordedSecretReceiptId,
  getSecretIntakeCopy,
  isSecretIntakeExpired,
  submitSecretToIntake,
} from "./secret-intake.mjs";
import {
  getVoiceDockStore,
} from "./voice-dock.mjs";
import {
  WIDGET_PROTOCOL,
  getHostThreadIdResolver,
  getWidgetAttentionStore,
  normaliseAttentionItemId,
} from "./widget-attention.mjs";
import {
  consumeTranscriptJump,
  getPendingTranscriptJump,
  matchesJumpThread,
  notifyTranscriptCardsLiveStateChanged,
  startTranscriptCardObserver,
  startTranscriptJumpObserver,
  subscribeOpenPillItem,
  subscribeTranscriptJump,
} from "./transcript-cards.mjs";
import {
  INBOX_FILTER_LOCALE_OPTIONS,
  buildInboxProjectCatalog,
  filterInboxProjectsByQuery,
  getInboxFilterStrings,
  isInboxFilterScope,
  matchesSelectedProjects,
  readPersistedInboxFilterLocale,
  readPersistedInboxProjectFilter,
  resolveInboxFilterLocale,
  resolveStrictCanonicalProjectIconUrl,
  toggleSelectedProjectKey,
  writePersistedInboxFilterLocale,
  writePersistedInboxProjectFilter,
} from "./inbox-project-filter.mjs";
import {
  buildAvailableHeightCssVars,
  buildPopupHeightCssVars,
  collectPopupResizeTargets,
  measureAvailablePopupPanelHeightPx,
  measurePopupSheetChromeHeightPx,
  readPopupVisibleItemsConfig,
  shouldUseShortPaneScroll,
  subscribePopupVisibleItemsConfig,
} from "./popup-visible-items.mjs";

export {
  DEFAULT_DURATION_STOPS_SECS,
  groupReadyForTestPrompts,
  isReadyForTestQuestion,
  resolveCpuControlSpec,
  resolveDurationControlSpec,
  resolveEffectiveApprovalControls,
  resolveGrantScopeControlSpec,
  resolveGrantScopeLocale,
  resolveMemoryControlSpec,
  getGrantScopeHeading,
  getGrantScopeHelper,
  getGrantScopeOptionLabel,
};

const QUESTION_TIME_MINUTE_MS = 60_000;
const QUESTION_TIME_HOUR_MS = 3_600_000;
const QUESTION_TIME_DAY_MS = 86_400_000;
const MAX_QUESTION_DATE_MS = 8_640_000_000_000_000;

function readDateDigits(value, start, count) {
  if (start + count > value.length) return -1;
  let result = 0;
  for (let index = start; index < start + count; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 48 || code > 57) return -1;
    result = result * 10 + code - 48;
  }
  return result;
}

function isLeapQuestionYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInQuestionMonth(year, month) {
  if (month === 2) return isLeapQuestionYear(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

function buildQuestionDateMs(year, month, day, hour, minute, second, millisecond, offsetMinutes) {
  // setUTCFullYear preserves years 0000–0099, which Date.UTC maps to 1900–1999.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, millisecond);
  const timestamp = date.getTime() - offsetMinutes * QUESTION_TIME_MINUTE_MS;
  return Number.isFinite(timestamp) && Math.abs(timestamp) <= MAX_QUESTION_DATE_MS ? timestamp : NaN;
}

function parseQuestionCreatedAtMs(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Math.abs(value) > MAX_QUESTION_DATE_MS) return NaN;
    return new Date(value).getTime();
  }
  if (typeof value !== "string") return NaN;

  const length = value.length;
  if (length < 10) return NaN;
  const year = readDateDigits(value, 0, 4);
  const month = readDateDigits(value, 5, 2);
  const day = readDateDigits(value, 8, 2);
  if (
    year < 0
    || value[4] !== "-"
    || value[7] !== "-"
    || month < 1
    || month > 12
    || day < 1
    || day > daysInQuestionMonth(year, month)
  ) return NaN;
  if (length === 10) return buildQuestionDateMs(year, month, day, 0, 0, 0, 0, 0);
  if (value[10] !== "T" && value[10] !== " ") return NaN;
  if (length < 17 || value[13] !== ":") return NaN;

  const hour = readDateDigits(value, 11, 2);
  const minute = readDateDigits(value, 14, 2);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return NaN;
  let index = 16;
  let second = 0;
  let millisecond = 0;
  if (value[index] === ":") {
    second = readDateDigits(value, index + 1, 2);
    if (second < 0 || second > 59) return NaN;
    index += 3;
    if (value[index] === ".") {
      index += 1;
      const fractionStart = index;
      // Validate all digits, retaining only tenths, hundredths and thousandths.
      let place = 100;
      while (index < length) {
        const code = value.charCodeAt(index);
        if (code < 48 || code > 57) break;
        if (place >= 1) {
          millisecond += (code - 48) * place;
          place /= 10;
        }
        index += 1;
      }
      if (index === fractionStart) return NaN;
    }
  }

  let offsetMinutes = 0;
  const zone = value[index];
  if (zone === "Z") {
    if (index + 1 !== length) return NaN;
  } else if (zone === "+" || zone === "-") {
    if (index + 6 !== length || value[index + 3] !== ":") return NaN;
    const offsetHour = readDateDigits(value, index + 1, 2);
    const offsetMinute = readDateDigits(value, index + 4, 2);
    if (offsetHour < 0 || offsetHour > 23 || offsetMinute < 0 || offsetMinute > 59) return NaN;
    offsetMinutes = offsetHour * 60 + offsetMinute;
    if (zone === "-") offsetMinutes = -offsetMinutes;
  } else {
    return NaN;
  }
  return buildQuestionDateMs(year, month, day, hour, minute, second, millisecond, offsetMinutes);
}

function formatQuestionAskedTimeTitle(date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
  return `Asked ${parts} ICT (${date.toISOString()} UTC)`;
}

/**
 * Format structured Momento question creation time for the compact pill UI.
 * Future timestamps are clamped to zero age to tolerate small clock skews.
 */
export function formatQuestionAskedTime(createdAt, nowMs = Date.now()) {
  const createdMs = parseQuestionCreatedAtMs(createdAt);
  if (!Number.isFinite(createdMs) || !Number.isFinite(nowMs)) return null;
  const date = new Date(createdMs);
  const ageMs = Math.max(0, nowMs - createdMs);
  let label = "just now";
  if (ageMs >= QUESTION_TIME_DAY_MS) {
    label = `${Math.floor(ageMs / QUESTION_TIME_DAY_MS)}d ago`;
  } else if (ageMs >= QUESTION_TIME_HOUR_MS) {
    label = `${Math.floor(ageMs / QUESTION_TIME_HOUR_MS)}h ago`;
  } else if (ageMs >= QUESTION_TIME_MINUTE_MS) {
    label = `${Math.floor(ageMs / QUESTION_TIME_MINUTE_MS)}m ago`;
  }
  return {
    label,
    title: formatQuestionAskedTimeTitle(date),
    iso: date.toISOString(),
  };
}

const EMPTY_LIST = Object.freeze([]);
const EMPTY_FEED_STATE = Object.freeze({
  loaded: false,
  project: null,
  projectThreadLink: null,
  hasCompleteCounts: false,
  scopedItems: EMPTY_LIST,
  activeTasks: EMPTY_LIST,
  waitingTasks: EMPTY_LIST,
  treeThreadKeys: null,
  activeTreeIssueIds: null,
});
const MAX_SETTLED_QUESTION_IDS = 200;
const SETTLED_QUESTION_TTL_MS = 60_000;
export const REFRESH_SILENT_RETRY_DELAYS_MS = Object.freeze([250, 500, 1000, 1500, 2000, 2500]);
export const REFRESH_SILENT_RETRY_JITTER_MS = 250;
export const REFRESH_SILENT_RETRY_MIN_GRACE_MS = 8000;
export const REFRESH_SILENT_RETRY_HARD_CEILING_MS = 9500;
export const REFRESH_SILENT_RETRY_MAX_GRACE_MS = 10000;

export function computeSilentRetryDelayMs(attempt, {
  delays = REFRESH_SILENT_RETRY_DELAYS_MS,
  jitterMs = REFRESH_SILENT_RETRY_JITTER_MS,
  random = Math.random,
} = {}) {
  if (!Array.isArray(delays) || attempt < 0 || attempt >= delays.length) return null;
  const base = delays[attempt];
  if (!Number.isFinite(base) || base < 0) return null;
  const maxJitter = Number.isFinite(jitterMs) && jitterMs > 0 ? jitterMs : 0;
  const r = typeof random === "function" ? random() : 0;
  const clampedRandom = Number.isFinite(r) ? Math.max(0, Math.min(1, r)) : 0;
  return Math.round(base + clampedRandom * maxJitter);
}
const ATTENTION_SEEN_STORAGE_KEY = "t3.infinity.attention.seen";
const ATTENTION_SEEN_MAX_ENTRIES = 500;

function getAttentionSeenStorage() {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  } catch {
    // Ignore restricted localStorage access.
  }
  try {
    if (typeof globalThis !== "undefined" && globalThis.localStorage) return globalThis.localStorage;
  } catch {
    // Ignore restricted localStorage access.
  }
  return null;
}

function pruneAttentionSeenMap(map) {
  if (!map || typeof map !== "object" || Array.isArray(map)) return {};
  const entries = Object.entries(map);
  if (entries.length <= ATTENTION_SEEN_MAX_ENTRIES) return map;
  const kept = {};
  for (const [key, value] of entries.slice(entries.length - ATTENTION_SEEN_MAX_ENTRIES)) {
    kept[key] = value;
  }
  return kept;
}

function readAttentionSeenMap() {
  const storage = getAttentionSeenStorage();
  if (!storage || typeof storage.getItem !== "function") return {};
  try {
    const raw = storage.getItem(ATTENTION_SEEN_STORAGE_KEY);
    if (!raw || typeof raw !== "string") return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const clean = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" || typeof value === "number") {
        clean[key] = String(value);
      }
    }
    return pruneAttentionSeenMap(clean);
  } catch {
    return {};
  }
}

function writeAttentionSeenMap(map) {
  const pruned = pruneAttentionSeenMap(map);
  const storage = getAttentionSeenStorage();
  if (!storage || typeof storage.setItem !== "function") return pruned;
  try {
    storage.setItem(ATTENTION_SEEN_STORAGE_KEY, JSON.stringify(pruned));
  } catch {
    // Ignore quota or restricted storage errors.
  }
  return pruned;
}

function resolveAttentionRevision(kind, item) {
  if (!item || typeof item !== "object") return "";
  if (kind === "adr") {
    return String(item.revision ?? item.updated_at ?? item.id ?? "");
  }
  if (kind === "host") {
    return String(item.updatedAt ?? item.createdAt ?? item.requestId ?? "");
  }
  return String(item.updated_at ?? item.created_at ?? item.id ?? "");
}

function renderUnreadDotSlot(jsx, isUnread, tab, key = "seen-dot") {
  return jsx("span", {
    className: `ast-seen-dot-slot${isUnread ? " is-unread" : ""}`,
    "aria-hidden": "true",
    "data-t3-pill-seen-slot": tab,
    ...(isUnread ? { "data-t3-pill-unread": "true" } : {}),
    children: isUnread
      ? jsx("span", {
        className: `ast-seen-dot is-${tab}`,
        "data-t3-pill-unread-dot": tab,
      }, "dot")
      : null,
  }, key);
}

const LOCAL_DRAFT_FALLBACK_STORAGE_PREFIX = "t3.pill.draftFallback.v1:";

function getDraftFallbackStorage() {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) return window.sessionStorage;
  } catch {
    // Ignore restricted sessionStorage access.
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  } catch {
    // Ignore restricted localStorage access.
  }
  return null;
}

function makeLocalDraftFallbackKey(questionId, promptId) {
  return `${LOCAL_DRAFT_FALLBACK_STORAGE_PREFIX}${questionId}:${promptId}`;
}

function writeLocalDraftFallback(questionId, promptId, promptDraft, savedAtMs = Date.now()) {
  if (!questionId || !promptId) return false;
  const storage = getDraftFallbackStorage();
  if (!storage || typeof storage.setItem !== "function") return false;
  try {
    storage.setItem(
      makeLocalDraftFallbackKey(questionId, promptId),
      JSON.stringify({
        questionId,
        promptId,
        savedAtMs: typeof savedAtMs === "number" && Number.isFinite(savedAtMs) ? savedAtMs : Date.now(),
        draft: promptDraft,
      }),
    );
    return true;
  } catch {
    return false;
  }
}

function readLocalDraftFallback(questionId, promptId) {
  if (!questionId || !promptId) return null;
  const storage = getDraftFallbackStorage();
  if (!storage || typeof storage.getItem !== "function") return null;
  try {
    const raw = storage.getItem(makeLocalDraftFallbackKey(questionId, promptId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !parsed.draft || typeof parsed.draft !== "object") {
      return null;
    }
    const savedAtMs = typeof parsed.savedAtMs === "number" && Number.isFinite(parsed.savedAtMs)
      ? parsed.savedAtMs
      : 0;
    return { savedAtMs, draft: parsed.draft };
  } catch {
    return null;
  }
}

function clearLocalDraftFallback(questionId, promptId = null) {
  if (!questionId) return;
  const storage = getDraftFallbackStorage();
  if (!storage || typeof storage.removeItem !== "function") return;
  if (promptId) {
    try {
      storage.removeItem(makeLocalDraftFallbackKey(questionId, promptId));
    } catch {
      // Ignore storage cleanup errors.
    }
    return;
  }
  const prefix = `${LOCAL_DRAFT_FALLBACK_STORAGE_PREFIX}${questionId}:`;
  try {
    const keysToDelete = [];
    const len = typeof storage.length === "number" ? storage.length : 0;
    if (typeof storage.key === "function") {
      for (let i = 0; i < len; i += 1) {
        const k = storage.key(i);
        if (typeof k === "string" && k.startsWith(prefix)) keysToDelete.push(k);
      }
    } else if (typeof Object.keys === "function") {
      for (const k of Object.keys(storage)) {
        if (k.startsWith(prefix)) keysToDelete.push(k);
      }
    }
    for (const k of keysToDelete) {
      storage.removeItem(k);
    }
  } catch {
    // Ignore storage enumeration errors.
  }
}

function parseServerDraftTimestampMs(question) {
  const candidates = [
    question?.draft_updated_at,
    question?.draftUpdatedAt,
    question?.updated_at,
    question?.updatedAt,
  ];
  for (const val of candidates) {
    if (typeof val === "number" && Number.isFinite(val) && val > 0) return val;
    if (typeof val === "string" && val.trim()) {
      const parsed = Date.parse(val);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return 0;
}

const LOCAL_APPROVAL_REASON_STORAGE_PREFIX = "t3.pill.approvalReason.v1:";
const LOCAL_APPROVAL_REASON_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const LOCAL_APPROVAL_REASON_MAX_ENTRIES = 100;

function makeLocalApprovalReasonKey(questionId) {
  return `${LOCAL_APPROVAL_REASON_STORAGE_PREFIX}${questionId}`;
}

const localApprovalReasonCacheByStorage = new WeakMap();

function getLocalApprovalReasonCache(storage) {
  if (!storage || typeof storage !== "object") return null;
  let map = localApprovalReasonCacheByStorage.get(storage);
  if (!map) {
    map = new Map();
    localApprovalReasonCacheByStorage.set(storage, map);
  }
  return map;
}

function writeLocalApprovalReasonDraft(questionId, reason, savedAtMs = Date.now(), { cleared = false } = {}) {
  if (!questionId) return false;
  const text = typeof reason === "string" ? reason : "";
  const ts = typeof savedAtMs === "number" && Number.isFinite(savedAtMs) ? savedAtMs : Date.now();
  if (!cleared && !text.trim()) {
    clearLocalApprovalReasonDraft(questionId);
    return false;
  }
  const storage = getDraftFallbackStorage();
  if (!storage || typeof storage.setItem !== "function") return false;
  const entry = {
    savedAtMs: ts,
    reason: cleared ? "" : text,
    cleared: Boolean(cleared),
  };
  try {
    storage.setItem(
      makeLocalApprovalReasonKey(questionId),
      JSON.stringify({
        questionId,
        savedAtMs: ts,
        reason: entry.reason,
        ...(cleared ? { cleared: true } : {}),
      }),
    );
    getLocalApprovalReasonCache(storage)?.set(questionId, entry);
    return true;
  } catch {
    return false;
  }
}

function readLocalApprovalReasonDraft(questionId) {
  if (!questionId) return null;
  const storage = getDraftFallbackStorage();
  if (!storage || typeof storage.getItem !== "function") return null;
  const cache = getLocalApprovalReasonCache(storage);
  if (cache && cache.has(questionId)) {
    return cache.get(questionId);
  }
  try {
    const raw = storage.getItem(makeLocalApprovalReasonKey(questionId));
    if (!raw) {
      cache?.set(questionId, null);
      return null;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      cache?.set(questionId, null);
      return null;
    }
    const savedAtMs = typeof parsed.savedAtMs === "number" && Number.isFinite(parsed.savedAtMs)
      ? parsed.savedAtMs
      : 0;
    if (parsed.cleared === true) {
      const value = { savedAtMs, reason: "", cleared: true };
      cache?.set(questionId, value);
      return value;
    }
    if (typeof parsed.reason !== "string" || !parsed.reason.trim()) {
      cache?.set(questionId, null);
      return null;
    }
    const value = { savedAtMs, reason: parsed.reason, cleared: false };
    cache?.set(questionId, value);
    return value;
  } catch {
    return null;
  }
}

function clearLocalApprovalReasonDraft(questionId) {
  if (!questionId) return;
  const storage = getDraftFallbackStorage();
  if (!storage || typeof storage.removeItem !== "function") return;
  getLocalApprovalReasonCache(storage)?.set(questionId, null);
  try {
    storage.removeItem(makeLocalApprovalReasonKey(questionId));
  } catch {
    // Ignore storage cleanup errors.
  }
}

function pruneLocalApprovalReasonDrafts({
  activeIds = null,
  nowMs = Date.now(),
  maxAgeMs = LOCAL_APPROVAL_REASON_MAX_AGE_MS,
  maxEntries = LOCAL_APPROVAL_REASON_MAX_ENTRIES,
} = {}) {
  const storage = getDraftFallbackStorage();
  if (
    !storage
    || typeof storage.length !== "number"
    || typeof storage.key !== "function"
    || typeof storage.getItem !== "function"
    || typeof storage.removeItem !== "function"
  ) {
    return 0;
  }
  const cache = getLocalApprovalReasonCache(storage);
  const keys = [];
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (typeof key === "string" && key.startsWith(LOCAL_APPROVAL_REASON_STORAGE_PREFIX)) {
        keys.push(key);
      }
    }
  } catch {
    return 0;
  }
  const kept = [];
  let removed = 0;
  const hasAuthoritativeIds = activeIds instanceof Set;
  for (const key of keys) {
    const keyQuestionId = key.slice(LOCAL_APPROVAL_REASON_STORAGE_PREFIX.length);
    let parsed = null;
    try {
      const raw = storage.getItem(key);
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      parsed = null;
    }
    const entryQuestionId = parsed && typeof parsed.questionId === "string" && parsed.questionId
      ? parsed.questionId
      : keyQuestionId;
    const savedAtMs = parsed && typeof parsed.savedAtMs === "number" && Number.isFinite(parsed.savedAtMs)
      ? parsed.savedAtMs
      : 0;
    const isCleared = parsed?.cleared === true;
    const hasReason = typeof parsed?.reason === "string" && Boolean(parsed.reason.trim());
    const expiredByTtl = maxAgeMs > 0 && savedAtMs > 0 && (nowMs - savedAtMs) > maxAgeMs;
    const invalidEntry = !parsed || typeof parsed !== "object" || !entryQuestionId || (!isCleared && !hasReason);
    const missingFromActive = hasAuthoritativeIds && !activeIds.has(entryQuestionId);
    if (invalidEntry || expiredByTtl || missingFromActive) {
      try {
        storage.removeItem(key);
        cache?.set(keyQuestionId, null);
        if (entryQuestionId && entryQuestionId !== keyQuestionId) {
          cache?.set(entryQuestionId, null);
        }
        removed += 1;
      } catch {
        // Ignore storage cleanup errors.
      }
      continue;
    }
    kept.push({ key, keyQuestionId, entryQuestionId, savedAtMs });
  }
  if (maxEntries >= 0 && kept.length > maxEntries) {
    kept.sort((a, b) => a.savedAtMs - b.savedAtMs);
    const excess = kept.length - maxEntries;
    for (let i = 0; i < excess; i += 1) {
      try {
        storage.removeItem(kept[i].key);
        cache?.set(kept[i].keyQuestionId, null);
        if (kept[i].entryQuestionId && kept[i].entryQuestionId !== kept[i].keyQuestionId) {
          cache?.set(kept[i].entryQuestionId, null);
        }
        removed += 1;
      } catch {
        // Ignore storage cleanup errors.
      }
    }
  }
  return removed;
}

export const PILL_TABS = Object.freeze(["own", "waiting", "ready_for_test", "adr", "input", "approval"]);

/* ---- Exact Momento SVG path constants (ProviderIcon.tsx & ModelIcons.tsx) ---- */
const CODEX_PATH = "M252.794 108.802C289.191 99.0484 326.265 110.305 351.148 135.135C385.113 126.072 422.85 134.862 449.492 161.505C476.136 188.149 484.925 225.888 475.862 259.85V259.854C500.696 284.735 511.95 321.81 502.198 358.207C492.447 394.602 464.161 421.084 430.215 430.217C421.083 464.162 394.603 492.448 358.206 502.199C321.812 511.951 284.734 500.693 259.852 475.864C225.887 484.927 188.15 476.137 161.507 449.495C134.864 422.851 126.073 385.111 135.136 351.149C110.304 326.266 99.0496 289.192 108.801 252.795C118.552 216.4 146.84 189.918 180.784 180.785C189.917 146.841 216.396 118.553 252.794 108.802ZM374.292 407.145C374.292 411.271 372.092 415.086 368.517 417.148L283.723 466.102C302.487 480.585 327.555 486.459 352.217 479.852C386.997 470.532 410.068 439.312 410.555 405.006V317.717C410.555 315.08 409.125 312.621 406.843 311.303L374.292 292.509V407.145ZM251.868 415.897C248.296 417.959 243.893 417.959 240.317 415.897L155.526 366.942C152.366 390.436 159.811 415.08 177.866 433.136H177.863C203.325 458.594 241.896 462.962 271.85 446.232L347.449 402.586C349.735 401.268 351.148 398.8 351.148 396.163V358.579L251.868 415.897ZM368.602 220.628C366.319 219.309 363.474 219.318 361.191 220.637L328.641 239.431L427.921 296.749C431.496 298.811 433.697 302.627 433.697 306.752V404.661C455.622 395.654 473.244 376.881 479.851 352.218C489.169 317.442 473.668 281.85 444.201 264.274L368.602 220.628ZM177.303 206.34C155.377 215.348 137.756 234.122 131.148 258.783C121.832 293.561 137.331 329.153 166.799 346.727L242.398 390.373C244.68 391.692 247.525 391.684 249.807 390.366L282.357 371.572L183.078 314.253C179.504 312.189 177.303 308.375 177.303 304.251V206.34ZM259.849 279.145V331.858L305.5 358.213L351.15 331.858V279.145L305.5 252.789L259.849 279.145ZM327.276 144.9C308.512 130.418 283.445 124.543 258.782 131.15C224.002 140.471 200.931 171.691 200.445 205.995V293.286C200.445 295.923 201.875 298.381 204.158 299.7L236.707 318.493V203.856C236.707 199.731 238.909 195.916 242.483 193.853L327.276 144.9ZM433.137 177.867C407.675 152.407 369.103 148.038 339.149 164.769L263.55 208.415C261.265 209.734 259.852 212.202 259.852 214.838V252.423L359.132 195.105C362.703 193.041 367.108 193.041 370.682 195.105L455.473 244.06C458.635 220.567 451.189 195.922 433.135 177.867H433.137Z";
const CLAUDE_PATH = "m50.228 170.321 50.357-28.257.843-2.463-.843-1.361h-2.462l-8.426-.518-28.775-.778-24.952-1.037-24.175-1.296-6.092-1.297L0 125.796l.583-3.759 5.12-3.434 7.324.648 16.202 1.101 24.304 1.685 17.629 1.037 26.118 2.722h4.148l.583-1.685-1.426-1.037-1.101-1.037-25.147-17.045-27.22-18.017-14.258-10.37-7.713-5.25-3.888-4.925-1.685-10.758 7-7.713 9.397.649 2.398.648 9.527 7.323 20.35 15.75L94.817 91.9l3.889 3.24 1.555-1.102.195-.777-1.75-2.917-14.453-26.118-15.425-26.572-6.87-11.018-1.814-6.61c-.648-2.723-1.102-4.991-1.102-7.778l7.972-10.823L71.42 0 82.05 1.426l4.472 3.888 6.61 15.101 10.694 23.786 16.591 32.34 4.861 9.592 2.592 8.879.973 2.722h1.685v-1.556l1.36-18.211 2.528-22.36 2.463-28.776.843-8.1 4.018-9.722 7.971-5.25 6.222 2.981 5.12 7.324-.713 4.73-3.046 19.768-5.962 30.98-3.889 20.739h2.268l2.593-2.593 10.499-13.934 17.628-22.036 7.778-8.749 9.073-9.657 5.833-4.601h11.018l8.1 12.055-3.628 12.443-11.342 14.388-9.398 12.184-13.48 18.147-8.426 14.518.778 1.166 2.01-.194 30.46-6.481 16.462-2.982 19.637-3.37 8.88 4.148.971 4.213-3.5 8.62-20.998 5.184-24.628 4.926-36.682 8.685-.454.324.519.648 16.526 1.555 7.065.389h17.304l32.21 2.398 8.426 5.574 5.055 6.805-.843 5.184-12.962 6.611-17.498-4.148-40.83-9.721-14-3.5h-1.944v1.167l11.666 11.406 21.387 19.314 26.767 24.887 1.36 6.157-3.434 4.86-3.63-.518-23.526-17.693-9.073-7.972-20.545-17.304h-1.36v1.814l4.73 6.935 25.017 37.59 1.296 11.536-1.814 3.76-6.481 2.268-7.13-1.297-14.647-20.544-15.1-23.138-12.185-20.739-1.49.843-7.194 77.448-3.37 3.953-7.778 2.981-6.48-4.925-3.436-7.972 3.435-15.749 4.148-20.544 3.37-16.333 3.046-20.285 1.815-6.74-.13-.454-1.49.194-15.295 20.999-23.267 31.433-18.406 19.702-4.407 1.75-7.648-3.954.713-7.064 4.277-6.286 25.47-32.405 15.36-20.092 9.917-11.6-.065-1.686h-.583L44.07 198.125l-12.055 1.555-5.185-4.86.648-7.972 2.463-2.593 20.35-13.999-.064.065Z";
const OPENROUTER_PATH = "M16.778 1.844v1.919q-.569-.026-1.138-.032-.708-.008-1.415.037c-1.93.126-4.023.728-6.149 2.237-2.911 2.066-2.731 1.95-4.14 2.75-.396.223-1.342.574-2.185.798-.841.225-1.753.333-1.751.333v4.229s.768.108 1.61.333c.842.224 1.789.575 2.185.799 1.41.798 1.228.683 4.14 2.75 2.126 1.509 4.22 2.11 6.148 2.236.88.058 1.716.041 2.555.005v1.918l7.222-4.168-7.222-4.17v2.176c-.86.038-1.611.065-2.278.021-1.364-.09-2.417-.357-3.979-1.465-2.244-1.593-2.866-2.027-3.68-2.508.889-.518 1.449-.906 3.822-2.59 1.56-1.109 2.614-1.377 3.978-1.466.667-.044 1.418-.017 2.278.02v2.176L24 6.014Z";
const OLLAMA_PATH = "M16.361 10.26a.894.894 0 0 0-.558.47l-.072.148.001.207c0 .193.004.217.059.353.076.193.152.312.291.448.24.238.51.3.872.205a.86.86 0 0 0 .517-.436.752.752 0 0 0 .08-.498c-.064-.453-.33-.782-.724-.897a1.06 1.06 0 0 0-.466 0zm-9.203.005c-.305.096-.533.32-.65.639a1.187 1.187 0 0 0-.06.52c.057.309.31.59.598.667.362.095.632.033.872-.205.14-.136.215-.255.291-.448.055-.136.059-.16.059-.353l.001-.207-.072-.148a.894.894 0 0 0-.565-.472 1.02 1.02 0 0 0-.474.007Zm4.184 2c-.131.071-.223.25-.195.383.031.143.157.288.353.407.105.063.112.072.117.136.004.038-.01.146-.029.243-.02.094-.036.194-.036.222.002.074.07.195.143.253.064.052.076.054.255.059.164.005.198.001.264-.03.169-.082.212-.234.15-.525-.052-.243-.042-.28.087-.355.137-.08.281-.219.324-.314a.365.365 0 0 0-.175-.48.394.394 0 0 0-.181-.033c-.126 0-.207.03-.355.124l-.085.053-.053-.032c-.219-.13-.259-.145-.391-.143a.396.396 0 0 0-.193.032zm.39-2.195c-.373.036-.475.05-.654.086-.291.06-.68.195-.951.328-.94.46-1.589 1.226-1.787 2.114-.04.176-.045.234-.045.53 0 .294.005.357.043.524.264 1.16 1.332 2.017 2.714 2.173.3.033 1.596.033 1.896 0 1.11-.125 2.064-.727 2.493-1.571.114-.226.169-.372.22-.602.039-.167.044-.23.044-.523 0-.297-.005-.355-.045-.531-.288-1.29-1.539-2.304-3.072-2.497a6.873 6.873 0 0 0-.855-.031zm.645.937a3.283 3.283 0 0 1 1.44.514c.223.148.537.458.671.662.166.251.26.508.303.82.02.143.01.251-.043.482-.08.345-.332.705-.672.957a3.115 3.115 0 0 1-.689.348c-.382.122-.632.144-1.525.138-.582-.006-.686-.01-.853-.042-.57-.107-1.022-.334-1.35-.68-.264-.28-.385-.535-.45-.946-.03-.192.025-.509.137-.776.136-.326.488-.73.836-.963.403-.269.934-.46 1.422-.512.187-.02.586-.02.773-.002zm-5.503-11a1.653 1.653 0 0 0-.683.298C5.617.74 5.173 1.666 4.985 2.819c-.07.436-.119 1.04-.119 1.503 0 .544.064 1.24.155 1.721.02.107.031.202.023.208a8.12 8.12 0 0 1-.187.152 5.324 5.324 0 0 0-.949 1.02 5.49 5.49 0 0 0-.94 2.339 6.625 6.625 0 0 0-.023 1.357c.091.78.325 1.438.727 2.04l.13.195-.037.064c-.269.452-.498 1.105-.605 1.732-.084.496-.095.629-.095 1.294 0 .67.009.803.088 1.266.095.555.288 1.143.503 1.534.071.128.243.393.264.407.007.003-.014.067-.046.141a7.405 7.405 0 0 0-.548 1.873c-.062.417-.071.552-.071.991 0 .56.031.832.148 1.279L3.42 24h1.478l-.05-.091c-.297-.552-.325-1.575-.068-2.597.117-.472.25-.819.498-1.296l.148-.29v-.177c0-.165-.003-.184-.057-.293a.915.915 0 0 0-.194-.25 1.74 1.74 0 0 1-.385-.543c-.424-.92-.506-2.286-.208-3.451.124-.486.329-.918.544-1.154a.787.787 0 0 0 .223-.531c0-.195-.07-.355-.224-.522a3.136 3.136 0 0 1-.817-1.729c-.14-.96.114-2.005.69-2.834.563-.814 1.353-1.336 2.237-1.475.199-.033.57-.028.776.01.226.04.367.028.512-.041.179-.085.268-.19.374-.431.093-.215.165-.333.36-.576.234-.29.46-.489.822-.729.413-.27.884-.467 1.352-.561.17-.035.25-.04.569-.04.319 0 .398.005.569.04a4.07 4.07 0 0 1 1.914.997c.117.109.398.457.488.602.034.057.095.177.132.267.105.241.195.346.374.43.14.068.286.082.503.045.343-.058.607-.053.943.016 1.144.23 2.14 1.173 2.581 2.437.385 1.108.276 2.267-.296 3.153-.097.15-.193.27-.333.419-.301.322-.301.722-.001 1.053.493.539.801 1.866.708 3.036-.062.772-.26 1.463-.533 1.854a2.096 2.096 0 0 1-.224.258.916.916 0 0 0-.194.25c-.054.109-.057.128-.057.293v.178l.148.29c.248.476.38.823.498 1.295.253 1.008.231 2.01-.059 2.581a.845.845 0 0 0-.044.098c0 .006.329.009.732.009h.73l.02-.074.036-.134c.019-.076.057-.3.088-.516.029-.217.029-1.016 0-1.258-.11-.875-.295-1.57-.597-2.226-.032-.074-.053-.138-.046-.141.008-.005.057-.074.108-.152.376-.569.607-1.284.724-2.228.031-.26.031-1.378 0-1.628-.083-.645-.182-1.082-.348-1.525a6.083 6.083 0 0 0-.329-.7l-.038-.064.131-.194c.402-.604.636-1.262.727-2.04a6.625 6.625 0 0 0-.024-1.358 5.512 5.512 0 0 0-.939-2.339 5.325 5.325 0 0 0-.95-1.02 8.097 8.097 0 0 1-.186-.152.692.692 0 0 1 .023-.208c.208-1.087.201-2.443-.017-3.503-.19-.924-.535-1.658-.98-2.082-.354-.338-.716-.482-1.15-.455-.996.059-1.8 1.205-2.116 3.01a6.805 6.805 0 0 0-.097.726c0 .036-.007.066-.015.066a.96.96 0 0 1-.149-.078A4.857 4.857 0 0 0 12 3.03c-.832 0-1.687.243-2.456.698a.958.958 0 0 1-.148.078c-.008 0-.015-.03-.015-.066a6.71 6.71 0 0 0-.097-.725C8.997 1.392 8.337.319 7.46.048a2.096 2.096 0 0 0-.585-.041Zm.293 1.402c.248.197.523.759.682 1.388.03.113.06.244.069.292.007.047.026.152.041.233.067.365.098.76.102 1.24l.002.475-.12.175-.118.178h-.278c-.324 0-.646.041-.954.124l-.238.06c-.033.007-.038-.003-.057-.144a8.438 8.438 0 0 1 .016-2.323c.124-.788.413-1.501.696-1.711.067-.05.079-.049.157.013zm9.825-.012c.17.126.358.46.498.888.28.854.36 2.028.212 3.145-.019.14-.024.151-.057.144l-.238-.06a3.693 3.693 0 0 0-.954-.124h-.278l-.119-.178-.119-.175.002-.474c.004-.669.066-1.19.214-1.772.157-.623.434-1.185.68-1.382.078-.062.09-.063.159-.012z";
const ANTHROPIC_PATH = "M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z";
const ANTIGRAVITY_ICON_DATA_URI = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAAQAElEQVR4nOx9CbhsVXXmWvucqst7AmpQwDmoDUgQpTtGmcRIBEHhAwxEMRpCjEOa2NoK7/Hw02drGGSUJE3brdGOHe2gaaLSUdMmxAAyPhklpuOswYHG/sLorTp776z/X+vUvQY1DHeoe9/deqnp1Kl6tdZew7/+tU6StbVVryRra6teawqwla81BdjK15oCbOWrla1o3XHB0/doyvCANJanSSc7aLa/WZ2RonfION0hpd7WZLlq3Xk3f162kqWyytftH3rGS+o4H6s5HdaM66M1N9WELzpWSblW7cwIdmq3glvha/7c55siF8/m2T995Adu/aGs0rUqFeDbFz1xXcrbnpyynKgm9JQhUKmJwsWfVgg7Zbsdi5oyVM0azwuVIJmi1M5ew/NFLzYF2rTuw9d8XVbZWnUK8K2Ld3+FlnSmjMvjG+zsYv/EkQkU93P127EdaEqho2LCTRXWwJ6rkhvRXOx4e81ukr1GBSlUIDFXceE9dw/e8dhPXnGXrJK1ahTg6xc/+1F1MP6QjPSl2hXBrtdSadqxwxsTvmQIv9rjVJMJ2IRLq1DHiYphFsEFnU34cBF2jOI8Zi1qp0qlyPLNLOm4R/zpVV+UVbBWRRbwpf+913NnB/XWcUkvzUlrSal2VWquardaXa6pmuBMtqnWJLhfqtrrYqbeVMVsgR1n7zV9MLWxcyiO8cf2vG0V0yB7X9Kn2KMrfvSrz/tdWQVrxSvAl/9y71+sST9rVvqxFGKF8BsTJm7VrDbvFyhDqU0pqSk4JptEcZwpQ8GxJmEKHvscAq/Y7/aaeRC7H3+NiV5wDB+/595f3eetssLXilaAL35u731mVf5PTml9B8Fjl3NXw9qbEMWEbTu92C53wUulkohbBgi6QAlMQUyJTNj4g4WwW2iG/TyVlsPcPxWkVwZ/r0UO75o9et+TZQWvFRsDbLl0n6fX0l1lQdv28NmWv1fuYUbwAj9eG0T+JnVFtD+q0mYEeoz8zcfTvzMWSIgF8NiE3thx6umgIoDEuZRZRKVtaMzUMDuwwxgj2NP2zAkzf3blR2UFrhWpAJddtv+jm9HoWhPCkyEsM+xVEPAVCA9CrQj6LOoXpntQiqaLgNAi+zQriAQ8+jcBtwgORx44th2VRF3wkQZakCjmQ/i44D2wGVACZgtqZqazkOGQ9Rd/4UpZYWtluoCS/8RM+5MzfL2Z67GJo9PWNmYLE17GJt6xNAj8BH5fzPwXuANt49ZkVuEWEPwl3s90DY2dp3FXInGLILKx6A+mP8H02+fDdSQEj/ifWQ+V1l686O4jnruTrLC14qDgSy/f703jXA7CPofttR1p+1AQ2EtmqM5QDs6e8mlgsZHWKQM8gDq1tSwBRqNRyNXeZP9p0sDiAcVOt2OZCZqc6ecR+eEBIwJEgBYrmJrYR9gXwCkSPlZlhySD99uRh8sKWivKBXzm8v1+oSnNVSakgUIWELBJsvSm3cw+c3i7NRNuOT6AHyG6Z767SLgC5Pt0EwCEzJ83hvqlcdam81gCmgQXQB8/TvY6XAFjC7qBhFygII2AWtj7CxWHamCKd/J2n7zsD2SFrBWjABdddEzzyCfcfpXZ6z0Fib35cCJ1kL7taqJ+UIrO9rEFdyGwwrhgTAi4wr+bsIgEQsCtxwUmeNYFCAXDvw8yj3c/DxTRtn0DZYLQsf1z8QAQsQL2vj3fwExQCXSUmvTM9f/rb74jK2CtGBew7on//w2jkvaE4C0flzRCCofVmlCJ2FoiaEJGaKbunBPdQaJLQLAD841UEOm8uQZoh7kBpIqGFpgczU3YYysBKC2+RRHY3gIUEL5GUoIlgVOw+MFOmuw16F8suhL7DsOc63n2+BhZAWtFWIBPXHXQTjk3N0vO23GfM+VTRv72splyz9GJ5xeYeSHub7uyKNI6yM8AgyZbdm8R/QC6M0akb6khYOJCV6F0DWZBWsC+Y1cKaJYJXZsxwkXsfksFgRxg9wNORjqYCRshwoB1EKIE0hy97Scu/axM+VoRWUAng3daVL5ttijf/hDt13FpZFztz/z3yAzxyFI4wLqAb/F4bFH6yKzDSAdlVDxDGCFTaOy5Oqg4VwF4xKi/QdZAFLEmOwZBIm7NBlRFgE8E0Xa9w8yZgBNBJ1gVgk/MEkwd7HXTzwYPzqmbp//3bWTK10evfPHP20b7Lz0ea0ISFOzghYniFaR6cMMNIdxsimF7t5ikYZPtcWsRP1E9Hos/QkZCbBc2AudU5BHiaSNhP7HzwLxofG5x04/sQgj9MD9wqTMXkMgVJXyB6KO77+/yrdO+/PWbZIrX1GuoGel35zwwy9yaNbZdWWzHpkEZ19YUoRXs6nHx3TqbB9V2u3SWuI8t5x/BUrAWgN07b7fbe0ZlILAk3cDSP5xPYDEMO+Bxg9Ilh48DF7DqcbLPN8GnxotGsASIH5QFJk8AEFzgNRaVoHz6tluO2WMoU7ymOgj88OVH7Gau+WhkWURcCoJwpn/YpRBCMT9gwiGzB45XILfioLD5fK/rm00wZ4Bw0DY8gj/4eoSQsAt2v0UWQaDfwf6Ck6OqaAfCmCcgPdnzTooa0WDhYyICNAjVY0+hLSk0KOavnvCk+x7/cpFb/1imdE21Aozb5g0I6iqTvgbYDjEZR/0J1ADhqRUpHP7H2q1IE0dhlyJQbG3H5wyYKKEsZFkAwCCTVG6FypSgRPZjQNoZ+WNLTWgZE9it+RygwQ1PWsy2QNwgmZhC2Hs72+74Gi3BIeQHDdJD5o32nVE2nloFmNos4AOXH7FdTcNv2EZbR8mjnFsc/jHbCv9dkP+j9AfejwE7ntcht8eOBhLYJQi4tID1LEMYVAeGmqwsEiGlaxC1W0bQQsUs8k+jogOTXEsmUNYh3oPIfxwAUM5pyM8EgMTaIWqJ/EMmYOEisgRYKOgGapGmQOng7S/5zFTWCabWAozSzG/Yj7y+0HDb78nd7cGXOVumewzKuDQCr8pdjl3d1ajuQQ9Q5EFcCEEzXEtmOJAHpEovDmNgCjEwcbbI8QpxfwBApIPgUxATJhM4cIaR7ewBviSMPfISdYi4wY7ne0wJ+JI7CTvsdXb0mgI8mGWO9/U5I2GHDBqm/IgBKiP1iF2ZeDUo/gtlVih8h+4h/JpYEqB9DmAIicAAcjGlQJHH/D9/hIYF3hy+38y+CbypiPoh1EJP0eBTEE9o40wCFhISy4O4jwAD9WX6B/KQXB0tRjjizqMO2mH7i//qDpmyNZUKcMHVLz+g6/RpyLWVFTmBItTiPyfZPEy5CNlBGZT7zuJB2418jWrQ0QLgPkAhZXaOoK8wCRSU8Fg8Ml0ATGy727PiglpxB78CX99ZRtjQBBUzA22akMbwOmL/6p9eGUtQ7lACuBcYqswgph3Xdb9up36vTNmaSgWw4Oy3slf0yMrJXod1KID1u8YtAzN9CBSYfMsgfgTsv3poo0jZ7ByG/FE5EApAxDDTMPs4tJhrgN8vqPKZZpj8rNLE8EJBJEXa1yJjQFGZT9AXINZnBRJKNbYPblF4gA40hZYACQo+PCVgDxn68VqZQgWYuiDwvEuPf1QZ1u9x12d1UCfjt2wY++MW1qB2ZH8yzGZRGHEBIoOe2WuvUSVQ6UOJF8d0iOBJ6aiNFXkGxPTs/phBnG1TE34hpCOtKUWL4039TKZqWxjZAFQPloPwL19HjFCcYtpWFokYEDoTEeedCxTti73k8RdfcrlM0Zo6C1Bm0iu7XLlLweQuhYImvCrCTaX0tSBowSubC8CGhJMuUApG3uoJuecHrAUQrwdKn5z+xeKdvb/N7kQgRDcclQEnLYzleXwDrEWidskgFwYcCeXEIBsgjBwQZDDcALloeISWcASSA1gIZJQJbmCqFGDqkEAz1SdksnkQcg3NFRsCyGgbeH9r4dZAkJyNu4F2RAMbMcTP/xL3q0XphvDZcSMZWv6erB7Uyqw5grHF7rN1aFXfGQsf7DXhn6GLhhPYc3zdnh81A3vfoOLPagkVzxk6aFmlfa79jSxWyPa8IZKGOA8Q8wNltOdaoIisExS8374TagrVUUgoylG3HX74epmiNVUW4IzLTnhWZyXfSmgXvhNFPcusgddzbykDLtB3EdYFq9e3M/r5CMsqk/TETAHFXpaGmSOijtAyhENOX7D/EWZ4+tZhxxbAuQJkhx4lJzggU4vqoE4HmkGWIflA8CkoJGvgUs4SSeo0pBbAE2rOGSXnxOfti8+UYTraPvJ/yJSsqVIA2zGvQt6fvXgDYTLZqjT9ZhEsbyueCjLkLplkMGQFCsoXbThDM/zXXQMTNyKAwAK0jODLGdtZ1jAyqAlUcJh3CLj4a0gi2uoMD4QeaCMBhWzA4l82S5MV+f+AfQWZeT/jxMQuBIeTNXnaqE5Wayr1Dsug4TUFuP8CIeey9GvZsmxsJbjazJy/rV7t4561TYl+PcgaX92PQUxQ0BIkvRNHnq7E8Bn6M2mDIwd4jLgxEdVLLC0A3TOBi29ilvghcGaSibUHtAojFCEUaSJuQUgIwSOZLAYlMnOAKUBcYLue6WJ2cgJPQkcBNSz7fe2IV+z01E9+9PsyBWtqFODUv/33B5hwd+x6+q24Jche7gXzB25ArGynMPUoBdtrpG1XYvbI1ZuoCzhNlBgilQGgDvEE27UQLyBblhEMVEjVwzQzNybLBh0j9jm0Oybowm8HcLewmoREEbhAG8hEzZ22pIAAJXSb5TgAmgqql6sT6oaF1ecWNPLh4Eg76ftkCtb0WABNx3Tmz5nmiRDtg39nqZVKgGY9YAJI7iDMvl7vlqGK1/NZIOoIv9kmJYhrcmioJ2DxkOtFfEGiYIOiDoqKJZoAveSE5gJL6hMLPzTmGbGA6UILbFkIP2qYeCsVtsCem8xSI9xFi6JEgiolEFIrPyyjDAm1zEfJmgL8+DLU7mXw6R36sqr7d+xl+H77eenrq3P3oRiK35I7k4qhvvtB9M4EbYHIIiSz7WyRuO1XEjktBrANmyxZILaAmMFwPgVQ1DJM9DDCc0qAQZ3zRHA/9UAwgAQoJtLGzNgBhYJiwh8QCmZJET0HwAXIJbT4tY5RFDLhj5EjaHruLcccv/OeH/vQ92SZ11QowIZL37K/Wd7HeN9eQwYPzD3A+q6jOwiTj7CfUAx3qWcA9qMDc4WCoA6HzQlLALgHNE+D5qAt1dI9cProHNgpCrROuZthGFjWzaR61gxhmqAtyBOPLbP6D+WccWGG0KAcWAvr1Rn0UtaHUTuw7wN3AFyAISi0oXWKMpSE7sQQwkPthB+UZV5ToQBjTYcz1SttAEDI+227Fk/T8GMzDawM3cQqsnbcgGANHDdpXgB+usbLAHYexOCE7akMA8JCVrczM16iuQPoHJs/GfbD2lg6WLsO4SVRR3LKKUAGfcIGA3AIUDRqlTtfhyggmbIOaBFSCNzTwxbWgD1rpoAZ4S0HDCjB7ZIOkzUF8GVAz9GCPmtxfAAAEABJREFU3B+7memep4AkVyL6J06PFLDlLYsCIHmQCI64i3EB+3iQKiLp6wpTQ9v9jTowl3gm0MpglfHOxLrR0MN3Myx5lBMDOpC+GiANRQwRtkegomZ1PjCifwA8EHLmpJGWbUKd2Rj8nJ4hwEmY27FPNPgI57Qc1AJGEXYqw6LkA759zJvXPelj590ny7iWXQFOvPSU3c3kP8Xz/4YKQMYtBI4dTd+bWKWBGLw0nHhrlsGTeNKCkgeCygKQ7TIL3+x1kjjh1HOY/+KkLbKGWBVi0o5GEQsRBshA7QxAAM0NILUDFk1uICBgBH4NTT7VCmchHNTJTJPqLJpKmrEdBkvTsT0ZWMEInYvFaWbOU8J3boa3DfNBdpJLZBnXsiuACe4wMn0h0NoyuifcT/MPc99wlyErgAkvxPLCUiANx17KYF3AFSgzBbKFePKWpF62itAMBD8AFJBSSSNAoYc5XybNUDlOACAE0T4I2sneLWmAEfgpaggljs/8PrMAhuhzCBzUYBiTstTCNSBeAInRUoQWDqKhA3uRbO0KYHj+ITT5kfYBVIOgPc3rKd0tf1gEWuaDmf8jNUMFsOO+bn3yA/Iu7WMCFnGUrd2UfnR2wh4QNhay+RN5A+r4MBBGfBmcovO+IYDRQKII+cDWd5kQkRWKoKVWb3Ba+sB5Q8qhQ96YFAoKAIp1ZUXPAfuOlOgUjM9BssxrWcvBr/3U5vVW/bvDhJ2Y9lWPA5DS0RIUNm/A1BMUQmnX9mIpHXH+ynSxNGwMLWD8FYL5zhIAX5CVwIbMDi/xmZ2AyNnjzzoiWkrB5rEKIUu4hJAGnBjE5BGzB+BMKsjoLQGljKjBbMxIaY9g9l1lLSlAiQhMY7sV0MbMNGWUndC14CWjNqMshBJy57XMkvf95Q9t/rIs01pWC5CH7UFouUEw1wM/gH6rR/oM7HIIWeqw0jWw5As3YQHZuPFdj8dWlfMacSIlLMFXe3aAOMEet0zyWRUGE8SqevAdUIPCHJ2WBQJFfAjQzvYoJkgMCkeJIBJ1N8Ie8zYNyPZhScjOMeOkQWYAg0TwgMWkQYMYwBTCMAVS2QaNp4qC4hYUp8IKbKUKUNMhHvh5DEAXwOAuHpd4XN3Pi+9FloY5xku8TgCwBwQR7Fmmg3wNUJ8pRWai4O16BIdpL8AlVAyVYFwfDKKWsb739rFtWLexbIKE8QqghzMFxIXLn86RP8vtM9oSTPbm7wEuIEZg1pCcIErQOXnqCGvBOTaJMYn5o1+xk/2hLNNaVj6ABXiHw69D2Kzt219nuTXuI8+vqP1XjwcAy1jdXtERBKAVwCwLRVbT93hhEGVi4noWx80QS+BxZcAUEnUBUxJLBWdYuDUjjc/iMfY55r1TypYLdNjd4ACYOMd1KONmoMji8VpNAwsrwC1o+d6x8nXhcw1em5HObpH8gUMAjsLYnAX5BFZDwHF4bZTwPjumndn/U69937JxBJbNArz602ftZf7+cQzyfOdXpE/0srQCyPkTIVgAQYX8GuzggQu8cAoYi0Zk5mXnCCSf7uUFo+xN4SRrFU77sE3LQNBwGbA24SgaFhEBBqDvPAbGRWUxikS4QeIAH5Eq1Q71xQRcgD7J2aAtcQtMnVCHiElj90kTAIicVJqZwbS0KIgGsjmJ8QtlmbKBZVOAcWkOK8H0IcDDXZ/8Fi1dLARZPNAx7ye6h51fOJipCep1cso4WBxsFEVxkHUB99XCEA9Bn3ozZyLxC+3eqOgBmMtkCyMLQI7P8h28takbAk/k7igYoPPMysAmtMyKUSagYK+nAfOI7Px/M1qDTu392XvMIOzqgBFxAGqaio8p5XybmDuXli0dXDYFMFP/YmG5d8Cijfv7SPtC2KwCFgaGQhI3hz22hF7B9gF/W6J0jFyfrdygCKMKyMJew2mPYpkDf3iiRk0NbWDNB8QR5wAPnDVgcUPOrETZJyWSBEgrqhJTIoWl54b5vY8qAD8dCkUNbMQnT/LkyRWR342DioBbYKqJVx1xy47j8iJZprUsaeAxF53xyDLc9gce5Q8C1UsBAg24GZHWYVcDEJI+OyiBACIFzO46MPKlcvc7p5+dH+wCUBL8i7sFniOoolAMzn9Baxd/BOQRJAdQytV7iZOziREUZq8YAhpGOufIQyEshW4hj1RAAyDEK4MYPGuqDWiLqR+dm78OpjDTxpbnG3u3Uir7vfz8V/+dLPFaFgvQzWx3UO2BnhC+m/9hZfcPzLYpAIGUCAALtx4COXVqL0h7QtiYwR2j/uK8AKC3jUS+3zCW4JAn8oLZzS+OKXDIH0sD5B+23ncM6IcugXUIzAeKOZHS2wEUiiFkFIIauiQFSji0+2hjN1BBkVH46AhvNgUA5MUH8/9tdrCRtkdpMqxsgDhg61AA270Hg3HvuD6E1vI2fLeDOg4IcZ95zAXT6ameU7Xt18zBAaieUhXyvhrO8QOkk8ASyi7vktgN4MQ8Yn4eF0QXTyLg61BhRTNH13nlUDkAjFGCOtvcg7sWlUNWdYXdQwOzWuMgrhH9M/yaytaw8ZAwpJ0YfAJS06B0UDEGhcxpul+WZUgHlyUNtLLvwVHZ8wAwtzThUALQuT0e4AAHDwzLwJWFytB4Pw7jhIHE+2KSc+slWVqKBmBSYs2vgx9u1QXNsrLJhpVGteohcf8Kj64tx0cVMoeSBXNNYtsAqvtO69aO3GHla2NL8TqJ1JKpIAEp4AtkEOD1MejoyVLGFlT0GYy7YZppqWJQzc2BtCg+zex/we/+xYws8VpyC3D4xz+4u0XeT6DfZsTfgz3qAmUXBn7kxtvA0IfrHcFUAMVoUMC7tQnuYO8yGoIuvsvRkev1A6cIqqOCGuaf+D3YY4kBISxHk2q4GQL49ONCCqlPkxzYfZSYYbcgvIYnKHyTTxtHUNIScsLn8KsQglJaHwQtjPpBRzIFHrLg3fnEC1irJs8YcrGvfblLZQnXkiuA5f4vikCOplUC6SPPP8rBNdwCyRw5drzTwvjjQfiO+Km7hj4TSG10ELc0/QzZJ0bOewpAAxLPwsQhYuf9es5eWV2E2clJozHd6Xwd1TSRQtaqD4LIHBlevUEV3gPTJxHQQFVZObBikb02QCbpdERPGSs4iChPJ/FUEefEACu6gdWtAMh5+1IvwB4Xdm/W+Ve9+tdG2zcDvxjkNKhe2VPWA7iTE2gfnN4XSqIheJL7fG4AEjzQw4qn5w4S8RmWbJW8nUgMixsMITOwbzysEkMIkC1g9oCiR8ArBc4AZJqqbA0mk6gj8lQYWTgITQuVECXA76PghT6izD6GyiDRNAd1gbfLEq4lTQMP/YsLZro7d/yB/egz/Y73wI+7vRLxo2AHXqyvLVm/tBRe5xcRrx3AfOcoCTt324s/ZO3ApHZuysWxPboDZdYf5H/SyNnU41NipO8qgBMhkMgO4riCgETXQV+qYhjpHYvOSW6qdy96xxEgLG9RQfWQuQ5Zg/aY1UCGspMGOIybGjj3SYb17l3fePpht8sSrSW1AKO7djrA/tkzLIKUNvh4PWs3IGH8dCFsZt7VLYMG7VvC/FvgqMRlgQx657+neTVF1O8wjgRVrLcIXtSrXpL3sf8+MDo6yDT2bXR5E+4tbBpXzoqH54aLIauQMKH6AALGFSj0SBDO2TkszlJHg2vn/eiIIkhZ9ggB/oYKzYjGikplW1iB/ylLtJZUASxeOpjWsrgvF/r3YPcQ2mWqF1F95Pxk5qQ5BnAfN2BfEscJtE+c+FHqnOknV6D65L4giMBN83nvKkjiE2Xo5ZlOak8aDV4PLIGy8p+9dkg2oDAeIG2UkBF7zon3kVVADEEIG7D3EKEkKpPebELGMGZbAKISgEQcQZd5MYqmaVavAlj6dwjbb2Dyq8Zu7hk8jZdxnd/v5hwCyl7/92CRFqD6ENgUbBti+qRz135SkPKqUP6AwI8PdGQIVv2fXHzAmESox6k/Gn2EGhPnSeCOQ5RcRUZ6DhA3ZI4xoOPEMcwQYFcyWMUo89rruPSYKycnWLVUh7jggATf2NJANKEkmiYkmnqw+BT7KkuwliwGOODDf/a4qsOv+URNB30oxD4LIPzeVg/Pm9i9seNZNXOmUK29Kwh3QNJf8t8su/DdoqdoEZMw3/i1w9r3GRo0AFf/ILjoVkPZG+AxQQolYFgJ348tTpAgEaFABTBUl/mJMxOysw5YUNLq1ylDxk/VJZyc+rjBy1ssbieHkmktLOU86NTNz1qSy9ItmQUwgOfw/tIOGuncRIDc7RzVFMFeG1WXcAXeHha5foq0K80Jn4pUSbqgBYi6AE14KISPefSJ4Dyhzw6iNpSYLMbFKmHhsT6GpvpIOG52nKXhlBBgTDGzRH32hNNNcgyRTCwtIV3hcDqUi8g4rkFEZqThDoIwOCcIOMvdLEsFSWRJFGDpkMDUHMLUjoFdIHqIqTO4fG0UdFKfyvUBofQwby/8Gt3AZPlw/Ffy671JBIeoyTorUMn+DQCAxyV/rC4vn+7t9zRmins9iNRv9cwd9kF9GHiWGAfIa8uJP3ZmoKex3rxCQ26KwLi/4zWr8J5obgXyx1sniTjC2DhABBJK4lCJX5ElWkviAva46KLh9vdu/wPzkkOafgoVVb+k3mcV5nziEhgbBP2bHHp3A+KpXNC7+lkAwf1j94Xb+OpBHzd7XN3Dh7z2UYJ7WGdx68TjOmc4oHx/GFbEP0n7FlT1XJKP4/oE3phGLNFTQ566RAhbSUBDMMGqBwvgNS5l6Q0obdx6h0ORdVmfsnnzv7lTFnktiQXYbvaRB5pwhvTzAHq6wO/VIVzi+rmdw/XhGYuXf3vhi84Fir2r4Co+L9bLvb1iUIR+lSBCsn4swVtP/RC932n693cm8WvtGTRperW4tx4ROoR3iPeBUMiZBH3RySfU+sQKn2Zm+EK2vzGtRSN+/WlNY9Yp3BqMoQ6wFA4L06J0pI5xWDXqDnpvIwfLEqwliQGs5H2IB3etC5SlWo8Fau5TuNQHetwLfermibv2Y95dEXqqV/D/PViMrR1TQ0neqN7/bY+vM5l+3p663H76rw0GM9+68j/q/VqynvPu+iQ71RMNr/sle++B5uP3t+Rie4cRa1wkSoJCAulz7geH1wDRa9TTvhSYRPY8loFEEz1HxZ2Fdx0zKElhI0oPK9O6GOQIksjHZZHX0iiADA6D8MnKCwjX/X3crx7xs8GjttGj7QHixO/3wq8hfHGLEPP8e+Mdwici9GWrv7x7dvRPn7l18453P5Dvee3b9Nt2gz+MdeVMv31PHz3HPvNEE+XLNaJGzxG8skxCGMrDSCiaqCeIhxVsOorJo8hSxxgfJ2xaZCicffy1ki9Q+suVZZ9tUGVJWEKLHgPs/Ud/u0fK9Vq/wE4bETqbNXzcW58NAP6NHT0x+TlJlNP4mKhf+SnCL9xN0I2bzKCetmXDI/5cFnDtf1rdtTbjt9t3eZl6hMgYwOMDZ+lxsZYAABAASURBVI4mDyOdoMa00fuOJboAengYVytE9bHx97FrOJGbWGIQLi96i+Lzwe/dtMvVsohr0S2Ahcov8UIPGzcI26I+z/AIJjXAn6BpODpIV8AYXd2Ee3lVadJ9NpAHdr7rPbYj6rJ5y4bhuaIzCw6iXL5J/6/d/PrzThtf2DTpIzWXnZMXCNhEzg4kpyozWggvxSsVNpFxohGRVcrkiaB4HVM7NrM7twWbhOkhz53MdcqiKsCiB4HmNw/jxZu9bi/Ot1Rn9aD4o8MyAXuKY/bOBkoO8RaHWPy6AW0wazn9I2oJUITma/ajHrhlwzbn9Nd5XKx11abBFVruenZq9dM07CViTwaIHseUsAs+nyppf02pjD4FdQVnR1JKkTMklItBMsGQU0W/Iwkl2r5YFnktqgvY879dtZOFSV/xHdzyOjypTgI9YOzVsQGhwP3anG3s7kAC8SVBrYupYGRXcHnqZ/+/dPa+O495oH5+Ide+p49PNSvwDpgAyp4ziD09lKCmBGVF+nkEOkdonyCCUI/AOHlR4qaEY0yca7Ln72/Y4TuySGtRLYD94w8nSIqGjxKesXrJlu3XRSc1gZ4PMFfwmcvxK327RAAoUUVjMPZXd62bOXI5hI/1hVMGv2ew3Vt9Ig1LgN5rSCDJU0dONKGo/WKjEpeeZZTI3ge3ABEekj4Ey9DReyaZVV3US9EuqgJYpH9UhEjOtCFaNmRbfQ3IJJA+maSBceUtQu3SzAWBfkkerT16Z8JPjxoe+ZU36qws47p80/ACC+ffyjqEc048bQ1XkD1cDCCKpQY2r3RRmkZrMvCCsU85pYvA+9ARBQpaTvUoWcS1aC5grwuv2LHI8B8U4xGYyw/ZZF+cxBGRP34xTvUQmWP0EmOlC0hh8kuKkr3DtrbZbrlzm+F+yy38+euAM8Zn2Zf7D7xODBvUYjylOizlpJJ+1hnj35L6xjb1JBjXoW98JFZcuNoRxXY0u9v7T91pUQZLLpoFqDo4UrwdAhx/595UL+M6J4C5fq06ZwEmeX9KnuJltn/HGTUolvrDphkeNU3Cx9r5qe1G+8rX1NITS50GLn5BaXcN4rc1JhSylU3UzT17h4gC8gKYTkZ1VRjNrH+ZLNJaNAWwci7Mfw3z7dF8mVfyDYo3hR6xQB9N1x4fCFg20MMw/s0rr30LAZupWh87VnN7X3OkgULfrUEr4dxBRoe8wqSWYCNzJJH6PGGJ/oRcHQsDkpjFM6BMohlb2hbNDSyKAuzxh7fsbMDO82JWHwexgCAlJHF5TOwJtDjKFzEdaTXRGCrirN4e4ROv375zy4bBpTKl62826/+zTf2KGj6/BBxNcpHb9CgzazAAImicHB/vSa4cJeBjqy0854Qz73m8LMJaHAug3ZGRt9cqPanDTT0Hc8V95/CFb69Nj9tLX82L6wFJ1HSvv+G+bc6UKV9XbtQv2Bc+hzudXlwnlxTCP74kdwMqc26BOsI55M5NwO7IdBsS2YNlA40cKYuwFkUBTLhHscwbNG+mejlas1DpU4dxJfiB3jkhMqkBiF9rzREgoGhltmvKcbJZi6yA9cP70tvt3/L3k05C5xIEiFW1HyuTw/zzouTBaWQmIDEpLadQCF4CcVHcwIIrwK4X3vAEc3y/6DAtTL2PVqrxD3S17rvzJiaeVULt/b5GgZ7CB0DUbrjppHVflxWybt2sI/vH/RpDmAgCWZ2k+U+Eg2tcbxxpohPLJJSkjxP8eboFRQubPueYc+99gizwWnAF0K59pbN32lp6DMAL61Hs8f5cp805PCw6oXA5O4PduX1mINd+ceNwKiZrP5h1xUb9kgnyDOlJySIcLiHEAGjmAzJ25Lo0RJVp4mqUNzwQlGhPY/r8SlngtbAKsBmkKz3eo383+dqbeWF0E+PdA/jhrldn3cz7KtGmhR2DgXC/KSt0PfIR6V22i79BW1YcICrcz31Q60JGuRjjZwozBXH3kLyalNmI6vUQyyxOcOh04daCKsDuO3zpRVbNeqwLM+r6HtayEbTn+M/V7n2pj9yR3k2IRhe/ytlfPGWbr8gKXZ82rKJJ8hrubHXquESKGHKMhkX3+X4hDI5BUY6YTp4hVZ9QjDhh56PO6RaUL7iwFkDbV3lQh9Ko8+F9wPL86F6dPxVB33zBu9vXPiD8xg0bZt4pK3xddrJ+3n6MixwGVI6mJ6PQWexRMyjqRNiekO6egZbBa2EESr2iWo6XBVwLpgBPu/ArOypGnyYf2uzDVlKkeQ6MslJb/Wog6nWwSafvhI7p98DM3SirZNVxOskCgG5Syk49pWQyvyLSG6eiE/XEEIkanU4ZHBI2l6M7/tAjzq87yQKtBVOAdlx/U9hp69fc7i/f6o2bMdgxO6Ln/8AI+ELkXirz+6Yk19ywsf2ErJJ15dv0Hw3kP59ooJIQ5EXiKBREv0qf4/IKBN5a5sc6b8AxFAZQ4+7VskBrYRRgM4efHNdPVK99G1d20rN35gRRIxojwuQHhVvm0ECahZk3yipb3b1yugn7DkcFhTOJavz7Ufj3WQMOHvUkE595G97S/9SnnspvLVQwuCAKsOsOXz2k1sFj4e/9et9+XT8HwXraVlC++scaaJ8QEuPQBiKF2nzk+o16o6yydfVmvTNLeWffllY82/WLHVb3j4QGAgbmBPwIHNmfSC6k+gW1VHY+YoGCwQVRAKts/I7/i7zCx13eB32TOMAVVie7XyetXYwZEnv+7x2m5lRZpevJu6T32c74aq8Enu9LT2H3aWURD7BApE4KqREAFl4pQ6N9TE6UBVgPWwF2+/2v7Gdmfu9Jxy5LvE2AQDEDYF7e72PcNFqpdEKoi6jx7GtP1mW/ktZiLVQM7Wc50eO82PEUfiQ+bglIiSi9QgThmZPukhPIvAlFDnzpGaNnycNcD98CdOlNk6qdekNHb/a9q3ZeRS8i3NRz/ueQANz7zj3r2/Nkla+rTtLP2e9wSV/68DI4X1Lf5VE46mlTIp4e8m5lSkj3ANpY22ySh7kelgLsev5Xn2M7/rn074HvS5j2xES3z+/7GGBO4P7/OeUwv/eWaSN5LNYaV3mLBHc56G/ady0SJOLP5imgX/LIMQIPDOe5ilIPOeRhWoGHpQBJmzdF6daDvuKj1xzta+okq5f+9l8oQdxaGPDXN21sPyVbybruFP2a7fLfm+xwcVPQX7aylH6wiTeRC2eLaQBDGjB5YGbJMIaHsR6yAjz9nG/sbd9g3+RTdb3nD5SvHAhHBIF+mWadQwIdDtK5wFDvs2rf62QrW49+hKWFol/vHxeZ2y3BISG30JFC3/IxuJR60xEyZuh02MFn193lIa6HrABtSm+Mnn0v5ZAI6WkqGz9jx9e4TNuE5DHx/e4TrND5rus36G2ylS3UCczyvabqHGZWexSQ0b+niMXRQfpRWoHqAaLTy3nhcysi5ZPlIa6HpAC7nf/tvey7PV97/+7ovri/nysBT8w+b2JKZ5C6wxrceP2G4QWyla4rrU5gUv8w7vcmvUzaCT0G0B5QrX2yFMVTn0rF1+0tRx10Tt1VHsJ6SApgqvkOXlqz9OZ93g6XueBuTrUZ3ugkE3B6N2ZsvV628lVKeqsJ/PYQbO1BMloG6f9COSI99GmEHiH2DSe1yw+JLvegFWC3c795rH2PZ85H+Nzkp3mnnFgA7S2CM99lbjiLyLtu3jhzs2zl65pNhIePd6vIWeSx3QPwyT2rKMAC6ZXDrUWh9eV8pANfeFb3oLuIHpQC7PaB27czQZ8kfbmHbrzptTac2aSzd+6NgW7MwwNuvOFH7dmytriuPkX/0nbyf58YTHSM+OXQ5jJl8dtc+2JSYAg8zi2CoUxn7nNuXScPYj0oBUh3/ehUU4Dt/CJJGuMRwqeT8ZCc05Q8JtDa7/YeBu7HrbS/sVIInku1BipvtvTu2720kSyVwIJK/7v1WQAPkN49aPYiAoKHnWe68qDAoQesALuf/a1DzNQfrnEJ96B3iX/h3gWEQvS1TvVaQPyL4tj6ppstD5a19WPrig16V0r6KmePz+WE/Xi73nrWcKGTZlNOpXVmkWME8oYD3zM+4IF+7gNSgF3P/vvHaGo2O9IXs/rw4cU5/iHcOh/Z6/2V9rO3XHc/deMpwz+StfUT11Un6xX2u73N+wTCIQRjPk+AoqpBLvXk0GNBJ9nWfnpKunC/M+t2D+QzH5ACpLTte0zoj+jr+hOWTwR7kzBVJKqA4RgmfX38cl9eNzP4bVlbP3Ndc4paNF8/3Y+vqz04EEa1BqhWoz5QQggsE6eAiqvu1NT8Bw/k8/5VBXjGef94sgl174B3g9OvTuvQPv9v+tw+LtGqEcUG5afoPbXJx/2kyVxr6/7rnlk9zn65b/aXK6mBEYE1Ij0M7FDAxLW6BegtAWcnH3rAWflN/9pn/UwFeMbZtx1pn3Is0jz3+OnHzTyDkmZyqn7wemQA6uQwu0362yupsWO5162b9W4r9h1tP999fUjImxQNtDqXGvrlq10eOTqRsmsEWu83Pv/08c+cN/hTFeAXLvj+swynPcXn1nlw57P44pItHoHw2MlQ5j506blM7vfffv3G9tOyth7Uuvokvcl+xldWZ9Pyucrp5U4Zj7JKPC9hbSXSQpYJFHMKS2ouPOC0usdP+5yfqAB7nfW9HevYkKXq19hQ6SP+voffmftzp+gBIR+qKzIZ0f4nFvQ9IF+0tu6/rt2oViHVN0gI2EWs8zZj0INkghjHtQmDgu2zj9fbo4+94Nz69J/0GfdTgKdf8A8z41TOsp2/vQ93SJOALwX0gzyfY9Em5t8HMIv2p2T+99c3zrZvlrX1sJYFhe+3X/S9zhvQCUHUU8QoElZ3A95u5jEA2cR4jaxieVQ3qh9//ln37fIvz38/BRjmbTeacHdRvxyKTzOYTOjsGzxjztv8NE8i8ifNS66/e/3g1Wtgz8KsqzfqSfar/vm8KloUjSZUrAlHAOY/96kCHmKPklhaH5PzzMf2O+PeJ88/948pwO7nfu+1dp4X9P36cyXc8PN9e4rtfA5JdFQiUj6fiGXf7JZG7zp2a2H3LNUqP2fxQK2XTCB1DUKxhP/v/QOvdetTapxvGGUYtxCPLbrNH7/gvPqo/rwTBXjGed99Sar12JTdfysbuuaBPrUHdeOafdmtfp92+ChX+UI7GhyxZePP/ZOsrQVdW16n4+s2pZfZb/0RH0MoPmY5iDUlgkWohiOJdZI8OIeAdDN0mT5lNKof7M9LBdj9vO/+vJn635F50C4vt+bYs6d6gftjaYxCg1ol7aHg+rnxbHvcls16r6ytRVvXbpQT7Mf+ryWQv0m/TfVYoMcI6iRejw3KodRBRy+y1z5nVlLJKNE9zvnuf1Zpd+E4zppav1ZaavyyN7j8cfLh/pxmmxoQ/7y3G3OvWYr6xI2bhquum2ea1787vf4nkzGE6FPxhReviLjPh/JUz8ty9ate+iVL2W4AyKBQBBmKAAABz0lEQVSW0qWD057nfv9gixSePJmEToDHyV2xuwPdE3cJ3t0agQcYSXLamvCXfm05Rd9uEnu5/d3Z22WvCdQJ5wKrBJWoTyMDKBKOpG/Lsdi9L07Fx7NUb1t1dy8e+TulI9yChPl3RbnN1OFlN67A6R2rZV23UT9h2/nfmuAv87qBOJtIHCGMUEDnEwqqxLQ9HpwONMc+eHwP5CT1qfUMAznQMtpXe2BHo0JR9LPjHw0OvX7jcNX18K20BULtlk36Ytu6bKmr4smZz6rsiVg1rrLugWENK15qeVxKRX4g/XV4Yh6v7/ZGYqaJxmQLDLIe2Sk2m8k/EXi1rK2pWYYavtekvI9J97oejO8zAwdjomYvfqFbTx7SDRbqDy7WCYQTbL15/Xq80p7DfFeUlF960ykzH5W1NZXrulP1lus26QtN4q83z30bc7ri81l6BNE7jv3aRqrj8ynoZ5157y8Vya+xgP9pHvmLD/RRvdmcyZaayiU3bVi/aDPr19bCr0MvqDO33yvHm7SfbfnBk+yppxqwvz2ajs0EXG253Xuu2UBrMbeeeXp9dE2jnUvN99y6cf23ZG2t+qWytrbq9fDbw9fWil5rCrCVrzUF2MrXPwMAAP//z9dnYQAAAAZJREFUAwCDZN+FnSK/OAAAAABJRU5ErkJggg==";

const CLAUDE_MODEL_RE = /(?:claude|sonnet|opus|haiku|fable)/i;
const CODEX_MODEL_RE = /(?:codex|openai|gpt|\bsol\b|\bastra\b|\bluna\b)/i;
const GEMINI_MODEL_RE = /(?:antigravity|gemini|google|\bagy\b)/i;
const OPENROUTER_RE = /(?:openrouter|open[-_ ]router)/i;
const OLLAMA_RE = /ollama/i;
const ANTHROPIC_RE = /anthropic/i;

const PROVIDER_ALIASES = [
  ["claude", "claude"],
  ["sonnet", "claude"],
  ["opus", "claude"],
  ["haiku", "claude"],
  ["fable", "claude"],
  ["gpt", "openai"],
  ["openai", "openai"],
  ["codex", "openai"],
  ["sol", "openai"],
  ["astra", "openai"],
  ["luna", "openai"],
  ["antigravity", "gemini"],
  ["gemini", "gemini"],
  ["google", "gemini"],
  ["openrouter", "openrouter"],
  ["ollama", "ollama"],
  ["anthropic", "anthropic"],
  ["grok", "grok"],
  ["xai", "grok"],
  ["kimi", "kimi"],
  ["moonshot", "kimi"],
  ["z.ai", "zai"],
  ["zai", "zai"],
  ["glm", "zai"],
  ["qwen", "qwen"],
  ["deepseek", "deepseek"],
  ["mistral", "mistral"],
];

const PALETTE_HUES = [280, 248, 215, 190, 160, 140, 88, 52, 28, 350, 318, 265];

function normalizeProvider(provider, model) {
  const cleanProvider = typeof provider === "string" ? provider.trim() : "";
  const cleanModel = typeof model === "string" ? model.trim() : "";
  if (cleanProvider) {
    if (/(?:claudeagent|claude[-_ ]agent|claude)/i.test(cleanProvider)) return "claude";
    if (/(?:codex|openai)/i.test(cleanProvider)) return "codex";
    if (/(?:antigravity|gemini|google|\bagy\b)/i.test(cleanProvider)) return "antigravity";
    if (OPENROUTER_RE.test(cleanProvider)) return "openrouter";
    if (OLLAMA_RE.test(cleanProvider)) return "ollama";
    if (ANTHROPIC_RE.test(cleanProvider)) return CLAUDE_MODEL_RE.test(cleanModel) ? "claude" : "anthropic";
  }
  if (cleanModel) {
    if (CLAUDE_MODEL_RE.test(cleanModel)) return "claude";
    if (CODEX_MODEL_RE.test(cleanModel)) return "codex";
    if (GEMINI_MODEL_RE.test(cleanModel)) return "antigravity";
    if (OPENROUTER_RE.test(cleanModel)) return "openrouter";
    if (OLLAMA_RE.test(cleanModel)) return "ollama";
    if (ANTHROPIC_RE.test(cleanModel)) return "anthropic";
  }
  return null;
}

function resolveModelProvider(model, provider) {
  const t3Key = normalizeProvider(provider, model);
  if (t3Key === "claude") return "claude";
  if (t3Key === "codex") return "openai";
  if (t3Key === "antigravity") return "gemini";
  if (t3Key === "anthropic") return "anthropic";
  if (t3Key === "openrouter") return "openrouter";
  if (t3Key === "ollama") return "ollama";
  const haystack = `${model ?? ""} ${provider ?? ""}`.toLowerCase().trim();
  if (!haystack) return null;
  for (const [needle, key] of PROVIDER_ALIASES) {
    if (haystack.includes(needle)) return key;
  }
  return null;
}

function deterministicHue(seed) {
  const normalized = String(seed ?? "").trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return PALETTE_HUES[Math.abs(hash) % PALETTE_HUES.length] ?? 280;
}

function buildMonogram(name) {
  const clean = String(name ?? "").trim();
  if (!clean) return "?";
  const parts = clean
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  }
  return (parts[0] ?? clean).slice(0, 2).toUpperCase();
}

/* ---- Safe React-only Question Markdown renderer (zero innerHTML / XSS-safe) ---- */
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const MAX_IMAGE_DATA_URI_BYTES = 262_144;
const SAFE_RASTER_DATA_URI_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/i;
const SAFE_MOMENTO_ATTACHMENT_PATH_RE = /^\/api\/v1\/projects\/([^/]+)\/([^/]+)\/attachments\/([^/]+)$/;
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c)/i;
const STANDALONE_IMAGE_LINE_RE = /^!\[([^\]]*)\]\(([^)\s]+(?:\s+"[^"]*")?)\)$/;

export function safeQuestionLinkHref(rawHref) {
  if (typeof rawHref !== "string") return null;
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith("//") || CONTROL_CHAR_RE.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto === "https:" || proto === "http:") {
      if (parsed.username || parsed.password) return null;
      return parsed.href;
    }
    if (proto === "t3-thread:") {
      return parseT3ThreadHref(trimmed).ok ? trimmed : null;
    }
    if (proto === "mailto:") {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

const BARE_QUESTION_URL_RE = /^(?:https?|t3-thread):\/\/[^\s<>"`]+/i;

function trimBareQuestionUrl(url) {
  // Count once, even for a long run of closing punctuation. Keep balanced
  // path parentheses and brackets (including IPv6 host literals).
  let parens = 0;
  let brackets = 0;
  for (const ch of url) {
    if (ch === "(") parens++;
    if (ch === ")") parens--;
    if (ch === "[") brackets++;
    if (ch === "]") brackets--;
  }
  let end = url.length;
  while (end > 0) {
    const ch = url[end - 1];
    if (ch === ")" && parens < 0) parens++;
    else if (ch === "]" && brackets < 0) brackets++;
    else if (!".,;:!?".includes(ch)) break;
    end--;
  }
  return url.slice(0, end);
}

function makeMarkdownReviewCommentId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `c-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function sliceUtf16Safe(str, start, end) {
  const text = typeof str === "string" ? str : "";
  if (!text) return "";
  let s = Math.max(0, Math.min(text.length, Math.floor(start)));
  let e = Math.max(s, Math.min(text.length, Math.floor(end)));
  if (s > 0 && s < text.length) {
    const code = text.charCodeAt(s);
    if (code >= 0xdc00 && code <= 0xdfff) {
      s += 1;
    }
  }
  if (e > s && e < text.length) {
    const prev = text.charCodeAt(e - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) {
      e -= 1;
    }
  }
  return e > s ? text.slice(s, e) : "";
}

/**
 * Compute non-visible source character ranges in Markdown that are NOT rendered as
 * visible text in the DOM (link destinations `](...)`, image syntax `![...](...)`,
 * fenced code delimiters, inline HTML tags, reference link definitions).
 * Used to avoid counting matches inside URLs or syntax as rendered text occurrences.
 */
function scanMarkdownLinkDestinationCloseParen(src, openParenIdx) {
  const len = src.length;
  if (openParenIdx < 0 || openParenIdx >= len || src[openParenIdx] !== "(") return -1;
  let p = openParenIdx + 1;
  while (p < len && (src[p] === " " || src[p] === "\t")) p += 1;

  // Destination: either `<...>` angle-bracketed or bare URL with balanced parens.
  if (p < len && src[p] === "<") {
    p += 1;
    while (p < len && src[p] !== "\n") {
      if (src[p] === "\\" && p + 1 < len) {
        p += 2;
        continue;
      }
      if (src[p] === ">") {
        p += 1;
        break;
      }
      p += 1;
    }
  } else {
    let destDepth = 0;
    while (p < len && src[p] !== "\n" && src[p] !== " " && src[p] !== "\t") {
      if (src[p] === "\\" && p + 1 < len) {
        p += 2;
        continue;
      }
      if (src[p] === "(") {
        destDepth += 1;
      } else if (src[p] === ")") {
        if (destDepth === 0) return p;
        destDepth -= 1;
      }
      p += 1;
    }
  }

  while (p < len && (src[p] === " " || src[p] === "\t")) p += 1;
  if (p < len && src[p] === ")") return p;

  // Optional title: `"..."`, `'...'`, or `(...)` with escaped delimiters and unescaped parens inside quotes.
  if (p < len && (src[p] === '"' || src[p] === "'" || src[p] === "(")) {
    const openQuote = src[p];
    const closeQuote = openQuote === "(" ? ")" : openQuote;
    p += 1;
    let closedTitle = false;
    while (p < len && src[p] !== "\n") {
      if (src[p] === "\\" && p + 1 < len) {
        p += 2;
        continue;
      }
      if (src[p] === closeQuote) {
        p += 1;
        closedTitle = true;
        break;
      }
      p += 1;
    }
    if (!closedTitle) return -1;
    while (p < len && (src[p] === " " || src[p] === "\t")) p += 1;
    if (p < len && src[p] === ")") return p;
  }

  return -1;
}

function findHiddenMarkdownSpans(src) {
  const spans = [];
  if (typeof src !== "string" || !src) return spans;
  let i = 0;
  const len = src.length;
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  while (i < len) {
    const atLineStart = i === 0 || src[i - 1] === "\n";
    if (atLineStart) {
      let ws = i;
      while (ws < len && (src[ws] === " " || src[ws] === "\t")) ws += 1;
      if (!inFence && (src[ws] === "`" || src[ws] === "~")) {
        const ch = src[ws];
        let run = ws;
        while (run < len && src[run] === ch) run += 1;
        if (run - ws >= 3) {
          inFence = true;
          fenceChar = ch;
          fenceLen = run - ws;
          let lineEnd = src.indexOf("\n", run);
          if (lineEnd < 0) lineEnd = len;
          spans.push([i, lineEnd]);
          i = lineEnd + 1;
          continue;
        }
      } else if (inFence && src[ws] === fenceChar) {
        let run = ws;
        while (run < len && src[run] === fenceChar) run += 1;
        if (run - ws >= fenceLen) {
          let lineEnd = src.indexOf("\n", run);
          if (lineEnd < 0) lineEnd = len;
          const tail = src.slice(run, lineEnd).trim();
          if (!tail) {
            inFence = false;
            spans.push([i, lineEnd]);
            i = lineEnd + 1;
            continue;
          }
        }
      }
      // Reference link definition: `[id]: https://...`
      if (!inFence && src[ws] === "[") {
        const closeB = src.indexOf("]:", ws + 1);
        const lineEnd = src.indexOf("\n", ws);
        const effectiveEnd = lineEnd < 0 ? len : lineEnd;
        if (closeB > ws + 1 && closeB < effectiveEnd) {
          spans.push([ws, effectiveEnd]);
          i = effectiveEnd + 1;
          continue;
        }
      }
    }

    if (inFence) {
      i += 1;
      continue;
    }

    // Inline code span: `...` — rendered literally, do not treat `](...)` inside as a link.
    if (src[i] === "`") {
      let tickEnd = i;
      while (tickEnd < len && src[tickEnd] === "`") tickEnd += 1;
      const fence = src.slice(i, tickEnd);
      const closeIdx = src.indexOf(fence, tickEnd);
      if (closeIdx !== -1) {
        i = closeIdx + fence.length;
        continue;
      }
      i = tickEnd;
      continue;
    }

    // Escaped character
    if (src[i] === "\\" && i + 1 < len) {
      i += 2;
      continue;
    }

    // Image `![alt](url)` or Link `[label](url)`: hide the `](...)` destination span (and `!` / brackets for images).
    if ((src[i] === "!" && src[i + 1] === "[") || src[i] === "[") {
      const isImg = src[i] === "!";
      const labelStart = isImg ? i + 2 : i + 1;
      const closeBracket = src.indexOf("]", labelStart);
      if (closeBracket !== -1 && src[closeBracket + 1] === "(") {
        const closeParen = scanMarkdownLinkDestinationCloseParen(src, closeBracket + 1);
        if (closeParen !== -1) {
          if (isImg) {
            // Entire image syntax is non-text in rendered DOM (except fallback alt, which is rare).
            spans.push([i, closeParen + 1]);
          } else {
            // Link destination `](href)` is never rendered as text; link label remains visible.
            spans.push([closeBracket, closeParen + 1]);
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Inline HTML tag `<tag ...>` or `</tag>`
    if (src[i] === "<" && i + 1 < len && /[A-Za-z/!]/.test(src[i + 1])) {
      const closeAngle = src.indexOf(">", i + 1);
      if (closeAngle !== -1 && closeAngle - i <= 512) {
        spans.push([i, closeAngle + 1]);
        i = closeAngle + 1;
        continue;
      }
    }

    i += 1;
  }
  return spans;
}

function isRangeOverlappingSpans(start, end, spans) {
  for (let i = 0; i < spans.length; i += 1) {
    const [s, e] = spans[i];
    if (s >= end) break;
    if (start < e && end > s) return true;
  }
  return false;
}

function findNthVisibleOccurrence(haystack, needle, occurrenceIndex, hiddenSpans = null) {
  if (!needle) return -1;
  const spans = hiddenSpans ?? findHiddenMarkdownSpans(haystack);
  let searchFrom = 0;
  let visibleCount = 0;
  while (searchFrom <= haystack.length) {
    const idx = haystack.indexOf(needle, searchFrom);
    if (idx < 0) return -1;
    const end = idx + needle.length;
    if (!isRangeOverlappingSpans(idx, end, spans)) {
      if (visibleCount === occurrenceIndex) return idx;
      visibleCount += 1;
    }
    searchFrom = idx + 1;
  }
  return -1;
}

function getRenderedSelectionStartOffset(container, range) {
  if (!container || !range) return -1;
  try {
    if (typeof document !== "undefined" && typeof document.createRange === "function") {
      const preRange = document.createRange();
      preRange.selectNodeContents(container);
      preRange.setEnd(range.startContainer, range.startOffset);
      return preRange.toString().length;
    }
  } catch {
    // Fall back to direct text-node traversal below.
  }
  if (range.startContainer?.nodeType === 3 && typeof range.startContainer.textContent === "string") {
    let offset = 0;
    const visit = (node) => {
      if (!node) return false;
      if (node === range.startContainer) {
        offset += Math.max(0, Number(range.startOffset) || 0);
        return true;
      }
      if (node.nodeType === 3 && typeof node.textContent === "string") {
        offset += node.textContent.length;
        return false;
      }
      const children = node.childNodes;
      if (children) {
        for (let i = 0; i < children.length; i += 1) {
          if (visit(children[i])) return true;
        }
      }
      return false;
    };
    if (visit(container)) return offset;
  }
  return -1;
}

function isMarkdownReviewChromeNode(node) {
  if (!node || node.nodeType !== 1) return false;
  if (typeof node.getAttribute === "function" && node.getAttribute("data-t3-pill-md-chrome") === "true") {
    return true;
  }
  const cls = typeof node.className === "string" ? node.className : "";
  return /\bqm-code-header\b/.test(cls);
}

function isNodeInsideMarkdownReviewChrome(node, container) {
  let cur = node;
  while (cur && cur !== container) {
    if (isMarkdownReviewChromeNode(cur)) return true;
    cur = cur.parentNode ?? null;
  }
  return false;
}

function collectRenderedDocumentTextAndOffset(container, range) {
  if (!container) return { renderedText: "", renderedStart: -1 };
  const hasChildNodes = Boolean(container.childNodes && container.childNodes.length > 0);
  if (!hasChildNodes) {
    return {
      renderedText: typeof container.textContent === "string" ? container.textContent : "",
      renderedStart: getRenderedSelectionStartOffset(container, range),
    };
  }
  let renderedText = "";
  let renderedStart = -1;
  const startContainer = range?.startContainer ?? null;
  const startOffsetRaw = Math.max(0, Number(range?.startOffset) || 0);

  const visit = (node) => {
    if (!node) return;
    if (isMarkdownReviewChromeNode(node)) return;
    if (node.nodeType === 3) {
      const txt = typeof node.textContent === "string" ? node.textContent : "";
      if (node === startContainer && renderedStart < 0) {
        renderedStart = renderedText.length + Math.min(txt.length, startOffsetRaw);
      }
      renderedText += txt;
      return;
    }
    const children = node.childNodes;
    const childLen = children ? children.length : 0;
    if (node === startContainer && renderedStart < 0) {
      for (let i = 0; i < childLen; i += 1) {
        if (i === startOffsetRaw && renderedStart < 0) {
          renderedStart = renderedText.length;
        }
        visit(children[i]);
      }
      if (renderedStart < 0) {
        renderedStart = renderedText.length;
      }
      return;
    }
    for (let i = 0; i < childLen; i += 1) {
      visit(children[i]);
    }
  };

  visit(container);
  if (renderedStart < 0 && range) {
    renderedStart = getRenderedSelectionStartOffset(container, range);
  }
  return { renderedText, renderedStart };
}

function isSameMarkdownReviewSelection(a, b) {
  if (!a || !b) return false;
  if (a.mode !== "selection" || b.mode !== "selection") return false;
  if (a.quote !== b.quote) return false;
  if (
    typeof a.renderedStart === "number" && a.renderedStart >= 0
    && typeof b.renderedStart === "number" && b.renderedStart >= 0
  ) {
    return a.renderedStart === b.renderedStart && a.renderedEnd === b.renderedEnd;
  }
  if (typeof a.start_offset === "number" || typeof b.start_offset === "number") {
    return a.start_offset === b.start_offset && a.end_offset === b.end_offset;
  }
  return (a.prefix ?? "") === (b.prefix ?? "") && (a.suffix ?? "") === (b.suffix ?? "");
}

const MARKDOWN_REVIEW_ANCHOR_COMPARE_WINDOW = 160;

function extractVisibleMarkdownBefore(src, endIdx, maxVisibleChars, hiddenSpans) {
  if (!src || endIdx <= 0) return { text: "", atStart: true, atLineStart: true };
  const chunks = [];
  let collected = 0;
  let cursor = endIdx;
  let spanIdx = hiddenSpans ? hiddenSpans.length - 1 : -1;
  while (spanIdx >= 0 && hiddenSpans[spanIdx][0] >= endIdx) {
    spanIdx -= 1;
  }
  while (cursor > 0 && collected < maxVisibleChars) {
    if (spanIdx >= 0 && hiddenSpans[spanIdx][1] >= cursor) {
      cursor = Math.min(cursor, hiddenSpans[spanIdx][0]);
      spanIdx -= 1;
      continue;
    }
    const segStart = spanIdx >= 0 ? hiddenSpans[spanIdx][1] : 0;
    const avail = cursor - segStart;
    const take = Math.min(avail, maxVisibleChars - collected);
    const sliceStart = cursor - take;
    chunks.push(src.slice(sliceStart, cursor));
    collected += take;
    cursor = sliceStart;
  }
  while (spanIdx >= 0 && hiddenSpans[spanIdx][1] >= cursor) {
    cursor = Math.min(cursor, hiddenSpans[spanIdx][0]);
    spanIdx -= 1;
  }
  chunks.reverse();
  const atStart = cursor <= 0;
  const atLineStart = atStart || src[cursor - 1] === "\n";
  return { text: chunks.join(""), atStart, atLineStart };
}

function extractVisibleMarkdownAfter(src, startIdx, maxVisibleChars, hiddenSpans) {
  const atLineStart = startIdx <= 0 || src[startIdx - 1] === "\n";
  if (!src || startIdx >= src.length) return { text: "", atEnd: true, atLineStart };
  const chunks = [];
  let collected = 0;
  let cursor = startIdx;
  let spanIdx = 0;
  const spanLen = hiddenSpans ? hiddenSpans.length : 0;
  while (spanIdx < spanLen && hiddenSpans[spanIdx][1] <= startIdx) {
    spanIdx += 1;
  }
  while (cursor < src.length && collected < maxVisibleChars) {
    if (spanIdx < spanLen && hiddenSpans[spanIdx][0] <= cursor) {
      cursor = Math.max(cursor, hiddenSpans[spanIdx][1]);
      spanIdx += 1;
      continue;
    }
    const segEnd = spanIdx < spanLen ? hiddenSpans[spanIdx][0] : src.length;
    const avail = segEnd - cursor;
    const take = Math.min(avail, maxVisibleChars - collected);
    chunks.push(src.slice(cursor, cursor + take));
    collected += take;
    cursor += take;
  }
  while (spanIdx < spanLen && hiddenSpans[spanIdx][0] <= cursor) {
    cursor = Math.max(cursor, hiddenSpans[spanIdx][1]);
    spanIdx += 1;
  }
  const atEnd = cursor >= src.length;
  return { text: chunks.join(""), atEnd, atLineStart };
}

function normalizeTextForAnchorContext(text, isMarkdownSource = false, atStartOfLine = true) {
  let s = String(text ?? "");
  if (isMarkdownSource) {
    if (!atStartOfLine) s = `\x00${s}`;
    s = s
      .replace(/(^|\n)[ \t]*(?:---+|\*\*\*+|___+)[ \t]*(?=\n|$)/g, "$1")
      .replace(/(^|\n)[ \t]*\|?[\s:-]+(?:\|[\s:-]+)+\|?[ \t]*(?=\n|$)/g, "$1")
      .replace(/(^|\n)[ \t]*(?:#+[ \t]+|>[ \t]*|(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)/g, "$1")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, "\"")
      .replace(/&#39;/g, "'");
    if (!atStartOfLine && s.startsWith("\x00")) s = s.slice(1);
  }
  return s.replace(/[\s*_~`[\]\\#>|]+/g, "");
}

function doesMarkdownCandidateMatchRenderedContext(
  src,
  mdIdx,
  quoteLen,
  hiddenSpans,
  renderedText,
  renderedIdx,
) {
  const win = MARKDOWN_REVIEW_ANCHOR_COMPARE_WINDOW;
  const rPreStart = Math.max(0, renderedIdx - win);
  const rPostEnd = Math.min(renderedText.length, renderedIdx + quoteLen + win);
  const rPreAtStart = rPreStart === 0;
  const rPostAtEnd = rPostEnd === renderedText.length;

  const rPre = normalizeTextForAnchorContext(renderedText.slice(rPreStart, renderedIdx), false);
  const rPost = normalizeTextForAnchorContext(renderedText.slice(renderedIdx + quoteLen, rPostEnd), false);

  const sPreInfo = extractVisibleMarkdownBefore(src, mdIdx, win, hiddenSpans);
  const sPostInfo = extractVisibleMarkdownAfter(src, mdIdx + quoteLen, win, hiddenSpans);
  const sPre = normalizeTextForAnchorContext(sPreInfo.text, true, sPreInfo.atLineStart);
  const sPost = normalizeTextForAnchorContext(sPostInfo.text, true, sPostInfo.atLineStart);

  const preMatches = (() => {
    if (rPreAtStart && sPreInfo.atStart) return rPre === sPre;
    if (rPreAtStart) return sPre.length <= rPre.length && (sPre.length > 0 || rPre.length === 0) && rPre.endsWith(sPre);
    if (sPreInfo.atStart) return rPre.length <= sPre.length && (rPre.length > 0 || sPre.length === 0) && sPre.endsWith(rPre);
    const n = Math.min(rPre.length, sPre.length);
    if (n === 0) return rPre.length === 0 && sPre.length === 0;
    return rPre.slice(rPre.length - n) === sPre.slice(sPre.length - n);
  })();

  const postMatches = (() => {
    if (rPostAtEnd && sPostInfo.atEnd) return rPost === sPost;
    if (rPostAtEnd) return sPost.length <= rPost.length && (sPost.length > 0 || rPost.length === 0) && rPost.startsWith(sPost);
    if (sPostInfo.atEnd) return rPost.length <= sPost.length && (rPost.length > 0 || sPost.length === 0) && sPost.startsWith(rPost);
    const n = Math.min(rPost.length, sPost.length);
    if (n === 0) return rPost.length === 0 && sPost.length === 0;
    return rPost.slice(0, n) === sPost.slice(0, n);
  })();

  if (!preMatches || !postMatches) return false;
  if (rPre.length === 0 && rPost.length === 0) {
    return sPre.length === 0 && sPost.length === 0;
  }

  // If the local comparison window did not reach both document boundaries, verify the
  // full normalized document prefix and suffix so repeated sections longer than the
  // local window can never map a formatted or shifted selection onto another section.
  if (!rPreAtStart || !sPreInfo.atStart) {
    const rPreFull = normalizeTextForAnchorContext(renderedText.slice(0, renderedIdx), false);
    const sPreFullInfo = extractVisibleMarkdownBefore(src, mdIdx, src.length, hiddenSpans);
    const sPreFull = normalizeTextForAnchorContext(sPreFullInfo.text, true, sPreFullInfo.atLineStart);
    if (rPreFull !== sPreFull) return false;
  }
  if (!rPostAtEnd || !sPostInfo.atEnd) {
    const rPostFull = normalizeTextForAnchorContext(renderedText.slice(renderedIdx + quoteLen), false);
    const sPostFullInfo = extractVisibleMarkdownAfter(src, mdIdx + quoteLen, src.length, hiddenSpans);
    const sPostFull = normalizeTextForAnchorContext(sPostFullInfo.text, true, sPostFullInfo.atLineStart);
    if (rPostFull !== sPostFull) return false;
  }
  return true;
}

function findAllVisibleOccurrences(haystack, needle, hiddenSpans = null) {
  if (!needle) return [];
  const spans = hiddenSpans ?? findHiddenMarkdownSpans(haystack);
  const matches = [];
  let searchFrom = 0;
  while (searchFrom <= haystack.length) {
    const idx = haystack.indexOf(needle, searchFrom);
    if (idx < 0) break;
    const end = idx + needle.length;
    if (!isRangeOverlappingSpans(idx, end, spans)) {
      matches.push(idx);
    }
    searchFrom = idx + 1;
  }
  return matches;
}

function captureMarkdownReviewSelection(container, sourceMarkdown) {
  if (!container || typeof window === "undefined" || typeof window.getSelection !== "function") {
    return null;
  }
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (
    typeof container.contains === "function"
    && (!container.contains(range.startContainer) || !container.contains(range.endContainer))
  ) {
    return null;
  }
  if (
    isNodeInsideMarkdownReviewChrome(range.startContainer, container)
    || isNodeInsideMarkdownReviewChrome(range.endContainer, container)
  ) {
    return null;
  }
  const rawSelectionText = String(selection.toString() ?? "");
  const rawQuote = rawSelectionText.trim();
  if (!rawQuote) return null;
  const leadingTrim = rawSelectionText.indexOf(rawQuote);
  const quote = sliceUnicodeChars(rawQuote, MAX_MARKDOWN_REVIEW_QUOTE_CHARS);
  const src = typeof sourceMarkdown === "string" ? sourceMarkdown : "";
  const { renderedText, renderedStart: rawRenderedStart } = collectRenderedDocumentTextAndOffset(container, range);
  const result = { quote };

  const renderedStart = rawRenderedStart >= 0
    ? rawRenderedStart + Math.max(0, leadingTrim)
    : -1;

  // Determine which occurrence of `quote` was actually selected in the rendered DOM.
  // Advance by +1 so overlapping occurrences (e.g. second `api/api` in `api/api/api`)
  // are counted accurately, and prefer an exact match at `renderedStart` over an earlier
  // overlapping occurrence that merely contains `renderedStart`.
  let occurrenceIndex = 0;
  let renderedIdx = -1;
  if (renderedStart >= 0 && renderedText) {
    let searchFrom = 0;
    let count = 0;
    let containingIdx = -1;
    let containingCount = 0;
    while (searchFrom <= renderedText.length) {
      const idx = renderedText.indexOf(quote, searchFrom);
      if (idx < 0) break;
      if (idx === renderedStart) {
        occurrenceIndex = count;
        renderedIdx = idx;
        break;
      }
      if (idx > renderedStart) {
        if (containingIdx >= 0) {
          occurrenceIndex = containingCount;
          renderedIdx = containingIdx;
        } else {
          occurrenceIndex = count;
          renderedIdx = idx;
        }
        break;
      }
      if (idx < renderedStart && idx + quote.length > renderedStart) {
        containingIdx = idx;
        containingCount = count;
      }
      count += 1;
      searchFrom = idx + 1;
    }
    if (renderedIdx < 0) {
      if (containingIdx >= 0) {
        occurrenceIndex = containingCount;
        renderedIdx = containingIdx;
      } else {
        renderedIdx = renderedStart;
      }
    }
  } else {
    renderedIdx = renderedText.indexOf(quote);
  }

  if (renderedIdx >= 0) {
    result.renderedStart = renderedIdx;
    result.renderedEnd = renderedIdx + quote.length;
  } else if (renderedStart >= 0) {
    result.renderedStart = renderedStart;
    result.renderedEnd = renderedStart + quote.length;
  }

  const hiddenSpans = findHiddenMarkdownSpans(src);
  let mdIdx = -1;
  if (renderedIdx >= 0 && renderedText) {
    // Require positive rendered-context agreement before accepting any raw offset so an
    // inline-formatted occurrence (e.g. `**api**/v1`) can never fall onto an earlier or
    // later plain occurrence with different surrounding context.
    const nthCandidate = findNthVisibleOccurrence(src, quote, occurrenceIndex, hiddenSpans);
    if (
      nthCandidate >= 0
      && doesMarkdownCandidateMatchRenderedContext(src, nthCandidate, quote.length, hiddenSpans, renderedText, renderedIdx)
    ) {
      mdIdx = nthCandidate;
    } else {
      const visibleCandidates = findAllVisibleOccurrences(src, quote, hiddenSpans);
      const contextMatches = visibleCandidates.filter((cand) => (
        doesMarkdownCandidateMatchRenderedContext(src, cand, quote.length, hiddenSpans, renderedText, renderedIdx)
      ));
      if (contextMatches.length === 1) {
        mdIdx = contextMatches[0];
      }
    }
  }

  if (mdIdx >= 0) {
    result.start_offset = mdIdx;
    result.end_offset = mdIdx + quote.length;
    const pre = sliceUtf16Safe(src, Math.max(0, mdIdx - MAX_MARKDOWN_REVIEW_CONTEXT_CHARS), mdIdx);
    const post = sliceUtf16Safe(src, result.end_offset, result.end_offset + MAX_MARKDOWN_REVIEW_CONTEXT_CHARS);
    if (pre) result.prefix = pre;
    if (post) result.suffix = post;
  } else if (renderedIdx >= 0) {
    const pre = sliceUtf16Safe(renderedText, Math.max(0, renderedIdx - MAX_MARKDOWN_REVIEW_CONTEXT_CHARS), renderedIdx);
    const post = sliceUtf16Safe(
      renderedText,
      renderedIdx + quote.length,
      renderedIdx + quote.length + MAX_MARKDOWN_REVIEW_CONTEXT_CHARS,
    );
    if (pre) result.prefix = pre;
    if (post) result.suffix = post;
  }
  return result;
}

function computeMarkdownReviewDiffLines(original, edited) {
  const aLines = String(original ?? "").split("\n");
  const bLines = String(edited ?? "").split("\n");
  const m = aLines.length;
  const n = bLines.length;
  if (m === 0 && n === 0) return [];
  // Compact LCS DP for line-level diff; fall back to simple remove/add on huge docs.
  if (m * n > 250000) {
    const out = [];
    for (const line of aLines) out.push({ kind: "removed", text: line });
    for (const line of bLines) out.push({ kind: "added", text: line });
    return out;
  }
  const dp = new Array(m + 1);
  for (let i = 0; i <= m; i += 1) {
    dp[i] = new Int32Array(n + 1);
  }
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (aLines[i] === bLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (aLines[i] === bLines[j]) {
      out.push({ kind: "context", text: aLines[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: "removed", text: aLines[i] });
      i += 1;
    } else {
      out.push({ kind: "added", text: bLines[j] });
      j += 1;
    }
  }
  while (i < m) {
    out.push({ kind: "removed", text: aLines[i] });
    i += 1;
  }
  while (j < n) {
    out.push({ kind: "added", text: bLines[j] });
    j += 1;
  }
  return out;
}

function handleMdrModalKeyDownEvent(event, { modalEl = null, onCancel = null } = {}) {
  const key = event?.key;
  if (!modalEl || modalEl.isConnected === false) {
    return false;
  }
  if (key === "Escape") {
    if (event?.isComposing || event?.nativeEvent?.isComposing || event?.keyCode === 229) {
      return false;
    }
    event?.preventDefault?.();
    event?.stopPropagation?.();
    if (typeof onCancel === "function") onCancel();
    return true;
  }
  if (key === "Tab") {
    const focusables = typeof modalEl.querySelectorAll === "function"
      ? [...modalEl.querySelectorAll('button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')]
      : [];
    if (focusables.length === 0) {
      event?.preventDefault?.();
      event?.stopPropagation?.();
      modalEl?.focus?.();
      return true;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const activeEl = globalThis?.document?.activeElement ?? null;
    const index = focusables.indexOf(activeEl);
    if (event.shiftKey) {
      if (index <= 0) {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        last?.focus?.();
        return true;
      }
    } else if (index === -1 || index === focusables.length - 1) {
      event?.preventDefault?.();
      event?.stopPropagation?.();
      first?.focus?.();
      return true;
    }
    event?.stopPropagation?.();
    return true;
  }
  return false;
}

function renderMarkdownReviewSection(jsx, {
  question,
  prompt,
  promptDraft,
  disabled,
  momentoOrigin,
  resolveImageSrc,
  onZoomImage,
  onOpenThread,
  mode,
  setMode,
  editDraftText,
  setEditDraftText,
  pillCopy,
  modalRef,
  editorRef,
  onSaveTrigger,
  onRenderEditModal,
  pendingSelection,
  setPendingSelection,
  commentInput,
  setCommentInput,
  generalQuote,
  setGeneralQuote,
  editingComment,
  setEditingComment,
  activeCommentId,
  setActiveCommentId,
  onReviewChange,
  keyPrefix,
}) {
  const copy = pillCopy ?? PILL_COPY_BY_LOCALE["en-GB"];
  const spec = prompt.markdown_review;
  const allowEdit = spec.allow_edit !== false;
  const allowComments = spec.allow_comments !== false;
  const reviewValue = promptDraft?.markdownReview ?? { comments: [] };
  const comments = Array.isArray(reviewValue.comments) ? reviewValue.comments : [];
  const hasEditedContent = typeof reviewValue.editedContent === "string";
  const currentText = hasEditedContent ? reviewValue.editedContent : spec.content;
  const isModified = hasEditedContent && reviewValue.editedContent !== spec.content;
  const effectiveMode = mode === "edit" && !allowEdit
    ? "review"
    : mode === "diff" && !isModified
      ? "review"
      : (mode || "review");
  const isEditModalOpen = effectiveMode === "edit" && allowEdit;
  const sessionText = isEditModalOpen && typeof editDraftText === "string"
    ? editDraftText
    : currentText;
  const sessionIsModified = sessionText !== spec.content;
  const headerTitle = typeof spec.title === "string" && spec.title.trim()
    ? spec.title.trim()
    : copy.mdrDefaultTitle;
  const filename = typeof spec.filename === "string" && spec.filename.trim()
    ? spec.filename.trim()
    : null;
  const commentCountLabel = typeof copy.mdrCommentCount === "function"
    ? copy.mdrCommentCount(comments.length)
    : (comments.length === 1 ? "1 comment" : `${comments.length} comments`);

  const maxContentBytes = typeof spec.max_content_bytes === "number" && Number.isFinite(spec.max_content_bytes) && spec.max_content_bytes > 0
    ? Math.floor(spec.max_content_bytes)
    : MAX_MARKDOWN_REVIEW_CONTENT_BYTES;
  const activeTextForSize = isEditModalOpen ? sessionText : currentText;
  const activeModifiedForSize = isEditModalOpen ? sessionIsModified : isModified;
  const currentTextBytes = activeModifiedForSize ? sharedUtf8ByteLength(activeTextForSize) : 0;
  const isContentTooLarge = activeModifiedForSize && currentTextBytes > maxContentBytes;

  const openEditModal = (event) => {
    if (!allowEdit || disabled) return;
    if (typeof onSaveTrigger === "function") {
      const triggerEl = globalThis?.document?.activeElement ?? event?.currentTarget ?? null;
      onSaveTrigger(triggerEl);
    }
    if (typeof setEditDraftText === "function") setEditDraftText(currentText);
    setMode("edit");
  };
  const cancelEditModal = () => {
    if (typeof setEditDraftText === "function") setEditDraftText(null);
    setMode("review");
  };
  const commitEditModal = () => {
    if (!allowEdit || disabled) return;
    const nextText = typeof editDraftText === "string" ? editDraftText : currentText;
    onReviewChange(question, prompt, {
      editedContent: nextText === spec.content ? undefined : nextText,
      comments: sanitizeMarkdownReviewCommentOffsets(
        comments,
        Math.max(spec.content.length, nextText.length),
      ),
    }, { immediate: true });
    if (typeof setEditDraftText === "function") setEditDraftText(null);
    setMode("review");
  };

  const trimmedCommentInput = String(commentInput ?? "").trim();
  const commentInputCharCount = unicodeCharCount(trimmedCommentInput);
  const isCommentTooLong = commentInputCharCount > MAX_MARKDOWN_REVIEW_COMMENT_CHARS;
  const commentLengthError = isCommentTooLong
    ? (typeof copy.mdrCommentLengthError === "function"
      ? copy.mdrCommentLengthError(MAX_MARKDOWN_REVIEW_COMMENT_CHARS, commentInputCharCount)
      : `Comment exceeds the ${MAX_MARKDOWN_REVIEW_COMMENT_CHARS.toLocaleString("en-GB")}-character limit (${commentInputCharCount.toLocaleString("en-GB")} characters). Shorten the comment before saving.`)
    : null;

  const trimmedEditCommentText = editingComment ? String(editingComment.text ?? "").trim() : "";
  const editCommentCharCount = editingComment ? unicodeCharCount(trimmedEditCommentText) : 0;
  const isEditCommentTooLong = editCommentCharCount > MAX_MARKDOWN_REVIEW_COMMENT_CHARS;
  const editCommentLengthError = isEditCommentTooLong
    ? (typeof copy.mdrCommentLengthError === "function"
      ? copy.mdrCommentLengthError(MAX_MARKDOWN_REVIEW_COMMENT_CHARS, editCommentCharCount)
      : `Comment exceeds the ${MAX_MARKDOWN_REVIEW_COMMENT_CHARS.toLocaleString("en-GB")}-character limit (${editCommentCharCount.toLocaleString("en-GB")} characters). Shorten the comment before saving.`)
    : null;

  const saveNewComment = () => {
    const trimmed = String(commentInput ?? "").trim();
    if (!trimmed || !allowComments || disabled || !pendingSelection) return;
    if (unicodeCharCount(trimmed) > MAX_MARKDOWN_REVIEW_COMMENT_CHARS) return;
    if (comments.length >= MAX_MARKDOWN_REVIEW_COMMENTS) return;
    const isGeneral = pendingSelection.mode === "general";
    const quote = isGeneral
      ? sliceUnicodeChars(String(generalQuote ?? "").trim() || GENERAL_COMMENT_QUOTE, MAX_MARKDOWN_REVIEW_QUOTE_CHARS)
      : sliceUnicodeChars(String(pendingSelection.quote ?? ""), MAX_MARKDOWN_REVIEW_QUOTE_CHARS);
    if (!quote) return;
    const item = {
      id: makeMarkdownReviewCommentId(),
      quote,
      comment: trimmed,
    };
    if (!isGeneral) {
      if (pendingSelection.prefix) item.prefix = pendingSelection.prefix;
      if (pendingSelection.suffix) item.suffix = pendingSelection.suffix;
      if (typeof pendingSelection.start_offset === "number") item.start_offset = pendingSelection.start_offset;
      if (typeof pendingSelection.end_offset === "number") item.end_offset = pendingSelection.end_offset;
    }
    const nextComments = sanitizeMarkdownReviewCommentOffsets(
      [...comments, item],
      Math.max(spec.content.length, currentText.length),
    );
    onReviewChange(question, prompt, {
      ...(hasEditedContent ? { editedContent: reviewValue.editedContent } : {}),
      comments: nextComments,
    }, { immediate: true });
    setPendingSelection(null);
    setCommentInput("");
    setGeneralQuote("");
    setActiveCommentId(item.id);
    if (typeof window !== "undefined" && typeof window.getSelection === "function") {
      try {
        window.getSelection()?.removeAllRanges?.();
      } catch {
        // Ignore selection clear errors in test environments.
      }
    }
  };

  const deleteComment = (commentId) => {
    if (disabled || !allowComments) return;
    const nextComments = comments.filter((c) => c.id !== commentId);
    onReviewChange(question, prompt, {
      ...(hasEditedContent ? { editedContent: reviewValue.editedContent } : {}),
      comments: nextComments,
    }, { immediate: true });
    if (activeCommentId === commentId) setActiveCommentId(null);
    if (editingComment?.id === commentId) setEditingComment(null);
  };

  const saveEditedComment = (commentId) => {
    if (disabled || !allowComments || !editingComment) return;
    const trimmed = String(editingComment.text ?? "").trim();
    if (!trimmed) return;
    if (unicodeCharCount(trimmed) > MAX_MARKDOWN_REVIEW_COMMENT_CHARS) return;
    const nextComments = comments.map((c) => (
      c.id === commentId
        ? { ...c, comment: trimmed }
        : c
    ));
    onReviewChange(question, prompt, {
      ...(hasEditedContent ? { editedContent: reviewValue.editedContent } : {}),
      comments: nextComments,
    }, { immediate: true });
    setEditingComment(null);
  };

  const handleCaptureSelection = (event) => {
    if (!allowComments || disabled) return;
    if (comments.length >= MAX_MARKDOWN_REVIEW_COMMENTS) return;
    const container = event?.currentTarget ?? null;
    const captured = captureMarkdownReviewSelection(container, currentText);
    if (captured) {
      const nextSelection = { ...captured, mode: "selection" };
      if (isSameMarkdownReviewSelection(pendingSelection, nextSelection)) {
        return;
      }
      setPendingSelection(nextSelection);
      setCommentInput("");
    }
  };

  const diffLines = effectiveMode === "diff"
    ? computeMarkdownReviewDiffLines(spec.content, currentText)
    : [];

  const editModalNode = isEditModalOpen
    ? jsx("div", {
      ref: modalRef,
      tabIndex: -1,
      className: "mo-mdr-modal-backdrop",
      "data-t3-pill-mdr-modal": "true",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": copy.mdrEditorLabel(headerTitle),
      onKeyDown: (event) => {
        handleMdrModalKeyDownEvent(event, {
          modalEl: modalRef?.current ?? event?.currentTarget ?? null,
          onCancel: cancelEditModal,
        });
      },
      children: jsx("div", {
        className: "mo-mdr-modal-panel",
        children: [
          jsx("div", {
            className: "mo-mdr-modal-head",
            children: [
              jsx("button", {
                type: "button",
                className: "mo-mdr-btn",
                "data-t3-pill-mdr-edit-cancel": "true",
                "aria-label": copy.mdrCancel,
                onClick: cancelEditModal,
                children: copy.mdrCancel,
              }, "modal-cancel"),
              jsx("span", { className: "mo-mdr-title", children: headerTitle }, "modal-title"),
              jsx("button", {
                type: "button",
                className: "mo-mdr-btn is-primary",
                "data-t3-pill-mdr-edit-done": "true",
                "aria-label": copy.mdrDone,
                disabled: disabled || isContentTooLarge,
                onClick: commitEditModal,
                children: copy.mdrDone,
              }, "modal-done"),
            ],
          }, "modal-head"),
          jsx("textarea", {
            ref: editorRef,
            autoFocus: true,
            className: "mo-mdr-editor mo-mdr-modal-editor",
            "data-t3-pill-mdr-editor": "true",
            "aria-label": copy.mdrEditorLabel(headerTitle),
            placeholder: copy.mdrEditorPlaceholder,
            rows: 10,
            disabled,
            value: sessionText,
            onChange: (event) => {
              const nextText = typeof event?.target?.value === "string" ? event.target.value : "";
              if (typeof setEditDraftText === "function") setEditDraftText(nextText);
            },
          }, "editor"),
          ...(isContentTooLarge
            ? [jsx("div", {
              className: "mo-mdr-error",
              role: "alert",
              "data-t3-pill-mdr-size-error": "true",
              children: typeof copy.mdrSizeError === "function"
                ? copy.mdrSizeError(maxContentBytes, currentTextBytes)
                : `Edited markdown exceeds the ${maxContentBytes.toLocaleString("en-US")}-byte limit (${currentTextBytes.toLocaleString("en-US")} bytes). Shorten the document before saving or submitting.`,
            }, "size-err")]
            : []),
          ...(sessionIsModified && !disabled
            ? [jsx("div", {
              className: "mo-mdr-actions",
              children: [
                jsx("span", { className: "mo-mdr-hint", children: copy.mdrEditedFromOriginal }, "ehint"),
                jsx("button", {
                  type: "button",
                  className: "mo-mdr-btn",
                  "data-t3-pill-mdr-reset": "true",
                  "aria-label": copy.mdrResetEdits,
                  onClick: () => {
                    if (typeof setEditDraftText === "function") setEditDraftText(spec.content);
                  },
                  children: copy.mdrResetEdits,
                }, "reset"),
              ],
            }, "edit-actions")]
            : []),
        ],
      }, "modal-panel"),
    }, "edit-modal")
    : null;

  if (editModalNode && typeof onRenderEditModal === "function") {
    onRenderEditModal(editModalNode);
  }

  return jsx("div", {
    className: "mo-mdr",
    "data-markdown-review": "true",
    "data-t3-pill-mdr": "true",
    "data-t3-pill-mdr-mode": effectiveMode,
    children: [
      jsx("div", {
        className: "mo-mdr-head",
        children: [
          jsx("div", {
            className: "mo-mdr-meta",
            children: [
              jsx("span", { className: "mo-mdr-title", children: headerTitle }, "t"),
              ...(filename
                ? [jsx("code", { className: "mo-mdr-filename", children: filename }, "fn")]
                : []),
              ...(isModified
                ? [jsx("span", { className: "mo-mdr-badge is-modified", children: copy.mdrEdited }, "mod")]
                : []),
              ...(allowComments || comments.length > 0
                ? [jsx("span", {
                  className: "mo-mdr-badge",
                  "data-t3-pill-mdr-comment-count": String(comments.length),
                  children: commentCountLabel,
                }, "cnt")]
                : []),
            ],
          }, "meta"),
          jsx("div", {
            className: "mo-mdr-tabs",
            role: "tablist",
            "aria-label": copy.mdrModesAriaLabel,
            children: [
              jsx("button", {
                type: "button",
                role: "tab",
                "aria-selected": effectiveMode === "review" ? "true" : "false",
                className: `mo-mdr-tab${effectiveMode === "review" ? " is-active" : ""}`,
                "data-t3-pill-mdr-tab": "review",
                onClick: () => {
                  if (isEditModalOpen) cancelEditModal();
                  else setMode("review");
                },
                children: copy.mdrTabReview,
              }, "tab-review"),
              ...(allowEdit
                ? [jsx("button", {
                  type: "button",
                  role: "tab",
                  "aria-selected": isEditModalOpen ? "true" : "false",
                  className: `mo-mdr-tab${isEditModalOpen ? " is-active" : ""}`,
                  "data-t3-pill-mdr-tab": "edit",
                  onClick: openEditModal,
                  children: copy.mdrEdit,
                }, "tab-edit")]
                : []),
              ...(isModified
                ? [jsx("button", {
                  type: "button",
                  role: "tab",
                  "aria-selected": effectiveMode === "diff" ? "true" : "false",
                  className: `mo-mdr-tab${effectiveMode === "diff" ? " is-active" : ""}`,
                  "data-t3-pill-mdr-tab": "diff",
                  onClick: () => {
                    if (typeof setEditDraftText === "function") setEditDraftText(null);
                    setMode("diff");
                  },
                  children: copy.mdrTabDiff,
                }, "tab-diff")]
                : []),
            ],
          }, "tabs"),
        ],
      }, "head"),
      ...(effectiveMode !== "diff"
        ? [
          jsx("div", {
            className: "mo-mdr-doc",
            "data-t3-pill-mdr-doc": "true",
            onMouseUp: handleCaptureSelection,
            onKeyUp: handleCaptureSelection,
            onTouchEnd: handleCaptureSelection,
            children: String(currentText ?? "").trim()
              ? renderQuestionMarkdown(jsx, currentText, {
                inline: false,
                momentoOrigin,
                resolveImageSrc,
                onZoomImage,
                onOpenThread,
              }, `${keyPrefix}-doc-md`)
              : jsx("div", { className: "mo-mdr-hint", children: copy.mdrEmptyPreview }, "empty"),
          }, "doc"),
          ...(allowComments && !disabled && !pendingSelection
            ? [jsx("div", {
              className: "mo-mdr-actions",
              children: [
                jsx("span", {
                  className: "mo-mdr-hint",
                  children: copy.mdrSelectToComment,
                }, "hint"),
                jsx("button", {
                  type: "button",
                  className: "mo-mdr-btn",
                  "data-t3-pill-mdr-add-comment": "true",
                  disabled: comments.length >= MAX_MARKDOWN_REVIEW_COMMENTS,
                  onClick: () => {
                    setPendingSelection({ mode: "general", quote: GENERAL_COMMENT_QUOTE });
                    setGeneralQuote("");
                    setCommentInput("");
                  },
                  children: copy.mdrAddComment,
                }, "add"),
              ],
            }, "actions")]
            : []),
        ]
        : []),
      ...(editModalNode && typeof onRenderEditModal !== "function" ? [editModalNode] : []),
      ...(effectiveMode === "diff" && isModified
        ? [
          jsx("div", {
            className: "mo-mdr-diff",
            role: "region",
            "aria-label": copy.mdrDiffAriaLabel,
            "data-t3-pill-mdr-diff": "true",
            children: diffLines.length === 0
              ? jsx("div", { className: "mo-mdr-diff-line", children: copy.mdrNoDiff }, "empty")
              : diffLines.map((line, idx) => jsx("div", {
                className: `mo-mdr-diff-line${line.kind === "added" ? " is-added" : line.kind === "removed" ? " is-removed" : ""}`,
                children: [
                  jsx("span", {
                    className: "mo-mdr-diff-sigil",
                    "aria-hidden": "true",
                    children: line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " ",
                  }, "sig"),
                  jsx("span", {
                    className: "mo-mdr-diff-text",
                    children: line.text || " ",
                  }, "txt"),
                ],
              }, `dl-${idx}`)),
          }, "diff"),
        ]
        : []),
      ...(allowComments && !disabled && pendingSelection
        ? [jsx("div", {
          className: "mo-mdr-composer",
          "data-t3-pill-mdr-comment-composer": "true",
          children: [
            pendingSelection.mode === "general"
              ? jsx("input", {
                type: "text",
                className: "mo-mdr-quote-input",
                "data-t3-pill-mdr-quote-input": "true",
                onKeyDown: (event) => {
                  if (event.key === "Enter" && !event.nativeEvent?.isComposing) event.preventDefault();
                },
                "aria-label": copy.mdrQuotedPassageLabel,
                placeholder: copy.mdrQuotedPassageLabel,
                value: generalQuote,
                onChange: (event) => setGeneralQuote(event?.target?.value ?? ""),
              }, "qin")
              : jsx("blockquote", {
                className: "mo-mdr-quote",
                children: pendingSelection.quote,
              }, "qblk"),
            jsx("textarea", {
              className: "mo-mdr-comment-input",
              "data-t3-pill-mdr-comment-input": "true",
              rows: 2,
              "aria-label": copy.mdrInlineCommentLabel,
              "aria-invalid": isCommentTooLong ? "true" : undefined,
              placeholder: copy.mdrCommentPlaceholder,
              value: commentInput,
              onChange: (event) => setCommentInput(event?.target?.value ?? ""),
            }, "cin"),
            ...(commentLengthError
              ? [jsx("div", {
                className: "mo-mdr-error",
                role: "alert",
                "data-t3-pill-mdr-comment-error": "true",
                children: commentLengthError,
              }, "cerr")]
              : []),
            jsx("div", {
              className: "mo-mdr-composer-actions",
              children: [
                jsx("button", {
                  type: "button",
                  className: "mo-mdr-btn",
                  "data-t3-pill-mdr-comment-cancel": "true",
                  onClick: () => {
                    setPendingSelection(null);
                    setCommentInput("");
                    setGeneralQuote("");
                  },
                  children: copy.mdrCancel,
                }, "cancel"),
                jsx("button", {
                  type: "button",
                  className: "mo-mdr-btn is-primary",
                  "data-t3-pill-mdr-comment-save": "true",
                  disabled: !trimmedCommentInput || isCommentTooLong,
                  onClick: saveNewComment,
                  children: copy.mdrSaveComment,
                }, "save"),
              ],
            }, "cact"),
          ],
        }, "composer")]
        : []),
      ...(comments.length > 0
        ? [jsx("div", {
          className: "mo-mdr-comments",
          "data-t3-pill-mdr-comments": "true",
          children: comments.map((item) => {
            const isActive = activeCommentId === item.id;
            const isEditing = editingComment?.id === item.id;
            return jsx("div", {
              className: `mo-mdr-comment${isActive ? " is-active" : ""}`,
              "data-t3-pill-mdr-comment-id": item.id,
              children: [
                jsx("div", {
                  className: "mo-mdr-comment-quote",
                  onClick: () => setActiveCommentId(item.id),
                  children: item.quote,
                }, "q"),
                isEditing
                  ? jsx("div", {
                    className: "mo-mdr-comment-edit",
                    children: [
                      jsx("textarea", {
                        className: "mo-mdr-comment-input",
                        "data-t3-pill-mdr-comment-edit-input": item.id,
                        "aria-label": copy.mdrInlineCommentLabel,
                        "aria-invalid": isEditCommentTooLong ? "true" : undefined,
                        rows: 2,
                        value: editingComment.text,
                        onChange: (event) => setEditingComment({ id: item.id, text: event?.target?.value ?? "" }),
                      }, "ein"),
                      ...(editCommentLengthError
                        ? [jsx("div", {
                          className: "mo-mdr-error",
                          role: "alert",
                          "data-t3-pill-mdr-comment-edit-error": item.id,
                          children: editCommentLengthError,
                        }, "eerr")]
                        : []),
                      jsx("div", {
                        className: "mo-mdr-composer-actions",
                        children: [
                          jsx("button", {
                            type: "button",
                            className: "mo-mdr-btn",
                            onClick: () => setEditingComment(null),
                            children: copy.mdrCancel,
                          }, "ecancel"),
                          jsx("button", {
                            type: "button",
                            className: "mo-mdr-btn is-primary",
                            "data-t3-pill-mdr-comment-edit-save": item.id,
                            disabled: !trimmedEditCommentText || isEditCommentTooLong,
                            onClick: () => saveEditedComment(item.id),
                            children: copy.mdrSave,
                          }, "esave"),
                        ],
                      }, "eact"),
                    ],
                  }, "edit")
                  : jsx("div", {
                    className: "mo-mdr-comment-body",
                    children: item.comment,
                  }, "body"),
                ...(allowComments && !disabled && !isEditing
                  ? [jsx("div", {
                    className: "mo-mdr-comment-actions",
                    children: [
                      jsx("button", {
                        type: "button",
                        className: "mo-mdr-btn-link",
                        "data-t3-pill-mdr-comment-edit": item.id,
                        onClick: () => setEditingComment({ id: item.id, text: item.comment }),
                        children: copy.mdrEdit,
                      }, "edit-btn"),
                      jsx("button", {
                        type: "button",
                        className: "mo-mdr-btn-link is-danger",
                        "data-t3-pill-mdr-comment-delete": item.id,
                        onClick: () => deleteComment(item.id),
                        children: copy.mdrRemove,
                      }, "del-btn"),
                    ],
                  }, "acts")]
                  : []),
              ],
            }, item.id);
          }),
        }, "comments")]
        : []),
    ],
  }, keyPrefix);
}

/**
 * Validate a question image URL (option preview or inline Markdown image).
 * Allows:
 * - Relative Momento attachment paths: `/api/v1/projects/{org}/{repo}/attachments/{id}` (needsAuth: true)
 * - Same-origin Momento attachment URLs: `https://<momentoOrigin>/api/v1/projects/...` (needsAuth: true)
 * - Safe `https:` URLs (needsAuth: false — never attach Bearer auth)
 * - Raster `data:image/{png,jpeg,webp,gif};base64,...` up to 256 KiB (needsAuth: false)
 * Strictly rejects `javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml`, credentials, control chars, `//`.
 */
export function safeQuestionImageUrl(rawUrl, momentoOrigin = null) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("//") || CONTROL_CHAR_RE.test(trimmed)) return null;

  const lower = trimmed.toLowerCase();
  if (lower.startsWith("javascript:") || lower.startsWith("vbscript:")) return null;

  if (lower.startsWith("data:")) {
    if (trimmed.length > MAX_IMAGE_DATA_URI_BYTES) return null;
    if (!SAFE_RASTER_DATA_URI_RE.test(trimmed)) return null;
    return { url: trimmed, needsAuth: false, kind: "data" };
  }

  if (trimmed.startsWith("/")) {
    if (trimmed.includes("\\") || ENCODED_TRAVERSAL_RE.test(trimmed)) return null;
    const rawSegments = trimmed.split("/");
    if (rawSegments.some((seg) => seg === "." || seg === "..")) return null;
    try {
      const baseOrigin = momentoOrigin ? new URL(String(momentoOrigin)).origin : "https://momento.invalid";
      const parsed = new URL(trimmed, baseOrigin);
      if (parsed.origin !== baseOrigin || parsed.search || parsed.hash) return null;
      const match = SAFE_MOMENTO_ATTACHMENT_PATH_RE.exec(parsed.pathname);
      if (!match || match.slice(1).some((seg) => seg === "." || seg === "..")) return null;
      return { url: parsed.pathname, needsAuth: true, kind: "attachment" };
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (parsed.username || parsed.password || !parsed.hostname) return null;

    if (momentoOrigin) {
      let normalizedMomentoOrigin = null;
      try {
        normalizedMomentoOrigin = new URL(String(momentoOrigin)).origin;
      } catch {
        normalizedMomentoOrigin = null;
      }
      if (normalizedMomentoOrigin && parsed.origin === normalizedMomentoOrigin) {
        if (
          !trimmed.includes("\\")
          && !ENCODED_TRAVERSAL_RE.test(trimmed)
          && !parsed.search
          && !parsed.hash
          && !parsed.pathname.split("/").some((seg) => seg === "." || seg === "..")
        ) {
          const match = SAFE_MOMENTO_ATTACHMENT_PATH_RE.exec(parsed.pathname);
          if (match && !match.slice(1).some((seg) => seg === "." || seg === "..")) {
            return { url: parsed.href, needsAuth: true, kind: "attachment" };
          }
        }
        return null;
      }
    }

    if (proto === "https:") {
      return { url: parsed.href, needsAuth: false, kind: "external" };
    }
  } catch {
    return null;
  }
  return null;
}

export function extractOptionPreview(option) {
  if (!option || typeof option !== "object") return null;
  const preview = option.preview && typeof option.preview === "object" ? option.preview : null;
  const rawImageUrl = (typeof preview?.image_url === "string" && preview.image_url.trim())
    || (typeof option.image_url === "string" && option.image_url.trim())
    || null;
  if (!rawImageUrl) return null;
  const caption = (typeof preview?.caption === "string" && preview.caption.trim())
    || (typeof option.caption === "string" && option.caption.trim())
    || null;
  const alt = (typeof preview?.alt === "string" && preview.alt.trim())
    || (typeof option.alt === "string" && option.alt.trim())
    || (typeof option.label === "string" && option.label.trim())
    || "";
  const aspectRatio = (typeof preview?.aspect_ratio === "string" && preview.aspect_ratio.trim()) || null;
  return { imageUrl: rawImageUrl, caption, alt, aspectRatio };
}

const MAX_PREVIEW_HTML_BYTES = 65_536;

export function safePreviewHtml(rawHtml) {
  if (typeof rawHtml !== "string") return null;
  const trimmed = rawHtml.trim();
  if (!trimmed || trimmed.includes("\u0000")) return null;
  if (sharedUtf8ByteLength(trimmed) > MAX_PREVIEW_HTML_BYTES) return null;
  return trimmed;
}

export function optionHasVisualPreview(option, momentoOrigin = null) {
  if (!option || typeof option !== "object") return false;
  const rawPreview = option.preview && typeof option.preview === "object" ? option.preview : null;
  if (rawPreview?.video_url && sanitizeMediaUrl(rawPreview.video_url, { allowedOrigin: momentoOrigin, allowDataImage: false })) {
    return true;
  }
  if (extractOptionAudioPreview(option, momentoOrigin)) return true;
  if (extractOptionPreview(option)) return true;
  if (safePreviewHtml(rawPreview?.html)) return true;
  return false;
}

export function resolvePromptOptionLayout(prompt, momentoOrigin = null) {
  if (!prompt || typeof prompt !== "object") return "list";
  const explicit = typeof prompt.layout === "string" ? prompt.layout.trim().toLowerCase() : "";
  if (explicit === "grid") return "grid";
  if (explicit === "list") return "list";
  const opts = Array.isArray(prompt.options) ? prompt.options : EMPTY_LIST;
  if (opts.length >= 2 && opts.some((opt) => optionHasVisualPreview(opt, momentoOrigin))) {
    return "grid";
  }
  return "list";
}

export function questionNeedsHydration(question) {
  if (!question || typeof question !== "object" || typeof question.id !== "string" || !question.id.trim()) {
    return false;
  }
  if (question.approval != null) return false;
  const prompts = Array.isArray(question.prompts) ? question.prompts : EMPTY_LIST;
  return prompts.length === 0;
}

export function mergeHydratedQuestions(incomingList, existingList) {
  if (!Array.isArray(incomingList)) return EMPTY_LIST;
  if (!Array.isArray(existingList) || existingList.length === 0) return incomingList;
  const existingById = new Map();
  for (const item of existingList) {
    if (item && typeof item.id === "string" && item.id) {
      existingById.set(item.id, item);
    }
  }
  return incomingList.map((item) => {
    if (!item || typeof item.id !== "string" || !item.id) return item;
    const prev = existingById.get(item.id);
    if (!prev) return item;
    const incomingPrompts = Array.isArray(item.prompts) ? item.prompts : EMPTY_LIST;
    const prevPrompts = Array.isArray(prev.prompts) ? prev.prompts : EMPTY_LIST;
    if (incomingPrompts.length === 0 && prevPrompts.length > 0) {
      return {
        ...prev,
        ...item,
        prompts: prevPrompts,
        context: item.context ?? prev.context,
      };
    }
    return item;
  });
}

function stripMarkdownImageTitle(rawTarget) {
  if (typeof rawTarget !== "string") return "";
  const trimmed = rawTarget.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("<")) {
    const closeAngle = trimmed.indexOf(">", 1);
    if (closeAngle !== -1) return trimmed.slice(1, closeAngle).trim();
  }
  const titleMatch = trimmed.match(/^(\S+)\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^)\\])*\))$/);
  return titleMatch ? titleMatch[1] : trimmed;
}

export function collectMarkdownImageUrls(source, momentoOrigin = null) {
  const text = typeof source === "string" ? source : "";
  if (!text || !text.includes("![")) return [];
  const urls = [];
  const seen = new Set();
  const re = /!\[[^\]]*\]\(([^)]+)\)/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const rawTarget = stripMarkdownImageTitle(match[1]);
    const info = safeQuestionImageUrl(rawTarget, momentoOrigin);
    if (info && info.needsAuth && !seen.has(info.url)) {
      seen.add(info.url);
      urls.push(info.url);
    }
  }
  return urls;
}

function renderZoomIcon(jsx, key = "zoom-ico") {
  return jsx("svg", {
    width: 14,
    height: 14,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "1.6",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("circle", { cx: "7", cy: "7", r: "4.5" }, "c"),
      jsx("path", { d: "M10.5 10.5L14 14" }, "h"),
    ],
  }, key);
}

function shouldSuppressExcludedMarkdownImage(rawUrl, momentoOrigin, excludeImageKeys) {
  if (!excludeImageKeys || typeof excludeImageKeys.has !== "function" || excludeImageKeys.size === 0) {
    return false;
  }
  const key = canonicalizeMediaComparisonKey(rawUrl, momentoOrigin);
  return Boolean(key && excludeImageKeys.has(key));
}

function renderMarkdownImageNode(jsx, {
  alt,
  rawUrl,
  momentoOrigin = null,
  resolveImageSrc = null,
  onZoomImage = null,
  excludeImageKeys = null,
  block = false,
  key = "img",
}) {
  if (shouldSuppressExcludedMarkdownImage(rawUrl, momentoOrigin, excludeImageKeys)) {
    return null;
  }
  const info = safeQuestionImageUrl(rawUrl, momentoOrigin);
  if (!info) return null;
  const resolvedSrc = typeof resolveImageSrc === "function"
    ? resolveImageSrc(rawUrl)
    : (info.needsAuth ? null : info.url);
  const label = alt || "Image preview";
  const wrapClass = block ? "qm-image-block" : "qm-image-wrap";
  const wrapTag = block ? "div" : "span";
  return jsx(wrapTag, {
    className: wrapClass,
    "data-t3-pill-md-image": "true",
    children: [
      ...(resolvedSrc
        ? [jsx("img", {
          className: "qm-image",
          src: resolvedSrc,
          alt: alt || "",
          loading: "lazy",
        }, "img")]
        : [jsx(wrapTag, {
          className: "qm-image-placeholder",
          children: label,
        }, "ph")]),
      ...(resolvedSrc && typeof onZoomImage === "function"
        ? [jsx("button", {
          type: "button",
          className: "mo-preview-zoom-btn",
          "aria-label": `Zoom ${label}`,
          title: `Inspect ${label}`,
          onClick: (event) => {
            event?.stopPropagation?.();
            event?.preventDefault?.();
            onZoomImage({ src: resolvedSrc, alt: alt || "", caption: "", label });
          },
          children: renderZoomIcon(jsx, "zico"),
        }, "zoom")]
        : []),
    ],
  }, key);
}

function renderInlineMarkdown(jsx, source, options = {}) {
  const {
    stopLinkPropagation, keyPrefix = "in", momentoOrigin, resolveImageSrc,
    onZoomImage, onOpenThread, allowLinks = true, excludeImageKeys = null,
  } = options;
  const text = typeof source === "string" ? source : "";
  if (!text) return null;
  const nodes = [];
  let cursor = 0;
  let tokIdx = 0;

  const pushText = (str) => {
    if (!str) return;
    if (nodes.length > 0 && typeof nodes[nodes.length - 1] === "string") {
      nodes[nodes.length - 1] += str;
    } else {
      nodes.push(str);
    }
  };

  const pushLink = (href, children) => {
    const isThread = href.startsWith("t3-thread://");
    nodes.push(jsx("a", {
      href,
      ...(isThread ? {} : { target: "_blank", rel: "noopener noreferrer" }),
      onClick: (event) => {
        if (isThread && typeof onOpenThread === "function") onOpenThread({ href }, event);
        else if (stopLinkPropagation) event?.stopPropagation?.();
      },
      children,
    }, `${keyPrefix}-a-${tokIdx++}`));
  };

  while (cursor < text.length) {
    // Escaped punctuation
    if (text[cursor] === "\\" && cursor + 1 < text.length && /[\\`*_{}[\]()#+\-.!~|>]/.test(text[cursor + 1])) {
      pushText(text[cursor + 1]);
      cursor += 2;
      continue;
    }

    // Inline code span: `...` or ``...``
    if (text[cursor] === "`") {
      let tickEnd = cursor;
      while (tickEnd < text.length && text[tickEnd] === "`") tickEnd += 1;
      const fence = text.slice(cursor, tickEnd);
      const closeIdx = text.indexOf(fence, tickEnd);
      if (closeIdx !== -1) {
        let codeContent = text.slice(tickEnd, closeIdx);
        if (codeContent.length >= 2 && codeContent.startsWith(" ") && codeContent.endsWith(" ") && /[^ ]/.test(codeContent)) {
          codeContent = codeContent.slice(1, -1);
        }
        nodes.push(jsx("code", { children: codeContent }, `${keyPrefix}-c-${tokIdx++}`));
        cursor = closeIdx + fence.length;
        continue;
      }
      pushText(fence);
      cursor = tickEnd;
      continue;
    }

    // Consume the URL before interpreting underscores or other Markdown in it.
    if (allowLinks && /[ht]/i.test(text[cursor])
        && (cursor === 0 || /[\s(\[<'"*_~]/.test(text[cursor - 1]))) {
      const match = BARE_QUESTION_URL_RE.exec(text.slice(cursor));
      if (match) {
        const url = trimBareQuestionUrl(match[0]);
        const href = safeQuestionLinkHref(url);
        if (href) pushLink(href, url);
        else pushText(url);
        cursor += url.length;
        continue;
      }
    }

    // Markdown image: ![alt](url) — MUST be parsed BEFORE [label](href)
    if (text[cursor] === "!" && text[cursor + 1] === "[") {
      const closeBracket = text.indexOf("]", cursor + 2);
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const closeParen = scanMarkdownLinkDestinationCloseParen(text, closeBracket + 1);
        if (closeParen !== -1) {
          const alt = text.slice(cursor + 2, closeBracket);
          const rawUrl = stripMarkdownImageTitle(text.slice(closeBracket + 2, closeParen));
          if (shouldSuppressExcludedMarkdownImage(rawUrl, momentoOrigin, excludeImageKeys)) {
            cursor = closeParen + 1;
            continue;
          }
          const imgNode = renderMarkdownImageNode(jsx, {
            alt,
            rawUrl,
            momentoOrigin,
            resolveImageSrc,
            onZoomImage,
            excludeImageKeys,
            block: false,
            key: `${keyPrefix}-img-${tokIdx++}`,
          });
          if (imgNode) {
            nodes.push(imgNode);
          } else {
            pushText(alt);
          }
          cursor = closeParen + 1;
          continue;
        }
      }
    }

    // Markdown link: [label](href)
    if (text[cursor] === "[") {
      let depth = 1;
      let closeBracket = cursor;
      while (++closeBracket < text.length) {
        if (text[closeBracket] === "\\") closeBracket++;
        else if (text[closeBracket] === "[") depth++;
        else if (text[closeBracket] === "]" && --depth === 0) break;
      }
      if (closeBracket !== -1 && text[closeBracket + 1] === "(") {
        const closeParen = scanMarkdownLinkDestinationCloseParen(text, closeBracket + 1);
        if (closeParen !== -1) {
          const label = text.slice(cursor + 1, closeBracket);
          const rawHref = stripMarkdownImageTitle(text.slice(closeBracket + 2, closeParen));
          const safeHref = allowLinks && safeQuestionLinkHref(rawHref);
          if (safeHref) {
            // A URL in a label is text, even inside emphasis. Never nest anchors.
            const labelChildren = renderInlineMarkdown(jsx, label, {
              ...options,
              allowLinks: false,
              keyPrefix: `${keyPrefix}-l${tokIdx}`,
            });
            pushLink(safeHref, labelChildren ?? label);
          } else {
            pushText(label);
          }
          cursor = closeParen + 1;
          continue;
        }
      }
    }

    // Bold: **text** or __text__
    if (
      (text.startsWith("**", cursor) || text.startsWith("__", cursor))
      && cursor + 2 < text.length
      && text[cursor + 2] !== " "
    ) {
      const delim = text.slice(cursor, cursor + 2);
      const closeIdx = text.indexOf(delim, cursor + 2);
      if (closeIdx !== -1 && closeIdx > cursor + 2) {
        const inner = text.slice(cursor + 2, closeIdx);
        nodes.push(
          jsx("strong", {
            children: renderInlineMarkdown(jsx, inner, {
              ...options,
              keyPrefix: `${keyPrefix}-b${tokIdx}`,
            }),
          }, `${keyPrefix}-b-${tokIdx++}`),
        );
        cursor = closeIdx + 2;
        continue;
      }
    }

    // Strikethrough: ~~text~~
    if (text.startsWith("~~", cursor) && cursor + 2 < text.length && text[cursor + 2] !== " ") {
      const closeIdx = text.indexOf("~~", cursor + 2);
      if (closeIdx !== -1 && closeIdx > cursor + 2) {
        const inner = text.slice(cursor + 2, closeIdx);
        nodes.push(
          jsx("del", {
            children: renderInlineMarkdown(jsx, inner, {
              ...options,
              keyPrefix: `${keyPrefix}-d${tokIdx}`,
            }),
          }, `${keyPrefix}-d-${tokIdx++}`),
        );
        cursor = closeIdx + 2;
        continue;
      }
    }

    // Italic: *text* or _text_ (underscore only on word boundary so snake_case is preserved)
    if (
      (text[cursor] === "*" || text[cursor] === "_")
      && text[cursor + 1] !== text[cursor]
      && text[cursor + 1] !== " "
      && text[cursor - 1] !== "/"
      && (text[cursor] === "*" || cursor === 0 || !/[A-Za-z0-9]/.test(text[cursor - 1]))
    ) {
      const delim = text[cursor];
      let closeIdx = text.indexOf(delim, cursor + 1);
      while (closeIdx !== -1 && delim === "_" && closeIdx + 1 < text.length && /[A-Za-z0-9]/.test(text[closeIdx + 1])) {
        closeIdx = text.indexOf(delim, closeIdx + 1);
      }
      if (closeIdx !== -1 && closeIdx > cursor + 1 && text[closeIdx - 1] !== " ") {
        const inner = text.slice(cursor + 1, closeIdx);
        nodes.push(
          jsx("em", {
            children: renderInlineMarkdown(jsx, inner, {
              ...options,
              keyPrefix: `${keyPrefix}-i${tokIdx}`,
            }),
          }, `${keyPrefix}-i-${tokIdx++}`),
        );
        cursor = closeIdx + 1;
        continue;
      }
    }

    // Line break
    if (text[cursor] === "\n") {
      nodes.push(jsx("br", {}, `${keyPrefix}-br-${tokIdx++}`));
      cursor += 1;
      continue;
    }

    pushText(text[cursor]);
    cursor += 1;
  }

  return nodes.length === 1 ? nodes[0] : nodes;
}

const MAX_TABLE_COLUMNS = 64;
const MAX_TABLE_CELLS = 4000;

function splitRawTableCells(line) {
  const trimmed = line.trim();
  const hasLeadingPipe = trimmed.startsWith("|");
  let start = hasLeadingPipe ? 1 : 0;
  let end = trimmed.length;
  if (end > start && trimmed[end - 1] === "|") {
    let backslashes = 0;
    for (let k = end - 2; k >= start && trimmed[k] === "\\"; k -= 1) {
      backslashes += 1;
    }
    if (backslashes % 2 === 0) end -= 1;
  }
  const lastBacktickRunStart = new Map();
  for (let p = start; p < end; ) {
    if (trimmed[p] === "`") {
      let runEnd = p;
      while (runEnd < end && trimmed[runEnd] === "`") runEnd += 1;
      lastBacktickRunStart.set(runEnd - p, p);
      p = runEnd;
    } else {
      p += 1;
    }
  }
  const cells = [];
  let current = "";
  let inCodeTickLen = 0;
  let i = start;
  while (i < end) {
    const ch = trimmed[i];
    if (ch === "\\" && i + 1 < end) {
      if (trimmed[i + 1] === "\\") {
        current += "\\\\";
        i += 2;
        continue;
      }
      if (trimmed[i + 1] === "|") {
        current += "|";
        i += 2;
        continue;
      }
    }
    if (ch === "`") {
      let runEnd = i;
      while (runEnd < end && trimmed[runEnd] === "`") runEnd += 1;
      const tickLen = runEnd - i;
      if (inCodeTickLen === 0) {
        const lastStart = lastBacktickRunStart.get(tickLen) ?? -1;
        if (lastStart > i) {
          inCodeTickLen = tickLen;
        }
      } else if (inCodeTickLen === tickLen) {
        inCodeTickLen = 0;
      }
      current += trimmed.slice(i, runEnd);
      i = runEnd;
      continue;
    }
    if (ch === "|" && inCodeTickLen === 0) {
      cells.push(current.trim());
      current = "";
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableAlignments(line) {
  if (!line) return null;
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;
  const cells = splitRawTableCells(trimmed);
  if (cells.length === 0 || cells.length > MAX_TABLE_COLUMNS) return null;
  if (cells.length === 1 && !trimmed.startsWith("|") && !trimmed.endsWith("|")) return null;
  const alignments = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    alignments.push(left && right ? "center" : right ? "right" : "left");
  }
  return alignments;
}

function isTableSeparatorLine(line) {
  return parseTableAlignments(line) !== null;
}

function splitTableRow(line) {
  return splitRawTableCells(line).map((cell) => cell.replace(/<br\s*\/?>/gi, "\n").trim());
}

function measureListIndent(line) {
  let indent = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === " ") indent += 1;
    else if (ch === "\t") indent += 2;
    else break;
  }
  return indent;
}

function parseListLine(line) {
  const trimmedStart = line.trimStart();
  const ulMatch = trimmedStart.match(/^[-*+]\s+(.*)$/);
  if (ulMatch) {
    return { type: "ul", indent: measureListIndent(line), text: ulMatch[1] };
  }
  const olMatch = trimmedStart.match(/^(\d+)[.)]\s+(.*)$/);
  if (olMatch) {
    return { type: "ol", start: Number(olMatch[1]), indent: measureListIndent(line), text: olMatch[2] };
  }
  return null;
}

// Bounded per-jsx LRU cache for rendered question markdown trees so typing
// in composer/approval inputs never re-parses or re-allocates unchanged
// markdown blocks, tables, lists, or inline formatted option labels.
const MARKDOWN_RENDER_CACHE_MAX = 256;
const markdownRenderCacheByJsx = new WeakMap();
const markdownCacheObjIds = new WeakMap();
let markdownCacheObjSeq = 0;

function getMarkdownCacheRefId(ref) {
  if (ref === null || ref === undefined) return "0";
  if (typeof ref !== "object" && typeof ref !== "function") return String(ref);
  let id = markdownCacheObjIds.get(ref);
  if (id === undefined) {
    id = String(++markdownCacheObjSeq);
    markdownCacheObjIds.set(ref, id);
  }
  return id;
}

export function renderQuestionMarkdown(jsx, text, {
  inline = false,
  stopLinkPropagation = false,
  momentoOrigin = null,
  resolveImageSrc = null,
  onZoomImage = null,
  onOpenThread = null,
  excludeImageKeys = null,
} = {}, key = "md") {
  const raw = typeof text === "string" ? text.replace(/\r\n?/g, "\n") : "";
  if (!raw) return null;

  let mdCache = null;
  let mdCacheKey = null;
  if (typeof jsx === "function") {
    mdCache = markdownRenderCacheByJsx.get(jsx);
    if (!mdCache) {
      mdCache = new Map();
      markdownRenderCacheByJsx.set(jsx, mdCache);
    }
    const excludeSig = excludeImageKeys instanceof Set
      ? (excludeImageKeys.size > 0 ? [...excludeImageKeys].sort().join("\u001e") : "")
      : (Array.isArray(excludeImageKeys) && excludeImageKeys.length > 0 ? excludeImageKeys.join("\u001e") : "");
    mdCacheKey = [
      inline ? "1" : "0",
      stopLinkPropagation ? "1" : "0",
      key,
      String(momentoOrigin ?? ""),
      getMarkdownCacheRefId(resolveImageSrc),
      getMarkdownCacheRefId(onZoomImage),
      getMarkdownCacheRefId(onOpenThread),
      excludeSig,
      raw,
    ].join("\u001f");
    if (mdCache.has(mdCacheKey)) {
      const cached = mdCache.get(mdCacheKey);
      mdCache.delete(mdCacheKey);
      mdCache.set(mdCacheKey, cached);
      return cached;
    }
  }
  const cacheRenderedMarkdown = (result) => {
    if (mdCache && mdCacheKey !== null) {
      if (mdCache.has(mdCacheKey)) mdCache.delete(mdCacheKey);
      mdCache.set(mdCacheKey, result);
      while (mdCache.size > MARKDOWN_RENDER_CACHE_MAX) {
        const oldestKey = mdCache.keys().next().value;
        if (oldestKey === undefined) break;
        mdCache.delete(oldestKey);
      }
    }
    return result;
  };

  const inlineOpts = {
    stopLinkPropagation,
    momentoOrigin,
    resolveImageSrc,
    onZoomImage,
    onOpenThread,
    excludeImageKeys,
  };

  if (inline) {
    return cacheRenderedMarkdown(jsx("span", {
      className: "question-markdown is-inline",
      "data-t3-pill-markdown": "inline",
      children: renderInlineMarkdown(jsx, raw, { ...inlineOpts, keyPrefix: `${key}-il` }),
    }, key));
  }

  // Some bridge payloads encode every Markdown line break twice. Only
  // decode that form for a single line with explicit list markers.
  const lines = !raw.includes("\n") && !raw.includes("```") && /\\n(?:\d+[.)]|[-*])\s/.test(raw)
    ? raw.split("\\n") : raw.split("\n");
  const blocks = [];
  let remainingTableCells = MAX_TABLE_CELLS;
  let i = 0;
  let bIdx = 0;

  const isBlockStart = (idx) => {
    const line = lines[idx] ?? "";
    const trimmed = line.trim();
    if (!trimmed) return true;
    if (/^(?:```|~~~)/.test(trimmed)) return true;
    if (/^#{1,6}\s+/.test(trimmed)) return true;
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) return true;
    if (/^>\s?/.test(trimmed)) return true;
    if (STANDALONE_IMAGE_LINE_RE.test(trimmed)) return true;
    if (parseListLine(line)) return true;
    if (line.includes("|") && idx + 1 < lines.length && isTableSeparatorLine(lines[idx + 1])) return true;
    return false;
  };

  const parseListBlock = (startIdx, listKeyPrefix) => {
    const first = parseListLine(lines[startIdx]);
    if (!first) return { node: null, nextIdx: startIdx };
    const listType = first.type;
    const baseIndent = first.indent;
    const items = [];
    let cursor = startIdx;

    while (cursor < lines.length) {
      while (cursor < lines.length && !lines[cursor].trim()) cursor++;
      if (cursor === lines.length) break;
      const parsed = parseListLine(lines[cursor]);
      if (!parsed) break;
      if (parsed.indent < baseIndent) break;
      if (parsed.indent === baseIndent && parsed.type !== listType) break;

      if (parsed.indent > baseIndent) {
        const nested = parseListBlock(cursor, `${listKeyPrefix}-sub-${items.length}`);
        if (nested.node && items.length > 0) {
          items[items.length - 1].children.push(nested.node);
          cursor = nested.nextIdx;
          continue;
        }
        break;
      }

      items.push({ text: parsed.text, children: [] });
      cursor += 1;

      while (cursor < lines.length) {
        const nextParsed = parseListLine(lines[cursor]);
        if (!nextParsed && lines[cursor].trim() && measureListIndent(lines[cursor]) > baseIndent
          && !isBlockStart(cursor)) {
          items.at(-1).text += "\n" + lines[cursor++].trimStart();
          continue;
        }
        if (!nextParsed || nextParsed.indent <= baseIndent) break;
        const nested = parseListBlock(cursor, `${listKeyPrefix}-sub-${items.length - 1}-${cursor}`);
        if (!nested.node) break;
        items[items.length - 1].children.push(nested.node);
        cursor = nested.nextIdx;
      }
    }

    const node = jsx(listType, {
      ...(first.type === "ol" && Number.isSafeInteger(first.start) ? { start: first.start } : {}),
      children: items.map((item, li) => {
        const taskMatch = listType === "ul" ? item.text.match(/^\[([ xX])\]\s+(.*)$/s) : null;
        const itemText = taskMatch ? taskMatch[2] : item.text;
        const isChecked = taskMatch ? taskMatch[1].toLowerCase() === "x" : undefined;
        const inlineContent = renderInlineMarkdown(jsx, itemText, {
          ...inlineOpts,
          keyPrefix: `${listKeyPrefix}-${li}`,
        });
        const liContent = taskMatch
          ? [
            jsx("input", {
              type: "checkbox",
              className: "qm-task-checkbox",
              checked: isChecked,
              readOnly: true,
              disabled: true,
              "aria-label": isChecked ? "Completed task" : "Incomplete task",
            }, `cb-${li}`),
            jsx("span", {
              className: `qm-task-text${isChecked ? " is-checked" : ""}`,
              children: inlineContent,
            }, `tx-${li}`),
          ]
          : inlineContent;
        const liChildren = item.children.length > 0
          ? (Array.isArray(liContent) ? [...liContent, ...item.children] : [liContent, ...item.children])
          : liContent;
        return jsx("li", {
          ...(taskMatch ? { className: "qm-task-item" } : {}),
          children: liChildren,
        }, `li-${li}`);
      }),
    }, listKeyPrefix);

    return { node, nextIdx: cursor };
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})\s*([A-Za-z0-9_+#.-]*)[^~`]*$/);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const lang = fenceMatch[2] || "";
      i += 1;
      const codeLines = [];
      const closingFence = new RegExp(`^${fence[0]}{${fence.length},}$`);
      while (i < lines.length && !closingFence.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const codeText = codeLines.join("\n");
      blocks.push(
        jsx("div", {
          className: "qm-code-block",
          children: [
            jsx("div", {
              className: "qm-code-header",
              "data-t3-pill-md-chrome": "true",
              children: [
                jsx("span", {
                  className: `qm-code-lang${lang ? "" : " is-empty"}`,
                  children: lang || "text",
                }, "lang"),
                jsx("button", {
                  type: "button",
                  className: "qm-code-copy",
                  "aria-label": "Copy code",
                  onClick: (event) => {
                    event?.stopPropagation?.();
                    try {
                      void globalThis?.navigator?.clipboard?.writeText?.(codeText)?.catch?.(() => {});
                    } catch {
                      // Best-effort clipboard write.
                    }
                  },
                  children: "Copy",
                }, "copy"),
              ],
            }, "hdr"),
            jsx("pre", {
              children: jsx("code", { children: codeText }, "code"),
            }, "pre"),
          ],
        }, `${key}-cb-${bIdx++}`),
      );
      continue;
    }

    // Standalone block-level image line: ![alt](url)
    const imgMatch = trimmed.match(STANDALONE_IMAGE_LINE_RE);
    if (imgMatch) {
      const alt = imgMatch[1];
      const rawUrl = stripMarkdownImageTitle(imgMatch[2]);
      if (shouldSuppressExcludedMarkdownImage(rawUrl, momentoOrigin, excludeImageKeys)) {
        i += 1;
        continue;
      }
      const imgNode = renderMarkdownImageNode(jsx, {
        alt,
        rawUrl,
        momentoOrigin,
        resolveImageSrc,
        onZoomImage,
        excludeImageKeys,
        block: true,
        key: `${key}-img-${bIdx++}`,
      });
      if (imgNode) {
        blocks.push(imgNode);
      } else if (alt) {
        blocks.push(jsx("p", { children: alt }, `${key}-imgfb-${bIdx++}`));
      }
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      const level = Math.min(6, Math.max(1, headingMatch[1].length));
      const tag = `h${level}`;
      blocks.push(
        jsx(tag, {
          children: renderInlineMarkdown(jsx, headingMatch[2], { ...inlineOpts, keyPrefix: `${key}-h${bIdx}` }),
        }, `${key}-h-${bIdx++}`),
      );
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(jsx("hr", {}, `${key}-hr-${bIdx++}`));
      i += 1;
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(
        jsx("blockquote", {
          children: jsx("p", {
            children: renderInlineMarkdown(jsx, quoteLines.join("\n"), { ...inlineOpts, keyPrefix: `${key}-q${bIdx}` }),
          }, "p"),
        }, `${key}-bq-${bIdx++}`),
      );
      continue;
    }

    // GFM Table
    if (line.includes("|") && i + 1 < lines.length) {
      const alignments = parseTableAlignments(lines[i + 1]);
      if (alignments && alignments.length <= MAX_TABLE_COLUMNS) {
        const colCount = alignments.length;
        const headers = splitTableRow(line);
        if (headers.length === colCount) {
          let endIdx = i + 2;
          const rawBodyLines = [];
          let exceededBounds = colCount > remainingTableCells;
          if (!exceededBounds) {
            while (endIdx < lines.length && lines[endIdx].trim() && lines[endIdx].includes("|")) {
              if ((rawBodyLines.length + 2) * colCount > remainingTableCells) {
                exceededBounds = true;
                break;
              }
              rawBodyLines.push(lines[endIdx]);
              endIdx += 1;
            }
          }
          if (!exceededBounds) {
            remainingTableCells -= (rawBodyLines.length + 1) * colCount;
            i = endIdx;
            const bodyRows = rawBodyLines.map((rowLine) => splitTableRow(rowLine));
            const alignStyle = (ci) => {
              const align = alignments[ci] ?? "left";
              return align === "left" ? undefined : { textAlign: align };
            };
            blocks.push(
              jsx("div", {
                className: "qm-table-wrap",
                children: jsx("table", {
                  children: [
                    jsx("thead", {
                      children: jsx("tr", {
                        children: headers.map((cell, ci) => {
                          const style = alignStyle(ci);
                          return jsx("th", {
                            ...(style ? { style } : {}),
                            children: renderInlineMarkdown(jsx, cell, { ...inlineOpts, keyPrefix: `${key}-th${bIdx}-${ci}` }),
                          }, `th-${ci}`);
                        }),
                      }, "tr"),
                    }, "thead"),
                    jsx("tbody", {
                      children: bodyRows.map((row, ri) =>
                        jsx("tr", {
                          children: headers.map((_, ci) => {
                            const style = alignStyle(ci);
                            return jsx("td", {
                              ...(style ? { style } : {}),
                              children: renderInlineMarkdown(jsx, row[ci] ?? "", { ...inlineOpts, keyPrefix: `${key}-td${bIdx}-${ri}-${ci}` }),
                            }, `td-${ci}`);
                          }),
                        }, `tr-${ri}`),
                      ),
                    }, "tbody"),
                  ],
                }, "tbl"),
              }, `${key}-tbl-${bIdx++}`),
            );
            continue;
          }
          while (endIdx < lines.length && lines[endIdx].trim() && lines[endIdx].includes("|")) {
            endIdx += 1;
          }
          blocks.push(
            jsx("p", {
              children: renderInlineMarkdown(jsx, lines.slice(i, endIdx).join("\n"), { ...inlineOpts, keyPrefix: `${key}-p${bIdx}` }),
            }, `${key}-p-${bIdx++}`),
          );
          i = endIdx;
          continue;
        }
      }
    }

    // Unordered / Ordered list (supports nested sub-lists by indentation)
    const listStart = parseListLine(line);
    if (listStart) {
      const { node, nextIdx } = parseListBlock(i, `${key}-${listStart.type}-${bIdx++}`);
      if (node) blocks.push(node);
      i = nextIdx > i ? nextIdx : i + 1;
      continue;
    }

    // Paragraph
    const paraLines = [line];
    i += 1;
    while (i < lines.length && !isBlockStart(i)) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(
      jsx("p", {
        children: renderInlineMarkdown(jsx, paraLines.join("\n"), { ...inlineOpts, keyPrefix: `${key}-p${bIdx}` }),
      }, `${key}-p-${bIdx++}`),
    );
  }

  return cacheRenderedMarkdown(jsx("div", {
    className: "question-markdown",
    "data-t3-pill-markdown": "block",
    children: blocks,
  }, key));
}

/* ---- Hidden / control character scanner (verbatim from Momento HostApprovalCard.tsx) ---- */
const HIDDEN_OR_CONTROL_CHAR_RE = /^[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]$/u;

function isHiddenOrControlChar(code) {
  if (code === 0x000a || code === 0x0009) return false;
  if (code === 0x2800) return true;
  return HIDDEN_OR_CONTROL_CHAR_RE.test(String.fromCodePoint(code));
}

export function scanHiddenChars(text) {
  const str = typeof text === "string" ? text : "";
  const segments = [];
  let hasHiddenChars = false;
  let buffer = "";
  for (const ch of str) {
    const code = ch.codePointAt(0);
    if (code === undefined || !isHiddenOrControlChar(code)) {
      buffer += ch;
      continue;
    }
    hasHiddenChars = true;
    if (buffer.length > 0) {
      segments.push({ kind: "text", value: buffer });
      buffer = "";
    }
    const hex = code.toString(16).toUpperCase().padStart(4, "0");
    const label = `U+${hex}`;
    const token = code === 0x000d ? "[\\r]" : `[${label}]`;
    segments.push({ kind: "hidden", token, code: label });
  }
  if (buffer.length > 0) {
    segments.push({ kind: "text", value: buffer });
  }
  return { hasHiddenChars, segments };
}

function scannedTextToPlainString(scan) {
  if (!scan.hasHiddenChars) {
    return scan.segments[0]?.kind === "text" ? scan.segments[0].value : "";
  }
  return scan.segments.map((seg) => (seg.kind === "text" ? seg.value : seg.token)).join("");
}

function renderScannedText(jsx, scan) {
  if (!scan.hasHiddenChars) {
    return scan.segments[0]?.kind === "text" ? scan.segments[0].value : "";
  }
  return scan.segments.map((seg, idx) =>
    seg.kind === "text"
      ? seg.value
      : jsx("span", {
        className: "mo-host-ap-hidden-char",
        "data-hidden-char": seg.code,
        title: `Hidden or control character ${seg.code}`,
        children: seg.token,
      }, `hc-${idx}`),
  );
}

/* ---- Safe inline React SVG icon helpers (zero innerHTML) ---- */

function renderProviderIcon(jsx, { provider, model, size = 14, className = "" } = {}, key) {
  const k = normalizeProvider(provider, model);
  const baseClass = k ? "mo-provider-icon" : "mo-provider-icon is-fallback";
  const cls = className ? `${baseClass} ${className}` : baseClass;

  if (k === "codex") {
    return jsx("svg", {
      className: cls,
      "data-provider-icon": "codex",
      width: size,
      height: size,
      preserveAspectRatio: "xMidYMid",
      viewBox: "100 100 411 411",
      fill: "currentColor",
      focusable: "false",
      "aria-hidden": "true",
      children: jsx("path", { fillRule: "evenodd", clipRule: "evenodd", d: CODEX_PATH }, "p"),
    }, key);
  }
  if (k === "claude") {
    return jsx("svg", {
      className: cls,
      "data-provider-icon": "claude",
      width: size,
      height: size,
      preserveAspectRatio: "xMidYMid",
      viewBox: "0 0 256 257",
      fill: "#d97757",
      focusable: "false",
      "aria-hidden": "true",
      children: jsx("path", { d: CLAUDE_PATH }, "p"),
    }, key);
  }
  if (k === "antigravity") {
    return jsx("svg", {
      className: cls,
      "data-provider-icon": "antigravity",
      width: size,
      height: size,
      viewBox: "0 0 128 128",
      fill: "none",
      focusable: "false",
      "aria-hidden": "true",
      children: jsx("image", { href: ANTIGRAVITY_ICON_DATA_URI, width: "128", height: "128" }, "img"),
    }, key);
  }
  if (k === "anthropic") {
    return jsx("svg", {
      className: cls,
      "data-provider-icon": "anthropic",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "currentColor",
      focusable: "false",
      "aria-hidden": "true",
      children: jsx("path", { d: ANTHROPIC_PATH }, "p"),
    }, key);
  }
  if (k === "openrouter") {
    return jsx("svg", {
      className: cls,
      "data-provider-icon": "openrouter",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "currentColor",
      focusable: "false",
      "aria-hidden": "true",
      children: jsx("path", { d: OPENROUTER_PATH }, "p"),
    }, key);
  }
  if (k === "ollama") {
    return jsx("svg", {
      className: cls,
      "data-provider-icon": "ollama",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "currentColor",
      focusable: "false",
      "aria-hidden": "true",
      children: jsx("path", { d: OLLAMA_PATH }, "p"),
    }, key);
  }
  return jsx("svg", {
    className: cls,
    "data-provider-icon": "unknown",
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    focusable: "false",
    "aria-hidden": "true",
    children: [
      jsx("circle", { cx: "12", cy: "12", r: "8" }, "c1"),
      jsx("circle", { cx: "12", cy: "12", r: "2.5", fill: "currentColor", stroke: "none" }, "c2"),
    ],
  }, key);
}

function renderModelIcon(jsx, { model, provider, size = 12, className = "" } = {}, key) {
  const t3Key = normalizeProvider(provider, model);
  const resolved = resolveModelProvider(model, provider);
  const cls = className ? `r6-ico ${className}` : "r6-ico";
  if (t3Key !== null) {
    return renderProviderIcon(jsx, { provider, model, size, className: cls }, key);
  }
  if (resolved === "grok") {
    return jsx("svg", {
      className: cls,
      "data-ico": "grok",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "currentColor",
      "aria-hidden": "true",
      focusable: "false",
      children: jsx("path", {
        d: "M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815",
      }, "p"),
    }, key);
  }
  if (resolved === "kimi") {
    return jsx("svg", {
      className: cls,
      "data-ico": "kimi",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "currentColor",
      "aria-hidden": "true",
      focusable: "false",
      children: [
        jsx("path", { d: "M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z", fill: "#1783FF" }, "p1"),
        jsx("path", { d: "M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z" }, "p2"),
      ],
    }, key);
  }
  if (resolved === "zai") {
    return jsx("svg", {
      className: cls,
      "data-ico": "zai",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "currentColor",
      "aria-hidden": "true",
      focusable: "false",
      children: jsx("path", { d: "M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z" }, "p"),
    }, key);
  }
  if (resolved === "deepseek") {
    return jsx("svg", {
      className: cls,
      "data-ico": "deepseek",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      "aria-hidden": "true",
      focusable: "false",
      children: jsx("path", {
        d: "M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588z",
        fill: "#4D6BFE",
      }, "p"),
    }, key);
  }
  if (resolved === "mistral") {
    return jsx("svg", {
      className: cls,
      "data-ico": "mistral",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      "aria-hidden": "true",
      focusable: "false",
      children: [
        jsx("path", { d: "M3.428 3.4h3.429v3.428H3.428V3.4zm13.714 0h3.43v3.428h-3.43V3.4z", fill: "gold" }, "p1"),
        jsx("path", { d: "M3.428 6.828h6.857v3.429H3.429V6.828zm10.286 0h6.857v3.429h-6.857V6.828z", fill: "#FFAF00" }, "p2"),
        jsx("path", { d: "M3.428 10.258h17.144v3.428H3.428v-3.428z", fill: "#FF8205" }, "p3"),
        jsx("path", { d: "M3.428 13.686h3.429v3.428H3.428v-3.428zm6.858 0h3.429v3.428h-3.429v-3.428zm6.856 0h3.43v3.428h-3.43v-3.428z", fill: "#FA500F" }, "p4"),
        jsx("path", { d: "M0 17.114h10.286v3.429H0v-3.429zm13.714 0H24v3.429H13.714v-3.429z", fill: "#E10500" }, "p5"),
      ],
    }, key);
  }
  return renderProviderIcon(jsx, { provider: null, model: null, size, className: cls }, key);
}

const ACTIVITY_ICON_RULES = [
  {
    kind: "subagent",
    pattern: /\b(subagent|sub-agent|delegate|delegate_task|delegating|spawn_agent|invoke_subagent|define_subagent|manage_subagents|worker|orchestrat|handoff)\b/i,
  },
  {
    kind: "web",
    pattern: /\b(web|browser|browse|fetch|search_web|web_search|webfetch|web_fetch|websearch|http|curl|navigate|screenshot|playwright|preview_[a-z0-9_]*)\b/i,
  },
  {
    kind: "terminal",
    pattern: /\b(bash|shell|terminal|command_execution|command|cmd|exec|exec_command|run_command|run_shell_command|shell_command|run\b|build|compile|install|deploy|git\b|npm\b|cargo\b|docker\b|kubectl\b|ssh\b)\b/i,
  },
  {
    kind: "review",
    pattern: /\b(review|audit|pr\b|pull request|diff|lint|verify|inspect|check-ci|ci\b|test|tests|testing|unittest|jest|vitest|pytest)\b/i,
  },
  {
    kind: "edit",
    pattern: /\b(edit|editing|file_change|write|patch|create|update|modify|refactor|replace|apply_patch|edit_file|write_file|delete|remove|rename|commit|push|merge)\b/i,
  },
  {
    kind: "read",
    pattern: /\b(read|reading|file_search|grep|glob|find|search|tool_search|lookup|list|explore|scan|view|open|read_file|list_dir|rg\b|ls\b)\b/i,
  },
];

export function resolveActivityIconKind(taskOrMeta) {
  if (!taskOrMeta) return "idle";
  const raw = typeof taskOrMeta === "string"
    ? { title: taskOrMeta }
    : (typeof taskOrMeta === "object" ? taskOrMeta : null);
  if (!raw) return "idle";
  // Strictly prioritize live tool/activity metadata over static issue-title text.
  const liveCandidates = [
    raw.activityKind,
    raw.activity_kind,
    raw.toolName,
    raw.tool_name,
    raw.tool,
    raw.command,
    raw.cmd,
    raw.currentActivity,
    raw.current_activity,
    raw.activity,
    raw.statusDetail,
    raw.status_detail,
    raw.activityLabel,
    raw.activity_label,
    raw.action,
    raw.category,
    raw.kind,
    raw.phase,
  ];
  for (const cand of liveCandidates) {
    if (typeof cand !== "string") continue;
    const trimmed = cand.trim();
    if (!trimmed) continue;
    for (const rule of ACTIVITY_ICON_RULES) {
      if (rule.pattern.test(trimmed)) return rule.kind;
    }
  }
  const fallbackCandidates = [
    raw.title,
    raw.label,
    raw.summary,
  ];
  for (const cand of fallbackCandidates) {
    if (typeof cand !== "string") continue;
    const trimmed = cand.trim();
    if (!trimmed) continue;
    for (const rule of ACTIVITY_ICON_RULES) {
      if (rule.pattern.test(trimmed)) return rule.kind;
    }
  }
  return "idle";
}

function extractCurrentThreadActivityFromContext(context) {
  if (!context || typeof context !== "object") return null;
  const nested = context.currentActivity
    ?? context.current_activity
    ?? context.threadActivity
    ?? context.liveActivity
    ?? context.activeActivity
    ?? null;
  const nestedObj = nested && typeof nested === "object" ? nested : null;
  const nestedStr = typeof nested === "string" && nested.trim() ? nested.trim() : null;
  const pick = (...vals) => {
    for (const v of vals) {
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return null;
  };
  const meta = {
    activityKind: pick(nestedObj?.activityKind, nestedObj?.activity_kind, context.activityKind, context.activity_kind),
    toolName: pick(nestedObj?.toolName, nestedObj?.tool_name, context.toolName, context.tool_name),
    tool: pick(nestedObj?.tool, context.tool),
    command: pick(nestedObj?.command, nestedObj?.cmd, context.command, context.cmd),
    currentActivity: pick(nestedObj?.currentActivity, nestedObj?.current_activity, nestedStr),
    activity: pick(nestedObj?.activity, typeof context.activity === "string" ? context.activity : null),
    statusDetail: pick(nestedObj?.statusDetail, nestedObj?.status_detail, context.statusDetail, context.status_detail),
    activityLabel: pick(nestedObj?.activityLabel, nestedObj?.activity_label, context.activityLabel, context.activity_label),
    action: pick(nestedObj?.action, context.action),
    category: pick(nestedObj?.category, context.category),
    kind: pick(nestedObj?.kind, context.kind),
    phase: pick(nestedObj?.phase, context.phase),
    label: pick(nestedObj?.label, nestedObj?.title, nestedObj?.summary),
  };
  const hasAny = Object.values(meta).some((v) => typeof v === "string" && v.length > 0);
  return hasAny ? meta : null;
}

function mergeActivitySources(hostActivity, task) {
  if (!hostActivity && !task) return null;
  if (!hostActivity) return task;
  if (!task) return hostActivity;
  const merged = { ...task };
  for (const [k, v] of Object.entries(hostActivity)) {
    if (typeof v === "string" && v.trim()) {
      merged[k] = v;
    }
  }
  return merged;
}

function resolveOwnActivityLabel(hostActivity, ownTask) {
  const hostLabel = hostActivity?.label
    ?? hostActivity?.activityLabel
    ?? hostActivity?.currentActivity
    ?? hostActivity?.statusDetail
    ?? hostActivity?.activity
    ?? hostActivity?.command
    ?? hostActivity?.toolName
    ?? hostActivity?.tool
    ?? hostActivity?.phase
    ?? null;
  if (typeof hostLabel === "string" && hostLabel.trim()) {
    return hostLabel.trim();
  }
  if (ownTask?.title && typeof ownTask.title === "string" && ownTask.title.trim()) {
    return ownTask.title.trim();
  }
  return "Working...";
}

function renderRunIcon(jsx, className = "c-green", key = "run-ico", activity = null) {
  const kind = resolveActivityIconKind(activity);
  const svgProps = {
    className,
    width: "13",
    height: "13",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
    "data-t3-activity-icon": kind,
  };
  if (kind === "terminal") {
    return jsx("svg", {
      ...svgProps,
      children: jsx("path", { d: "M5 8l4 4-4 4M12 16h7" }, "p"),
    }, key);
  }
  if (kind === "edit") {
    return jsx("svg", {
      ...svgProps,
      children: [
        jsx("path", { d: "M12 20h9" }, "p1"),
        jsx("path", { d: "M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" }, "p2"),
      ],
    }, key);
  }
  if (kind === "read") {
    return jsx("svg", {
      ...svgProps,
      children: [
        jsx("circle", { cx: "11", cy: "11", r: "6.5" }, "c"),
        jsx("path", { d: "m20 20-3.8-3.8" }, "p"),
      ],
    }, key);
  }
  if (kind === "review") {
    return jsx("svg", {
      ...svgProps,
      children: [
        jsx("circle", { cx: "12", cy: "12", r: "8.5" }, "c"),
        jsx("path", { d: "m8.5 12.5 2.4 2.4 4.8-5" }, "p"),
      ],
    }, key);
  }
  if (kind === "subagent") {
    return jsx("svg", {
      ...svgProps,
      children: [
        jsx("circle", { cx: "6", cy: "6", r: "2.5" }, "c1"),
        jsx("circle", { cx: "18", cy: "12", r: "2.5" }, "c2"),
        jsx("circle", { cx: "6", cy: "18", r: "2.5" }, "c3"),
        jsx("path", { d: "M8.5 6h3a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2M8.5 18h3a2 2 0 0 0 2-2" }, "p"),
      ],
    }, key);
  }
  if (kind === "web") {
    return jsx("svg", {
      ...svgProps,
      children: [
        jsx("circle", { cx: "12", cy: "12", r: "9" }, "c"),
        jsx("path", { d: "M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" }, "p"),
      ],
    }, key);
  }
  // Quiet/default activity icon (never hardcoded `>_` terminal SVG)
  return jsx("svg", {
    ...svgProps,
    children: [
      jsx("circle", { cx: "12", cy: "12", r: "8.5" }, "c"),
      jsx("circle", { cx: "12", cy: "12", r: "2", fill: "currentColor", stroke: "none" }, "dot"),
    ],
  }, key);
}

function renderStepDoneIcon(jsx, key = "done-ico") {
  return jsx("svg", {
    width: "12",
    height: "12",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2.2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", { d: "M5 12.5l4.5 4.5L19 7.5" }, "p"),
  }, key);
}

function renderStepPlanIcon(jsx, key = "plan-ico") {
  return jsx("svg", {
    width: "12",
    height: "12",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", { d: "M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2" }, "p"),
  }, key);
}

function renderClockIcon(jsx, key = "clk-ico") {
  return jsx("svg", {
    className: "c-muted",
    width: "13",
    height: "13",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("circle", { cx: "12", cy: "12", r: "8" }, "c"),
      jsx("path", { d: "M12 8v4l2.5 2" }, "p"),
    ],
  }, key);
}

function renderQuestionIcon(jsx, key = "q-ico") {
  return jsx("svg", {
    className: "c-blue",
    width: "13",
    height: "13",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("circle", { cx: "12", cy: "12", r: "9" }, "c1"),
      jsx("path", { d: "M9.5 9.2a2.5 2.5 0 0 1 4.8.8c0 1.6-2.3 2-2.3 3.2" }, "p"),
      jsx("circle", { cx: "12", cy: "17", r: ".6", fill: "currentColor" }, "c2"),
    ],
  }, key);
}

const PILL_COPY_BY_LOCALE = {
  "en-GB": {
    customDurationPlaceholder: "e.g. 45m",
    customDurationLabel: "Custom duration",
    durationSliderLabel: "Duration slider",
    memorySliderLabel: "Memory slider",
    memoryInputLabel: "Memory (GiB)",
    cpuSliderLabel: "CPU slider",
    cpuInputLabel: "CPU (cores)",
    memoryLabel: "memory",
    cpuLabel: "CPU",
    coresUnitLabel: "cores",
    resourceRangeError: (min, max) => `Enter a value between ${min} and ${max}.`,
    resourceNumberInvalid: "Enter a valid positive number.",
    resourceAdjustedNotice: (label, value) =>
      `Value adjusted to ${value} (${label}). Click Approve again to confirm.`,
    decrease: (label) => `Decrease ${label}`,
    increase: (label) => `Increase ${label}`,
    grantScopeLabel: "Grant scope",
    timeLimitLabel: "Time limit",
    readyForTestLabel: "Ready for test",
    approve: "Approve",
    requestChanges: "Request changes",
    all: (n) => `All (${n})`,
    questionStep: (cur, total) => `Question ${cur} of ${total}`,
    testPageStep: (cur, total) => `${cur} / ${total}`,
    requestedPrefix: "Requested",
    threadLineage: "Thread lineage",
    technicalDetails: "Technical details",
    noOpenQuestions: "No open questions in this scope.",
    questionFallback: "Question",
    testsCount: (n) => `${n} tests`,
    questionCount: (n) => (n === 1 ? "1 question" : `${n} questions`),
    optionalReasonPlaceholder: "Optional note or reason...",
    tabRunning: "Running",
    tabWaiting: "Waiting",
    tabQuestions: "Questions",
    tabApprovals: "Approvals",
    tabAdrs: "ADRs",
    panelActiveAgent: "Active agent",
    panelWaitingAgents: "Waiting agents",
    panelApprovals: "Approvals",
    panelNeedsYou: "Needs you",
    panelAdrs: "Architecture decisions",
    waitingAria: (n) => `${n} waiting`,
    questionsAria: (n) => `${n} question${n === 1 ? "" : "s"}`,
    approvalsAria: (n) => `${n} needs approval`,
    readyForTestAria: (n) => `${n} ready for test`,
    adrsAria: (n) => `${n} proposed ADR${n === 1 ? "" : "s"}`,
    adrEmpty: "No proposed ADRs in this scope.",
    adrLoading: "Loading ADR…",
    adrLoadError: "Unable to load ADR details.",
    adrRetry: "Retry",
    adrRevision: (n) => `Rev ${n}`,
    adrApprove: "Approve",
    adrRequestChanges: "Request changes",
    adrReject: "Reject",
    adrSaveEdit: "Save edit",
    adrSaving: "Saving…",
    adrSubmitting: "Submitting…",
    adrCommentLabel: "Review comment",
    adrCommentPlaceholder: "Optional comment (required for Request changes unless inline comments are added)...",
    adrCommentRequired: "Add a review comment or at least one inline comment before requesting changes.",
    adrConflictsTitle: "Conflicts with",
    adrCommentsTitle: "Questions & comments",
    adrCommentsEmpty: "No questions or comments yet.",
    adrCommentKindQuestion: "Question",
    adrCommentKindReply: "Reply",
    adrCommentKindComment: "Comment",
    adrCommentHumanRole: "You",
    adrCommentAgentRole: "Agent",
    adrAskPlaceholder: "Ask a question about this ADR…",
    adrAskSubmit: "Ask question",
    adrAskSubmitting: "Sending…",
    adrAskError: "Failed to post question.",
    adrCommentsRefresh: "Refresh",
    adrJustNow: "just now",
    adrMinutesAgo: (n) => `${n}m ago`,
    adrHoursAgo: (n) => `${n}h ago`,
    adrSupersedes: "Supersedes",
    adrSupersededBy: "Superseded by",
    adrSourcePath: "Source",
    adrImplementation: "Implementation",
    adrStatusProposed: "Proposed",
    adrStatusApproved: "Approved",
    adrStatusChangesRequested: "Changes requested",
    adrStatusRejected: "Rejected",
    adrStatusDeprecated: "Deprecated",
    adrStatusSuperseded: "Superseded",
    adrImplNotStarted: "Not started",
    adrImplInProgress: "In progress",
    adrImplPartial: "Partial",
    adrImplImplemented: "Implemented",
    adrImplVerified: "Verified",
    adrImplNotApplicable: "Not applicable",
    adrDecisionSuccess: "Decision recorded.",
    adrDecisionError: "Failed to record ADR decision.",
    adrDecisionUnavailable: "ADR decisions are unavailable.",
    adrEditSaved: "ADR edits saved.",
    adrEditSaveError: "Failed to save ADR edits.",
    adrEditUnavailable: "ADR editing is unavailable.",
    adrUpdatedRemotely: "This ADR was updated remotely to a newer revision. Your draft was reset to the latest version.",
    adrOpenInMomento: "Open in Momento",
    expand: "Expand",
    collapse: "Collapse",
    noWaitingTasks: "No waiting tasks in this scope.",
    approvalFallbackTitle: "Approval required",
    approvalBadge: "Approval",
    mdrDefaultTitle: "Markdown review",
    mdrEdit: "Edit",
    mdrEdited: "Edited",
    mdrDone: "Done",
    mdrCancel: "Cancel",
    mdrEmptyPreview: "No content yet. Click Edit to add text.",
    mdrEditorLabel: (title) => `Edit ${title}`,
    mdrEditorPlaceholder: "Enter markdown text...",
    mdrSizeError: (maxBytes, currentBytes) => `Edited markdown exceeds the ${maxBytes.toLocaleString("en-GB")}-byte limit (${currentBytes.toLocaleString("en-GB")} bytes). Shorten the document before saving or submitting.`,
    mdrEditedFromOriginal: "Document edited from original.",
    mdrResetEdits: "Reset edits",
    mdrModesAriaLabel: "Markdown review modes",
    mdrTabReview: "Review",
    mdrTabDiff: "Diff",
    mdrSelectToComment: "Select text above to comment on a passage.",
    mdrAddComment: "Add comment",
    mdrSaveComment: "Save comment",
    mdrSave: "Save",
    mdrRemove: "Remove",
    mdrQuotedPassageLabel: "Quoted passage (optional)",
    mdrInlineCommentLabel: "Inline review comment",
    mdrCommentPlaceholder: "Write a comment on this passage...",
    mdrCommentLengthError: (maxChars, currentChars) => `Comment exceeds the ${maxChars.toLocaleString("en-GB")}-character limit (${currentChars.toLocaleString("en-GB")} characters). Shorten the comment before saving.`,
    mdrCommentSubmitLengthError: (maxChars, currentChars) => `Comment exceeds the ${maxChars.toLocaleString("en-GB")}-character limit (${currentChars.toLocaleString("en-GB")} characters). Shorten the comment before submitting.`,
    mdrCommentCount: (n) => (n === 1 ? "1 comment" : `${n} comments`),
    mdrDiffAriaLabel: "Markdown line diff",
    mdrNoDiff: "No differences.",
    playAudio: "Play audio",
    pauseAudio: "Pause audio",
    loadingAudio: "Loading audio…",
    audioUnavailable: "Audio unavailable",
    retryAudio: "Retry",
    audioSeekLabel: "Seek audio",
    galleryLabel: "Screenshots",
    galleryCount: (n) => (n === 1 ? "1 screenshot" : `${n} screenshots`),
    galleryCounter: (index, total) => `${index} / ${total}`,
    galleryOpenAria: (index, total, label) => (label ? `Open screenshot ${index} of ${total}: ${label}` : `Open screenshot ${index} of ${total}`),
    galleryPrev: "Previous image",
    galleryNext: "Next image",
    galleryClose: "Close preview",
    galleryZoomIn: "Zoom in",
    galleryZoomOut: "Zoom out",
    galleryZoomReset: "Reset zoom to fit",
    galleryZoomFit: "Fit",
    galleryLoading: "Loading image…",
    galleryUnavailable: "Image unavailable",
    galleryRetry: "Retry",
    galleryImagePreview: "Image preview",
  },
  th: {
    customDurationPlaceholder: "เช่น 45m",
    customDurationLabel: "กำหนดระยะเวลาเอง",
    durationSliderLabel: "ตัวเลื่อนระยะเวลา",
    memorySliderLabel: "ตัวเลื่อนหน่วยความจำ",
    memoryInputLabel: "หน่วยความจำ (GiB)",
    cpuSliderLabel: "ตัวเลื่อนซีพียู",
    cpuInputLabel: "ซีพียู (คอร์)",
    memoryLabel: "หน่วยความจำ",
    cpuLabel: "ซีพียู",
    coresUnitLabel: "คอร์",
    resourceRangeError: (min, max) => `กรุณาระบุค่าระหว่าง ${min} ถึง ${max}`,
    resourceNumberInvalid: "กรุณาระบุตัวเลขที่มากกว่า 0",
    resourceAdjustedNotice: (label, value) =>
      `ปรับค่า${label}เป็น ${value} แล้ว กรุณาคลิกอนุมัติอีกครั้งเพื่อยืนยัน`,
    decrease: (label) => `ลด${label}`,
    increase: (label) => `เพิ่ม${label}`,
    grantScopeLabel: "ขอบเขตสิทธิ์",
    timeLimitLabel: "ระยะเวลา",
    readyForTestLabel: "พร้อมทดสอบ",
    approve: "อนุมัติ",
    requestChanges: "ขอแก้ไข",
    all: (n) => `ทั้งหมด (${n})`,
    questionStep: (cur, total) => `คำถาม ${cur} จาก ${total}`,
    testPageStep: (cur, total) => `${cur} / ${total}`,
    requestedPrefix: "ที่ขอ",
    threadLineage: "สายลำดับเธรด",
    technicalDetails: "รายละเอียดเทคนิค",
    noOpenQuestions: "ไม่มีคำถามที่เปิดอยู่ในขอบเขตนี้",
    questionFallback: "คำถาม",
    testsCount: (n) => `${n} รายการทดสอบ`,
    questionCount: (n) => `${n} คำถาม`,
    optionalReasonPlaceholder: "หมายเหตุหรือเหตุผลเพิ่มเติม (ไม่บังคับ)...",
    tabRunning: "กำลังทำงาน",
    tabWaiting: "กำลังรอ",
    tabQuestions: "คำถาม",
    tabApprovals: "รออนุมัติ",
    tabAdrs: "ADR",
    panelActiveAgent: "เอเจนต์ที่กำลังทำงาน",
    panelWaitingAgents: "เอเจนต์ที่กำลังรอ",
    panelApprovals: "การอนุมัติ",
    panelNeedsYou: "รอการตอบกลับ",
    panelAdrs: "การตัดสินใจเชิงสถาปัตยกรรม",
    waitingAria: (n) => `กำลังรอ ${n}`,
    questionsAria: (n) => `คำถาม ${n} รายการ`,
    approvalsAria: (n) => `รออนุมัติ ${n} รายการ`,
    readyForTestAria: (n) => `พร้อมทดสอบ ${n} รายการ`,
    adrsAria: (n) => `ADR ที่เสนอ ${n} รายการ`,
    adrEmpty: "ไม่มี ADR ที่รอพิจารณาในขอบเขตนี้",
    adrLoading: "กำลังโหลด ADR…",
    adrLoadError: "ไม่สามารถโหลดรายละเอียด ADR ได้",
    adrRetry: "ลองอีกครั้ง",
    adrRevision: (n) => `ฉบับที่ ${n}`,
    adrApprove: "อนุมัติ",
    adrRequestChanges: "ขอแก้ไข",
    adrReject: "ปฏิเสธ",
    adrSaveEdit: "บันทึกการแก้ไข",
    adrSaving: "กำลังบันทึก…",
    adrSubmitting: "กำลังส่ง…",
    adrCommentLabel: "ความคิดเห็นประกอบการตรวจสอบ",
    adrCommentPlaceholder: "ความคิดเห็นเพิ่มเติม (จำเป็นเมื่อเลือกขอแก้ไข หากไม่มีความคิดเห็นในเอกสาร)...",
    adrCommentRequired: "กรุณาเพิ่มความคิดเห็นหรือความคิดเห็นในเอกสารอย่างน้อยหนึ่งรายการก่อนขอแก้ไข",
    adrConflictsTitle: "ขัดแย้งกับ",
    adrCommentsTitle: "คำถามและความคิดเห็น",
    adrCommentsEmpty: "ยังไม่มีคำถามหรือความคิดเห็น",
    adrCommentKindQuestion: "คำถาม",
    adrCommentKindReply: "ตอบกลับ",
    adrCommentKindComment: "ความคิดเห็น",
    adrCommentHumanRole: "คุณ",
    adrCommentAgentRole: "เอเจนต์",
    adrAskPlaceholder: "ถามคำถามเกี่ยวกับ ADR นี้…",
    adrAskSubmit: "ถามคำถาม",
    adrAskSubmitting: "กำลังส่ง…",
    adrAskError: "ไม่สามารถส่งคำถามได้",
    adrCommentsRefresh: "รีเฟรช",
    adrJustNow: "เมื่อสักครู่",
    adrMinutesAgo: (n) => `${n} นาทีที่แล้ว`,
    adrHoursAgo: (n) => `${n} ชั่วโมงที่แล้ว`,
    adrSupersedes: "แทนที่",
    adrSupersededBy: "ถูกแทนที่โดย",
    adrSourcePath: "ไฟล์ต้นทาง",
    adrImplementation: "การพัฒนา",
    adrStatusProposed: "เสนอแล้ว",
    adrStatusApproved: "อนุมัติแล้ว",
    adrStatusChangesRequested: "ขอแก้ไข",
    adrStatusRejected: "ปฏิเสธ",
    adrStatusDeprecated: "เลิกใช้แล้ว",
    adrStatusSuperseded: "ถูกแทนที่แล้ว",
    adrImplNotStarted: "ยังไม่เริ่ม",
    adrImplInProgress: "กำลังดำเนินการ",
    adrImplPartial: "บางส่วน",
    adrImplImplemented: "พัฒนาเสร็จแล้ว",
    adrImplVerified: "ตรวจสอบแล้ว",
    adrImplNotApplicable: "ไม่เกี่ยวข้อง",
    adrDecisionSuccess: "บันทึกการตัดสินใจแล้ว",
    adrDecisionError: "ไม่สามารถบันทึกการตัดสินใจ ADR ได้",
    adrDecisionUnavailable: "ไม่สามารถบันทึกการตัดสินใจ ADR ได้ในขณะนี้",
    adrEditSaved: "บันทึกการแก้ไข ADR แล้ว",
    adrEditSaveError: "ไม่สามารถบันทึกการแก้ไข ADR ได้",
    adrEditUnavailable: "ไม่สามารถแก้ไข ADR ได้ในขณะนี้",
    adrUpdatedRemotely: "ADR นี้ได้รับการอัปเดตเป็นฉบับใหม่จากเซิร์ฟเวอร์แล้ว แบบร่างเดิมของคุณถูกรีเซ็ตเป็นฉบับล่าสุดแล้ว",
    adrOpenInMomento: "เปิดใน Momento",
    expand: "ขยาย",
    collapse: "ย่อ",
    noWaitingTasks: "ไม่มีงานที่กำลังรอในขอบเขตนี้",
    approvalFallbackTitle: "ต้องได้รับการอนุมัติ",
    approvalBadge: "อนุมัติ",
    mdrDefaultTitle: "ตรวจสอบ Markdown",
    mdrEdit: "แก้ไข",
    mdrEdited: "แก้ไขแล้ว",
    mdrDone: "เสร็จสิ้น",
    mdrCancel: "ยกเลิก",
    mdrEmptyPreview: "ยังไม่มีเนื้อหา กดแก้ไขเพื่อเพิ่มข้อความ",
    mdrEditorLabel: (title) => `แก้ไข ${title}`,
    mdrEditorPlaceholder: "พิมพ์ข้อความ Markdown...",
    mdrSizeError: (maxBytes, currentBytes) => `เอกสาร Markdown ที่แก้ไขเกินขีดจำกัด ${maxBytes.toLocaleString("th-TH")} ไบต์ (${currentBytes.toLocaleString("th-TH")} ไบต์) กรุณาย่อเอกสารก่อนบันทึกหรือส่ง`,
    mdrEditedFromOriginal: "เอกสารถูกแก้ไขจากต้นฉบับแล้ว",
    mdrResetEdits: "รีเซ็ตการแก้ไข",
    mdrModesAriaLabel: "โหมดตรวจสอบ Markdown",
    mdrTabReview: "ตรวจสอบ",
    mdrTabDiff: "เปรียบเทียบ",
    mdrSelectToComment: "เลือกข้อความด้านบนเพื่อแสดงความคิดเห็น",
    mdrAddComment: "เพิ่มความคิดเห็น",
    mdrSaveComment: "บันทึกความคิดเห็น",
    mdrSave: "บันทึก",
    mdrRemove: "ลบ",
    mdrQuotedPassageLabel: "ข้อความที่อ้างอิง (ไม่บังคับ)",
    mdrInlineCommentLabel: "ความคิดเห็นประกอบเอกสาร",
    mdrCommentPlaceholder: "เขียนความคิดเห็นสำหรับข้อความนี้...",
    mdrCommentLengthError: (maxChars, currentChars) => `ความคิดเห็นเกินขีดจำกัด ${maxChars.toLocaleString("th-TH")} ตัวอักษร (${currentChars.toLocaleString("th-TH")} ตัวอักษร) กรุณาย่อความคิดเห็นก่อนบันทึก`,
    mdrCommentSubmitLengthError: (maxChars, currentChars) => `ความคิดเห็นเกินขีดจำกัด ${maxChars.toLocaleString("th-TH")} ตัวอักษร (${currentChars.toLocaleString("th-TH")} ตัวอักษร) กรุณาย่อความคิดเห็นก่อนส่ง`,
    mdrCommentCount: (n) => `${n} ความคิดเห็น`,
    mdrDiffAriaLabel: "เปรียบเทียบความแตกต่างของ Markdown",
    mdrNoDiff: "ไม่มีความแตกต่าง",
    playAudio: "เล่นเสียง",
    pauseAudio: "หยุดเสียงชั่วคราว",
    loadingAudio: "กำลังโหลดเสียง…",
    audioUnavailable: "ไม่สามารถเล่นเสียงได้",
    retryAudio: "ลองอีกครั้ง",
    audioSeekLabel: "เลื่อนตำแหน่งเสียง",
    galleryLabel: "ภาพหน้าจอ",
    galleryCount: (n) => `${n} ภาพหน้าจอ`,
    galleryCounter: (index, total) => `${index} / ${total}`,
    galleryOpenAria: (index, total, label) => (label ? `เปิดภาพหน้าจอ ${index} จาก ${total}: ${label}` : `เปิดภาพหน้าจอ ${index} จาก ${total}`),
    galleryPrev: "ภาพก่อนหน้า",
    galleryNext: "ภาพถัดไป",
    galleryClose: "ปิดภาพตัวอย่าง",
    galleryZoomIn: "ขยายภาพ",
    galleryZoomOut: "ย่อภาพ",
    galleryZoomReset: "รีเซ็ตขนาดภาพ",
    galleryZoomFit: "พอดี",
    galleryLoading: "กำลังโหลดภาพ…",
    galleryUnavailable: "ไม่สามารถโหลดภาพได้",
    galleryRetry: "ลองอีกครั้ง",
    galleryImagePreview: "ตัวอย่างภาพ",
  },
};

export function resolvePillLocale(rawLocale) {
  const value = typeof rawLocale === "string" && rawLocale.trim()
    ? rawLocale.trim().toLowerCase()
    : (typeof globalThis?.document?.documentElement?.lang === "string"
      ? globalThis.document.documentElement.lang.trim().toLowerCase()
      : "en-gb");
  if (value === "th" || value.startsWith("th-")) return "th";
  return "en-GB";
}

export function getPillCopy(rawLocale) {
  return PILL_COPY_BY_LOCALE[resolvePillLocale(rawLocale)] ?? PILL_COPY_BY_LOCALE["en-GB"];
}

/**
 * Dedicated Ready-for-Test / sign-off icon (Beaker / Erlenmeyer Flask).
 * Distinct from Prompts (question circle), Approvals (shield exclamation),
 * and ADRs (decision scroll & seal). Green accent with no green segment fill.
 */
export function renderReadyForTestIcon(jsx, key = "rft-ico") {
  return jsx("svg", {
    className: "mo-rft-icon c-green",
    "data-t3-rft-icon": "true",
    "data-t3-rft-glyph": "beaker",
    width: "13",
    height: "13",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("path", { d: "M9 3h6M10 3v5.5L4.5 19a2 2 0 0 0 1.8 2.9h11.4a2 2 0 0 0 1.8-2.9L14 8.5V3" }, "flask"),
      jsx("path", { d: "M7.5 15h9" }, "liquid"),
    ],
  }, key);
}

/**
 * Dedicated ADR icon — Option B: Decision Scroll & Seal (purple/violet accent).
 * Distinct from Ready for Test (beaker), Prompts (question circle), and Approvals (shield).
 */
export function renderAdrIcon(jsx, key = "adr-ico") {
  return jsx("svg", {
    className: "mo-adr-icon c-purple",
    "data-t3-adr-icon": "true",
    "data-t3-adr-glyph": "scroll-seal",
    width: "13",
    height: "13",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("path", { d: "M15 11V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5" }, "scroll"),
      jsx("path", { d: "M8 9h4" }, "line1"),
      jsx("path", { d: "M8 13h2.5" }, "line2"),
      jsx("circle", { cx: "17", cy: "17", r: "3.5" }, "seal"),
      jsx("path", { d: "M15.6 17l1 1 2-2" }, "chk"),
    ],
  }, key);
}

function renderApprovalIcon(jsx, key = "ap-ico") {
  return jsx("svg", {
    className: "c-amber",
    width: "13",
    height: "13",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("path", { d: "M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" }, "p1"),
      jsx("path", { d: "M12 8.5v4" }, "p2"),
      jsx("circle", { cx: "12", cy: "15.5", r: ".6", fill: "currentColor" }, "c"),
    ],
  }, key);
}

// Install before the host composer's capture listener. Escape must dismiss
// the tooltip without stopping an active recording or collapsing the panel.
const openPausedTooltips = new Set();
globalThis.window?.addEventListener?.("keydown", (event) => {
  if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || !openPausedTooltips.size) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  for (const hide of openPausedTooltips) hide();
}, true);

// The shell clips the strip to its rounded edge. A manual popover uses the
// browser's top layer and still inherits the pill's theme and font.
function bindPausedTooltip(button, tip) {
  if (!button || !tip) return;
  const doc = button.ownerDocument;
  const view = doc.defaultView;
  const margin = 8;
  const position = () => {
    const anchor = button.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const centre = anchor.left + (anchor.width - width) / 2;
    const left = Math.max(margin, Math.min(centre, doc.documentElement.clientWidth - width - margin));
    const above = anchor.top - height - margin;
    const below = Math.min(anchor.bottom + margin, view.innerHeight - height - margin);
    tip.style.left = `${left}px`;
    tip.style.top = `${above >= margin ? above : Math.max(margin, below)}px`;
    tip.dataset.side = above >= margin ? "above" : "below";
  };
  let positionFrame = null;
  const cancelPositionFrame = () => {
    if (positionFrame !== null) {
      view.cancelAnimationFrame?.(positionFrame);
      positionFrame = null;
    }
  };
  const schedulePosition = () => {
    if (typeof view.requestAnimationFrame !== "function") {
      position();
      return;
    }
    if (positionFrame !== null) return;
    positionFrame = view.requestAnimationFrame(() => {
      positionFrame = null;
      if (!tip.hidden) position();
    });
  };
  const observer = typeof view.ResizeObserver === "function"
    ? new view.ResizeObserver(schedulePosition)
    : null;
  const hide = () => {
    cancelPositionFrame();
    observer?.disconnect();
    openPausedTooltips.delete(hide);
    view.removeEventListener("scroll", position, true);
    view.removeEventListener("resize", position);
    tip.hidePopover?.();
    tip.hidden = true;
  };
  const show = () => {
    if (!tip.hidden) return;
    tip.hidden = false;
    tip.showPopover?.();
    position();
    if (observer) {
      observer.observe(tip);
      const tabs = button.closest?.(".ast-tabs");
      if (tabs) observer.observe(tabs);
    }
    openPausedTooltips.add(hide);
    view.addEventListener("scroll", position, true);
    view.addEventListener("resize", position);
  };
  const leave = (event) => {
    if (button.contains(event.relatedTarget) || tip.contains(event.relatedTarget)) return;
    if (!button.matches(":hover, :focus") && !tip.matches(":hover")) hide();
  };
  button.addEventListener("mouseenter", show);
  button.addEventListener("focus", show);
  button.addEventListener("mouseleave", leave);
  button.addEventListener("blur", leave);
  tip.addEventListener("mouseleave", leave);
  return () => {
    hide();
    button.removeEventListener("mouseenter", show);
    button.removeEventListener("focus", show);
    button.removeEventListener("mouseleave", leave);
    button.removeEventListener("blur", leave);
    tip.removeEventListener("mouseleave", leave);
  };
}

function renderPausedIcon(jsx, key = "paused-ico") {
  return jsx("svg", {
    width: "13",
    height: "13",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2.6",
    strokeLinecap: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("path", { d: "M8 5v14" }, "bar-a"),
      jsx("path", { d: "M16 5v14" }, "bar-b"),
    ],
  }, key);
}

function renderAudioPlayIcon(jsx, key = "aud-play-ico") {
  return jsx("svg", {
    width: "12",
    height: "12",
    viewBox: "0 0 24 24",
    fill: "currentColor",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", { d: "M7 5.5v13l11-6.5z" }, "p"),
  }, key);
}

function renderAudioPauseIcon(jsx, key = "aud-pause-ico") {
  return jsx("svg", {
    width: "12",
    height: "12",
    viewBox: "0 0 24 24",
    fill: "currentColor",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("rect", { x: "6", y: "5", width: "4.5", height: "14", rx: "1" }, "l"),
      jsx("rect", { x: "13.5", y: "5", width: "4.5", height: "14", rx: "1" }, "r"),
    ],
  }, key);
}

export const DESKTOP_AUDIO_COORDINATOR = createAudioPlaybackCoordinator();

export function createInlineAudioPlayerComponent(React, jsx) {
  const { useEffect, useRef, useState } = React;
  return function InlineAudioPlayer({
    id,
    audio,
    src,
    mediaState,
    onRetry,
    copy,
    coordinator = DESKTOP_AUDIO_COORDINATOR,
  }) {
    const audioRef = useRef(null);
    const playAttemptRef = useRef(0);
    const activePauseFnRef = useRef(null);
    const [playing, setPlaying] = useState(false);
    const [buffering, setBuffering] = useState(false);
    const [playbackError, setPlaybackError] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(audio?.durationSeconds ?? 0);

    const effectiveDuration = duration > 0 ? duration : (audio?.durationSeconds ?? 0);
    const progressRatio = effectiveDuration > 0
      ? Math.max(0, Math.min(1, currentTime / effectiveDuration))
      : 0;
    const isLoading = !src && mediaState !== "error";
    const hasError = playbackError || (!src && mediaState === "error");

    useEffect(() => {
      playAttemptRef.current += 1;
      setPlaybackError(false);
      setPlaying(false);
      setBuffering(false);
      setCurrentTime(0);
      setDuration(audio?.durationSeconds ?? 0);
    }, [src, audio?.durationSeconds]);

    useEffect(() => {
      const pauseSelf = () => {
        playAttemptRef.current += 1;
        const el = audioRef.current;
        if (el && typeof el.pause === "function") {
          try { el.pause(); } catch { /* ignore */ }
        }
        setPlaying(false);
        setBuffering(false);
      };
      return () => {
        pauseSelf();
        const pauseFn = activePauseFnRef.current;
        activePauseFnRef.current = null;
        if (pauseFn) coordinator?.notifyStopped?.(id, pauseFn);
      };
    }, [coordinator, id]);

    const stopEvent = (ev) => {
      ev?.stopPropagation?.();
    };

    const handleTogglePlay = (ev) => {
      stopEvent(ev);
      ev?.preventDefault?.();
      if (!src) return;
      const el = audioRef.current;
      if (!el) return;
      if (playing || buffering) {
        playAttemptRef.current += 1;
        const pauseFn = activePauseFnRef.current;
        activePauseFnRef.current = null;
        try { el.pause?.(); } catch { /* ignore */ }
        setPlaying(false);
        setBuffering(false);
        if (pauseFn) coordinator?.notifyStopped?.(id, pauseFn);
        return;
      }
      const attempt = ++playAttemptRef.current;
      setPlaybackError(false);
      setBuffering(true);
      const pauseFn = () => {
        if (playAttemptRef.current === attempt) {
          playAttemptRef.current += 1;
        }
        if (activePauseFnRef.current === pauseFn) {
          activePauseFnRef.current = null;
        }
        if (el && typeof el.pause === "function") {
          try { el.pause(); } catch { /* ignore */ }
        }
        setPlaying(false);
        setBuffering(false);
      };
      activePauseFnRef.current = pauseFn;
      coordinator?.requestPlay?.(id, pauseFn);
      try {
        const result = el.play?.();
        if (result && typeof result.then === "function") {
          void result.then(() => {
            if (attempt !== playAttemptRef.current) return;
            setPlaying(true);
            setBuffering(false);
          }).catch((err) => {
            if (attempt !== playAttemptRef.current) return;
            if (err?.name === "AbortError") return;
            if (activePauseFnRef.current === pauseFn) {
              activePauseFnRef.current = null;
            }
            setPlaying(false);
            setBuffering(false);
            setPlaybackError(true);
            coordinator?.notifyStopped?.(id, pauseFn);
          });
        } else {
          if (attempt !== playAttemptRef.current) return;
          setPlaying(true);
          setBuffering(false);
        }
      } catch (err) {
        if (attempt !== playAttemptRef.current) return;
        if (err?.name === "AbortError") return;
        if (activePauseFnRef.current === pauseFn) {
          activePauseFnRef.current = null;
        }
        setPlaying(false);
        setBuffering(false);
        setPlaybackError(true);
        coordinator?.notifyStopped?.(id, pauseFn);
      }
    };

    const handleSeekRatio = (ratio, ev) => {
      stopEvent(ev);
      if (!src || effectiveDuration <= 0) return;
      const clamped = Math.max(0, Math.min(1, ratio));
      const target = clamped * effectiveDuration;
      const el = audioRef.current;
      if (el) {
        try {
          el.currentTime = target;
        } catch {
          // Ignore seek errors on unready media elements.
        }
      }
      setCurrentTime(target);
    };

    const handleRetry = (ev) => {
      stopEvent(ev);
      ev?.preventDefault?.();
      setPlaybackError(false);
      if (!src && typeof onRetry === "function") {
        onRetry();
        return;
      }
      const el = audioRef.current;
      if (el && typeof el.load === "function") {
        try { el.load(); } catch { /* ignore */ }
      }
      handleTogglePlay(ev);
    };

    const playLabel = copy?.playAudio ?? "Play audio";
    const pauseLabel = copy?.pauseAudio ?? "Pause audio";
    const loadingLabel = copy?.loadingAudio ?? "Loading audio…";
    const unavailableLabel = copy?.audioUnavailable ?? "Audio unavailable";
    const retryLabel = copy?.retryAudio ?? "Retry";
    const seekLabel = copy?.audioSeekLabel ?? "Seek audio";
    const labelText = audio?.label ?? null;
    const captionText = audio?.caption ?? null;

    return jsx("div", {
      className: "ast-qaudio-player",
      "data-t3-pill-audio-player": id,
      "data-t3-pill-audio-state": hasError ? "error" : (isLoading ? "loading" : (playing ? "playing" : "ready")),
      onClick: stopEvent,
      onPointerDown: stopEvent,
      onMouseDown: stopEvent,
      onTouchStart: stopEvent,
      children: [
        ...(src
          ? [jsx("audio", {
            ref: audioRef,
            src,
            preload: "metadata",
            className: "ast-qaudio-hidden",
            onLoadedMetadata: (ev) => {
              const d = ev?.currentTarget?.duration;
              if (typeof d === "number" && Number.isFinite(d) && d > 0) setDuration(d);
            },
            onTimeUpdate: (ev) => {
              const t = ev?.currentTarget?.currentTime;
              if (typeof t === "number" && Number.isFinite(t) && t >= 0) setCurrentTime(t);
            },
            onWaiting: () => setBuffering(true),
            onCanPlay: () => setBuffering(false),
            onPlay: () => {
              setPlaying(true);
              setBuffering(false);
            },
            onPause: () => {
              setPlaying(false);
              setBuffering(false);
            },
            onEnded: () => {
              setPlaying(false);
              setBuffering(false);
              setCurrentTime(0);
              coordinator?.notifyStopped?.(id);
            },
            onError: () => {
              setPlaying(false);
              setBuffering(false);
              setPlaybackError(true);
              coordinator?.notifyStopped?.(id);
            },
          }, "audio-el")]
          : []),
        jsx("div", {
          className: "ast-qaudio-row",
          children: [
            jsx("button", {
              type: "button",
              className: "ast-qaudio-btn",
              "data-t3-pill-audio-toggle": id,
              "aria-label": playing ? pauseLabel : (isLoading ? loadingLabel : playLabel),
              "aria-pressed": playing ? "true" : "false",
              disabled: isLoading && !hasError,
              onClick: hasError ? handleRetry : handleTogglePlay,
              children: buffering || isLoading
                ? jsx("span", { className: "ast-qaudio-spinner", "aria-hidden": "true" }, "spin")
                : (playing ? renderAudioPauseIcon(jsx, "pau") : renderAudioPlayIcon(jsx, "ply")),
            }, "btn"),
            jsx("div", {
              className: "ast-qaudio-body",
              children: [
                ...(labelText
                  ? [jsx("div", { className: "ast-qaudio-label", children: labelText }, "lbl")]
                  : []),
                jsx("div", {
                  className: "ast-qaudio-controls",
                  children: [
                    jsx("input", {
                      type: "range",
                      className: "ast-qaudio-seek",
                      min: 0,
                      max: effectiveDuration > 0 ? effectiveDuration : 1,
                      step: 0.1,
                      value: effectiveDuration > 0 ? Math.min(currentTime, effectiveDuration) : 0,
                      disabled: !src || effectiveDuration <= 0,
                      "aria-label": labelText ? `${seekLabel}: ${labelText}` : seekLabel,
                      style: { "--ast-audio-progress": `${(progressRatio * 100).toFixed(1)}%` },
                      onClick: stopEvent,
                      onPointerDown: stopEvent,
                      onMouseDown: stopEvent,
                      onTouchStart: stopEvent,
                      onChange: (ev) => {
                        const next = Number(ev?.currentTarget?.value ?? ev?.target?.value ?? 0);
                        if (effectiveDuration > 0 && Number.isFinite(next)) {
                          handleSeekRatio(next / effectiveDuration, ev);
                        }
                      },
                    }, "seek"),
                    jsx("span", {
                      className: "ast-qaudio-time",
                      "data-t3-pill-audio-time": id,
                      children: `${formatAudioTimestamp(currentTime)} / ${formatAudioTimestamp(effectiveDuration)}`,
                    }, "time"),
                  ],
                }, "ctrl"),
                ...(hasError
                  ? [jsx("div", {
                    className: "ast-qaudio-error",
                    role: "alert",
                    children: [
                      jsx("span", { className: "ast-qaudio-error-text", children: unavailableLabel }, "etxt"),
                      jsx("button", {
                        type: "button",
                        className: "ast-qaudio-retry",
                        "data-t3-pill-audio-retry": id,
                        onClick: handleRetry,
                        children: retryLabel,
                      }, "rbtn"),
                    ],
                  }, "err")]
                  : []),
                ...(captionText
                  ? [jsx("div", { className: "ast-qmedia-caption ast-qaudio-caption", children: captionText }, "cap")]
                  : []),
              ],
            }, "body"),
          ],
        }, "row"),
      ],
    }, `aud-${id}`);
  };
}

function renderCheckIcon(jsx, key = "chk-ico") {
  return jsx("svg", {
    width: "9",
    height: "9",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "3.2",
    strokeLinecap: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", { d: "M5 12.5l4.5 4.5L19 7.5" }, "p"),
  }, key);
}

function renderDownChevIcon(jsx, key = "chev-ico") {
  return jsx("svg", {
    width: "13",
    height: "13",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", { d: "M6 9l6 6 6-6" }, "p"),
  }, key);
}

function renderMomentoIcon(jsx, key = "mo-ico") {
  return jsx("svg", {
    className: "mo-link-svg",
    viewBox: "0 0 64 64",
    width: "14",
    height: "14",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("rect", { width: "64", height: "64", rx: "14", fill: "#0E0F1A" }, "bg"),
      jsx("g", {
        transform: "translate(6 6.4) scale(.8)",
        children: [
          jsx("path", {
            d: "M48 29 L31 12 L11 32 L31 52 L48 35",
            fill: "none",
            stroke: "#F4F2EC",
            strokeWidth: "6",
            strokeLinecap: "round",
            strokeLinejoin: "round",
          }, "p"),
          jsx("circle", { cx: "31", cy: "12", r: "8", fill: "#F4F2EC" }, "c1"),
          jsx("circle", { cx: "11", cy: "32", r: "8", fill: "#F4F2EC" }, "c2"),
          jsx("circle", { cx: "31", cy: "52", r: "8", fill: "#F4F2EC" }, "c3"),
          jsx("circle", { cx: "50", cy: "32", r: "12", fill: "#FF5C39" }, "c4"),
        ],
      }, "g"),
    ],
  }, key);
}

function renderT3Icon(jsx, key = "t3-ico") {
  return jsx("svg", {
    className: "mo-link-svg",
    viewBox: "0 0 16 16",
    width: "14",
    height: "14",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", {
      d: "M2.25 4.25h5.25M4.875 4.25v7.5M9.25 4.75c.6-.55 1.4-.8 2.2-.8 1.25 0 2.15.65 2.15 1.65 0 .85-.55 1.4-1.35 1.65.95.2 1.55.85 1.55 1.8 0 1.2-1 2.05-2.45 2.05-.9 0-1.7-.3-2.25-.9",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: "1.65",
      strokeLinecap: "round",
      strokeLinejoin: "round",
    }, "p"),
  }, key);
}

function renderActiveAgentRing(jsx, { model, provider, paused = false, staticFleet = false } = {}, key = "ring") {
  const ringClass = staticFleet
    ? "ast-ring is-static"
    : paused
      ? "ast-ring is-paused"
      : "ast-ring";
  return jsx("span", {
    className: ringClass,
    "aria-hidden": "true",
    children: [
      jsx("svg", {
        className: "ast-ring-svg",
        viewBox: "0 0 22 22",
        width: "22",
        height: "22",
        children: [
          jsx("circle", { className: "ast-ring-track", cx: "11", cy: "11", r: "10", fill: "none", strokeWidth: "1.5" }, "tr"),
          ...(!staticFleet && !paused
            ? [jsx("circle", {
              className: "ast-ring-arc",
              cx: "11",
              cy: "11",
              r: "10",
              fill: "none",
              strokeWidth: "1.5",
              strokeLinecap: "round",
              strokeDasharray: "16 48",
            }, "arc")]
            : []),
        ],
      }, "svg"),
      jsx("span", {
        className: "ast-ring-mark",
        children: renderModelIcon(jsx, { model, provider, size: 12 }, "ico"),
      }, "mark"),
    ],
  }, key);
}

function renderBackChevIcon(jsx, key = "back-chev") {
  return jsx("svg", {
    viewBox: "0 0 12 12",
    width: "12",
    height: "12",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", {
      d: "M7.5 2.5L4 6l3.5 3.5",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: "1.5",
      strokeLinecap: "round",
      strokeLinejoin: "round",
    }, "p"),
  }, key);
}

function renderRightPanelIcon(jsx, key = "rp-ico") {
  return jsx("svg", {
    viewBox: "0 0 16 16",
    width: "13",
    height: "13",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("rect", {
        x: "2",
        y: "2.5",
        width: "12",
        height: "11",
        rx: "2",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "1.4",
      }, "r"),
      jsx("path", {
        d: "M9.75 2.5v11",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "1.4",
      }, "l"),
    ],
  }, key);
}

function renderPaperclipIcon(jsx, key = "clip-ico") {
  return jsx("svg", {
    viewBox: "0 0 16 16",
    width: "15",
    height: "15",
    "aria-hidden": "true",
    focusable: "false",
    children: jsx("path", {
      d: "M11.6 4.6 6.4 9.8a1.5 1.5 0 0 0 2.12 2.12l5.2-5.2a3 3 0 1 0-4.24-4.24L3.9 8.06a4.5 4.5 0 0 0 6.36 6.36l4.6-4.6",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: "1.35",
      strokeLinecap: "round",
      strokeLinejoin: "round",
    }, "p"),
  }, key);
}

function renderMicIcon(jsx, key = "mic-ico") {
  return jsx("svg", {
    viewBox: "0 0 16 16",
    width: "15",
    height: "15",
    "aria-hidden": "true",
    focusable: "false",
    children: [
      jsx("rect", {
        x: "5.75",
        y: "2",
        width: "4.5",
        height: "7.5",
        rx: "2.25",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "1.4",
      }, "r"),
      jsx("path", {
        d: "M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.25M5.75 14.25h4.5",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "1.4",
        strokeLinecap: "round",
      }, "p"),
    ],
  }, key);
}

function renderProjectIcon(jsx, {
  projectKey,
  iconUrl = null,
  allowedIconOrigins = null,
  onIconError = null,
  size = "xs",
  className = "ast-project-icon",
} = {}, key = "proj-ico") {
  const cleanKey = typeof projectKey === "string" ? projectKey.trim() : "";
  const safeUrl = sanitizeProjectIconUrl(iconUrl, allowedIconOrigins);
  const shortName = formatShortProject(cleanKey) || cleanKey;
  const hue = deterministicHue(`project:${cleanKey}`);
  return jsx("span", {
    className: `entity-icon entity-icon-project entity-icon-${size}${safeUrl ? " has-image" : ""}${className ? ` ${className}` : ""}`,
    style: safeUrl ? undefined : { "--badge-hue": String(hue) },
    "aria-hidden": "true",
    children: safeUrl
      ? jsx("img", {
        src: safeUrl,
        alt: "",
        loading: "lazy",
        onError: onIconError ? () => onIconError(safeUrl) : undefined,
      }, "img")
      : jsx("span", { className: "entity-icon-glyph", children: buildMonogram(shortName) }, "glyph"),
  }, key);
}

function renderMetaProjectLine(jsx, {
  projectKey,
  projectName = null,
  iconUrl = null,
  allowedIconOrigins = null,
  onIconError = null,
  threadTitle = null,
  extraMeta = null,
  className = "",
  projectNameScan = null,
  projectTooltipScan = null,
  threadTitleScan = null,
} = {}, key = "meta-line") {
  const cleanProject = normalizeProjectValue(projectKey);
  const cleanProjectName = normalizeProjectValue(projectName);
  const fullProjectLabel = cleanProjectName || cleanProject;
  const displayProjectLabel = cleanProjectName && cleanProjectName !== cleanProject
    ? cleanProjectName
    : (cleanProject ? (formatShortProject(cleanProject) ?? cleanProject) : cleanProjectName);
  const cleanThread = typeof threadTitle === "string" && threadTitle.trim() ? threadTitle.trim() : null;
  const cleanExtra = typeof extraMeta === "string" && extraMeta.trim() ? extraMeta.trim() : null;
  if (!fullProjectLabel && !cleanThread && !cleanExtra && !projectNameScan && !threadTitleScan) return null;
  const parts = [cleanThread, cleanExtra].filter(Boolean);
  const hasProject = Boolean(fullProjectLabel || projectNameScan);
  const hasRightText = Boolean(threadTitleScan || parts.length > 0);
  const projectLabelContent = projectNameScan
    ? renderScannedText(jsx, projectNameScan)
    : displayProjectLabel;
  const projectTooltip = projectTooltipScan
    ? scannedTextToPlainString(projectTooltipScan)
    : (projectNameScan ? scannedTextToPlainString(projectNameScan) : fullProjectLabel);
  const threadContent = threadTitleScan
    ? (cleanExtra ? [...(Array.isArray(renderScannedText(jsx, threadTitleScan)) ? renderScannedText(jsx, threadTitleScan) : [renderScannedText(jsx, threadTitleScan)]), ` · ${cleanExtra}`] : renderScannedText(jsx, threadTitleScan))
    : parts.join(" · ");
  const threadTooltip = threadTitleScan
    ? (cleanExtra ? `${scannedTextToPlainString(threadTitleScan)} · ${cleanExtra}` : scannedTextToPlainString(threadTitleScan))
    : parts.join(" · ");
  return jsx("span", {
    className: className ? `ast-meta-line ${className}` : "ast-meta-line",
    children: [
      ...(hasProject
        ? [jsx("span", {
          className: "ast-meta-project",
          children: [
            renderProjectIcon(jsx, { projectKey: cleanProject ?? fullProjectLabel ?? "", iconUrl, allowedIconOrigins, onIconError }, "pico"),
            ...(projectLabelContent
              ? [jsx("span", { className: "ast-meta-project-name", title: projectTooltip, children: projectLabelContent }, "pname")]
              : []),
          ],
        }, "proj")]
        : []),
      ...(hasProject && hasRightText
        ? [jsx("span", { className: "ast-meta-sep", "aria-hidden": "true", children: "·" }, "sep")]
        : []),
      ...(hasRightText
        ? [jsx("span", { className: `ast-meta-thread${threadTitleScan ? " mo-host-ap-thread" : ""}`, title: threadTooltip, children: threadContent }, "thr")]
        : []),
    ],
  }, key);
}

function renderRowIconLinks(jsx, { momentoHref = null, momentoLabel = "Open in Momento", threadTarget = null, t3Label = "Open thread in T3", onOpenThread } = {}, key = "links") {
  if (!momentoHref && !threadTarget) return null;
  return jsx("span", {
    className: "mo-row-links",
    children: [
      ...(momentoHref
        ? [jsx("a", {
          className: "mo-icon-link mo-icon-link-momento",
          href: momentoHref,
          target: "_blank",
          rel: "noopener noreferrer",
          "aria-label": momentoLabel,
          title: momentoLabel,
          onClick: (event) => { event?.stopPropagation?.(); },
          children: renderMomentoIcon(jsx, "mo"),
        }, "mo-link")]
        : []),
      ...(threadTarget
        ? [jsx("button", {
          type: "button",
          className: "mo-icon-link mo-icon-link-t3",
          "data-t3-pill-open-thread": "true",
          "aria-label": t3Label,
          title: t3Label,
          onClick: (event) => onOpenThread?.(threadTarget, event),
          children: renderT3Icon(jsx, "t3"),
        }, "t3-link")]
        : []),
    ],
  }, key);
}

/* ---- Duration helpers (mo-2qrref preserved 100%) ---- */

function formatDurationSecs(secs) {
  if (typeof secs !== "number" || !Number.isFinite(secs) || secs <= 0) return null;
  if (secs % 86400 === 0) return `${secs / 86400}d`;
  if (secs % 3600 === 0) return `${secs / 3600}h`;
  if (secs % 60 === 0) return `${secs / 60}m`;
  return `${secs}s`;
}

export function formatDurationLabel(secs) {
  if (typeof secs !== "number" || !Number.isFinite(secs) || secs <= 0) return "";
  const rounded = Math.round(secs);
  if (!Number.isSafeInteger(rounded) || rounded <= 0) return "";
  if (rounded < 60) return `${rounded} sec`;
  if (rounded < 3600) {
    const m = Math.floor(rounded / 60);
    const s = rounded % 60;
    return s === 0 ? `${m} min` : `${m}m ${s}s`;
  }
  if (rounded === 86400) return "24 hr";
  if (rounded < 86400) {
    if (rounded % 3600 === 0) return `${rounded / 3600} hr`;
    if (rounded % 1800 === 0) return `${rounded / 3600} hr`;
    const h = Math.floor(rounded / 3600);
    const rem = rounded % 3600;
    const m = Math.floor(rem / 60);
    const s = rem % 60;
    if (s === 0) return m > 0 ? `${h}h ${m}m` : `${h} hr`;
    return m > 0 ? `${h}h ${m}m ${s}s` : `${h}h ${s}s`;
  }
  if (rounded % 86400 === 0) return `${rounded / 86400}d`;
  if (rounded % 3600 === 0) return `${rounded / 3600} hr`;
  const d = Math.floor(rounded / 86400);
  const remAfterDay = rounded % 86400;
  const h = Math.floor(remAfterDay / 3600);
  const remAfterHour = remAfterDay % 3600;
  const m = Math.floor(remAfterHour / 60);
  const s = remAfterHour % 60;
  const parts = [`${d}d`];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  if (s > 0) parts.push(`${s}s`);
  return parts.join(" ");
}

export function formatDurationInput(secs) {
  if (typeof secs !== "number" || !Number.isFinite(secs) || secs <= 0) return "";
  const rounded = Math.round(secs);
  if (rounded > 86400 && rounded % 86400 === 0) return `${rounded / 86400}d`;
  if (rounded === 86400) return "24h";
  if (rounded >= 3600 && rounded % 3600 === 0) return `${rounded / 3600}h`;
  if (rounded >= 60 && rounded % 60 === 0) return `${rounded / 60}m`;
  return `${rounded}s`;
}

function durationUnitMultiplier(unitRaw) {
  if (unitRaw === "s" || unitRaw.startsWith("sec")) return 1;
  if (unitRaw === "m" || unitRaw.startsWith("min")) return 60;
  if (unitRaw === "h" || unitRaw.startsWith("hr") || unitRaw.startsWith("hour")) return 3600;
  if (unitRaw === "d" || unitRaw.startsWith("day")) return 86400;
  return 60;
}

const DURATION_BARE_NUM_RE = /^(\d+(?:\.\d+)?)$/;
const DURATION_COMPOUND_RE = /^(?:\d+(?:\.\d+)?\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)\s*)+$/i;
const DURATION_TOKEN_RE = /(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)/gi;

export function parseCustomDurationInput(raw, {
  minSecs = 60,
  maxSecs = null,
  allowCustom = true,
  allowedSecs = null,
} = {}) {
  const str = typeof raw === "string" ? raw.trim() : (typeof raw === "number" && Number.isFinite(raw) ? String(raw) : "");
  if (!str) {
    return { ok: false, error: "Enter a duration (e.g. 30, 90m, 2h, 1d)." };
  }

  let totalRawSecs = 0;
  const bareMatch = str.match(DURATION_BARE_NUM_RE);
  if (bareMatch) {
    const value = Number.parseFloat(bareMatch[1]);
    if (value === 0) return { ok: false, error: "Duration must be greater than 0." };
    if (!Number.isFinite(value)) return { ok: false, error: "Duration is out of range." };
    totalRawSecs = value * 60;
  } else if (DURATION_COMPOUND_RE.test(str)) {
    let sawToken = false;
    let sawPositive = false;
    DURATION_TOKEN_RE.lastIndex = 0;
    let token;
    while ((token = DURATION_TOKEN_RE.exec(str)) !== null) {
      sawToken = true;
      const value = Number.parseFloat(token[1]);
      if (!Number.isFinite(value)) return { ok: false, error: "Duration is out of range." };
      if (value < 0) return { ok: false, error: "Duration must be greater than 0." };
      if (value > 0) sawPositive = true;
      totalRawSecs += value * durationUnitMultiplier(token[2].toLowerCase());
      if (!Number.isFinite(totalRawSecs)) return { ok: false, error: "Duration is out of range." };
    }
    if (!sawToken) return { ok: false, error: "Invalid duration. Use e.g. 45, 90m, 2h 30m, or 1d." };
    if (!sawPositive) return { ok: false, error: "Duration must be greater than 0." };
  } else {
    return { ok: false, error: "Invalid duration. Use e.g. 45, 90m, 2h 30m, or 1d." };
  }

  if (!Number.isFinite(totalRawSecs)) return { ok: false, error: "Duration is out of range." };
  const secs = Math.round(totalRawSecs);
  if (!Number.isSafeInteger(secs)) return { ok: false, error: "Duration is out of range." };
  if (secs <= 0) return { ok: false, error: "Duration must be greater than 0." };
  if (typeof minSecs === "number" && Number.isFinite(minSecs) && minSecs > 0 && secs < minSecs) {
    return { ok: false, error: `Minimum duration is ${formatDurationLabel(minSecs)}.` };
  }
  if (typeof maxSecs === "number" && Number.isFinite(maxSecs) && maxSecs > 0 && secs > maxSecs) {
    return { ok: false, error: `Maximum duration is ${formatDurationLabel(maxSecs)}.` };
  }
  if (allowCustom === false && Array.isArray(allowedSecs) && allowedSecs.length > 0 && !allowedSecs.includes(secs)) {
    return { ok: false, error: "Select one of the allowed duration options." };
  }
  return { ok: true, secs };
}

export function validateDurationValue(secs, spec) {
  if (!spec) return null;
  if (typeof secs !== "number" || !Number.isFinite(secs) || !Number.isSafeInteger(secs) || secs <= 0) {
    return "Duration must be a positive whole number of seconds.";
  }
  if (typeof spec.minSecs === "number" && Number.isFinite(spec.minSecs) && spec.minSecs > 0 && secs < spec.minSecs) {
    return `Minimum duration is ${formatDurationLabel(spec.minSecs)}.`;
  }
  if (typeof spec.maxSecs === "number" && Number.isFinite(spec.maxSecs) && spec.maxSecs > 0 && secs > spec.maxSecs) {
    return `Maximum duration is ${formatDurationLabel(spec.maxSecs)}.`;
  }
  if (!spec.allowCustom && Array.isArray(spec.stops) && spec.stops.length > 0 && !spec.stops.includes(secs)) {
    return "Select one of the allowed duration options.";
  }
  return null;
}

export function nearestStopIndex(stops, secs) {
  if (!Array.isArray(stops) || stops.length === 0) return 0;
  let bestIdx = 0;
  let bestDiff = Math.abs(stops[0] - secs);
  for (let i = 1; i < stops.length; i += 1) {
    const diff = Math.abs(stops[i] - secs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

const BYTES_PER_GIB = 1024 ** 3;
const MILLI_PER_CORE = 1000;

export function formatBytesAsGibInput(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  return Number((bytes / BYTES_PER_GIB).toFixed(3)).toString();
}

export function formatMillisAsCoresInput(milli) {
  if (!Number.isFinite(milli) || milli <= 0) return "";
  return Number((milli / MILLI_PER_CORE).toFixed(3)).toString();
}

function parsePositiveDecimalInput(raw) {
  const trimmed = String(raw ?? "").trim().replace(",", ".");
  if (!trimmed) return null;
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

function alignDisplayedBoundary(decimalNum, rawUnits, positiveMin, max, formatUnits) {
  if (positiveMin > 0 && rawUnits < positiveMin) {
    const fmtMin = formatUnits(positiveMin);
    if (fmtMin !== "" && decimalNum === Number(fmtMin)) return positiveMin;
  }
  if (max > 0 && rawUnits > max) {
    const fmtMax = formatUnits(max);
    if (fmtMax !== "" && decimalNum === Number(fmtMax)) return max;
  }
  return rawUnits;
}

export function isResourceValueServerValid(value, spec) {
  if (!Number.isSafeInteger(value) || value <= 0) return false;
  const min = Math.max(0, Math.round(spec?.min ?? 0));
  const max = Math.max(min, Math.round(spec?.max ?? value));
  if (value < min || value > max) return false;
  if (spec?.hasOptions && Array.isArray(spec.stops) && spec.stops.length > 0) {
    return spec.stops.includes(value);
  }
  if (value === spec?.requested || value === max || (min > 0 && value === min)) return true;
  const step = Number.isFinite(spec?.step) && spec.step > 0 ? Math.round(spec.step) : 1;
  return (value - min) % step === 0;
}

export function snapResourceValueToServerRule(rawValue, spec) {
  const min = Math.max(0, Math.round(spec?.min ?? 0));
  const max = Math.max(min, Math.round(spec?.max ?? min));
  const positiveFloor = max >= 1 ? Math.max(1, min) : min;
  const requestedRaw = Math.round(spec?.requested ?? positiveFloor);
  const requested = Math.max(
    positiveFloor,
    Math.min(max, Number.isFinite(requestedRaw) ? requestedRaw : positiveFloor),
  );
  if (!Number.isFinite(rawValue)) return requested;
  const clamped = Math.max(positiveFloor, Math.min(max, Math.round(rawValue)));
  if (spec?.hasOptions && Array.isArray(spec.stops) && spec.stops.length > 0) {
    const positiveStops = spec.stops.filter((s) => Number.isFinite(s) && s > 0);
    const pool = positiveStops.length > 0 ? positiveStops : spec.stops;
    return pool[nearestStopIndex(pool, clamped)];
  }
  const step = Number.isFinite(spec?.step) && spec.step > 0 ? Math.round(spec.step) : 1;
  const candidates = [max, requested];
  if (min > 0) candidates.push(min);
  const lowStep = min + Math.floor((clamped - min) / step) * step;
  const highStep = min + Math.ceil((clamped - min) / step) * step;
  if (lowStep >= positiveFloor && lowStep <= max) candidates.push(lowStep);
  if (highStep >= positiveFloor && highStep <= max) candidates.push(highStep);
  let best = candidates[0];
  let bestDiff = Math.abs(best - clamped);
  for (let i = 1; i < candidates.length; i += 1) {
    const c = candidates[i];
    const diff = Math.abs(c - clamped);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = c;
    }
  }
  return best;
}

export function parseGibInputToBytes(raw, bounds, { clamp = false, snap = false } = {}) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  const gib = parsePositiveDecimalInput(trimmed);
  if (gib === null) return { ok: false, reason: "invalid" };
  const parsedBytes = Math.round(gib * BYTES_PER_GIB);
  if (!Number.isSafeInteger(parsedBytes) || parsedBytes <= 0) {
    return { ok: false, reason: "invalid" };
  }
  const minBytes = Math.max(0, Math.round(bounds?.minBytes ?? 0));
  const maxBytes = Math.max(minBytes, Math.round(bounds?.maxBytes ?? parsedBytes));
  const positiveMinBytes = maxBytes >= 1 ? Math.max(1, minBytes) : minBytes;
  const rawBytes = alignDisplayedBoundary(
    gib,
    parsedBytes,
    positiveMinBytes,
    maxBytes,
    formatBytesAsGibInput,
  );
  if (!clamp && (rawBytes < positiveMinBytes || rawBytes > maxBytes)) {
    return { ok: false, reason: "range" };
  }
  const clampedValue = clamp ? Math.max(positiveMinBytes, Math.min(maxBytes, rawBytes)) : rawBytes;
  const clamped = clampedValue !== rawBytes;
  if (snap) {
    const snappedValue = snapResourceValueToServerRule(clampedValue, {
      min: minBytes,
      max: maxBytes,
      step: bounds?.stepBytes ?? 1,
      requested: bounds?.requestedBytes ?? positiveMinBytes,
      stops: bounds?.stops,
      hasOptions: bounds?.hasOptions,
    });
    return { ok: true, value: snappedValue, clamped, snapped: snappedValue !== rawBytes };
  }
  return { ok: true, value: clampedValue, clamped, snapped: clamped };
}

export function parseCoresInputToMillis(raw, bounds, { clamp = false, snap = false } = {}) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  const cores = parsePositiveDecimalInput(trimmed);
  if (cores === null) return { ok: false, reason: "invalid" };
  const parsedMilli = Math.round(cores * MILLI_PER_CORE);
  if (!Number.isSafeInteger(parsedMilli) || parsedMilli <= 0) {
    return { ok: false, reason: "invalid" };
  }
  const minMilli = Math.max(0, Math.round(bounds?.minMilli ?? 0));
  const maxMilli = Math.max(minMilli, Math.round(bounds?.maxMilli ?? parsedMilli));
  const positiveMinMilli = maxMilli >= 1 ? Math.max(1, minMilli) : minMilli;
  const rawMilli = alignDisplayedBoundary(
    cores,
    parsedMilli,
    positiveMinMilli,
    maxMilli,
    formatMillisAsCoresInput,
  );
  if (!clamp && (rawMilli < positiveMinMilli || rawMilli > maxMilli)) {
    return { ok: false, reason: "range" };
  }
  const clampedValue = clamp ? Math.max(positiveMinMilli, Math.min(maxMilli, rawMilli)) : rawMilli;
  const clamped = clampedValue !== rawMilli;
  if (snap) {
    const snappedValue = snapResourceValueToServerRule(clampedValue, {
      min: minMilli,
      max: maxMilli,
      step: bounds?.stepMilli ?? 1,
      requested: bounds?.requestedMilli ?? positiveMinMilli,
      stops: bounds?.stops,
      hasOptions: bounds?.hasOptions,
    });
    return { ok: true, value: snappedValue, clamped, snapped: snappedValue !== rawMilli };
  }
  return { ok: true, value: clampedValue, clamped, snapped: clamped };
}

function getDurationControl(approval) {
  if (!approval || !Array.isArray(approval.controls)) return null;
  for (const control of approval.controls) {
    if (control?.type === "duration_select") return control;
  }
  return null;
}

function getMemoryControl(approval) {
  if (!approval || !Array.isArray(approval.controls)) return null;
  for (const control of approval.controls) {
    if (control?.type === "memory_slider") return control;
  }
  return null;
}

function getCpuControl(approval) {
  if (!approval || !Array.isArray(approval.controls)) return null;
  for (const control of approval.controls) {
    if (control?.type === "cpu_slider") return control;
  }
  return null;
}

function getGrantScopeControl(approval) {
  if (!approval || !Array.isArray(approval.controls)) return null;
  for (const control of approval.controls) {
    if (control?.type === "grant_scope_select") return control;
  }
  return null;
}

// Ephemeral in-memory map holding ONLY non-secret receipt IDs keyed by question ID.
// Raw secret values are never stored here, in drafts, or in browser storage.
const pendingSecretReceipts = new Map();

export function clearPendingSecretReceipt(questionId) {
  pendingSecretReceipts.delete(questionId);
}

export function getPendingSecretReceipt(questionId) {
  return pendingSecretReceipts.get(questionId) ?? null;
}

function parseNumericField(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function formatBytes(bytes) {
  const num = parseNumericField(bytes);
  if (num === null || num <= 0) return null;
  const gib = 1024 ** 3;
  const mib = 1024 ** 2;
  const kib = 1024;
  if (num >= gib) {
    if (num % gib === 0) return `${num / gib} GiB`;
    const gVal = num / gib;
    if (Math.abs(gVal * 10 - Math.round(gVal * 10)) < 1e-9) {
      return `${gVal.toFixed(1)} GiB`;
    }
    if (num % mib === 0) return `${num / mib} MiB`;
    if (num % kib === 0) return `${num / kib} KiB`;
    return `${Math.ceil(num)} B`;
  }
  if (num >= mib) {
    if (num % mib === 0) return `${num / mib} MiB`;
    const mVal = num / mib;
    if (Math.abs(mVal * 10 - Math.round(mVal * 10)) < 1e-9) {
      return `${mVal.toFixed(1)} MiB`;
    }
    if (num % kib === 0) return `${num / kib} KiB`;
    return `${Math.ceil(num)} B`;
  }
  if (num >= kib) {
    if (num % kib === 0) return `${num / kib} KiB`;
    const kVal = num / kib;
    if (Math.abs(kVal * 10 - Math.round(kVal * 10)) < 1e-9) {
      return `${kVal.toFixed(1)} KiB`;
    }
    return `${Math.ceil(num)} B`;
  }
  return `${Math.ceil(num)} B`;
}

function formatApprovalFieldValue(val) {
  if (val == null) return null;
  if (typeof val === "string") return val.trim() || null;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (Array.isArray(val)) {
    const parts = val.map((item) => formatApprovalFieldValue(item)).filter(Boolean);
    return parts.length > 0 ? parts.join(", ") : null;
  }
  if (typeof val === "object") {
    const parts = [];
    for (const [k, v] of Object.entries(val)) {
      const formatted = formatApprovalFieldValue(v);
      if (formatted) parts.push(`${k}: ${formatted}`);
    }
    return parts.length > 0 ? parts.join(" · ") : null;
  }
  return null;
}

function formatCpuLabel(milli) {
  const num = parseNumericField(milli);
  if (num === null || num <= 0) return null;
  const cores = num / 1000;
  const formatted = cores.toFixed(3).replace(/\.?0+$/, "");
  if (formatted === "0") return `${num}m`;
  return `${formatted} CPU`;
}

function formatCpuCoresLabel(milli) {
  const num = parseNumericField(milli);
  if (num === null || num <= 0) return null;
  const cores = num / 1000;
  if (cores < 0.01) return `${Math.round(num)}m`;
  const formatted = Number.isInteger(cores)
    ? `${cores.toFixed(1)}`
    : cores.toFixed(3).replace(/\.?0+$/, "");
  return `${formatted} ${cores === 1 ? "core" : "cores"}`;
}

function formatDetailKey(key) {
  const cleaned = String(key ?? "").replace(/[_-]+/g, " ").trim();
  if (!cleaned) return "";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

const APPROVAL_META_ONLY_KEYS = new Set([
  "kind",
  "project",
  "project_key",
  "project_name",
  "project_title",
  "thread_title",
  "thread_link",
  "lineage_titles",
  "lineage_links",
  "lineage_entries",
]);

const APPROVAL_TECHNICAL_KEYS = new Set([
  "pod_uid",
  "uid",
  "session_id",
  "session",
  "thread",
  "thread_id",
  "thread_key",
  "chat_key",
  "lineage",
  "request_id",
  "lease_id",
  "approval_id",
  "run_id",
  "environment_id",
  "pod_ip",
  "container_id",
]);

const APPROVAL_PAIRED_RESOURCE_SPECS = [
  {
    label: "Memory",
    currentKeys: ["current_memory_bytes", "memory_current_bytes"],
    requestedKeys: ["requested_memory_bytes", "memory_requested_bytes"],
    singleKeys: ["memory_bytes"],
    format: formatBytes,
  },
  {
    label: "CPU",
    currentKeys: ["current_cpu_milli", "cpu_current_milli"],
    requestedKeys: ["requested_cpu_milli", "cpu_requested_milli"],
    singleKeys: ["cpu_milli"],
    format: formatCpuLabel,
  },
  {
    label: "Disk",
    currentKeys: ["current_disk_bytes", "disk_current_bytes"],
    requestedKeys: ["requested_disk_bytes", "disk_requested_bytes"],
    singleKeys: ["disk_bytes"],
    format: formatBytes,
  },
  {
    label: "Storage",
    currentKeys: ["current_storage_bytes", "storage_current_bytes"],
    requestedKeys: ["requested_storage_bytes", "storage_requested_bytes"],
    singleKeys: ["storage_bytes"],
    format: formatBytes,
  },
];

const ALL_PAIRED_RESOURCE_KEYS = new Set(
  APPROVAL_PAIRED_RESOURCE_SPECS.flatMap((spec) => [
    ...spec.currentKeys,
    ...spec.requestedKeys,
    ...spec.singleKeys,
  ]),
);

function pickFirstResourceValue(sources, keys) {
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    for (const key of keys) {
      if (source[key] !== undefined && source[key] !== null && source[key] !== "") {
        return source[key];
      }
    }
  }
  return null;
}

function formatResourceFieldByKey(key, value) {
  const lower = String(key ?? "").toLowerCase();
  if (lower.endsWith("_bytes")) {
    return formatBytes(value) ?? formatApprovalFieldValue(value);
  }
  if (lower.endsWith("_milli")) {
    return formatCpuLabel(value) ?? formatApprovalFieldValue(value);
  }
  return formatApprovalFieldValue(value);
}

function appendNestedResourceRows(rows, resource) {
  if (!resource || typeof resource !== "object" || Array.isArray(resource)) return false;
  for (const [k, v] of Object.entries(resource)) {
    if (
      APPROVAL_META_ONLY_KEYS.has(k)
      || APPROVAL_TECHNICAL_KEYS.has(k)
      || ALL_PAIRED_RESOURCE_KEYS.has(k)
      || APPROVAL_TARGET_PROJECT_KEYS.includes(k)
    ) {
      continue;
    }
    const formatted = formatResourceFieldByKey(k, v);
    if (formatted) rows.push({ label: formatDetailKey(k), value: formatted });
  }
  return true;
}

function summariseApprovalSubject(subject) {
  if (!subject) return EMPTY_LIST;
  if (typeof subject === "string") {
    const trimmed = subject.trim();
    return trimmed ? [{ label: "Subject", value: trimmed }] : EMPTY_LIST;
  }
  if (typeof subject !== "object") return EMPTY_LIST;
  const rows = [];
  const used = new Set([
    ...APPROVAL_META_ONLY_KEYS,
    ...APPROVAL_TECHNICAL_KEYS,
    ...ALL_PAIRED_RESOURCE_KEYS,
    ...APPROVAL_TARGET_PROJECT_KEYS,
  ]);
  const push = (key, label) => {
    used.add(key);
    const val = formatApprovalFieldValue(subject[key]);
    if (val) rows.push({ label, value: val });
  };
  push("node", "Node");
  push("host", "Host");
  push("pod", "Pod");
  push("namespace", "Namespace");
  push("unit", "Unit");
  if (appendNestedResourceRows(rows, subject.resource)) {
    used.add("resource");
  }
  for (const [k, v] of Object.entries(subject)) {
    if (used.has(k)) continue;
    const formatted = formatResourceFieldByKey(k, v);
    if (formatted) rows.push({ label: formatDetailKey(k), value: formatted });
  }
  return rows;
}

const APPROVAL_EXPLICIT_TARGET_PROJECT_KEYS = [
  "target_project_key",
  "targetProjectKey",
  "target_project",
  "targetProject",
  "target_project_name",
  "targetProjectName",
  "target_project_title",
  "targetProjectTitle",
];

const APPROVAL_PROJECT_IDENTITY_KEYS = [
  "project_key",
  "projectKey",
  "project",
  "project_name",
  "projectName",
  "project_title",
  "projectTitle",
];

const APPROVAL_TARGET_PROJECT_KEYS = [
  ...APPROVAL_PROJECT_IDENTITY_KEYS,
  ...APPROVAL_EXPLICIT_TARGET_PROJECT_KEYS,
];

function extractTargetProjectValue(source, { explicitOnly = false } = {}) {
  if (!source || typeof source !== "object") return null;
  const keys = explicitOnly ? APPROVAL_EXPLICIT_TARGET_PROJECT_KEYS : APPROVAL_TARGET_PROJECT_KEYS;
  for (const key of keys) {
    const normalized = normalizeProjectValue(source[key]);
    if (normalized) return normalized;
  }
  if (source.resource && typeof source.resource === "object" && !Array.isArray(source.resource)) {
    for (const key of keys) {
      const normalized = normalizeProjectValue(source.resource[key]);
      if (normalized) return normalized;
    }
  }
  return null;
}

function summariseApprovalTarget(target, { requesterProject = null } = {}) {
  if (!target) return EMPTY_LIST;
  if (typeof target === "string") {
    const trimmed = target.trim();
    return trimmed ? [{ label: "Target", value: trimmed }] : EMPTY_LIST;
  }
  if (typeof target !== "object") return EMPTY_LIST;
  const rows = [];
  const used = new Set([
    ...APPROVAL_META_ONLY_KEYS,
    ...APPROVAL_TECHNICAL_KEYS,
    ...ALL_PAIRED_RESOURCE_KEYS,
    ...APPROVAL_TARGET_PROJECT_KEYS,
  ]);
  const targetProject = extractTargetProjectValue(target);
  if (
    targetProject
    && (!requesterProject || targetProject.toLowerCase() !== requesterProject.toLowerCase())
  ) {
    rows.push({ label: "Target project", value: targetProject });
  }
  const push = (key, label, formatter = formatApprovalFieldValue) => {
    used.add(key);
    const val = formatter(target[key]);
    if (val) rows.push({ label, value: val });
  };
  push("host", "Host");
  push("hosts", "Hosts");
  push("node", "Node");
  push("service", "Service");
  if (appendNestedResourceRows(rows, target.resource)) {
    used.add("resource");
  } else {
    push("resource", "Resource");
  }
  push("secret_name", "Secret");
  push("secret", "Secret");
  push("scope", "Scope");
  push("action", "Action");
  for (const [k, v] of Object.entries(target)) {
    if (used.has(k)) continue;
    const formatted = formatResourceFieldByKey(k, v);
    if (formatted) rows.push({ label: formatDetailKey(k), value: formatted });
  }
  return rows;
}

function extractTechnicalApprovalDetails(approval, question = null) {
  const rows = [];
  const seenPairs = new Set();
  const pushTech = (label, value) => {
    const cleanLabel = typeof label === "string" ? label.trim() : "";
    const formatted = formatApprovalFieldValue(value);
    if (!cleanLabel || !formatted) return;
    const pairKey = `${cleanLabel.toLowerCase()}\0${formatted}`;
    if (seenPairs.has(pairKey)) return;
    seenPairs.add(pairKey);
    rows.push({ label: cleanLabel, value: formatted });
  };

  const sources = [
    approval?.subject && typeof approval.subject === "object" ? approval.subject : null,
    approval?.subject?.resource && typeof approval.subject.resource === "object" && !Array.isArray(approval.subject.resource)
      ? approval.subject.resource
      : null,
    approval?.target && typeof approval.target === "object" ? approval.target : null,
    approval?.target?.resource && typeof approval.target.resource === "object" && !Array.isArray(approval.target.resource)
      ? approval.target.resource
      : null,
    approval?.resource && typeof approval.resource === "object" && !Array.isArray(approval.resource)
      ? approval.resource
      : null,
    approval && typeof approval === "object" ? approval : null,
  ].filter(Boolean);

  const lineageIds = [];
  const seenLineageRaw = new Set();
  const collectLineageRawIds = (val) => {
    if (!Array.isArray(val)) return;
    for (const item of val) {
      const id = typeof item === "string"
        ? item.trim()
        : formatApprovalFieldValue(item?.id ?? item?.thread_id ?? item?.thread_key ?? item?.chat_key ?? null);
      if (!id || seenLineageRaw.has(id)) continue;
      seenLineageRaw.add(id);
      lineageIds.push(id);
    }
  };

  for (const source of sources) {
    for (const [k, v] of Object.entries(source)) {
      if (k === "lineage" || k === "lineage_entries") {
        collectLineageRawIds(v);
        continue;
      }
      if (!APPROVAL_TECHNICAL_KEYS.has(k)) continue;
      if (k === "thread" || k === "thread_id" || k === "thread_key") {
        pushTech("Thread ID", v);
      } else if (k === "chat_key") {
        pushTech("Chat key", v);
      } else {
        pushTech(formatDetailKey(k), v);
      }
    }
  }

  if (question && typeof question === "object") {
    if (typeof question.thread_key === "string" && question.thread_key.trim()) {
      pushTech("Thread ID", question.thread_key.trim());
    }
    if (typeof question.thread_id === "string" && question.thread_id.trim()) {
      pushTech("Thread ID", question.thread_id.trim());
    }
    if (typeof question.chat_key === "string" && question.chat_key.trim()) {
      pushTech("Chat key", question.chat_key.trim());
    }
    if (typeof question.id === "string" && question.id.trim()) {
      pushTech("Approval ID", question.id.trim());
    }
    collectLineageRawIds(question.lineage);
    collectLineageRawIds(question.lineage_entries);
  }
  if (lineageIds.length > 0) {
    pushTech("Lineage", lineageIds.join(", "));
  }
  return rows;
}

export function sanitizeApprovalLinkUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  if (trimmed.startsWith("/")) {
    return trimmed.startsWith("//") ? null : trimmed;
  }
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx <= 0) return null;
  const scheme = trimmed.slice(0, colonIdx).toLowerCase();
  if (scheme === "t3-thread") {
    return trimmed.startsWith("t3-thread://") && trimmed.length > "t3-thread://".length ? trimmed : null;
  }
  if (scheme === "https" || scheme === "http") {
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === "https:" || parsed.protocol === "http:" ? trimmed : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function formatFallbackThreadLabel(rawId) {
  if (typeof rawId !== "string") return null;
  const trimmed = rawId.trim();
  if (!trimmed) return null;
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    decoded = trimmed;
  }
  const delegateMatch = decoded.match(/(?:^|:)delegate-task:([a-zA-Z0-9._-]+)$/);
  if (delegateMatch && delegateMatch[1]) {
    const slug = delegateMatch[1];
    return slug.length > 42 ? `${slug.slice(0, 39)}…` : slug;
  }
  const mcpLaunchMatch = decoded.match(/(?:^|:)mcp:launch:([0-9a-f]{8})[0-9a-f]*$/i);
  if (mcpLaunchMatch && mcpLaunchMatch[1]) {
    return `Thread ${mcpLaunchMatch[1]}`;
  }
  const uuidMatch = decoded.match(/([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  if (uuidMatch && uuidMatch[1]) {
    return `Thread ${uuidMatch[1]}`;
  }
  const bare = parseScopedThreadId(decoded)?.threadId ?? decoded;
  if (/^[0-9a-f]{16,}$/i.test(bare)) {
    return `Thread ${bare.slice(0, 8)}`;
  }
  if (bare.length > 42) {
    return `${bare.slice(0, 39)}…`;
  }
  return bare;
}

function lookupThreadTitleInMap(rawId, threadTitles, context = null, { envId = null } = {}) {
  if (typeof rawId !== "string" || !rawId.trim()) return null;
  const clean = rawId.trim();
  const parsedClean = parseThreadRefIdentity(clean);
  const overrideEnvId = typeof envId === "string" && envId.trim() ? envId.trim() : null;
  if (overrideEnvId && parsedClean?.envId && parsedClean.envId !== overrideEnvId) {
    return null;
  }
  const explicitEnvId = parsedClean?.envId ?? overrideEnvId;
  const bareThreadId = parsedClean?.threadId ?? clean;

  const candidates = new Set();
  if (explicitEnvId) {
    if (parsedClean?.envId) candidates.add(clean);
    if (bareThreadId) candidates.add(`${explicitEnvId}:${bareThreadId}`);
  } else {
    candidates.add(clean);
    if (parsedClean?.threadId) candidates.add(parsedClean.threadId);
  }

  if (threadTitles && typeof threadTitles === "object") {
    for (const candidate of candidates) {
      const value = threadTitles[candidate];
      if (typeof value === "string" && value.trim() && !isOpaqueThreadId(value)) {
        return value.trim();
      }
    }
    if (explicitEnvId && context && typeof context === "object") {
      const activeChatKey = typeof context.chatKey === "string" && context.chatKey.trim() ? context.chatKey.trim() : null;
      const activeEnvId = parseCanonicalThreadIdentity(activeChatKey)?.envId
        ?? (typeof context.environmentId === "string" && context.environmentId.trim() ? context.environmentId.trim() : null);
      if (activeEnvId && activeEnvId === explicitEnvId) {
        const hasConflictingEnvKey = Object.keys(threadTitles).some((key) => {
          const parsedKey = parseCanonicalThreadIdentity(key);
          return Boolean(parsedKey?.envId)
            && parsedKey.envId !== explicitEnvId
            && parsedKey.threadId === bareThreadId;
        });
        if (!hasConflictingEnvKey) {
          for (const bareCandidate of [clean, bareThreadId]) {
            if (!bareCandidate) continue;
            const value = threadTitles[bareCandidate];
            if (typeof value === "string" && value.trim() && !isOpaqueThreadId(value)) {
              return value.trim();
            }
          }
        }
      }
    }
  }
  if (context && typeof context === "object") {
    const activeTitle = typeof context.threadTitle === "string" && context.threadTitle.trim() && !isOpaqueThreadId(context.threadTitle)
      ? context.threadTitle.trim()
      : null;
    if (activeTitle) {
      const activeChatKey = typeof context.chatKey === "string" && context.chatKey.trim() ? context.chatKey.trim() : null;
      const activeThreadId = typeof context.threadId === "string" && context.threadId.trim() ? context.threadId.trim() : null;
      const activeEnvId = parseCanonicalThreadIdentity(activeChatKey)?.envId
        ?? (typeof context.environmentId === "string" && context.environmentId.trim() ? context.environmentId.trim() : null);
      const isEnvCompatible = !explicitEnvId || (activeEnvId && activeEnvId === explicitEnvId);
      if (isEnvCompatible) {
        for (const candidate of candidates) {
          if (
            (activeChatKey && candidate === activeChatKey)
            || (!explicitEnvId && activeThreadId && candidate === activeThreadId)
            || (explicitEnvId && !activeChatKey && activeThreadId && `${activeEnvId}:${activeThreadId}` === candidate)
          ) {
            return activeTitle;
          }
        }
      }
    }
  }
  return null;
}

function parseCanonicalThreadIdentity(rawId) {
  if (typeof rawId !== "string" || !rawId.trim()) return null;
  const value = rawId.trim();
  const parsed = parseScopedThreadId(value);
  const threadId = (parsed?.threadId ?? value).trim() || null;
  if (!threadId) return null;
  const envId = parsed?.envId ? String(parsed.envId).trim() : null;
  return { envId, threadId };
}

function canonicalThreadIdKey(rawId) {
  const identity = parseCanonicalThreadIdentity(rawId);
  return identity?.threadId ?? null;
}

function lineageDedupeKey(rawId) {
  const identity = parseCanonicalThreadIdentity(rawId);
  if (!identity) return null;
  return identity.envId ? `${identity.envId}:${identity.threadId}` : identity.threadId;
}

function isSameThreadIdentifier(a, b) {
  if (!a || !b) return false;
  if (a.trim() === b.trim()) return true;
  const idA = parseCanonicalThreadIdentity(a);
  const idB = parseCanonicalThreadIdentity(b);
  if (!idA || !idB || idA.threadId !== idB.threadId) return false;
  if (idA.envId && idB.envId && idA.envId !== idB.envId) return false;
  return true;
}

function parseV2ThreadLinkIdentity(href) {
  if (typeof href !== "string" || !href.trim()) return null;
  const trimmed = href.trim();
  const isV2 = /^t3-thread:\/\/v2\/[^/?#]+\/[^/?#]+/i.test(trimmed)
    || /^https?:\/\/[^/?#]+\/(?:threads\/)?v2\/[^/?#]+\/[^/?#]+/i.test(trimmed)
    || /^\/(?:threads\/)?v2\/[^/?#]+\/[^/?#]+/i.test(trimmed);
  if (!isV2) return null;
  const identity = parseThreadRefIdentity(trimmed);
  return identity?.threadId ? identity : null;
}

function parseThreadRefIdentity(rawId) {
  if (typeof rawId !== "string" || !rawId.trim()) return null;
  const trimmed = rawId.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return parseCanonicalThreadIdentity(`https://local.invalid${trimmed}`);
  }
  return parseCanonicalThreadIdentity(trimmed);
}

function extractExplicitApprovalEnvId(question) {
  if (!question || typeof question !== "object") return null;
  const approval = question.approval && typeof question.approval === "object" ? question.approval : null;
  const subject = approval?.subject && typeof approval.subject === "object" ? approval.subject : null;
  const target = approval?.target && typeof approval.target === "object" ? approval.target : null;
  const hostContext = question.host_context && typeof question.host_context === "object" && !Array.isArray(question.host_context)
    ? question.host_context
    : null;
  const subjectHostContext = subject?.host_context && typeof subject.host_context === "object" && !Array.isArray(subject.host_context)
    ? subject.host_context
    : null;
  const approvalHostContext = approval?.host_context && typeof approval.host_context === "object" && !Array.isArray(approval.host_context)
    ? approval.host_context
    : null;
  const explicitEnvCandidates = [
    subject?.environment_id,
    subject?.environmentId,
    subject?.env,
    subject?.environment,
    approval?.environment_id,
    approval?.environmentId,
    approval?.env,
    approval?.environment,
    question.environment_id,
    question.environmentId,
    question.env,
    question.environment,
    hostContext?.environment_id,
    hostContext?.environmentId,
    hostContext?.env,
    hostContext?.environment,
    subjectHostContext?.environment_id,
    subjectHostContext?.environmentId,
    approvalHostContext?.environment_id,
    approvalHostContext?.environmentId,
    target?.environment_id,
    target?.environmentId,
    target?.env,
    target?.environment,
  ];
  for (const candidate of explicitEnvCandidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return null;
}

function extractApprovalEnvId(question, { primaryThreadId = null, includeThreadLinks = true } = {}) {
  if (!question || typeof question !== "object") return null;

  const explicitEnv = extractExplicitApprovalEnvId(question);
  if (explicitEnv) return explicitEnv;

  const approval = question.approval && typeof question.approval === "object" ? question.approval : null;
  const subject = approval?.subject && typeof approval.subject === "object" ? approval.subject : null;
  const target = approval?.target && typeof approval.target === "object" ? approval.target : null;
  const hostContext = question.host_context && typeof question.host_context === "object" && !Array.isArray(question.host_context)
    ? question.host_context
    : null;
  const subjectHostContext = subject?.host_context && typeof subject.host_context === "object" && !Array.isArray(subject.host_context)
    ? subject.host_context
    : null;
  const approvalHostContext = approval?.host_context && typeof approval.host_context === "object" && !Array.isArray(approval.host_context)
    ? approval.host_context
    : null;

  const primaryEnv = parseThreadRefIdentity(primaryThreadId)?.envId ?? null;
  if (primaryEnv) return primaryEnv;

  const scopedRefCandidates = [
    subject?.chat_key,
    subject?.thread_key,
    subject?.parent_thread_key,
    subject?.thread_id,
    subject?.thread,
    approval?.chat_key,
    approval?.thread_key,
    approval?.parent_thread_key,
    approval?.thread_id,
    approval?.thread,
    question.chat_key,
    question.thread_key,
    question.parent_thread_key,
    question.thread_id,
    question.thread,
    hostContext?.chat_key,
    hostContext?.chatKey,
    hostContext?.thread_key,
    hostContext?.threadKey,
    hostContext?.thread_id,
    hostContext?.threadId,
    hostContext?.thread,
    subjectHostContext?.chat_key,
    subjectHostContext?.chatKey,
    subjectHostContext?.thread_key,
    subjectHostContext?.threadKey,
    subjectHostContext?.thread_id,
    subjectHostContext?.threadId,
    subjectHostContext?.thread,
    approvalHostContext?.chat_key,
    approvalHostContext?.chatKey,
    approvalHostContext?.thread_key,
    approvalHostContext?.threadKey,
    approvalHostContext?.thread_id,
    approvalHostContext?.threadId,
    approvalHostContext?.thread,
    target?.chat_key,
    target?.thread_key,
    target?.thread_id,
    target?.thread,
    ...(includeThreadLinks
      ? [
        subject?.thread_link,
        approval?.thread_link,
        question.thread_link,
        hostContext?.thread_link,
        hostContext?.threadLink,
        target?.thread_link,
      ]
      : []),
  ];
  for (const candidate of scopedRefCandidates) {
    const envId = parseThreadRefIdentity(candidate)?.envId ?? null;
    if (envId) return envId;
  }

  const lineageArrays = [
    subject?.lineage,
    approval?.lineage,
    question.lineage,
    hostContext?.lineage,
    subjectHostContext?.lineage,
    approvalHostContext?.lineage,
    target?.lineage,
    subject?.lineage_entries,
    approval?.lineage_entries,
    question.lineage_entries,
    hostContext?.lineage_entries,
    subjectHostContext?.lineage_entries,
    approvalHostContext?.lineage_entries,
    target?.lineage_entries,
  ];
  const primaryBareId = parseThreadRefIdentity(primaryThreadId)?.threadId
    ?? (typeof primaryThreadId === "string" && primaryThreadId.trim() ? primaryThreadId.trim() : null);
  const matchingLeafEnvs = new Set();
  const allLineageEnvs = new Set();
  const recordLineageEnv = (envId, refId) => {
    if (!envId) return;
    allLineageEnvs.add(envId);
    if (primaryBareId && refId) {
      const refBare = parseThreadRefIdentity(refId)?.threadId ?? refId;
      if (refBare && isSameThreadIdentifier(refBare, primaryBareId)) {
        matchingLeafEnvs.add(envId);
      }
    }
  };
  for (const arr of lineageArrays) {
    if (!Array.isArray(arr)) continue;
    for (const entry of arr) {
      if (typeof entry === "string") {
        const parsedEntry = parseThreadRefIdentity(entry);
        if (parsedEntry?.envId) {
          recordLineageEnv(parsedEntry.envId, parsedEntry.threadId ?? entry);
        }
      } else if (entry && typeof entry === "object") {
        const directEnv = [entry.environment_id, entry.environmentId, entry.env, entry.environment]
          .find((v) => typeof v === "string" && v.trim())?.trim() ?? null;
        const entryRefs = [
          entry.chat_key,
          entry.thread_key,
          entry.thread_id,
          entry.thread,
          entry.id,
          ...(includeThreadLinks ? [entry.thread_link, entry.href] : []),
        ].filter((v) => typeof v === "string" && v.trim());
        if (directEnv) {
          recordLineageEnv(directEnv, entryRefs[0] ?? null);
        }
        for (const ref of entryRefs) {
          const parsedRef = parseThreadRefIdentity(ref);
          if (parsedRef?.envId) {
            recordLineageEnv(parsedRef.envId, parsedRef.threadId ?? ref);
          }
        }
      }
    }
  }
  if (matchingLeafEnvs.size === 1) {
    return [...matchingLeafEnvs][0];
  }

  return null;
}

function normalizeThreadNavigationTarget(rawId, safeHref, { fallbackEnvId = null } = {}) {
  const cleanId = typeof rawId === "string" && rawId.trim() ? rawId.trim() : null;
  const cleanFallbackEnv = typeof fallbackEnvId === "string" && fallbackEnvId.trim() ? fallbackEnvId.trim() : null;
  const rawParsed = cleanId ? parseThreadRefIdentity(cleanId) : null;
  const rawParsedHref = safeHref ? parseThreadRefIdentity(safeHref) : null;
  const isCleanIdConflict = Boolean(cleanFallbackEnv && rawParsed?.envId && rawParsed.envId !== cleanFallbackEnv);
  const isHrefConflict = Boolean(cleanFallbackEnv && rawParsedHref?.envId && rawParsedHref.envId !== cleanFallbackEnv);
  const effectiveCleanId = isCleanIdConflict ? null : cleanId;
  const effectiveSafeHref = isHrefConflict ? null : safeHref;
  if (!effectiveSafeHref && !effectiveCleanId) return null;
  if (!effectiveCleanId && !(typeof effectiveSafeHref === "string" && effectiveSafeHref.startsWith("t3-thread://"))) {
    return null;
  }
  const parsed = effectiveCleanId ? rawParsed : null;
  const parsedHref = effectiveSafeHref ? rawParsedHref : null;
  const parsedEnv = parsed?.envId ?? parsedHref?.envId ?? cleanFallbackEnv ?? null;
  const parsedThread = (parsedHref?.envId && parsedHref?.threadId && !parsed?.envId)
    ? parsedHref.threadId
    : (parsed?.threadId ?? parsedHref?.threadId ?? effectiveCleanId);
  const candidateChatKey = parsedEnv && parsedThread ? `${parsedEnv}:${parsedThread}` : effectiveCleanId;
  const validScoped = candidateChatKey ? parseChatKey(candidateChatKey) : null;
  const bareThreadId = validScoped?.threadId ?? parsedThread ?? effectiveCleanId;
  return {
    ...(effectiveSafeHref ? { href: effectiveSafeHref } : {}),
    ...(validScoped ? { environmentId: validScoped.environmentId, chatKey: validScoped.chatKey } : {}),
    ...(!validScoped && parsedEnv ? { environmentId: parsedEnv } : {}),
    ...(bareThreadId ? { threadId: bareThreadId } : {}),
  };
}

function resolveLineageLookupValue(mapOrArray, rawId, index) {
  if (!mapOrArray) return null;
  if (Array.isArray(mapOrArray)) {
    const val = mapOrArray[index];
    return typeof val === "string" && val.trim() ? val.trim() : null;
  }
  if (typeof mapOrArray === "object") {
    const direct = mapOrArray[rawId];
    if (typeof direct === "string" && direct.trim()) return direct.trim();
    const parsed = parseScopedThreadId(rawId);
    if (parsed?.threadId && typeof mapOrArray[parsed.threadId] === "string" && mapOrArray[parsed.threadId].trim()) {
      return mapOrArray[parsed.threadId].trim();
    }
    try {
      const decoded = decodeURIComponent(rawId);
      if (typeof mapOrArray[decoded] === "string" && mapOrArray[decoded].trim()) {
        return mapOrArray[decoded].trim();
      }
    } catch {
      // Ignore malformed URI component.
    }
  }
  return null;
}

function resolveApprovalPrimaryThreadIdentity(question) {
  if (!question || typeof question !== "object") {
    return {
      rawThreadId: null,
      effectiveThreadId: null,
      safeThreadHref: null,
      hrefIdentity: null,
      approvalExplicitEnvId: null,
      explicitOnlyEnvId: null,
      hostChatKey: null,
      isThreadHrefEnvConflict: false,
    };
  }
  const approval = question.approval && typeof question.approval === "object" ? question.approval : null;
  const subject = approval?.subject && typeof approval.subject === "object" ? approval.subject : null;
  const target = approval?.target && typeof approval.target === "object" ? approval.target : null;
  const explicitOnlyEnvId = extractExplicitApprovalEnvId(question);

  const rawHostChatKey = extractHostChatKey(question);
  const hostChatKeyEnv = rawHostChatKey ? (parseThreadRefIdentity(rawHostChatKey)?.envId ?? null) : null;
  const hostChatKey = (explicitOnlyEnvId && hostChatKeyEnv && hostChatKeyEnv !== explicitOnlyEnvId)
    ? null
    : rawHostChatKey;

  // Unified priority across Header label, Header click, Thread row label, Thread row click,
  // and Project metadata: subject > approval > question > target.
  // (host_context.chat_key is only used as a fallback by header target/label when no explicit
  // thread/link exists, so it never fabricates a Thread row or project on link-conflict cards.)
  const threadIdCandidates = [
    subject?.thread,
    subject?.thread_id,
    subject?.thread_key,
    subject?.chat_key,
    approval?.thread,
    approval?.thread_id,
    approval?.thread_key,
    approval?.chat_key,
    question.thread_key,
    question.thread_id,
    question.thread,
    question.chat_key,
    target?.thread,
    target?.thread_id,
    target?.thread_key,
    target?.chat_key,
  ]
    .filter((v) => typeof v === "string" && v.trim())
    .map((v) => v.trim())
    .filter((v) => {
      if (!explicitOnlyEnvId) return true;
      const envId = parseThreadRefIdentity(v)?.envId ?? null;
      return !envId || envId === explicitOnlyEnvId;
    });

  const firstThreadCandidate = threadIdCandidates[0] ?? null;
  let rawThreadId = firstThreadCandidate;
  if (firstThreadCandidate && !parseCanonicalThreadIdentity(firstThreadCandidate)?.envId) {
    const scopedMatch = threadIdCandidates.find((candidate) => {
      const id = parseCanonicalThreadIdentity(candidate);
      return Boolean(id?.envId) && isSameThreadIdentifier(firstThreadCandidate, candidate);
    });
    if (scopedMatch) {
      rawThreadId = scopedMatch;
    }
  }

  const rawThreadLink = [subject?.thread_link, approval?.thread_link, question.thread_link]
    .find((v) => typeof v === "string" && v.trim())
    ?.trim() ?? null;
  const rawSafeThreadHref = rawThreadLink ? sanitizeApprovalLinkUrl(rawThreadLink) : null;
  const rawHrefIdentity = rawSafeThreadHref ? parseV2ThreadLinkIdentity(rawSafeThreadHref) : null;
  const nonLinkEnvId = extractApprovalEnvId(question, {
    primaryThreadId: rawThreadId,
    includeThreadLinks: false,
  });
  const rawParsed = rawThreadId ? parseThreadRefIdentity(rawThreadId) : null;
  const isThreadHrefEnvConflict = Boolean(
    nonLinkEnvId && rawHrefIdentity?.envId && rawHrefIdentity.envId !== nonLinkEnvId,
  );
  const isThreadHrefIdConflict = Boolean(
    rawParsed?.envId
    && rawParsed?.threadId
    && rawHrefIdentity?.threadId
    && rawHrefIdentity.threadId !== rawParsed.threadId,
  );
  const isThreadHrefConflict = isThreadHrefEnvConflict || isThreadHrefIdConflict;
  const safeThreadHref = isThreadHrefConflict ? null : rawSafeThreadHref;
  const hrefIdentity = isThreadHrefConflict ? null : rawHrefIdentity;

  // When rawThreadId is missing or unscoped and a non-conflicting v2 thread_link
  // supplies a scoped target, promote effectiveThreadId to that v2 link identity so
  // title, project metadata, header click, and Thread row click all resolve the same thread.
  let effectiveThreadId = rawThreadId;
  if (!rawParsed?.envId && hrefIdentity?.envId && hrefIdentity?.threadId) {
    effectiveThreadId = `${hrefIdentity.envId}:${hrefIdentity.threadId}`;
  }
  const approvalExplicitEnvId = nonLinkEnvId ?? hrefIdentity?.envId ?? null;

  return {
    rawThreadId,
    effectiveThreadId,
    safeThreadHref,
    hrefIdentity,
    approvalExplicitEnvId,
    explicitOnlyEnvId,
    hostChatKey,
    isThreadHrefEnvConflict,
  };
}

export function resolveApprovalMetadata(question, context = {}) {
  if (!question || typeof question !== "object") {
    return {
      project: null,
      thread: null,
      lineage: EMPTY_LIST,
      technicalDetails: EMPTY_LIST,
    };
  }
  const approval = question.approval && typeof question.approval === "object" ? question.approval : null;
  const subject = approval?.subject && typeof approval.subject === "object" ? approval.subject : null;
  const target = approval?.target && typeof approval.target === "object" ? approval.target : null;
  const threadTitles = context?.threadTitles && typeof context.threadTitles === "object" ? context.threadTitles : {};
  const threadProjectMeta = context?.threadProjectMeta instanceof Map ? context.threadProjectMeta : null;

  const primary = resolveApprovalPrimaryThreadIdentity(question);
  const rawThreadId = primary.effectiveThreadId;
  const safeThreadHref = primary.safeThreadHref;
  const approvalExplicitEnvId = primary.approvalExplicitEnvId;

  const payloadThreadTitle =
    [subject?.thread_title, approval?.thread_title, question.thread_title]
      .find((v) => typeof v === "string" && v.trim() && !isOpaqueThreadId(v))
      ?.trim() ?? null;

  const resolvedThreadTitle = lookupThreadTitleInMap(
    rawThreadId,
    threadTitles,
    context,
    { envId: approvalExplicitEnvId },
  ) ?? payloadThreadTitle;
  const threadEntry = (rawThreadId || resolvedThreadTitle || safeThreadHref)
    ? {
      rawId: rawThreadId,
      label: resolvedThreadTitle ?? formatFallbackThreadLabel(rawThreadId) ?? "Thread",
      isFallback: !resolvedThreadTitle && Boolean(rawThreadId),
      href: safeThreadHref,
      target: normalizeThreadNavigationTarget(rawThreadId, safeThreadHref, { fallbackEnvId: approvalExplicitEnvId }),
    }
    : null;

  const lookupThreadProjectMeta = (id, fallbackEnvId = null) => {
    if (!id || !threadProjectMeta) return null;
    const identity = parseThreadRefIdentity(id);
    const cleanFallbackEnv = typeof fallbackEnvId === "string" && fallbackEnvId.trim() ? fallbackEnvId.trim() : null;
    if (cleanFallbackEnv && identity?.envId && identity.envId !== cleanFallbackEnv) {
      return null;
    }
    const requiredEnvId = identity?.envId ?? cleanFallbackEnv;
    if (requiredEnvId) {
      const scopedCandidates = [];
      if (identity?.envId) scopedCandidates.push(id);
      if (identity?.threadId) scopedCandidates.push(`${requiredEnvId}:${identity.threadId}`);
      for (const key of scopedCandidates) {
        const hit = threadProjectMeta.get(key);
        if (hit && (normalizeProjectValue(hit.projectKey) || normalizeProjectValue(hit.projectName))) {
          return hit;
        }
      }
      return null;
    }
    const direct = threadProjectMeta.get(id);
    if (direct && (normalizeProjectValue(direct.projectKey) || normalizeProjectValue(direct.projectName))) {
      return direct;
    }
    const bare = canonicalThreadIdKey(id);
    if (bare && bare !== id) {
      const bareHit = threadProjectMeta.get(bare);
      if (bareHit && (normalizeProjectValue(bareHit.projectKey) || normalizeProjectValue(bareHit.projectName))) {
        return bareHit;
      }
    }
    return null;
  };

  const hostContext = question.host_context && typeof question.host_context === "object" && !Array.isArray(question.host_context)
    ? question.host_context
    : null;
  const lineageTitlesMap = subject?.lineage_titles ?? approval?.lineage_titles ?? question.lineage_titles ?? hostContext?.lineage_titles ?? null;
  const lineageLinksMap = subject?.lineage_links ?? approval?.lineage_links ?? question.lineage_links ?? hostContext?.lineage_links ?? null;
  const rawLineageSource =
    (Array.isArray(subject?.lineage_links) && subject.lineage_links.length > 0 && { entries: subject.lineage_links, brokerOrder: true })
    || (Array.isArray(approval?.lineage_links) && approval.lineage_links.length > 0 && { entries: approval.lineage_links, brokerOrder: true })
    || (Array.isArray(question.lineage_links) && question.lineage_links.length > 0 && { entries: question.lineage_links, brokerOrder: true })
    || (Array.isArray(hostContext?.lineage_links) && hostContext.lineage_links.length > 0 && { entries: hostContext.lineage_links, brokerOrder: true })
    || (Array.isArray(subject?.lineage_entries) && subject.lineage_entries.length > 0 && { entries: subject.lineage_entries, brokerOrder: false })
    || (Array.isArray(approval?.lineage_entries) && approval.lineage_entries.length > 0 && { entries: approval.lineage_entries, brokerOrder: false })
    || (Array.isArray(question.lineage_entries) && question.lineage_entries.length > 0 && { entries: question.lineage_entries, brokerOrder: false })
    || (Array.isArray(hostContext?.lineage_entries) && hostContext.lineage_entries.length > 0 && { entries: hostContext.lineage_entries, brokerOrder: false })
    || (Array.isArray(subject?.lineage) && subject.lineage.length > 0 && { entries: subject.lineage, brokerOrder: subject.lineage.every((e) => typeof e === "string") })
    || (Array.isArray(approval?.lineage) && approval.lineage.length > 0 && { entries: approval.lineage, brokerOrder: approval.lineage.every((e) => typeof e === "string") })
    || (Array.isArray(question.lineage) && question.lineage.length > 0 && { entries: question.lineage, brokerOrder: question.lineage.every((e) => typeof e === "string") })
    || (Array.isArray(hostContext?.lineage) && hostContext.lineage.length > 0 && { entries: hostContext.lineage, brokerOrder: hostContext.lineage.every((e) => typeof e === "string") })
    || null;
  const rawLineageEntries = rawLineageSource?.entries ?? [];
  const lineageIsBrokerOrder = Boolean(rawLineageSource?.brokerOrder);

  let threadProjMeta = lookupThreadProjectMeta(rawThreadId, approvalExplicitEnvId);
  if (!threadProjMeta) {
    for (let idx = 0; idx < rawLineageEntries.length; idx += 1) {
      const entry = rawLineageEntries[idx];
      const entryId = typeof entry === "string"
        ? entry.trim()
        : (entry && typeof entry === "object"
          ? ((typeof entry.id === "string" && entry.id.trim())
            || (typeof entry.thread_id === "string" && entry.thread_id.trim())
            || (typeof entry.thread_key === "string" && entry.thread_key.trim())
            || (typeof entry.chat_key === "string" && entry.chat_key.trim())
            || null)
          : null);
      const entryHref = (entry && typeof entry === "object"
        ? [entry.link, entry.thread_link, entry.href, entry.url]
          .find((v) => typeof v === "string" && v.trim())
          ?.trim() ?? null
        : null)
        ?? (entryId ? resolveLineageLookupValue(lineageLinksMap, entryId, idx) : null);
      const effectiveEntryId = entryId ?? (() => {
        const safeEntryHref = sanitizeApprovalLinkUrl(entryHref);
        const hrefIdentity = safeEntryHref ? parseV2ThreadLinkIdentity(safeEntryHref) : null;
        return hrefIdentity?.threadId
          ? (hrefIdentity.envId ? `${hrefIdentity.envId}:${hrefIdentity.threadId}` : hrefIdentity.threadId)
          : null;
      })();
      const entryExplicitEnvId = parseThreadRefIdentity(effectiveEntryId)?.envId
        ?? parseThreadRefIdentity(entryHref)?.envId
        ?? (entry && typeof entry === "object"
          ? [entry.environment_id, entry.environmentId]
            .find((v) => typeof v === "string" && v.trim())
            ?.trim() ?? null
          : null)
        ?? null;
      if (approvalExplicitEnvId && entryExplicitEnvId && entryExplicitEnvId !== approvalExplicitEnvId) {
        continue;
      }
      const entryEnvId = entryExplicitEnvId ?? approvalExplicitEnvId;
      const hit = lookupThreadProjectMeta(effectiveEntryId, entryEnvId);
      if (hit) {
        threadProjMeta = hit;
        break;
      }
    }
  }

  const activeChatKey = typeof context?.chatKey === "string" && context.chatKey.trim() ? context.chatKey.trim() : null;
  const activeThreadId = typeof context?.threadId === "string" && context.threadId.trim() ? context.threadId.trim() : null;
  const activeEnvId = parseCanonicalThreadIdentity(activeChatKey)?.envId
    ?? (typeof context?.environmentId === "string" && context.environmentId.trim() ? context.environmentId.trim() : null);
  const isActiveEnvCompatible = !approvalExplicitEnvId || (activeEnvId && activeEnvId === approvalExplicitEnvId);
  const isSameActiveThread = Boolean(
    isActiveEnvCompatible
    && (
      !rawThreadId
      || (activeChatKey && isSameThreadIdentifier(rawThreadId, activeChatKey))
      || (activeThreadId && !activeChatKey && isSameThreadIdentifier(rawThreadId, activeThreadId))
    ),
  );
  const canUseContextProject = isSameActiveThread && context?.scope !== "inbox" && context?.scope !== "all";
  const contextProjectKey = normalizeProjectValue(context?.projectKey);
  const contextProjectName = normalizeProjectValue(context?.projectName);

  const payloadProjectKey =
    normalizeProjectValue(subject?.project_key)
    || normalizeProjectValue(subject?.project)
    || normalizeProjectValue(approval?.project_key)
    || normalizeProjectValue(approval?.project)
    || normalizeProjectValue(question.project_key)
    || normalizeProjectValue(question.project)
    || null;

  const payloadProjectName =
    normalizeProjectValue(subject?.project_name)
    || normalizeProjectValue(subject?.project_title)
    || normalizeProjectValue(approval?.project_name)
    || normalizeProjectValue(approval?.project_title)
    || normalizeProjectValue(question.project_name)
    || normalizeProjectValue(question.project_title)
    || null;

  const metaProjectKey = normalizeProjectValue(threadProjMeta?.projectKey);
  const metaProjectName = normalizeProjectValue(threadProjMeta?.projectName);

  const resolvedProjectKey =
    payloadProjectKey
    || metaProjectKey
    || (canUseContextProject ? contextProjectKey : null)
    || null;

  const canUseMetaProjectName = !payloadProjectKey || Boolean(metaProjectKey && payloadProjectKey === metaProjectKey);
  const resolvedProjectName =
    payloadProjectName
    || (canUseMetaProjectName ? metaProjectName : null)
    || (canUseContextProject && (!resolvedProjectKey || resolvedProjectKey === contextProjectKey) ? contextProjectName : null)
    || null;

  const projectDisplayLabel = resolvedProjectName && resolvedProjectName !== resolvedProjectKey
    ? resolvedProjectName
    : (formatShortProject(resolvedProjectKey) ?? resolvedProjectName);

  const projectMeta = (resolvedProjectKey || resolvedProjectName) && projectDisplayLabel
    ? {
      projectKey: resolvedProjectKey,
      projectName: resolvedProjectName,
      displayLabel: projectDisplayLabel,
    }
    : null;

  const parsedLineage = [];
  const seenLineageIdxByKey = new Map();
  rawLineageEntries.forEach((entry, idx) => {
    let rawId = null;
    let explicitTitle = null;
    let explicitHref = null;
    if (typeof entry === "string") {
      rawId = entry.trim() || null;
    } else if (entry && typeof entry === "object") {
      rawId = (typeof entry.id === "string" && entry.id.trim())
        || (typeof entry.thread_id === "string" && entry.thread_id.trim())
        || (typeof entry.thread_key === "string" && entry.thread_key.trim())
        || (typeof entry.chat_key === "string" && entry.chat_key.trim())
        || null;
      explicitTitle = [entry.title, entry.thread_title, entry.label]
        .find((v) => typeof v === "string" && v.trim() && !isOpaqueThreadId(v))
        ?.trim() ?? null;
      explicitHref = [entry.link, entry.thread_link, entry.href, entry.url]
        .find((v) => typeof v === "string" && v.trim())
        ?.trim() ?? null;
    }
    const mappedLink = rawId ? resolveLineageLookupValue(lineageLinksMap, rawId, idx) : null;
    const rawSafeHref = sanitizeApprovalLinkUrl(explicitHref ?? mappedLink);
    const isThreadScopedHref = Boolean(
      rawSafeHref && (rawSafeHref.toLowerCase().startsWith("t3-thread://") || parseScopedThreadId(rawSafeHref)),
    );
    const rawHrefIdentity = isThreadScopedHref ? parseThreadRefIdentity(rawSafeHref) : null;
    const rawIdParsed = rawId ? parseThreadRefIdentity(rawId) : null;
    const entryExplicitEnvIdFromEntry = rawIdParsed?.envId
      ?? (entry && typeof entry === "object"
        ? [entry.environment_id, entry.environmentId]
          .find((v) => typeof v === "string" && v.trim())
          ?.trim() ?? null
        : null)
      ?? approvalExplicitEnvId;
    const isLineageHrefEnvConflict = Boolean(
      entryExplicitEnvIdFromEntry && rawHrefIdentity?.envId && rawHrefIdentity.envId !== entryExplicitEnvIdFromEntry,
    );
    const isV2Href = Boolean(rawSafeHref && parseV2ThreadLinkIdentity(rawSafeHref));
    const isLineageHrefIdConflict = Boolean(
      isThreadScopedHref
      && rawIdParsed?.threadId
      && rawHrefIdentity?.threadId
      && rawHrefIdentity.threadId !== rawIdParsed.threadId
      && (rawIdParsed.envId || explicitHref || !isV2Href),
    );
    const safeHref = (isLineageHrefEnvConflict || isLineageHrefIdConflict) ? null : rawSafeHref;
    if (!rawId && safeHref) {
      const hrefIdentity = parseV2ThreadLinkIdentity(safeHref);
      if (hrefIdentity?.threadId) {
        rawId = hrefIdentity.envId
          ? `${hrefIdentity.envId}:${hrefIdentity.threadId}`
          : hrefIdentity.threadId;
      }
    }
    if (!rawId && !explicitTitle && !safeHref) return;
    const entryExplicitEnvId = entryExplicitEnvIdFromEntry
      ?? parseThreadRefIdentity(safeHref)?.envId
      ?? null;
    const mappedTitle = rawId ? resolveLineageLookupValue(lineageTitlesMap, rawId, idx) : null;
    const safeMappedTitle = mappedTitle && !isOpaqueThreadId(mappedTitle) ? mappedTitle : null;
    const title = explicitTitle ?? safeMappedTitle ?? lookupThreadTitleInMap(
      rawId,
      threadTitles,
      context,
      { envId: entryExplicitEnvId },
    );
    const target = normalizeThreadNavigationTarget(rawId, safeHref, { fallbackEnvId: entryExplicitEnvId });
    const rawIdDedupeKey = lineageDedupeKey(rawId);
    const idDedupeKey = rawIdDedupeKey && target?.environmentId && !parseThreadRefIdentity(rawId)?.envId
      ? `${target.environmentId}:${rawIdDedupeKey}`
      : rawIdDedupeKey;
    const dedupeKey = idDedupeKey
      ? `id:${idDedupeKey}`
      : (safeHref ? `title:${explicitTitle ?? ""}\0href:${safeHref}` : `title:${explicitTitle ?? ""}`);
    const existingIdx = seenLineageIdxByKey.get(dedupeKey);
    const nextItem = {
      rawId,
      label: title ?? formatFallbackThreadLabel(rawId) ?? "Thread",
      isFallback: !title && Boolean(rawId),
      href: safeHref,
      target,
    };

    if (existingIdx !== undefined) {
      const prev = parsedLineage[existingIdx];
      const prevHref = prev?.href ?? null;
      const nextHref = nextItem?.href ?? null;
      if (idDedupeKey && prevHref && nextHref && prevHref !== nextHref) {
        parsedLineage.push(nextItem);
        return;
      }
      const prevHasScope = Boolean(prev?.target?.environmentId);
      const nextHasScope = Boolean(nextItem?.target?.environmentId);
      if ((!prevHasScope && nextHasScope) || (prev?.isFallback && !nextItem.isFallback) || (!prevHref && nextHref)) {
        parsedLineage[existingIdx] = nextItem;
      }
      return;
    }
    seenLineageIdxByKey.set(dedupeKey, parsedLineage.length);
    parsedLineage.push(nextItem);
  });

  const leafIdentity = rawThreadId ? parseThreadRefIdentity(rawThreadId) : null;
  const leafEnvId = threadEntry?.target?.environmentId ?? approvalExplicitEnvId ?? leafIdentity?.envId ?? null;
  const isSameLeafItem = (item) => {
    if (!rawThreadId || !item?.rawId) return false;
    const itemIdentity = parseThreadRefIdentity(item.rawId);
    if (!leafIdentity || !itemIdentity || itemIdentity.threadId !== leafIdentity.threadId) return false;
    const itemEnvId = item?.target?.environmentId ?? itemIdentity.envId ?? null;
    if (leafEnvId && itemEnvId && leafEnvId !== itemEnvId) return false;
    if (safeThreadHref && item.href && safeThreadHref !== item.href) {
      const leafHrefId = parseThreadRefIdentity(safeThreadHref);
      const itemHrefId = parseThreadRefIdentity(item.href);
      if (leafHrefId?.envId && itemHrefId?.envId && leafHrefId.envId !== itemHrefId.envId) return false;
    }
    return true;
  };

  // Broker payloads (agent-resource) emit [leaf, ..., root]; flip to Root -> Parent -> Requesting Thread
  // when leaf is first, or when brokerOrder is set and neither endpoint matches rawThreadId.
  const firstLineageIsLeaf = parsedLineage.length > 1 && rawThreadId && isSameLeafItem(parsedLineage[0]);
  const lastLineageIsLeaf = parsedLineage.length > 1 && rawThreadId && isSameLeafItem(parsedLineage[parsedLineage.length - 1]);
  const orderedLineage = (firstLineageIsLeaf && !lastLineageIsLeaf)
    || (parsedLineage.length > 1 && lineageIsBrokerOrder && !firstLineageIsLeaf && !lastLineageIsLeaf)
    ? [...parsedLineage].reverse()
    : parsedLineage;

  // If the primary Thread row fell back to a short ID, inherit any real title from the matching leaf lineage entry.
  if (threadEntry?.isFallback && rawThreadId) {
    const matchedLeaf = orderedLineage.find((item) => isSameLeafItem(item) && !item.isFallback && item.label);
    if (matchedLeaf) {
      threadEntry.label = matchedLeaf.label;
      threadEntry.isFallback = false;
    }
  }

  // Omit duplicate leaf entry when the primary Thread row already displays it (respecting distinct environments).
  let filteredLineage = rawThreadId
    ? orderedLineage.filter((item) => !isSameLeafItem(item))
    : orderedLineage;

  // Source 3 fallback & partial lineage parent walk: walk parent threads via
  // context.threadLookup / context.threadShells using the shared resolveApprovalThreadLineage helper.
  const threadLookup = context?.threadLookup ?? context?.threadShells ?? null;
  if (filteredLineage.length === 0 && threadLookup) {
    const walked = resolveApprovalThreadLineage(question, threadLookup);
    if (walked.length > 0) {
      const walkedLeaf = walked[walked.length - 1];
      if (threadEntry?.isFallback && walkedLeaf?.title && !isOpaqueThreadId(walkedLeaf.title)) {
        threadEntry.label = walkedLeaf.title;
        threadEntry.isFallback = false;
      }
      const walkedMapped = walked.map((node) => ({
        rawId: node.id,
        label: node.title,
        isFallback: isOpaqueThreadId(node.title),
        href: node.link,
        target: normalizeThreadNavigationTarget(node.id, node.link, { fallbackEnvId: node.environmentId }),
      }));
      filteredLineage = rawThreadId
        ? walkedMapped.filter((item) => !isSameLeafItem(item))
        : walkedMapped;
    }
  } else if (filteredLineage.length > 0 && threadLookup) {
    const topNode = filteredLineage[0];
    if (topNode?.rawId) {
      const walkedFromTop = resolveApprovalThreadLineage(
        {
          thread_key: topNode.rawId,
          environment_id: topNode.target?.environmentId ?? approvalExplicitEnvId ?? null,
        },
        threadLookup,
      );
      const walkedTop = walkedFromTop[walkedFromTop.length - 1];
      if (topNode.isFallback && walkedTop?.title && !isOpaqueThreadId(walkedTop.title)) {
        topNode.label = walkedTop.title;
        topNode.isFallback = false;
        if (!topNode.href && walkedTop.link) {
          topNode.href = walkedTop.link;
          topNode.target = normalizeThreadNavigationTarget(topNode.rawId, walkedTop.link, { fallbackEnvId: walkedTop.environmentId });
        }
      }
      if (walkedFromTop.length > 1) {
        const existingScoped = new Set();
        const existingScopedBares = new Set();
        const existingUnscoped = new Set();
        const recordExisting = (rawId, envId = null) => {
          const id = parseThreadRefIdentity(rawId);
          if (!id?.threadId) return;
          const effEnv = id.envId ?? envId ?? null;
          if (effEnv) {
            existingScoped.add(`${effEnv}:${id.threadId}`);
            existingScopedBares.add(id.threadId);
          } else {
            existingUnscoped.add(id.threadId);
          }
        };
        const isExisting = (rawId, envId = null) => {
          const id = parseThreadRefIdentity(rawId);
          if (!id?.threadId) return false;
          const effEnv = id.envId ?? envId ?? null;
          if (effEnv) {
            return existingScoped.has(`${effEnv}:${id.threadId}`) || existingUnscoped.has(id.threadId);
          }
          return existingUnscoped.has(id.threadId) || existingScopedBares.has(id.threadId);
        };
        for (const item of filteredLineage) {
          recordExisting(item.rawId, item.target?.environmentId ?? null);
        }
        const extraAncestors = [];
        for (const node of walkedFromTop) {
          if (isExisting(node.id, node.environmentId)) continue;
          const mapped = {
            rawId: node.id,
            label: node.title,
            isFallback: isOpaqueThreadId(node.title),
            href: node.link,
            target: normalizeThreadNavigationTarget(node.id, node.link, { fallbackEnvId: node.environmentId }),
          };
          if (rawThreadId && isSameLeafItem(mapped)) continue;
          extraAncestors.push(mapped);
          recordExisting(node.id, node.environmentId);
        }
        if (extraAncestors.length > 0) {
          filteredLineage = [...extraAncestors, ...filteredLineage];
        }
      }
    }
  }

  // Keep max lineage depth consistent with Android (16 nodes including the primary Thread row).
  const maxAncestorNodes = threadEntry ? 15 : 16;
  if (filteredLineage.length > maxAncestorNodes) {
    filteredLineage = filteredLineage.slice(filteredLineage.length - maxAncestorNodes);
  }

  const technicalDetails = extractTechnicalApprovalDetails(approval, question);
  return {
    project: projectMeta,
    thread: threadEntry,
    lineage: filteredLineage,
    technicalDetails,
  };
}

export function stripRedundantThreadLineageLines(text, options = null) {
  if (typeof text !== "string" || !text) return text;
  const hasStructuredAncestors = options ? Boolean(options.hasStructuredAncestors) : true;
  const lines = text.split(/\r?\n/);
  const kept = lines.filter((line) => {
    const match = line.match(/^\s*(?:[-*]\s+)?(?:\*\*)?thread\s+lineage(?:\*\*)?\s*:\s*(.*)$/i);
    if (!match) return true;
    if (hasStructuredAncestors) return false;
    const value = (match[1] ?? "").trim();
    const isMultiHop = /\s(?:>|→|›|»|\/)\s|->/.test(value);
    return isMultiHop;
  });
  if (kept.length === lines.length) return text;
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function extractApprovalDetails(approval, askedBy = null) {
  if (!approval || typeof approval !== "object") return EMPTY_LIST;
  const rows = [];
  const seenPairs = new Set();
  const seenLabels = new Set();
  const pushRow = (label, value, { disambiguatePrefix = null } = {}) => {
    const cleanLabel = typeof label === "string" ? label.trim() : "";
    const formatted = formatApprovalFieldValue(value);
    if (!cleanLabel || !formatted) return;
    const baseLabelKey = cleanLabel.toLowerCase();
    const basePairKey = `${baseLabelKey}\0${formatted}`;
    if (seenPairs.has(basePairKey)) return;
    let finalLabel = cleanLabel;
    if (
      disambiguatePrefix &&
      seenLabels.has(baseLabelKey) &&
      !baseLabelKey.startsWith(`${disambiguatePrefix.toLowerCase()} `)
    ) {
      finalLabel = `${disambiguatePrefix} ${baseLabelKey}`;
    }
    const finalLabelKey = finalLabel.toLowerCase();
    const finalPairKey = `${finalLabelKey}\0${formatted}`;
    if (seenPairs.has(finalPairKey)) return;
    seenPairs.add(finalPairKey);
    seenLabels.add(finalLabelKey);
    rows.push({ label: finalLabel, value: formatted });
  };
  const cleanAskedBy = typeof askedBy === "string" && askedBy.trim() && !isOpaqueThreadId(askedBy)
    ? askedBy.trim()
    : null;
  if (cleanAskedBy) {
    pushRow("Asked by", cleanAskedBy);
  }
  const subjectObj = approval.subject && typeof approval.subject === "object" ? approval.subject : null;
  const requesterProject =
    normalizeProjectValue(subjectObj?.project_key)
    || normalizeProjectValue(subjectObj?.project)
    || normalizeProjectValue(approval.project_key)
    || normalizeProjectValue(approval.project)
    || null;
  for (const row of summariseApprovalSubject(approval.subject)) {
    pushRow(row.label, row.value);
  }
  for (const row of summariseApprovalTarget(approval.target, { requesterProject })) {
    pushRow(row.label, row.value, { disambiguatePrefix: "Target" });
  }
  if (!seenLabels.has("target project")) {
    const fallbackTargetProject =
      extractTargetProjectValue(subjectObj, { explicitOnly: true })
      || extractTargetProjectValue(approval, { explicitOnly: true })
      || extractTargetProjectValue(approval.resource)
      || null;
    if (
      fallbackTargetProject
      && (!requesterProject || fallbackTargetProject.toLowerCase() !== requesterProject.toLowerCase())
    ) {
      pushRow("Target project", fallbackTargetProject);
    }
  }
  const resourceSources = [
    approval.target && typeof approval.target === "object" ? approval.target : null,
    approval.target?.resource && typeof approval.target.resource === "object" && !Array.isArray(approval.target.resource)
      ? approval.target.resource
      : null,
    approval.subject && typeof approval.subject === "object" ? approval.subject : null,
    approval.subject?.resource && typeof approval.subject.resource === "object" && !Array.isArray(approval.subject.resource)
      ? approval.subject.resource
      : null,
    approval.resource && typeof approval.resource === "object" && !Array.isArray(approval.resource)
      ? approval.resource
      : null,
    approval,
  ].filter(Boolean);
  const representedResourceValues = new Map();
  const toResourceToken = (rawValue) => {
    const num = parseNumericField(rawValue);
    if (num !== null) return `num:${num}`;
    const formatted = formatApprovalFieldValue(rawValue);
    return formatted ? `str:${formatted}` : null;
  };
  const recordRepresentedResource = (label, rawValue) => {
    if (!label || rawValue == null) return;
    const token = toResourceToken(rawValue);
    if (!token) return;
    const key = label.toLowerCase();
    let set = representedResourceValues.get(key);
    if (!set) {
      set = new Set();
      representedResourceValues.set(key, set);
    }
    set.add(token);
  };
  const hasRepresentedResource = (label, rawValue) => {
    if (!label || rawValue == null) return false;
    const token = toResourceToken(rawValue);
    if (!token) return false;
    return Boolean(representedResourceValues.get(label.toLowerCase())?.has(token));
  };
  const formatSpecSubLabel = (prefix, label) => (
    /^[A-Z0-9]+$/.test(label) ? `${prefix} ${label}` : `${prefix} ${label.toLowerCase()}`
  );
  const areSameResourceValues = (aRaw, bRaw, aFmt, bFmt) => {
    if (aRaw === null || bRaw === null) return false;
    const aNum = parseNumericField(aRaw);
    const bNum = parseNumericField(bRaw);
    if (aNum !== null && bNum !== null) return aNum === bNum;
    return Boolean(aFmt && bFmt && aFmt === bFmt);
  };
  for (const spec of APPROVAL_PAIRED_RESOURCE_SPECS) {
    const currentRaw = pickFirstResourceValue(resourceSources, spec.currentKeys);
    const requestedRaw = pickFirstResourceValue(resourceSources, spec.requestedKeys);
    const singleRaw = pickFirstResourceValue(resourceSources, spec.singleKeys);
    const targetRaw = requestedRaw !== null ? requestedRaw : singleRaw;
    const currentFmt = currentRaw !== null ? spec.format(currentRaw) : null;
    const requestedFmt = requestedRaw !== null ? spec.format(requestedRaw) : null;
    const singleFmt = singleRaw !== null ? spec.format(singleRaw) : null;
    const targetFmt = targetRaw !== null ? spec.format(targetRaw) : null;
    const hasDistinctSingleAndRequested = Boolean(
      requestedFmt
      && singleFmt
      && !areSameResourceValues(requestedRaw, singleRaw, requestedFmt, singleFmt),
    );
    if (currentFmt && targetFmt) {
      if (requestedRaw !== null || !areSameResourceValues(currentRaw, targetRaw, currentFmt, targetFmt)) {
        pushRow(spec.label, `${currentFmt} -> ${targetFmt}`);
        recordRepresentedResource(spec.label, targetRaw);
        if (hasDistinctSingleAndRequested && !areSameResourceValues(currentRaw, singleRaw, currentFmt, singleFmt)) {
          pushRow(formatSpecSubLabel("Target", spec.label), singleFmt);
          recordRepresentedResource(spec.label, singleRaw);
        }
      } else {
        pushRow(formatSpecSubLabel("Current", spec.label), currentFmt);
        recordRepresentedResource(spec.label, currentRaw);
      }
    } else if (hasDistinctSingleAndRequested) {
      pushRow(spec.label, singleFmt);
      recordRepresentedResource(spec.label, singleRaw);
      pushRow(formatSpecSubLabel("Requested", spec.label), requestedFmt);
      recordRepresentedResource(spec.label, requestedRaw);
    } else if (targetFmt) {
      pushRow(spec.label, targetFmt);
      recordRepresentedResource(spec.label, targetRaw);
    } else if (currentFmt) {
      pushRow(formatSpecSubLabel("Current", spec.label), currentFmt);
    }
  }
  if (Array.isArray(approval.controls)) {
    for (const control of approval.controls) {
      if (control?.type === "memory_slider" && control.requested_bytes != null) {
        const memLabel = formatBytes(control.requested_bytes);
        if (memLabel && !hasRepresentedResource("Memory", control.requested_bytes)) {
          pushRow(seenLabels.has("memory") ? "Requested memory" : "Memory", memLabel);
          recordRepresentedResource("Memory", control.requested_bytes);
        }
      } else if (control?.type === "cpu_slider" && control.requested_milli != null) {
        const cpuLabel = formatCpuLabel(control.requested_milli);
        if (cpuLabel && !hasRepresentedResource("CPU", control.requested_milli)) {
          pushRow(seenLabels.has("cpu") ? "Requested CPU" : "CPU", cpuLabel);
          recordRepresentedResource("CPU", control.requested_milli);
        }
      }
    }
  }
  return rows;
}

const DEFAULT_HOST_DECISION_META = Object.freeze({
  cancel: { label: "Cancel", busyLabel: "Cancelling...", variant: "danger", order: 0 },
  decline: { label: "Deny", busyLabel: "Denying...", variant: "danger", order: 1 },
  acceptForSession: { label: "Always allow", busyLabel: "Allowing...", variant: "secondary", order: 2 },
  acceptAlways: { label: "Always allow (global)", busyLabel: "Allowing...", variant: "secondary", order: 3 },
  accept: { label: "Approve", busyLabel: "Approving...", variant: "primary", order: 4 },
});

function resolveHostApprovalActions(item) {
  const fromOptions = Array.isArray(item?.options) && item.options.length > 0
    ? item.options
      .filter((opt) => opt && typeof opt.decision === "string" && opt.decision.trim())
      .map((opt) => {
        const decision = opt.decision.trim();
        const meta = DEFAULT_HOST_DECISION_META[decision] ?? {
          label: decision,
          busyLabel: "Submitting...",
          variant: "secondary",
          order: 9,
        };
        const label = typeof opt.label === "string" && opt.label.trim() ? opt.label.trim() : meta.label;
        const scope = typeof opt.scope === "string" && opt.scope.trim() ? opt.scope.trim() : null;
        const warning = typeof opt.warning === "string" && opt.warning.trim() ? opt.warning.trim() : null;
        return { decision, label, busyLabel: meta.busyLabel, variant: meta.variant, order: meta.order, scope, warning };
      })
    : [];

  if (fromOptions.length > 0) {
    return fromOptions.sort((a, b) => a.order - b.order);
  }

  const rawDecisions = Array.isArray(item?.decisions) && item.decisions.length > 0
    ? item.decisions
    : ["decline", ...(item?.allowSession ? ["acceptForSession"] : []), "accept"];

  const seen = new Set();
  const resolved = [];
  for (const raw of rawDecisions) {
    if (typeof raw !== "string") continue;
    const decision = raw.trim();
    if (!decision || seen.has(decision)) continue;
    seen.add(decision);
    const meta = DEFAULT_HOST_DECISION_META[decision] ?? {
      label: decision,
      busyLabel: "Submitting...",
      variant: "secondary",
      order: 9,
    };
    resolved.push({
      decision,
      label: meta.label,
      busyLabel: meta.busyLabel,
      variant: meta.variant,
      order: meta.order,
      scope: null,
      warning: null,
    });
  }
  return resolved.sort((a, b) => a.order - b.order);
}

function formatHostApprovalKindTitle(requestKind) {
  const labels = {
    command: "Command approval",
    "file-change": "File change approval",
    "file-read": "File read approval",
    permission: "Permission approval",
    "mcp-elicitation": "App approval",
  };
  return labels[requestKind] ?? "Host approval";
}

const APPROVAL_ACTION_LABELS = Object.freeze({
  pod_raise: "Pod raise",
  host_raise: "Host raise",
  ssh_lease: "SSH lease",
  ssh_approval: "SSH approval",
  host_ssh: "Host SSH",
  host_ssh_approval: "Host SSH approval",
  access_grant: "Access grant",
  access_approval: "Access approval",
  secret_request: "Secret request",
});

const GRANT_SCOPE_LABELS = Object.freeze({
  one_shot: "One-shot",
  same_thread: "Same thread",
  thread_tree: "This thread & children",
});

export function formatActionBadge(action) {
  if (typeof action !== "string" || !action.trim()) return "Approval";
  const key = action.trim();
  if (Object.hasOwn(APPROVAL_ACTION_LABELS, key)) return APPROVAL_ACTION_LABELS[key];
  const cleaned = key.replace(/[._-]+/g, " ");
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export const STORAGE_KEY_UI_LOCALE = "t3-infinity:locale";
export const UI_LOCALE_CHANGE_EVENT = "t3-infinity:locale-change";

export function readPersistedUiLocale({ storage, windowObj, documentObj } = {}) {
  let raw = null;
  try {
    const win = windowObj !== undefined ? windowObj : (typeof window !== "undefined" ? window : null);
    const store = storage !== undefined
      ? storage
      : (win?.localStorage ?? (typeof globalThis !== "undefined" ? globalThis.localStorage : null));
    if (store && typeof store.getItem === "function") {
      const stored = store.getItem(STORAGE_KEY_UI_LOCALE);
      if (typeof stored === "string" && stored.trim()) raw = stored;
    }
  } catch {
    // Ignore restricted localStorage access.
  }
  if (!raw) {
    try {
      const win = windowObj !== undefined ? windowObj : (typeof window !== "undefined" ? window : null);
      const winLocale = win?.__t3InfinityLocale ?? (typeof globalThis !== "undefined" ? globalThis.__t3InfinityLocale : null);
      if (typeof winLocale === "string" && winLocale.trim()) raw = winLocale;
    } catch {
      // Ignore inaccessible global locale.
    }
  }
  if (!raw) {
    try {
      const doc = documentObj !== undefined ? documentObj : (typeof document !== "undefined" ? document : null);
      const docLang = doc?.documentElement?.lang;
      if (typeof docLang === "string" && docLang.trim()) raw = docLang;
    } catch {
      // Ignore inaccessible document lang.
    }
  }
  return resolveGrantScopeLocale(raw ?? "en-GB");
}

export function formatGrantScope(scope) {
  if (typeof scope !== "string" || !scope.trim()) return null;
  const key = scope.trim();
  if (Object.hasOwn(GRANT_SCOPE_LABELS, key)) return GRANT_SCOPE_LABELS[key];
  const cleaned = key.replace(/[._-]+/g, " ");
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function getApprovalExpiryValue(item) {
  if (!item || typeof item !== "object") return null;
  return item.approval?.expires_at ?? item.approval?.expiry ?? item.expires_at ?? item.expiresAt ?? item.expiry ?? null;
}

export function parseApprovalExpiryMs(expiresAt) {
  if (expiresAt === null || expiresAt === undefined || expiresAt === "") return NaN;
  return typeof expiresAt === "number" ? expiresAt : Date.parse(String(expiresAt));
}

export function isApprovalExpired(item, nowMs = Date.now()) {
  if (!item || typeof item !== "object") return false;
  if (String(item.status ?? "").toLowerCase() === "expired") return true;
  const expiresAt = getApprovalExpiryValue(item);
  if (expiresAt === null || expiresAt === undefined || expiresAt === "") return false;
  return formatExpiryCountdown(expiresAt, nowMs).expired;
}

export function formatExpiryCountdown(expiresAt, nowMs = Date.now()) {
  if (expiresAt === null || expiresAt === undefined || expiresAt === "") {
    return { label: "No expiry", expired: false, urgent: false, remainingMs: null };
  }
  const expiresMs = parseApprovalExpiryMs(expiresAt);
  if (!Number.isFinite(expiresMs)) {
    return { label: "No expiry", expired: false, urgent: false, remainingMs: null };
  }
  const remainingMs = expiresMs - nowMs;
  if (remainingMs <= 0) {
    return { label: "Expired", expired: true, urgent: false, remainingMs: 0 };
  }
  const totalSecs = Math.ceil(remainingMs / 1000);
  const urgent = remainingMs <= 120_000;
  if (totalSecs < 60) {
    return { label: `Expires in ${totalSecs}s`, expired: false, urgent, remainingMs };
  }
  if (totalSecs < 3600) {
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return {
      label: secs > 0 ? `Expires in ${mins}m ${secs}s` : `Expires in ${mins}m`,
      expired: false,
      urgent,
      remainingMs,
    };
  }
  const hours = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  return {
    label: mins > 0 ? `Expires in ${hours}h ${mins}m` : `Expires in ${hours}h`,
    expired: false,
    urgent: false,
    remainingMs,
  };
}

function buildPlanSegments(doneCount, totalCount, progressFallback) {
  if (totalCount > 0) {
    const segCount = Math.max(1, Math.min(8, totalCount));
    const doneSegs = totalCount <= 8 ? doneCount : Math.round((doneCount / totalCount) * segCount);
    return Array.from({ length: segCount }, (_, idx) => idx < doneSegs);
  }
  const pct = typeof progressFallback === "number" && Number.isFinite(progressFallback)
    ? Math.max(0, Math.min(100, progressFallback))
    : 0;
  const doneSegs = Math.max(0, Math.min(4, Math.round((pct / 100) * 4)));
  return Array.from({ length: 4 }, (_, idx) => idx < doneSegs);
}

function waitingBarsForProgress(progress) {
  const total = 6;
  const pct = typeof progress === "number" && Number.isFinite(progress)
    ? Math.max(0, Math.min(100, progress))
    : 0;
  const onCount = Math.round((pct / 100) * total);
  return Array.from({ length: total }, (_, idx) => idx < onCount);
}

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_DAY = 86_400;
const SECONDS_PER_WEEK = 604_800;
const SECONDS_PER_MONTH = 2_592_000;
const SECONDS_PER_YEAR = 31_536_000;

export function formatElapsedClock(startedAt, nowMs = Date.now()) {
  if (!startedAt) return null;
  const ms = typeof startedAt === "number" ? startedAt : Date.parse(String(startedAt));
  if (!Number.isFinite(ms)) return null;
  const spanMs = Math.max(0, nowMs - ms);
  const totalSeconds = Math.floor(spanMs / 1000);
  if (totalSeconds < SECONDS_PER_MINUTE) {
    return `${totalSeconds}s`;
  }
  if (totalSeconds < SECONDS_PER_HOUR) {
    const minutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE);
    const seconds = totalSeconds % SECONDS_PER_MINUTE;
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  if (totalSeconds < SECONDS_PER_DAY) {
    const hours = Math.floor(totalSeconds / SECONDS_PER_HOUR);
    const minutes = Math.floor((totalSeconds % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE);
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  if (totalSeconds < SECONDS_PER_WEEK) {
    const days = Math.floor(totalSeconds / SECONDS_PER_DAY);
    const hours = Math.floor((totalSeconds % SECONDS_PER_DAY) / SECONDS_PER_HOUR);
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (totalSeconds < SECONDS_PER_MONTH) {
    const weeks = Math.floor(totalSeconds / SECONDS_PER_WEEK);
    const days = Math.floor((totalSeconds % SECONDS_PER_WEEK) / SECONDS_PER_DAY);
    return days > 0 ? `${weeks}w ${days}d` : `${weeks}w`;
  }
  if (totalSeconds < SECONDS_PER_YEAR) {
    const rawMonths = Math.floor(totalSeconds / SECONDS_PER_MONTH);
    if (rawMonths >= 12) return "11mo 4w";
    const weeks = Math.floor((totalSeconds % SECONDS_PER_MONTH) / SECONDS_PER_WEEK);
    return weeks > 0 ? `${rawMonths}mo ${weeks}w` : `${rawMonths}mo`;
  }
  const years = Math.floor(totalSeconds / SECONDS_PER_YEAR);
  const months = Math.min(11, Math.floor((totalSeconds % SECONDS_PER_YEAR) / SECONDS_PER_MONTH));
  return months > 0 ? `${years}y ${months}mo` : `${years}y`;
}

function shallowEqualArray(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const clientCache = new Map();

export function getSharedMomentoApiClient(origin, options = {}) {
  const key = String(origin ?? "").trim();
  if (!key) return null;
  if (!clientCache.has(key)) {
    clientCache.set(key, createMomentoApiClient({ origin: key, ...options }));
  }
  return clientCache.get(key);
}

export function clearSharedMomentoApiClients() {
  clientCache.clear();
}

export const GLOBAL_PILL_STORE_STALE_MS = 15_000;
export const GLOBAL_PILL_STORE_MAX_ENTRIES = 200;
const GLOBAL_PILL_INBOX_KEY = "inbox";

export function makeGlobalPillStoreKey({
  scope = "thread",
  chatKey = null,
  threadId = null,
  environmentId = null,
  projectKey = null,
  projectName = null,
  projectId = null,
  workspaceRoot = null,
  workspacePath = null,
  projectCwd = null,
  cwd = null,
} = {}) {
  const cleanScope = typeof scope === "string" && scope.trim() ? scope.trim() : "thread";
  if (cleanScope === "inbox") return GLOBAL_PILL_INBOX_KEY;
  const cleanChat = typeof chatKey === "string" && chatKey.trim() ? chatKey.trim() : null;
  if (cleanChat) return `thread:${cleanChat}`;
  const cleanEnv = typeof environmentId === "string" && environmentId.trim() ? environmentId.trim() : null;
  const cleanThread = typeof threadId === "string" && threadId.trim() ? threadId.trim() : null;
  if (cleanThread) return cleanEnv ? `thread:${cleanEnv}:${cleanThread}` : `thread:${cleanThread}`;
  const cleanProject = typeof projectKey === "string" && projectKey.trim() ? projectKey.trim().toLowerCase() : null;
  const extraParts = [
    typeof projectId === "string" ? projectId.trim() : "",
    typeof projectName === "string" ? projectName.trim().toLowerCase() : "",
    typeof workspaceRoot === "string" ? workspaceRoot.trim() : "",
    typeof workspacePath === "string" ? workspacePath.trim() : "",
    typeof projectCwd === "string" ? projectCwd.trim() : "",
    typeof cwd === "string" ? cwd.trim() : "",
  ];
  if (cleanProject && !extraParts.some(Boolean)) {
    return `project:${cleanProject}`;
  }
  if (cleanProject || extraParts.some(Boolean)) {
    return `project:${[cleanProject ?? "", ...extraParts].join("\0")}`;
  }
  return GLOBAL_PILL_INBOX_KEY;
}

function computePillStoreCounts(rawQuestions, feedState) {
  let questions = 0;
  let approvals = 0;
  if (Array.isArray(rawQuestions)) {
    for (const q of rawQuestions) {
      if (!q || (q.status && q.status !== "open")) continue;
      if (isApprovalQuestion(q)) approvals += 1;
      else questions += 1;
    }
  }
  const activeTasks = Array.isArray(feedState?.activeTasks) ? feedState.activeTasks : EMPTY_LIST;
  const waitingTasks = Array.isArray(feedState?.waitingTasks) ? feedState.waitingTasks : EMPTY_LIST;
  let readyForTest = 0;
  for (const t of waitingTasks) {
    if (t && String(t.status ?? "").toLowerCase() === "ready_for_test") readyForTest += 1;
  }
  return Object.freeze({
    questions,
    approvals,
    readyForTest,
    running: activeTasks.length,
    waiting: waitingTasks.length,
  });
}

function computeHasCachedItems(rawQuestions, feedState, rawIssues) {
  if (Array.isArray(rawQuestions) && rawQuestions.some((q) => q && (!q.status || q.status === "open"))) {
    return true;
  }
  if (
    (Array.isArray(feedState?.activeTasks) && feedState.activeTasks.length > 0)
    || (Array.isArray(feedState?.waitingTasks) && feedState.waitingTasks.length > 0)
  ) {
    return true;
  }
  if (Array.isArray(rawIssues) && rawIssues.length > 0) return true;
  return false;
}

function normaliseStoreProjectKey(projectKey) {
  return typeof projectKey === "string" && projectKey.trim()
    ? projectKey.trim().toLowerCase()
    : null;
}

function hasStoreProjectMismatch(storedProjectKey, targetProjectKey) {
  const a = normaliseStoreProjectKey(storedProjectKey);
  const b = normaliseStoreProjectKey(targetProjectKey);
  return Boolean(a && b && a !== b);
}

export function createGlobalPillStateStore({
  staleMs = GLOBAL_PILL_STORE_STALE_MS,
  maxEntries = GLOBAL_PILL_STORE_MAX_ENTRIES,
} = {}) {
  const entries = new Map();
  const listeners = new Set();
  const settledQuestionIds = new Map();
  const entryCap = Number.isFinite(maxEntries) && maxEntries > 0 ? Math.floor(maxEntries) : GLOBAL_PILL_STORE_MAX_ENTRIES;
  let version = 0;

  function pruneExpiredSettled(nowMs = Date.now()) {
    if (settledQuestionIds.size === 0) return;
    for (const [id, settledAt] of settledQuestionIds.entries()) {
      if (nowMs - settledAt > SETTLED_QUESTION_TTL_MS) {
        settledQuestionIds.delete(id);
      }
    }
  }

  function recordSettledId(questionId, nowMs = Date.now()) {
    if (typeof questionId !== "string" || !questionId) return;
    pruneExpiredSettled(nowMs);
    settledQuestionIds.delete(questionId);
    settledQuestionIds.set(questionId, nowMs);
    while (settledQuestionIds.size > MAX_SETTLED_QUESTION_IDS) {
      const oldestKey = settledQuestionIds.keys().next().value;
      if (oldestKey === undefined) break;
      settledQuestionIds.delete(oldestKey);
    }
  }

  function touchLru(key, entry) {
    entries.delete(key);
    entries.set(key, entry);
  }

  function evictOverflow() {
    while (entries.size > entryCap) {
      let evicted = false;
      for (const candidateKey of entries.keys()) {
        if (candidateKey === GLOBAL_PILL_INBOX_KEY && entries.size > 1) continue;
        entries.delete(candidateKey);
        evicted = true;
        break;
      }
      if (!evicted) break;
    }
  }

  function notify() {
    version += 1;
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // Keep other subscribers running.
      }
    }
  }

  function makeBaseEntry(key, meta = {}) {
    const scope = meta.scope ?? (key === GLOBAL_PILL_INBOX_KEY ? "inbox" : (key.startsWith("project:") ? "project" : "thread"));
    return {
      key,
      scope,
      threadId: meta.threadId ?? null,
      chatKey: meta.chatKey ?? null,
      environmentId: meta.environmentId ?? null,
      projectKey: normaliseStoreProjectKey(meta.projectKey),
      rawQuestions: EMPTY_LIST,
      rawIssues: EMPTY_LIST,
      feedState: EMPTY_FEED_STATE,
      questionsLoaded: false,
      serverProjectIcons: null,
      counts: computePillStoreCounts(EMPTY_LIST, EMPTY_FEED_STATE),
      hasCachedItems: false,
      updatedAt: 0,
      questionsUpdatedAt: 0,
      feedUpdatedAt: 0,
    };
  }

  function upsert(key, patch, { nowMs = Date.now(), meta = {}, preserveHydrated = true } = {}) {
    if (typeof key !== "string" || !key) return null;
    const prev = entries.get(key) ?? makeBaseEntry(key, meta);
    const nextProjectKey = meta.projectKey !== undefined
      ? normaliseStoreProjectKey(meta.projectKey)
      : prev.projectKey;
    const projectChanged = key !== GLOBAL_PILL_INBOX_KEY
      && hasStoreProjectMismatch(prev.projectKey, nextProjectKey);
    const rawIncomingQuestions = patch.rawQuestions !== undefined
      ? (Array.isArray(patch.rawQuestions) ? patch.rawQuestions : EMPTY_LIST)
      : prev.rawQuestions;
    // Never overwrite hydrated question bodies (`prompts`) with shallow summary stubs.
    const nextRawQuestions = (patch.rawQuestions !== undefined && preserveHydrated)
      ? mergeHydratedQuestions(rawIncomingQuestions, prev.rawQuestions)
      : rawIncomingQuestions;
    const nextRawIssues = patch.rawIssues !== undefined
      ? (Array.isArray(patch.rawIssues) ? patch.rawIssues : EMPTY_LIST)
      : (projectChanged ? EMPTY_LIST : prev.rawIssues);
    const nextFeedState = patch.feedState !== undefined
      ? (patch.feedState && typeof patch.feedState === "object" ? patch.feedState : EMPTY_FEED_STATE)
      : (projectChanged ? EMPTY_FEED_STATE : prev.feedState);
    const nextQuestionsLoaded = patch.questionsLoaded !== undefined
      ? Boolean(patch.questionsLoaded)
      : prev.questionsLoaded;
    const nextIcons = patch.serverProjectIcons !== undefined
      ? patch.serverProjectIcons
      : (projectChanged ? null : prev.serverProjectIcons);
    const questionsUpdatedAt = patch.rawQuestions !== undefined ? nowMs : prev.questionsUpdatedAt;
    const feedUpdatedAt = (patch.feedState !== undefined || patch.rawIssues !== undefined)
      ? nowMs
      : (projectChanged ? 0 : prev.feedUpdatedAt);
    const hasCachedItems = computeHasCachedItems(nextRawQuestions, nextFeedState, nextRawIssues);
    const next = {
      key,
      scope: meta.scope ?? prev.scope,
      threadId: meta.threadId !== undefined ? meta.threadId : prev.threadId,
      chatKey: meta.chatKey !== undefined ? meta.chatKey : prev.chatKey,
      environmentId: meta.environmentId !== undefined ? meta.environmentId : prev.environmentId,
      projectKey: nextProjectKey,
      rawQuestions: nextRawQuestions,
      rawIssues: nextRawIssues,
      feedState: nextFeedState,
      questionsLoaded: nextQuestionsLoaded,
      serverProjectIcons: nextIcons,
      counts: computePillStoreCounts(nextRawQuestions, nextFeedState),
      hasCachedItems,
      updatedAt: nowMs,
      questionsUpdatedAt,
      feedUpdatedAt,
    };
    touchLru(key, next);
    evictOverflow();
    notify();
    return next;
  }

  function mergeQuestionIntoEntry(key, entry, question, nowMs, { advanceSnapshot = true } = {}) {
    const prevList = Array.isArray(entry.rawQuestions) ? entry.rawQuestions : EMPTY_LIST;
    const existingIdx = prevList.findIndex((item) => item?.id === question.id);
    let nextList;
    if (existingIdx === -1) {
      nextList = [question, ...prevList];
    } else {
      const merged = mergeHydratedQuestions([question], [prevList[existingIdx]])[0] ?? question;
      if (merged === prevList[existingIdx]) return false;
      nextList = prevList.with(existingIdx, merged);
    }
    const next = {
      ...entry,
      rawQuestions: nextList,
      questionsLoaded: advanceSnapshot ? true : Boolean(entry.questionsLoaded),
      counts: computePillStoreCounts(nextList, entry.feedState),
      hasCachedItems: computeHasCachedItems(nextList, entry.feedState, entry.rawIssues),
      updatedAt: Math.max(entry.updatedAt || 0, nowMs),
      questionsUpdatedAt: advanceSnapshot
        ? Math.max(entry.questionsUpdatedAt || 0, nowMs)
        : (entry.questionsUpdatedAt || 0),
    };
    touchLru(key, next);
    return true;
  }

  return {
    get(key) {
      if (typeof key !== "string" || !key) return null;
      const entry = entries.get(key) ?? null;
      if (entry) touchLru(key, entry);
      return entry;
    },
    getByThread(target = {}) {
      const key = makeGlobalPillStoreKey(target);
      const entry = entries.get(key) ?? null;
      if (entry) touchLru(key, entry);
      return entry;
    },
    getInbox() {
      const entry = entries.get(GLOBAL_PILL_INBOX_KEY) ?? null;
      if (entry) touchLru(GLOBAL_PILL_INBOX_KEY, entry);
      return entry;
    },
    setQuestions(key, rawQuestions, options = {}) {
      const { questionsLoaded = true, ...rest } = options;
      return upsert(key, { rawQuestions, questionsLoaded }, rest);
    },
    setInboxQuestions(rawQuestions, options = {}) {
      const { questionsLoaded = true, ...rest } = options;
      const nowMs = rest.nowMs ?? Date.now();
      if (questionsLoaded && Array.isArray(rawQuestions)) {
        const prevInbox = entries.get(GLOBAL_PILL_INBOX_KEY);
        const nextIds = new Set();
        for (const q of rawQuestions) {
          if (typeof q?.id === "string" && q.id) {
            nextIds.add(q.id);
            if (!q.status || q.status === "open") {
              settledQuestionIds.delete(q.id);
            }
          }
        }
        if (prevInbox && Array.isArray(prevInbox.rawQuestions)) {
          for (const prevQ of prevInbox.rawQuestions) {
            if (typeof prevQ?.id === "string" && prevQ.id && !nextIds.has(prevQ.id)) {
              recordSettledId(prevQ.id, nowMs);
            }
          }
        }
      }
      return upsert(GLOBAL_PILL_INBOX_KEY, { rawQuestions, questionsLoaded }, {
        ...rest,
        meta: { ...(rest.meta ?? {}), scope: "inbox" },
      });
    },
    seedInboxQuestions(rawQuestions, { nowMs = Date.now(), settledIds = null } = {}) {
      if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) return false;
      pruneExpiredSettled(nowMs);
      let changed = false;
      for (const question of rawQuestions) {
        if (!question || typeof question !== "object" || typeof question.id !== "string" || !question.id) continue;
        if (question.status && question.status !== "open") continue;
        if (settledQuestionIds.has(question.id)) continue;
        if (settledIds && typeof settledIds.has === "function" && settledIds.has(question.id)) continue;
        const inbox = entries.get(GLOBAL_PILL_INBOX_KEY) ?? makeBaseEntry(GLOBAL_PILL_INBOX_KEY, { scope: "inbox" });
        if (mergeQuestionIntoEntry(GLOBAL_PILL_INBOX_KEY, inbox, question, nowMs, { advanceSnapshot: false })) {
          changed = true;
        }
      }
      if (changed) {
        evictOverflow();
        notify();
      }
      return changed;
    },
    findFeedWithItems(projectKey = null) {
      const targetProj = normaliseStoreProjectKey(projectKey)?.toLowerCase() ?? null;
      if (targetProj) {
        let best = null;
        let bestUpdatedAt = -1;
        for (const [key, entry] of entries.entries()) {
          if (key === GLOBAL_PILL_INBOX_KEY) continue;
          const allItems = entry?.feedState?.allItems;
          if (!Array.isArray(allItems) || allItems.length === 0) continue;
          const entryProj = (normaliseStoreProjectKey(entry.feedState?.project ?? entry.projectKey) ?? "").toLowerCase();
          if (entryProj !== targetProj) continue;
          const ts = Number(entry.feedUpdatedAt || entry.updatedAt || 0);
          if (ts >= bestUpdatedAt) {
            best = entry.feedState;
            bestUpdatedAt = ts;
          }
        }
        if (best) return best;
      }
      const inbox = entries.get(GLOBAL_PILL_INBOX_KEY);
      const inboxItems = inbox?.feedState?.allItems;
      if (Array.isArray(inboxItems) && inboxItems.length > 0) {
        return inbox.feedState;
      }
      return null;
    },
    upsertQuestion(question, { nowMs = Date.now(), targetKey = null } = {}) {
      if (!question || typeof question !== "object" || typeof question.id !== "string" || !question.id) {
        return false;
      }
      if (!question.status || question.status === "open") {
        settledQuestionIds.delete(question.id);
      } else {
        recordSettledId(question.id, nowMs);
      }
      let changed = false;
      const inbox = entries.get(GLOBAL_PILL_INBOX_KEY) ?? makeBaseEntry(GLOBAL_PILL_INBOX_KEY, { scope: "inbox" });
      if (mergeQuestionIntoEntry(GLOBAL_PILL_INBOX_KEY, inbox, question, nowMs, { advanceSnapshot: false })) {
        changed = true;
      }
      for (const [key, entry] of [...entries.entries()]) {
        if (key === GLOBAL_PILL_INBOX_KEY) continue;
        if (targetKey && key === targetKey) {
          if (mergeQuestionIntoEntry(key, entry, question, nowMs)) changed = true;
          continue;
        }
        if (Array.isArray(entry.rawQuestions) && entry.rawQuestions.some((q) => q?.id === question.id)) {
          if (mergeQuestionIntoEntry(key, entry, question, nowMs)) changed = true;
          continue;
        }
        if (entry.scope === "thread" && (entry.chatKey || entry.threadId)) {
          const matches = filterQuestionsByScope([question], {
            scope: "thread",
            projectKey: entry.projectKey ?? null,
            threadId: entry.threadId ?? null,
            chatKey: entry.chatKey ?? null,
            environmentId: entry.environmentId ?? null,
          });
          if (matches.length > 0 && mergeQuestionIntoEntry(key, entry, question, nowMs)) {
            changed = true;
          }
        }
      }
      evictOverflow();
      if (changed) notify();
      return changed;
    },
    setFeed(key, feedState, options = {}) {
      const patch = { feedState };
      if (options.serverProjectIcons !== undefined) {
        patch.serverProjectIcons = options.serverProjectIcons;
      }
      return upsert(key, patch, options);
    },
    setIssues(key, rawIssues, options = {}) {
      return upsert(key, { rawIssues }, options);
    },
    setSnapshot(key, patch, options = {}) {
      return upsert(key, patch, options);
    },
    pruneQuestion(questionId, { nowMs = Date.now() } = {}) {
      if (!questionId) return false;
      recordSettledId(questionId, nowMs);
      let changed = false;
      for (const [key, entry] of entries.entries()) {
        if (!Array.isArray(entry.rawQuestions) || entry.rawQuestions.length === 0) continue;
        const filtered = entry.rawQuestions.filter((q) => q?.id !== questionId);
        if (filtered.length !== entry.rawQuestions.length) {
          entries.set(key, {
            ...entry,
            rawQuestions: filtered,
            counts: computePillStoreCounts(filtered, entry.feedState),
            hasCachedItems: computeHasCachedItems(filtered, entry.feedState, entry.rawIssues),
          });
          changed = true;
        }
      }
      if (changed) notify();
      return changed;
    },
    isStale(key, nowMs = Date.now(), maxAgeMs = staleMs) {
      const entry = typeof key === "string" && key ? entries.get(key) : null;
      if (!entry || !entry.updatedAt) return true;
      return (nowMs - entry.updatedAt) >= maxAgeMs;
    },
    keys() {
      return [...entries.keys()];
    },
    size() {
      return entries.size;
    },
    getVersion() {
      return version;
    },
    subscribe(listener) {
      if (typeof listener !== "function") return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    clear() {
      if (entries.size === 0) return;
      entries.clear();
      notify();
    },
  };
}

const globalPillStoresByOrigin = new Map();
const globalPillStoresByClient = new WeakMap();

export function getGlobalPillStateStore(origin = "default") {
  const key = String(origin ?? "default").trim() || "default";
  let store = globalPillStoresByOrigin.get(key);
  if (!store) {
    store = createGlobalPillStateStore();
    globalPillStoresByOrigin.set(key, store);
  }
  return store;
}

function getGlobalPillStateStoreForClient(client) {
  if (!client || (typeof client !== "object" && typeof client !== "function")) return null;
  let store = globalPillStoresByClient.get(client);
  if (!store) {
    store = createGlobalPillStateStore();
    globalPillStoresByClient.set(client, store);
  }
  return store;
}

export function resetGlobalPillStateStore(origin = null) {
  if (origin === null) {
    for (const store of globalPillStoresByOrigin.values()) store.clear();
    globalPillStoresByOrigin.clear();
    return;
  }
  const key = String(origin).trim() || "default";
  const store = globalPillStoresByOrigin.get(key);
  if (store) {
    store.clear();
    globalPillStoresByOrigin.delete(key);
  }
}

function createInitialDrafts(question) {
  const hydrated = hydrateDraftsFromQuestion(question);
  if (!question?.id) return hydrated;
  const prompts = Array.isArray(question.prompts) ? question.prompts : EMPTY_LIST;
  const serverTs = parseServerDraftTimestampMs(question);
  for (const prompt of prompts) {
    if (!prompt || typeof prompt.id !== "string") continue;
    const fallback = readLocalDraftFallback(question.id, prompt.id);
    if (!fallback) continue;
    const hasServerForPrompt = Boolean(
      question.draft_answers
      && typeof question.draft_answers === "object"
      && !Array.isArray(question.draft_answers)
      && question.draft_answers[prompt.id],
    );
    if (!hasServerForPrompt || (fallback.savedAtMs > 0 && (serverTs === 0 || fallback.savedAtMs > serverTs))) {
      hydrated[prompt.id] = fallback.draft;
    } else if (serverTs > 0 && fallback.savedAtMs <= serverTs) {
      clearLocalDraftFallback(question.id, prompt.id);
    }
  }
  return hydrated;
}

export function isSyntheticProjectValue(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return false;
  if (trimmed === "_questions") return true;
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 && trimmed.slice(slash + 1) === "_questions";
}

function normalizeProjectValue(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || isSyntheticProjectValue(trimmed)) return null;
  return trimmed;
}

function formatShortProject(projectKey) {
  const trimmed = normalizeProjectValue(projectKey);
  if (!trimmed) return null;
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 && slash < trimmed.length - 1 ? trimmed.slice(slash + 1) : trimmed;
}

function extractSubjectThreadTarget(question) {
  const subjects = [question?.approval?.subject, question?.subject].filter(
    (s, idx, arr) => s && typeof s === "object" && !Array.isArray(s) && arr.indexOf(s) === idx,
  );
  let chatKey = null;
  let threadKey = null;
  let href = null;
  for (const subject of subjects) {
    for (const key of ["chat_key", "chatKey", "thread_key", "threadKey", "thread", "thread_id", "threadId", "thread_link", "threadLink"]) {
      const raw = subject[key];
      if (typeof raw !== "string" || !raw.trim()) continue;
      const trimmed = raw.trim();
      if (/^(t3-thread|https?):\/\//i.test(trimmed)) {
        if (!href) href = trimmed;
        const parsedLink = parseScopedThreadId(trimmed);
        if (parsedLink?.envId && parsedLink?.threadId && !chatKey) {
          chatKey = `${parsedLink.envId}:${parsedLink.threadId}`;
        }
        continue;
      }
      const parsed = parseScopedThreadId(trimmed);
      if (parsed?.envId && parsed?.threadId) {
        if (!chatKey) chatKey = `${parsed.envId}:${parsed.threadId}`;
      } else if (!threadKey) {
        threadKey = trimmed;
      }
    }
  }
  if (!chatKey && !threadKey && !href) return null;
  return { chatKey, threadKey, href };
}

function resolveQuestionAttentionThreadTarget(question) {
  if (!question || typeof question !== "object") return null;
  const hostChatKey = extractHostChatKey(question);
  const subjectTarget = extractSubjectThreadTarget(question);
  const pickStr = (...vals) => {
    for (const v of vals) {
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return null;
  };
  const topChatKey = pickStr(question.chat_key, question.chatKey);
  const topThreadKey = pickStr(
    question.thread_key,
    question.threadKey,
    question.thread_id,
    question.threadId,
  );
  const effectiveHostChatKey = hostChatKey ?? topChatKey ?? subjectTarget?.chatKey ?? null;
  const rawThreadKey = topThreadKey ?? subjectTarget?.threadKey ?? null;
  const rawHref = pickStr(question.thread_link, question.threadLink) ?? subjectTarget?.href ?? null;
  const primary = resolveApprovalPrimaryThreadIdentity(question);
  if (!effectiveHostChatKey && !rawThreadKey && !rawHref && !primary.effectiveThreadId && !primary.safeThreadHref) {
    return null;
  }
  const candRefs = collectParsedThreadRefs(extractQuestionThreadCandidates(question));
  const declaredEnvs = extractQuestionDeclaredEnvs(question, candRefs);
  const parsedHostChat = effectiveHostChatKey ? parseScopedThreadId(effectiveHostChatKey) : null;
  const parsedRawThreadKey = rawThreadKey ? parseScopedThreadId(rawThreadKey) : null;
  const parsedRawHref = rawHref ? parseScopedThreadId(rawHref) : null;
  if (parsedHostChat?.envId) declaredEnvs.add(parsedHostChat.envId);
  if (parsedRawThreadKey?.envId) declaredEnvs.add(parsedRawThreadKey.envId);
  if (parsedRawHref?.envId) declaredEnvs.add(parsedRawHref.envId);
  if (declaredEnvs.size > 1) return null;

  const explicitEnv = declaredEnvs.size === 1 ? [...declaredEnvs][0] : (primary.approvalExplicitEnvId ?? null);
  const hasExplicitTopLevelThread = Boolean(hostChatKey || topChatKey || topThreadKey);
  const primaryThreadId = primary.effectiveThreadId ?? null;
  const parsedPrimary = primaryThreadId ? parseScopedThreadId(primaryThreadId) : null;
  const href = primary.safeThreadHref ?? rawHref ?? null;
  const parsedHref = href ? parseScopedThreadId(href) : null;

  // Preserve explicit top-level routing keys (host_context.chat_key / question.chat_key /
  // question.thread_key) for sidebar badges when present; otherwise align with the exact
  // worker resolved by resolveApprovalPrimaryThreadIdentity (so subject bare-id + v2 link
  // and relative delegated links badge the same worker the approval card opens).
  const isCustomMultiColonKey = (val) =>
    typeof val === "string"
    && val.includes(":")
    && !parseScopedThreadId(val)?.envId
    && !/^(?:mcp|thread|node|subagent|session|t3|draft):/i.test(val);

  let chatKey = null;
  if (hasExplicitTopLevelThread) {
    const candidateChatKey = hostChatKey ?? topChatKey ?? null;
    if (
      candidateChatKey
      && (!isCustomMultiColonKey(candidateChatKey) || !(parsedHref?.envId && parsedHref?.threadId))
    ) {
      chatKey = candidateChatKey;
    }
    if (!chatKey && parsedRawThreadKey?.envId && parsedRawThreadKey?.threadId) {
      chatKey = `${parsedRawThreadKey.envId}:${parsedRawThreadKey.threadId}`;
    }
    if (!chatKey && !parsedRawThreadKey?.envId && parsedHref?.envId && parsedHref?.threadId) {
      // When top-level thread_key / chat_key is a custom logical key (e.g. "project:signoff:...")
      // or matches the thread_link's threadId, prefer the canonical scoped thread from
      // thread_link so sidebar badges attach to the real T3 thread instead of "<env>:<custom_key>".
      const rawKeyIsSameOrCustom =
        !parsedRawThreadKey?.threadId
        || parsedRawThreadKey.threadId === parsedHref.threadId
        || isCustomMultiColonKey(rawThreadKey)
        || isCustomMultiColonKey(candidateChatKey);
      if (rawKeyIsSameOrCustom) {
        chatKey = `${parsedHref.envId}:${parsedHref.threadId}`;
      }
    }
  } else if (parsedPrimary?.envId && parsedPrimary?.threadId) {
    chatKey = `${parsedPrimary.envId}:${parsedPrimary.threadId}`;
  } else if (primaryThreadId && explicitEnv) {
    chatKey = primaryThreadId.startsWith(`${explicitEnv}:`) ? primaryThreadId : `${explicitEnv}:${primaryThreadId}`;
  } else if (parsedHref?.envId && parsedHref?.threadId) {
    chatKey = `${parsedHref.envId}:${parsedHref.threadId}`;
  } else if (effectiveHostChatKey) {
    chatKey = effectiveHostChatKey;
  } else if (parsedRawThreadKey?.envId && parsedRawThreadKey?.threadId) {
    chatKey = `${parsedRawThreadKey.envId}:${parsedRawThreadKey.threadId}`;
  }

  const threadKey = hasExplicitTopLevelThread ? (topThreadKey ?? rawThreadKey) : (primaryThreadId ?? rawThreadKey ?? null);
  if (explicitEnv) {
    const envPrefix = `${explicitEnv}:`;
    if (chatKey && !chatKey.startsWith(envPrefix) && !parseScopedThreadId(chatKey)?.envId) {
      chatKey = `${envPrefix}${chatKey}`;
    } else if (!chatKey && threadKey && !parseScopedThreadId(threadKey)?.envId) {
      chatKey = threadKey.startsWith(envPrefix) ? threadKey : `${envPrefix}${threadKey}`;
    } else if (!chatKey && parsedHref?.threadId && !parsedHref?.envId) {
      chatKey = parsedHref.threadId.startsWith(envPrefix) ? parsedHref.threadId : `${envPrefix}${parsedHref.threadId}`;
    }
  }
  return {
    ...(chatKey ? { chatKey } : {}),
    ...(threadKey ? { threadKey } : {}),
    ...(href ? { href } : {}),
  };
}

function resolveQuestionThreadTarget(question, context = null) {
  if (!question || typeof question !== "object") return null;
  const primary = resolveApprovalPrimaryThreadIdentity(question);
  const effectiveThreadId = primary.effectiveThreadId ?? primary.hostChatKey;
  const href = primary.safeThreadHref;
  const approvalEnvId = primary.approvalExplicitEnvId;
  if (!effectiveThreadId && !href) return null;
  const nav = normalizeThreadNavigationTarget(effectiveThreadId, href, { fallbackEnvId: approvalEnvId });
  if (!nav) return null;
  return {
    ...nav,
    ...(effectiveThreadId ? { threadKey: effectiveThreadId } : {}),
    ...(href ? { href } : {}),
  };
}

function resolveQuestionThreadLabel(question, threadTitles = {}, context = null) {
  if (!question || typeof question !== "object") return null;
  const approval = question.approval && typeof question.approval === "object" ? question.approval : null;
  const subject = approval?.subject && typeof approval.subject === "object" ? approval.subject : null;
  const primary = resolveApprovalPrimaryThreadIdentity(question);
  const lookupId = primary.effectiveThreadId ?? primary.hostChatKey;
  if (lookupId) {
    const primaryTitle = lookupThreadTitleInMap(
      lookupId,
      threadTitles,
      context,
      { envId: primary.approvalExplicitEnvId },
    );
    if (primaryTitle) {
      return primaryTitle;
    }
  }
  const payloadThreadTitle = [subject?.thread_title, approval?.thread_title, question?.thread_title]
    .find((v) => typeof v === "string" && v.trim() && !isOpaqueThreadId(v))
    ?.trim() ?? null;
  if (payloadThreadTitle) {
    return payloadThreadTitle;
  }
  if (typeof question?.asked_by === "string" && question.asked_by.trim() && !isOpaqueThreadId(question.asked_by)) {
    return question.asked_by.trim();
  }
  return null;
}

function buildCanonicalQuestionUrl(momentoOrigin, questionId) {
  if (!momentoOrigin || !questionId) return null;
  try {
    return `${String(momentoOrigin).replace(/\/+$/, "")}/questions/${encodeURIComponent(questionId)}`;
  } catch {
    return null;
  }
}

export function buildCanonicalIssueUrl(momentoOrigin, projectKey, issueId) {
  if (!momentoOrigin || !projectKey || !issueId) return null;
  try {
    const base = String(momentoOrigin).replace(/\/+$/, "");
    const cleanProject = String(projectKey).trim();
    const cleanIssue = String(issueId).trim();
    if (!cleanProject || !cleanIssue) return null;
    return `${base}/p/${encodeURIComponent(cleanProject)}/issues/${encodeURIComponent(cleanIssue)}`;
  } catch {
    return null;
  }
}

function resolveIssueThreadTarget(issue, fallbackContext = null) {
  const href = typeof issue?.lease_thread_link === "string" && issue.lease_thread_link.trim()
    ? issue.lease_thread_link.trim()
    : (typeof issue?.thread_link === "string" && issue.thread_link.trim()
      ? issue.thread_link.trim()
      : (typeof fallbackContext?.orchestratorThreadLink === "string" && fallbackContext.orchestratorThreadLink.trim()
        ? fallbackContext.orchestratorThreadLink.trim()
        : null));
  const chatKey = typeof issue?.chat_key === "string" && issue.chat_key.trim()
    ? issue.chat_key.trim()
    : (typeof issue?.thread_key === "string" && issue.thread_key.trim()
      ? issue.thread_key.trim()
      : (typeof fallbackContext?.chatKey === "string" && fallbackContext.chatKey.trim()
        ? fallbackContext.chatKey.trim()
        : null));
  const threadId = typeof issue?.thread_id === "string" && issue.thread_id.trim()
    ? issue.thread_id.trim()
    : (typeof fallbackContext?.threadId === "string" && fallbackContext.threadId.trim()
      ? fallbackContext.threadId.trim()
      : null);
  if (!href && !chatKey && !threadId) return null;
  return {
    ...(href ? { href } : {}),
    ...(chatKey ? { chatKey } : {}),
    ...(threadId ? { threadId } : {}),
  };
}

function resolveIssueThreadLabel(issue, threadTitles = {}, fallbackThreadTitle = null) {
  const keys = [
    issue?.chat_key,
    issue?.thread_key,
    issue?.thread_id,
  ].filter((v) => typeof v === "string" && v.trim());
  for (const k of keys) {
    const found = threadTitles?.[k.trim()];
    if (typeof found === "string" && found.trim() && !isOpaqueThreadId(found)) {
      return found.trim();
    }
  }
  if (typeof issue?.thread_title === "string" && issue.thread_title.trim() && !isOpaqueThreadId(issue.thread_title)) {
    return issue.thread_title.trim();
  }
  if (typeof fallbackThreadTitle === "string" && fallbackThreadTitle.trim() && !isOpaqueThreadId(fallbackThreadTitle)) {
    return fallbackThreadTitle.trim();
  }
  return null;
}

export const PILL_STAGE_DURATION_MS = 120;
const PANEL_TRANSITION_FALLBACK_MS = PILL_STAGE_DURATION_MS * 2 + 20;

export function nextPillChoreographyStage(stage, direction) {
  if (direction === "open") {
    if (stage === "opening-x") return "opening-y";
    if (stage === "opening-y") return "open";
    return "opening-x";
  }
  if (direction === "close") {
    if (stage === "opening-x") return "closing-x";
    if (stage === "closing-y") return "closing-x";
    if (stage === "closing-x") return "closed";
    return "closing-y";
  }
  return "closed";
}

function prefersReducedMotion() {
  try {
    return typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function stopEvent(event) {
  event?.preventDefault?.();
  event?.stopPropagation?.();
}

/**
 * Check whether an active Momento task directly belongs to the current thread.
 * Used to ensure the bottom pill spinner only spins when THIS thread is active.
 * Enforces environment scoping: if both current context and task carry an
 * environmentId, they must match (cross-environment or conflicting-env tasks never match).
 */
export function doesTaskMatchThread(task, { threadId = null, chatKey = null, environmentId = null } = {}) {
  if (!task || typeof task !== "object") return false;
  if (task.hasConflictingEnvs === true || task.environmentConflict === true) return false;

  const cleanEnv = typeof environmentId === "string" && environmentId.trim() ? environmentId.trim() : null;
  const cleanThread = typeof threadId === "string" && threadId.trim() ? threadId.trim() : null;
  const parsedChat = parseScopedThreadId(chatKey);
  const parsedThread = parseScopedThreadId(cleanThread);

  const ctxEnv = cleanEnv ?? parsedChat?.envId ?? parsedThread?.envId ?? null;
  const ctxBareIds = new Set();
  if (parsedChat?.threadId) ctxBareIds.add(parsedChat.threadId);
  if (parsedThread?.threadId) ctxBareIds.add(parsedThread.threadId);
  if (cleanThread) ctxBareIds.add(cleanThread);
  if (typeof chatKey === "string" && chatKey.trim()) ctxBareIds.add(chatKey.trim());

  if (ctxBareIds.size === 0) return false;

  const taskDeclaredEnvs = new Set();
  const addDeclaredEnv = (v) => {
    if (typeof v === "string" && v.trim()) {
      taskDeclaredEnvs.add(v.trim());
    }
  };
  if (Array.isArray(task.declaredEnvs)) {
    for (const v of task.declaredEnvs) addDeclaredEnv(v);
  }
  if (Array.isArray(task.declared_envs)) {
    for (const v of task.declared_envs) addDeclaredEnv(v);
  }
  for (const v of [
    task.environment_id,
    task.environmentId,
    task.host_context?.environment_id,
    task.host_context?.environmentId,
    task.lease?.environment_id,
    task.lease?.environmentId,
  ]) {
    addDeclaredEnv(v);
  }

  const rawFields = [
    extractHostChatKey(task),
    task.chat_key,
    task.chatKey,
    task.thread_key,
    task.threadKey,
    task.thread_id,
    task.threadId,
    task.agentSessionId,
    task.agent_session_id,
    task.lease_thread_link,
    task.leaseThreadLink,
    task.thread_link,
    task.threadLink,
    task.lease?.t3_thread_link,
    task.lease?.thread_link,
    task.lease?.agent_session_id,
  ];

  // Collect all parsed identifiers and all declared environments across fields.
  const parsedCandidates = [];
  for (const raw of rawFields) {
    const parsed = parseScopedThreadId(raw);
    if (!parsed) continue;
    parsedCandidates.push(parsed);
    if (parsed.envId) {
      taskDeclaredEnvs.add(parsed.envId);
    }
  }

  if (parsedCandidates.length === 0) return false;

  // Reject tasks with conflicting environment identifiers across their own fields.
  if (taskDeclaredEnvs.size > 1) {
    return false;
  }

  const taskResolvedEnv = taskDeclaredEnvs.size === 1 ? [...taskDeclaredEnvs][0] : null;

  // Cross-environment rejection: if both current context and the task declare
  // an environmentId, they MUST match.
  if (ctxEnv && taskResolvedEnv && ctxEnv !== taskResolvedEnv) {
    return false;
  }

  for (const cand of parsedCandidates) {
    const candEnv = cand.envId ?? taskResolvedEnv;
    if (ctxEnv && candEnv && ctxEnv !== candEnv) continue;
    if (ctxBareIds.has(cand.threadId)) return true;
  }

  return false;
}

/**
 * Enrich host approval items with project icon, project name, and human thread title
 * from host context (`threadProjectMeta`, `threadTitles`, `projectIcons`), matching
 * `enrichHostApprovalsWithContext` so NativeBottomPill matches Momento's HostApprovalCard 1:1.
 */
export function enrichHostApprovalsForPill(approvals, context = {}, allowedIconOrigins = null) {
  if (!Array.isArray(approvals) || approvals.length === 0) return EMPTY_LIST;
  const threadTitles = context?.threadTitles && typeof context.threadTitles === "object" ? context.threadTitles : null;
  const projectIcons = context?.projectIcons && typeof context.projectIcons === "object" ? context.projectIcons : null;
  const threadProjectMeta = context?.threadProjectMeta instanceof Map ? context.threadProjectMeta : null;
  const activeChatKey = typeof context?.chatKey === "string" && context.chatKey.trim() ? context.chatKey.trim() : null;
  const activeThreadId = typeof context?.threadId === "string" && context.threadId.trim() ? context.threadId.trim() : null;
  const activeThreadTitle = typeof context?.threadTitle === "string" && context.threadTitle.trim() && !isOpaqueThreadId(context.threadTitle)
    ? context.threadTitle.trim()
    : null;
  const activeProjectKey = normalizeProjectValue(context?.projectKey);
  const activeProjectName = normalizeProjectValue(context?.projectName);
  const activeProjectIconUrl = sanitizeProjectIconUrl(context?.projectIconUrl, allowedIconOrigins);

  const ambiguousProjectNames = context?.ambiguousProjectNames ?? null;
  const bareNameOwners = context?.bareNameOwners ?? null;
  const lookupMapIcon = (key, ownerContextKey = null) => {
    if (!key || !projectIcons) return null;
    if (
      ownerContextKey?.includes("/")
      && !key.includes("/")
      && !Object.keys(projectIcons).some((k) => k.toLowerCase() === key.toLowerCase())
    ) {
      return null;
    }
    const ctx = {
      ...(ownerContextKey ? { projectKey: ownerContextKey, ownerProjectKey: ownerContextKey } : {}),
      projectIcons,
      ...(ambiguousProjectNames ? { ambiguousProjectNames } : {}),
      ...(bareNameOwners ? { bareNameOwners } : {}),
    };
    return resolveContextProjectIconUrl(key, ctx, null, allowedIconOrigins);
  };

  const cleanTitle = (value) => {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed || isOpaqueThreadId(trimmed)) return null;
    return trimmed;
  };

  return approvals.map((item) => {
    if (!item || typeof item !== "object") return item;
    const itemChatKey = typeof item.chatKey === "string" && item.chatKey.trim() ? item.chatKey.trim() : null;
    const itemThreadId = typeof item.threadId === "string" && item.threadId.trim() ? item.threadId.trim() : null;
    const isSameChat = Boolean(
      (activeChatKey && itemChatKey && itemChatKey === activeChatKey)
      || (!itemChatKey && activeThreadId && itemThreadId && itemThreadId === activeThreadId)
      || (!itemChatKey && !itemThreadId),
    );

    const threadProj =
      (itemChatKey ? threadProjectMeta?.get(itemChatKey) : null)
      ?? (itemThreadId ? threadProjectMeta?.get(itemThreadId) : null)
      ?? null;

    const resolvedTitle =
      cleanTitle(item.threadTitle)
      ?? (itemChatKey && threadTitles ? cleanTitle(threadTitles[itemChatKey]) : null)
      ?? (itemThreadId && threadTitles ? cleanTitle(threadTitles[itemThreadId]) : null)
      ?? (isSameChat ? activeThreadTitle : null);

    const resolvedProjectKey =
      normalizeProjectValue(item.projectKey)
      ?? normalizeProjectValue(threadProj?.projectKey)
      ?? (isSameChat ? activeProjectKey : null);

    const resolvedProjectName =
      normalizeProjectValue(item.projectName)
      ?? normalizeProjectValue(threadProj?.projectName)
      ?? (isSameChat ? activeProjectName : null);

    const activeKeyMatches = !resolvedProjectKey
      || (Boolean(activeProjectKey) && resolvedProjectKey.toLowerCase() === activeProjectKey.toLowerCase())
      || (!activeProjectKey && !resolvedProjectKey.includes("/")
        && (!activeProjectName || resolvedProjectKey.toLowerCase() === activeProjectName.toLowerCase()));
    const resolvedProjectIconUrl =
      sanitizeProjectIconUrl(item.projectIconUrl, allowedIconOrigins)
      ?? sanitizeProjectIconUrl(threadProj?.projectIconUrl, allowedIconOrigins)
      ?? (resolvedProjectKey ? lookupMapIcon(resolvedProjectKey) : null)
      ?? (resolvedProjectName ? lookupMapIcon(resolvedProjectName, resolvedProjectKey) : null)
      ?? (isSameChat && activeKeyMatches ? activeProjectIconUrl : null);

    return {
      ...item,
      threadTitle: resolvedTitle,
      projectKey: resolvedProjectKey,
      projectName: resolvedProjectName,
      projectIconUrl: resolvedProjectIconUrl,
      _isSameChat: isSameChat,
    };
  });
}

function resolveQuestionAttentionTargetFields(question) {
  if (!question || typeof question !== "object") return null;
  const hostChatKey = extractHostChatKey(question);
  const subjectTarget = extractSubjectThreadTarget(question);
  const topChatKey = (typeof question.chat_key === "string" && question.chat_key.trim())
    || (typeof question.chatKey === "string" && question.chatKey.trim())
    || null;
  const threadKey = (typeof question.thread_key === "string" && question.thread_key.trim())
    || (typeof question.threadKey === "string" && question.threadKey.trim())
    || (typeof question.thread_id === "string" && question.thread_id.trim())
    || (typeof question.threadId === "string" && question.threadId.trim())
    || null;
  const href = (typeof question.thread_link === "string" && question.thread_link.trim())
    || (typeof question.threadLink === "string" && question.threadLink.trim())
    || null;
  const hasThreadTarget = Boolean(hostChatKey || topChatKey || threadKey || href || subjectTarget);
  const target = resolveQuestionAttentionThreadTarget(question);
  const candRefs = collectParsedThreadRefs(extractQuestionThreadCandidates(question));
  const declaredEnvs = extractQuestionDeclaredEnvs(question, candRefs);
  // Fail closed when a question has thread metadata with self-conflicting environments:
  // never downgrade a conflicting thread question into a project-wide sidebar badge.
  if (hasThreadTarget && !target) return null;
  if (declaredEnvs.size > 1) return null;
  const explicitEnv = declaredEnvs.size === 1 ? [...declaredEnvs][0] : null;
  const project = typeof question.project === "string" && question.project.trim()
    ? question.project.trim()
    : null;
  if (!target && !project) return null;
  const fields = {};
  if (target?.chatKey) fields.chatKey = target.chatKey;
  if (target?.threadKey) fields.threadKey = target.threadKey;
  if (target?.href) fields.href = target.href;
  if (explicitEnv) fields.environmentId = explicitEnv;
  if (project) fields.project = project;
  return fields;
}

function questionAttentionGroupKey(fields) {
  if (!fields) return null;
  const projectSuffix = fields.project ? `|project:${fields.project.toLowerCase()}` : "";
  const envPrefix = fields.environmentId ? `env:${fields.environmentId}|` : "";
  if (fields.chatKey) return `chat:${fields.chatKey}${projectSuffix}`;
  if (fields.threadKey) return `${envPrefix}thread:${fields.threadKey}${projectSuffix}`;
  if (fields.href) return `${envPrefix}href:${fields.href}${projectSuffix}`;
  if (fields.project) return `${envPrefix}project:${fields.project.toLowerCase()}`;
  return null;
}

function resolveQuestionSourceThreadKey(question) {
  if (!question || typeof question !== "object") return null;
  const fields = resolveQuestionAttentionTargetFields(question);
  const itemChatKey = fields?.chatKey ?? extractHostChatKey(question) ?? null;
  const itemThreadKey = fields?.threadKey
    ?? (typeof question.thread_key === "string" && question.thread_key.trim() ? question.thread_key.trim() : null);
  const itemHref = fields?.href
    ?? (typeof question.thread_link === "string" && question.thread_link.trim() ? question.thread_link.trim() : null)
    ?? (typeof question.threadLink === "string" && question.threadLink.trim() ? question.threadLink.trim() : null);
  const parsedItemChat = itemChatKey ? parseScopedThreadId(itemChatKey) : null;
  const parsedHref = itemHref ? parseScopedThreadId(itemHref) : null;
  const itemEnv = fields?.environmentId ?? parsedItemChat?.envId ?? parsedHref?.envId ?? null;
  const itemBareThreadId = parsedItemChat?.threadId
    ?? parsedHref?.threadId
    ?? (itemThreadKey ? (parseScopedThreadId(itemThreadKey)?.threadId ?? itemThreadKey) : null);
  if (itemEnv) return null;
  return itemThreadKey ?? itemBareThreadId ?? null;
}

function deriveGroupSourceThreadKey(itemSourceThreadKeys, fallback = null) {
  if (itemSourceThreadKeys && typeof itemSourceThreadKeys === "object" && !Array.isArray(itemSourceThreadKeys)) {
    const vals = Object.values(itemSourceThreadKeys);
    if (vals.length > 0) {
      const distinct = new Set(vals.map((v) => (typeof v === "string" && v.trim() ? v.trim() : null)));
      if (distinct.size === 1) {
        const [only] = distinct;
        return only ?? null;
      }
      return null;
    }
  }
  return typeof fallback === "string" && fallback.trim() ? fallback.trim() : null;
}

function itemSourceThreadKeysMatch(a, b) {
  const mapA = a && typeof a === "object" && !Array.isArray(a) ? a : null;
  const mapB = b && typeof b === "object" && !Array.isArray(b) ? b : null;
  if (mapA === mapB) return true;
  if (!mapA || !mapB) return false;
  const keysA = Object.keys(mapA);
  const keysB = Object.keys(mapB);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(mapB, k)) return false;
    if ((mapA[k] ?? null) !== (mapB[k] ?? null)) return false;
  }
  return true;
}

function extractQuestionLineageKeys(question) {
  if (!question || typeof question !== "object") return [];
  const seen = new Set();
  const out = [];
  const push = (raw) => {
    let val = null;
    if (typeof raw === "string" && raw.trim()) {
      val = raw.trim();
    } else if (raw && typeof raw === "object") {
      val = typeof raw.id === "string" && raw.id.trim()
        ? raw.id.trim()
        : typeof raw.thread_id === "string" && raw.thread_id.trim()
          ? raw.thread_id.trim()
          : typeof raw.threadId === "string" && raw.threadId.trim()
            ? raw.threadId.trim()
            : typeof raw.link === "string" && raw.link.trim()
              ? raw.link.trim()
              : null;
    }
    if (!val || seen.has(val)) return;
    seen.add(val);
    out.push(val);
  };
  const extractRawRef = (raw) => {
    if (typeof raw === "string") return raw.trim() || null;
    if (raw && typeof raw === "object") {
      return typeof raw.thread_id === "string" && raw.thread_id.trim()
        ? raw.thread_id.trim()
        : typeof raw.threadId === "string" && raw.threadId.trim()
          ? raw.threadId.trim()
          : typeof raw.id === "string" && raw.id.trim()
            ? raw.id.trim()
            : typeof raw.link === "string" && raw.link.trim()
              ? raw.link.trim()
              : null;
    }
    return null;
  };
  const leafCandidate = extractRawRef(
    question?.approval?.subject?.thread
    ?? question?.approval?.subject?.thread_id
    ?? question?.approval?.subject?.threadId
    ?? question?.thread_key
    ?? question?.threadKey
    ?? question?.thread_id
    ?? question?.threadId,
  );
  const refsEqual = (a, b) => {
    if (!a || !b) return false;
    if (a === b) return true;
    const bareA = a.includes(":") ? a.slice(a.indexOf(":") + 1) : a;
    const bareB = b.includes(":") ? b.slice(b.indexOf(":") + 1) : b;
    return bareA === bareB;
  };
  const pushListNearestFirst = (list, defaultLeafFirst) => {
    if (!Array.isArray(list) || list.length === 0) return;
    let isLeafFirst = defaultLeafFirst;
    if (list.length > 1 && leafCandidate) {
      const firstRef = extractRawRef(list[0]);
      const lastRef = extractRawRef(list[list.length - 1]);
      const firstIsLeaf = refsEqual(firstRef, leafCandidate);
      const lastIsLeaf = refsEqual(lastRef, leafCandidate);
      if (firstIsLeaf && !lastIsLeaf) isLeafFirst = true;
      else if (lastIsLeaf && !firstIsLeaf) isLeafFirst = false;
    }
    if (isLeafFirst) {
      for (let i = 0; i < list.length; i += 1) push(list[i]);
    } else {
      for (let i = list.length - 1; i >= 0; i -= 1) push(list[i]);
    }
  };
  const subjects = [question?.approval?.subject, question?.subject].filter(Boolean);
  for (const subject of subjects) {
    // Broker order: lineage_links is leaf-first; all-string lineage is leaf-first;
    // object lineage / lineage_entries / thread_lineage are root-first.
    pushListNearestFirst(subject.lineage_links, true);
    if (Array.isArray(subject.lineage)) {
      const allStrings = subject.lineage.every((item) => typeof item === "string");
      pushListNearestFirst(subject.lineage, allStrings);
    }
    pushListNearestFirst(subject.lineage_entries, false);
    push(subject.parent_thread_id);
    push(subject.parentThreadId);
    push(subject.root_thread_id);
    push(subject.rootThreadId);
    push(subject.owner_thread);
    push(subject.ownerThread);
  }
  pushListNearestFirst(question.thread_lineage, false);
  pushListNearestFirst(question.lineage_entries, false);
  push(question.parent_thread_id);
  push(question.parentThreadId);
  push(question.root_thread_id);
  push(question.rootThreadId);
  push(question.owner_thread);
  push(question.ownerThread);
  return out;
}

/**
 * Group open questions into `t3:widget_attention` items matching Momento's `buildAttentionItems`.
 * Skips non-open questions and expired approvals so sidebar badges never stay lit for dead items.
 */
export function buildQuestionAttentionItems(questions, nowMs = Date.now()) {
  if (!Array.isArray(questions) || questions.length === 0) return [];
  const groups = new Map();
  for (const question of questions) {
    if (!question || typeof question !== "object") continue;
    if (question.status && question.status !== "open") continue;
    const isApproval = isApprovalQuestion(question);
    const isRft = !isApproval && isReadyForTestQuestion(question);
    if (isApproval && isApprovalExpired(question, nowMs)) continue;
    const fields = resolveQuestionAttentionTargetFields(question);
    const gKey = questionAttentionGroupKey(fields);
    if (!gKey) continue;
    const itemState = isApproval ? "needs_approval" : "needs_input";
    const resolvedItemKind = isApproval ? "approval" : (isRft ? "ready_for_test" : "question");
    const expiryMs = isApproval ? parseApprovalExpiryMs(getApprovalExpiryValue(question)) : NaN;
    const itemExpiresAt = Number.isFinite(expiryMs) && expiryMs > 0 ? Math.round(expiryMs) : null;
    const title = typeof question.title === "string" && question.title.trim() ? question.title.trim() : null;
    const itemId = typeof question.id === "string" && question.id.trim() ? question.id.trim() : null;
    const itemSourceThreadKey = resolveQuestionSourceThreadKey(question);
    const lineageKeys = extractQuestionLineageKeys(question);
    const itemMeta = itemId
      ? (isApproval
        ? { approvalId: itemId, questionId: itemId, itemId, itemKind: "approval" }
        : { questionId: itemId, itemId, itemKind: resolvedItemKind })
      : { itemKind: resolvedItemKind };
    const member = {
      state: itemState,
      expiresAt: itemExpiresAt,
      count: 1,
      ...(title ? { label: title } : {}),
      ...itemMeta,
      sourceThreadKey: itemSourceThreadKey,
    };
    const existing = groups.get(gKey);
    if (existing) {
      existing.count += 1;
      if (isApproval) existing.hasApproval = true;
      else existing.hasInput = true;
      existing.state = existing.hasInput && existing.hasApproval
        ? "both"
        : existing.hasApproval
          ? "needs_approval"
          : "needs_input";
      existing.expiresAt = existing.expiresAt !== null && itemExpiresAt !== null
        ? Math.max(existing.expiresAt, itemExpiresAt)
        : null;
      existing.members.push(member);
      if (lineageKeys.length > 0) {
        existing.lineageKeys = Array.from(new Set([...(existing.lineageKeys ?? []), ...lineageKeys]));
      }
      if (itemId) existing.itemSourceThreadKeys[itemId] = itemSourceThreadKey;
    } else {
      groups.set(gKey, {
        ...fields,
        state: itemState,
        hasInput: !isApproval,
        hasApproval: isApproval,
        count: 1,
        expiresAt: itemExpiresAt,
        members: [member],
        ...(lineageKeys.length > 0 ? { lineageKeys } : {}),
        itemSourceThreadKeys: itemId ? { [itemId]: itemSourceThreadKey } : {},
        ...(title ? { label: title } : {}),
        ...(itemId
          ? (isApproval
            ? { approvalId: itemId, questionId: itemId, itemKind: "approval" }
            : { questionId: itemId, itemKind: resolvedItemKind })
          : { itemKind: resolvedItemKind }),
      });
    }
  }
  return [...groups.values()].map(({ hasInput, hasApproval, expiresAt, members, itemSourceThreadKeys, ...rest }) => {
    const hasItemSourceKeys = itemSourceThreadKeys && Object.keys(itemSourceThreadKeys).length > 0;
    const derivedSourceThreadKey = deriveGroupSourceThreadKey(
      hasItemSourceKeys ? itemSourceThreadKeys : null,
      members[0]?.sourceThreadKey ?? null,
    );
    return {
      ...rest,
      sourceThreadKey: derivedSourceThreadKey,
      ...(hasItemSourceKeys ? { itemSourceThreadKeys } : {}),
      ...(expiresAt !== null ? { expiresAt } : {}),
      ...(members.length > 1 ? { members } : {}),
    };
  });
}

function buildQuestionAttentionItemForTarget(questions, baseTarget, nowMs = Date.now()) {
  if (!Array.isArray(questions) || questions.length === 0 || !baseTarget) return null;
  let hasInput = false;
  let hasApproval = false;
  let count = 0;
  let expiresAt = null;
  let first = true;
  let label = null;
  let primaryMeta = {};
  const members = [];
  const itemSourceThreadKeys = {};
  const lineageSet = new Set();
  for (const question of questions) {
    if (!question || typeof question !== "object") continue;
    if (question.status && question.status !== "open") continue;
    const isApproval = isApprovalQuestion(question);
    const isRft = !isApproval && isReadyForTestQuestion(question);
    if (isApproval && isApprovalExpired(question, nowMs)) continue;
    const itemState = isApproval ? "needs_approval" : "needs_input";
    const resolvedItemKind = isApproval ? "approval" : (isRft ? "ready_for_test" : "question");
    const expiryMs = isApproval ? parseApprovalExpiryMs(getApprovalExpiryValue(question)) : NaN;
    const itemExpiresAt = Number.isFinite(expiryMs) && expiryMs > 0 ? Math.round(expiryMs) : null;
    const title = typeof question.title === "string" && question.title.trim() ? question.title.trim() : null;
    const itemId = typeof question.id === "string" && question.id.trim() ? question.id.trim() : null;
    const itemSourceThreadKey = resolveQuestionSourceThreadKey(question);
    for (const lk of extractQuestionLineageKeys(question)) lineageSet.add(lk);
    const itemMeta = itemId
      ? (isApproval
        ? { approvalId: itemId, questionId: itemId, itemId, itemKind: "approval" }
        : { questionId: itemId, itemId, itemKind: resolvedItemKind })
      : { itemKind: resolvedItemKind };
    if (isApproval) hasApproval = true;
    else hasInput = true;
    count += 1;
    if (first) {
      first = false;
      expiresAt = itemExpiresAt;
      label = title;
      primaryMeta = itemMeta;
    } else {
      expiresAt = expiresAt !== null && itemExpiresAt !== null
        ? Math.max(expiresAt, itemExpiresAt)
        : null;
    }
    if (itemId) itemSourceThreadKeys[itemId] = itemSourceThreadKey;
    members.push({
      state: itemState,
      expiresAt: itemExpiresAt,
      count: 1,
      ...(title ? { label: title } : {}),
      ...itemMeta,
      sourceThreadKey: itemSourceThreadKey,
    });
  }
  if (count === 0) return null;
  const state = hasInput && hasApproval ? "both" : hasApproval ? "needs_approval" : "needs_input";
  const hasItemSourceKeys = Object.keys(itemSourceThreadKeys).length > 0;
  const derivedSourceThreadKey = deriveGroupSourceThreadKey(
    hasItemSourceKeys ? itemSourceThreadKeys : null,
    members[0]?.sourceThreadKey ?? null,
  );
  return {
    ...baseTarget,
    sourceThreadKey: derivedSourceThreadKey,
    ...(hasItemSourceKeys ? { itemSourceThreadKeys } : {}),
    ...(lineageSet.size > 0 ? { lineageKeys: [...lineageSet] } : {}),
    state,
    count,
    ...(expiresAt !== null ? { expiresAt } : {}),
    ...(members.length > 1 ? { members } : {}),
    ...(label ? { label } : {}),
    ...primaryMeta,
  };
}

export function buildAdrAttentionItems(adrs) {
  if (!Array.isArray(adrs) || adrs.length === 0) return [];
  const items = [];
  for (const adr of adrs) {
    if (!isPendingAdrSignOff(adr)) continue;
    const fields = resolveQuestionAttentionTargetFields(adr);
    if (!fields) continue;
    const itemId = typeof adr.id === "string" && adr.id.trim() ? adr.id.trim() : null;
    const title = typeof adr.title === "string" && adr.title.trim() ? adr.title.trim() : null;
    const lineageKeys = extractQuestionLineageKeys(adr);
    items.push({
      ...fields,
      state: "needs_input",
      itemKind: "adr",
      ...(itemId ? { itemId } : {}),
      ...(title ? { label: title } : {}),
      ...(lineageKeys.length > 0 ? { lineageKeys } : {}),
      count: 1,
    });
  }
  return items;
}

export function selectDefaultPillTab({
  currentTab = null,
  approvalCount = 0,
  readyForTestCount = 0,
  questionCount = 0,
  adrCount = 0,
  activeCount = 0,
  waitingCount = 0,
  currentThreadRunning = false,
  hasOpenDetail = false,
  unfilteredApprovalCount = null,
  unfilteredReadyForTestCount = null,
  unfilteredQuestionCount = null,
  unfilteredAdrCount = null,
} = {}) {
  const effectiveActiveCount = activeCount > 0 ? activeCount : (currentThreadRunning ? 1 : 0);
  const counts = {
    approval: approvalCount,
    ready_for_test: readyForTestCount,
    input: questionCount,
    adr: adrCount,
    own: effectiveActiveCount,
    waiting: waitingCount,
  };
  const unfilteredCounts = {
    approval: unfilteredApprovalCount ?? approvalCount,
    ready_for_test: unfilteredReadyForTestCount ?? readyForTestCount,
    input: unfilteredQuestionCount ?? questionCount,
    adr: unfilteredAdrCount ?? adrCount,
    own: effectiveActiveCount,
    waiting: waitingCount,
  };
  if (currentTab && (hasOpenDetail || counts[currentTab] > 0 || unfilteredCounts[currentTab] > 0)) {
    return currentTab;
  }
  if (approvalCount > 0) return "approval";
  if (questionCount > 0) return "input";
  if (adrCount > 0) return "adr";
  if (readyForTestCount > 0) return "ready_for_test";
  if (effectiveActiveCount > 0) return "own";
  if (waitingCount > 0) return "waiting";
  if (unfilteredCounts.approval > 0) return "approval";
  if (unfilteredCounts.input > 0) return "input";
  if (unfilteredCounts.adr > 0) return "adr";
  if (unfilteredCounts.ready_for_test > 0) return "ready_for_test";
  return currentTab ?? "input";
}

// ChatView exposes the same work through its projection, background queue and
// active child shells. A task can acquire a child ID after it first appears.
const HOST_WORK_STATUSES = new Map([
  ["pending", "Pending"], ["preparing", "Preparing"], ["starting", "Starting"], ["queued", "Queued"],
  ["running", "Running"], ["in_progress", "Running"], ["waiting", "Waiting"], ["blocked", "Waiting"],
]);

export function collectHostWork(context) {
  const rows = new Map();
  const taskKeys = new Map();
  const kinds = { subagent: "Subagent", command: "Command", monitor: "Monitor", background_task: "Background task" };
  const add = (task, kind, taskId, childId, environmentId, title, status) => {
    const targetId = childId ?? task.sourceThreadId ?? context.threadId;
    const target = targetId && environmentId ? { environmentId, threadId: targetId } : null;
    const id = childId ? `host:child:${environmentId}:${childId}` : `host:task:${taskId}`;
    const previous = rows.get(id);
    if (taskId) taskKeys.set(taskId, id);
    const label = previous?.title || (typeof title === "string" ? title.trim() : "") || kinds[kind] || "Background task";
    const meta = [status, kinds[kind] ?? "Background task", environmentId].filter(Boolean).join(" · ");
    rows.set(id, { id, title: label, status, kind, hostWork: { meta, target } });
  };

  for (const agent of context.projectedSubagents ?? []) {
    const reopened = context.reopenedRemoteTaskIds?.has?.(agent.id) === true;
    const status = reopened ? "Running" : HOST_WORK_STATUSES.get(agent.status);
    if (!status) continue;
    add(agent, "subagent", agent.id, agent.remoteChild?.threadId ?? agent.childThreadId,
      agent.remoteChild?.environmentId ?? context.environmentId, agent.title || agent.remoteChild?.label, status);
    for (const member of agent.workflow?.agents ?? []) {
      if (member.state !== "running" && member.state !== "queued") continue;
      add(member, "subagent", `${agent.id}:${member.index}`, member.childThreadId,
        context.environmentId, member.label, member.state === "queued" ? "Queued" : "Running");
    }
  }
  for (const child of context.childSubagentShells ?? []) {
    const status = HOST_WORK_STATUSES.get(child.activityRunStatus ?? child.status ?? child.runtime?.status);
    if (status) add(child, "subagent", null, child.id, child.environmentId ?? context.environmentId, child.title, status);
  }
  for (const task of context.pendingBackgroundTasks ?? []) {
    const previous = rows.get(taskKeys.get(task.taskId));
    if (previous && (!task.childThreadId || previous.id.startsWith("host:child:"))) continue;
    if (previous) rows.delete(previous.id);
    add(task, task.kind, task.taskId, task.childThreadId, context.environmentId,
      previous?.title || task.description || task.command, task.needsUserAction ? "Waiting" : "Running");
  }
  const missing = (context.runningSubagentCount ?? 0) - [...rows.values()].filter((row) => row.kind === "subagent").length;
  if (missing > 0) {
    add({}, "subagent", "unresolved", null, context.environmentId,
      missing === 1 ? "1 active subagent" : `${missing} active subagents`, "Running");
  }
  return [...rows.values()];
}

const EMPTY_CONTEXT = Object.freeze({});
const UTF8_TEXT_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;

function utf8ByteLength(str) {
  if (UTF8_TEXT_ENCODER) {
    return UTF8_TEXT_ENCODER.encode(str).byteLength;
  }
  if (typeof Buffer !== "undefined" && typeof Buffer.byteLength === "function") {
    return Buffer.byteLength(str, "utf8");
  }
  return str.length;
}

/**
 * NativeBottomPill React component (hook-compatible with T3's React + jsx runtime).
 */
export function NativeBottomPill({
  React,
  jsx,
  createPortal = null,
  widgetId = "momento-dock",
  momentoOrigin,
  context = {},
  apiClient: explicitClient = null,
  hostApprovalsStore = getHostApprovalsStore(),
  voiceDockStore: explicitVoiceDockStore = null,
  attentionStore: explicitAttentionStore = null,
  pillStateStore: explicitPillStateStore = null,
  resolveThreadId = undefined,
  rightPanelBridge: explicitRightPanelBridge = null,
  onOpenRightPanel = null,
  onApprovalDecision = null,
  openThread = undefined,
  voiceDockActive = false,
  voiceDockRef = null,
  transcriptOpen = false,
  onVoiceDockKeyDown = null,
  onVisibilityChange = null,
  initialExpanded = false,
  initialTab = null,
  initialQuestions = null,
  initialIssues = null,
  initialAdrs = null,
  disableLiveUpdates = false,
  silentRetryDelays = REFRESH_SILENT_RETRY_DELAYS_MS,
  silentRetryJitterMs = REFRESH_SILENT_RETRY_JITTER_MS,
  silentRetryRandom = Math.random,
}) {
  const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React;
  const useMemoHook = typeof React.useMemo === "function" ? React.useMemo : (factory) => factory();
  const useLayoutEffectHook = typeof React.useLayoutEffect === "function" ? React.useLayoutEffect : useEffect;

  // Keep the latest context on a mutable ref so V8 never context-allocates the
  // full context object (which carries 11k+ threadTitles / threadProjectMeta maps)
  // into the shared closure scope retained across renders by useCallback hooks.
  const contextRef = useRef(context);
  contextRef.current = context;

  const chatKey = context.chatKey ?? null;
  const scope = context.scope ?? "thread";
  const isInboxPill = isInboxFilterScope(scope);
  const projectKey = context.projectKey ?? null;
  const threadId = context.threadId ?? null;
  const environmentId = context.environmentId ?? null;

  const getInboxFilterStorage = () => {
    try {
      if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
    } catch {
      // Ignore restricted localStorage access.
    }
    return null;
  };
  const [inboxSelectedProjects, setInboxSelectedProjects] = useState(() => (
    isInboxPill ? readPersistedInboxProjectFilter(getInboxFilterStorage()) : []
  ));
  const [inboxProjectPopoverOpen, setInboxProjectPopoverOpen] = useState(false);
  const [inboxProjectSearchQuery, setInboxProjectSearchQuery] = useState("");
  const [inboxProjectPopoverStyle, setInboxProjectPopoverStyle] = useState(null);
  const inboxProjectBtnRef = useRef(null);
  const inboxProjectPopoverRef = useRef(null);
  const inboxProjectSearchInputRef = useRef(null);
  const inboxProjectWasOpenRef = useRef(false);
  const [inboxFilterLocale, setInboxFilterLocale] = useState(() => {
    const browserLocale = typeof globalThis.document?.documentElement?.lang === "string" && globalThis.document.documentElement.lang.trim()
      ? globalThis.document.documentElement.lang
      : (typeof globalThis.navigator?.language === "string" ? globalThis.navigator.language : "en-GB");
    return readPersistedInboxFilterLocale(getInboxFilterStorage(), browserLocale);
  });
  const inboxFilterStrings = getInboxFilterStrings(inboxFilterLocale);
  const inboxSelectedProjectSet = useMemoHook(
    () => (isInboxPill ? new Set(inboxSelectedProjects) : new Set()),
    [isInboxPill, inboxSelectedProjects],
  );
  const hasActiveInboxProjectFilter = isInboxPill && inboxSelectedProjectSet.size > 0;
  useEffect(() => {
    if (!isInboxPill) {
      setInboxProjectPopoverOpen(false);
      setInboxProjectSearchQuery("");
      return;
    }
    setInboxSelectedProjects(readPersistedInboxProjectFilter(getInboxFilterStorage()));
  }, [isInboxPill]);
  useEffect(() => {
    if (!inboxProjectPopoverOpen) {
      setInboxProjectPopoverStyle(null);
      return undefined;
    }
    const updatePosition = () => {
      const btn = inboxProjectBtnRef.current;
      const win = globalThis.window;
      if (!btn || typeof btn.getBoundingClientRect !== "function" || !win) return;
      const rect = btn.getBoundingClientRect();
      const vw = Number(win.innerWidth) || 1280;
      const vh = Number(win.innerHeight) || 720;
      const pad = 8;
      const gap = 6;
      const width = Math.max(200, Math.min(296, vw - pad * 2));
      const desiredMaxH = 290;
      const spaceBelow = vh - rect.bottom - gap - pad;
      const spaceAbove = rect.top - gap - pad;
      const placeAbove = spaceBelow < 180 && spaceAbove > spaceBelow;
      const maxHeight = Math.max(120, Math.min(desiredMaxH, placeAbove ? spaceAbove : spaceBelow));
      const left = Math.max(pad, Math.min(rect.right - width, vw - width - pad));
      if (placeAbove) {
        setInboxProjectPopoverStyle({
          position: "fixed",
          bottom: `${Math.max(pad, vh - rect.top + gap)}px`,
          left: `${left}px`,
          width: `${width}px`,
          maxHeight: `${maxHeight}px`,
        });
      } else {
        setInboxProjectPopoverStyle({
          position: "fixed",
          top: `${Math.max(pad, rect.bottom + gap)}px`,
          left: `${left}px`,
          width: `${width}px`,
          maxHeight: `${maxHeight}px`,
        });
      }
    };
    updatePosition();
    const doc = globalThis.document;
    const win = globalThis.window;
    const onPointerDown = (event) => {
      const target = event?.target ?? null;
      if (!target) return;
      if (inboxProjectPopoverRef.current?.contains?.(target)) return;
      if (inboxProjectBtnRef.current?.contains?.(target)) return;
      setInboxProjectPopoverOpen(false);
    };
    const onKeyDown = (event) => {
      if (event?.key !== "Escape") return;
      event?.preventDefault?.();
      event?.stopPropagation?.();
      setInboxProjectPopoverOpen(false);
      inboxProjectBtnRef.current?.focus?.({ preventScroll: true });
    };
    const onScrollOrResize = () => updatePosition();
    doc?.addEventListener?.("pointerdown", onPointerDown, true);
    doc?.addEventListener?.("keydown", onKeyDown, true);
    win?.addEventListener?.("resize", onScrollOrResize);
    win?.addEventListener?.("scroll", onScrollOrResize, true);
    return () => {
      doc?.removeEventListener?.("pointerdown", onPointerDown, true);
      doc?.removeEventListener?.("keydown", onKeyDown, true);
      win?.removeEventListener?.("resize", onScrollOrResize);
      win?.removeEventListener?.("scroll", onScrollOrResize, true);
    };
  }, [inboxProjectPopoverOpen]);
  useLayoutEffectHook(() => {
    if (!inboxProjectPopoverOpen) {
      inboxProjectWasOpenRef.current = false;
      return undefined;
    }
    const justOpened = !inboxProjectWasOpenRef.current;
    inboxProjectWasOpenRef.current = true;
    if (!justOpened) return undefined;
    const focusSearch = () => {
      const input = inboxProjectSearchInputRef.current;
      if (!input || typeof input.focus !== "function") return;
      input.focus({ preventScroll: true });
    };
    focusSearch();
    const view = inboxProjectSearchInputRef.current?.ownerDocument?.defaultView ?? globalThis.window ?? globalThis;
    if (typeof view?.requestAnimationFrame !== "function") return undefined;
    let cancelled = false;
    let rafId = view.requestAnimationFrame(() => {
      rafId = null;
      if (cancelled) return;
      const doc = globalThis.document;
      const input = inboxProjectSearchInputRef.current;
      if (!input) return;
      const active = doc?.activeElement;
      if (active && active !== doc.body && !inboxProjectBtnRef.current?.contains?.(active)) return;
      focusSearch();
    });
    return () => {
      cancelled = true;
      if (rafId !== null) {
        view.cancelAnimationFrame?.(rafId);
        rafId = null;
      }
    };
  }, [inboxProjectPopoverOpen]);
  const handleToggleInboxProject = useCallback((projKey, event) => {
    event?.stopPropagation?.();
    setInboxSelectedProjects((prev) => {
      const next = toggleSelectedProjectKey(prev, projKey);
      writePersistedInboxProjectFilter(getInboxFilterStorage(), next);
      return next;
    });
  }, []);
  const handleClearInboxProjects = useCallback((event) => {
    event?.stopPropagation?.();
    setInboxSelectedProjects([]);
    writePersistedInboxProjectFilter(getInboxFilterStorage(), []);
  }, []);
  const handleSelectInboxFilterLocale = useCallback((nextLocale, event) => {
    event?.stopPropagation?.();
    const resolved = resolveInboxFilterLocale(nextLocale);
    setInboxFilterLocale(resolved);
    writePersistedInboxFilterLocale(getInboxFilterStorage(), resolved);
  }, []);

  const effectiveVoiceDockStore = explicitVoiceDockStore ?? getVoiceDockStore();
  const effectiveAttentionStore = explicitAttentionStore ?? getWidgetAttentionStore();
  const effectiveRightPanelBridge = explicitRightPanelBridge ?? getHostRightPanelBridge();

  const hostOrigin = typeof globalThis.window?.location?.origin === "string"
    && globalThis.window.location.origin !== "null"
    ? globalThis.window.location.origin
    : null;
  const allowedIconOrigins = useMemoHook(() => {
    const origins = [];
    if (typeof momentoOrigin === "string" && momentoOrigin.trim()) {
      try {
        origins.push(new URL(momentoOrigin).origin);
      } catch {
        // Ignore malformed momentoOrigin.
      }
    }
    if (hostOrigin && !origins.includes(hostOrigin)) {
      origins.push(hostOrigin);
    }
    return origins.length > 0 ? origins : null;
  }, [momentoOrigin, hostOrigin]);

  const client = useMemoHook(() => {
    if (explicitClient) return explicitClient;
    if (!momentoOrigin) return null;
    try {
      return getSharedMomentoApiClient(momentoOrigin);
    } catch {
      return null;
    }
  }, [explicitClient, momentoOrigin]);

  const effectivePillStore = useMemoHook(() => {
    if (explicitPillStateStore) return explicitPillStateStore;
    if (explicitClient) return getGlobalPillStateStoreForClient(explicitClient);
    return getGlobalPillStateStore(momentoOrigin || "default");
  }, [explicitPillStateStore, explicitClient, momentoOrigin]);

  const pillStoreKey = makeGlobalPillStoreKey({
    scope,
    chatKey,
    threadId,
    environmentId,
    projectKey,
    projectName: context?.projectName ?? null,
    projectId: context?.projectId ?? null,
    workspaceRoot: context?.workspaceRoot ?? null,
    workspacePath: context?.workspacePath ?? null,
    projectCwd: context?.projectCwd ?? null,
    cwd: context?.cwd ?? null,
  });
  // Collect all thread-chain keys supplied by the host context (ancestors, siblings,
  // descendants, child/subtask keys) so both the initial synchronous read and effects
  // match sub-thread items identically with zero flash.
  const hostThreadChainKeyList = [];
  if (scope !== "inbox") {
    const hostThreadChainKeySeen = new Set();
    for (const list of [
      context?.descendantThreadKeys,
      context?.threadChainKeys,
      context?.childThreadKeys,
      context?.subtaskThreadKeys,
      context?.ancestorThreadKeys,
      context?.siblingThreadKeys,
    ]) {
      if (!Array.isArray(list)) continue;
      for (const k of list) {
        if (typeof k === "string" && k.trim() && !hostThreadChainKeySeen.has(k.trim())) {
          hostThreadChainKeySeen.add(k.trim());
          hostThreadChainKeyList.push(k.trim());
        }
      }
    }
  }
  const hostDescendantThreadKeysSig = scope === "inbox" ? "" : hostThreadChainKeyList.join("\0");
  const pillStoreMetaRef = useRef(null);
  pillStoreMetaRef.current = {
    scope,
    chatKey,
    threadId,
    environmentId,
    projectKey,
    routedProjects: context?.routedProjects ?? EMPTY_LIST,
    subtaskThreadKeys: hostThreadChainKeyList.length > 0 ? hostThreadChainKeyList : EMPTY_LIST,
  };
  const deriveColdThreadFeedState = useCallback((sourceFeed, targetMeta) => {
    if (targetMeta?.scope !== "thread") return null;
    const allItems = sourceFeed?.allItems;
    if (!Array.isArray(allItems) || allItems.length === 0) return null;
    if (!targetMeta.threadId && !targetMeta.chatKey) return null;
    const tree = scopeItemsToThreadTree(allItems, {
      threadId: targetMeta.threadId ?? null,
      chatKey: targetMeta.chatKey ?? null,
      environmentId: targetMeta.environmentId ?? null,
      subtaskThreadKeys: Array.isArray(targetMeta.subtaskThreadKeys) ? targetMeta.subtaskThreadKeys : EMPTY_LIST,
    });
    const scopedItems = Array.isArray(tree.items) ? tree.items : EMPTY_LIST;
    const runningTasks = selectFeedTasks(scopedItems);
    const activeTasks = runningTasks.filter((i) => RUNNING_TASK_STATUSES.has(String(i.status ?? "").toLowerCase()));
    const waitingTasks = runningTasks.filter((i) => !RUNNING_TASK_STATUSES.has(String(i.status ?? "").toLowerCase()));
    if (scopedItems.length === 0 && activeTasks.length === 0 && waitingTasks.length === 0
      && (!Array.isArray(tree.activeTreeIssueIds) || tree.activeTreeIssueIds.length === 0)) {
      return null;
    }
    return {
      loaded: true,
      derived: true,
      project: sourceFeed.project ?? targetMeta.projectKey ?? null,
      projectThreadLink: sourceFeed.projectThreadLink ?? null,
      hasCompleteCounts: false,
      allItems,
      scopedItems,
      activeTasks,
      waitingTasks,
      treeThreadKeys: Array.isArray(tree.treeThreadKeys) ? tree.treeThreadKeys : EMPTY_LIST,
      activeTreeIssueIds: Array.isArray(tree.activeTreeIssueIds) ? tree.activeTreeIssueIds : EMPTY_LIST,
    };
  }, []);
  const readCachedPillEntry = useCallback((targetKey, targetMeta) => {
    const direct = effectivePillStore?.get?.(targetKey) ?? null;
    const inboxEntry = targetMeta?.scope === "thread"
      ? (effectivePillStore?.getInbox?.() ?? null)
      : null;
    const getSeededInboxQuestions = ({
      allowUnloaded = false,
      subtaskThreadKeys = EMPTY_LIST,
      issueIds = undefined,
    } = {}) => {
      if (!Array.isArray(inboxEntry?.rawQuestions)) return null;
      if (!allowUnloaded && !inboxEntry.questionsLoaded) return null;
      if (allowUnloaded && !inboxEntry.questionsLoaded && inboxEntry.rawQuestions.length === 0) return null;
      const targetChatKey = targetMeta?.chatKey ?? null;
      const routedProjects = [];
      const seenProjects = new Set();
      const addProject = (p) => {
        if (typeof p !== "string") return;
        const clean = p.trim();
        if (!clean) return;
        const lower = clean.toLowerCase();
        if (seenProjects.has(lower)) return;
        seenProjects.add(lower);
        routedProjects.push(clean);
      };
      if (targetChatKey && typeof effectiveAttentionStore?.getRoutedProjectsForChat === "function") {
        for (const p of effectiveAttentionStore.getRoutedProjectsForChat(targetChatKey) ?? EMPTY_LIST) addProject(p);
      }
      if (Array.isArray(targetMeta?.routedProjects)) {
        for (const p of targetMeta.routedProjects) addProject(p);
      }
      const routedTargets = Array.isArray(targetMeta?.routedTargets) && targetMeta.routedTargets.length > 0
        ? targetMeta.routedTargets
        : ((targetChatKey && typeof effectiveAttentionStore?.getRoutedTargetsForChat === "function")
          ? (effectiveAttentionStore.getRoutedTargetsForChat(targetChatKey) ?? EMPTY_LIST)
          : EMPTY_LIST);
      const effectiveSubtasks = Array.isArray(subtaskThreadKeys) && subtaskThreadKeys.length > 0
        ? subtaskThreadKeys
        : (Array.isArray(targetMeta?.subtaskThreadKeys) ? targetMeta.subtaskThreadKeys : EMPTY_LIST);
      return filterQuestionsByScope(inboxEntry.rawQuestions, {
        scope: "thread",
        projectKey: targetMeta.projectKey ?? null,
        projectAliases: Array.isArray(targetMeta?.projectAliases) && targetMeta.projectAliases.length > 0
          ? targetMeta.projectAliases
          : EMPTY_LIST,
        routedProjects: routedProjects.length > 0 ? routedProjects : EMPTY_LIST,
        routedTargets,
        threadId: targetMeta.threadId ?? null,
        chatKey: targetChatKey,
        environmentId: targetMeta.environmentId ?? null,
        subtaskThreadKeys: effectiveSubtasks,
        issueIds,
      });
    };
    const resolveDerivedFeed = () => {
      if (targetMeta?.scope !== "thread") return null;
      const sourceFeed = effectivePillStore?.findFeedWithItems?.(targetMeta.projectKey) ?? null;
      return sourceFeed ? deriveColdThreadFeedState(sourceFeed, targetMeta) : null;
    };
    if (direct) {
      const projectMismatch = targetMeta?.scope === "thread"
        && hasStoreProjectMismatch(direct.projectKey, targetMeta?.projectKey);
      const rawIssues = projectMismatch ? EMPTY_LIST : direct.rawIssues;
      const directFeedState = projectMismatch ? EMPTY_FEED_STATE : direct.feedState;
      const feedState = directFeedState?.loaded
        ? directFeedState
        : (resolveDerivedFeed() ?? directFeedState);
      let rawQuestions = direct.rawQuestions;
      let questionsLoaded = Boolean(direct.questionsLoaded);
      if (targetMeta?.scope === "thread") {
        const seeded = getSeededInboxQuestions({
          allowUnloaded: false,
          subtaskThreadKeys: feedState?.treeThreadKeys,
          issueIds: feedState?.activeTreeIssueIds,
        });
        if (Array.isArray(seeded)) {
          questionsLoaded = questionsLoaded || Boolean(inboxEntry?.questionsLoaded);
          if ((inboxEntry?.questionsUpdatedAt ?? 0) > (direct.questionsUpdatedAt ?? 0)) {
            // Inbox/SSE received a newer question while viewing another thread.
            const merged = mergeHydratedQuestions(seeded, rawQuestions);
            const seenIds = new Set(merged.map((q) => q?.id).filter(Boolean));
            const extras = Array.isArray(rawQuestions)
              ? rawQuestions.filter((q) => q?.id && !seenIds.has(q.id))
              : EMPTY_LIST;
            rawQuestions = extras.length > 0 ? [...merged, ...extras] : merged;
          } else {
            rawQuestions = mergeHydratedQuestions(rawQuestions, seeded);
          }
        }
      }
      const serverProjectIcons = projectMismatch ? null : direct.serverProjectIcons;
      if (
        projectMismatch
        || rawQuestions !== direct.rawQuestions
        || questionsLoaded !== direct.questionsLoaded
        || feedState !== direct.feedState
      ) {
        return {
          ...direct,
          projectKey: normaliseStoreProjectKey(targetMeta?.projectKey) ?? direct.projectKey,
          rawQuestions,
          rawIssues,
          feedState,
          questionsLoaded,
          serverProjectIcons,
          counts: computePillStoreCounts(rawQuestions, feedState),
          hasCachedItems: computeHasCachedItems(rawQuestions, feedState, rawIssues),
        };
      }
      return direct;
    }
    if (targetMeta?.scope === "thread") {
      const derivedFeedState = resolveDerivedFeed();
      const feedState = derivedFeedState ?? EMPTY_FEED_STATE;
      const seeded = getSeededInboxQuestions({
        allowUnloaded: true,
        subtaskThreadKeys: derivedFeedState?.treeThreadKeys,
        issueIds: derivedFeedState?.activeTreeIssueIds,
      });
      if (Array.isArray(seeded) || derivedFeedState) {
        const rawQuestions = Array.isArray(seeded) ? seeded : EMPTY_LIST;
        return {
          key: targetKey,
          scope: "thread",
          threadId: targetMeta.threadId ?? null,
          chatKey: targetMeta.chatKey ?? null,
          environmentId: targetMeta.environmentId ?? null,
          projectKey: normaliseStoreProjectKey(targetMeta.projectKey),
          rawQuestions,
          rawIssues: EMPTY_LIST,
          feedState,
          questionsLoaded: Boolean(inboxEntry?.questionsLoaded),
          serverProjectIcons: inboxEntry?.serverProjectIcons ?? null,
          counts: computePillStoreCounts(rawQuestions, feedState),
          hasCachedItems: computeHasCachedItems(rawQuestions, feedState, EMPTY_LIST),
        };
      }
    }
    return null;
  }, [effectivePillStore, effectiveAttentionStore, deriveColdThreadFeedState]);

  const hasExplicitInitialQuestions = Array.isArray(initialQuestions) && initialQuestions.length > 0;
  const hasExplicitInitialIssues = Array.isArray(initialIssues) && initialIssues.length > 0;
  const [expanded, setExpanded] = useState(Boolean(initialExpanded));
  const [activeTab, setActiveTab] = useState(initialTab);
  const [rawQuestions, setRawQuestions] = useState(() => {
    if (hasExplicitInitialQuestions) return initialQuestions;
    const cached = readCachedPillEntry(pillStoreKey, pillStoreMetaRef.current);
    return cached?.rawQuestions ?? (Array.isArray(initialQuestions) ? initialQuestions : EMPTY_LIST);
  });
  const [rawIssues, setRawIssues] = useState(() => {
    if (hasExplicitInitialIssues) return initialIssues;
    const cached = readCachedPillEntry(pillStoreKey, pillStoreMetaRef.current);
    return cached?.rawIssues ?? (Array.isArray(initialIssues) ? initialIssues : EMPTY_LIST);
  });
  const [feedState, setFeedState] = useState(() => {
    const cached = readCachedPillEntry(pillStoreKey, pillStoreMetaRef.current);
    return cached?.feedState ?? EMPTY_FEED_STATE;
  });
  const [serverProjectIcons, setServerProjectIcons] = useState(() => {
    const cached = readCachedPillEntry(pillStoreKey, pillStoreMetaRef.current);
    return cached?.serverProjectIcons ?? {};
  });
  const [resolvedIconDataUris, setResolvedIconDataUris] = useState(() => ({}));
  const [resolvedImageUrls, setResolvedImageUrls] = useState(() => ({}));
  const [lightbox, setLightbox] = useState(null);
  const [lightboxZoom, setLightboxZoom] = useState(() => createInitialZoomState());
  const [lightboxPanning, setLightboxPanning] = useState(false);
  const [failedIconUrls, setFailedIconUrls] = useState(() => new Set());
  const [mediaObjectUrls, setMediaObjectUrls] = useState(() => ({}));
  const [mediaLoadState, setMediaLoadState] = useState(() => ({}));
  const [taskSelection, setTaskSelection] = useState(null);
  const [expandedInputId, setExpandedInputId] = useState(null);
  const [expandedApprovalKey, setExpandedApprovalKey] = useState(null);
  const [attentionSeen, setAttentionSeen] = useState(() => readAttentionSeenMap());
  const markAttentionSeen = useCallback((rowId, revision) => {
    if (!rowId) return;
    const rev = String(revision ?? "");
    const stored = readAttentionSeenMap();
    delete stored[rowId];
    stored[rowId] = rev;
    writeAttentionSeenMap(stored);
    setAttentionSeen((prev) => {
      if (prev[rowId] === rev) return prev;
      const next = { ...prev, ...stored };
      delete next[rowId];
      next[rowId] = rev;
      return pruneAttentionSeenMap(next);
    });
  }, []);
  const [rawAdrs, setRawAdrs] = useState(() => (Array.isArray(initialAdrs) ? initialAdrs.map(normalizeAdrSummary).filter(Boolean) : EMPTY_LIST));
  const [adrsLoaded, setAdrsLoaded] = useState(() => Array.isArray(initialAdrs) || Boolean(disableLiveUpdates));
  const rawAdrsRef = useRef(rawAdrs);
  rawAdrsRef.current = rawAdrs;
  const adrsLoadedRef = useRef(adrsLoaded);
  adrsLoadedRef.current = adrsLoaded;
  const lastPrunedApprovalIdsSigRef = useRef(null);
  const [expandedAdrId, setExpandedAdrId] = useState(null);
  const [adrDetailById, setAdrDetailById] = useState(() => {
    const out = {};
    if (Array.isArray(initialAdrs)) {
      for (const item of initialAdrs) {
        if (item && typeof item === "object" && typeof item.body_markdown === "string") {
          const norm = normalizeAdrDetail(item);
          if (norm) out[norm.id] = norm;
        }
      }
    }
    return out;
  });
  const [adrHydratingId, setAdrHydratingId] = useState(null);
  const [adrHydrationError, setAdrHydrationError] = useState(null);
  const [adrCommentById, setAdrCommentById] = useState(() => ({}));
  const [adrReviewDraftById, setAdrReviewDraftById] = useState(() => ({}));
  const [adrActionError, setAdrActionError] = useState(null);
  const [adrActionNotice, setAdrActionNotice] = useState(null);
  const [adrSubmitting, setAdrSubmitting] = useState(false);
  const [adrQuestionDraftById, setAdrQuestionDraftById] = useState(() => ({}));
  const [adrQuestionSubmittingId, setAdrQuestionSubmittingId] = useState(null);
  const [adrQuestionErrorById, setAdrQuestionErrorById] = useState(() => ({}));
  const adrQuestionIdempotencyKeyByIdRef = useRef({});
  const expandedAdrIdRef = useRef(null);
  expandedAdrIdRef.current = expandedAdrId;
  const adrDetailByIdRef = useRef(adrDetailById);
  adrDetailByIdRef.current = adrDetailById;
  const adrReviewDraftByIdRef = useRef(adrReviewDraftById);
  adrReviewDraftByIdRef.current = adrReviewDraftById;
  const loadAdrDetailRef = useRef(null);
  const [questionsLoaded, setQuestionsLoaded] = useState(() => {
    if (hasExplicitInitialQuestions || Boolean(disableLiveUpdates)) return true;
    const cached = readCachedPillEntry(pillStoreKey, pillStoreMetaRef.current);
    return Boolean(cached?.questionsLoaded);
  });
  const pendingOpenTargetRef = useRef(null);
  const lastKnownThreadIdentityRef = useRef({ key: null, provider: null, model: null });
  const [hydratingQuestionIds, setHydratingQuestionIds] = useState(() => ({}));
  const [hydrationFailedById, setHydrationFailedById] = useState(() => ({}));
  const [hydrationRetryNonce, setHydrationRetryNonce] = useState(0);
  const lockedOpenTabRef = useRef(null);
  const [stepIndexByQuestionId, setStepIndexByQuestionId] = useState(() => ({}));
  const [attachmentsByQuestionId, setAttachmentsByQuestionId] = useState(() => ({}));
  const [dragActiveQuestionId, setDragActiveQuestionId] = useState(null);
  const [voicePendingId, setVoicePendingId] = useState(null);
  const [voiceRecordingTargetId, setVoiceRecordingTargetId] = useState(null);
  const [rightPanelAvailable, setRightPanelAvailable] = useState(() => {
    if (typeof onOpenRightPanel === "function") return true;
    try {
      return Boolean(effectiveRightPanelBridge?.isAvailable?.({ chatKey, origin: momentoOrigin }));
    } catch {
      return false;
    }
  });
  const [draftsByQuestionId, setDraftsByQuestionId] = useState(() => ({}));
  const [mdrModeByPromptKey, setMdrModeByPromptKey] = useState(() => ({}));
  const [mdrEditDraftByPromptKey, setMdrEditDraftByPromptKey] = useState(() => ({}));
  const mdrModalRef = useRef(null);
  const mdrEditorRef = useRef(null);
  const mdrTriggerElRef = useRef(null);
  const mdrWasModalOpenRef = useRef(false);
  const activeMdrEditKey = Object.entries(mdrModeByPromptKey).find(([, mode]) => mode === "edit")?.[0] ?? null;
  const isMdrEditModalOpen = Boolean(activeMdrEditKey);
  const cancelActiveMdrEditModal = useCallback((keyOverride = null) => {
    const targetKey = keyOverride || activeMdrEditKey;
    if (!targetKey) return;
    setMdrEditDraftByPromptKey((prev) => {
      if (!(targetKey in prev)) return prev;
      const next = { ...prev };
      delete next[targetKey];
      return next;
    });
    setMdrModeByPromptKey((prev) => (prev[targetKey] === "review" ? prev : { ...prev, [targetKey]: "review" }));
  }, [activeMdrEditKey]);
  const [mdrPendingByPromptKey, setMdrPendingByPromptKey] = useState(() => ({}));
  const [mdrCommentInputByPromptKey, setMdrCommentInputByPromptKey] = useState(() => ({}));
  const [mdrGeneralQuoteByPromptKey, setMdrGeneralQuoteByPromptKey] = useState(() => ({}));
  const [mdrEditingCommentByPromptKey, setMdrEditingCommentByPromptKey] = useState(() => ({}));
  const [mdrActiveCommentByPromptKey, setMdrActiveCommentByPromptKey] = useState(() => ({}));
  const [errorByQuestionId, setErrorByQuestionId] = useState(() => ({}));
  const [draftErrorByQuestionId, setDraftErrorByQuestionId] = useState(() => ({}));
  const [approvalReasonsById, setApprovalReasonsById] = useState(() => ({}));
  const [durationSecsById, setDurationSecsById] = useState(() => ({}));
  const [durationInputById, setDurationInputById] = useState(() => ({}));
  const [durationErrorById, setDurationErrorById] = useState(() => ({}));
  const [memoryBytesById, setMemoryBytesById] = useState(() => ({}));
  const [memoryInputById, setMemoryInputById] = useState(() => ({}));
  const [memoryErrorById, setMemoryErrorById] = useState(() => ({}));
  const [cpuMillisById, setCpuMillisById] = useState(() => ({}));
  const [cpuInputById, setCpuInputById] = useState(() => ({}));
  const [cpuErrorById, setCpuErrorById] = useState(() => ({}));
  const suppressNextApproveRef = useRef(new Set());
  const approvePointerDownRef = useRef(new Set());
  const [grantScopeById, setGrantScopeById] = useState(() => ({}));
  // Ephemeral secret_intake state — NEVER persisted to drafts, localStorage, or Momento.
  const [secretValuesById, setSecretValuesById] = useState(() => ({}));
  const [secretFileMetaById, setSecretFileMetaById] = useState(() => ({}));
  const [secretRevealedById, setSecretRevealedById] = useState(() => ({}));
  const [secretFileErrorById, setSecretFileErrorById] = useState(() => ({}));
  const [secretReceiptsById, setSecretReceiptsById] = useState(() => ({}));
  const secretValuesByIdRef = useRef({});
  const secretFileMetaByIdRef = useRef({});
  const secretFileReadTokenRef = useRef(0);
  secretValuesByIdRef.current = secretValuesById;
  secretFileMetaByIdRef.current = secretFileMetaById;
  const wipeSecretInputForQuestion = useCallback((qid) => {
    secretFileReadTokenRef.current += 1;
    setSecretValuesById((prev) => {
      if (!(qid in prev)) return prev;
      const next = { ...prev };
      delete next[qid];
      return next;
    });
    setSecretFileMetaById((prev) => {
      if (!(qid in prev)) return prev;
      const next = { ...prev };
      delete next[qid];
      return next;
    });
    setSecretRevealedById((prev) => {
      if (!(qid in prev)) return prev;
      const next = { ...prev };
      delete next[qid];
      return next;
    });
    setSecretFileErrorById((prev) => {
      if (!(qid in prev)) return prev;
      const next = { ...prev };
      delete next[qid];
      return next;
    });
    if (secretValuesByIdRef.current && qid in secretValuesByIdRef.current) {
      delete secretValuesByIdRef.current[qid];
    }
    if (secretFileMetaByIdRef.current && qid in secretFileMetaByIdRef.current) {
      delete secretFileMetaByIdRef.current[qid];
    }
  }, []);
  useEffect(() => () => {
    secretFileReadTokenRef.current += 1;
    secretValuesByIdRef.current = {};
    secretFileMetaByIdRef.current = {};
  }, []);
  useEffect(() => {
    const activeIds = new Set(rawQuestions.map((item) => item?.id).filter(Boolean));
    for (const qid of Object.keys(secretValuesByIdRef.current ?? {})) {
      if (!activeIds.has(qid)) wipeSecretInputForQuestion(qid);
    }
    for (const qid of Object.keys(secretFileMetaByIdRef.current ?? {})) {
      if (!activeIds.has(qid)) wipeSecretInputForQuestion(qid);
    }
  }, [rawQuestions, wipeSecretInputForQuestion]);
  const [uiLocale, setUiLocale] = useState(() => readPersistedUiLocale());
  const pillCopy = getPillCopy(uiLocale);
  const [submittingById, setSubmittingById] = useState(() => ({}));
  const [submittingHostDecisionById, setSubmittingHostDecisionById] = useState(() => ({}));
  const [approvalError, setApprovalError] = useState(null);
  const errorMessage = approvalError?.key === expandedApprovalKey ? approvalError?.message : null;
  const [loadError, setLoadError] = useState(null);
  const [streamError, setStreamError] = useState(null);
  const streamErrorIsAuthRef = useRef(false);
  const effectiveLoadError = loadError ?? streamError;
  const [retrying, setRetrying] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [isCollapsing, setIsCollapsing] = useState(false);
  const [motionStage, setMotionStage] = useState("closed");
  const motionTimerRef = useRef(null);

  const fileInputRef = useRef(null);
  const composerTextareaRef = useRef(null);
  const lightboxDialogRef = useRef(null);
  const lightboxCloseBtnRef = useRef(null);
  const lightboxZoomOutBtnRef = useRef(null);
  const lightboxZoomResetBtnRef = useRef(null);
  const lightboxZoomInBtnRef = useRef(null);
  const lightboxPrevBtnRef = useRef(null);
  const lightboxNextBtnRef = useRef(null);
  const lightboxViewportRef = useRef(null);
  const lightboxImgRef = useRef(null);
  const lightboxZoomRef = useRef(lightboxZoom);
  const lightboxPanDragRef = useRef(null);
  const lightboxSuppressBackdropClickRef = useRef(false);
  const lightboxPrevFocusRef = useRef(null);
  const lightboxOpenRef = useRef(false);
  lightboxZoomRef.current = lightboxZoom;
  const attachmentLocalSeqRef = useRef(0);
  const fetchedIconAttemptedRef = useRef(new Set());
  const fetchedImageAttemptedRef = useRef(new Set());
  const imageObjectUrlsRef = useRef(new Map());
  const imageAbortByUrlRef = useRef(new Map());
  const lastImageContextKeyRef = useRef(null);
  const hydratingQuestionAttemptedRef = useRef(new Set());
  const hydratingQuestionAbortRef = useRef(new Map());
  const mediaObjectUrlsRef = useRef(new Map());
  const mediaAbortByUrlRef = useRef(new Map());
  const mediaLoadStateRef = useRef(new Map());
  const voiceTargetIdRef = useRef(null);
  const failedVoiceTargetRef = useRef(null);
  const draftSaveTimersRef = useRef(new Map());
  const draftRetryTimersRef = useRef(new Map());
  const draftSaveQueueByQuestionRef = useRef(new Map());
  const terminalDraftQuestionIdsRef = useRef(new Set());
  const pendingDraftMetaByPromptRef = useRef(new Map());
  const activeFocusedPromptRef = useRef(null);
  const dirtyPromptsRef = useRef(new Set());
  const draftMutationSeqRef = useRef(0);
  const draftRequestSeqRef = useRef(0);
  const draftClientIdRef = useRef(
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `t3-pill-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
  );
  const lastLocalDraftSeqByPromptRef = useRef(new Map());
  const persistPromptDraftRef = useRef(null);
  const draftsByQuestionIdRef = useRef(draftsByQuestionId);
  draftsByQuestionIdRef.current = draftsByQuestionId;
  const approvalReasonsByIdRef = useRef(approvalReasonsById);
  approvalReasonsByIdRef.current = approvalReasonsById;
  const approvalReasonSaveTimersRef = useRef(new Map());
  const approvalReasonRetryTimersRef = useRef(new Map());
  const approvalReasonRetryAttemptsRef = useRef(new Map());
  const approvalReasonPendingMetaRef = useRef(new Map());
  const approvalReasonSaveSeqRef = useRef(new Map());
  const lastLocalApprovalReasonSeqRef = useRef(new Map());
  const dirtyApprovalReasonIdsRef = useRef(new Set());
  const activeFocusedApprovalIdRef = useRef(null);

  const cancelApprovalReasonDraftTimer = useCallback((questionId) => {
    if (!questionId) return;
    const timerId = approvalReasonSaveTimersRef.current.get(questionId);
    if (timerId) {
      clearTimeout(timerId);
      approvalReasonSaveTimersRef.current.delete(questionId);
    }
    const retryId = approvalReasonRetryTimersRef.current.get(questionId);
    if (retryId) {
      clearTimeout(retryId);
      approvalReasonRetryTimersRef.current.delete(questionId);
    }
    approvalReasonRetryAttemptsRef.current.delete(questionId);
    approvalReasonPendingMetaRef.current.delete(questionId);
  }, []);

  const clearApprovalReasonDraft = useCallback((questionId) => {
    if (!questionId) return;
    cancelApprovalReasonDraftTimer(questionId);
    approvalReasonSaveSeqRef.current.set(questionId, (approvalReasonSaveSeqRef.current.get(questionId) ?? 0) + 1);
    lastLocalApprovalReasonSeqRef.current.delete(questionId);
    dirtyApprovalReasonIdsRef.current.delete(questionId);
    clearLocalApprovalReasonDraft(questionId);
    setApprovalReasonsById((prev) => {
      if (!(questionId in prev)) return prev;
      const next = { ...prev };
      delete next[questionId];
      approvalReasonsByIdRef.current = next;
      return next;
    });
  }, [cancelApprovalReasonDraftTimer]);

  const sendApprovalReasonServerDraft = useCallback((question, promptId, rawText, { keepalive = false } = {}) => {
    if (!question?.id || !promptId || !canSyncApprovalReasonDraftToServer(question)) return;
    if (!client || typeof client.saveQuestionDraft !== "function") return;
    if (inFlightSubmitIdsRef.current.has(question.id) || terminalDraftQuestionIdsRef.current.has(question.id)) return;
    const trimmed = typeof rawText === "string" ? rawText.trim() : "";
    const saveSeq = (approvalReasonSaveSeqRef.current.get(question.id) ?? 0) + 1;
    approvalReasonSaveSeqRef.current.set(question.id, saveSeq);
    const payload = {
      [promptId]: trimmed
        ? { selected_option_ids: [], selected_labels: [], free_text: trimmed }
        : null,
    };
    const clientSeq = draftRequestSeqRef.current + 1;
    draftRequestSeqRef.current = clientSeq;
    Promise.resolve(client.saveQuestionDraft(question.id, payload, {
      merge: true,
      clientId: draftClientIdRef.current,
      clientSeq,
      ...(keepalive ? { keepalive: true } : {}),
    }))
      .then((updatedQuestion) => {
        if (updatedQuestion === null) {
          terminalDraftQuestionIdsRef.current.add(question.id);
          dirtyApprovalReasonIdsRef.current.delete(question.id);
          clearLocalApprovalReasonDraft(question.id);
          cancelApprovalReasonDraftTimer(question.id);
          return;
        }
        if (approvalReasonSaveSeqRef.current.get(question.id) !== saveSeq) return;
        draftMutationSeqRef.current += 1;
        const completionSeq = draftMutationSeqRef.current;
        if (!approvalReasonSaveTimersRef.current.has(question.id)) {
          dirtyApprovalReasonIdsRef.current.delete(question.id);
          lastLocalApprovalReasonSeqRef.current.set(question.id, completionSeq);
          approvalReasonRetryAttemptsRef.current.delete(question.id);
          approvalReasonPendingMetaRef.current.delete(question.id);
          // Once the server confirms the save (or clear), remove the local copy so
          // server state wins on reopen and across devices.
          clearLocalApprovalReasonDraft(question.id);
        }
        if (updatedQuestion && typeof updatedQuestion === "object" && updatedQuestion.id === question.id) {
          const nextDrafts = updatedQuestion.draft_answers ?? null;
          rawQuestionsRef.current = rawQuestionsRef.current.map((q) => (
            q?.id === question.id ? { ...q, draft_answers: nextDrafts } : q
          ));
        }
      })
      .catch((err) => {
        if (approvalReasonSaveSeqRef.current.get(question.id) !== saveSeq) return;
        const status = typeof err?.status === "number" ? err.status : null;
        if (status === 409) {
          terminalDraftQuestionIdsRef.current.add(question.id);
          clearApprovalReasonDraft(question.id);
          return;
        }
        if (status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429) {
          approvalReasonRetryAttemptsRef.current.delete(question.id);
          approvalReasonPendingMetaRef.current.delete(question.id);
          return;
        }
        // Transient/500 failure: keep the local pending buffer / cleared tombstone and retry with backoff.
        const pendingMeta = approvalReasonPendingMetaRef.current.get(question.id);
        const savedAtMs = pendingMeta?.savedAtMs ?? Date.now();
        writeLocalApprovalReasonDraft(
          question.id,
          trimmed ? rawText : "",
          savedAtMs,
          { cleared: !trimmed },
        );
        const attempts = approvalReasonRetryAttemptsRef.current.get(question.id) ?? 0;
        if (
          attempts < 4
          && !inFlightSubmitIdsRef.current.has(question.id)
          && !terminalDraftQuestionIdsRef.current.has(question.id)
          && isMountedRef.current
        ) {
          approvalReasonRetryAttemptsRef.current.set(question.id, attempts + 1);
          const baseDelayMs = Math.min(4000, 500 * (2 ** attempts));
          const retryAfterMs = typeof err?.retryAfterMs === "number" && Number.isFinite(err.retryAfterMs) && err.retryAfterMs > 0
            ? Math.min(30000, err.retryAfterMs)
            : 0;
          const delayMs = Math.max(baseDelayMs, retryAfterMs);
          const retryId = setTimeout(() => {
            approvalReasonRetryTimersRef.current.delete(question.id);
            const meta = approvalReasonPendingMetaRef.current.get(question.id);
            if (!meta) return;
            sendApprovalReasonServerDraft(meta.question, meta.promptId, meta.text);
          }, delayMs);
          retryId?.unref?.();
          approvalReasonRetryTimersRef.current.set(question.id, retryId);
        }
      });
  }, [cancelApprovalReasonDraftTimer, clearApprovalReasonDraft, client]);

  const scheduleApprovalReasonServerDraftSave = useCallback((question, reasonText, savedAtMs = Date.now()) => {
    if (!question?.id || !canSyncApprovalReasonDraftToServer(question)) return;
    if (!client || typeof client.saveQuestionDraft !== "function") return;
    if (inFlightSubmitIdsRef.current.has(question.id) || terminalDraftQuestionIdsRef.current.has(question.id)) return;
    const resolved = resolveApprovalOptions(question);
    if (!resolved?.promptId) return;
    cancelApprovalReasonDraftTimer(question.id);
    dirtyApprovalReasonIdsRef.current.add(question.id);
    approvalReasonPendingMetaRef.current.set(question.id, {
      question,
      promptId: resolved.promptId,
      text: reasonText,
      savedAtMs,
    });
    const timerId = setTimeout(() => {
      approvalReasonSaveTimersRef.current.delete(question.id);
      if (inFlightSubmitIdsRef.current.has(question.id) || terminalDraftQuestionIdsRef.current.has(question.id)) return;
      const latestText = approvalReasonsByIdRef.current[question.id] ?? reasonText ?? "";
      const meta = approvalReasonPendingMetaRef.current.get(question.id);
      if (meta) meta.text = latestText;
      sendApprovalReasonServerDraft(question, resolved.promptId, latestText);
    }, DEFAULT_DRAFT_SAVE_DEBOUNCE_MS);
    timerId?.unref?.();
    approvalReasonSaveTimersRef.current.set(question.id, timerId);
  }, [cancelApprovalReasonDraftTimer, client, sendApprovalReasonServerDraft]);

  const flushPendingApprovalReasonDrafts = useCallback(({ keepalive = false } = {}) => {
    for (const [questionId, meta] of [...approvalReasonPendingMetaRef.current.entries()]) {
      if (!meta || terminalDraftQuestionIdsRef.current.has(questionId) || inFlightSubmitIdsRef.current.has(questionId)) continue;
      const debounceId = approvalReasonSaveTimersRef.current.get(questionId);
      if (debounceId) {
        clearTimeout(debounceId);
        approvalReasonSaveTimersRef.current.delete(questionId);
      }
      const retryId = approvalReasonRetryTimersRef.current.get(questionId);
      if (retryId) {
        clearTimeout(retryId);
        approvalReasonRetryTimersRef.current.delete(questionId);
      }
      const latestText = Object.prototype.hasOwnProperty.call(approvalReasonsByIdRef.current, questionId)
        ? approvalReasonsByIdRef.current[questionId]
        : (meta.text ?? "");
      const trimmed = typeof latestText === "string" ? latestText.trim() : "";
      writeLocalApprovalReasonDraft(
        questionId,
        trimmed ? latestText : "",
        meta.savedAtMs ?? Date.now(),
        { cleared: !trimmed },
      );
      sendApprovalReasonServerDraft(meta.question, meta.promptId, latestText, { keepalive });
    }
  }, [sendApprovalReasonServerDraft]);

  const updateApprovalReasonDraft = useCallback((question, val) => {
    if (!question?.id) return;
    const text = typeof val === "string" ? val : "";
    const nowMs = Date.now();
    const canSync = canSyncApprovalReasonDraftToServer(question);
    draftMutationSeqRef.current += 1;
    lastLocalApprovalReasonSeqRef.current.set(question.id, draftMutationSeqRef.current);
    const nextMap = { ...approvalReasonsByIdRef.current, [question.id]: text };
    approvalReasonsByIdRef.current = nextMap;
    setApprovalReasonsById(nextMap);
    if (text.trim()) {
      writeLocalApprovalReasonDraft(question.id, text, nowMs, { cleared: false });
    } else if (canSync) {
      // Keep a local cleared tombstone until the server confirms deletion.
      writeLocalApprovalReasonDraft(question.id, "", nowMs, { cleared: true });
    } else {
      clearLocalApprovalReasonDraft(question.id);
    }
    if (canSync) {
      scheduleApprovalReasonServerDraftSave(question, text, nowMs);
    }
  }, [scheduleApprovalReasonServerDraftSave]);

  // A route change can unmount the pane before blur, pagehide or a PUT resolves.
  // Keep unsent edits in this tab until the matching save is acknowledged.
  const preservePendingDrafts = useCallback(() => {
    for (const [key, { question, prompt }] of pendingDraftMetaByPromptRef.current) {
      if (!dirtyPromptsRef.current.has(key) || terminalDraftQuestionIdsRef.current.has(question.id)) continue;
      const draft = draftsByQuestionIdRef.current[question.id]?.[prompt.id];
      if (draft) writeLocalDraftFallback(question.id, prompt.id, draft);
    }
  }, []);

  useEffect(() => {
    pruneLocalApprovalReasonDrafts();
    return () => {
      preservePendingDrafts();
      flushPendingApprovalReasonDrafts({ keepalive: true });
      for (const timerId of draftSaveTimersRef.current.values()) {
        clearTimeout(timerId);
      }
      draftSaveTimersRef.current.clear();
      for (const timerId of approvalReasonSaveTimersRef.current.values()) {
        clearTimeout(timerId);
      }
      approvalReasonSaveTimersRef.current.clear();
      for (const timerId of approvalReasonRetryTimersRef.current.values()) {
        clearTimeout(timerId);
      }
      approvalReasonRetryTimersRef.current.clear();
      for (const timerId of draftRetryTimersRef.current.values()) {
        clearTimeout(timerId);
      }
      draftRetryTimersRef.current.clear();
      for (const entry of draftSaveQueueByQuestionRef.current.values()) {
        entry?.inFlightController?.abort?.();
      }
      draftSaveQueueByQuestionRef.current.clear();
      terminalDraftQuestionIdsRef.current.clear();
      pendingDraftMetaByPromptRef.current.clear();
    };
  }, []);

  const cancelDraftTimersForQuestion = useCallback((questionId) => {
    if (!questionId) return;
    const prefix = `${questionId}:`;
    for (const [key, timerId] of draftSaveTimersRef.current.entries()) {
      if (key.startsWith(prefix)) {
        clearTimeout(timerId);
        draftSaveTimersRef.current.delete(key);
      }
    }
    const retryTimer = draftRetryTimersRef.current.get(questionId);
    if (retryTimer) {
      clearTimeout(retryTimer);
      draftRetryTimersRef.current.delete(questionId);
    }
    const existingQueue = draftSaveQueueByQuestionRef.current.get(questionId);
    existingQueue?.inFlightController?.abort?.();
    draftSaveQueueByQuestionRef.current.delete(questionId);
    for (const key of [...pendingDraftMetaByPromptRef.current.keys()]) {
      if (key.startsWith(prefix)) {
        pendingDraftMetaByPromptRef.current.delete(key);
      }
    }
    for (const key of [...dirtyPromptsRef.current]) {
      if (key.startsWith(prefix)) {
        dirtyPromptsRef.current.delete(key);
      }
    }
    for (const key of [...lastLocalDraftSeqByPromptRef.current.keys()]) {
      if (key.startsWith(prefix)) {
        lastLocalDraftSeqByPromptRef.current.delete(key);
      }
    }
  }, []);

  const pauseDraftTimersForQuestion = useCallback((questionId) => {
    if (!questionId) return [];
    const prefix = `${questionId}:`;
    const paused = [];
    const seenPromptIds = new Set();
    for (const [key, timerId] of draftSaveTimersRef.current.entries()) {
      if (key.startsWith(prefix)) {
        clearTimeout(timerId);
        draftSaveTimersRef.current.delete(key);
        const meta = pendingDraftMetaByPromptRef.current.get(key);
        if (meta && !seenPromptIds.has(meta.prompt.id)) {
          seenPromptIds.add(meta.prompt.id);
          paused.push(meta);
        }
      }
    }
    const retryTimer = draftRetryTimersRef.current.get(questionId);
    if (retryTimer) {
      clearTimeout(retryTimer);
      draftRetryTimersRef.current.delete(questionId);
    }
    const queueEntry = draftSaveQueueByQuestionRef.current.get(questionId);
    if (queueEntry) {
      for (const [promptId, item] of queueEntry.pendingPrompts.entries()) {
        if (!seenPromptIds.has(promptId)) {
          seenPromptIds.add(promptId);
          paused.push({ question: item.question, prompt: item.prompt });
        }
      }
      queueEntry.pendingPrompts.clear();
    }
    for (const key of dirtyPromptsRef.current) {
      if (!key.startsWith(prefix)) continue;
      const meta = pendingDraftMetaByPromptRef.current.get(key);
      if (meta && !seenPromptIds.has(meta.prompt.id)) {
        seenPromptIds.add(meta.prompt.id);
        paused.push(meta);
      }
    }
    return paused;
  }, []);

  const mergeServerDraftsIntoState = useCallback((questionsList, { forceClear = false, minPromptSeq = null } = {}) => {
    if (!Array.isArray(questionsList) || questionsList.length === 0) return;
    const sameStringArray = (a, b) => {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i += 1) {
        if (a[i] !== b[i]) return false;
      }
      return true;
    };
    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    const activeTa = composerTextareaRef.current;
    const domFocusedQuestionId = activeEl && activeTa && activeEl === activeTa
      ? (activeEl.getAttribute?.("data-t3-pill-question-id") ?? activeEl.dataset?.t3PillQuestionId ?? null)
      : null;
    const domFocusedPromptId = activeEl && activeTa && activeEl === activeTa
      ? (activeEl.getAttribute?.("data-t3-pill-prompt-id") ?? activeEl.dataset?.t3PillPromptId ?? null)
      : null;
    const fallbackMapsByQuestion = new Map();
    const toRehydrateFlush = [];
    for (const question of questionsList) {
      if (!question?.id || inFlightSubmitIdsRef.current.has(question.id)) continue;
      const prompts = Array.isArray(question.prompts) ? question.prompts : EMPTY_LIST;
      if (prompts.length === 0) continue;
      const hasServerDraftMap = Boolean(
        question.draft_answers
        && typeof question.draft_answers === "object"
        && !Array.isArray(question.draft_answers)
        && Object.keys(question.draft_answers).length > 0,
      );
      const serverTs = parseServerDraftTimestampMs(question);
      const fallbackByPrompt = new Map();
      for (const prompt of prompts) {
        if (!prompt || typeof prompt.id !== "string") continue;
        const promptKey = `${question.id}:${prompt.id}`;
        const fb = readLocalDraftFallback(question.id, prompt.id);
        if (!fb) continue;
        const hasServerForPrompt = hasServerDraftMap && Boolean(question.draft_answers[prompt.id]);
        if (!hasServerForPrompt || (fb.savedAtMs > 0 && (serverTs === 0 || fb.savedAtMs > serverTs))) {
          fallbackByPrompt.set(prompt.id, fb.draft);
          const focused = activeFocusedPromptRef.current;
          const isFocused = (focused && focused.questionId === question.id && focused.promptId === prompt.id)
            || (domFocusedQuestionId === question.id && domFocusedPromptId === prompt.id);
          const localSeq = lastLocalDraftSeqByPromptRef.current.get(promptKey) ?? 0;
          const blockedByMinSeq = typeof minPromptSeq === "number" && localSeq > minPromptSeq;
          if (!isFocused && !dirtyPromptsRef.current.has(promptKey) && !blockedByMinSeq) {
            toRehydrateFlush.push({ question, prompt, draft: fb.draft });
          }
        } else if (serverTs > 0 && fb.savedAtMs <= serverTs) {
          clearLocalDraftFallback(question.id, prompt.id);
        }
      }
      if (fallbackByPrompt.size > 0) {
        fallbackMapsByQuestion.set(question.id, fallbackByPrompt);
      }
    }
    setDraftsByQuestionId((prev) => {
      let next = null;
      for (const question of questionsList) {
        if (!question?.id || inFlightSubmitIdsRef.current.has(question.id)) continue;
        const prompts = Array.isArray(question.prompts) ? question.prompts : EMPTY_LIST;
        if (prompts.length === 0) continue;
        const hasServerDraftMap = Boolean(
          question.draft_answers
          && typeof question.draft_answers === "object"
          && !Array.isArray(question.draft_answers)
          && Object.keys(question.draft_answers).length > 0,
        );
        const fallbackByPrompt = fallbackMapsByQuestion.get(question.id) ?? null;
        const hasFallbackForQuestion = Boolean(fallbackByPrompt && fallbackByPrompt.size > 0);
        const hasLocalEntry = Object.prototype.hasOwnProperty.call(prev, question.id);
        if (!hasServerDraftMap && !hasFallbackForQuestion && !(forceClear && hasLocalEntry)) continue;

        const hydrated = hydrateDraftsFromQuestion(question);
        const baseQDraft = prev[question.id] ?? createInitialDrafts(question);
        let qChanged = !hasLocalEntry && (hasServerDraftMap || hasFallbackForQuestion);
        let nextQDraft = qChanged ? { ...baseQDraft } : null;

        for (const prompt of prompts) {
          if (!prompt || typeof prompt.id !== "string") continue;
          const promptKey = `${question.id}:${prompt.id}`;
          const focused = activeFocusedPromptRef.current;
          if (
            (focused && focused.questionId === question.id && focused.promptId === prompt.id)
            || (domFocusedQuestionId === question.id && domFocusedPromptId === prompt.id)
          ) {
            continue;
          }
          if (dirtyPromptsRef.current.has(promptKey)) {
            continue;
          }
          if (typeof minPromptSeq === "number") {
            const localSeq = lastLocalDraftSeqByPromptRef.current.get(promptKey) ?? 0;
            if (localSeq > minPromptSeq) {
              continue;
            }
          }
          const hasFallback = Boolean(fallbackByPrompt?.has(prompt.id));
          const incoming = hasFallback
            ? fallbackByPrompt.get(prompt.id)
            : (hydrated[prompt.id] ?? { selectedOptionIds: [], freeText: "" });
          const current = baseQDraft[prompt.id] ?? { selectedOptionIds: [], freeText: "" };
          const changed = !sameStringArray(current.selectedOptionIds ?? [], incoming.selectedOptionIds ?? [])
            || (current.freeText ?? "") !== (incoming.freeText ?? "")
            || JSON.stringify(current.markdownReview ?? null) !== JSON.stringify(incoming.markdownReview ?? null);
          if (changed) {
            if (!nextQDraft) nextQDraft = { ...baseQDraft };
            nextQDraft[prompt.id] = incoming;
            qChanged = true;
          }
        }
        if (qChanged && nextQDraft) {
          if (!next) next = { ...prev };
          next[question.id] = nextQDraft;
        }
      }
      if (next) {
        draftsByQuestionIdRef.current = next;
        return next;
      }
      return prev;
    });
    if (toRehydrateFlush.length > 0 && typeof persistPromptDraftRef.current === "function") {
      for (const item of toRehydrateFlush) {
        persistPromptDraftRef.current(item.question, item.prompt, item.draft);
      }
    }
    setApprovalReasonsById((prev) => {
      let next = null;
      for (const question of questionsList) {
        if (!question?.id || inFlightSubmitIdsRef.current.has(question.id)) continue;
        if (!isApprovalQuestion(question)) continue;
        if (activeFocusedApprovalIdRef.current === question.id) continue;
        if (dirtyApprovalReasonIdsRef.current.has(question.id)) continue;
        if (typeof minPromptSeq === "number") {
          const localSeq = lastLocalApprovalReasonSeqRef.current.get(question.id) ?? 0;
          if (localSeq > minPromptSeq) {
            continue;
          }
        }
        const fb = readLocalApprovalReasonDraft(question.id);
        let incoming = null;
        if (canSyncApprovalReasonDraftToServer(question)) {
          const resolved = resolveApprovalOptions(question);
          const serverEntry = resolved?.promptId
            && question.draft_answers
            && typeof question.draft_answers === "object"
            && !Array.isArray(question.draft_answers)
            ? question.draft_answers[resolved.promptId]
            : null;
          const serverReason = typeof serverEntry?.free_text === "string"
            ? serverEntry.free_text
            : (typeof serverEntry?.freeText === "string" ? serverEntry.freeText : "");
          const hasServerReason = Boolean(serverReason.trim());
          const serverTs = parseServerDraftTimestampMs(question);
          if (fb?.cleared === true) {
            if (!hasServerReason) {
              clearLocalApprovalReasonDraft(question.id);
            }
            incoming = "";
          } else if (fb && (!hasServerReason || (serverTs === 0 || fb.savedAtMs > serverTs))) {
            incoming = fb.reason;
          } else if (hasServerReason) {
            if (fb && serverTs > 0 && fb.savedAtMs <= serverTs) {
              clearLocalApprovalReasonDraft(question.id);
            }
            incoming = serverReason;
          } else if (forceClear && Object.prototype.hasOwnProperty.call(prev, question.id)) {
            incoming = "";
          }
        } else if (fb) {
          incoming = fb.reason;
        }
        if (incoming === null) continue;
        const current = Object.prototype.hasOwnProperty.call(prev, question.id) ? prev[question.id] : "";
        if (incoming !== current) {
          if (!next) next = { ...prev };
          if (incoming === "") {
            delete next[question.id];
          } else {
            next[question.id] = incoming;
          }
        }
      }
      if (next) {
        approvalReasonsByIdRef.current = next;
        return next;
      }
      return prev;
    });
  }, []);

  const drainQuestionDraftQueue = useCallback((questionId) => {
    if (!client || typeof client.saveQuestionDraft !== "function") return;
    if (!questionId || inFlightSubmitIdsRef.current.has(questionId) || terminalDraftQuestionIdsRef.current.has(questionId)) return;
    const entry = draftSaveQueueByQuestionRef.current.get(questionId);
    if (!entry || entry.inFlight || entry.pendingPrompts.size === 0) return;

    const existingRetry = draftRetryTimersRef.current.get(questionId);
    if (existingRetry) {
      clearTimeout(existingRetry);
      draftRetryTimersRef.current.delete(questionId);
    }

    const batchItems = [];
    const batchPayload = {};
    for (const [promptId, item] of entry.pendingPrompts.entries()) {
      const promptKey = `${questionId}:${promptId}`;
      const latestDraft = draftsByQuestionIdRef.current[questionId]?.[promptId]
        ?? item.fallbackDraft
        ?? { selectedOptionIds: [], freeText: "" };
      const latestSeq = lastLocalDraftSeqByPromptRef.current.get(promptKey) ?? item.seq;
      batchItems.push({
        promptId,
        promptKey,
        question: item.question,
        prompt: item.prompt,
        seq: latestSeq,
        fallbackDraft: latestDraft,
      });
      batchPayload[promptId] = buildPromptDraftPayload(item.prompt, latestDraft);
    }
    entry.pendingPrompts.clear();

    const clientId = draftClientIdRef.current;
    const clientSeq = draftRequestSeqRef.current + 1;
    const hasMarkdownReview = batchItems.some((item) => questionHasMarkdownReview(item.question) || promptHasMarkdownReview(item.prompt));
    const maxDraftBytes = hasMarkdownReview ? MAX_ANSWERS_BYTES_MARKDOWN_REVIEW : MAX_ANSWERS_BYTES_DEFAULT;
    for (const item of batchItems) {
      const edited = batchPayload[item.promptId]?.markdown_review?.edited_content;
      if (typeof edited !== "string") continue;
      const maxContentBytes = typeof item?.prompt?.markdown_review?.max_content_bytes === "number"
        && Number.isFinite(item.prompt.markdown_review.max_content_bytes)
        && item.prompt.markdown_review.max_content_bytes > 0
        ? Math.floor(item.prompt.markdown_review.max_content_bytes)
        : MAX_MARKDOWN_REVIEW_CONTENT_BYTES;
      const actualBytes = utf8ByteLength(edited);
      if (actualBytes > maxContentBytes) {
        setDraftErrorByQuestionId((prev) => ({
          ...prev,
          [questionId]: `Edited markdown exceeds the ${maxContentBytes.toLocaleString("en-US")}-byte limit (${actualBytes.toLocaleString("en-US")} bytes). Shorten the document before saving or submitting.`,
        }));
        return;
      }
    }
    const serializedSize = utf8ByteLength(JSON.stringify({
      draft_answers: batchPayload,
      merge: true,
      client_id: clientId,
      client_seq: clientSeq,
    }));
    if (serializedSize > maxDraftBytes) {
      const limitLabel = hasMarkdownReview ? "192 KiB" : "32 KiB";
      const limitMsg = `Draft is too large to save (${limitLabel} limit). Shorten your reply.`;
      setDraftErrorByQuestionId((prev) => ({
        ...prev,
        [questionId]: limitMsg,
      }));
      return;
    }

    draftRequestSeqRef.current = clientSeq;
    entry.inFlight = true;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    entry.inFlightController = controller;
    entry.inFlightBatch = batchItems;
    const useKeepalive = Boolean(entry.keepalive) && serializedSize <= FETCH_KEEPALIVE_MAX_BYTES;
    if (entry.keepalive && serializedSize > FETCH_KEEPALIVE_MAX_BYTES) {
      const savedAtMs = Date.now();
      for (const item of batchItems) {
        writeLocalDraftFallback(questionId, item.promptId, item.fallbackDraft, savedAtMs);
      }
    }
    entry.keepalive = false;
    Promise.resolve(client.saveQuestionDraft(questionId, batchPayload, {
      merge: true,
      clientId,
      clientSeq,
      ...(useKeepalive ? { keepalive: true } : {}),
      ...(controller ? { signal: controller.signal } : {}),
    }))
      .then((updatedQuestion) => {
        if (controller?.signal?.aborted) return;
        const currentEntry = draftSaveQueueByQuestionRef.current.get(questionId);
        if (currentEntry !== entry) return;
        // 409 Conflict: saveQuestionDraft resolves to null when the question is terminal.
        if (updatedQuestion === null) {
          terminalDraftQuestionIdsRef.current.add(questionId);
          clearLocalDraftFallback(questionId);
          cancelDraftTimersForQuestion(questionId);
          return;
        }
        entry.retryAttempts = 0;
        draftMutationSeqRef.current += 1;
        const completionSeq = draftMutationSeqRef.current;
        for (const item of batchItems) {
          const currentLocalSeq = lastLocalDraftSeqByPromptRef.current.get(item.promptKey) ?? 0;
          if (
            currentLocalSeq === item.seq
            && !draftSaveTimersRef.current.has(item.promptKey)
            && !entry.pendingPrompts.has(item.promptId)
          ) {
            dirtyPromptsRef.current.delete(item.promptKey);
            lastLocalDraftSeqByPromptRef.current.set(item.promptKey, completionSeq);
            pendingDraftMetaByPromptRef.current.delete(item.promptKey);
            clearLocalDraftFallback(questionId, item.promptId);
          }
        }
        if (updatedQuestion && typeof updatedQuestion === "object" && updatedQuestion.id === questionId) {
          const nextDrafts = updatedQuestion.draft_answers ?? null;
          rawQuestionsRef.current = rawQuestionsRef.current.map((q) => (
            q?.id === questionId ? { ...q, draft_answers: nextDrafts } : q
          ));
        }
        setDraftErrorByQuestionId((prev) => {
          if (!(questionId in prev)) return prev;
          const next = { ...prev };
          delete next[questionId];
          return next;
        });
      })
      .catch((err) => {
        if (controller?.signal?.aborted || err?.name === "AbortError") return;
        const currentEntry = draftSaveQueueByQuestionRef.current.get(questionId);
        if (currentEntry !== entry) return;
        const status = typeof err?.status === "number" ? err.status : null;
        if (status === 409) {
          terminalDraftQuestionIdsRef.current.add(questionId);
          cancelDraftTimersForQuestion(questionId);
          return;
        }
        if (err?.code === "auth_backoff" || status === 401 || status === 403) {
          // Do not schedule automatic retries while auth is backing off,
          // but preserve the unsaved prompts so they drain automatically once auth recovers.
          for (const item of batchItems) {
            const queued = entry.pendingPrompts.get(item.promptId);
            if (!queued || queued.seq < item.seq) {
              entry.pendingPrompts.set(item.promptId, {
                question: item.question,
                prompt: item.prompt,
                seq: item.seq,
                fallbackDraft: item.fallbackDraft,
              });
            }
          }
          entry.retriesExhausted = true;
          entry.authBlocked = true;
          entry.blockedAtRefresh = refreshSeqRef.current;
          return;
        }
        if (status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429) {
          // Permanent 4xx: do not retry failed entries, but preserve any newer queued edits so finally can drain them.
          const hasNewerQueued = batchItems.some((item) => {
            const queued = entry.pendingPrompts.get(item.promptId);
            return queued && queued.seq > item.seq;
          }) || entry.pendingPrompts.size > 0;
          if (!hasNewerQueued) {
            entry.retriesExhausted = true;
          }
          if (status === 413 || status === 400) {
            const msg = err instanceof Error && err.message
              ? err.message
              : "Draft could not be saved (32 KiB limit).";
            setDraftErrorByQuestionId((prev) => ({ ...prev, [questionId]: msg }));
          }
          return;
        }
        // Re-queue failed prompts that do not have a newer queued edit and retry with backoff.
        for (const item of batchItems) {
          const queued = entry.pendingPrompts.get(item.promptId);
          if (!queued || queued.seq < item.seq) {
            entry.pendingPrompts.set(item.promptId, {
              question: item.question,
              prompt: item.prompt,
              seq: item.seq,
              fallbackDraft: item.fallbackDraft,
            });
          }
        }
        if (entry.retryAttempts < 4 && !inFlightSubmitIdsRef.current.has(questionId)) {
          entry.retryAttempts += 1;
          const baseDelayMs = Math.min(4000, 500 * (2 ** (entry.retryAttempts - 1)));
          const retryAfterMs = typeof err?.retryAfterMs === "number" && Number.isFinite(err.retryAfterMs) && err.retryAfterMs > 0
            ? Math.min(30000, err.retryAfterMs)
            : 0;
          const delayMs = Math.max(baseDelayMs, retryAfterMs);
          const retryId = setTimeout(() => {
            draftRetryTimersRef.current.delete(questionId);
            drainQuestionDraftQueue(questionId);
          }, delayMs);
          retryId?.unref?.();
          draftRetryTimersRef.current.set(questionId, retryId);
        } else {
          entry.retriesExhausted = true;
          entry.blockedAtRefresh = refreshSeqRef.current;
        }
      })
      .finally(() => {
        if (entry.inFlightController === controller) {
          entry.inFlightController = null;
          entry.inFlightBatch = null;
        }
        entry.inFlight = false;
        const currentEntry = draftSaveQueueByQuestionRef.current.get(questionId);
        if (
          currentEntry === entry
          && !terminalDraftQuestionIdsRef.current.has(questionId)
          && !entry.retriesExhausted
          && entry.pendingPrompts.size > 0
          && !draftRetryTimersRef.current.has(questionId)
          && !inFlightSubmitIdsRef.current.has(questionId)
        ) {
          drainQuestionDraftQueue(questionId);
        }
      });
  }, [cancelDraftTimersForQuestion, client]);

  const persistPromptDraft = useCallback((question, prompt, promptDraft = undefined, { keepalive = false } = {}) => {
    if (!client || typeof client.saveQuestionDraft !== "function") return;
    if (!question?.id || !prompt?.id || inFlightSubmitIdsRef.current.has(question.id) || terminalDraftQuestionIdsRef.current.has(question.id)) return;
    const promptKey = `${question.id}:${prompt.id}`;
    draftMutationSeqRef.current += 1;
    const seq = draftMutationSeqRef.current;
    lastLocalDraftSeqByPromptRef.current.set(promptKey, seq);
    dirtyPromptsRef.current.add(promptKey);
    pendingDraftMetaByPromptRef.current.set(promptKey, { question, prompt });

    let entry = draftSaveQueueByQuestionRef.current.get(question.id);
    if (!entry) {
      entry = { inFlight: false, inFlightController: null, pendingPrompts: new Map(), retryAttempts: 0, retriesExhausted: false, authBlocked: false, keepalive: false };
      draftSaveQueueByQuestionRef.current.set(question.id, entry);
    }
    if (keepalive) entry.keepalive = true;
    entry.retryAttempts = 0;
    entry.retriesExhausted = false;
    entry.authBlocked = false;
    const existingRetry = draftRetryTimersRef.current.get(question.id);
    if (existingRetry) {
      clearTimeout(existingRetry);
      draftRetryTimersRef.current.delete(question.id);
    }
    entry.pendingPrompts.set(prompt.id, {
      question,
      prompt,
      seq,
      fallbackDraft: promptDraft,
    });
    drainQuestionDraftQueue(question.id);
  }, [client, drainQuestionDraftQueue]);
  persistPromptDraftRef.current = persistPromptDraft;

  const schedulePromptDraftSave = useCallback((question, prompt, promptDraft) => {
    if (!question?.id || !prompt?.id || inFlightSubmitIdsRef.current.has(question.id) || terminalDraftQuestionIdsRef.current.has(question.id)) return;
    if (!client || typeof client.saveQuestionDraft !== "function") return;
    const promptKey = `${question.id}:${prompt.id}`;
    const existingTimer = draftSaveTimersRef.current.get(promptKey);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    draftMutationSeqRef.current += 1;
    lastLocalDraftSeqByPromptRef.current.set(promptKey, draftMutationSeqRef.current);
    dirtyPromptsRef.current.add(promptKey);
    pendingDraftMetaByPromptRef.current.set(promptKey, { question, prompt });
    const timerId = setTimeout(() => {
      draftSaveTimersRef.current.delete(promptKey);
      const latestDraft = draftsByQuestionIdRef.current[question.id]?.[prompt.id] ?? promptDraft;
      persistPromptDraft(question, prompt, latestDraft);
    }, DEFAULT_DRAFT_SAVE_DEBOUNCE_MS);
    timerId?.unref?.();
    draftSaveTimersRef.current.set(promptKey, timerId);
  }, [client, persistPromptDraft]);

  const flushPromptDraftSave = useCallback((question, prompt, promptDraftOverride = undefined) => {
    if (!question?.id || !prompt?.id || inFlightSubmitIdsRef.current.has(question.id) || terminalDraftQuestionIdsRef.current.has(question.id)) return;
    const promptKey = `${question.id}:${prompt.id}`;
    const existingTimer = draftSaveTimersRef.current.get(promptKey);
    if (existingTimer) {
      clearTimeout(existingTimer);
      draftSaveTimersRef.current.delete(promptKey);
    }
    const draftToSave = promptDraftOverride !== undefined
      ? promptDraftOverride
      : (draftsByQuestionIdRef.current[question.id]?.[prompt.id] ?? { selectedOptionIds: [], freeText: "" });
    persistPromptDraft(question, prompt, draftToSave);
  }, [persistPromptDraft]);

  useEffect(() => {
    const hasWindow = typeof window !== "undefined" && typeof window.addEventListener === "function";
    const hasDocument = typeof document !== "undefined" && typeof document.addEventListener === "function";
    if (!hasWindow && !hasDocument) return undefined;
    const flushPendingDrafts = ({ keepalive = true, abortInFlight = false } = {}) => {
      if (!client || typeof client.saveQuestionDraft !== "function") return;
      if (!abortInFlight) {
        // Non-unloading lifecycle flush (e.g. visibilitychange -> hidden):
        // move debounced timers into the serialized queue so we never race an in-flight PUT,
        // and let drainQuestionDraftQueue handle completion bookkeeping cleanly.
        const touchedQuestions = new Set();
        for (const [promptKey, timerId] of [...draftSaveTimersRef.current.entries()]) {
          clearTimeout(timerId);
          draftSaveTimersRef.current.delete(promptKey);
          const meta = pendingDraftMetaByPromptRef.current.get(promptKey);
          if (meta?.question?.id && meta?.prompt?.id) {
            const latestDraft = draftsByQuestionIdRef.current[meta.question.id]?.[meta.prompt.id]
              ?? { selectedOptionIds: [], freeText: "" };
            persistPromptDraft(meta.question, meta.prompt, latestDraft, { keepalive: Boolean(keepalive) });
            touchedQuestions.add(meta.question.id);
          }
        }
        for (const [questionId, entry] of draftSaveQueueByQuestionRef.current.entries()) {
          if (!entry || entry.pendingPrompts.size === 0 || touchedQuestions.has(questionId)) continue;
          if (entry.authBlocked) continue;
          if (keepalive) entry.keepalive = true;
          entry.retriesExhausted = false;
          drainQuestionDraftQueue(questionId);
        }
        return;
      }
      const payloadsByQuestion = new Map();
      const batchItemsByQuestion = new Map();
      const addPromptPayload = (questionId, prompt, fallbackSeq = null) => {
        if (!questionId || !prompt?.id || inFlightSubmitIdsRef.current.has(questionId) || terminalDraftQuestionIdsRef.current.has(questionId)) return;
        const promptKey = `${questionId}:${prompt.id}`;
        const latestDraft = draftsByQuestionIdRef.current[questionId]?.[prompt.id]
          ?? { selectedOptionIds: [], freeText: "" };
        const latestSeq = lastLocalDraftSeqByPromptRef.current.get(promptKey) ?? fallbackSeq ?? draftMutationSeqRef.current;
        let map = payloadsByQuestion.get(questionId);
        if (!map) {
          map = {};
          payloadsByQuestion.set(questionId, map);
        }
        map[prompt.id] = buildPromptDraftPayload(prompt, latestDraft);
        let items = batchItemsByQuestion.get(questionId);
        if (!items) {
          items = new Map();
          batchItemsByQuestion.set(questionId, items);
        }
        items.set(prompt.id, { promptId: prompt.id, promptKey, prompt, seq: latestSeq });
      };
      for (const [promptKey, timerId] of [...draftSaveTimersRef.current.entries()]) {
        clearTimeout(timerId);
        draftSaveTimersRef.current.delete(promptKey);
        const meta = pendingDraftMetaByPromptRef.current.get(promptKey);
        if (meta?.question?.id && meta?.prompt) {
          addPromptPayload(meta.question.id, meta.prompt);
        }
      }
      for (const [questionId, entry] of draftSaveQueueByQuestionRef.current.entries()) {
        if (!entry || entry.authBlocked) continue;
        if (Array.isArray(entry.inFlightBatch) && entry.inFlightBatch.length > 0) {
          for (const item of entry.inFlightBatch) {
            if (item?.prompt) {
              addPromptPayload(questionId, item.prompt, item.seq);
            }
          }
        }
        if (entry.pendingPrompts.size > 0) {
          for (const item of entry.pendingPrompts.values()) {
            if (item?.prompt) {
              addPromptPayload(questionId, item.prompt, item.seq);
            }
          }
          entry.pendingPrompts.clear();
        }
      }
      for (const [questionId, batchPayload] of payloadsByQuestion.entries()) {
        const clientId = draftClientIdRef.current;
        const clientSeq = draftRequestSeqRef.current + 1;
        const batchItems = [...(batchItemsByQuestion.get(questionId)?.values() ?? [])];
        const hasMarkdownReview = batchItems.some((item) => promptHasMarkdownReview(item?.prompt));
        const maxDraftBytes = hasMarkdownReview ? MAX_ANSWERS_BYTES_MARKDOWN_REVIEW : MAX_ANSWERS_BYTES_DEFAULT;
        const hasOversizeEditedContent = batchItems.some((item) => {
          const edited = batchPayload[item.promptId]?.markdown_review?.edited_content;
          if (typeof edited !== "string") return false;
          const maxContentBytes = typeof item?.prompt?.markdown_review?.max_content_bytes === "number"
            && Number.isFinite(item.prompt.markdown_review.max_content_bytes)
            && item.prompt.markdown_review.max_content_bytes > 0
            ? Math.floor(item.prompt.markdown_review.max_content_bytes)
            : MAX_MARKDOWN_REVIEW_CONTENT_BYTES;
          return utf8ByteLength(edited) > maxContentBytes;
        });
        if (hasOversizeEditedContent) continue;
        const serializedSize = utf8ByteLength(JSON.stringify({
          draft_answers: batchPayload,
          merge: true,
          client_id: clientId,
          client_seq: clientSeq,
        }));
        if (serializedSize > maxDraftBytes) continue;
        draftRequestSeqRef.current = clientSeq;
        const entry = draftSaveQueueByQuestionRef.current.get(questionId);
        if (entry?.inFlightController) {
          entry.inFlightController.abort();
          entry.inFlightController = null;
          entry.inFlightBatch = null;
        }
        const canUseKeepalive = Boolean(keepalive) && serializedSize <= FETCH_KEEPALIVE_MAX_BYTES;
        if (serializedSize > FETCH_KEEPALIVE_MAX_BYTES) {
          const savedAtMs = Date.now();
          for (const item of batchItems) {
            const latestDraft = draftsByQuestionIdRef.current[questionId]?.[item.promptId]
              ?? { selectedOptionIds: [], freeText: "" };
            writeLocalDraftFallback(questionId, item.promptId, latestDraft, savedAtMs);
          }
        }
        Promise.resolve(client.saveQuestionDraft(questionId, batchPayload, {
          merge: true,
          keepalive: canUseKeepalive,
          clientId,
          clientSeq,
        }))
          .then((updatedQuestion) => {
            if (updatedQuestion === null) {
              terminalDraftQuestionIdsRef.current.add(questionId);
              clearLocalDraftFallback(questionId);
              cancelDraftTimersForQuestion(questionId);
              return;
            }
            draftMutationSeqRef.current += 1;
            const completionSeq = draftMutationSeqRef.current;
            const currentEntry = draftSaveQueueByQuestionRef.current.get(questionId);
            for (const item of batchItems) {
              const currentLocalSeq = lastLocalDraftSeqByPromptRef.current.get(item.promptKey) ?? 0;
              if (
                currentLocalSeq === item.seq
                && !draftSaveTimersRef.current.has(item.promptKey)
                && !currentEntry?.pendingPrompts?.has(item.promptId)
              ) {
                dirtyPromptsRef.current.delete(item.promptKey);
                lastLocalDraftSeqByPromptRef.current.set(item.promptKey, completionSeq);
                pendingDraftMetaByPromptRef.current.delete(item.promptKey);
                clearLocalDraftFallback(questionId, item.promptId);
              }
            }
            if (updatedQuestion && typeof updatedQuestion === "object" && updatedQuestion.id === questionId) {
              const nextDrafts = updatedQuestion.draft_answers ?? null;
              rawQuestionsRef.current = rawQuestionsRef.current.map((q) => (
                q?.id === questionId ? { ...q, draft_answers: nextDrafts } : q
              ));
            }
            setDraftErrorByQuestionId((prev) => {
              if (!(questionId in prev)) return prev;
              const next = { ...prev };
              delete next[questionId];
              return next;
            });
          })
          .catch((err) => {
            if (err?.status === 409) {
              terminalDraftQuestionIdsRef.current.add(questionId);
              cancelDraftTimersForQuestion(questionId);
            }
          });
      }
    };
    const handlePageHide = () => {
      preservePendingDrafts();
      flushPendingDrafts({ keepalive: true, abortInFlight: true });
    };
    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        flushPendingDrafts({ keepalive: true, abortInFlight: false });
      }
    };
    if (hasWindow) {
      window.addEventListener("pagehide", handlePageHide);
      window.addEventListener("beforeunload", handlePageHide);
    }
    if (hasDocument) {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    return () => {
      if (hasWindow) {
        window.removeEventListener("pagehide", handlePageHide);
        window.removeEventListener("beforeunload", handlePageHide);
      }
      if (hasDocument) {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [cancelDraftTimersForQuestion, client, drainQuestionDraftQueue, persistPromptDraft, preservePendingDrafts]);

  useEffect(() => {
    if (!Array.isArray(initialQuestions) || initialQuestions.length === 0) return;
    mergeServerDraftsIntoState(initialQuestions, { forceClear: false });
  }, []);

  const handleProjectIconError = useCallback((url) => {
    if (!url) return;
    setFailedIconUrls((prev) => {
      if (prev.has(url)) return prev;
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  }, []);

  const isMomentoApiIconUrl = useCallback((url) => {
    if (typeof url !== "string" || !url.trim()) return false;
    const trimmed = url.trim();
    if (trimmed.startsWith("/api/")) return true;
    if (momentoOrigin) {
      const originBase = String(momentoOrigin).replace(/\/+$/, "");
      if (trimmed.startsWith(`${originBase}/api/`)) return true;
    }
    return false;
  }, [momentoOrigin]);

  const resolveRawProjectIconUrl = useCallback((projKey) => {
    const cleanKey = typeof projKey === "string" ? projKey.trim() : "";
    return resolveContextProjectIconUrl(cleanKey, contextRef.current ?? EMPTY_CONTEXT, null, allowedIconOrigins, serverProjectIcons);
  }, [context?.projectIcons, context?.projectIconUrl, context?.projectIconsSignature, context?.ambiguousProjectNames, context?.bareNameOwners, serverProjectIcons, allowedIconOrigins]);

  const resolveProjectIconUrl = useCallback((projKey) => {
    const rawUrl = resolveRawProjectIconUrl(projKey);
    if (!rawUrl) return null;
    if (failedIconUrls.has(rawUrl)) return null;
    if (isMomentoApiIconUrl(rawUrl) && typeof client?.fetchProjectIconDataUri === "function") {
      if (Object.prototype.hasOwnProperty.call(resolvedIconDataUris, rawUrl)) {
        const cached = resolvedIconDataUris[rawUrl];
        if (!cached || failedIconUrls.has(cached)) return null;
        return cached;
      }
      return null;
    }
    return rawUrl;
  }, [resolveRawProjectIconUrl, failedIconUrls, isMomentoApiIconUrl, client, resolvedIconDataUris]);

  const resolveQuestionImageSrc = useCallback((rawUrl) => {
    const info = safeQuestionImageUrl(rawUrl, momentoOrigin);
    if (!info) return null;
    if (!info.needsAuth) return info.url;
    if (Object.prototype.hasOwnProperty.call(resolvedImageUrls, info.url)) {
      return resolvedImageUrls[info.url] || null;
    }
    return null;
  }, [momentoOrigin, resolvedImageUrls]);

  // Revoke any created blob object URLs and abort in-flight image fetches on unmount.
  useEffect(() => {
    const objectUrls = imageObjectUrlsRef.current;
    const abortByUrl = imageAbortByUrlRef.current;
    return () => {
      for (const ac of abortByUrl.values()) {
        try {
          ac.abort();
        } catch {
          // Best-effort abort.
        }
      }
      abortByUrl.clear();
      for (const objUrl of objectUrls.values()) {
        try {
          globalThis?.URL?.revokeObjectURL?.(objUrl);
        } catch {
          // Best-effort revoke.
        }
      }
      objectUrls.clear();
      fetchedImageAttemptedRef.current.clear();
    };
  }, []);

  const resetLightboxZoom = () => {
    const initial = createInitialZoomState();
    lightboxZoomRef.current = initial;
    lightboxPanDragRef.current = null;
    lightboxSuppressBackdropClickRef.current = false;
    setLightboxPanning(false);
    setLightboxZoom(initial);
  };

  const getLightboxViewportSize = (targetEl) => {
    const vpEl = targetEl ?? lightboxViewportRef.current;
    const imgEl = lightboxImgRef.current;
    const rect = vpEl?.getBoundingClientRect?.();
    const rawW = (imgEl?.offsetWidth > 0 ? imgEl.offsetWidth : 0)
      || (vpEl?.clientWidth > 0 ? vpEl.clientWidth : 0)
      || (rect && rect.width > 0 ? rect.width : 0);
    const rawH = (imgEl?.offsetHeight > 0 ? imgEl.offsetHeight : 0)
      || (vpEl?.clientHeight > 0 ? vpEl.clientHeight : 0)
      || (rect && rect.height > 0 ? rect.height : 0);
    if (rawW > 0 && rawH > 0) {
      const left = rect && Number.isFinite(rect.left) ? rect.left : 0;
      const top = rect && Number.isFinite(rect.top) ? rect.top : 0;
      const centerX = rect && Number.isFinite(rect.width) && rect.width > 0 ? left + rect.width / 2 : left + rawW / 2;
      const centerY = rect && Number.isFinite(rect.height) && rect.height > 0 ? top + rect.height / 2 : top + rawH / 2;
      return { width: rawW, height: rawH, left, top, centerX, centerY };
    }
    const vw = typeof globalThis?.window?.innerWidth === "number" ? globalThis.window.innerWidth : 960;
    const vh = typeof globalThis?.window?.innerHeight === "number" ? globalThis.window.innerHeight : 640;
    return { width: vw, height: vh, left: 0, top: 0, centerX: vw / 2, centerY: vh / 2 };
  };

  const applyLightboxZoom = (nextState) => {
    lightboxZoomRef.current = nextState;
    setLightboxZoom(nextState);
  };

  const stepLightboxZoom = (direction, focalX = 0, focalY = 0) => {
    const cur = lightboxZoomRef.current;
    const vp = getLightboxViewportSize();
    const nextScale = stepZoomScale(cur.scale, direction);
    applyLightboxZoom(
      zoomAtPoint(cur, nextScale, {
        focalX,
        focalY,
        viewportWidth: vp.width,
        viewportHeight: vp.height,
      }),
    );
  };

  const lightboxIndexKey = lightbox ? `${lightbox.kind ?? "image"}:${lightbox.index ?? 0}:${lightbox.src ?? ""}` : "";
  useEffect(() => {
    resetLightboxZoom();
  }, [lightboxIndexKey]);

  // Manage focus entry/restore and keyboard trap while lightbox is open.
  const isLightboxOpen = Boolean(lightbox);
  useEffect(() => {
    const wasOpen = lightboxOpenRef.current;
    lightboxOpenRef.current = isLightboxOpen;
    const dlg = lightboxDialogRef.current;
    if (isLightboxOpen && !wasOpen) {
      lightboxPrevFocusRef.current = globalThis?.document?.activeElement ?? null;
    }
    if (isLightboxOpen) {
      if (dlg && !dlg.open && typeof dlg.showModal === "function") {
        try {
          dlg.showModal();
        } catch {
          // Best-effort top-layer modal promotion.
        }
      }
      if (!wasOpen) {
        lightboxCloseBtnRef.current?.focus?.();
      }
    } else if (!isLightboxOpen && wasOpen) {
      lightboxSuppressBackdropClickRef.current = false;
      if (dlg && dlg.open && typeof dlg.close === "function") {
        try {
          dlg.close();
        } catch {
          // Best-effort modal teardown.
        }
      }
      const prevEl = lightboxPrevFocusRef.current;
      lightboxPrevFocusRef.current = null;
      if (prevEl && prevEl.isConnected !== false && typeof prevEl.focus === "function") {
        try {
          prevEl.focus();
        } catch {
          // Best-effort focus restore.
        }
      }
    }
    return () => {
      if (dlg && dlg.open && typeof dlg.close === "function") {
        try {
          dlg.close();
        } catch {
          // Best-effort modal teardown.
        }
      }
    };
  }, [isLightboxOpen]);

  // Attach a non-passive wheel listener so pinch/Ctrl+wheel zooms the image instead of the page.
  const isImageLightboxActive = Boolean(lightbox && lightbox.kind !== "html");
  useEffect(() => {
    if (!isImageLightboxActive) return undefined;
    const vpEl = lightboxViewportRef.current;
    if (!vpEl || typeof vpEl.addEventListener !== "function") return undefined;
    const onWheel = (event) => {
      if (!event || !Number.isFinite(event.deltaY) || event.deltaY === 0) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      const vp = getLightboxViewportSize(vpEl);
      const focalX = typeof event.clientX === "number" ? event.clientX - vp.centerX : 0;
      const focalY = typeof event.clientY === "number" ? event.clientY - vp.centerY : 0;
      const cur = lightboxZoomRef.current;
      const nextScale = wheelZoomScale(cur.scale, event.deltaY);
      applyLightboxZoom(
        zoomAtPoint(cur, nextScale, {
          focalX,
          focalY,
          viewportWidth: vp.width,
          viewportHeight: vp.height,
        }),
      );
    };
    vpEl.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      vpEl.removeEventListener?.("wheel", onWheel);
    };
  }, [isImageLightboxActive, lightboxIndexKey]);

  // Trap Tab/ArrowLeft/ArrowRight/Space/Enter and close lightbox on Escape even if focus moved outside the pill root.
  useEffect(() => {
    if (!lightbox) return undefined;
    const target = globalThis?.window ?? globalThis?.document ?? null;
    if (!target || typeof target.addEventListener !== "function") return undefined;
    const onKeyDown = (event) => {
      if (event?.isComposing || event?.keyCode === 229) return;
      const key = event?.key;
      if (key === "Escape") {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        setLightbox(null);
        return;
      }
      if (key === "ArrowLeft") {
        if (Array.isArray(lightbox.items) && lightbox.items.length > 1) {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          setLightbox((prev) => {
            if (!prev || !Array.isArray(prev.items) || prev.items.length <= 1) return prev;
            const len = prev.items.length;
            const cur = typeof prev.index === "number" ? prev.index : 0;
            const nextIdx = (cur - 1 + len) % len;
            const nextItem = prev.items[nextIdx];
            return { ...prev, ...nextItem, index: nextIdx, items: prev.items };
          });
        }
        return;
      }
      if (key === "ArrowRight") {
        if (Array.isArray(lightbox.items) && lightbox.items.length > 1) {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          setLightbox((prev) => {
            if (!prev || !Array.isArray(prev.items) || prev.items.length <= 1) return prev;
            const len = prev.items.length;
            const cur = typeof prev.index === "number" ? prev.index : 0;
            const nextIdx = (cur + 1) % len;
            const nextItem = prev.items[nextIdx];
            return { ...prev, ...nextItem, index: nextIdx, items: prev.items };
          });
        }
        return;
      }
      const hasZoomModifier = Boolean(event?.ctrlKey || event?.metaKey || event?.altKey);
      if (key === "+" || key === "=") {
        if (lightbox.kind !== "html" && !hasZoomModifier) {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          stepLightboxZoom(1);
        }
        return;
      }
      if (key === "-" || key === "_") {
        if (lightbox.kind !== "html" && !hasZoomModifier) {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          stepLightboxZoom(-1);
        }
        return;
      }
      if (key === "0") {
        if (lightbox.kind !== "html" && !hasZoomModifier) {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          resetLightboxZoom();
        }
        return;
      }
      if (key === "Tab") {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        const dotEls = lightboxDialogRef.current?.querySelectorAll
          ? [...lightboxDialogRef.current.querySelectorAll(".mo-preview-lightbox-dot")]
          : [];
        const focusables = [
          lightboxPrevBtnRef.current,
          ...dotEls,
          lightboxNextBtnRef.current,
          lightboxZoomOutBtnRef.current,
          lightboxZoomResetBtnRef.current,
          lightboxZoomInBtnRef.current,
          lightboxCloseBtnRef.current,
        ].filter((el) => el && typeof el.focus === "function" && !el.disabled);
        if (focusables.length <= 1) {
          lightboxCloseBtnRef.current?.focus?.();
          return;
        }
        const active = globalThis?.document?.activeElement ?? null;
        const curIdx = focusables.indexOf(active);
        const dir = event?.shiftKey ? -1 : 1;
        const nextIdx = curIdx >= 0
          ? (curIdx + dir + focusables.length) % focusables.length
          : 0;
        focusables[nextIdx]?.focus?.();
        return;
      }
      if (key === " " || key === "Spacebar" || key === "Enter") {
        const activeBtn = event?.target;
        const isDot = activeBtn?.classList?.contains?.("mo-preview-lightbox-dot")
          || activeBtn?.getAttribute?.("role") === "tab";
        const isAllowed = activeBtn === lightboxCloseBtnRef.current
          || activeBtn === lightboxPrevBtnRef.current
          || activeBtn === lightboxNextBtnRef.current
          || activeBtn === lightboxZoomOutBtnRef.current
          || activeBtn === lightboxZoomResetBtnRef.current
          || activeBtn === lightboxZoomInBtnRef.current
          || isDot;
        if (!isAllowed) {
          event?.preventDefault?.();
          event?.stopPropagation?.();
        }
      }
    };
    target.addEventListener("keydown", onKeyDown, true);
    return () => {
      target.removeEventListener("keydown", onKeyDown, true);
    };
  }, [lightbox]);

  // Focus editor on open, restore focus to Edit trigger on close, and trap Tab/Escape in capture phase.
  useEffect(() => {
    const wasOpen = mdrWasModalOpenRef.current;
    mdrWasModalOpenRef.current = isMdrEditModalOpen;
    if (isMdrEditModalOpen && !wasOpen) {
      if (mdrEditorRef.current && typeof mdrEditorRef.current.focus === "function") {
        mdrEditorRef.current.focus();
      } else if (mdrModalRef.current && typeof mdrModalRef.current.focus === "function") {
        mdrModalRef.current.focus();
      }
      return;
    }
    if (!isMdrEditModalOpen && wasOpen) {
      const trigger = mdrTriggerElRef.current;
      mdrTriggerElRef.current = null;
      if (trigger && typeof trigger.focus === "function") {
        trigger.focus();
      }
    }
  }, [isMdrEditModalOpen]);

  useEffect(() => {
    if (!isMdrEditModalOpen) return undefined;
    const target = globalThis?.window ?? globalThis?.document ?? null;
    if (!target || typeof target.addEventListener !== "function") return undefined;
    const onKeyDown = (event) => {
      const modalEl = mdrModalRef.current;
      if (!modalEl || modalEl.isConnected === false) {
        return;
      }
      handleMdrModalKeyDownEvent(event, {
        modalEl,
        onCancel: () => cancelActiveMdrEditModal(activeMdrEditKey),
      });
    };
    target.addEventListener("keydown", onKeyDown, true);
    return () => {
      target.removeEventListener("keydown", onKeyDown, true);
    };
  }, [isMdrEditModalOpen, activeMdrEditKey, cancelActiveMdrEditModal]);

  // Synchronous in-flight submission guard so rapid double-clicks or Enter+click
  // can NEVER fire duplicate POST /api/v1/questions/{id}/answer requests.
  const inFlightSubmitIdsRef = useRef(new Set());
  const rawQuestionsRef = useRef(rawQuestions);
  rawQuestionsRef.current = rawQuestions;
  const feedStateRef = useRef(feedState);
  feedStateRef.current = feedState;
  const instanceIdRef = useRef(`native-pill:${widgetId}:${Math.random().toString(36).slice(2, 10)}`);
  const selfUpdatingAttentionRef = useRef(false);
  const selfUpdatingPillStoreRef = useRef(false);
  const refreshSeqRef = useRef(0);
  const lastQuestionsSeqRef = useRef(0);
  const lastAppliedSeqRef = useRef(0);
  const lastSettledSeqRef = useRef(0);
  const settledQuestionIdsRef = useRef(new Map());
  const resolvedCardStatusesRef = useRef(new Map());
  const approvalsSnapshotRef = useRef(EMPTY_LIST);
  const activeChatKeyRef = useRef(chatKey);
  activeChatKeyRef.current = chatKey;
  const refreshScopeKey = [
    scope ?? "",
    chatKey ?? "",
    threadId ?? "",
    environmentId ?? "",
    projectKey ?? "",
    context?.projectId ?? "",
    context?.projectName ?? "",
    context?.workspaceRoot ?? "",
    context?.workspacePath ?? "",
    context?.projectCwd ?? "",
    context?.cwd ?? "",
  ].join("\0");
  const activeScopeKeyRef = useRef(refreshScopeKey);
  activeScopeKeyRef.current = refreshScopeKey;
  const prevScopeKeyRef = useRef(refreshScopeKey);
  const approvalFrameIdRef = useRef(`native-bottom-pill:${widgetId}:${chatKey ?? "global"}`);
  const prevChatKeyRef = useRef(chatKey);
  const retryGenRef = useRef(0);
  const refreshRetryTimerRef = useRef(null);
  const refreshRetryAbortCleanupRef = useRef(null);
  const outageDeadlineTimerRef = useRef(null);
  const outageDeadlineAbortCleanupRef = useRef(null);
  const refreshRetryAttemptRef = useRef(0);
  const outageStartMsRef = useRef(null);
  const outageSurfacedRef = useRef(false);
  const lastTransientErrorMsgRef = useRef(null);
  const refreshInFlightRef = useRef(null);
  const pendingSseRefreshRef = useRef(false);
  const isMountedRef = useRef(true);
  const scopeQuestionsSettledRef = useRef(Boolean(disableLiveUpdates));
  const hasMomentoItemsRef = useRef(false);
  const cachedMomentoScopeKeyRef = useRef(null);
  const hasCachedMomentoItemsForScopeRef = useRef(false);

  const cancelRefreshRetryTimer = useCallback(() => {
    if (refreshRetryAbortCleanupRef.current) {
      refreshRetryAbortCleanupRef.current();
      refreshRetryAbortCleanupRef.current = null;
    }
    if (refreshRetryTimerRef.current !== null && typeof clearTimeout === "function") {
      clearTimeout(refreshRetryTimerRef.current);
      refreshRetryTimerRef.current = null;
    }
  }, []);

  const cancelOutageDeadlineTimer = useCallback(() => {
    if (outageDeadlineAbortCleanupRef.current) {
      outageDeadlineAbortCleanupRef.current();
      outageDeadlineAbortCleanupRef.current = null;
    }
    if (outageDeadlineTimerRef.current !== null && typeof clearTimeout === "function") {
      clearTimeout(outageDeadlineTimerRef.current);
      outageDeadlineTimerRef.current = null;
    }
  }, []);

  const resetOutageGraceState = useCallback(() => {
    cancelRefreshRetryTimer();
    cancelOutageDeadlineTimer();
    refreshRetryAttemptRef.current = 0;
    outageStartMsRef.current = null;
    outageSurfacedRef.current = false;
    lastTransientErrorMsgRef.current = null;
    pendingSseRefreshRef.current = false;
  }, [cancelRefreshRetryTimer, cancelOutageDeadlineTimer]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      refreshInFlightRef.current?.controller.abort();
      resetOutageGraceState();
    };
  }, [resetOutageGraceState]);

  const pausedButtonRef = useRef(null);
  const pausedTooltipRef = useRef(null);
  const syncPaused = Boolean(effectiveLoadError);
  useLayoutEffectHook(() => {
    if (syncPaused) return bindPausedTooltip(pausedButtonRef.current, pausedTooltipRef.current);
  }, [syncPaused]);

  // Keep the last panel mounted during its exit transition.
  const shellRef = useRef(null);
  const prevExpandedRef = useRef(null);
  const prevChatKeyForMotionRef = useRef(chatKey);
  const skipNextTransitionRef = useRef(false);
  const lastOpenTabRef = useRef(null);
  const lastOpenIsWideRef = useRef(false);
  const lastOpenPanelHeightRef = useRef(0);
  const [popupVisibleItemsConfig, setPopupVisibleItemsConfig] = useState(() => readPopupVisibleItemsConfig());
  const [availablePopupPanelHeightPx, setAvailablePopupPanelHeightPx] = useState(null);
  const [popupSheetChromeHeightPx, setPopupSheetChromeHeightPx] = useState(0);
  const isPopupListViewRef = useRef(false);

  useEffect(() => {
    setPopupVisibleItemsConfig(readPopupVisibleItemsConfig());
    return subscribePopupVisibleItemsConfig((next) => {
      setPopupVisibleItemsConfig(next);
    });
  }, []);

  const measureOpenPanelHeight = useCallback(() => {
    const shell = shellRef.current;
    const panel = shell?.querySelector?.(".ast-panel");
    if (!panel) return 0;
    const rectHeight = panel.getBoundingClientRect?.().height || 0;
    const offsetHeight = panel.offsetHeight || 0;
    return Math.ceil(rectHeight || offsetHeight || 0);
  }, []);

  const lockPreCloseHeight = useCallback(() => {
    const shell = shellRef.current;
    if (!shell) return 0;
    if (motionStage === "opening-x") {
      shell.style?.removeProperty?.("--ast-collapse-height");
      lastOpenPanelHeightRef.current = 0;
      return 0;
    }
    const measured = measureOpenPanelHeight();
    const height = measured > 0 ? measured : lastOpenPanelHeightRef.current;
    if (height > 0) {
      lastOpenPanelHeightRef.current = height;
      shell.style?.setProperty?.("--ast-collapse-height", `${height}px`);
    }
    return height;
  }, [measureOpenPanelHeight, motionStage]);

  const recordResolvedCardStatus = useCallback((id, status, entryKey = null) => {
    if (!status) return;
    const map = resolvedCardStatusesRef.current;
    const keys = [id, entryKey].filter(Boolean);
    for (const key of keys) {
      // A generic SSE echo must not replace a known approval decision.
      if (status === "Answered" && ["Declined", "Approved", "Expired"].includes(map.get(key))) continue;
      map.delete(key);
      map.set(key, status);
    }
    while (map.size > MAX_SETTLED_QUESTION_IDS * 2) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
    notifyTranscriptCardsLiveStateChanged();
  }, []);

  const recordSettledQuestion = useCallback((questionId) => {
    if (!questionId) return;
    const nowMs = Date.now();
    const map = settledQuestionIdsRef.current;
    map.delete(questionId);
    map.set(questionId, nowMs);
    while (map.size > MAX_SETTLED_QUESTION_IDS) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
    // The snapshot is stale, but this is still the active read. Its early
    // errors, retries and recovery must keep ownership of the outage deadline.
    lastSettledSeqRef.current = refreshSeqRef.current;
    selfUpdatingPillStoreRef.current = true;
    try {
      effectivePillStore?.pruneQuestion?.(questionId);
    } finally {
      selfUpdatingPillStoreRef.current = false;
    }
  }, [effectivePillStore]);

  const filterOutSettledQuestions = useCallback((questions) => {
    const map = settledQuestionIdsRef.current;
    if (map.size === 0) return questions;
    const nowMs = Date.now();
    for (const [id, settledAt] of map.entries()) {
      if (nowMs - settledAt > SETTLED_QUESTION_TTL_MS) {
        map.delete(id);
      }
    }
    if (map.size === 0) return questions;
    return questions.filter((q) => !q?.id || !map.has(q.id));
  }, []);

  // Reset popover expansion, selected question, and errors on thread switch.
  useEffect(() => {
    if (prevChatKeyRef.current !== chatKey) {
      prevChatKeyRef.current = chatKey;
      lastSettledSeqRef.current = ++refreshSeqRef.current;
      retryGenRef.current += 1;
      cancelRefreshRetryTimer();
      cancelOutageDeadlineTimer();
      refreshRetryAttemptRef.current = 0;
      outageStartMsRef.current = null;
      outageSurfacedRef.current = false;
      lastTransientErrorMsgRef.current = null;
      refreshInFlightRef.current?.controller.abort();
      refreshInFlightRef.current = null;
      pendingSseRefreshRef.current = false;
      cachedMomentoScopeKeyRef.current = null;
      hasCachedMomentoItemsForScopeRef.current = false;
      skipNextTransitionRef.current = false;
      prevExpandedRef.current = false;
      lockedOpenTabRef.current = null;
      lastOpenTabRef.current = null;
      lastOpenIsWideRef.current = false;
      if (motionTimerRef.current != null) {
        clearTimeout(motionTimerRef.current);
        motionTimerRef.current = null;
      }
      shellRef.current?.style?.removeProperty?.("--ast-collapse-height");
      lastOpenPanelHeightRef.current = 0;
      const cachedForThread = readCachedPillEntry(pillStoreKey, pillStoreMetaRef.current);
      setIsCollapsing(false);
      setMotionStage("closed");
      setExpanded(false);
      setExpandedInputId(null);
      setExpandedApprovalKey(null);
      setExpandedAdrId(null);
      setQuestionsLoaded(Boolean(cachedForThread?.questionsLoaded || disableLiveUpdates));
      scopeQuestionsSettledRef.current = Boolean(disableLiveUpdates);
      if (pendingOpenTargetRef.current?.chatKey && pendingOpenTargetRef.current.chatKey !== chatKey) {
        pendingOpenTargetRef.current = null;
      }
      setStepIndexByQuestionId({});
      setErrorByQuestionId({});
      setDraftErrorByQuestionId({});
      setVoicePendingId(null);
      setVoiceRecordingTargetId(null);
      setTaskSelection(null);
      setApprovalError(null);
      setLoadError(null);
      streamErrorIsAuthRef.current = false;
      setStreamError(null);
      setRetrying(false);
      setFeedState(cachedForThread?.feedState ?? EMPTY_FEED_STATE);
      if (cachedForThread) {
        cachedMomentoScopeKeyRef.current = cachedForThread.hasCachedItems ? refreshScopeKey : null;
        hasCachedMomentoItemsForScopeRef.current = Boolean(cachedForThread.hasCachedItems);
      }
    }
  }, [chatKey, refreshScopeKey, pillStoreKey, readCachedPillEntry, disableLiveUpdates, cancelRefreshRetryTimer, cancelOutageDeadlineTimer]);

  useEffect(() => {
    if (prevScopeKeyRef.current !== refreshScopeKey) {
      prevScopeKeyRef.current = refreshScopeKey;
      const cachedForScope = readCachedPillEntry(pillStoreKey, pillStoreMetaRef.current);
      cachedMomentoScopeKeyRef.current = cachedForScope?.hasCachedItems ? refreshScopeKey : null;
      hasCachedMomentoItemsForScopeRef.current = Boolean(cachedForScope?.hasCachedItems);
      lastSettledSeqRef.current = ++refreshSeqRef.current;
      cancelRefreshRetryTimer();
      cancelOutageDeadlineTimer();
      refreshRetryAttemptRef.current = 0;
      outageStartMsRef.current = null;
      outageSurfacedRef.current = false;
      lastTransientErrorMsgRef.current = null;
      refreshInFlightRef.current?.controller.abort();
      refreshInFlightRef.current = null;
      pendingSseRefreshRef.current = false;
      const nextRawQuestions = cachedForScope?.rawQuestions ?? EMPTY_LIST;
      const nextRawIssues = cachedForScope?.rawIssues ?? EMPTY_LIST;
      const nextFeedState = cachedForScope?.feedState ?? EMPTY_FEED_STATE;
      rawQuestionsRef.current = nextRawQuestions;
      setRawQuestions(nextRawQuestions);
      setRawIssues(nextRawIssues);
      setQuestionsLoaded(Boolean(cachedForScope?.questionsLoaded || disableLiveUpdates));
      scopeQuestionsSettledRef.current = Boolean(disableLiveUpdates);
      setExpandedInputId(null);
      setExpandedApprovalKey(null);
      setExpandedAdrId(null);
      setErrorByQuestionId({});
      setDraftErrorByQuestionId({});
      setApprovalError(null);
      setLoadError(null);
      streamErrorIsAuthRef.current = false;
      setStreamError(null);
      setRetrying(false);
      setFeedState(nextFeedState);
      if (cachedForScope?.serverProjectIcons) {
        setServerProjectIcons((prev) => ({ ...prev, ...cachedForScope.serverProjectIcons }));
      }
    }
  }, [refreshScopeKey, pillStoreKey, readCachedPillEntry, disableLiveUpdates, cancelRefreshRetryTimer, cancelOutageDeadlineTimer]);

  // Keep right-panel bridge availability reactive (matching Momento EmbedWidgetFrame).
  useEffect(() => {
    const syncAvailability = () => {
      if (typeof onOpenRightPanel === "function") {
        setRightPanelAvailable(true);
        return;
      }
      try {
        setRightPanelAvailable(Boolean(effectiveRightPanelBridge?.isAvailable?.({ chatKey, origin: momentoOrigin })));
      } catch {
        setRightPanelAvailable(false);
      }
    };
    syncAvailability();
    if (typeof effectiveRightPanelBridge?.subscribe !== "function") return undefined;
    return effectiveRightPanelBridge.subscribe(syncAvailability);
  }, [effectiveRightPanelBridge, onOpenRightPanel, chatKey, momentoOrigin]);

  // Release the old pane’s recording target before accepting dictation in the next thread.
  useEffect(() => () => {
    const target = voiceTargetIdRef.current ?? failedVoiceTargetRef.current;
    if (target) {
      effectiveVoiceDockStore?.clearNativeVoiceTarget?.(target, { reason: "unmount" });
      failedVoiceTargetRef.current = null;
      voiceTargetIdRef.current = null;
    }
  }, [effectiveVoiceDockStore, chatKey]);

  // Abort all in-flight media fetches and revoke all created media object URLs on unmount.
  useEffect(() => () => {
    DESKTOP_AUDIO_COORDINATOR.pauseAll();
    for (const token of mediaAbortByUrlRef.current.values()) {
      try { token?.controller?.abort?.(); } catch { /* ignore */ }
    }
    mediaAbortByUrlRef.current.clear();
    const revoker = typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function"
      ? (u) => URL.revokeObjectURL(u)
      : null;
    if (revoker) {
      for (const objUrl of mediaObjectUrlsRef.current.values()) {
        try { revoker(objUrl); } catch { /* ignore */ }
      }
    }
    mediaObjectUrlsRef.current.clear();
    mediaLoadStateRef.current.clear();
  }, []);

  const resolveRenderableMediaSrc = useCallback((rawUrl, { kind = "image", allowDataImage = false } = {}) => {
    const safe = sanitizeMediaUrl(rawUrl, { allowedOrigin: momentoOrigin, allowDataImage });
    if (!safe) return null;
    if (safe.toLowerCase().startsWith("data:")) return safe;
    return mediaObjectUrls[`${kind}:${safe}`] ?? null;
  }, [momentoOrigin, mediaObjectUrls]);

  const InlineAudioPlayer = useMemoHook(
    () => createInlineAudioPlayerComponent(React, jsx),
    [React, jsx],
  );

  const [mediaRetryNonce, setMediaRetryNonce] = useState(0);
  const retryAudioMedia = useCallback((safeUrl) => {
    if (!safeUrl) return;
    const entryKey = `audio:${safeUrl}`;
    mediaLoadStateRef.current.delete(entryKey);
    setMediaLoadState((prev) => {
      if (!(entryKey in prev)) return prev;
      const next = { ...prev };
      delete next[entryKey];
      return next;
    });
    setMediaRetryNonce((n) => n + 1);
  }, []);

  const retryImageMedia = useCallback((safeUrl) => {
    if (!safeUrl) return;
    const entryKey = `image:${safeUrl}`;
    mediaLoadStateRef.current.delete(entryKey);
    setMediaLoadState((prev) => {
      if (!(entryKey in prev)) return prev;
      const next = { ...prev };
      delete next[entryKey];
      return next;
    });
    setMediaRetryNonce((n) => n + 1);
  }, []);

  // Register with hostApprovalsStore so T3's native approval drawer knows this
  // native pill handles host approvals for the current chatKey.
  useEffect(() => {
    const frameId = approvalFrameIdRef.current;
    if (!hostApprovalsStore?.setFrameStatus || !chatKey) return undefined;
    hostApprovalsStore.setFrameStatus(frameId, {
      chatKey,
      ready: true,
      active: true,
    });
    return () => {
      hostApprovalsStore?.removeFrame?.(frameId);
    };
  }, [hostApprovalsStore, chatKey]);

  const publishAttentionPatch = useCallback((items, { sourceIds = null, openedItemId = null } = {}) => {
    if (!effectiveAttentionStore || !Array.isArray(items) || items.length === 0) return;
    const message = {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "patch",
      items,
    };
    const resolver = typeof resolveThreadId === "function"
      ? resolveThreadId
      : (typeof effectiveAttentionStore?.getResolveThreadId === "function"
        ? effectiveAttentionStore.getResolveThreadId()
        : getHostThreadIdResolver());
    selfUpdatingAttentionRef.current = true;
    try {
      if (typeof effectiveAttentionStore.patchTargetAcrossSources === "function") {
        effectiveAttentionStore.patchTargetAcrossSources(message, {
          defaultChatKey: null,
          resolveThreadId: resolver,
          fallbackSourceId: sourceIds ? null : widgetId,
          sourceIds,
          openedItemId,
        });
      } else if (!sourceIds && typeof effectiveAttentionStore.applyMessage === "function") {
        effectiveAttentionStore.applyMessage(widgetId, message, {
          defaultChatKey: null,
          resolveThreadId: resolver,
        });
      }
    } finally {
      selfUpdatingAttentionRef.current = false;
    }
  }, [effectiveAttentionStore, resolveThreadId, chatKey, widgetId]);

  const resolveCanonicalAttentionTarget = useCallback((fields) => {
    if (!fields) return null;
    const resolver = typeof resolveThreadId === "function"
      ? resolveThreadId
      : (typeof effectiveAttentionStore?.getResolveThreadId === "function"
        ? effectiveAttentionStore.getResolveThreadId()
        : getHostThreadIdResolver());
    const resolveBareThreadKey = (bareId) => {
      if (typeof bareId !== "string" || !bareId.trim()) return null;
      const cleanBare = bareId.trim();
      if (typeof resolver === "function") {
        try {
          const r = resolver(cleanBare);
          if (typeof r === "string" && r.trim()) {
            const parsedR = parseScopedThreadId(r.trim());
            if (parsedR?.envId && parsedR?.threadId) return `${parsedR.envId}:${parsedR.threadId}`;
          } else if (
            r && typeof r === "object"
            && typeof r.environmentId === "string" && r.environmentId.trim()
            && typeof r.threadId === "string" && r.threadId.trim()
          ) {
            return `${r.environmentId.trim()}:${r.threadId.trim()}`;
          }
        } catch {
          // ignore resolver errors
        }
      }
      if (
        typeof threadId === "string" && threadId.trim() && cleanBare === threadId.trim()
        && typeof chatKey === "string" && chatKey.trim()
      ) {
        return chatKey.trim();
      }
      return null;
    };
    let resolvedChatKey = fields.chatKey ?? null;
    if (!resolvedChatKey && fields.threadKey) {
      const parsedTk = parseScopedThreadId(fields.threadKey);
      if (parsedTk?.envId && parsedTk?.threadId) {
        resolvedChatKey = `${parsedTk.envId}:${parsedTk.threadId}`;
      } else if (fields.environmentId) {
        resolvedChatKey = `${fields.environmentId}:${fields.threadKey}`;
      } else {
        resolvedChatKey = resolveBareThreadKey(fields.threadKey);
      }
    }
    if (!resolvedChatKey && fields.href) {
      const parsedHref = parseScopedThreadId(fields.href);
      if (parsedHref?.envId && parsedHref?.threadId) {
        resolvedChatKey = `${parsedHref.envId}:${parsedHref.threadId}`;
      } else if (parsedHref?.threadId) {
        resolvedChatKey = resolveBareThreadKey(parsedHref.threadId);
      }
    }
    if (resolvedChatKey) {
      const projectSuffix = fields.project ? `|project:${fields.project.toLowerCase()}` : "";
      return {
        key: `chat:${resolvedChatKey}${projectSuffix}`,
        baseTarget: {
          chatKey: resolvedChatKey,
          ...(fields.project ? { project: fields.project } : { project: null, exactProject: true }),
        },
      };
    }
    const fallbackKey = questionAttentionGroupKey(fields);
    if (!fallbackKey) return null;
    return {
      key: fallbackKey,
      baseTarget: {
        ...fields,
        ...(!fields.project ? { project: null, exactProject: true } : {}),
      },
    };
  }, [resolveThreadId, effectiveAttentionStore, threadId, chatKey]);

  const syncQuestionRemovalToAttention = useCallback((removedQuestion) => {
    const itemId = normaliseAttentionItemId(removedQuestion?.id);
    if (!itemId) return;
    const targetFields = resolveQuestionAttentionTargetFields(removedQuestion);
    const canonical = resolveCanonicalAttentionTarget(targetFields);
    if (!canonical) return;
    // Legacy feeds sometimes carry only a label and count. Supply member IDs
    // solely to those sources when the local questions match that aggregate.
    const legacy = effectiveAttentionStore?.getSnapshot?.().filter(entry =>
      !entry.itemId && !entry.members && !entry.itemSourceThreadKeys
      && entry.label && entry.label === removedQuestion.title
      && resolveCanonicalAttentionTarget(entry)?.key === canonical.key);
    if (legacy?.length) {
      const others = rawQuestionsRef.current.filter(q => q.id !== itemId
        && resolveCanonicalAttentionTarget(resolveQuestionAttentionTargetFields(q))?.key === canonical.key);
      const group = buildQuestionAttentionItemForTarget([removedQuestion, ...others], canonical.baseTarget);
      const sources = legacy.filter(entry => entry.count === group?.count && entry.state === group.state);
      if (sources.length) publishAttentionPatch([group], { sourceIds: sources.map(entry => entry.sourceId) });
    }
    // The attention feed can already contain siblings missing from the pill.
    // Let each source remove just this member from its current snapshot.
    publishAttentionPatch([{
      ...canonical.baseTarget,
      itemId,
      state: "none",
    }]);
  }, [effectiveAttentionStore, publishAttentionPatch, resolveCanonicalAttentionTarget]);

  const syncQuestionOpenedToAttention = useCallback((openedQuestion, currentQuestions, openedItemId = null) => {
    const nowMsVal = Date.now();
    if (isApprovalQuestion(openedQuestion) && isApprovalExpired(openedQuestion, nowMsVal)) {
      syncQuestionRemovalToAttention(openedQuestion);
      return;
    }
    const targetFields = resolveQuestionAttentionTargetFields(openedQuestion);
    const canonical = resolveCanonicalAttentionTarget(targetFields);
    if (!canonical) return;
    const matching = (Array.isArray(currentQuestions) ? currentQuestions : EMPTY_LIST).filter((q) => {
      if (!q || (q.status && q.status !== "open")) return false;
      if (isApprovalQuestion(q) && isApprovalExpired(q, nowMsVal)) return false;
      const fields = resolveQuestionAttentionTargetFields(q);
      return resolveCanonicalAttentionTarget(fields)?.key === canonical.key;
    });
    const combined = openedQuestion?.id && matching.some((q) => q?.id === openedQuestion.id)
      ? matching
      : [openedQuestion, ...matching];
    const rebuilt = buildQuestionAttentionItemForTarget(combined, canonical.baseTarget, nowMsVal);
    if (rebuilt) {
      publishAttentionPatch([rebuilt], { openedItemId });
    }
  }, [publishAttentionPatch, resolveCanonicalAttentionTarget, syncQuestionRemovalToAttention]);

  const subscribeApprovals = useCallback(
    (listener) => (hostApprovalsStore?.subscribeApprovals ? hostApprovalsStore.subscribeApprovals(listener) : () => {}),
    [hostApprovalsStore],
  );
  const getApprovalsSnapshot = useCallback(() => {
    if (!hostApprovalsStore || !chatKey) return EMPTY_LIST;
    const raw = typeof hostApprovalsStore.getApprovalsForScope === "function"
      ? (hostApprovalsStore.getApprovalsForScope(chatKey, scope) ?? EMPTY_LIST)
      : (hostApprovalsStore.getApprovalsForChat?.(chatKey) ?? EMPTY_LIST);
    const next = Array.isArray(raw) ? raw : EMPTY_LIST;
    if (shallowEqualArray(approvalsSnapshotRef.current, next)) {
      return approvalsSnapshotRef.current;
    }
    approvalsSnapshotRef.current = next;
    return next;
  }, [hostApprovalsStore, chatKey, scope]);
  const hostApprovals = useSyncExternalStore(subscribeApprovals, getApprovalsSnapshot, getApprovalsSnapshot);
  const effectiveNowMs = Math.max(nowMs, Date.now());
  const allEnrichedHostApprovals = useMemoHook(
    () => enrichHostApprovalsForPill(hostApprovals, contextRef.current ?? EMPTY_CONTEXT, allowedIconOrigins),
    [hostApprovals, context, allowedIconOrigins],
  );
  // Keep expiry-filtered lists referentially stable across 1s `nowMs` ticks so
  // live elapsed-clock updates do not churn memoized callbacks, subscriptions,
  // or transcript-card notifications until an approval actually expires.
  const enrichedHostApprovalsRef = useRef(EMPTY_LIST);
  const enrichedHostApprovals = useMemoHook(() => {
    const next = allEnrichedHostApprovals.filter((item) => !isApprovalExpired(item, effectiveNowMs));
    if (shallowEqualArray(enrichedHostApprovalsRef.current, next)) {
      return enrichedHostApprovalsRef.current;
    }
    enrichedHostApprovalsRef.current = next;
    return next;
  }, [allEnrichedHostApprovals, effectiveNowMs]);
  const expiredHostApprovalsRef = useRef(EMPTY_LIST);
  const expiredHostApprovals = useMemoHook(() => {
    const next = allEnrichedHostApprovals.filter((item) => isApprovalExpired(item, effectiveNowMs));
    if (shallowEqualArray(expiredHostApprovalsRef.current, next)) {
      return expiredHostApprovalsRef.current;
    }
    expiredHostApprovalsRef.current = next;
    return next;
  }, [allEnrichedHostApprovals, effectiveNowMs]);

  const orchestratorLink = scope === "inbox" ? null : context.orchestratorThreadLink ?? null;
  const hostDescendantThreadKeys = useMemoHook(
    () => (hostDescendantThreadKeysSig ? hostDescendantThreadKeysSig.split("\0") : EMPTY_LIST),
    [hostDescendantThreadKeysSig],
  );

  // Fetch questions and pinned-feed task data from Momento API (1:1 parity with /embed/pinned-feed).
  const refreshData = useCallback(async (signal, opts = null) => {
    if (!client) return;
    cancelRefreshRetryTimer();
    if (opts?.skipSilentRetry) {
      resetOutageGraceState();
    }
    const requestStartedAtMs = Date.now();
    const seq = ++refreshSeqRef.current;
    // Release this pane's old reads before retrying. Otherwise Retry can join
    // the stalled poll it is meant to replace. Other panes keep their readers.
    const previous = refreshInFlightRef.current;
    previous?.controller.abort();
    const controller = new AbortController();
    const readSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    refreshInFlightRef.current = { controller, scopeKey: refreshScopeKey, replaceable: false };
    if (previous?.replaceable && !opts?.skipSilentRetry) {
      // The same poll notifies all panes synchronously. Let them all release
      // their old subscriptions before sharing the replacement request.
      await Promise.resolve();
      if (readSignal.aborted) {
        if (refreshInFlightRef.current?.controller === controller) refreshInFlightRef.current = null;
        return;
      }
    }
    const refreshDraftSeq = draftMutationSeqRef.current;
    const opChatKey = chatKey;
    const opScopeKey = refreshScopeKey;
    const queryProject = scope === "project" && projectKey ? projectKey : null;
    const issueProject = (scope === "project" || scope === "thread") && projectKey ? projectKey : null;
    const queryThreadKey = scope === "thread"
      ? (chatKey || (environmentId && threadId ? `${environmentId}:${threadId}` : threadId) || null)
      : null;

    const retryDelays = Array.isArray(silentRetryDelays)
      ? silentRetryDelays
      : REFRESH_SILENT_RETRY_DELAYS_MS;
    const isDefaultDelays = retryDelays === REFRESH_SILENT_RETRY_DELAYS_MS;
    const configuredDelaySum = retryDelays.reduce(
      (sum, d) => sum + (Number.isFinite(d) && d > 0 ? d : 0),
      0,
    );
    const maxTotalJitter = Number.isFinite(silentRetryJitterMs) && silentRetryJitterMs > 0
      ? silentRetryJitterMs * retryDelays.length
      : 0;
    const minGraceMs = isDefaultDelays ? REFRESH_SILENT_RETRY_MIN_GRACE_MS : configuredDelaySum;
    const maxGraceMs = isDefaultDelays
      ? REFRESH_SILENT_RETRY_HARD_CEILING_MS
      : configuredDelaySum + maxTotalJitter;

    const scheduleOutageDeadline = (startMs, fallbackMsg) => {
      if (outageDeadlineTimerRef.current !== null || typeof setTimeout !== "function") return;
      const elapsed = Math.max(0, Date.now() - startMs);
      const remaining = Math.max(0, maxGraceMs - elapsed);
      const surfaceNow = () => {
        cancelOutageDeadlineTimer();
        if (
          !isMountedRef.current
          || signal?.aborted
          || activeChatKeyRef.current !== opChatKey
          || activeScopeKeyRef.current !== opScopeKey
          || outageStartMsRef.current === null
        ) {
          return;
        }
        cancelRefreshRetryTimer();
        refreshRetryAttemptRef.current = 0;
        outageStartMsRef.current = null;
        outageSurfacedRef.current = true;
        // A poll after the deadline must be able to recover a hung refresh.
        if (refreshInFlightRef.current) refreshInFlightRef.current.replaceable = true;
        const surfacedMsg = lastTransientErrorMsgRef.current || fallbackMsg;
        lastTransientErrorMsgRef.current = null;
        pendingSseRefreshRef.current = false;
        setLoadError(surfacedMsg);
      };
      if (remaining <= 0) {
        surfaceNow();
        return;
      }
      const onDeadlineAbort = () => {
        cancelOutageDeadlineTimer();
      };
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", onDeadlineAbort, { once: true });
        outageDeadlineAbortCleanupRef.current = () => {
          signal.removeEventListener?.("abort", onDeadlineAbort);
        };
      }
      outageDeadlineTimerRef.current = setTimeout(surfaceNow, remaining);
    };

    let earlySettledFatal = false;
    const handleEarlySubError = (err, sharedStartMs) => {
      if (
        !err
        || err?.name === "AbortError"
        || earlySettledFatal
        || signal?.aborted
        || !isMountedRef.current
        || activeChatKeyRef.current !== opChatKey
        || activeScopeKeyRef.current !== opScopeKey
        || seq !== refreshSeqRef.current
      ) {
        return;
      }
      const msg = err instanceof Error && err.message
        ? err.message
        : "Unable to load Momento updates.";
      if (isMomentoAuthError(err) || !isTransientMomentoSyncError(err)) {
        earlySettledFatal = true;
        if (refreshInFlightRef.current) refreshInFlightRef.current.replaceable = true;
        resetOutageGraceState();
        if (isMomentoAuthError(err)) {
          effectivePillStore?.clear?.();
          rawQuestionsRef.current = EMPTY_LIST;
          setRawQuestions(EMPTY_LIST);
          setRawIssues(EMPTY_LIST);
          setRawAdrs(EMPTY_LIST);
          setAdrDetailById({});
          setAdrHydratingId(null);
          setAdrHydrationError(null);
          setAdrReviewDraftById({});
          setAdrCommentById({});
          setExpandedAdrId(null);
          setFeedState(EMPTY_FEED_STATE);
          cachedMomentoScopeKeyRef.current = null;
          hasCachedMomentoItemsForScopeRef.current = false;
        }
        setLoadError(msg);
        return;
      }
      if (opts?.skipSilentRetry || outageSurfacedRef.current) {
        if (refreshInFlightRef.current) refreshInFlightRef.current.replaceable = true;
        return;
      }
      if (!lastTransientErrorMsgRef.current) {
        lastTransientErrorMsgRef.current = msg;
      }
      const nowMs = Date.now();
      const startMs = Math.min(requestStartedAtMs, nowMs, Number.isFinite(sharedStartMs) ? sharedStartMs : nowMs);
      if (outageStartMsRef.current === null || startMs < outageStartMsRef.current) {
        // A shared sibling may already have consumed more of the grace window.
        cancelOutageDeadlineTimer();
        outageStartMsRef.current = startMs;
      }
      if (isDefaultDelays) {
        scheduleOutageDeadline(outageStartMsRef.current, msg);
      }
    };

    const observeEarlyError = (promise) => {
      if (promise && typeof promise.then === "function") {
        promise.then(undefined, (err) => {
          handleEarlySubError(err);
        });
      }
      return promise;
    };

    const subtaskThreadKeys = hostDescendantThreadKeys;
    // Always omit the server-side `project` filter on `listQuestions` so
    // `project: null` approvals (e.g. agent-resource-broker approvals matching
    // `approval.subject.lineage`), repo-alias projects (e.g. `t3-infinity` vs
    // `t3-custom-frontend`), and sidebar-routed project questions reach
    // client-side `filterQuestionsByScope`.
    const questionsQueryProject = null;

    const isAdrsOnly = opts?.adrsOnly === true;
    const isQuestionsOnly = opts?.questionsOnly === true;
    const canSkipFeed = (isAdrsOnly || isQuestionsOnly)
      && Boolean(feedStateRef.current?.loaded);
    const usePinnedFeed = typeof client.loadPinnedFeedData === "function";
    const feedPromise = canSkipFeed
      ? Promise.resolve(null)
      : observeEarlyError(
        usePinnedFeed
          ? client.loadPinnedFeedData({
            scope,
            projectKey,
            projectName: contextRef.current?.projectName ?? null,
            workspacePath: contextRef.current?.workspacePath ?? null,
            chatKey,
            threadId,
            environmentId,
            subtaskThreadKeys,
            reuseInbox: isQuestionsOnly,
            orchestratorThreadLink: orchestratorLink,
            onEarlyError: handleEarlySubError,
          }, readSignal)
          : (typeof client.listActiveAndWaitingIssues === "function"
            ? client.listActiveAndWaitingIssues({ project: issueProject }, readSignal, handleEarlySubError)
            : (typeof client.listIssues === "function"
              ? client.listIssues({ project: issueProject }, readSignal, handleEarlySubError)
              : Promise.resolve(EMPTY_LIST))),
      );

    const routedProjectsForFetch = [];
    const routedProjectsForFetchSeen = new Set();
    const addRoutedProjectForFetch = (raw) => {
      if (typeof raw !== "string") return;
      const clean = raw.trim();
      if (!clean) return;
      const lower = clean.toLowerCase();
      if (routedProjectsForFetchSeen.has(lower)) return;
      routedProjectsForFetchSeen.add(lower);
      routedProjectsForFetch.push(clean);
    };
    for (const p of (effectiveAttentionStore?.getRoutedProjectsForChat?.(chatKey) ?? EMPTY_LIST)) {
      addRoutedProjectForFetch(p);
    }
    if (Array.isArray(contextRef.current?.routedProjects)) {
      for (const p of contextRef.current.routedProjects) addRoutedProjectForFetch(p);
    }
    const routedTargetsForFetch = effectiveAttentionStore?.getRoutedTargetsForChat?.(chatKey) ?? EMPTY_LIST;

    const fetchListQuestionsWithRouting = async () => {
      const primary = await client.listQuestions(
        { status: "open", project: questionsQueryProject, threadKey: queryThreadKey },
        readSignal,
        handleEarlySubError,
      );
      if (!Array.isArray(primary)) return primary;
      const primaryMeta = primary.__fetchMeta ?? null;
      const primaryTruncated = Boolean(primaryMeta ? primaryMeta.truncated : primary.length >= 100);
      const extraProjects = [];
      const extraSeen = new Set();
      const addExtra = (p) => {
        if (typeof p !== "string") return;
        const clean = p.trim();
        if (!clean) return;
        const lower = clean.toLowerCase();
        if (extraSeen.has(lower)) return;
        extraSeen.add(lower);
        extraProjects.push(clean);
      };
      if (routedProjectsForFetch.length > 0 && (primaryTruncated || queryThreadKey !== null)) {
        for (const p of routedProjectsForFetch) addExtra(p);
      }
      if (primaryTruncated && scope === "project") {
        addExtra(projectKey);
        if (feedStateRef.current?.project) {
          addExtra(feedStateRef.current.project);
        }
        if (Array.isArray(contextRef.current?.projectAliases)) {
          for (const p of contextRef.current.projectAliases) addExtra(p);
        }
      }
      if (extraProjects.length === 0) {
        const primaryFailedCount = typeof primaryMeta?.failedCount === "number" ? primaryMeta.failedCount : 0;
        const primaryComplete = primaryFailedCount === 0 && !primaryTruncated;
        const completedProjects = primaryMeta?.completedProjects instanceof Set
          ? new Set(primaryMeta.completedProjects)
          : new Set();
        if (primaryComplete && typeof questionsQueryProject === "string" && questionsQueryProject.trim()) {
          completedProjects.add(questionsQueryProject.trim().toLowerCase());
        }
        Object.defineProperty(primary, "__fetchMeta", {
          value: Object.freeze({
            complete: primaryComplete,
            globalComplete: typeof primaryMeta?.globalComplete === "boolean"
              ? primaryMeta.globalComplete
              : (primaryComplete && !queryThreadKey && !questionsQueryProject),
            directComplete: typeof primaryMeta?.directComplete === "boolean"
              ? primaryMeta.directComplete
              : primaryComplete,
            truncated: primaryTruncated,
            completedProjects,
            failedCount: primaryFailedCount,
          }),
          enumerable: false,
          configurable: true,
        });
        return primary;
      }
      const extraResults = await Promise.allSettled(
        extraProjects.map((proj) => client.listQuestions(
          { status: "open", project: proj, threadKey: null },
          readSignal,
          handleEarlySubError,
        )),
      );
      const seenIds = new Set();
      const merged = [];
      for (const item of primary) {
        const id = item?.id;
        if (id && seenIds.has(id)) continue;
        if (id) seenIds.add(id);
        merged.push(item);
      }
      let failedCount = 0;
      let anyTruncated = primaryTruncated;
      const completedProjects = new Set();
      const extraErrors = [];
      for (let i = 0; i < extraResults.length; i += 1) {
        const res = extraResults[i];
        const proj = extraProjects[i];
        if (res.status === "fulfilled" && Array.isArray(res.value)) {
          const m = res.value.__fetchMeta ?? null;
          const isTrunc = Boolean(m ? m.truncated : res.value.length >= 100);
          if (isTrunc) anyTruncated = true;
          else completedProjects.add(proj.toLowerCase());
          for (const item of res.value) {
            const id = item?.id;
            if (id && seenIds.has(id)) continue;
            if (id) seenIds.add(id);
            merged.push(item);
          }
        } else {
          failedCount += 1;
          if (res.status === "rejected" && res.reason) {
            extraErrors.push(res.reason);
          }
        }
      }
      const extraAuthErrors = extraErrors.filter((err) => isMomentoAuthError(err));
      if (extraAuthErrors.length > 0) {
        throw pickHighestSeverityMomentoError(extraAuthErrors);
      }
      if (!primaryTruncated && typeof questionsQueryProject === "string" && questionsQueryProject.trim()) {
        completedProjects.add(questionsQueryProject.trim().toLowerCase());
      }
      Object.defineProperty(merged, "__fetchMeta", {
        value: Object.freeze({
          complete: failedCount === 0 && !anyTruncated,
          globalComplete: failedCount === 0 && !queryThreadKey && !questionsQueryProject && !primaryTruncated,
          directComplete: failedCount === 0 && !primaryTruncated,
          truncated: anyTruncated,
          completedProjects,
          failedCount,
        }),
        enumerable: false,
        configurable: true,
      });
      return merged;
    };

    const canSkipQuestions = isAdrsOnly && Boolean(scopeQuestionsSettledRef.current);
    const questionsPromise = canSkipQuestions
      ? Promise.resolve(null)
      : observeEarlyError(
        scope === "thread" && typeof client.listQuestionsForThread === "function"
          ? client.listQuestionsForThread({
            status: "open",
            project: null,
            routedProjects: routedProjectsForFetch,
            routedTargets: routedTargetsForFetch,
            chatKey,
            threadId,
            environmentId,
            onEarlyError: handleEarlySubError,
          }, readSignal)
          : (typeof client.listQuestions === "function"
            ? fetchListQuestionsWithRouting()
            : Promise.resolve(EMPTY_LIST)),
      );

    const shouldFetchAdrs = typeof client.listAdrs === "function"
      && (!isQuestionsOnly || !adrsLoadedRef.current);
    const adrsPromise = shouldFetchAdrs
      ? client.listAdrs(
        { status: "proposed", limit: 100 },
        readSignal,
      ).then((res) => {
        if (readSignal.aborted || !isMountedRef.current
          || activeChatKeyRef.current !== opChatKey || activeScopeKeyRef.current !== opScopeKey) {
          return res;
        }
        const list = Array.isArray(res?.adrs) ? res.adrs : EMPTY_LIST;
        const adrsChanged = !deepEqualJson(rawAdrsRef.current, list);
        if (adrsChanged) {
          rawAdrsRef.current = list;
          setRawAdrs(list);
        }
        if (!adrsLoadedRef.current) {
          adrsLoadedRef.current = true;
          setAdrsLoaded(true);
        }
        if (adrsChanged && effectiveAttentionStore && typeof effectiveAttentionStore.applyMessage === "function") {
          const adrItems = buildAdrAttentionItems(list);
          selfUpdatingAttentionRef.current = true;
          try {
            effectiveAttentionStore.applyMessage("momento-adrs", {
              protocol: WIDGET_PROTOCOL,
              type: "t3:widget_attention",
              mode: "replace",
              items: adrItems,
            }, {
              defaultChatKey: null,
              resolveThreadId: typeof resolveThreadId === "function"
                ? resolveThreadId
                : (typeof effectiveAttentionStore?.getResolveThreadId === "function"
                  ? effectiveAttentionStore.getResolveThreadId()
                  : getHostThreadIdResolver()),
            });
          } finally {
            selfUpdatingAttentionRef.current = false;
          }
        }
        const openId = expandedAdrIdRef.current;
        if (openId) {
          const summaryRow = list.find((row) => row?.id === openId);
          const cached = adrDetailByIdRef.current[openId];
          if (summaryRow && cached && summaryRow.revision !== cached.revision) {
            void loadAdrDetailRef.current?.(openId);
          }
        }
        return res;
      }).catch(() => {
        // Graceful fallback: missing/failing /api/v1/adrs must never block Momento sync.
        return null;
      })
      : Promise.resolve(null);

    // Show questions without waiting for the slowest task project. An older
    // response must never replace edits or resurrect a locally settled item.
    let filteredQuestions = null;
    let questionsAppliedEagerly = false;
    const applyQuestions = Promise.resolve(questionsPromise).then((questions) => {
      if (!Array.isArray(questions) || readSignal.aborted || !isMountedRef.current
        || activeChatKeyRef.current !== opChatKey || activeScopeKeyRef.current !== opScopeKey
        || seq <= lastQuestionsSeqRef.current || seq <= lastSettledSeqRef.current) return questions;
      lastQuestionsSeqRef.current = seq;
      questionsAppliedEagerly = true;
      const previous = new Map(rawQuestionsRef.current.map((q) => [q.id, q]));
      filteredQuestions = mergeHydratedQuestions(
        filterOutSettledQuestions(questions),
        rawQuestionsRef.current,
      );
      // An opened event can lack approval metadata. Correct the provisional
      // sidebar target when the authoritative question arrives.
      for (const question of filteredQuestions) {
        const old = previous.get(question.id);
        if (old && isApprovalQuestion(old) !== isApprovalQuestion(question)) {
          syncQuestionOpenedToAttention(question, filteredQuestions);
        }
      }
      const qFetchMeta = questions.__fetchMeta ?? null;
      const fetchHadFailure = Boolean(qFetchMeta && qFetchMeta.failedCount > 0);
      const fetchTruncated = Boolean(qFetchMeta ? qFetchMeta.truncated : questions.length >= 100);
      const fetchIncomplete = Boolean(
        fetchHadFailure
        || fetchTruncated
        || (qFetchMeta && qFetchMeta.complete === false),
      );
      if (!fetchIncomplete) {
        const questionsUnchanged = deepEqualJson(rawQuestionsRef.current, filteredQuestions);
        if (!questionsUnchanged) {
          rawQuestionsRef.current = filteredQuestions;
          setRawQuestions(filteredQuestions);
        }
        setQuestionsLoaded(true);
        scopeQuestionsSettledRef.current = true;
        if (!questionsUnchanged) {
          effectivePillStore?.setQuestions?.(pillStoreKey, filteredQuestions, { meta: pillStoreMetaRef.current });
        }
        if (qFetchMeta?.globalComplete) {
          if (!questionsUnchanged) {
            effectivePillStore?.setInboxQuestions?.(filteredQuestions);
          }
          const activeIdsList = filteredQuestions.map((q) => q?.id).filter(Boolean).sort();
          const activeIdsSig = activeIdsList.join("\u001f");
          if (lastPrunedApprovalIdsSigRef.current !== activeIdsSig) {
            lastPrunedApprovalIdsSigRef.current = activeIdsSig;
            pruneLocalApprovalReasonDrafts({
              activeIds: new Set(activeIdsList),
            });
          }
        } else if (!questionsUnchanged && filteredQuestions.length > 0) {
          effectivePillStore?.seedInboxQuestions?.(filteredQuestions, { settledIds: settledQuestionIdsRef.current });
        }
        mergeServerDraftsIntoState(filteredQuestions, {
          forceClear: seq === refreshSeqRef.current && !pendingSseRefreshRef.current && typeof client.saveQuestionDraft === "function",
          minPromptSeq: refreshDraftSeq,
        });
      }
      return questions;
    });
    let qResult;
    let iResult;
    try {
      void adrsPromise;
      [qResult, iResult] = await Promise.allSettled([applyQuestions, feedPromise]);
    } finally {
      if (refreshInFlightRef.current?.controller === controller) {
        refreshInFlightRef.current = null;
      }
    }
    if (readSignal.aborted) {
      if (seq === refreshSeqRef.current) {
        resetOutageGraceState();
      }
      return;
    }
    if (earlySettledFatal) {
      return;
    }
    if (
      !isMountedRef.current
      || activeChatKeyRef.current !== opChatKey
      || activeScopeKeyRef.current !== opScopeKey
      || seq <= lastAppliedSeqRef.current
    ) {
      return;
    }
    const isLatestRefresh = seq === refreshSeqRef.current && !pendingSseRefreshRef.current;
    const hadScopedCachedItems = cachedMomentoScopeKeyRef.current === opScopeKey
      && hasCachedMomentoItemsForScopeRef.current;

    const qOk = canSkipQuestions || (qResult.status === "fulfilled" && Array.isArray(qResult.value));
    const iOk = canSkipFeed || (iResult.status === "fulfilled" && (usePinnedFeed ? Boolean(iResult.value && typeof iResult.value === "object") : Array.isArray(iResult.value)));
    // A cancelled read can reject independently of the outer signal. Keep
    // the previous snapshot for that read and still report a real sibling error.
    const qErr = qResult.status === "rejected" && qResult.reason?.name !== "AbortError" ? qResult.reason : null;
    const iErr = iResult.status === "rejected" && iResult.reason?.name !== "AbortError" ? iResult.reason : null;
    const authErr = isMomentoAuthError(qErr)
      ? qErr
      : (isMomentoAuthError(iErr) ? iErr : null);
    const firstErr = authErr ?? pickHighestSeverityMomentoError([qErr, iErr]);

    // Never allow a superseded failing refresh to commit an error or schedule a
    // delayed retry while a newer refresh is already in flight.
    if ((authErr || firstErr) && seq !== refreshSeqRef.current) {
      return;
    }
    lastAppliedSeqRef.current = seq;
    const canApplySnapshot = seq > lastSettledSeqRef.current;

    if (canApplySnapshot && !canSkipQuestions && qOk) {
      const qFetchMeta = qResult.value.__fetchMeta ?? null;
      const fetchHadFailure = Boolean(qFetchMeta && qFetchMeta.failedCount > 0);
      const fetchTruncated = Boolean(qFetchMeta ? qFetchMeta.truncated : qResult.value.length >= 100);
      const fetchIncomplete = Boolean(
        fetchHadFailure
        || fetchTruncated
        || (qFetchMeta && qFetchMeta.complete === false),
      );
      const globalComplete = typeof qFetchMeta?.globalComplete === "boolean"
        ? qFetchMeta.globalComplete
        : (!fetchHadFailure && !queryThreadKey && !questionsQueryProject && !fetchTruncated);
      const directComplete = typeof qFetchMeta?.directComplete === "boolean"
        ? qFetchMeta.directComplete
        : (!fetchHadFailure && !fetchTruncated);
      const completedProjects = qFetchMeta?.completedProjects instanceof Set
        ? qFetchMeta.completedProjects
        : new Set();
      const completedThreadKeys = qFetchMeta?.completedThreadKeys instanceof Set
        ? qFetchMeta.completedThreadKeys
        : new Set();
      if (!questionsAppliedEagerly || !Array.isArray(filteredQuestions)) {
        filteredQuestions = mergeHydratedQuestions(
          filterOutSettledQuestions(qResult.value),
          rawQuestionsRef.current,
        );
      }
      const completedDirectKeys = new Set();
      if (isLatestRefresh && !fetchHadFailure && scope === "thread") {
        for (const k of completedThreadKeys) {
          if (typeof k === "string" && k.trim()) completedDirectKeys.add(k.trim());
        }
      }
      const canEvictForRefresh = (isActiveDirect, isCompletedKey, projLower) => {
        if (!isLatestRefresh || fetchHadFailure) return false;
        if (globalComplete) return true;
        if (projLower && completedProjects.has(projLower)) return true;
        if (scope === "thread" && isActiveDirect && directComplete) return true;
        if (scope === "thread" && isCompletedKey) return true;
        return false;
      };
      const isQuestionCompletedKey = (item) => {
        if (!item || typeof item !== "object" || completedDirectKeys.size === 0) return false;
        const fields = resolveQuestionAttentionTargetFields(item);
        const itemChatKey = fields?.chatKey ?? extractHostChatKey(item) ?? null;
        const itemThreadKey = fields?.threadKey
          ?? (typeof item.thread_key === "string" && item.thread_key.trim() ? item.thread_key.trim() : null);
        const itemHref = fields?.href
          ?? (typeof item.thread_link === "string" && item.thread_link.trim() ? item.thread_link.trim() : null)
          ?? (typeof item.threadLink === "string" && item.threadLink.trim() ? item.threadLink.trim() : null);
        const parsedItemChat = itemChatKey ? parseScopedThreadId(itemChatKey) : null;
        const parsedHref = itemHref ? parseScopedThreadId(itemHref) : null;
        const itemEnv = fields?.environmentId ?? parsedItemChat?.envId ?? parsedHref?.envId ?? null;
        const itemBareThreadId = parsedItemChat?.threadId
          ?? parsedHref?.threadId
          ?? (itemThreadKey ? (parseScopedThreadId(itemThreadKey)?.threadId ?? itemThreadKey) : null);

        // When the item carries an explicit environment, only an exact env-scoped
        // completed query key may evict it; an empty bare thread-ID query must never
        // evict an env-scoped approval whose scoped query was truncated or incomplete.
        if (itemEnv) {
          if (itemChatKey && parsedItemChat?.envId && completedDirectKeys.has(itemChatKey)) return true;
          if (itemBareThreadId && completedDirectKeys.has(`${itemEnv}:${itemBareThreadId}`)) return true;
          return false;
        }
        if (itemThreadKey && completedDirectKeys.has(itemThreadKey)) return true;
        if (itemBareThreadId && completedDirectKeys.has(itemBareThreadId)) return true;
        return false;
      };
      const isQuestionActiveDirectChat = (item) => {
        if (!item || typeof item !== "object") return false;
        const fields = resolveQuestionAttentionTargetFields(item);
        const itemChatKey = fields?.chatKey ?? extractHostChatKey(item) ?? null;
        const itemThreadKey = fields?.threadKey
          ?? (typeof item.thread_key === "string" && item.thread_key.trim() ? item.thread_key.trim() : null);
        const itemHref = fields?.href
          ?? (typeof item.thread_link === "string" && item.thread_link.trim() ? item.thread_link.trim() : null)
          ?? (typeof item.threadLink === "string" && item.threadLink.trim() ? item.threadLink.trim() : null);
        const cleanEnv = typeof environmentId === "string" && environmentId.trim() ? environmentId.trim() : null;
        const parsedItemChat = itemChatKey ? parseScopedThreadId(itemChatKey) : null;
        const itemEnv = fields?.environmentId ?? parsedItemChat?.envId ?? null;
        if (cleanEnv && itemEnv && itemEnv !== cleanEnv) return false;
        if (chatKey && itemChatKey === chatKey) return true;
        if (!itemChatKey && threadId && itemThreadKey === threadId) return true;
        if (itemHref) {
          const parsedHref = parseScopedThreadId(itemHref);
          if (parsedHref?.threadId) {
            if (cleanEnv && parsedHref.envId && parsedHref.envId !== cleanEnv) return false;
            if (parsedHref.envId) {
              if (chatKey && `${parsedHref.envId}:${parsedHref.threadId}` === chatKey) return true;
            } else if (threadId && parsedHref.threadId === threadId) {
              return true;
            }
          }
        }
        return false;
      };
      if (fetchIncomplete || !isLatestRefresh) {
        // Partial fetch failure, truncated pagination, OR superseded in-flight refresh:
        // NEVER wipe previously loaded / newly opened questions for incomplete scopes,
        // while still evicting stale items from scopes that completed cleanly (e.g. a
        // complete empty project refresh while the global list is truncated) so pill
        // counters stay in lockstep with sidebar rows.
        const shouldPruneCompleted = Boolean(
          isLatestRefresh
          && !fetchHadFailure
          && (
            globalComplete
            || completedProjects.size > 0
            || completedThreadKeys.size > 0
            || (directComplete && scope === "thread")
          ),
        );
        if (filteredQuestions.length > 0 || shouldPruneCompleted) {
          const mergeAndPrune = (prev) => {
            const prevList = Array.isArray(prev) ? filterOutSettledQuestions(prev) : EMPTY_LIST;
            const byId = new Map();
            const ordered = [];
            for (const item of filteredQuestions) {
              if (item?.id) byId.set(item.id, item);
              ordered.push(item);
            }
            for (const item of prevList) {
              if (item?.id && byId.has(item.id)) continue;
              if (shouldPruneCompleted) {
                const itemProj = typeof item?.project === "string" ? item.project.trim().toLowerCase() : "";
                if (canEvictForRefresh(isQuestionActiveDirectChat(item), isQuestionCompletedKey(item), itemProj)) continue;
              }
              ordered.push(item);
            }
            return ordered;
          };
          const nextMerged = mergeAndPrune(rawQuestionsRef.current);
          rawQuestionsRef.current = nextMerged;
          setRawQuestions((prev) => mergeAndPrune(prev));
          effectivePillStore?.setQuestions?.(pillStoreKey, nextMerged, { meta: pillStoreMetaRef.current });
          if (filteredQuestions.length > 0) {
            effectivePillStore?.seedInboxQuestions?.(filteredQuestions, { settledIds: settledQuestionIdsRef.current });
          }
        }
      } else {
        const questionsUnchanged = deepEqualJson(rawQuestionsRef.current, filteredQuestions);
        if (!questionsUnchanged) {
          rawQuestionsRef.current = filteredQuestions;
          setRawQuestions(filteredQuestions);
          effectivePillStore?.setQuestions?.(pillStoreKey, filteredQuestions, { meta: pillStoreMetaRef.current });
        }
        if (globalComplete) {
          if (!questionsUnchanged) {
            effectivePillStore?.setInboxQuestions?.(filteredQuestions);
          }
          const activeIdsList = filteredQuestions.map((q) => q?.id).filter(Boolean).sort();
          const activeIdsSig = activeIdsList.join("\u001f");
          if (lastPrunedApprovalIdsSigRef.current !== activeIdsSig) {
            lastPrunedApprovalIdsSigRef.current = activeIdsSig;
            pruneLocalApprovalReasonDrafts({
              activeIds: new Set(activeIdsList),
            });
          }
        } else if (!questionsUnchanged && filteredQuestions.length > 0) {
          effectivePillStore?.seedInboxQuestions?.(filteredQuestions, { settledIds: settledQuestionIdsRef.current });
        }
      }
      setQuestionsLoaded(true);
      if (!fetchIncomplete) {
        scopeQuestionsSettledRef.current = true;
      }
      mergeServerDraftsIntoState(filteredQuestions, {
        forceClear: isLatestRefresh && !fetchIncomplete && typeof client.saveQuestionDraft === "function",
        minPromptSeq: refreshDraftSeq,
      });
      // Reconcile any stale sidebar attention entries targeting this chatKey (or projects
      // routed onto this chatKey) ONLY when the live question fetch is the latest refresh
      // and completed cleanly without partial failures or pagination truncation for that scope.
      if (
        isLatestRefresh
        && !fetchHadFailure
        && seq === refreshSeqRef.current
        && effectiveAttentionStore
        && typeof effectiveAttentionStore.getSnapshot === "function"
      ) {
        const nowMsVal = Date.now();
        const sidebarQuestionSource = Array.isArray(rawQuestionsRef.current)
          ? rawQuestionsRef.current
          : filteredQuestions;
        const activeOpenQuestions = sidebarQuestionSource.filter(
          (q) => q && (!q.status || q.status === "open") && !(isApprovalQuestion(q) && isApprovalExpired(q, nowMsVal)),
        );
        const routedForChat = new Set(
          (effectiveAttentionStore.getRoutedProjectsForChat?.(chatKey) ?? EMPTY_LIST)
            .map((p) => String(p).trim().toLowerCase())
            .filter(Boolean),
        );
        if (scope === "project") {
          if (typeof projectKey === "string" && projectKey.trim()) {
            routedForChat.add(projectKey.trim().toLowerCase());
          }
          if (Array.isArray(contextRef.current?.projectAliases)) {
            for (const alias of contextRef.current.projectAliases) {
              if (typeof alias === "string" && alias.trim()) {
                routedForChat.add(alias.trim().toLowerCase());
              }
            }
          }
        }
        const reconcilePatches = [];
        const seenPatchKeys = new Set();
        const snapshotEntries = effectiveAttentionStore.getSnapshot() ?? EMPTY_LIST;
        const routedTargetsForChat = effectiveAttentionStore.getRoutedTargetsForChat?.(chatKey) ?? EMPTY_LIST;
        const cleanActiveEnv = typeof environmentId === "string" && environmentId.trim()
          ? environmentId.trim()
          : (typeof chatKey === "string" && chatKey.trim() ? parseScopedThreadId(chatKey)?.envId ?? null : null);
        const effectiveActiveThreadId = (typeof threadId === "string" && threadId.trim() ? threadId.trim() : null)
          ?? (typeof chatKey === "string" && chatKey.trim() ? parseScopedThreadId(chatKey)?.threadId ?? null : null);
        const directChatKeys = new Set();
        if (typeof chatKey === "string" && chatKey.trim()) directChatKeys.add(chatKey.trim());
        if (cleanActiveEnv && effectiveActiveThreadId) {
          directChatKeys.add(`${cleanActiveEnv}:${effectiveActiveThreadId}`);
        }
        for (const entry of snapshotEntries) {
          if (!entry || entry.state === "none") continue;
          const entryEnvClean = typeof entry.environmentId === "string" && entry.environmentId.trim()
            ? entry.environmentId.trim()
            : (entry.chatKey ? parseScopedThreadId(entry.chatKey)?.envId ?? null : null);
          const directEnvCompatible = !cleanActiveEnv || !entryEnvClean || entryEnvClean === cleanActiveEnv;
          const isDirectChat = Boolean(
            directEnvCompatible && (
              (entry.chatKey && directChatKeys.has(entry.chatKey))
              || (entry.threadId && effectiveActiveThreadId && entry.threadId === effectiveActiveThreadId)
              || (entry.rawThreadId && effectiveActiveThreadId && entry.rawThreadId === effectiveActiveThreadId)
            ),
          );
          const entryProjLower = typeof entry.project === "string" ? entry.project.trim().toLowerCase() : "";
          const isRoutedProject = Boolean(entryProjLower && routedForChat.has(entryProjLower));
          const isRoutedTarget = routedTargetsForChat.some((rt) => {
            if (!rt || typeof rt !== "object") return false;
            const rtProjLower = typeof rt.project === "string" ? rt.project.trim().toLowerCase() : "";
            if (rtProjLower !== entryProjLower) return false;
            const rtEnv = typeof rt.environmentId === "string" && rt.environmentId.trim()
              ? rt.environmentId.trim()
              : (rt.chatKey ? parseScopedThreadId(rt.chatKey)?.envId ?? null : null);
            if (rtEnv && entryEnvClean && rtEnv !== entryEnvClean) return false;
            if (rt.chatKey && entry.chatKey && rt.chatKey === entry.chatKey) return true;
            if (rt.threadId && (entry.threadId === rt.threadId || entry.rawThreadId === rt.threadId)) return true;
            return false;
          });
          const isSourceKeyCompleted = (rawSourceThreadKey) => {
            if (completedDirectKeys.size === 0) return false;
            const cleanSourceKey = typeof rawSourceThreadKey === "string" && rawSourceThreadKey.trim()
              ? rawSourceThreadKey.trim()
              : null;
            const isBareSourceThreadKey = Boolean(
              cleanSourceKey && !parseScopedThreadId(cleanSourceKey)?.envId,
            );
            if (isBareSourceThreadKey) {
              return completedDirectKeys.has(cleanSourceKey);
            }
            if (entryEnvClean) {
              return Boolean(
                (entry.chatKey && parseScopedThreadId(entry.chatKey)?.envId && completedDirectKeys.has(entry.chatKey))
                || (entry.threadId && completedDirectKeys.has(`${entryEnvClean}:${entry.threadId}`))
                || (entry.rawThreadId && completedDirectKeys.has(`${entryEnvClean}:${entry.rawThreadId}`))
              );
            }
            return Boolean(
              (entry.threadId && completedDirectKeys.has(entry.threadId))
              || (entry.rawThreadId && completedDirectKeys.has(entry.rawThreadId))
            );
          };
          const entryItemSourceMap = entry.itemSourceThreadKeys && typeof entry.itemSourceThreadKeys === "object" && !Array.isArray(entry.itemSourceThreadKeys)
            ? entry.itemSourceThreadKeys
            : null;
          const entryMembers = Array.isArray(entry.members) && entry.members.length > 0 ? entry.members : null;
          const hasPerItemSourceKeys = Boolean(
            (entryItemSourceMap && Object.keys(entryItemSourceMap).length > 1)
            || (entryMembers && entryMembers.length > 1),
          );
          const getMemberSourceKey = (m) => {
            if (m && Object.prototype.hasOwnProperty.call(m, "sourceThreadKey")) {
              return m.sourceThreadKey;
            }
            const mId = m?.itemId ?? m?.approvalId ?? m?.questionId ?? null;
            if (mId && entryItemSourceMap && Object.prototype.hasOwnProperty.call(entryItemSourceMap, mId)) {
              return entryItemSourceMap[mId];
            }
            return entry.sourceThreadKey ?? null;
          };
          const isDirectlyQueriedCompleted = isSourceKeyCompleted(entry.sourceThreadKey);
          const retainedMixedItems = (() => {
            if (!hasPerItemSourceKeys) return null;
            if (entryMembers) {
              const kept = entryMembers.filter((m) => !canEvictForRefresh(isDirectChat, isSourceKeyCompleted(getMemberSourceKey(m)), entryProjLower));
              const evictedCount = entryMembers.length - kept.length;
              if (evictedCount > 0 && kept.length > 0) {
                return { kind: "members", kept };
              }
              return null;
            }
            if (entryItemSourceMap) {
              const entries = Object.entries(entryItemSourceMap);
              const keptEntries = entries.filter(([, sk]) => !canEvictForRefresh(isDirectChat, isSourceKeyCompleted(sk), entryProjLower));
              const evictedCount = entries.length - keptEntries.length;
              if (evictedCount > 0 && keptEntries.length > 0) {
                return { kind: "map", keptEntries };
              }
            }
            return null;
          })();
          if (!isDirectChat && !isRoutedProject && !isRoutedTarget) continue;
          if (!retainedMixedItems && !canEvictForRefresh(isDirectChat, isDirectlyQueriedCompleted, entryProjLower)) continue;

          const matchingQuestions = activeOpenQuestions.filter((q) => {
            const fields = resolveQuestionAttentionTargetFields(q);
            if (!fields) return false;
            const qProjLower = typeof fields.project === "string" ? fields.project.trim().toLowerCase() : "";
            if (entryProjLower !== qProjLower) return false;
            if (!entry.chatKey && !entry.threadId) {
              // Project-only attention entry: match ONLY project-only questions so a
              // thread-targeted sibling question never preserves a removed project-only badge.
              if (fields.chatKey || fields.threadKey || fields.href) return false;
              const entryEnv = typeof entry.environmentId === "string" && entry.environmentId.trim()
                ? entry.environmentId.trim()
                : null;
              const qEnv = typeof fields.environmentId === "string" && fields.environmentId.trim()
                ? fields.environmentId.trim()
                : null;
              if (entryEnv !== qEnv) return false;
              return Boolean(entryProjLower && qProjLower === entryProjLower);
            }
            const entryKey = entry.chatKey ?? entry.threadId;
            if (fields.chatKey && fields.chatKey === entryKey) return true;
            const entryEnv = typeof entry.environmentId === "string" && entry.environmentId.trim()
              ? entry.environmentId.trim()
              : (entry.chatKey ? parseScopedThreadId(entry.chatKey)?.envId ?? null : null);
            const qEnvs = extractQuestionDeclaredEnvs(q);
            if (qEnvs.size > 1) return false;
            const envConflicts = Boolean(entryEnv && qEnvs.size > 0 && ![...qEnvs].every((e) => e === entryEnv));
            if (envConflicts) return false;
            const qCanonical = resolveCanonicalAttentionTarget(fields);
            const qResolvedChatKey = qCanonical?.baseTarget?.chatKey ?? null;
            if (qResolvedChatKey) {
              if (entry.chatKey) {
                return qResolvedChatKey === entry.chatKey;
              }
              if (entryEnv && entry.threadId) {
                return qResolvedChatKey === `${entryEnv}:${entry.threadId}`;
              }
              if (entry.threadId) {
                const entryCanonical = resolveCanonicalAttentionTarget({
                  threadKey: entry.threadId,
                  project: entry.project ?? null,
                });
                if (entryCanonical?.baseTarget?.chatKey) {
                  return qResolvedChatKey === entryCanonical.baseTarget.chatKey;
                }
                const parsedQResolved = parseScopedThreadId(qResolvedChatKey);
                return Boolean(isDirectChat && parsedQResolved?.threadId === entry.threadId);
              }
              return false;
            }
            const parsedHref = fields.href ? parseScopedThreadId(fields.href) : null;
            const bareQThreadId = fields.threadKey || parsedHref?.threadId || null;
            if (!bareQThreadId) return false;
            if (entry.chatKey || entryEnv) {
              if (entry.sourceThreadKey && entry.sourceThreadKey === bareQThreadId) return true;
              if (entryItemSourceMap && q?.id && Object.prototype.hasOwnProperty.call(entryItemSourceMap, q.id)) {
                return true;
              }
              return false;
            }
            return Boolean(entry.threadId && (bareQThreadId === entry.threadId || bareQThreadId === entry.rawThreadId));
          });
          const baseTarget = {
            ...(entry.chatKey ? { chatKey: entry.chatKey } : entry.threadId ? { threadId: entry.threadId } : {}),
            ...(entry.environmentId && !entry.chatKey ? { environmentId: entry.environmentId } : {}),
            ...(entry.project ? { project: entry.project } : { project: null, exactProject: true }),
          };
          const clearTarget = (
            isDirectChat && !entry.chatKey && !entry.environmentId && entry.threadId && cleanActiveEnv
          )
            ? { ...baseTarget, environmentId: cleanActiveEnv }
            : baseTarget;
          const pKey = `${clearTarget.chatKey ?? ""}|${clearTarget.threadId ?? ""}|${clearTarget.environmentId ?? ""}|${clearTarget.project ?? ""}`;
          if (matchingQuestions.length === 0) {
            if (!seenPatchKeys.has(pKey)) {
              seenPatchKeys.add(pKey);
              if (retainedMixedItems) {
                if (retainedMixedItems.kind === "members") {
                  const kept = retainedMixedItems.kept;
                  const keptHasInput = kept.some((m) => m.state === "needs_input");
                  const keptHasApproval = kept.some((m) => m.state === "needs_approval");
                  const keptState = keptHasInput && keptHasApproval ? "both" : keptHasApproval ? "needs_approval" : "needs_input";
                  const keptCount = kept.reduce((sum, m) => sum + (m.count ?? 1), 0);
                  const allExpire = kept.every((m) => m.expiresAt !== null && m.expiresAt !== undefined);
                  const keptExpiresAt = allExpire ? Math.max(...kept.map((m) => m.expiresAt)) : null;
                  const keptMap = {};
                  for (const m of kept) {
                    const mId = m.itemId ?? m.approvalId ?? m.questionId ?? null;
                    if (mId) keptMap[mId] = getMemberSourceKey(m);
                  }
                  const hasKeptMap = Object.keys(keptMap).length > 0;
                  const primary = kept[0];
                  const primaryKind = primary?.itemKind ?? (primary?.approvalId ? "approval" : primary?.questionId ? "question" : null);
                  const primaryApprovalId = primaryKind === "approval" ? (primary?.approvalId ?? null) : null;
                  const primaryQuestionId = primary?.questionId ?? null;
                  const primaryItemId = primary?.itemId ?? primaryApprovalId ?? primaryQuestionId ?? null;
                  reconcilePatches.push({
                    ...baseTarget,
                    sourceThreadKey: deriveGroupSourceThreadKey(hasKeptMap ? keptMap : null, getMemberSourceKey(primary)),
                    ...(hasKeptMap ? { itemSourceThreadKeys: keptMap } : {}),
                    state: keptState,
                    count: keptCount,
                    ...(keptExpiresAt !== null ? { expiresAt: keptExpiresAt } : {}),
                    ...(kept.length > 1 ? { members: kept } : {}),
                    ...(primary?.label ? { label: primary.label } : {}),
                    ...(primaryQuestionId ? { questionId: primaryQuestionId } : {}),
                    ...(primaryApprovalId ? { approvalId: primaryApprovalId } : {}),
                    ...(primaryItemId ? { itemId: primaryItemId } : {}),
                    ...(primaryKind ? { itemKind: primaryKind } : {}),
                  });
                } else {
                  const keptEntries = retainedMixedItems.keptEntries;
                  const keptMap = Object.fromEntries(keptEntries);
                  const [firstId] = keptEntries[0];
                  reconcilePatches.push({
                    ...baseTarget,
                    sourceThreadKey: deriveGroupSourceThreadKey(keptMap, null),
                    itemSourceThreadKeys: keptMap,
                    state: entry.state,
                    count: keptEntries.length,
                    ...(entry.expiresAt ? { expiresAt: entry.expiresAt } : {}),
                    ...(entry.label ? { label: entry.label } : {}),
                    ...(firstId ? (entry.itemKind === "question" ? { questionId: firstId, itemId: firstId, itemKind: "question" } : { approvalId: firstId, questionId: firstId, itemId: firstId, itemKind: entry.itemKind ?? "approval" }) : {}),
                  });
                }
              } else {
                reconcilePatches.push({
                  ...clearTarget,
                  state: "none",
                });
              }
            }
          } else {
            const rebuilt = buildQuestionAttentionItemForTarget(matchingQuestions, baseTarget, nowMsVal);
            if (rebuilt && !seenPatchKeys.has(pKey)) {
              const needsUpdate = (
                entry.state !== rebuilt.state
                || (entry.count ?? 1) !== (rebuilt.count ?? 1)
                || (entry.expiresAt ?? null) !== (rebuilt.expiresAt ?? null)
                || (entry.itemKind ?? null) !== (rebuilt.itemKind ?? null)
                || (entry.approvalId ?? null) !== (rebuilt.approvalId ?? null)
                || (entry.questionId ?? null) !== (rebuilt.questionId ?? null)
                || (entry.itemId ?? null) !== (rebuilt.itemId ?? null)
                || (entry.label ?? null) !== (rebuilt.label ?? null)
                || (entry.sourceThreadKey ?? null) !== (rebuilt.sourceThreadKey ?? null)
                || !itemSourceThreadKeysMatch(entry.itemSourceThreadKeys, rebuilt.itemSourceThreadKeys)
                || (Array.isArray(entry.members) ? entry.members.length : 0) !== (Array.isArray(rebuilt.members) ? rebuilt.members.length : 0)
              );
              if (needsUpdate) {
                seenPatchKeys.add(pKey);
                reconcilePatches.push(rebuilt);
              }
            }
          }
        }
        const missingApprovalItems = buildQuestionAttentionItems(activeOpenQuestions, nowMsVal);
        for (const candidate of missingApprovalItems) {
          if (!candidate || (candidate.state !== "needs_approval" && candidate.state !== "both")) continue;
          const candEnvClean = typeof candidate.environmentId === "string" && candidate.environmentId.trim()
            ? candidate.environmentId.trim()
            : (candidate.chatKey ? parseScopedThreadId(candidate.chatKey)?.envId ?? null : null);
          const candEnvCompat = !cleanActiveEnv || !candEnvClean || candEnvClean === cleanActiveEnv;
          const candDirectChat = Boolean(
            candEnvCompat && (
              (candidate.chatKey && directChatKeys.has(candidate.chatKey))
              || (candidate.threadId && effectiveActiveThreadId && candidate.threadId === effectiveActiveThreadId)
              || (candidate.threadKey && effectiveActiveThreadId && candidate.threadKey === effectiveActiveThreadId)
            ),
          );
          const candProjLower = typeof candidate.project === "string" ? candidate.project.trim().toLowerCase() : "";
          const candRoutedProject = Boolean(candProjLower && routedForChat.has(candProjLower));
          const candRoutedTarget = routedTargetsForChat.some((rt) => {
            if (!rt || typeof rt !== "object") return false;
            const rtProjLower = typeof rt.project === "string" ? rt.project.trim().toLowerCase() : "";
            if (rtProjLower !== candProjLower) return false;
            const rtEnv = typeof rt.environmentId === "string" && rt.environmentId.trim()
              ? rt.environmentId.trim()
              : (rt.chatKey ? parseScopedThreadId(rt.chatKey)?.envId ?? null : null);
            if (rtEnv && candEnvClean && rtEnv !== candEnvClean) return false;
            if (rt.chatKey && candidate.chatKey && rt.chatKey === candidate.chatKey) return true;
            if (rt.threadId && candidate.threadKey === rt.threadId) return true;
            return false;
          });
          if (scope !== "inbox" && !candDirectChat && !candRoutedProject && !candRoutedTarget) continue;
          const candCanonical = resolveCanonicalAttentionTarget(candidate);
          const candBase = candCanonical?.baseTarget ?? candidate;
          const candChatKey = candBase.chatKey ?? candidate.chatKey ?? null;
          const candThreadId = candBase.threadId ?? candBase.threadKey ?? candidate.threadKey ?? null;
          const candPKey = `${candChatKey ?? ""}|${candThreadId ?? ""}|${candBase.environmentId ?? ""}|${candBase.project ?? ""}`;
          if (seenPatchKeys.has(candPKey)) continue;
          const alreadyHasApproval = snapshotEntries.some((entry) => {
            if (!entry || (entry.state !== "needs_approval" && entry.state !== "both")) return false;
            if (candChatKey && entry.chatKey) return entry.chatKey === candChatKey;
            if (candThreadId && entry.threadId && !candChatKey) {
              const eEnv = entry.environmentId ?? null;
              const cEnv = candBase.environmentId ?? candEnvClean ?? null;
              return entry.threadId === candThreadId && (!cEnv || !eEnv || eEnv === cEnv);
            }
            if (!candChatKey && !candThreadId && candProjLower) {
              return !entry.chatKey && !entry.threadId
                && typeof entry.project === "string" && entry.project.trim().toLowerCase() === candProjLower;
            }
            return false;
          });
          if (!alreadyHasApproval) {
            seenPatchKeys.add(candPKey);
            reconcilePatches.push({
              ...candBase,
              state: candidate.state,
              count: candidate.count,
              ...(candidate.sourceThreadKey ? { sourceThreadKey: candidate.sourceThreadKey } : {}),
              ...(candidate.itemSourceThreadKeys ? { itemSourceThreadKeys: candidate.itemSourceThreadKeys } : {}),
              ...(candidate.lineageKeys ? { lineageKeys: candidate.lineageKeys } : {}),
              ...(candidate.expiresAt !== undefined ? { expiresAt: candidate.expiresAt } : {}),
              ...(candidate.members ? { members: candidate.members } : {}),
              ...(candidate.label ? { label: candidate.label } : {}),
              ...(candidate.approvalId ? { approvalId: candidate.approvalId } : {}),
              ...(candidate.questionId ? { questionId: candidate.questionId } : {}),
              ...(candidate.itemId ? { itemId: candidate.itemId } : {}),
              ...(candidate.itemKind ? { itemKind: candidate.itemKind } : {}),
            });
          }
        }
        if (reconcilePatches.length > 0 && seq === refreshSeqRef.current) {
          publishAttentionPatch(reconcilePatches);
        }
      }
    }
    if (canApplySnapshot && !canSkipFeed && iOk) {
      if (usePinnedFeed) {
        const feed = iResult.value;
        const nextFeedState = {
          loaded: true,
          project: feed.project ?? null,
          projectThreadLink: feed.projectThreadLink ?? null,
          hasCompleteCounts: Boolean(feed.hasCompleteCounts),
          allItems: Array.isArray(feed.allItems) ? feed.allItems : EMPTY_LIST,
          scopedItems: Array.isArray(feed.scopedItems) ? feed.scopedItems : EMPTY_LIST,
          activeTasks: Array.isArray(feed.activeTasks) ? feed.activeTasks : EMPTY_LIST,
          waitingTasks: Array.isArray(feed.waitingTasks) ? feed.waitingTasks : EMPTY_LIST,
          treeThreadKeys: Array.isArray(feed.treeThreadKeys)
            ? feed.treeThreadKeys
            : (feed.treeThreadKeys instanceof Set ? [...feed.treeThreadKeys] : null),
          activeTreeIssueIds: Array.isArray(feed.activeTreeIssueIds)
            ? feed.activeTreeIssueIds
            : (feed.activeTreeIssueIds instanceof Set ? [...feed.activeTreeIssueIds] : null),
        };
        const feedUnchanged = deepEqualJson(feedStateRef.current, nextFeedState);
        if (!feedUnchanged) {
          feedStateRef.current = nextFeedState;
          setFeedState(nextFeedState);
          effectivePillStore?.setFeed?.(pillStoreKey, nextFeedState, {
            meta: pillStoreMetaRef.current,
            ...(feed.projectIconUrls && typeof feed.projectIconUrls === "object"
              ? { serverProjectIcons: feed.projectIconUrls }
              : {}),
          });
        }
        if (feed.projectIconUrls && typeof feed.projectIconUrls === "object") {
          setServerProjectIcons((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const [k, v] of Object.entries(feed.projectIconUrls)) {
              if (k && typeof v === "string" && v && next[k] !== v) {
                next[k] = v;
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        }
      } else {
        setRawIssues(iResult.value);
        effectivePillStore?.setIssues?.(pillStoreKey, iResult.value, { meta: pillStoreMetaRef.current });
      }
    }

    if (canApplySnapshot && (qOk || iOk)) {
      const currentFeedState = feedStateRef.current;
      const resolvedProjectKey = (!canSkipFeed && iOk && usePinnedFeed)
        ? (iResult.value.project ?? projectKey)
        : (currentFeedState.loaded ? (currentFeedState.project ?? projectKey) : projectKey);
      const resolvedTreeThreadKeys = (() => {
        const out = new Set();
        const feedKeys = (!canSkipFeed && iOk && usePinnedFeed)
          ? iResult.value.treeThreadKeys
          : currentFeedState.treeThreadKeys;
        if (Array.isArray(feedKeys)) {
          for (const k of feedKeys) {
            if (typeof k === "string" && k.trim()) out.add(k.trim());
          }
        } else if (feedKeys instanceof Set) {
          for (const k of feedKeys) {
            if (typeof k === "string" && k.trim()) out.add(k.trim());
          }
        }
        for (const k of subtaskThreadKeys) out.add(k);
        return [...out];
      })();
      const resolvedIssueIds = (!canSkipFeed && iOk && usePinnedFeed)
        ? (Array.isArray(iResult.value.activeTreeIssueIds)
          ? iResult.value.activeTreeIssueIds
          : (iResult.value.activeTreeIssueIds instanceof Set ? [...iResult.value.activeTreeIssueIds] : null))
        : currentFeedState.activeTreeIssueIds;
      const questionsForScopeCheck = Array.isArray(rawQuestionsRef.current)
        ? rawQuestionsRef.current
        : (Array.isArray(filteredQuestions) ? filteredQuestions : EMPTY_LIST);
      const loadedQuestionsHaveItems = !canSkipQuestions && qOk
        && filterQuestionsByScope(questionsForScopeCheck, {
          scope,
          projectKey: resolvedProjectKey,
          routedProjects: routedProjectsForFetch,
          routedTargets: routedTargetsForFetch,
          threadId,
          chatKey,
          environmentId,
          subtaskThreadKeys: resolvedTreeThreadKeys,
          issueIds: scope === "thread" ? resolvedIssueIds : undefined,
        }).some((q) => !q?.status || q.status === "open");
      const loadedFeedHasItems = !canSkipFeed && iOk && (usePinnedFeed
        ? ((Array.isArray(iResult.value.activeTasks) && iResult.value.activeTasks.length > 0)
          || (Array.isArray(iResult.value.waitingTasks) && iResult.value.waitingTasks.length > 0))
        : filterIssuesByScope(iResult.value, {
          scope,
          projectKey,
          threadId,
          chatKey,
          environmentId,
          subtaskThreadKeys: resolvedTreeThreadKeys,
        }).length > 0);
      if (loadedQuestionsHaveItems || loadedFeedHasItems) {
        cachedMomentoScopeKeyRef.current = opScopeKey;
        hasCachedMomentoItemsForScopeRef.current = true;
      } else if (qOk && iOk) {
        cachedMomentoScopeKeyRef.current = opScopeKey;
        hasCachedMomentoItemsForScopeRef.current = false;
      }
    }

    if (authErr) {
      resetOutageGraceState();
      effectivePillStore?.clear?.();
      rawQuestionsRef.current = EMPTY_LIST;
      setRawQuestions(EMPTY_LIST);
      setRawIssues(EMPTY_LIST);
      setRawAdrs(EMPTY_LIST);
      setAdrDetailById({});
      setAdrHydratingId(null);
      setAdrHydrationError(null);
      setAdrReviewDraftById({});
      setAdrCommentById({});
      setExpandedAdrId(null);
      setFeedState(EMPTY_FEED_STATE);
      cachedMomentoScopeKeyRef.current = null;
      hasCachedMomentoItemsForScopeRef.current = false;
      const msg = authErr instanceof Error && authErr.message
        ? authErr.message
        : "Unable to load Momento updates.";
      setLoadError(msg);
      return;
    }

    if (canApplySnapshot && !canSkipQuestions && qOk) {
      for (const [questionId, entry] of draftSaveQueueByQuestionRef.current.entries()) {
        if (
          entry?.retriesExhausted && seq > entry.blockedAtRefresh
          && entry.pendingPrompts.size > 0
          && !terminalDraftQuestionIdsRef.current.has(questionId)
          && !inFlightSubmitIdsRef.current.has(questionId)
        ) {
          entry.blockedAtRefresh = undefined;
          entry.authBlocked = false;
          entry.retriesExhausted = false;
          entry.retryAttempts = 0;
          drainQuestionDraftQueue(questionId);
        }
      }
    }

    if (!firstErr && (!qOk || !iOk)) {
      // A retry may have armed the outage deadline before it was cancelled.
      resetOutageGraceState();
    } else if (qOk && iOk) {
      // A settlement during backoff bypasses the usual SSE pending flag.
      const shouldRunPending = !canApplySnapshot || pendingSseRefreshRef.current;
      resetOutageGraceState();
      setLoadError(null);
      if (!streamErrorIsAuthRef.current) {
        setStreamError(null);
      }
      if (
        shouldRunPending
        && isMountedRef.current
        && !signal?.aborted
        && activeChatKeyRef.current === opChatKey
        && activeScopeKeyRef.current === opScopeKey
        && seq === refreshSeqRef.current
      ) {
        void refreshData(signal);
      }
    } else if (firstErr) {
      const msg = firstErr instanceof Error && firstErr.message
        ? firstErr.message
        : "Unable to load Momento updates.";
      const allErrorsTransient = (!qErr || isTransientMomentoSyncError(qErr))
        && (!iErr || isTransientMomentoSyncError(iErr));
      const nowMsForRetry = Date.now();
      const canSilentRetry = !opts?.skipSilentRetry
        && !outageSurfacedRef.current
        && allErrorsTransient
        && !signal?.aborted
        && isMountedRef.current
        && activeScopeKeyRef.current === opScopeKey
        && seq === refreshSeqRef.current;
      if (canSilentRetry) {
        pendingSseRefreshRef.current = false;
        lastTransientErrorMsgRef.current = msg;
        if (outageStartMsRef.current === null) {
          outageStartMsRef.current = Math.min(requestStartedAtMs, nowMsForRetry);
        }
        const elapsedMs = Math.max(0, nowMsForRetry - outageStartMsRef.current);
        const remainingGraceMs = Math.max(0, maxGraceMs - elapsedMs);
        const retryAttempt = refreshRetryAttemptRef.current;
        const attemptsExhausted = retryAttempt >= retryDelays.length;
        const shouldContinueRetrying = elapsedMs < maxGraceMs && (!attemptsExhausted || elapsedMs < minGraceMs);
        if (shouldContinueRetrying && remainingGraceMs > 0) {
          if (isDefaultDelays) {
            scheduleOutageDeadline(outageStartMsRef.current, msg);
          }
          const baseDelayMs = attemptsExhausted
            ? Math.max(0, minGraceMs - elapsedMs)
            : computeSilentRetryDelayMs(retryAttempt, {
              delays: retryDelays,
              jitterMs: silentRetryJitterMs,
              random: silentRetryRandom,
            });
          if (baseDelayMs !== null) {
            const delayMs = Math.max(0, Math.min(baseDelayMs, remainingGraceMs));
            refreshRetryAttemptRef.current = retryAttempt + 1;
            cancelRefreshRetryTimer();
            const onAbort = () => {
              resetOutageGraceState();
            };
            if (signal && typeof signal.addEventListener === "function") {
              signal.addEventListener("abort", onAbort, { once: true });
              refreshRetryAbortCleanupRef.current = () => {
                signal.removeEventListener?.("abort", onAbort);
              };
            }
            refreshRetryTimerRef.current = setTimeout(() => {
              cancelRefreshRetryTimer();
              if (
                !isMountedRef.current
                || signal?.aborted
                || activeChatKeyRef.current !== opChatKey
                || activeScopeKeyRef.current !== opScopeKey
                || seq !== refreshSeqRef.current
              ) {
                if (signal?.aborted) {
                  resetOutageGraceState();
                }
                return;
              }
              void refreshData(signal, { isSilentRetry: true });
            }, delayMs);
            return;
          }
        }
      }
      cancelRefreshRetryTimer();
      cancelOutageDeadlineTimer();
      refreshRetryAttemptRef.current = 0;
      outageStartMsRef.current = null;
      outageSurfacedRef.current = allErrorsTransient && !opts?.skipSilentRetry;
      lastTransientErrorMsgRef.current = null;
      pendingSseRefreshRef.current = false;
      setLoadError(msg);
    }
  }, [client, scope, projectKey, context.projectName, context.workspacePath, orchestratorLink, chatKey, threadId, environmentId, refreshScopeKey, hostDescendantThreadKeys, filterOutSettledQuestions, syncQuestionOpenedToAttention, mergeServerDraftsIntoState, drainQuestionDraftQueue, cancelRefreshRetryTimer, cancelOutageDeadlineTimer, resetOutageGraceState, silentRetryDelays, silentRetryJitterMs, silentRetryRandom, effectivePillStore, pillStoreKey]);

  const requestLiveRefresh = useCallback((signal, opts) => {
    if (!client) return;
    // Never let SSE/sync/attention bursts abort, reset, or delay an active
    // silent-retry outage grace window.
    if (
      refreshRetryTimerRef.current !== null
      || outageStartMsRef.current !== null
      || outageDeadlineTimerRef.current !== null
    ) {
      return;
    }
    // Coalesce live refreshes while a refresh for the same scope is already in-flight
    // so frequent SSE events cannot supersede an in-flight response before it settles.
    const active = refreshInFlightRef.current;
    if (active && !active.replaceable && active.scopeKey === activeScopeKeyRef.current) {
      pendingSseRefreshRef.current = true;
      return;
    }
    void refreshData(signal, opts);
  }, [client, refreshData]);

  useEffect(() => {
    if (!client || disableLiveUpdates) return undefined;
    const ac = new AbortController();
    void refreshData(ac.signal);
    const stopLive = client.startLiveUpdates({
      onOpen: () => {
        if (ac.signal.aborted || !isMountedRef.current) return;
        streamErrorIsAuthRef.current = false;
        setStreamError(null);
      },
      onRefresh: () => {
        requestLiveRefresh(ac.signal);
      },
      onError: (err) => {
        if (ac.signal.aborted || !isMountedRef.current || !err || err.name === "AbortError") return;
        const status = typeof err?.status === "number" ? err.status : null;
        const isTerminal4xx = status !== null && status >= 400 && status < 500 && status !== 408 && status !== 429;
        if ((isMomentoAuthError(err) || isTerminal4xx) && !isTransientMomentoSyncError(err) && err?.code !== "token_backoff") {
          if (streamErrorIsAuthRef.current) return;
          streamErrorIsAuthRef.current = isMomentoAuthError(err);
          setStreamError(err.message || "Unable to load Momento updates.");
        }
      },
      onEvent: (evt, _id, eventName) => {
        if (ac.signal.aborted || !isMountedRef.current) return;
        if (streamErrorIsAuthRef.current) {
          streamErrorIsAuthRef.current = false;
          setStreamError(null);
        }
        const rawType = (typeof evt?.kind === "string" && evt.kind.trim())
          || (typeof evt?.type === "string" && evt.type.trim())
          || (typeof eventName === "string" ? eventName.trim() : "");
        const evtType = rawType.toLowerCase();
        if (isAdrRefreshEvent(evt, eventName)) {
          const evtAdrId = (typeof evt?.after?.adr_id === "string" && evt.after.adr_id.trim())
            || (typeof evt?.adr_id === "string" && evt.adr_id.trim())
            || (typeof evt?.after?.id === "string" && evt.after.id.trim())
            || (typeof evt?.id === "string" && evt.id.trim())
            || null;
          if (evtAdrId && evtType === "adr.updated") {
            setAdrDetailById((prev) => {
              if (!(evtAdrId in prev)) return prev;
              const next = { ...prev };
              delete next[evtAdrId];
              return next;
            });
            if (expandedAdrIdRef.current === evtAdrId) {
              void loadAdrDetailRef.current?.(evtAdrId);
            }
          } else if (evtAdrId && expandedAdrIdRef.current === evtAdrId && (evtType === "adr.decided" || evtType === "adr.comment_added")) {
            void loadAdrDetailRef.current?.(evtAdrId);
          }
          requestLiveRefresh(ac.signal, { adrsOnly: true });
          return true;
        }
        if (!evtType.startsWith("question.") && evtType !== "approval.expired") return;

        const afterObj = evt?.after && typeof evt.after === "object" ? evt.after : null;
        const beforeObj = evt?.before && typeof evt.before === "object" ? evt.before : null;
        const payloadQuestion = (evt?.question && typeof evt.question === "object" ? evt.question : null)
          ?? afterObj
          ?? beforeObj;
        const qId = (typeof evt?.question_id === "string" && evt.question_id.trim())
          || (typeof evt?.questionId === "string" && evt.questionId.trim())
          || (typeof afterObj?.question_id === "string" && afterObj.question_id.trim())
          || (typeof afterObj?.id === "string" && afterObj.id.trim())
          || (typeof beforeObj?.question_id === "string" && beforeObj.question_id.trim())
          || (typeof beforeObj?.id === "string" && beforeObj.id.trim())
          || (typeof payloadQuestion?.id === "string" && payloadQuestion.id.trim())
          || (typeof evt?.entity_id === "string" && evt.entity_id.trim())
          || (typeof evt?.id === "string" && evt.id.trim())
          || null;

        const mergedTarget = {
          ...(beforeObj ?? {}),
          ...(afterObj ?? {}),
          ...(evt?.question && typeof evt.question === "object" ? evt.question : {}),
          ...(qId ? { id: qId } : {}),
          ...(typeof evt?.project === "string" && evt.project.trim() && !(afterObj?.project || beforeObj?.project || evt?.question?.project)
            ? { project: evt.project.trim() }
            : {}),
          ...(typeof evt?.thread_key === "string" && evt.thread_key.trim() && !(afterObj?.thread_key || beforeObj?.thread_key || evt?.question?.thread_key)
            ? { thread_key: evt.thread_key.trim() }
            : {}),
          ...(typeof evt?.thread_link === "string" && evt.thread_link.trim() && !(afterObj?.thread_link || beforeObj?.thread_link || evt?.question?.thread_link)
            ? { thread_link: evt.thread_link.trim() }
            : {}),
          ...(typeof evt?.chat_key === "string" && evt.chat_key.trim() && !(afterObj?.chat_key || beforeObj?.chat_key || evt?.question?.chat_key)
            ? { chat_key: evt.chat_key.trim() }
            : {}),
          ...(typeof evt?.title === "string" && evt.title.trim() && !(afterObj?.title || beforeObj?.title || evt?.question?.title)
            ? { title: evt.title.trim() }
            : {}),
        };

        if (
          evtType === "question.answered"
          || evtType === "question.cancelled"
          || evtType === "question.dismissed"
          || evtType === "question.expired"
          || evtType === "approval.expired"
        ) {
          if (qId) {
            recordSettledQuestion(qId);
            const prevList = rawQuestionsRef.current;
            const removed = prevList.find((item) => item?.id === qId) ?? mergedTarget;
            const rawDecision = String(
              afterObj?.approval_decision?.decision
              ?? afterObj?.approval?.decision
              ?? afterObj?.decision
              ?? evt?.decision
              ?? afterObj?.status
              ?? evt?.status
              ?? "",
            ).trim().toLowerCase();
            const isExpiredEvt = evtType === "question.expired"
              || evtType === "approval.expired"
              || rawDecision === "expired"
              || rawDecision === "timed_out"
              || rawDecision === "timed-out"
              || isApprovalExpired(removed, Date.now());
            const isApprovalEvt = isApprovalQuestion(removed)
              || isExpiredEvt
              || rawDecision === "approved"
              || rawDecision === "granted"
              || rawDecision === "denied"
              || rawDecision === "declined"
              || rawDecision === "rejected";
            const resolvedLabel = isExpiredEvt
              ? "Expired"
              : rawDecision === "approved" || rawDecision === "granted"
                ? "Approved"
                : rawDecision === "denied" || rawDecision === "declined" || rawDecision === "rejected"
                  ? "Declined"
                  : evtType === "question.answered"
                    ? "Answered"
                    : "Closed";
            recordResolvedCardStatus(qId, resolvedLabel, isApprovalEvt ? `momento:${qId}` : null);
            cancelDraftTimersForQuestion(qId);
            clearApprovalReasonDraft(qId);
            const nextList = prevList.filter((item) => item?.id !== qId);
            rawQuestionsRef.current = nextList;
            setRawQuestions(nextList);
            if (pillStoreKey !== GLOBAL_PILL_INBOX_KEY) {
              effectivePillStore?.setQuestions?.(pillStoreKey, nextList, { meta: pillStoreMetaRef.current });
            }
            setExpandedInputId((cur) => (cur === qId ? null : cur));
            setDraftsByQuestionId((prev) => {
              if (!(qId in prev)) return prev;
              const next = { ...prev };
              delete next[qId];
              draftsByQuestionIdRef.current = next;
              return next;
            });
            if (removed && typeof removed === "object") {
              syncQuestionRemovalToAttention(removed);
            }
          }
          requestLiveRefresh(ac.signal, { questionsOnly: true });
          return true;
        }

        if (evtType === "question.draft_updated") {
          if (qId) {
            const hasDraftField = (afterObj && Object.prototype.hasOwnProperty.call(afterObj, "draft_answers"))
              || (evt?.question && typeof evt.question === "object" && Object.prototype.hasOwnProperty.call(evt.question, "draft_answers"))
              || Object.prototype.hasOwnProperty.call(evt ?? {}, "draft_answers");
            const draftAnswers = (afterObj && Object.prototype.hasOwnProperty.call(afterObj, "draft_answers"))
              ? afterObj.draft_answers
              : ((evt?.question && typeof evt.question === "object" && Object.prototype.hasOwnProperty.call(evt.question, "draft_answers"))
                ? evt.question.draft_answers
                : evt?.draft_answers);
            if (hasDraftField) {
              const prevList = rawQuestionsRef.current;
              let updatedQuestion = null;
              const nextList = prevList.map((item) => {
                if (item?.id !== qId) return item;
                updatedQuestion = { ...item, draft_answers: draftAnswers ?? null };
                return updatedQuestion;
              });
              if (updatedQuestion) {
                rawQuestionsRef.current = nextList;
                setRawQuestions(nextList);
                mergeServerDraftsIntoState([updatedQuestion], { forceClear: true });
              }
            } else {
              requestLiveRefresh(ac.signal, { questionsOnly: true });
            }
          }
          return true;
        }

        if (evtType === "question.opened" || evtType === "question.created") {
          if (qId) {
            settledQuestionIdsRef.current.delete(qId);
            const candidateCreatedAt = Object.prototype.hasOwnProperty.call(mergedTarget, "created_at")
              ? mergedTarget.created_at
              : evt?.created_at;
            const hasValidCreatedAt = Number.isFinite(parseQuestionCreatedAtMs(candidateCreatedAt));
            const syntheticQuestion = {
              status: "open",
              prompts: [],
              ...mergedTarget,
              id: qId,
            };
            if (hasValidCreatedAt) syntheticQuestion.created_at = candidateCreatedAt;
            else delete syntheticQuestion.created_at;
            const prevList = rawQuestionsRef.current;
            const index = prevList.findIndex((item) => item?.id === qId);
            let nextList = prevList;
            if (index === -1) {
              nextList = [syntheticQuestion, ...prevList];
            } else {
              // A repeat event may only carry a timestamp. Keep hydrated prompts and drafts.
              if (hasValidCreatedAt && candidateCreatedAt !== prevList[index].created_at) {
                nextList = prevList.with(index, { ...prevList[index], created_at: candidateCreatedAt });
              }
            }
            if (nextList !== prevList) {
              rawQuestionsRef.current = nextList;
              setRawQuestions(nextList);
              if (pillStoreKey !== GLOBAL_PILL_INBOX_KEY) {
                effectivePillStore?.setQuestions?.(pillStoreKey, nextList, { meta: pillStoreMetaRef.current });
              }
            }
            // Keep the shared global store updated for ALL threads (not just the active one)
            // so revisiting another thread immediately shows the newly opened question.
            // When the question already existed locally, publish the preserved entry so a
            // partial repeat SSE event never overwrites hydrated title/prompts.
            const storeQuestion = index === -1 ? syntheticQuestion : nextList[index];
            effectivePillStore?.upsertQuestion?.(storeQuestion);
            // Advance lastQuestionsSeqRef to the latest started refresh so any
            // in-flight refresh started before this SSE event cannot drop the
            // newly opened question, without superseding in-flight error handling.
            lastQuestionsSeqRef.current = Math.max(lastQuestionsSeqRef.current, refreshSeqRef.current);
            syncQuestionOpenedToAttention(syntheticQuestion, nextList, qId);
          } else if (mergedTarget.thread_key || mergedTarget.thread_link || mergedTarget.chat_key || mergedTarget.project) {
            syncQuestionOpenedToAttention(mergedTarget, rawQuestionsRef.current);
          }
          requestLiveRefresh(ac.signal, { questionsOnly: true });
          return true;
        }
        requestLiveRefresh(ac.signal, { questionsOnly: true });
        return true;
      },
    });
    return () => {
      ac.abort();
      resetOutageGraceState();
      stopLive?.();
    };
  }, [client, refreshData, requestLiveRefresh, disableLiveUpdates, recordSettledQuestion, cancelDraftTimersForQuestion, clearApprovalReasonDraft, mergeServerDraftsIntoState, syncQuestionRemovalToAttention, syncQuestionOpenedToAttention, resetOutageGraceState]);

  // Instant cross-pill sync: react immediately when another pill (legacy Momento iframe,
  // another split pane, or same-origin BroadcastChannel) answers, dismisses, or opens a question.
  useEffect(() => {
    const ac = new AbortController();
    const unsubBus = subscribeHostQuestionSync((event) => {
      if (ac.signal.aborted) return;
      if (event.senderId && event.senderId === instanceIdRef.current) return;
      if (
        (event.kind === "answered" || event.kind === "dismissed" || event.kind === "cancelled" || event.kind === "expired")
        && event.questionId
      ) {
        recordSettledQuestion(event.questionId);
        const syncStatus = event.kind === "expired" || event.decision === "expired"
          ? "Expired"
          : event.decision === "approved"
            ? "Approved"
            : (event.decision === "declined" || event.decision === "denied")
              ? "Declined"
              : event.kind === "answered"
                ? "Answered"
                : "Closed";
        recordResolvedCardStatus(event.questionId, syncStatus, `momento:${event.questionId}`);
        cancelDraftTimersForQuestion(event.questionId);
        clearApprovalReasonDraft(event.questionId);
        const prevList = rawQuestionsRef.current;
        const nextList = prevList.filter((item) => item?.id !== event.questionId);
        if (nextList.length !== prevList.length) {
          rawQuestionsRef.current = nextList;
          setRawQuestions(nextList);
          setExpandedInputId((cur) => (cur === event.questionId ? null : cur));
        }
        setDraftsByQuestionId((prev) => {
          if (!(event.questionId in prev)) return prev;
          const next = { ...prev };
          delete next[event.questionId];
          draftsByQuestionIdRef.current = next;
          return next;
        });
      }
      if (client) {
        requestLiveRefresh(ac.signal, { questionsOnly: true });
      }
    });

    let lastAttentionSnapshot = effectiveAttentionStore?.getSnapshot?.() ?? null;
    const unsubAttention = typeof effectiveAttentionStore?.subscribe === "function"
      ? effectiveAttentionStore.subscribe(() => {
        if (ac.signal.aborted || selfUpdatingAttentionRef.current) return;
        const nextSnapshot = effectiveAttentionStore.getSnapshot?.() ?? null;
        if (nextSnapshot === lastAttentionSnapshot) return;
        lastAttentionSnapshot = nextSnapshot;
        if (client && !disableLiveUpdates) {
          if (
            refreshRetryTimerRef.current !== null
            || outageStartMsRef.current !== null
            || outageDeadlineTimerRef.current !== null
          ) {
            return;
          }
          requestLiveRefresh(ac.signal, { questionsOnly: true });
        }
      })
      : null;

    const unsubPillStore = typeof effectivePillStore?.subscribe === "function"
      ? effectivePillStore.subscribe(() => {
        if (ac.signal.aborted || selfUpdatingPillStoreRef.current) return;
        const cached = readCachedPillEntry(pillStoreKey, pillStoreMetaRef.current);
        if (!cached) return;
        if (cached.questionsLoaded) {
          const mergedQuestions = mergeHydratedQuestions(cached.rawQuestions, rawQuestionsRef.current);
          const sameQuestions = mergedQuestions === rawQuestionsRef.current
            || (
              Array.isArray(mergedQuestions)
              && Array.isArray(rawQuestionsRef.current)
              && mergedQuestions.length === rawQuestionsRef.current.length
              && mergedQuestions.every((item, idx) => item === rawQuestionsRef.current[idx])
            );
          if (!sameQuestions) {
            rawQuestionsRef.current = mergedQuestions;
            setRawQuestions(mergedQuestions);
            setQuestionsLoaded(true);
          }
        }
        if (cached.feedState?.loaded && cached.feedState !== feedStateRef.current) {
          feedStateRef.current = cached.feedState;
          setFeedState(cached.feedState);
        }
        if (cached.hasCachedItems) {
          cachedMomentoScopeKeyRef.current = refreshScopeKey;
          hasCachedMomentoItemsForScopeRef.current = true;
        }
      })
      : null;

    return () => {
      ac.abort();
      unsubBus?.();
      unsubAttention?.();
      unsubPillStore?.();
    };
  }, [client, requestLiveRefresh, disableLiveUpdates, recordSettledQuestion, clearApprovalReasonDraft, effectiveAttentionStore, effectivePillStore, pillStoreKey, refreshScopeKey, readCachedPillEntry]);

  // Subscribe to projects that the left sidebar (pending-requests.js) has routed onto
  // this thread (e.g. project-scoped questions on external/Inbox threads routed to an
  // Orchestrator or non-Orchestrator fallback thread), guaranteeing 100% sidebar <-> pill parity.
  const subscribeRoutedProjects = useCallback(
    (listener) => (typeof effectiveAttentionStore?.subscribeRoutedProjects === "function"
      ? effectiveAttentionStore.subscribeRoutedProjects(listener)
      : () => {}),
    [effectiveAttentionStore],
  );
  const getRoutedProjectsSnapshot = useCallback(
    () => (typeof effectiveAttentionStore?.getRoutedProjectsForChat === "function" && chatKey
      ? effectiveAttentionStore.getRoutedProjectsForChat(chatKey)
      : EMPTY_LIST),
    [effectiveAttentionStore, chatKey],
  );
  const storeRoutedProjects = useSyncExternalStore(
    subscribeRoutedProjects,
    getRoutedProjectsSnapshot,
    getRoutedProjectsSnapshot,
  );
  const getRoutedTargetsSnapshot = useCallback(
    () => (typeof effectiveAttentionStore?.getRoutedTargetsForChat === "function" && chatKey
      ? effectiveAttentionStore.getRoutedTargetsForChat(chatKey)
      : EMPTY_LIST),
    [effectiveAttentionStore, chatKey],
  );
  const storeRoutedTargets = useSyncExternalStore(
    subscribeRoutedProjects,
    getRoutedTargetsSnapshot,
    getRoutedTargetsSnapshot,
  );
  const effectiveRoutedProjects = useMemoHook(() => {
    const out = [];
    const seen = new Set();
    const add = (p) => {
      if (typeof p !== "string") return;
      const clean = p.trim();
      if (!clean) return;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) return;
      seen.add(lower);
      out.push(clean);
    };
    for (const p of storeRoutedProjects) add(p);
    const currentRoutedProjects = contextRef.current?.routedProjects;
    if (Array.isArray(currentRoutedProjects)) {
      for (const p of currentRoutedProjects) add(p);
    }
    return out.length > 0 ? out : EMPTY_LIST;
  }, [storeRoutedProjects, context?.routedProjects]);

  const effectiveProjectAliases = useMemoHook(() => {
    const out = [];
    const seen = new Set();
    const add = (p) => {
      if (typeof p !== "string") return;
      const clean = p.trim();
      if (!clean) return;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) return;
      seen.add(lower);
      out.push(clean);
    };
    add(projectKey);
    add(feedState.project);
    const currentContext = contextRef.current;
    if (Array.isArray(currentContext?.projectAliases)) {
      for (const p of currentContext.projectAliases) add(p);
    }
    if (typeof currentContext?.projectName === "string" && currentContext.projectName.includes("/")) {
      add(currentContext.projectName);
    }
    return out.length > 0 ? out : EMPTY_LIST;
  }, [projectKey, feedState.project, context?.projectAliases, context?.projectName]);

  // Apply fail-closed scoping to questions and issues.
  // On a scope/thread switch, read the cached global store entry synchronously during
  // render so the very first committed frame shows cached counts/items with zero blank flash,
  // while never leaking items from the previous thread or project.
  const pillStoreMeta = {
    scope,
    chatKey,
    threadId,
    environmentId,
    projectKey,
    projectAliases: effectiveProjectAliases,
    routedProjects: effectiveRoutedProjects,
    routedTargets: storeRoutedTargets,
    subtaskThreadKeys: hostDescendantThreadKeys,
  };
  pillStoreMetaRef.current = pillStoreMeta;
  const isStaleScopeData = prevScopeKeyRef.current !== refreshScopeKey;
  const syncScopeCache = isStaleScopeData
    ? readCachedPillEntry(pillStoreKey, pillStoreMeta)
    : null;
  const visibleRawQuestions = isStaleScopeData ? (syncScopeCache?.rawQuestions ?? EMPTY_LIST) : rawQuestions;
  const visibleRawIssues = isStaleScopeData ? (syncScopeCache?.rawIssues ?? EMPTY_LIST) : rawIssues;
  const visibleFeedState = isStaleScopeData ? (syncScopeCache?.feedState ?? EMPTY_FEED_STATE) : feedState;
  const effectiveProjectKey = visibleFeedState.loaded ? (visibleFeedState.project ?? projectKey) : projectKey;

  const combinedSubtaskThreadKeys = useMemoHook(() => {
    const out = new Set();
    if (Array.isArray(visibleFeedState.treeThreadKeys)) {
      for (const k of visibleFeedState.treeThreadKeys) {
        if (typeof k === "string" && k.trim()) out.add(k.trim());
      }
    }
    for (const k of hostDescendantThreadKeys) out.add(k);
    return [...out];
  }, [visibleFeedState.treeThreadKeys, hostDescendantThreadKeys]);

  const scopedQuestionsAll = useMemoHook(
    () => filterQuestionsByScope(visibleRawQuestions, {
      scope,
      projectKey: effectiveProjectKey,
      projectAliases: effectiveProjectAliases,
      routedProjects: effectiveRoutedProjects,
      routedTargets: storeRoutedTargets,
      threadId,
      chatKey,
      environmentId,
      subtaskThreadKeys: combinedSubtaskThreadKeys,
      issueIds: scope === "thread" ? visibleFeedState.activeTreeIssueIds : undefined,
    }).filter((q) => !q?.status || q.status === "open"),
    [visibleRawQuestions, scope, effectiveProjectKey, effectiveProjectAliases, effectiveRoutedProjects, storeRoutedTargets, threadId, chatKey, environmentId, combinedSubtaskThreadKeys, visibleFeedState.activeTreeIssueIds],
  );

  const regularQuestions = useMemoHook(
    () => scopedQuestionsAll.filter((q) => !isApprovalQuestion(q)),
    [scopedQuestionsAll],
  );

  const readyForTestQuestions = useMemoHook(
    () => regularQuestions.filter((q) => isReadyForTestQuestion(q)),
    [regularQuestions],
  );

  const nonRftQuestions = useMemoHook(
    () => regularQuestions.filter((q) => !isReadyForTestQuestion(q)),
    [regularQuestions],
  );

  const momentoApprovalsRef = useRef(EMPTY_LIST);
  const momentoApprovals = useMemoHook(() => {
    const next = scopedQuestionsAll.filter((q) => isApprovalQuestion(q) && !isApprovalExpired(q, effectiveNowMs));
    if (shallowEqualArray(momentoApprovalsRef.current, next)) {
      return momentoApprovalsRef.current;
    }
    momentoApprovalsRef.current = next;
    return next;
  }, [scopedQuestionsAll, effectiveNowMs]);

  const scopedExpiredMomentoApprovalsRef = useRef(EMPTY_LIST);
  const scopedExpiredMomentoApprovals = useMemoHook(() => {
    const next = scopedQuestionsAll.filter((q) => q?.id && isApprovalQuestion(q) && isApprovalExpired(q, effectiveNowMs));
    if (shallowEqualArray(scopedExpiredMomentoApprovalsRef.current, next)) {
      return scopedExpiredMomentoApprovalsRef.current;
    }
    scopedExpiredMomentoApprovalsRef.current = next;
    return next;
  }, [scopedQuestionsAll, effectiveNowMs]);

  // Strict canonical owner/repo icon resolver ONLY for the Inbox Projects popover.
  // Never falls back to bare repo short names so orgA/app never collides with orgB/app.
  const resolveStrictInboxProjectIconUrl = useCallback((projKey) => {
    const ctx = contextRef.current ?? EMPTY_CONTEXT;
    const rawUrl = resolveStrictCanonicalProjectIconUrl(
      projKey,
      [serverProjectIcons, ctx?.projectIcons, ctx?.projectIconUrls],
      (url) => sanitizeProjectIconUrl(url, allowedIconOrigins),
    );
    if (!rawUrl || failedIconUrls.has(rawUrl)) return null;
    if (isMomentoApiIconUrl(rawUrl) && typeof client?.fetchProjectIconDataUri === "function") {
      if (Object.prototype.hasOwnProperty.call(resolvedIconDataUris, rawUrl)) {
        const cached = resolvedIconDataUris[rawUrl];
        if (!cached || failedIconUrls.has(cached)) return null;
        return cached;
      }
      return null;
    }
    return rawUrl;
  }, [serverProjectIcons, context?.projectIcons, context?.projectIconUrls, context?.projectIconsSignature, allowedIconOrigins, failedIconUrls, isMomentoApiIconUrl, client, resolvedIconDataUris]);

  // Inbox-only derived project filter views. Underlying regularQuestions,
  // momentoApprovals, and enrichedHostApprovals stay unfiltered so sidebar and
  // thread attention counts are never mutated.
  const inboxProjectCatalog = useMemoHook(() => {
    if (!isInboxPill) return EMPTY_LIST;
    const currentCtx = contextRef.current ?? EMPTY_CONTEXT;
    const entries = [];
    for (const q of regularQuestions) {
      entries.push({
        projectKey: q?.project_key ?? q?.project ?? null,
        projectName: q?.project_name ?? q?.project_title ?? null,
        tab: isReadyForTestQuestion(q) ? "ready_for_test" : "input",
      });
    }
    for (const h of enrichedHostApprovals) {
      entries.push({
        projectKey: h?.projectKey ?? null,
        projectName: h?.projectName ?? null,
        tab: "approval",
      });
    }
    for (const q of momentoApprovals) {
      const meta = resolveApprovalMetadata(q, currentCtx);
      entries.push({
        projectKey: meta?.project?.projectKey ?? q?.project_key ?? q?.project ?? null,
        projectName: meta?.project?.projectName ?? q?.project_name ?? null,
        tab: "approval",
      });
    }
    return buildInboxProjectCatalog(entries, {
      selectedKeys: inboxSelectedProjects,
      resolveIconUrl: resolveStrictInboxProjectIconUrl,
      sanitizeIconUrl: (url) => sanitizeProjectIconUrl(url, allowedIconOrigins),
    });
  }, [isInboxPill, regularQuestions, enrichedHostApprovals, momentoApprovals, context, inboxSelectedProjects, resolveStrictInboxProjectIconUrl, allowedIconOrigins]);

  const filteredInboxProjectCatalog = useMemoHook(
    () => filterInboxProjectsByQuery(inboxProjectCatalog, inboxProjectSearchQuery),
    [inboxProjectCatalog, inboxProjectSearchQuery],
  );

  const visibleReadyForTestQuestions = useMemoHook(() => {
    if (!hasActiveInboxProjectFilter) return readyForTestQuestions;
    return readyForTestQuestions.filter((q) => matchesSelectedProjects(q?.project_key ?? q?.project ?? null, inboxSelectedProjectSet));
  }, [hasActiveInboxProjectFilter, readyForTestQuestions, inboxSelectedProjectSet]);

  const visibleNonRftQuestions = useMemoHook(() => {
    if (!hasActiveInboxProjectFilter) return nonRftQuestions;
    return nonRftQuestions.filter((q) => matchesSelectedProjects(q?.project_key ?? q?.project ?? null, inboxSelectedProjectSet));
  }, [hasActiveInboxProjectFilter, nonRftQuestions, inboxSelectedProjectSet]);

  const visibleEnrichedHostApprovals = useMemoHook(() => {
    if (!hasActiveInboxProjectFilter) return enrichedHostApprovals;
    return enrichedHostApprovals.filter((h) => matchesSelectedProjects(h?.projectKey ?? null, inboxSelectedProjectSet));
  }, [hasActiveInboxProjectFilter, enrichedHostApprovals, inboxSelectedProjectSet]);

  const visibleMomentoApprovals = useMemoHook(() => {
    if (!hasActiveInboxProjectFilter) return momentoApprovals;
    const currentCtx = contextRef.current ?? EMPTY_CONTEXT;
    return momentoApprovals.filter((q) => {
      const meta = resolveApprovalMetadata(q, currentCtx);
      return matchesSelectedProjects(meta?.project?.projectKey ?? q?.project_key ?? q?.project ?? null, inboxSelectedProjectSet);
    });
  }, [hasActiveInboxProjectFilter, momentoApprovals, context, inboxSelectedProjectSet]);

  // When an open approval crosses its expires_at boundary while the pill is open,
  // immediately clear any corresponding sidebar attention entry so no ghost badge lingers.
  const clearedExpiredApprovalIdsRef = useRef(new Set());
  useEffect(() => {
    if (disableLiveUpdates || scopedExpiredMomentoApprovals.length === 0) return;
    for (const expired of scopedExpiredMomentoApprovals) {
      if (!expired?.id || clearedExpiredApprovalIdsRef.current.has(expired.id)) continue;
      clearedExpiredApprovalIdsRef.current.add(expired.id);
      syncQuestionRemovalToAttention(expired);
    }
  }, [disableLiveUpdates, scopedExpiredMomentoApprovals, syncQuestionRemovalToAttention]);

  const expiredMomentoApprovalsRef = useRef(EMPTY_LIST);
  const expiredMomentoApprovals = useMemoHook(() => {
    const next = visibleRawQuestions.filter((q) => isApprovalQuestion(q) && isApprovalExpired(q, effectiveNowMs));
    if (shallowEqualArray(expiredMomentoApprovalsRef.current, next)) {
      return expiredMomentoApprovalsRef.current;
    }
    expiredMomentoApprovalsRef.current = next;
    return next;
  }, [visibleRawQuestions, effectiveNowMs]);

  const expiredApprovalIds = useMemoHook(() => {
    const ids = new Set();
    for (const q of expiredMomentoApprovals) {
      if (q?.id) {
        ids.add(q.id);
        ids.add(`momento:${q.id}`);
      }
    }
    for (const h of expiredHostApprovals) {
      if (h?.requestId) {
        ids.add(h.requestId);
        ids.add(`host:${h.requestId}`);
      }
    }
    return ids;
  }, [expiredMomentoApprovals, expiredHostApprovals]);

  const scopedIssues = useMemoHook(
    () => (visibleFeedState.loaded ? visibleFeedState.scopedItems : filterIssuesByScope(visibleRawIssues, {
      scope,
      projectKey,
      threadId,
      chatKey,
      environmentId,
      subtaskThreadKeys: combinedSubtaskThreadKeys,
    })),
    [visibleFeedState.loaded, visibleFeedState.scopedItems, visibleRawIssues, scope, projectKey, threadId, chatKey, environmentId, combinedSubtaskThreadKeys],
  );

  const { active: activeTasks, waiting: waitingTasks } = useMemoHook(
    () => (visibleFeedState.loaded
      ? { active: visibleFeedState.activeTasks, waiting: visibleFeedState.waitingTasks }
      : partitionScopedIssues(scopedIssues)),
    [visibleFeedState.loaded, visibleFeedState.activeTasks, visibleFeedState.waitingTasks, scopedIssues],
  );

  // Resolve Bearer-authenticated Momento API project icons into cached data URIs.
  useEffect(() => {
    if (!client || typeof client.fetchProjectIconDataUri !== "function") return undefined;
    const needed = new Set();
    const collectProject = (projKey) => {
      if (!projKey) return;
      const rawUrl = resolveRawProjectIconUrl(projKey);
      if (!rawUrl || !isMomentoApiIconUrl(rawUrl)) return;
      if (fetchedIconAttemptedRef.current.has(rawUrl)) return;
      needed.add(rawUrl);
    };
    collectProject(projectKey);
    collectProject(feedState.project);
    for (const q of scopedQuestionsAll) collectProject(q?.project ?? projectKey);
    for (const h of allEnrichedHostApprovals) collectProject(h?.projectKey);
    for (const a of (Array.isArray(rawAdrs) ? rawAdrs : EMPTY_LIST)) collectProject(a?.project);
    for (const t of activeTasks) collectProject(t?.project ?? t?.project_key ?? projectKey);
    for (const t of waitingTasks) collectProject(t?.project ?? t?.project_key ?? projectKey);
    if (needed.size === 0) return undefined;

    const ac = new AbortController();
    const startedUrls = [];
    for (const url of needed) {
      fetchedIconAttemptedRef.current.add(url);
      while (fetchedIconAttemptedRef.current.size > 128) {
        const oldest = fetchedIconAttemptedRef.current.values().next().value;
        if (oldest === undefined) break;
        fetchedIconAttemptedRef.current.delete(oldest);
      }
      startedUrls.push(url);
      void client.fetchProjectIconDataUri(url, ac.signal).then((dataUri) => {
        if (ac.signal.aborted) {
          fetchedIconAttemptedRef.current.delete(url);
          return;
        }
        setResolvedIconDataUris((prev) => {
          if (prev[url] === dataUri) return prev;
          const next = { ...prev, [url]: dataUri };
          const keys = Object.keys(next);
          if (keys.length > 64) {
            const trimmed = {};
            for (const k of keys.slice(keys.length - 64)) trimmed[k] = next[k];
            return trimmed;
          }
          return next;
        });
      }).catch(() => {
        if (ac.signal.aborted) {
          fetchedIconAttemptedRef.current.delete(url);
          return;
        }
        setResolvedIconDataUris((prev) => {
          const next = { ...prev, [url]: null };
          const keys = Object.keys(next);
          if (keys.length > 64) {
            const trimmed = {};
            for (const k of keys.slice(keys.length - 64)) trimmed[k] = next[k];
            return trimmed;
          }
          return next;
        });
      });
    }
    return () => {
      ac.abort();
      for (const url of startedUrls) {
        if (!(url in resolvedIconDataUris)) {
          fetchedIconAttemptedRef.current.delete(url);
        }
      }
    };
  }, [client, projectKey, feedState.project, scopedQuestionsAll, activeTasks, waitingTasks, allEnrichedHostApprovals, rawAdrs, resolveRawProjectIconUrl, isMomentoApiIconUrl]);

  // Clear expandedInputId when the selected question resolves (never during initial load
  // while a pending direct-open target is waiting for pill data).
  // Never auto-open a single question: every pill tab MUST open its list view first.
  useEffect(() => {
    if (!expandedInputId) return;
    if (regularQuestions.some((q) => q?.id === expandedInputId)) {
      if (pendingOpenTargetRef.current?.id === expandedInputId) {
        pendingOpenTargetRef.current = null;
      }
      return;
    }
    if (!questionsLoaded && pendingOpenTargetRef.current?.id === expandedInputId) {
      return;
    }
    setExpandedInputId(null);
  }, [expandedInputId, regularQuestions, questionsLoaded]);

  // Clear expandedApprovalKey when the selected approval resolves (never during initial load
  // while a pending direct-open target is waiting for pill data).
  // Never auto-open a single approval: every pill tab MUST open its list view first.
  useEffect(() => {
    if (!expandedApprovalKey) return;
    const exists = enrichedHostApprovals.some((item) => `host:${item.requestId}` === expandedApprovalKey)
      || momentoApprovals.some((q) => `momento:${q.id}` === expandedApprovalKey);
    if (exists) {
      if (
        pendingOpenTargetRef.current
        && (
          pendingOpenTargetRef.current.entryKey === expandedApprovalKey
          || `momento:${pendingOpenTargetRef.current.id}` === expandedApprovalKey
          || `host:${pendingOpenTargetRef.current.id}` === expandedApprovalKey
        )
      ) {
        pendingOpenTargetRef.current = null;
      }
      return;
    }
    if (
      !questionsLoaded
      && pendingOpenTargetRef.current
      && (
        pendingOpenTargetRef.current.entryKey === expandedApprovalKey
        || `momento:${pendingOpenTargetRef.current.id}` === expandedApprovalKey
        || `host:${pendingOpenTargetRef.current.id}` === expandedApprovalKey
      )
    ) {
      return;
    }
    setExpandedApprovalKey(null);
  }, [expandedApprovalKey, enrichedHostApprovals, momentoApprovals, questionsLoaded]);

  const currentThreadActiveTask = useMemoHook(() => {
    if (activeTasks.length === 0) return null;
    return activeTasks.find((task) => doesTaskMatchThread(task, { threadId, chatKey, environmentId })) ?? null;
  }, [activeTasks, threadId, chatKey, environmentId]);

  const hasActiveTurn = typeof context.isThreadRunning === "boolean"
    ? context.isThreadRunning
    : Boolean(currentThreadActiveTask);
  const hostWork = collectHostWork(context);
  const isCurrentThreadActive = hasActiveTurn || hostWork.length > 0;
  const currentThreadActivity = extractCurrentThreadActivityFromContext(context);
  if (context.isThreadRunning === true) {
    const activity = resolveOwnActivityLabel(currentThreadActivity, null);
    const title = activity === "Working..." ? context.threadTitle?.trim() || "Current thread" : activity;
    const status = HOST_WORK_STATUSES.get(context.turnStatus) ?? "Running";
    hostWork.push({
      id: `host:turn:${chatKey ?? threadId}`, title, kind: "turn", status,
      hostWork: {
        meta: [status, "Current turn", environmentId].filter(Boolean).join(" · "),
        target: threadId && environmentId ? { threadId, environmentId } : null,
      },
    });
  }
  const workingRows = hostWork.length ? [...hostWork, ...activeTasks] : activeTasks;

  const adrProjectAliases = context.projectAliases;
  const scopedAdrs = useMemoHook(() => {
    const pending = (Array.isArray(rawAdrs) ? rawAdrs : EMPTY_LIST).filter(isPendingAdrSignOff);
    return filterAdrsByScope(pending, {
      scope: isInboxPill ? "inbox" : scope,
      projectKey,
      projectAliases: adrProjectAliases,
      inboxProjectFilter: isInboxPill && hasActiveInboxProjectFilter ? inboxSelectedProjectSet : null,
    });
  }, [rawAdrs, isInboxPill, scope, projectKey, adrProjectAliases, hasActiveInboxProjectFilter, inboxSelectedProjectSet]);

  const unfilteredScopedAdrs = useMemoHook(() => {
    const pending = (Array.isArray(rawAdrs) ? rawAdrs : EMPTY_LIST).filter(isPendingAdrSignOff);
    return filterAdrsByScope(pending, {
      scope: isInboxPill ? "inbox" : scope,
      projectKey,
      projectAliases: adrProjectAliases,
      inboxProjectFilter: null,
    });
  }, [rawAdrs, isInboxPill, scope, projectKey, adrProjectAliases]);

  const hostApprovalCount = visibleEnrichedHostApprovals.length;
  const rftCount = visibleReadyForTestQuestions.length;
  const questionCount = visibleNonRftQuestions.length;
  const approvalCount = hostApprovalCount + visibleMomentoApprovals.length;
  const adrCount = scopedAdrs.length;
  const unfilteredRftCount = readyForTestQuestions.length;
  const unfilteredQuestionCount = nonRftQuestions.length;
  const unfilteredApprovalCount = enrichedHostApprovals.length + momentoApprovals.length;
  const unfilteredAdrCount = unfilteredScopedAdrs.length;
  const activeCount = activeTasks.length;
  const waitingCount = waitingTasks.length;
  const totalCount = rftCount + questionCount + approvalCount + adrCount + activeCount + waitingCount;
  const unfilteredTotalCount = unfilteredRftCount + unfilteredQuestionCount + unfilteredApprovalCount + unfilteredAdrCount + activeCount + waitingCount;
  const hasMomentoItems = unfilteredRftCount > 0 || unfilteredQuestionCount > 0 || momentoApprovals.length > 0 || unfilteredAdrCount > 0 || activeCount > 0 || waitingCount > 0;
  hasMomentoItemsRef.current = hasMomentoItems;
  if (cachedMomentoScopeKeyRef.current === refreshScopeKey) {
    hasCachedMomentoItemsForScopeRef.current = hasMomentoItems;
  }
  const isMomentoUnavailable = Boolean(effectiveLoadError) && !hasMomentoItems;
  const isDegradedOnly = isMomentoUnavailable && enrichedHostApprovals.length === 0 && !isCurrentThreadActive;
  const isVisible = unfilteredTotalCount > 0 || Boolean(isCurrentThreadActive) || Boolean(voiceDockActive) || Boolean(effectiveLoadError);
  const effectiveExpanded = isDegradedOnly ? false : expanded;

  useEffect(() => {
    if ((isDegradedOnly || (!unfilteredTotalCount && !isCurrentThreadActive && questionsLoaded)) && expanded) {
      setExpanded(false);
    }
  }, [isDegradedOnly, expanded, unfilteredTotalCount, isCurrentThreadActive, questionsLoaded]);

  // Never let incoming approvals or new questions steal focus/tab away from an
  // already-open popover tab or open question/approval detail (mo-58bvcr).
  const openQuestionDetail = expandedInputId
    ? (regularQuestions.find((q) => q?.id === expandedInputId) ?? null)
    : null;
  const hasOpenQuestionDetail = Boolean(openQuestionDetail);
  const hasOpenApprovalDetail = Boolean(
    expandedApprovalKey && (
      enrichedHostApprovals.some((item) => `host:${item.requestId}` === expandedApprovalKey)
      || momentoApprovals.some((q) => `momento:${q.id}` === expandedApprovalKey)
    ),
  );
  const openAdrDetailObj = expandedAdrId
    ? (adrDetailById[expandedAdrId] ?? scopedAdrs.find((a) => a.id === expandedAdrId) ?? unfilteredScopedAdrs.find((a) => a.id === expandedAdrId) ?? null)
    : null;
  const hasOpenAdrDetail = Boolean(expandedAdrId);
  const detailPinnedTab = hasOpenQuestionDetail
    ? (isReadyForTestQuestion(openQuestionDetail) ? "ready_for_test" : "input")
    : (hasOpenApprovalDetail ? "approval" : (hasOpenAdrDetail ? "adr" : null));
  if (!effectiveExpanded) {
    lockedOpenTabRef.current = null;
  } else if (detailPinnedTab) {
    lockedOpenTabRef.current = detailPinnedTab;
  } else if (activeTab) {
    lockedOpenTabRef.current = activeTab;
  }
  const currentTabForSelection = detailPinnedTab ?? activeTab ?? (effectiveExpanded ? lockedOpenTabRef.current : null);
  const effectiveTab = selectDefaultPillTab({
    currentTab: currentTabForSelection,
    approvalCount,
    readyForTestCount: rftCount,
    questionCount,
    adrCount,
    activeCount,
    waitingCount,
    currentThreadRunning: Boolean(isCurrentThreadActive),
    hasOpenDetail: Boolean(detailPinnedTab),
    unfilteredApprovalCount: hasActiveInboxProjectFilter ? unfilteredApprovalCount : null,
    unfilteredReadyForTestCount: hasActiveInboxProjectFilter ? unfilteredRftCount : null,
    unfilteredQuestionCount: hasActiveInboxProjectFilter ? unfilteredQuestionCount : null,
    unfilteredAdrCount: hasActiveInboxProjectFilter ? unfilteredAdrCount : null,
  });
  useEffect(() => {
    // Keep the fallback tab stable if the last item disappears and later returns.
    if (effectiveExpanded && effectiveTab && effectiveTab !== activeTab && !pendingOpenTargetRef.current) {
      setActiveTab(effectiveTab);
    }
  }, [effectiveExpanded, effectiveTab, activeTab]);

  // Clear any active markdown editor modal state whenever the pill collapses, leaves the
  // question/RFT/ADR tabs, or the owning question/prompt/ADR disappears or is no longer active.
  useEffect(() => {
    if (!activeMdrEditKey) return;
    if (effectiveExpanded && effectiveTab === "adr" && expandedAdrId) {
      const expectedAdrKey = `adr:${expandedAdrId}`;
      const isProposedAdr = openAdrDetailObj
        && typeof openAdrDetailObj.body_markdown === "string"
        && String(openAdrDetailObj.status ?? "").toLowerCase() === "proposed";
      if (activeMdrEditKey === expectedAdrKey && isProposedAdr) {
        return;
      }
      cancelActiveMdrEditModal(activeMdrEditKey);
      return;
    }
    const canShowMdrModal = Boolean(
      effectiveExpanded
      && (effectiveTab === "input" || effectiveTab === "ready_for_test")
      && openQuestionDetail
      && activeMdrEditKey.startsWith(`${openQuestionDetail.id}:`),
    );
    if (!canShowMdrModal) {
      cancelActiveMdrEditModal(activeMdrEditKey);
      return;
    }
    const prompts = groupReadyForTestPrompts(openQuestionDetail);
    const rawStep = stepIndexByQuestionId[openQuestionDetail.id] ?? 0;
    const stepIndex = Math.max(0, Math.min(prompts.length - 1, rawStep));
    const currentPrompt = prompts[stepIndex] ?? null;
    const expectedKey = currentPrompt && promptHasMarkdownReview(currentPrompt)
      ? `${openQuestionDetail.id}:${currentPrompt.id}`
      : null;
    if (expectedKey !== activeMdrEditKey) {
      cancelActiveMdrEditModal(activeMdrEditKey);
    }
  }, [activeMdrEditKey, effectiveExpanded, effectiveTab, expandedAdrId, openAdrDetailObj, openQuestionDetail, stepIndexByQuestionId, cancelActiveMdrEditModal]);

  // Lazily resolve Bearer-authenticated Momento attachment images only when the pill is
  // expanded on the input or ready_for_test tab with an explicitly selected question (list-first rule).
  const activeQuestionForImages = (effectiveExpanded && (effectiveTab === "input" || effectiveTab === "ready_for_test") && expandedInputId)
    ? (regularQuestions.find((q) => q?.id === expandedInputId) ?? null)
    : null;

  // Hydrate an expanded question via GET /api/v1/questions/{id} when its list/SSE payload
  // arrived without prompts (e.g. SSE `question.opened` stub or partial list response) so the
  // popover body never renders as an empty void.
  const activeQuestionNeedsHydration = Boolean(
    activeQuestionForImages
    && questionNeedsHydration(activeQuestionForImages)
    && typeof client?.getQuestion === "function",
  );
  const activeHydrationQuestionId = activeQuestionNeedsHydration ? activeQuestionForImages.id : null;
  useEffect(() => {
    if (!activeHydrationQuestionId || !client || typeof client.getQuestion !== "function") return undefined;
    if (hydratingQuestionAttemptedRef.current.has(activeHydrationQuestionId)) return undefined;
    const ac = typeof AbortController === "function" ? new AbortController() : null;
    let settled = false;
    hydratingQuestionAttemptedRef.current.add(activeHydrationQuestionId);
    while (hydratingQuestionAttemptedRef.current.size > 256) {
      const oldest = hydratingQuestionAttemptedRef.current.values().next().value;
      if (oldest === undefined) break;
      hydratingQuestionAttemptedRef.current.delete(oldest);
    }
    if (ac) hydratingQuestionAbortRef.current.set(activeHydrationQuestionId, ac);
    setHydratingQuestionIds((prev) => (prev[activeHydrationQuestionId] ? prev : { ...prev, [activeHydrationQuestionId]: true }));
    setHydrationFailedById((prev) => {
      if (!(activeHydrationQuestionId in prev)) return prev;
      const next = { ...prev };
      delete next[activeHydrationQuestionId];
      return next;
    });
    void client.getQuestion(activeHydrationQuestionId, ac?.signal)
      .then((rawHydrated) => {
        if (ac?.signal?.aborted) {
          hydratingQuestionAttemptedRef.current.delete(activeHydrationQuestionId);
          return;
        }
        settled = true;
        const hydrated = rawHydrated?.question && typeof rawHydrated.question === "object"
          ? rawHydrated.question
          : rawHydrated;
        if (hydrated && typeof hydrated === "object" && hydrated.id === activeHydrationQuestionId) {
          const prevList = rawQuestionsRef.current;
          const nextList = prevList.map((item) => (
            item?.id === activeHydrationQuestionId ? { ...item, ...hydrated } : item
          ));
          rawQuestionsRef.current = nextList;
          setRawQuestions(nextList);
          effectivePillStore?.setQuestions?.(pillStoreKey, nextList, { meta: pillStoreMetaRef.current });
          effectivePillStore?.upsertQuestion?.(hydrated, { targetKey: pillStoreKey });
          mergeServerDraftsIntoState([hydrated], { forceClear: false });
        }
      })
      .catch(() => {
        if (ac?.signal?.aborted) {
          hydratingQuestionAttemptedRef.current.delete(activeHydrationQuestionId);
          return;
        }
        settled = true;
        setHydrationFailedById((prev) => ({ ...prev, [activeHydrationQuestionId]: true }));
      })
      .finally(() => {
        if (ac && hydratingQuestionAbortRef.current.get(activeHydrationQuestionId) === ac) {
          hydratingQuestionAbortRef.current.delete(activeHydrationQuestionId);
        }
        setHydratingQuestionIds((prev) => {
          if (!(activeHydrationQuestionId in prev)) return prev;
          const next = { ...prev };
          delete next[activeHydrationQuestionId];
          return next;
        });
      });
    return () => {
      if (!settled) {
        hydratingQuestionAttemptedRef.current.delete(activeHydrationQuestionId);
      }
      if (ac) {
        try { ac.abort(); } catch { /* ignore */ }
        if (hydratingQuestionAbortRef.current.get(activeHydrationQuestionId) === ac) {
          hydratingQuestionAbortRef.current.delete(activeHydrationQuestionId);
        }
      }
    };
  }, [activeHydrationQuestionId, hydrationRetryNonce, client, mergeServerDraftsIntoState, effectivePillStore, pillStoreKey]);

  useEffect(() => () => {
    for (const ac of hydratingQuestionAbortRef.current.values()) {
      try { ac.abort(); } catch { /* ignore */ }
    }
    hydratingQuestionAbortRef.current.clear();
    hydratingQuestionAttemptedRef.current.clear();
  }, []);
  useEffect(() => {
    const canFetchBlob = typeof client?.fetchAttachmentBlob === "function";
    if (!canFetchBlob) return undefined;

    const qPrompts = Array.isArray(activeQuestionForImages?.prompts) ? activeQuestionForImages.prompts : EMPTY_LIST;
    const rawStep = activeQuestionForImages ? (stepIndexByQuestionId[activeQuestionForImages.id] ?? 0) : 0;
    const stepIndex = qPrompts.length > 0 ? Math.max(0, Math.min(qPrompts.length - 1, rawStep)) : 0;
    const currentImageContextKey = activeQuestionForImages ? `${activeQuestionForImages.id}:${stepIndex}` : null;
    const imageContextChanged = lastImageContextKeyRef.current !== currentImageContextKey;
    if (imageContextChanged) {
      lastImageContextKeyRef.current = currentImageContextKey;
      setLightbox(null);
    }

    const activeUrls = new Set();
    const collectFromUrl = (rawUrl) => {
      const info = safeQuestionImageUrl(rawUrl, momentoOrigin);
      if (info && info.needsAuth) activeUrls.add(info.url);
    };
    if (activeQuestionForImages) {
      if (activeQuestionForImages?.context) {
        for (const u of collectMarkdownImageUrls(String(activeQuestionForImages.context), momentoOrigin)) {
          activeUrls.add(u);
        }
      }
      const activePrompt = qPrompts[stepIndex] ?? null;
      if (activePrompt) {
        if (activePrompt?.prompt) {
          for (const u of collectMarkdownImageUrls(String(activePrompt.prompt), momentoOrigin)) {
            activeUrls.add(u);
          }
        }
        const opts = Array.isArray(activePrompt?.options) ? activePrompt.options : EMPTY_LIST;
        for (const opt of opts) {
          const preview = extractOptionPreview(opt);
          if (preview?.imageUrl) collectFromUrl(preview.imageUrl);
          if (opt?.label) {
            for (const u of collectMarkdownImageUrls(String(opt.label), momentoOrigin)) {
              activeUrls.add(u);
            }
          }
          if (opt?.description) {
            for (const u of collectMarkdownImageUrls(String(opt.description), momentoOrigin)) {
              activeUrls.add(u);
            }
          }
        }
      }
    }

    // Abort in-flight fetches, revoke object URLs, and clear failed entries no longer active.
    const objectUrls = imageObjectUrlsRef.current;
    const abortByUrl = imageAbortByUrlRef.current;
    for (const [url, ac] of abortByUrl.entries()) {
      if (!activeUrls.has(url)) {
        try {
          ac.abort();
        } catch {
          // Best-effort abort.
        }
        abortByUrl.delete(url);
        fetchedImageAttemptedRef.current.delete(url);
      }
    }
    const removedUrls = [];
    const revokedObjUrls = new Set();
    for (const url of Array.from(fetchedImageAttemptedRef.current)) {
      const isFailedReuseOnContextChange = imageContextChanged && !objectUrls.has(url) && !abortByUrl.has(url);
      if (!activeUrls.has(url) || isFailedReuseOnContextChange) {
        const objUrl = objectUrls.get(url);
        if (objUrl) {
          try {
            globalThis?.URL?.revokeObjectURL?.(objUrl);
          } catch {
            // Best-effort revoke.
          }
          objectUrls.delete(url);
          revokedObjUrls.add(objUrl);
        }
        fetchedImageAttemptedRef.current.delete(url);
        removedUrls.push(url);
      }
    }
    if (revokedObjUrls.size > 0) {
      setLightbox((prev) => (prev && revokedObjUrls.has(prev.src) ? null : prev));
    }
    if (removedUrls.length > 0) {
      setResolvedImageUrls((prev) => {
        const next = { ...prev };
        for (const u of removedUrls) delete next[u];
        return next;
      });
    }

    const needed = [];
    for (const url of activeUrls) {
      if (!fetchedImageAttemptedRef.current.has(url)) needed.push(url);
    }
    if (needed.length === 0) return undefined;

    for (const url of needed) {
      const ac = new AbortController();
      abortByUrl.set(url, ac);
      fetchedImageAttemptedRef.current.add(url);
      void client.fetchAttachmentBlob(url, { kind: "image", signal: ac.signal }).then((blob) => {
        if (abortByUrl.get(url) === ac) abortByUrl.delete(url);
        if (ac.signal.aborted) {
          fetchedImageAttemptedRef.current.delete(url);
          return;
        }
        if (!blob || typeof globalThis?.URL?.createObjectURL !== "function") {
          setResolvedImageUrls((prev) => ({ ...prev, [url]: null }));
          return;
        }
        const objUrl = globalThis.URL.createObjectURL(blob);
        const prevObjUrl = objectUrls.get(url);
        if (prevObjUrl && prevObjUrl !== objUrl) {
          try {
            globalThis?.URL?.revokeObjectURL?.(prevObjUrl);
          } catch {
            // Best-effort revoke.
          }
        }
        objectUrls.set(url, objUrl);
        setResolvedImageUrls((prev) => {
          if (prev[url] === objUrl) return prev;
          return { ...prev, [url]: objUrl };
        });
      }).catch(() => {
        if (abortByUrl.get(url) === ac) abortByUrl.delete(url);
        if (ac.signal.aborted) {
          fetchedImageAttemptedRef.current.delete(url);
          return;
        }
        setResolvedImageUrls((prev) => ({ ...prev, [url]: null }));
      });
    }
    return undefined;
  }, [client, momentoOrigin, activeQuestionForImages, stepIndexByQuestionId]);

  const activeMediaQuestion = useMemoHook(() => {
    if (!effectiveExpanded || (effectiveTab !== "input" && effectiveTab !== "ready_for_test") || !expandedInputId) return null;
    return regularQuestions.find((q) => q?.id === expandedInputId) ?? null;
  }, [effectiveExpanded, effectiveTab, expandedInputId, regularQuestions]);

  // Fetch authenticated Momento attachment URLs ONLY for the expanded question's
  // active prompt while on the input tab (skip all fetches while collapsed or on
  // another tab), using one AbortController per kind:url key so arriving questions
  // never cancel still-wanted fetches.
  const activeMediaEntriesKey = useMemoHook(() => {
    if (!activeMediaQuestion) return "";
    const qPrompts = Array.isArray(activeMediaQuestion.prompts) ? activeMediaQuestion.prompts : EMPTY_LIST;
    if (qPrompts.length === 0) return "";
    const rawStep = stepIndexByQuestionId[activeMediaQuestion.id] ?? 0;
    const stepIndex = Math.max(0, Math.min(qPrompts.length - 1, rawStep));
    const entries = collectAuthorizedMediaEntries(activeMediaQuestion, momentoOrigin, { promptIndex: stepIndex });
    // Option image_url previews (without video_url) are fetched and rendered by the
    // dedicated image-lightbox pipeline above, so skip duplicate image fetches here.
    const optionImageUrls = new Set();
    const activePrompt = qPrompts[stepIndex] ?? null;
    const opts = Array.isArray(activePrompt?.options) ? activePrompt.options : EMPTY_LIST;
    for (const opt of opts) {
      if (opt?.preview && typeof opt.preview === "object" && !opt.preview.video_url && opt.preview.image_url) {
        const safeOptImg = sanitizeMediaUrl(opt.preview.image_url, { allowedOrigin: momentoOrigin, allowDataImage: false });
        if (safeOptImg) optionImageUrls.add(safeOptImg);
      }
    }
    const promptMediaImageUrls = new Set();
    const orderedMedia = collectOrderedPromptMediaItems(activeMediaQuestion, momentoOrigin, { promptIndex: stepIndex });
    for (const m of orderedMedia) {
      if (m.kind === "image" && m.url && !m.url.toLowerCase().startsWith("data:")) {
        promptMediaImageUrls.add(m.url);
      }
      if (m.poster_url) {
        const safePoster = sanitizeMediaUrl(m.poster_url, { allowedOrigin: momentoOrigin, allowDataImage: false });
        if (safePoster) promptMediaImageUrls.add(safePoster);
      }
    }
    return entries
      .filter((e) => !(e.kind === "image" && optionImageUrls.has(e.url) && !promptMediaImageUrls.has(e.url)))
      .map((e) => `${e.kind}:${e.url}`)
      .sort()
      .join("\n");
  }, [activeMediaQuestion, stepIndexByQuestionId, momentoOrigin]);

  useEffect(() => {
    const desiredEntries = activeMediaEntriesKey
      ? activeMediaEntriesKey.split("\n").filter(Boolean).map((key) => {
        const sep = key.indexOf(":");
        return { key, kind: key.slice(0, sep), url: key.slice(sep + 1) };
      })
      : [];
    const desiredSet = new Set(desiredEntries.map((e) => e.key));
    const revoker = typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function"
      ? (u) => URL.revokeObjectURL(u)
      : null;
    const creator = typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
      ? (b) => URL.createObjectURL(b)
      : null;

    // Abort and delete in-flight controllers ONLY for kind:url keys no longer wanted.
    for (const [entryKey, token] of [...mediaAbortByUrlRef.current.entries()]) {
      if (!desiredSet.has(entryKey)) {
        try { token?.controller?.abort?.(); } catch { /* ignore */ }
        mediaAbortByUrlRef.current.delete(entryKey);
      }
    }

    // Revoke any object URLs no longer referenced by the active prompt.
    let revokedAny = false;
    for (const [entryKey, objUrl] of [...mediaObjectUrlsRef.current.entries()]) {
      if (!desiredSet.has(entryKey)) {
        if (revoker) {
          try { revoker(objUrl); } catch { /* ignore */ }
        }
        mediaObjectUrlsRef.current.delete(entryKey);
        revokedAny = true;
      }
    }
    if (revokedAny) {
      setMediaObjectUrls(Object.fromEntries(mediaObjectUrlsRef.current.entries()));
    }

    // Prune load states for kind:url keys no longer wanted.
    let prunedState = false;
    for (const entryKey of [...mediaLoadStateRef.current.keys()]) {
      if (!desiredSet.has(entryKey)) {
        mediaLoadStateRef.current.delete(entryKey);
        prunedState = true;
      }
    }
    if (prunedState) {
      setMediaLoadState(Object.fromEntries(mediaLoadStateRef.current.entries()));
    }

    if (desiredEntries.length === 0 || !creator || typeof client?.fetchAttachmentBlob !== "function") {
      return undefined;
    }

    let startedAny = false;
    for (const { key: entryKey, url: safeUrl, kind } of desiredEntries) {
      if (
        mediaObjectUrlsRef.current.has(entryKey)
        || mediaAbortByUrlRef.current.has(entryKey)
        || mediaLoadStateRef.current.get(entryKey) === "error"
      ) {
        continue;
      }
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const entryToken = { controller };
      mediaAbortByUrlRef.current.set(entryKey, entryToken);
      mediaLoadStateRef.current.set(entryKey, "loading");
      startedAny = true;

      void client.fetchAttachmentBlob(safeUrl, { kind, signal: controller?.signal })
        .then((blob) => {
          if (mediaAbortByUrlRef.current.get(entryKey) !== entryToken || controller?.signal?.aborted) {
            return;
          }
          if (!blob || !mediaObjectUrlsRef.current || mediaObjectUrlsRef.current.has(entryKey)) {
            if (!blob) {
              mediaLoadStateRef.current.set(entryKey, "error");
              setMediaLoadState((prev) => ({ ...prev, [entryKey]: "error" }));
            }
            return;
          }
          let objUrl = null;
          try {
            objUrl = creator(blob);
          } catch {
            objUrl = null;
          }
          if (!objUrl) {
            mediaLoadStateRef.current.set(entryKey, "error");
            setMediaLoadState((prev) => ({ ...prev, [entryKey]: "error" }));
            return;
          }
          mediaObjectUrlsRef.current.set(entryKey, objUrl);
          mediaLoadStateRef.current.set(entryKey, "ready");
          setMediaObjectUrls((prev) => ({ ...prev, [entryKey]: objUrl }));
          setMediaLoadState((prev) => ({ ...prev, [entryKey]: "ready" }));
        })
        .catch(() => {
          if (mediaAbortByUrlRef.current.get(entryKey) !== entryToken || controller?.signal?.aborted) {
            return;
          }
          mediaLoadStateRef.current.set(entryKey, "error");
          setMediaLoadState((prev) => ({ ...prev, [entryKey]: "error" }));
        })
        .finally(() => {
          if (mediaAbortByUrlRef.current.get(entryKey) === entryToken) {
            mediaAbortByUrlRef.current.delete(entryKey);
          }
        });
    }
    if (startedAny) {
      setMediaLoadState(Object.fromEntries(mediaLoadStateRef.current.entries()));
    }
    return undefined;
  }, [activeMediaEntriesKey, client, mediaRetryNonce]);

  // Pause active audio when collapsing the pill, switching tabs, or changing question/prompt.
  useEffect(() => () => {
    DESKTOP_AUDIO_COORDINATOR.pauseAll();
  }, [effectiveExpanded, effectiveTab, expandedInputId, activeMediaEntriesKey]);

  useEffect(() => {
    onVisibilityChange?.(widgetId, isVisible, chatKey);
  }, [onVisibilityChange, widgetId, isVisible, chatKey]);

  // Live 1s clock for active elapsed seconds and approval expiry countdowns,
  // plus an exact-boundary timeout for the earliest upcoming approval expiry.
  const hasExpiringHostApprovals = enrichedHostApprovals.some(
    (h) => Boolean(h?.expires_at ?? h?.expiresAt ?? h?.expiry),
  );
  const nextApprovalExpiryMs = (() => {
    let earliest = Infinity;
    for (const q of momentoApprovals) {
      const ms = parseApprovalExpiryMs(getApprovalExpiryValue(q));
      if (Number.isFinite(ms) && ms > effectiveNowMs && ms < earliest) {
        earliest = ms;
      }
    }
    for (const h of enrichedHostApprovals) {
      const ms = parseApprovalExpiryMs(getApprovalExpiryValue(h));
      if (Number.isFinite(ms) && ms > effectiveNowMs && ms < earliest) {
        earliest = ms;
      }
    }
    return Number.isFinite(earliest) ? earliest : null;
  })();

  useEffect(() => {
    if (disableLiveUpdates || nextApprovalExpiryMs === null) {
      return undefined;
    }
    if (typeof window === "undefined" || typeof window.setTimeout !== "function") {
      return undefined;
    }
    const maxTimeoutMs = 2_147_483_647;
    let cancelled = false;
    let timer = null;
    const arm = () => {
      if (cancelled) return;
      const rawDelay = Math.max(0, nextApprovalExpiryMs - Date.now());
      const clamped = rawDelay > maxTimeoutMs;
      timer = window.setTimeout(() => {
        timer = null;
        if (cancelled) return;
        const now = Date.now();
        if (clamped && now < nextApprovalExpiryMs) {
          setNowMs(now);
          arm();
        } else {
          setNowMs(Math.max(now, nextApprovalExpiryMs));
        }
      }, clamped ? maxTimeoutMs : rawDelay);
    };
    arm();
    return () => {
      cancelled = true;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    };
  }, [disableLiveUpdates, nextApprovalExpiryMs]);

  // Update visible leaf clock DOM nodes in place every 1s without calling
  // setNowMs() so NativeBottomPill never re-renders its entire 18.5k-line tree
  // on a 1s interval (mo-1oa5z2). Approval expiry state transitions are driven
  // strictly by the exact-boundary nextApprovalExpiryMs setTimeout above.
  const hasVisibleLiveClock = isVisible
    && !disableLiveUpdates
    && (
      activeCount > 0
      || isCurrentThreadActive
      || (effectiveExpanded && (
        (effectiveTab === "waiting" && waitingCount > 0)
        || ((effectiveTab === "input" || effectiveTab === "ready_for_test") && (regularQuestions.length > 0 || readyForTestQuestions.length > 0))
        || (effectiveTab === "approval" && hasOpenApprovalDetail && (momentoApprovals.length > 0 || hasExpiringHostApprovals))
      ))
    );
  useEffect(() => {
    if (!hasVisibleLiveClock || typeof window === "undefined" || typeof window.setInterval !== "function") {
      return undefined;
    }
    const updateLeafClocks = () => {
      const shell = shellRef.current;
      if (!shell || typeof shell.querySelectorAll !== "function") return;
      const nodes = shell.querySelectorAll("[data-t3-live-clock]");
      if (!nodes || nodes.length === 0) return;
      const now = Date.now();
      for (const el of nodes) {
        const kind = el.getAttribute?.("data-t3-live-clock");
        if (kind === "duration") {
          const baseMs = Number(el.getAttribute("data-t3-live-base-ms"));
          const anchorMs = Number(el.getAttribute("data-t3-live-anchor-ms"));
          if (Number.isFinite(baseMs) && Number.isFinite(anchorMs)) {
            const nextText = formatElapsedDurationMs(baseMs + Math.max(0, now - anchorMs));
            if (nextText !== null && el.textContent !== nextText) {
              el.textContent = nextText;
            }
          }
        } else if (kind === "asked") {
          const createdAt = el.getAttribute("data-t3-live-at");
          const nextAsked = createdAt ? formatQuestionAskedTime(createdAt, now) : null;
          if (nextAsked) {
            if (el.textContent !== nextAsked.label) el.textContent = nextAsked.label;
            if (nextAsked.title && el.title !== nextAsked.title) el.title = nextAsked.title;
          }
        } else if (kind === "expiry") {
          const rawExpiry = el.getAttribute("data-t3-live-expires");
          const expiryInput = rawExpiry && /^-?\d+(?:\.\d+)?$/.test(rawExpiry) ? Number(rawExpiry) : rawExpiry;
          const nextExpiry = expiryInput !== null && expiryInput !== undefined && expiryInput !== ""
            ? formatExpiryCountdown(expiryInput, now)
            : null;
          if (nextExpiry) {
            if (nextExpiry.label && el.textContent !== nextExpiry.label) {
              el.textContent = nextExpiry.label;
            }
            if (el.classList) {
              el.classList.toggle("is-expired", Boolean(nextExpiry.expired));
              el.classList.toggle("is-urgent", Boolean(!nextExpiry.expired && nextExpiry.urgent));
            }
          }
        }
      }
    };
    const timer = window.setInterval(() => {
      if (typeof document === "undefined" || !document.hidden) {
        updateLeafClocks();
      }
    }, 1000);
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        updateLeafClocks();
      }
    };
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      window.clearInterval(timer);
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [hasVisibleLiveClock]);

  const taskRows = effectiveTab === "own" ? workingRows : effectiveTab === "waiting" ? waitingTasks : EMPTY_LIST;
  const selectedTask = taskSelection?.tab === effectiveTab
    ? taskRows.find((task) => task.id === taskSelection.id) : null;
  const detailId = (effectiveTab === "input" || effectiveTab === "ready_for_test") && hasOpenQuestionDetail ? expandedInputId
    : effectiveTab === "approval" && hasOpenApprovalDetail ? expandedApprovalKey : selectedTask?.id;
  const activeStep = stepIndexByQuestionId[expandedInputId] ?? 0;
  const listScroll = useRef(0);
  useEffect(() => {
    const id = failedVoiceTargetRef.current;
    if (!id || (effectiveExpanded && hasOpenQuestionDetail && id.startsWith(`native-question:${expandedInputId}:`))) return;
    effectiveVoiceDockStore?.clearNativeVoiceTarget?.(id, { reason: "dismiss" });
    failedVoiceTargetRef.current = null;
  }, [effectiveExpanded, hasOpenQuestionDetail, expandedInputId, effectiveVoiceDockStore]);

  const lastView = useRef(null);
  useLayoutEffectHook(() => {
    if (taskSelection && !selectedTask && !isCollapsing) setTaskSelection(null);
    const shell = shellRef.current;
    const prev = lastView.current;
    lastView.current = { effectiveExpanded, effectiveTab, detailId };
    if (!shell?.querySelector || !prev) return;
    const tab = shell.querySelector(`[data-t3-pill-tab="${effectiveTab}"]`);
    if (!effectiveExpanded) {
      if (prev.effectiveExpanded) tab?.focus({ preventScroll: true });
      return;
    }
    if (detailId) {
      const body = shell.querySelector(".ast-qbody");
      if (body) body.scrollTop = 0;
      const target = composerTextareaRef.current ?? shell.querySelector("[data-t3-pill-back-list]");
      target?.focus({ preventScroll: true });
    } else if (prev.detailId && prev.effectiveTab === effectiveTab) {
      const list = shell.querySelector(".ast-qlist, .ast-list, .ast-steps");
      if (list) list.scrollTop = listScroll.current;
      const row = [...shell.querySelectorAll("[data-t3-pill-question-row], [data-t3-pill-approval-row], [data-t3-pill-task-row]")]
        .find((el) => Object.values(el.dataset).includes(prev.detailId));
      (row ?? tab)?.focus({ preventScroll: true });
      row?.scrollIntoView?.({ block: "nearest" });
    } else if (prev.effectiveTab !== effectiveTab || !prev.effectiveExpanded) {
      listScroll.current = 0;
      tab?.focus({ preventScroll: true });
    }
  }, [effectiveExpanded, effectiveTab, detailId, activeStep, chatKey]);

  // A draft can change on hydration, voice input and step changes without an input event.
  // Keep ResizeObserver strictly bound to panel/question/step identity so typing never
  // tears down and recreates the observer on every keystroke.
  const activeComposerFreeText = useMemoHook(() => {
    if (!effectiveExpanded || !expandedInputId) return "";
    const qDrafts = draftsByQuestionId[expandedInputId];
    if (!qDrafts || typeof qDrafts !== "object") return "";
    const q = rawQuestions.find((item) => item?.id === expandedInputId) ?? null;
    const prompts = q ? groupReadyForTestPrompts(q) : EMPTY_LIST;
    const promptId = prompts[activeStep]?.id ?? prompts[0]?.id ?? null;
    return promptId ? (qDrafts[promptId]?.freeText ?? "") : "";
  }, [effectiveExpanded, expandedInputId, activeStep, draftsByQuestionId, rawQuestions]);
  const lastSizedComposerElRef = useRef(null);
  const lastSizedComposerTextRef = useRef(null);

  useLayoutEffectHook(() => {
    const el = composerTextareaRef.current;
    if (!el?.style) return;
    if (lastSizedComposerElRef.current === el && lastSizedComposerTextRef.current === activeComposerFreeText) {
      return;
    }
    lastSizedComposerElRef.current = el;
    lastSizedComposerTextRef.current = activeComposerFreeText;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [effectiveExpanded, expandedInputId, activeStep, activeComposerFreeText]);

  useLayoutEffectHook(() => {
    const el = composerTextareaRef.current;
    if (!el?.style || typeof ResizeObserver !== "function") return;
    const resize = () => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    };
    let width = el.clientWidth;
    let rafId = null;
    const view = el.ownerDocument?.defaultView ?? globalThis;
    const scheduleResize = () => {
      if (typeof view.requestAnimationFrame !== "function") {
        resize();
        return;
      }
      if (rafId !== null) return;
      rafId = view.requestAnimationFrame(() => {
        rafId = null;
        resize();
      });
    };
    const observer = new ResizeObserver(() => {
      if (width === el.clientWidth) return;
      width = el.clientWidth;
      scheduleResize();
    });
    observer.observe(el);
    return () => {
      if (rafId !== null) {
        view.cancelAnimationFrame?.(rafId);
        rafId = null;
      }
      observer.disconnect();
    };
  }, [effectiveExpanded, expandedInputId, activeStep]);

  // Track the live rendered panel height while open so close always collapses
  // from the exact pre-close pixel height (mo-3k8x96).
  useLayoutEffectHook(() => {
    if (!effectiveExpanded || motionStage !== "open") return undefined;
    const measured = measureOpenPanelHeight();
    if (measured > 0) {
      lastOpenPanelHeightRef.current = measured;
    }
    return undefined;
  }, [
    effectiveExpanded,
    motionStage,
    effectiveTab,
    expandedInputId,
    expandedApprovalKey,
    taskSelection,
    measureOpenPanelHeight,
  ]);

  // Two-stage open/close choreography (mo-3k8x96):
  // Open:  opening-x (horizontal outward) -> opening-y (vertical upward) -> open
  // Close: closing-y (vertical downward) -> closing-x (horizontal inward) -> closed
  // Rapid toggling clears the in-flight timer and transitions cleanly without sticking.
  useLayoutEffectHook(() => {
    const wasExpanded = prevExpandedRef.current;
    const threadChanged = prevChatKeyForMotionRef.current !== chatKey;
    prevChatKeyForMotionRef.current = chatKey;
    prevExpandedRef.current = effectiveExpanded;
    const skip = skipNextTransitionRef.current;
    skipNextTransitionRef.current = false;
    if (motionTimerRef.current != null) {
      clearTimeout(motionTimerRef.current);
      motionTimerRef.current = null;
    }
    if (threadChanged) {
      shellRef.current?.style?.removeProperty?.("--ast-collapse-height");
      lastOpenPanelHeightRef.current = 0;
      setIsCollapsing(false);
      setMotionStage(effectiveExpanded ? "open" : "closed");
      return undefined;
    }
    if (!isVisible || skip || prefersReducedMotion()) {
      shellRef.current?.style?.removeProperty?.("--ast-collapse-height");
      lastOpenPanelHeightRef.current = 0;
      setIsCollapsing(false);
      setMotionStage(effectiveExpanded ? "open" : "closed");
      return undefined;
    }
    if (effectiveExpanded && !wasExpanded) {
      shellRef.current?.style?.removeProperty?.("--ast-collapse-height");
      lastOpenPanelHeightRef.current = 0;
      setIsCollapsing(false);
      setMotionStage("opening-x");
      const toVertical = () => {
        setMotionStage("opening-y");
        motionTimerRef.current = setTimeout(() => {
          motionTimerRef.current = null;
          setMotionStage("open");
        }, PILL_STAGE_DURATION_MS);
      };
      motionTimerRef.current = setTimeout(toVertical, PILL_STAGE_DURATION_MS);
      return () => {
        if (motionTimerRef.current != null) {
          clearTimeout(motionTimerRef.current);
          motionTimerRef.current = null;
        }
      };
    }
    if (!effectiveExpanded && wasExpanded) {
      const panel = shellRef.current?.querySelector?.(".ast-panel");
      if (!panel) {
        shellRef.current?.style?.removeProperty?.("--ast-collapse-height");
        lastOpenPanelHeightRef.current = 0;
        setIsCollapsing(false);
        setMotionStage("closed");
        return undefined;
      }
      if (motionStage === "opening-x") {
        // Panel has not expanded vertically yet; skip closing-y so we never
        // lock natural height or flash the panel at full opacity (mo-3k8x96).
        shellRef.current?.style?.removeProperty?.("--ast-collapse-height");
        lastOpenPanelHeightRef.current = 0;
        setIsCollapsing(true);
        setMotionStage("closing-x");
        motionTimerRef.current = setTimeout(() => {
          motionTimerRef.current = null;
          setIsCollapsing(false);
          setMotionStage("closed");
        }, PILL_STAGE_DURATION_MS);
        return () => {
          if (motionTimerRef.current != null) {
            clearTimeout(motionTimerRef.current);
            motionTimerRef.current = null;
          }
        };
      }
      // Lock the panel's pre-close rendered height (captured synchronously before
      // .is-collapsing applied, falling back to the live open height ref) so
      // ast-collapse-y collapses monotonically with zero jump or snap (mo-3k8x96).
      const lockedCssValue = shellRef.current?.style?.getPropertyValue?.("--ast-collapse-height")?.trim() ?? "";
      const lockedNumeric = lockedCssValue.endsWith("px") ? Math.ceil(Number.parseFloat(lockedCssValue) || 0) : 0;
      const measuredHeight = lockedNumeric > 0
        ? lockedNumeric
        : (lastOpenPanelHeightRef.current > 0
          ? lastOpenPanelHeightRef.current
          : Math.ceil(panel.getBoundingClientRect?.().height || panel.offsetHeight || 0));
      if (measuredHeight > 0) {
        lastOpenPanelHeightRef.current = measuredHeight;
        shellRef.current?.style?.setProperty?.("--ast-collapse-height", `${measuredHeight}px`);
      }
      setIsCollapsing(true);
      setMotionStage("closing-y");
      const toHorizontal = () => {
        setMotionStage("closing-x");
        motionTimerRef.current = setTimeout(() => {
          motionTimerRef.current = null;
          shellRef.current?.style?.removeProperty?.("--ast-collapse-height");
          lastOpenPanelHeightRef.current = 0;
          setIsCollapsing(false);
          setMotionStage("closed");
        }, PILL_STAGE_DURATION_MS);
      };
      const onEnd = (event) => {
        if (event.target === panel && event.propertyName === "transform") {
          if (motionTimerRef.current != null) {
            clearTimeout(motionTimerRef.current);
            motionTimerRef.current = null;
          }
          toHorizontal();
        }
      };
      panel.addEventListener("transitionend", onEnd);
      motionTimerRef.current = setTimeout(toHorizontal, PILL_STAGE_DURATION_MS);
      return () => {
        if (motionTimerRef.current != null) {
          clearTimeout(motionTimerRef.current);
          motionTimerRef.current = null;
        }
        panel.removeEventListener("transitionend", onEnd);
      };
    }
    if (!effectiveExpanded && !wasExpanded) {
      shellRef.current?.style?.removeProperty?.("--ast-collapse-height");
      lastOpenPanelHeightRef.current = 0;
      setIsCollapsing(false);
      setMotionStage("closed");
    }
    return undefined;
  }, [effectiveExpanded, isVisible, chatKey]);

  // Clear detail selection ONLY once collapsed and the close animation has completed
  // (covers reduced-motion and non-animated collapse paths while keeping the open
  // detail mounted throughout closing-y / closing-x so the list never swaps in mid-collapse).
  useEffect(() => {
    const closeAnimationActive = isCollapsing
      || motionTimerRef.current != null
      || motionStage === "closing-y"
      || motionStage === "closing-x";
    if (!effectiveExpanded && !closeAnimationActive) {
      setTaskSelection(null);
      setExpandedInputId(null);
      setExpandedApprovalKey(null);
      setExpandedAdrId(null);
    }
  }, [effectiveExpanded, isCollapsing, motionStage]);

  // Direct-open handler for specific transcript cards and sidebar "needs you" jumps (mo-ehbysv).
  // Tab/counter clicks MUST remain strictly list-first per AGENTS.md; only clicking
  // a specific transcript card or sidebar jump opens that item's detail view.
  const openPillItem = useCallback((payload) => {
    if (!payload || typeof payload !== "object") return false;
    const isCrossThreadInboxMatch = isInboxPill && Boolean(payload.allowInboxMatch || payload.questionId || payload.approvalId);
    if (payload.chatKey && chatKey && payload.chatKey !== chatKey && !isCrossThreadInboxMatch) return false;
    setApprovalError(null);
    const targetId = typeof payload.id === "string" && payload.id.trim()
      ? payload.id.trim()
      : (typeof payload.questionId === "string" && payload.questionId.trim()
        ? payload.questionId.trim()
        : (typeof payload.approvalId === "string" && payload.approvalId.trim()
          ? payload.approvalId.trim()
          : null));
    const targetEntryKey = typeof payload.entryKey === "string" && payload.entryKey.trim()
      ? payload.entryKey.trim()
      : null;
    const altApprovalId = typeof payload.approvalId === "string" && payload.approvalId.trim()
      ? payload.approvalId.trim()
      : null;
    const matchedHost = targetId
      ? enrichedHostApprovals.find((item) => item?.requestId === targetId || (altApprovalId && item?.requestId === altApprovalId))
      : (targetEntryKey ? enrichedHostApprovals.find((item) => `host:${item?.requestId}` === targetEntryKey) : null);
    const matchedMomento = targetId
      ? momentoApprovals.find((q) => q?.id === targetId || (altApprovalId && (q?.id === altApprovalId || q?.approval?.approval_id === altApprovalId || q?.approval?.id === altApprovalId)))
      : (targetEntryKey ? momentoApprovals.find((q) => `momento:${q?.id}` === targetEntryKey) : null);
    const matchedQuestion = targetId
      ? regularQuestions.find((q) => q?.id === targetId)
      : null;
    const collapseImmediatelyWithoutFlash = () => {
      skipNextTransitionRef.current = true;
      lastOpenTabRef.current = null;
      lastOpenPanelHeightRef.current = 0;
      shellRef.current?.style?.removeProperty?.("--ast-collapse-height");
      if (motionTimerRef.current != null) {
        clearTimeout(motionTimerRef.current);
        motionTimerRef.current = null;
      }
      setIsCollapsing(false);
      setMotionStage("closed");
      setExpandedInputId(null);
      setExpandedApprovalKey(null);
      setExpandedAdrId(null);
      lockedOpenTabRef.current = null;
      setExpanded(false);
    };
    const treatAsApproval = payload.kind === "approval"
      || Boolean(matchedHost)
      || Boolean(matchedMomento);
    if (treatAsApproval) {
      let resolvedKey = targetEntryKey;
      if (!resolvedKey && targetId) {
        if (matchedHost) {
          resolvedKey = `host:${matchedHost.requestId}`;
        } else if (matchedMomento) {
          resolvedKey = `momento:${matchedMomento.id}`;
        } else if (!questionsLoaded) {
          resolvedKey = targetId.startsWith("moa-") || targetId.startsWith("moq-")
            ? `momento:${targetId}`
            : `host:${targetId}`;
        }
      }
      // Strict mo-v9mt61 rule: NEVER open or flash an unrelated Questions list or another
      // approval's list when an approval click has no real ID or its target approval is
      // missing/expired. During async loads, wait silently until the exact target is verified.
      if (!matchedHost && !matchedMomento) {
        const waitingForLiveApprovals = !disableLiveUpdates && (!questionsLoaded || !scopeQuestionsSettledRef.current);
        if ((targetId || resolvedKey) && waitingForLiveApprovals) {
          pendingOpenTargetRef.current = {
            kind: "approval",
            id: targetId,
            approvalId: altApprovalId,
            entryKey: resolvedKey,
            chatKey: payload.chatKey ?? chatKey ?? null,
          };
          // Clear any unrelated open detail immediately (without collapse hold) so the
          // previous approval list never flashes while waiting for target verification.
          collapseImmediatelyWithoutFlash();
          return true;
        }
        pendingOpenTargetRef.current = null;
        collapseImmediatelyWithoutFlash();
        return false;
      }
      pendingOpenTargetRef.current = null;
      if (matchedHost) {
        markAttentionSeen(`host:${matchedHost.requestId}`, resolveAttentionRevision("host", matchedHost));
      } else if (matchedMomento) {
        markAttentionSeen(`question:${matchedMomento.id}`, resolveAttentionRevision("question", matchedMomento));
      }
      setExpandedInputId(null);
      setExpandedAdrId(null);
      lockedOpenTabRef.current = "approval";
      setActiveTab("approval");
      setExpandedApprovalKey(resolvedKey);
      setExpanded(true);
    } else {
      // Strict mo-v9mt61 rule: NEVER fall back to opening an unrelated Questions list when
      // clicking a question card without a concrete ID or one that is already answered/stale/resolved.
      if (!targetId) {
        pendingOpenTargetRef.current = null;
        return false;
      }
      if (!matchedQuestion) {
        const waitingForLiveQuestions = !disableLiveUpdates && (!questionsLoaded || !scopeQuestionsSettledRef.current);
        if (waitingForLiveQuestions) {
          pendingOpenTargetRef.current = {
            kind: "question",
            id: targetId,
            approvalId: altApprovalId,
            entryKey: null,
            chatKey: payload.chatKey ?? chatKey ?? null,
          };
          collapseImmediatelyWithoutFlash();
          return true;
        }
        pendingOpenTargetRef.current = null;
        collapseImmediatelyWithoutFlash();
        return false;
      }
      pendingOpenTargetRef.current = null;
      const resolvedInputId = matchedQuestion ? matchedQuestion.id : null;
      const targetTab = matchedQuestion && isReadyForTestQuestion(matchedQuestion) ? "ready_for_test" : "input";
      if (matchedQuestion) {
        markAttentionSeen(`question:${matchedQuestion.id}`, resolveAttentionRevision("question", matchedQuestion));
      }
      setExpandedApprovalKey(null);
      setExpandedAdrId(null);
      lockedOpenTabRef.current = targetTab;
      setActiveTab(targetTab);
      setExpandedInputId(resolvedInputId);
      setExpanded(true);
    }
    return true;
  }, [isInboxPill, chatKey, enrichedHostApprovals, momentoApprovals, regularQuestions, questionsLoaded, disableLiveUpdates, markAttentionSeen]);

  // Reconcile a deferred direct-open target once pill data finishes loading.
  useEffect(() => {
    const pending = pendingOpenTargetRef.current;
    if (!pending) return;
    if (!isInboxPill && pending.chatKey && chatKey && pending.chatKey !== chatKey) {
      pendingOpenTargetRef.current = null;
      return;
    }
    const altApprovalId = pending.approvalId ?? null;
    const matchedHost = pending.id
      ? enrichedHostApprovals.find((item) => item?.requestId === pending.id || (altApprovalId && item?.requestId === altApprovalId))
      : (pending.entryKey ? enrichedHostApprovals.find((item) => `host:${item?.requestId}` === pending.entryKey) : null);
    const matchedMomento = pending.id
      ? momentoApprovals.find((q) => q?.id === pending.id || (altApprovalId && (q?.id === altApprovalId || q?.approval?.approval_id === altApprovalId || q?.approval?.id === altApprovalId)))
      : (pending.entryKey ? momentoApprovals.find((q) => `momento:${q?.id}` === pending.entryKey) : null);
    const matchedQuestion = pending.id
      ? regularQuestions.find((q) => q?.id === pending.id)
      : null;

    if (matchedHost || matchedMomento) {
      pendingOpenTargetRef.current = null;
      const key = matchedHost ? `host:${matchedHost.requestId}` : `momento:${matchedMomento.id}`;
      if (matchedHost) {
        markAttentionSeen(`host:${matchedHost.requestId}`, resolveAttentionRevision("host", matchedHost));
      } else if (matchedMomento) {
        markAttentionSeen(`question:${matchedMomento.id}`, resolveAttentionRevision("question", matchedMomento));
      }
      setExpandedInputId(null);
      setExpandedAdrId(null);
      lockedOpenTabRef.current = "approval";
      setActiveTab("approval");
      setExpandedApprovalKey(key);
      setExpanded(true);
      return;
    }
    if (matchedQuestion) {
      pendingOpenTargetRef.current = null;
      const targetTab = isReadyForTestQuestion(matchedQuestion) ? "ready_for_test" : "input";
      markAttentionSeen(`question:${matchedQuestion.id}`, resolveAttentionRevision("question", matchedQuestion));
      setExpandedApprovalKey(null);
      setExpandedAdrId(null);
      lockedOpenTabRef.current = targetTab;
      setActiveTab(targetTab);
      setExpandedInputId(matchedQuestion.id);
      setExpanded(true);
      return;
    }
    if (questionsLoaded && (disableLiveUpdates || scopeQuestionsSettledRef.current)) {
      pendingOpenTargetRef.current = null;
      // Exact target approval or question was missing, answered, or expired after load.
      // Clear any unrelated open selection and collapse cleanly so another item never stays visible.
      setExpandedInputId(null);
      setExpandedApprovalKey(null);
      setExpandedAdrId(null);
      lockedOpenTabRef.current = null;
      setExpanded(false);
    }
  }, [isInboxPill, chatKey, questionsLoaded, regularQuestions, momentoApprovals, enrichedHostApprovals, disableLiveUpdates, markAttentionSeen]);

  useEffect(() => {
    return subscribeOpenPillItem((payload) => {
      openPillItem(payload);
    });
  }, [openPillItem]);

  // Keep transcript card observer & sidebar "needs you" jump observer active on the current document.
  const transcriptLiveStateRef = useRef(null);
  transcriptLiveStateRef.current = {
    regularQuestions,
    momentoApprovals,
    hostApprovals: enrichedHostApprovals,
    expiredApprovals: expiredApprovalIds,
    settledQuestionIds: settledQuestionIdsRef.current,
    resolvedStatuses: resolvedCardStatusesRef.current,
    questionsLoaded,
    hasLoadError: Boolean(loadError),
  };
  useEffect(() => {
    // Each pane owns its live-state ref. Updating one pill should not
    // re-read tool Fibers in every other open pane.
    notifyTranscriptCardsLiveStateChanged(chatKey);
  }, [chatKey, regularQuestions, momentoApprovals, enrichedHostApprovals, expiredApprovalIds, questionsLoaded, loadError]);

  useEffect(() => {
    const doc = globalThis.document;
    if (!doc) return undefined;
    // Scope to the enclosing split pane (`data-t3-split-chat`) — NEVER match the pill's
    // own `data-t3-chat-key` wrapper, which contains no transcript rows!
    const paneRoot = shellRef.current?.closest?.(
      "[data-t3-split-chat], [data-pane-id], [data-split-pane]",
    ) ?? null;
    const root = paneRoot ?? doc.body ?? null;
    if (!root) return undefined;
    const effectiveChatKey = paneRoot?.getAttribute?.("data-t3-split-chat")
      ?? paneRoot?.dataset?.t3SplitChat
      ?? chatKey;
    return startTranscriptCardObserver({
      root,
      doc,
      chatKey: effectiveChatKey,
      getLiveState: () => transcriptLiveStateRef.current,
    });
  }, [chatKey, isVisible]);

  const openPillItemRef = useRef(openPillItem);
  openPillItemRef.current = openPillItem;
  const activeJumpGenRef = useRef(null);

  useEffect(() => {
    const doc = globalThis.document;
    if (!doc) return undefined;
    let stopObserver = () => {};

    const resolveJumpRoot = () => (
      shellRef.current?.closest?.("[data-t3-split-chat], [data-pane-id], [data-split-pane]")
      ?? doc.body
      ?? null
    );

    const handleJump = (candidate) => {
      if (!candidate || !matchesJumpThread(candidate, { chatKey, threadId })) return;
      if (activeJumpGenRef.current === candidate.generation) return;
      const jumpRoot = resolveJumpRoot();
      if (!jumpRoot) return;
      activeJumpGenRef.current = candidate.generation;
      stopObserver();
      openPillItemRef.current({
        kind: candidate.kind,
        id: candidate.id,
        entryKey: candidate.entryKey ?? null,
        chatKey: candidate.chatKey ?? chatKey ?? null,
        title: candidate.label ?? "",
      });
      stopObserver = startTranscriptJumpObserver({
        root: jumpRoot,
        target: candidate,
        onFound: () => {
          consumeTranscriptJump({ chatKey, threadId }, { generation: candidate.generation });
        },
      });
    };

    handleJump(getPendingTranscriptJump());
    const unsubJump = subscribeTranscriptJump((jump) => {
      handleJump(jump);
    });
    return () => {
      unsubJump();
      stopObserver();
      activeJumpGenRef.current = null;
    };
  }, [chatKey, threadId]);

  const handleOpenThread = useCallback((target, event, { allowNativeFallback = false } = {}) => {
    if (allowNativeFallback) {
      event?.stopPropagation?.();
    } else {
      stopEvent(event);
    }
    if (!target) return false;
    const handler = typeof openThread === "function" ? openThread : getHostOpenThreadHandler();
    const resolver = resolveThreadId ?? getHostThreadIdResolver();
    if (typeof handler !== "function") {
      return false;
    }
    const result = executeOpenThreadRequest(
      target,
      handler,
      resolver ? { resolveThreadId: resolver, strictEnvironment: true } : { strictEnvironment: true },
    );
    const handled = Boolean(result?.ok);
    if (allowNativeFallback && handled) {
      event?.preventDefault?.();
    }
    return handled;
  }, [openThread, resolveThreadId]);

  const handleSelectTab = useCallback((tab, event) => {
    setInboxProjectPopoverOpen(false);
    setInboxProjectSearchQuery("");
    stopEvent(event);
    setApprovalError(null);
    if (effectiveExpanded && effectiveTab === tab) {
      // Lock the rendered panel height before .is-collapsing commits and keep
      // detail selection mounted until collapse completes (mo-3k8x96).
      lockPreCloseHeight();
      setExpanded(false);
    } else {
      // Binding universal list-first rule: opening or switching to any tab always
      // clears detail selection so the list view renders first.
      setTaskSelection(null);
      pendingOpenTargetRef.current = null;
      setExpandedInputId(null);
      setExpandedApprovalKey(null);
      setExpandedAdrId(null);
      setAdrActionError(null);
      setAdrActionNotice(null);
      lockedOpenTabRef.current = tab;
      setActiveTab(tab);
      setExpanded(true);
    }
  }, [effectiveExpanded, effectiveTab, lockPreCloseHeight]);

  const handleToggleExpanded = useCallback((event) => {
    setInboxProjectPopoverOpen(false);
    setInboxProjectSearchQuery("");
    stopEvent(event);
    setApprovalError(null);
    if (!effectiveExpanded) {
      setTaskSelection(null);
      lockedOpenTabRef.current = effectiveTab;
      setActiveTab(effectiveTab);
      setExpandedInputId(null);
      setExpandedApprovalKey(null);
      setExpandedAdrId(null);
      setAdrActionError(null);
      setAdrActionNotice(null);
      setExpanded(true);
    } else {
      lockPreCloseHeight();
      setExpanded(false);
    }
  }, [effectiveExpanded, effectiveTab, lockPreCloseHeight]);

  const loadAdrDetail = useCallback(async (adrId) => {
    const cleanId = typeof adrId === "string" ? adrId.trim() : "";
    if (!cleanId) return;
    if (typeof client?.getAdr !== "function") return;
    setAdrHydratingId(cleanId);
    setAdrHydrationError(null);
    try {
      const detail = await client.getAdr(cleanId);
      if (!isMountedRef.current) return;
      const norm = normalizeAdrDetail(detail);
      if (norm) {
        const prevDraft = adrReviewDraftByIdRef.current[cleanId];
        const prevDetail = adrDetailByIdRef.current[cleanId];
        const revisionChanged = Boolean(
          (prevDraft && prevDraft.baseRevision !== undefined && prevDraft.baseRevision !== norm.revision)
          || (prevDetail && prevDetail.revision !== undefined && prevDetail.revision !== norm.revision),
        );
        setAdrDetailById((prev) => ({ ...prev, [cleanId]: norm }));
        setAdrReviewDraftById((prev) => {
          const existing = prev[cleanId];
          if (existing && existing.baseRevision === norm.revision) return prev;
          return {
            ...prev,
            [cleanId]: {
              baseRevision: norm.revision,
              editedContent: undefined,
              comments: Array.isArray(norm.inline_comments) ? norm.inline_comments : [],
            },
          };
        });
        if (revisionChanged) {
          const adrKey = `adr:${cleanId}`;
          setMdrEditDraftByPromptKey((prev) => {
            if (!(adrKey in prev)) return prev;
            const next = { ...prev };
            delete next[adrKey];
            return next;
          });
          setAdrActionNotice(pillCopy.adrUpdatedRemotely);
        }
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      setAdrHydrationError(err?.message || pillCopy.adrLoadError);
    } finally {
      if (isMountedRef.current) {
        setAdrHydratingId((cur) => (cur === cleanId ? null : cur));
      }
    }
  }, [client, pillCopy.adrLoadError, pillCopy.adrUpdatedRemotely]);
  loadAdrDetailRef.current = loadAdrDetail;

  const handleOpenAdr = useCallback((adrId, event) => {
    stopEvent(event);
    const cleanId = typeof adrId === "string" ? adrId.trim() : "";
    if (!cleanId) return;
    setAdrActionError(null);
    setAdrActionNotice(null);
    setAdrHydrationError(null);
    setExpandedAdrId(cleanId);
    const cached = adrDetailById[cleanId];
    const summaryRow = (Array.isArray(rawAdrs) ? rawAdrs : EMPTY_LIST).find((row) => row?.id === cleanId);
    markAttentionSeen(`adr:${cleanId}`, resolveAttentionRevision("adr", summaryRow ?? { id: cleanId }));
    const revisionMismatch = Boolean(cached && summaryRow && summaryRow.revision !== cached.revision);
    if (!cached || revisionMismatch) {
      void loadAdrDetail(cleanId);
    } else {
      setAdrReviewDraftById((prev) => {
        if (prev[cleanId] && prev[cleanId].baseRevision === cached.revision) return prev;
        return {
          ...prev,
          [cleanId]: {
            baseRevision: cached.revision,
            editedContent: undefined,
            comments: Array.isArray(cached.inline_comments) ? cached.inline_comments : [],
          },
        };
      });
    }
  }, [adrDetailById, loadAdrDetail, rawAdrs, markAttentionSeen]);

  const handleAdrReviewChange = useCallback((_synthQuestion, synthPrompt, nextReviewValue) => {
    const adrId = typeof synthPrompt?.__adrId === "string" ? synthPrompt.__adrId : null;
    if (!adrId) return;
    setAdrActionError(null);
    setAdrActionNotice(null);
    setAdrReviewDraftById((prev) => ({
      ...prev,
      [adrId]: {
        baseRevision: prev[adrId]?.baseRevision ?? adrDetailByIdRef.current[adrId]?.revision,
        editedContent: nextReviewValue?.editedContent,
        comments: Array.isArray(nextReviewValue?.comments) ? nextReviewValue.comments : [],
      },
    }));
  }, []);

  const handleAdrAskQuestion = useCallback(async (adrId) => {
    const cleanId = typeof adrId === "string" ? adrId.trim() : "";
    if (!cleanId || adrQuestionSubmittingId) return;
    const text = (adrQuestionDraftById[cleanId] ?? "").trim();
    if (!text) return;
    if (typeof client?.addAdrComment !== "function") {
      setAdrQuestionErrorById((prev) => ({ ...prev, [cleanId]: pillCopy.adrAskError }));
      return;
    }
    const existingEntry = adrQuestionIdempotencyKeyByIdRef.current[cleanId];
    const idempotencyKey = existingEntry && existingEntry.text === text
      ? existingEntry.key
      : `adr-comment-${cleanId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    adrQuestionIdempotencyKeyByIdRef.current[cleanId] = { text, key: idempotencyKey };
    setAdrQuestionSubmittingId(cleanId);
    setAdrQuestionErrorById((prev) => {
      if (!(cleanId in prev)) return prev;
      const next = { ...prev };
      delete next[cleanId];
      return next;
    });
    try {
      const res = await client.addAdrComment(cleanId, { body: text, kind: "question" }, { idempotencyKey });
      if (!isMountedRef.current) return;
      delete adrQuestionIdempotencyKeyByIdRef.current[cleanId];
      const created = normalizeAdrComment(res?.comment ?? res);
      if (created) {
        setAdrDetailById((prev) => {
          const existing = prev[cleanId];
          if (!existing) return prev;
          const prevComments = Array.isArray(existing.comments) ? existing.comments : [];
          if (prevComments.some((c) => c.id === created.id)) return prev;
          const nextComments = [...prevComments, created];
          return {
            ...prev,
            [cleanId]: {
              ...existing,
              comments: nextComments,
              comment_count: nextComments.length,
            },
          };
        });
      }
      setAdrQuestionDraftById((prev) => ({ ...prev, [cleanId]: "" }));
    } catch (err) {
      if (!isMountedRef.current) return;
      setAdrQuestionErrorById((prev) => ({
        ...prev,
        [cleanId]: err?.message || pillCopy.adrAskError,
      }));
    } finally {
      if (isMountedRef.current) {
        setAdrQuestionSubmittingId((cur) => (cur === cleanId ? null : cur));
      }
    }
  }, [adrQuestionDraftById, adrQuestionSubmittingId, client, pillCopy.adrAskError]);

  const handleAdrSaveEdit = useCallback(async (adr) => {
    if (!adr?.id || adrSubmitting || typeof adr.body_markdown !== "string") return;
    const rawDraft = adrReviewDraftById[adr.id] ?? {};
    const draftMatchesRevision = rawDraft.baseRevision === undefined || rawDraft.baseRevision === adr.revision;
    const draft = draftMatchesRevision ? rawDraft : {};
    const editedMarkdown = typeof draft.editedContent === "string" ? draft.editedContent : adr.body_markdown;
    if (typeof client?.patchAdr !== "function") {
      setAdrActionError(pillCopy.adrEditUnavailable);
      return;
    }
    setAdrSubmitting(true);
    setAdrActionError(null);
    setAdrActionNotice(null);
    try {
      const updated = await client.patchAdr(adr.id, {
        body_markdown: editedMarkdown,
        expected_revision: adr.revision,
      });
      if (!isMountedRef.current) return;
      const norm = normalizeAdrDetail(updated?.adr ?? updated) ?? {
        ...adr,
        body_markdown: editedMarkdown,
        revision: (adr.revision ?? 0) + 1,
      };
      setAdrDetailById((prev) => ({ ...prev, [adr.id]: norm }));
      setRawAdrs((prev) => prev.map((row) => (row.id === adr.id ? { ...row, revision: norm.revision, updated_at: norm.updated_at } : row)));
      setAdrReviewDraftById((prev) => ({
        ...prev,
        [adr.id]: {
          baseRevision: norm.revision,
          editedContent: undefined,
          comments: Array.isArray(prev[adr.id]?.comments) && (prev[adr.id].baseRevision === undefined || prev[adr.id].baseRevision === adr.revision)
            ? prev[adr.id].comments
            : norm.inline_comments,
        },
      }));
      setAdrActionNotice(pillCopy.adrEditSaved);
    } catch (err) {
      if (!isMountedRef.current) return;
      if (err?.status === 409) {
        void loadAdrDetail(adr.id);
      }
      setAdrActionError(err?.message || pillCopy.adrEditSaveError);
    } finally {
      if (isMountedRef.current) setAdrSubmitting(false);
    }
  }, [adrReviewDraftById, adrSubmitting, client, loadAdrDetail, pillCopy.adrEditSaveError, pillCopy.adrEditSaved, pillCopy.adrEditUnavailable]);

  const handleAdrDecision = useCallback(async (adr, decision) => {
    if (!adr?.id || adrSubmitting) return;
    const hasLoadedBody = typeof adr.body_markdown === "string";
    if (!hasLoadedBody) return;
    const rawDraft = adrReviewDraftById[adr.id] ?? {};
    const draftMatchesRevision = rawDraft.baseRevision === undefined || rawDraft.baseRevision === adr.revision;
    const draft = draftMatchesRevision ? rawDraft : {};
    const comment = typeof adrCommentById[adr.id] === "string" ? adrCommentById[adr.id].trim() : "";
    const hasDraftComments = Array.isArray(draft.comments);
    const inlineComments = hasDraftComments
      ? draft.comments
      : (hasLoadedBody && Array.isArray(adr.inline_comments) ? adr.inline_comments : null);
    const payload = {
      decision,
      comment: comment || undefined,
      ...(inlineComments !== null ? { inline_comments: inlineComments } : {}),
      expected_revision: adr.revision,
      ...(typeof draft.editedContent === "string" && draft.editedContent !== adr.body_markdown
        ? { edited_markdown: draft.editedContent }
        : {}),
    };
    const validation = validateAdrDecisionPayload(payload);
    if (!validation.valid) {
      setAdrActionError(validation.code === "ADR_COMMENT_REQUIRED" ? pillCopy.adrCommentRequired : validation.error);
      return;
    }
    if (typeof client?.decideAdr !== "function") {
      setAdrActionError(pillCopy.adrDecisionUnavailable);
      return;
    }
    setAdrSubmitting(true);
    setAdrActionError(null);
    setAdrActionNotice(null);
    try {
      await client.decideAdr(adr.id, payload);
      if (!isMountedRef.current) return;
      const newStatus = decision === "approve"
        ? "approved"
        : decision === "request_changes"
          ? "changes_requested"
          : decision === "reject"
            ? "rejected"
            : decision === "deprecate"
              ? "deprecated"
              : "superseded";
      setRawAdrs((prev) => prev.map((row) => (row.id === adr.id ? { ...row, status: newStatus } : row)));
      setAdrDetailById((prev) => {
        if (!(adr.id in prev)) return prev;
        return { ...prev, [adr.id]: { ...prev[adr.id], status: newStatus } };
      });
      setAdrCommentById((prev) => {
        if (!(adr.id in prev)) return prev;
        const next = { ...prev };
        delete next[adr.id];
        return next;
      });
      setAdrReviewDraftById((prev) => {
        if (!(adr.id in prev)) return prev;
        const next = { ...prev };
        delete next[adr.id];
        return next;
      });
      setAdrActionNotice(pillCopy.adrDecisionSuccess);
      setExpandedAdrId(null);
      if (!disableLiveUpdates) {
        requestLiveRefresh(new AbortController().signal);
      }
    } catch (err) {
      if (!isMountedRef.current) return;
      if (err?.status === 409) {
        void loadAdrDetail(adr.id);
      }
      setAdrActionError(err?.message || pillCopy.adrDecisionError);
    } finally {
      if (isMountedRef.current) setAdrSubmitting(false);
    }
  }, [adrCommentById, adrReviewDraftById, adrSubmitting, client, disableLiveUpdates, loadAdrDetail, pillCopy.adrCommentRequired, pillCopy.adrDecisionError, pillCopy.adrDecisionSuccess, pillCopy.adrDecisionUnavailable, requestLiveRefresh]);

  const getDraftForQuestion = (question) => {
    if (!question?.id) return {};
    return draftsByQuestionId[question.id] ?? createInitialDrafts(question);
  };

  const handleOptionToggle = useCallback((question, prompt, optionId, event) => {
    stopEvent(event);
    if (!question?.id || !prompt?.id || inFlightSubmitIdsRef.current.has(question.id)) return;
    setApprovalError(null);
    setErrorByQuestionId((prev) => {
      if (!(question.id in prev)) return prev;
      const next = { ...prev };
      delete next[question.id];
      return next;
    });
    const prevAll = draftsByQuestionIdRef.current;
    const existing = prevAll[question.id] ?? createInitialDrafts(question);
    const prevPromptDraft = existing[prompt.id] ?? { selectedOptionIds: [], freeText: "" };
    let nextSelected;
    if (prompt.multi_select) {
      nextSelected = prevPromptDraft.selectedOptionIds.includes(optionId)
        ? prevPromptDraft.selectedOptionIds.filter((id) => id !== optionId)
        : [...prevPromptDraft.selectedOptionIds, optionId];
    } else {
      nextSelected = prevPromptDraft.selectedOptionIds.includes(optionId) ? [] : [optionId];
    }
    const nextPromptDraft = {
      ...prevPromptDraft,
      selectedOptionIds: nextSelected,
    };
    const nextAll = {
      ...prevAll,
      [question.id]: {
        ...existing,
        [prompt.id]: nextPromptDraft,
      },
    };
    draftsByQuestionIdRef.current = nextAll;
    setDraftsByQuestionId(nextAll);
    flushPromptDraftSave(question, prompt, nextPromptDraft);
  }, [flushPromptDraftSave]);

  const handleFreeTextChange = useCallback((question, prompt, nextValue) => {
    if (!question?.id || !prompt?.id || inFlightSubmitIdsRef.current.has(question.id)) return;
    setApprovalError(null);
    setErrorByQuestionId((prev) => {
      if (!(question.id in prev)) return prev;
      const next = { ...prev };
      delete next[question.id];
      return next;
    });
    const prevAll = draftsByQuestionIdRef.current;
    const existing = prevAll[question.id] ?? createInitialDrafts(question);
    const prevPromptDraft = existing[prompt.id] ?? { selectedOptionIds: [], freeText: "" };
    const nextPromptDraft = {
      ...prevPromptDraft,
      freeText: typeof nextValue === "string" ? nextValue : "",
    };
    const nextAll = {
      ...prevAll,
      [question.id]: {
        ...existing,
        [prompt.id]: nextPromptDraft,
      },
    };
    draftsByQuestionIdRef.current = nextAll;
    setDraftsByQuestionId(nextAll);
    schedulePromptDraftSave(question, prompt, nextPromptDraft);
  }, [schedulePromptDraftSave]);

  const handleMarkdownReviewChange = useCallback((question, prompt, nextReviewValue, { immediate = false } = {}) => {
    if (!question?.id || !prompt?.id || inFlightSubmitIdsRef.current.has(question.id)) return;
    setApprovalError(null);
    setErrorByQuestionId((prev) => {
      if (!(question.id in prev)) return prev;
      const next = { ...prev };
      delete next[question.id];
      return next;
    });
    const prevAll = draftsByQuestionIdRef.current;
    const existing = prevAll[question.id] ?? createInitialDrafts(question);
    const prevPromptDraft = existing[prompt.id] ?? { selectedOptionIds: [], freeText: "" };
    const nextPromptDraft = {
      ...prevPromptDraft,
      markdownReview: nextReviewValue,
    };
    const nextAll = {
      ...prevAll,
      [question.id]: {
        ...existing,
        [prompt.id]: nextPromptDraft,
      },
    };
    draftsByQuestionIdRef.current = nextAll;
    setDraftsByQuestionId(nextAll);
    if (immediate) {
      flushPromptDraftSave(question, prompt, nextPromptDraft);
    } else {
      schedulePromptDraftSave(question, prompt, nextPromptDraft);
    }
    if (!hasMarkdownReviewDraftContent(prompt, nextPromptDraft)) {
      clearLocalDraftFallback(question.id, prompt.id);
    }
  }, [flushPromptDraftSave, schedulePromptDraftSave]);

  const handleOpenQuestionInRightPanel = useCallback((question, event) => {
    stopEvent(event);
    if (!question?.id) return;
    const href = buildCanonicalQuestionUrl(momentoOrigin, question.id);
    if (!href) return;
    if (typeof onOpenRightPanel === "function") {
      void onOpenRightPanel({ chatKey, href, questionId: question.id });
      return;
    }
    try {
      effectiveRightPanelBridge?.open?.({ chatKey, href });
    } catch {
      // Best-effort host right-panel open.
    }
  }, [momentoOrigin, onOpenRightPanel, effectiveRightPanelBridge, chatKey]);

  const uploadSingleAttachment = useCallback(async (questionId, localId, file) => {
    if (!questionId || !file || !client || typeof client.uploadQuestionAttachment !== "function") {
      setAttachmentsByQuestionId((prev) => ({
        ...prev,
        [questionId]: (prev[questionId] ?? EMPTY_LIST).map((item) =>
          item.localId === localId ? { ...item, status: "error", error: "Attachments unavailable." } : item,
        ),
      }));
      return;
    }
    setAttachmentsByQuestionId((prev) => ({
      ...prev,
      [questionId]: (prev[questionId] ?? EMPTY_LIST).map((item) =>
        item.localId === localId ? { ...item, status: "uploading", error: null } : item,
      ),
    }));
    try {
      const uploaded = await client.uploadQuestionAttachment(questionId, file, file.name);
      setAttachmentsByQuestionId((prev) => ({
        ...prev,
        [questionId]: (prev[questionId] ?? EMPTY_LIST).map((item) =>
          item.localId === localId
            ? {
              ...item,
              status: "ready",
              error: null,
              attachmentId: uploaded?.id ?? uploaded?.attachment_id ?? item.attachmentId,
              filename: uploaded?.filename ?? item.filename,
              contentType: uploaded?.content_type ?? item.contentType,
              sizeBytes: uploaded?.size_bytes ?? item.sizeBytes,
              meta: uploaded ?? null,
            }
            : item,
        ),
      }));
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : "Upload failed.";
      setAttachmentsByQuestionId((prev) => ({
        ...prev,
        [questionId]: (prev[questionId] ?? EMPTY_LIST).map((item) =>
          item.localId === localId ? { ...item, status: "error", error: msg } : item,
        ),
      }));
    }
  }, [client]);

  const handleAttachFiles = useCallback((questionId, fileList) => {
    if (!questionId || !fileList) return;
    const files = Array.from(fileList).filter(Boolean);
    if (files.length === 0) return;
    const entries = files.map((file) => {
      const localId = `att-${++attachmentLocalSeqRef.current}`;
      return {
        localId,
        attachmentId: null,
        filename: file?.name || "attachment",
        contentType: file?.type || "application/octet-stream",
        sizeBytes: typeof file?.size === "number" ? file.size : 0,
        status: "uploading",
        error: null,
        file,
        meta: null,
      };
    });
    setAttachmentsByQuestionId((prev) => ({
      ...prev,
      [questionId]: [...(prev[questionId] ?? EMPTY_LIST), ...entries],
    }));
    const MAX_CONCURRENT_ATTACHMENT_UPLOADS = 2;
    let nextIndex = 0;
    const workerCount = Math.min(MAX_CONCURRENT_ATTACHMENT_UPLOADS, entries.length);
    const runWorker = async () => {
      while (nextIndex < entries.length) {
        const entry = entries[nextIndex++];
        if (!entry) break;
        await uploadSingleAttachment(questionId, entry.localId, entry.file);
      }
    };
    for (let w = 0; w < workerCount; w += 1) {
      void runWorker();
    }
  }, [uploadSingleAttachment]);

  const handleRemoveAttachment = useCallback((questionId, localId, event) => {
    stopEvent(event);
    if (!questionId || !localId) return;
    const list = attachmentsByQuestionId[questionId] ?? EMPTY_LIST;
    const target = list.find((item) => item.localId === localId);
    setAttachmentsByQuestionId((prev) => {
      const nextList = (prev[questionId] ?? EMPTY_LIST).filter((item) => item.localId !== localId);
      if (nextList.length === 0) {
        const next = { ...prev };
        delete next[questionId];
        return next;
      }
      return { ...prev, [questionId]: nextList };
    });
    if (target?.attachmentId && typeof client?.deleteQuestionAttachment === "function") {
      void client.deleteQuestionAttachment(questionId, target.attachmentId).catch(() => {});
    }
  }, [attachmentsByQuestionId, client]);

  const handleToggleComposerVoice = useCallback((question, prompt, event) => {
    stopEvent(event);
    if (!question?.id || !prompt?.id) return;
    const targetId = `native-question:${question.id}:${prompt.id}`;
    const finishVoice = () => {
      if (voiceTargetIdRef.current === targetId) voiceTargetIdRef.current = null;
      setVoiceRecordingTargetId((cur) => cur === targetId ? null : cur);
      setVoicePendingId((cur) => cur === targetId ? null : cur);
    };
    const onTranscript = (spokenPayload) => {
      if (spokenPayload && typeof spokenPayload === "object" && spokenPayload.final === false) {
        return;
      }
      if (activeChatKeyRef.current !== chatKey || voiceTargetIdRef.current !== targetId) return;
      finishVoice();
      const rawSpoken = typeof spokenPayload === "string"
        ? spokenPayload
        : (typeof spokenPayload?.text === "string" ? spokenPayload.text : "");
      const clean = rawSpoken.trim();
      if (!clean) return;
      const prevAll = draftsByQuestionIdRef.current;
      const existing = prevAll[question.id] ?? createInitialDrafts(question);
      const prevPromptDraft = existing[prompt.id] ?? { selectedOptionIds: [], freeText: "" };
      const cur = prevPromptDraft.freeText ?? "";
      const sep = cur && !/\s$/.test(cur) ? " " : "";
      const nextPromptDraft = {
        ...prevPromptDraft,
        freeText: `${cur}${sep}${clean}`,
      };
      const nextAll = {
        ...prevAll,
        [question.id]: {
          ...existing,
          [prompt.id]: nextPromptDraft,
        },
      };
      draftsByQuestionIdRef.current = nextAll;
      setDraftsByQuestionId(nextAll);
      flushPromptDraftSave(question, prompt, nextPromptDraft);
    };
    const onState = (statePayload) => {
      if (statePayload?.reason === "retry" && failedVoiceTargetRef.current === targetId) {
        failedVoiceTargetRef.current = null;
        voiceTargetIdRef.current = targetId;
        setVoicePendingId(targetId);
        setErrorByQuestionId((prev) => ({ ...prev, [question.id]: null }));
      }
      if (voiceTargetIdRef.current !== targetId) return;
      const phase = typeof statePayload?.phase === "string" ? statePayload.phase.toLowerCase() : "";
      if (phase === "idle" || phase === "error" || phase === "cancelled") finishVoice();
      const isActiveRecording =
        phase === "recording"
        || phase === "listening"
        || phase === "starting"
        || Boolean(statePayload?.active && statePayload?.recording);
      if (isActiveRecording) setVoiceRecordingTargetId(targetId);
      else if (phase !== "preparing") setVoiceRecordingTargetId((cur) => cur === targetId ? null : cur);
      if (statePayload?.errorCode === "transcription-failed") failedVoiceTargetRef.current = targetId;
      if (statePayload?.error || statePayload?.errorCode) {
        setErrorByQuestionId((prev) => ({
          ...prev, [question.id]: String(statePayload.error?.message || statePayload.error || "Dictation failed. Try again."),
        }));
      }
    };
    if (voiceRecordingTargetId === targetId) {
      const stopResult = effectiveVoiceDockStore?.requestNativeVoice?.({
        targetId,
        action: "stop",
        label: question.title || "Question reply",
        chatKey,
        widgetId,
        onTranscript,
        onState,
      });
      const accepted = stopResult === true || stopResult?.ok === true;
      if (accepted) {
        setVoiceRecordingTargetId((cur) => (cur === targetId ? null : cur));
      }
      return;
    }
    if (voiceTargetIdRef.current) return;
    failedVoiceTargetRef.current = null;
    setErrorByQuestionId((prev) => ({ ...prev, [question.id]: null }));
    voiceTargetIdRef.current = targetId;
    setVoicePendingId(targetId);
    setVoiceRecordingTargetId(targetId);
    const startResult = effectiveVoiceDockStore?.requestNativeVoice?.({
      targetId,
      action: "start",
      label: question.title || "Question reply",
      chatKey,
      widgetId,
      onTranscript,
      onState,
    });
    if (!startResult || startResult?.ok === false) {
      finishVoice();
      if (startResult?.error) setErrorByQuestionId((prev) => ({ ...prev, [question.id]: startResult.error }));
    }
  }, [voiceRecordingTargetId, effectiveVoiceDockStore, chatKey, widgetId]);

  const discardResolvedQuestion = useCallback((err, question) => {
    if (err?.status !== 409 || !/already (?:been )?(?:answered|closed|resolved|dismissed)|no longer open/i.test(err.message)) return false;
    recordSettledQuestion(question.id);
    cancelDraftTimersForQuestion(question.id);
    clearApprovalReasonDraft(question.id);
    const remaining = rawQuestionsRef.current.filter((q) => q.id !== question.id);
    rawQuestionsRef.current = remaining;
    setRawQuestions(remaining);
    effectivePillStore?.setQuestions?.(pillStoreKey, remaining, { meta: pillStoreMetaRef.current });
    syncQuestionRemovalToAttention(question);
    return true;
  }, [recordSettledQuestion, cancelDraftTimersForQuestion, clearApprovalReasonDraft, syncQuestionRemovalToAttention, effectivePillStore, pillStoreKey]);

  const handleSubmitQuestion = useCallback(async (question, event) => {
    stopEvent(event);
    if (!question?.id || !client) return;
    if (inFlightSubmitIdsRef.current.has(question.id)) return;

    const rawDrafts = getDraftForQuestion(question);
    const promptsList = Array.isArray(question.prompts) ? question.prompts : EMPTY_LIST;
    // Auto-commit any non-empty open inline comment draft or edit so Submit never discards user input.
    let drafts = rawDrafts;
    const committedMdrKeys = [];
    const committedEditMdrKeys = [];
    for (const prompt of promptsList) {
      if (!promptHasMarkdownReview(prompt)) continue;
      const spec = prompt.markdown_review;
      if (spec.allow_comments === false) continue;
      const mdrKey = `${question.id}:${prompt.id}`;
      const pendingSel = mdrPendingByPromptKey[mdrKey] ?? null;
      const pendingText = String(mdrCommentInputByPromptKey[mdrKey] ?? "").trim();
      const editingItem = mdrEditingCommentByPromptKey[mdrKey] ?? null;
      const editingText = editingItem ? String(editingItem.text ?? "").trim() : "";
      if (!((pendingSel && pendingText) || (editingItem?.id && editingText))) continue;

      const baseDraft = drafts[prompt.id] ?? { selectedOptionIds: [], freeText: "" };
      const baseReview = baseDraft.markdownReview ?? { comments: [] };
      const hasEditedContent = typeof baseReview.editedContent === "string";
      const currentText = hasEditedContent ? baseReview.editedContent : spec.content;
      let nextComments = Array.isArray(baseReview.comments) ? [...baseReview.comments] : [];

      if (editingItem?.id && editingText) {
        const editChars = unicodeCharCount(editingText);
        if (editChars > MAX_MARKDOWN_REVIEW_COMMENT_CHARS) {
          setErrorByQuestionId((prev) => ({
            ...prev,
            [question.id]: typeof pillCopy.mdrCommentSubmitLengthError === "function"
              ? pillCopy.mdrCommentSubmitLengthError(MAX_MARKDOWN_REVIEW_COMMENT_CHARS, editChars)
              : `Comment exceeds the ${MAX_MARKDOWN_REVIEW_COMMENT_CHARS.toLocaleString("en-GB")}-character limit (${editChars.toLocaleString("en-GB")} characters). Shorten the comment before submitting.`,
          }));
          return;
        }
        nextComments = nextComments.map((c) => (
          c.id === editingItem.id
            ? { ...c, comment: editingText }
            : c
        ));
        committedEditMdrKeys.push(mdrKey);
      }

      if (pendingSel && pendingText && nextComments.length < MAX_MARKDOWN_REVIEW_COMMENTS) {
        const pendingChars = unicodeCharCount(pendingText);
        if (pendingChars > MAX_MARKDOWN_REVIEW_COMMENT_CHARS) {
          setErrorByQuestionId((prev) => ({
            ...prev,
            [question.id]: typeof pillCopy.mdrCommentSubmitLengthError === "function"
              ? pillCopy.mdrCommentSubmitLengthError(MAX_MARKDOWN_REVIEW_COMMENT_CHARS, pendingChars)
              : `Comment exceeds the ${MAX_MARKDOWN_REVIEW_COMMENT_CHARS.toLocaleString("en-GB")}-character limit (${pendingChars.toLocaleString("en-GB")} characters). Shorten the comment before submitting.`,
          }));
          return;
        }
        const isGeneral = pendingSel.mode === "general";
        const generalQuoteVal = mdrGeneralQuoteByPromptKey[mdrKey] ?? "";
        const quote = isGeneral
          ? sliceUnicodeChars(String(generalQuoteVal).trim() || GENERAL_COMMENT_QUOTE, MAX_MARKDOWN_REVIEW_QUOTE_CHARS)
          : sliceUnicodeChars(String(pendingSel.quote ?? ""), MAX_MARKDOWN_REVIEW_QUOTE_CHARS);
        if (quote) {
          const item = {
            id: makeMarkdownReviewCommentId(),
            quote,
            comment: pendingText,
          };
          if (!isGeneral) {
            if (pendingSel.prefix) item.prefix = pendingSel.prefix;
            if (pendingSel.suffix) item.suffix = pendingSel.suffix;
            if (typeof pendingSel.start_offset === "number") item.start_offset = pendingSel.start_offset;
            if (typeof pendingSel.end_offset === "number") item.end_offset = pendingSel.end_offset;
          }
          nextComments = sanitizeMarkdownReviewCommentOffsets(
            [...nextComments, item],
            Math.max(spec.content.length, currentText.length),
          );
          committedMdrKeys.push(mdrKey);
        }
      }

      drafts = {
        ...drafts,
        [prompt.id]: {
          ...baseDraft,
          markdownReview: {
            ...(hasEditedContent ? { editedContent: baseReview.editedContent } : {}),
            comments: nextComments,
          },
        },
      };
    }
    const qAttachments = attachmentsByQuestionId[question.id] ?? EMPTY_LIST;
    if (voiceTargetIdRef.current?.startsWith(`native-question:${question.id}:`)
        || qAttachments.some((item) => item.status === "error")) return;
    if (qAttachments.some((item) => item.status === "uploading")) {
      setErrorByQuestionId((prev) => ({ ...prev, [question.id]: "Wait for attachments to finish uploading." }));
      return;
    }
    const readyAttachments = qAttachments
      .filter((item) => item.status === "ready" && item.attachmentId)
      .map((item) => item.meta ?? {
        id: item.attachmentId,
        filename: item.filename,
        content_type: item.contentType,
        size_bytes: item.sizeBytes,
      });

    const validation = validateQuestionDrafts(question, drafts, {
      hasAttachments: readyAttachments.length > 0,
    });
    if (!validation.valid) {
      setErrorByQuestionId((prev) => ({ ...prev, [question.id]: validation.error }));
      return;
    }

    const opChatKey = chatKey;
    inFlightSubmitIdsRef.current.add(question.id);
    setSubmittingById((prev) => ({ ...prev, [question.id]: true }));
    setErrorByQuestionId((prev) => {
      if (!(question.id in prev)) return prev;
      const next = { ...prev };
      delete next[question.id];
      return next;
    });
    let pausedDrafts = [];
    try {
      const answers = buildStructuredAnswers(question, drafts);
      const body = {
        answers,
        answer_source: null,
        ...(readyAttachments.length > 0 ? { attachments: readyAttachments } : {}),
      };
      // ONLY call Momento's answer endpoint; NEVER send a duplicate user chat message.
      pausedDrafts = pauseDraftTimersForQuestion(question.id);
      await client.answerQuestion(question.id, body);
      clearLocalDraftFallback(question.id);
      cancelDraftTimersForQuestion(question.id);
      recordSettledQuestion(question.id);
      recordResolvedCardStatus(question.id, "Answered");
      if (voiceTargetIdRef.current && voiceTargetIdRef.current.startsWith(`native-question:${question.id}:`)) {
        effectiveVoiceDockStore?.clearNativeVoiceTarget?.(voiceTargetIdRef.current, { reason: "question-submitted" });
        voiceTargetIdRef.current = null;
        setVoiceRecordingTargetId(null);
      }
      const nextQuestions = rawQuestionsRef.current.filter((item) => item?.id !== question.id);
      rawQuestionsRef.current = nextQuestions;
      setRawQuestions(nextQuestions);
      syncQuestionRemovalToAttention(question);
      const qTarget = resolveQuestionThreadTarget(question);
      publishHostQuestionSync({
        kind: "answered",
        questionId: question.id,
        chatKey: qTarget?.chatKey ?? chatKey,
        threadId: qTarget?.threadKey ?? threadId,
        widgetId,
        source: "native-pill",
        senderId: instanceIdRef.current,
      });
      setExpandedInputId((cur) => (cur === question.id ? null : cur));
      cancelActiveMdrEditModal();
      if (committedMdrKeys.length > 0) {
        setMdrPendingByPromptKey((prev) => {
          const next = { ...prev };
          for (const key of committedMdrKeys) delete next[key];
          return next;
        });
        setMdrCommentInputByPromptKey((prev) => {
          const next = { ...prev };
          for (const key of committedMdrKeys) delete next[key];
          return next;
        });
        setMdrGeneralQuoteByPromptKey((prev) => {
          const next = { ...prev };
          for (const key of committedMdrKeys) delete next[key];
          return next;
        });
      }
      if (committedEditMdrKeys.length > 0) {
        setMdrEditingCommentByPromptKey((prev) => {
          const next = { ...prev };
          for (const key of committedEditMdrKeys) delete next[key];
          return next;
        });
      }
      setDraftsByQuestionId((prev) => {
        const next = { ...prev };
        delete next[question.id];
        draftsByQuestionIdRef.current = next;
        return next;
      });
      setAttachmentsByQuestionId((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setStepIndexByQuestionId((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
    } catch (err) {
      inFlightSubmitIdsRef.current.delete(question.id);
      if (activeChatKeyRef.current === opChatKey && discardResolvedQuestion(err, question)) return;
      for (const item of pausedDrafts) {
        persistPromptDraft(item.question, item.prompt);
      }
      if (activeChatKeyRef.current === opChatKey) {
        const msg = err instanceof Error ? err.message : "Failed to submit answer.";
        setErrorByQuestionId((prev) => ({ ...prev, [question.id]: msg }));
      }
    } finally {
      inFlightSubmitIdsRef.current.delete(question.id);
      setSubmittingById((prev) => {
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
    }
  }, [client, chatKey, threadId, widgetId, draftsByQuestionId, attachmentsByQuestionId, mdrPendingByPromptKey, mdrCommentInputByPromptKey, mdrGeneralQuoteByPromptKey, mdrEditingCommentByPromptKey, pillCopy, cancelActiveMdrEditModal, recordSettledQuestion, pauseDraftTimersForQuestion, cancelDraftTimersForQuestion, persistPromptDraft, effectiveVoiceDockStore, syncQuestionRemovalToAttention]);

  const handleDismissQuestion = useCallback(async (question, event) => {
    stopEvent(event);
    if (!question?.id || !client) return;
    if (inFlightSubmitIdsRef.current.has(question.id)) return;
    const opChatKey = chatKey;
    inFlightSubmitIdsRef.current.add(question.id);
    setSubmittingById((prev) => ({ ...prev, [question.id]: true }));
    setErrorByQuestionId((prev) => {
      if (!(question.id in prev)) return prev;
      const next = { ...prev };
      delete next[question.id];
      return next;
    });
    let pausedDrafts = [];
    try {
      pausedDrafts = pauseDraftTimersForQuestion(question.id);
      await client.dismissQuestion(question.id);
      clearLocalDraftFallback(question.id);
      cancelDraftTimersForQuestion(question.id);
      clearApprovalReasonDraft(question.id);
      recordSettledQuestion(question.id);
      recordResolvedCardStatus(question.id, "Closed");
      setDraftsByQuestionId((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        draftsByQuestionIdRef.current = next;
        return next;
      });
      const nextQuestions = rawQuestionsRef.current.filter((item) => item?.id !== question.id);
      rawQuestionsRef.current = nextQuestions;
      setRawQuestions(nextQuestions);
      syncQuestionRemovalToAttention(question);
      const qTarget = resolveQuestionThreadTarget(question);
      publishHostQuestionSync({
        kind: "dismissed",
        questionId: question.id,
        chatKey: qTarget?.chatKey ?? chatKey,
        threadId: qTarget?.threadKey ?? threadId,
        widgetId,
        source: "native-pill",
        senderId: instanceIdRef.current,
      });
    } catch (err) {
      inFlightSubmitIdsRef.current.delete(question.id);
      if (activeChatKeyRef.current === opChatKey && discardResolvedQuestion(err, question)) return;
      for (const item of pausedDrafts) {
        persistPromptDraft(item.question, item.prompt);
      }
      if (activeChatKeyRef.current === opChatKey) {
        const msg = err instanceof Error ? err.message : "Failed to dismiss question.";
        setErrorByQuestionId((prev) => ({ ...prev, [question.id]: msg }));
      }
    } finally {
      inFlightSubmitIdsRef.current.delete(question.id);
      setSubmittingById((prev) => {
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
    }
  }, [client, chatKey, threadId, widgetId, recordSettledQuestion, pauseDraftTimersForQuestion, cancelDraftTimersForQuestion, clearApprovalReasonDraft, persistPromptDraft, syncQuestionRemovalToAttention]);

  const handleHostApprovalClick = useCallback(async (approval, decision, event) => {
    stopEvent(event);
    if (!approval?.requestId) return;
    const isDecline = decision === "decline" || decision === "deny" || decision === "cancel";
    if (!isDecline && isApprovalExpired(approval, Date.now())) {
      setApprovalError({ key: `host:${approval.requestId}`, message: "This approval request has expired." });
      return;
    }
    const key = `host:${approval.requestId}`;
    if (inFlightSubmitIdsRef.current.has(key)) return;
    const opChatKey = chatKey;
    inFlightSubmitIdsRef.current.add(key);
    setSubmittingById((prev) => ({ ...prev, [key]: true }));
    setSubmittingHostDecisionById((prev) => ({ ...prev, [key]: decision }));
    setApprovalError(null);
    try {
      const targetChatKey = approval.chatKey ?? chatKey;
      const payload = {
        owningChatKey: chatKey,
        owningScope: scope,
        targetChatKey,
        requestId: approval.requestId,
        decision,
        chatKey: targetChatKey,
      };
      if (typeof onApprovalDecision === "function") {
        await onApprovalDecision(payload);
        recordResolvedCardStatus(
          approval.requestId,
          isDecline ? "Declined" : "Approved",
          key,
        );
      } else if (typeof hostApprovalsStore?.submitApprovalDecision === "function") {
        const result = await hostApprovalsStore.submitApprovalDecision({
          owningChatKey: chatKey,
          owningScope: scope,
          targetChatKey,
          requestId: approval.requestId,
          decision,
        });
        if (result && result.ok === false && result.error && activeChatKeyRef.current === opChatKey) {
          setApprovalError({ key: `host:${approval.requestId}`, message: result.error });
        } else if (!result || result.ok !== false) {
          recordResolvedCardStatus(
            approval.requestId,
            isDecline ? "Declined" : "Approved",
            key,
          );
        }
      }
    } catch (err) {
      if (activeChatKeyRef.current === opChatKey) {
        setApprovalError({ key: `host:${approval.requestId}`, message: err instanceof Error ? err.message : "Failed to submit approval decision." });
      }
    } finally {
      inFlightSubmitIdsRef.current.delete(key);
      setSubmittingById((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setSubmittingHostDecisionById((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }, [chatKey, scope, onApprovalDecision, hostApprovalsStore]);

  const handleMomentoApprovalClick = useCallback(async (question, decision, event) => {
    stopEvent(event);
    if (!question?.id || !client) return;
    if (inFlightSubmitIdsRef.current.has(question.id)) return;
    const effectiveControls = resolveEffectiveApprovalControls(question);
    const effectiveApprovalObj = effectiveControls.length > 0
      ? { ...(question.approval ?? {}), controls: effectiveControls }
      : question.approval;
    const durationControl = getDurationControl(effectiveApprovalObj);
    const durationSpec = durationControl ? resolveDurationControlSpec(durationControl) : null;
    const selectedDurationSecs = durationSpec
      ? (durationSecsById[question.id] ?? durationSpec.requestedSecs)
      : null;
    const memoryControl = getMemoryControl(effectiveApprovalObj);
    const memorySpec = memoryControl ? resolveMemoryControlSpec(memoryControl) : null;
    const selectedMemoryBytes = memorySpec
      ? (memoryBytesById[question.id] ?? memorySpec.requestedBytes)
      : null;
    const cpuControl = getCpuControl(effectiveApprovalObj);
    const cpuSpec = cpuControl ? resolveCpuControlSpec(cpuControl) : null;
    const selectedCpuMillis = cpuSpec
      ? (cpuMillisById[question.id] ?? cpuSpec.requestedMilli)
      : null;
    const grantScopeControl = getGrantScopeControl(effectiveApprovalObj);
    const grantScopeSpec = grantScopeControl ? resolveGrantScopeControlSpec(grantScopeControl) : null;
    const storedGrantScope = grantScopeById[question.id];
    const selectedGrantScope = grantScopeSpec
      ? (storedGrantScope && grantScopeSpec.options.includes(storedGrantScope)
        ? storedGrantScope
        : grantScopeSpec.defaultScope)
      : null;
    const secretIntakeSpec = extractSecretIntakeControl(question);
    const secretCopy = getSecretIntakeCopy(uiLocale);
    const cachedSecretReceipt = pendingSecretReceipts.get(question.id) ?? secretReceiptsById[question.id] ?? null;
    const currentSecretValue = secretValuesByIdRef.current?.[question.id] ?? secretValuesById[question.id] ?? "";
    const currentSecretFileMeta = secretFileMetaByIdRef.current?.[question.id] ?? secretFileMetaById[question.id] ?? null;
    const activeDurationError = durationSpec
      ? (question.id in durationErrorById
        ? durationErrorById[question.id]
        : validateDurationValue(selectedDurationSecs, durationSpec))
      : null;
    if (decision === "approved") {
      const currentExpiry = formatExpiryCountdown(getApprovalExpiryValue(question), Date.now());
      if (currentExpiry.expired) {
        setApprovalError({ key: `momento:${question.id}`, message: "This approval request has expired. You can still decline it." });
        return;
      }
    }
    if (decision === "approved" && durationSpec && activeDurationError) {
      return;
    }
    const activeMemoryError = memorySpec && question.id in memoryErrorById
      ? memoryErrorById[question.id]
      : null;
    if (decision === "approved" && memorySpec && activeMemoryError) {
      return;
    }
    const activeCpuError = cpuSpec && question.id in cpuErrorById
      ? cpuErrorById[question.id]
      : null;
    if (decision === "approved" && cpuSpec && activeCpuError) {
      return;
    }
    if (decision === "approved" && secretIntakeSpec && !cachedSecretReceipt) {
      if (isSecretIntakeExpired(secretIntakeSpec.expires_at, Date.now())) {
        setApprovalError({ key: `momento:${question.id}`, message: secretCopy.expired });
        return;
      }
      if (!secretIntakeSpec.validUrl) {
        setApprovalError({ key: `momento:${question.id}`, message: secretCopy.invalidUrl });
        return;
      }
      if (!currentSecretValue) {
        setApprovalError({ key: `momento:${question.id}`, message: secretCopy.required });
        return;
      }
    }
    if (decision !== "approved" && secretIntakeSpec) {
      wipeSecretInputForQuestion(question.id);
    }
    if (decision === "approved" && suppressNextApproveRef.current.has(question.id)) {
      suppressNextApproveRef.current.delete(question.id);
      approvePointerDownRef.current.delete(question.id);
      return;
    }
    const opChatKey = chatKey;
    inFlightSubmitIdsRef.current.add(question.id);
    setSubmittingById((prev) => ({ ...prev, [question.id]: true }));
    setApprovalError(null);
    try {
      cancelApprovalReasonDraftTimer(question.id);
      const reason = approvalReasonsByIdRef.current[question.id] ?? approvalReasonsById[question.id] ?? readLocalApprovalReasonDraft(question.id)?.reason ?? "";
      const grantedOverrides = {};
      if (decision === "approved") {
        if (selectedDurationSecs != null) grantedOverrides.duration_seconds = selectedDurationSecs;
        if (selectedMemoryBytes != null) {
          grantedOverrides.memory_bytes = memorySpec
            ? snapResourceValueToServerRule(selectedMemoryBytes, {
              min: memorySpec.minBytes,
              max: memorySpec.maxBytes,
              step: memorySpec.stepBytes,
              requested: memorySpec.requestedBytes,
              stops: memorySpec.stops,
              hasOptions: memorySpec.hasOptions,
            })
            : selectedMemoryBytes;
        }
        if (selectedCpuMillis != null) {
          grantedOverrides.cpu_millis = cpuSpec
            ? snapResourceValueToServerRule(selectedCpuMillis, {
              min: cpuSpec.minMilli,
              max: cpuSpec.maxMilli,
              step: cpuSpec.stepMilli,
              requested: cpuSpec.requestedMilli,
              stops: cpuSpec.stops,
              hasOptions: cpuSpec.hasOptions,
            })
            : selectedCpuMillis;
        }
        if (selectedGrantScope != null) grantedOverrides.grant_scope = selectedGrantScope;
        if (secretIntakeSpec) {
          let receiptId = cachedSecretReceipt;
          if (!receiptId) {
            try {
              receiptId = await submitSecretToIntake({
                submitUrl: secretIntakeSpec.submit_url,
                format: secretIntakeSpec.format,
                value: currentSecretValue,
                filename: currentSecretFileMeta?.name ?? "secret",
              });
            } catch (intakeErr) {
              if (intakeErr?.code === "invalid_receipt") {
                wipeSecretInputForQuestion(question.id);
                throw new Error(secretCopy.invalidReceipt);
              }
              if (intakeErr?.code === "submit_failed") {
                throw new Error(secretCopy.submitFailed(intakeErr.status ?? 0));
              }
              if (intakeErr?.code === "file_too_large") {
                throw new Error(secretCopy.fileTooLarge);
              }
              if (intakeErr?.code === "invalid_url") {
                throw new Error(secretCopy.invalidUrl);
              }
              throw new Error(secretCopy.networkError);
            }
            wipeSecretInputForQuestion(question.id);
            pendingSecretReceipts.set(question.id, receiptId);
            setSecretReceiptsById((prev) => ({ ...prev, [question.id]: receiptId }));
          }
          grantedOverrides.secret_receipt_id = receiptId;
        }
      }
      const body = buildApprovalAnswerBody(question, {
        decision,
        reason,
        ...(Object.keys(grantedOverrides).length > 0 ? { grantedOverrides } : {}),
      });
      await client.answerQuestion(question.id, body);
      recordSettledQuestion(question.id);
      recordResolvedCardStatus(
        question.id,
        decision === "approved" ? "Approved" : "Declined",
        `momento:${question.id}`,
      );
      const nextQuestions = rawQuestionsRef.current.filter((item) => item?.id !== question.id);
      rawQuestionsRef.current = nextQuestions;
      setRawQuestions(nextQuestions);
      syncQuestionRemovalToAttention(question);
      const qTarget = resolveQuestionThreadTarget(question);
      publishHostQuestionSync({
        kind: "answered",
        decision,
        questionId: question.id,
        chatKey: qTarget?.chatKey ?? chatKey,
        threadId: qTarget?.threadKey ?? threadId,
        widgetId,
        source: "native-pill",
        senderId: instanceIdRef.current,
      });
      clearApprovalReasonDraft(question.id);
      setDurationSecsById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setDurationInputById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setDurationErrorById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setMemoryBytesById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setCpuMillisById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setGrantScopeById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setMemoryInputById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setMemoryErrorById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setCpuInputById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      setCpuErrorById((prev) => {
        if (!(question.id in prev)) return prev;
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
      if (secretIntakeSpec) {
        pendingSecretReceipts.delete(question.id);
        setSecretReceiptsById((prev) => {
          if (!(question.id in prev)) return prev;
          const next = { ...prev };
          delete next[question.id];
          return next;
        });
        wipeSecretInputForQuestion(question.id);
      }
      suppressNextApproveRef.current.delete(question.id);
      approvePointerDownRef.current.delete(question.id);
    } catch (err) {
      if (activeChatKeyRef.current === opChatKey) {
        if (discardResolvedQuestion(err, question)) return;
        setApprovalError({ key: `momento:${question.id}`, message: err instanceof Error ? err.message : "Failed to submit approval." });
      }
    } finally {
      inFlightSubmitIdsRef.current.delete(question.id);
      setSubmittingById((prev) => {
        const next = { ...prev };
        delete next[question.id];
        return next;
      });
    }
  }, [client, chatKey, threadId, widgetId, approvalReasonsById, durationSecsById, durationErrorById, memoryBytesById, memoryErrorById, cpuMillisById, cpuErrorById, grantScopeById, secretValuesById, secretFileMetaById, secretReceiptsById, uiLocale, wipeSecretInputForQuestion, recordSettledQuestion, syncQuestionRemovalToAttention, cancelApprovalReasonDraftTimer, clearApprovalReasonDraft]);

  useEffect(() => {
    setUiLocale(readPersistedUiLocale());
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return undefined;
    const handleStorage = (event) => {
      if (!event || event.key === null || event.key === STORAGE_KEY_UI_LOCALE) {
        setUiLocale(readPersistedUiLocale());
      }
    };
    const handleLocaleChange = (event) => {
      const detailLocale = event?.detail?.locale;
      setUiLocale(typeof detailLocale === "string" && detailLocale.trim()
        ? resolveGrantScopeLocale(detailLocale)
        : readPersistedUiLocale());
    };
    window.addEventListener("storage", handleStorage);
    window.addEventListener(UI_LOCALE_CHANGE_EVENT, handleLocaleChange);
    return () => {
      window.removeEventListener?.("storage", handleStorage);
      window.removeEventListener?.(UI_LOCALE_CHANGE_EVENT, handleLocaleChange);
    };
  }, []);

  const handleRetryLoad = useCallback(async (event) => {
    stopEvent(event);
    if (retrying || !client) return;
    const gen = ++retryGenRef.current;
    setRetrying(true);
    client.resetAuthBackoff?.();
    try {
      await refreshData(undefined, { skipSilentRetry: true });
    } finally {
      if (retryGenRef.current === gen) {
        setRetrying(false);
      }
    }
  }, [retrying, client, refreshData]);

  const handleContainerKeyDown = useCallback((event) => {
    event?.stopPropagation?.();
    const key = event?.key;
    if (event?.isComposing || event?.nativeEvent?.isComposing || event?.keyCode === 229) return;
    if (event?.target?.hasAttribute?.("data-t3-pill-tab") && ["ArrowRight", "ArrowLeft", "Home", "End"].includes(key)) {
      event.preventDefault();
      const tabs = [...shellRef.current.querySelectorAll("[data-t3-pill-tab]")];
      const index = tabs.indexOf(event.target);
      const target = key === "Home" ? 0 : key === "End" ? tabs.length - 1
        : (index + (key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      const next = tabs[target];
      if (next && next !== event.target) {
        next.focus({ preventScroll: true });
        if (effectiveExpanded) handleSelectTab(next.dataset.t3PillTab, event);
      }
      return;
    }
    if (lightbox) {
      if (event?.isComposing || event?.keyCode === 229) return;
      if (key === "Escape") {
        event?.preventDefault?.();
        setLightbox(null);
        return;
      }
      if (key === "ArrowLeft" || key === "ArrowRight") {
        if (Array.isArray(lightbox.items) && lightbox.items.length > 1) {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          const delta = key === "ArrowLeft" ? -1 : 1;
          setLightbox((prev) => {
            if (!prev || !Array.isArray(prev.items) || prev.items.length <= 1) return prev;
            const len = prev.items.length;
            const cur = typeof prev.index === "number" ? prev.index : 0;
            const nextIdx = (cur + delta + len) % len;
            const nextItem = prev.items[nextIdx];
            return { ...prev, ...nextItem, index: nextIdx, items: prev.items };
          });
        }
        return;
      }
      if (key === "Tab") {
        event?.preventDefault?.();
        const dotEls = lightboxDialogRef.current?.querySelectorAll
          ? [...lightboxDialogRef.current.querySelectorAll(".mo-preview-lightbox-dot")]
          : [];
        const focusables = [
          lightboxPrevBtnRef.current,
          ...dotEls,
          lightboxNextBtnRef.current,
          lightboxZoomOutBtnRef.current,
          lightboxZoomResetBtnRef.current,
          lightboxZoomInBtnRef.current,
          lightboxCloseBtnRef.current,
        ].filter((el) => el && typeof el.focus === "function" && !el.disabled);
        if (focusables.length <= 1) {
          lightboxCloseBtnRef.current?.focus?.();
          return;
        }
        const active = globalThis?.document?.activeElement ?? null;
        const curIdx = focusables.indexOf(active);
        const dir = event?.shiftKey ? -1 : 1;
        const nextIdx = curIdx >= 0
          ? (curIdx + dir + focusables.length) % focusables.length
          : 0;
        focusables[nextIdx]?.focus?.();
        return;
      }
      const hasZoomModifier = Boolean(event?.ctrlKey || event?.metaKey || event?.altKey);
      if (key === "+" || key === "=") {
        if (lightbox.kind !== "html" && !hasZoomModifier) {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          stepLightboxZoom(1);
        }
        return;
      }
      if (key === "-" || key === "_") {
        if (lightbox.kind !== "html" && !hasZoomModifier) {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          stepLightboxZoom(-1);
        }
        return;
      }
      if (key === "0") {
        if (lightbox.kind !== "html" && !hasZoomModifier) {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          resetLightboxZoom();
        }
        return;
      }
      if (key === " " || key === "Spacebar" || key === "Enter") {
        const activeBtn = event?.target;
        const isDot = activeBtn?.classList?.contains?.("mo-preview-lightbox-dot")
          || activeBtn?.getAttribute?.("role") === "tab";
        const isAllowed = activeBtn === lightboxCloseBtnRef.current
          || activeBtn === lightboxPrevBtnRef.current
          || activeBtn === lightboxNextBtnRef.current
          || activeBtn === lightboxZoomOutBtnRef.current
          || activeBtn === lightboxZoomResetBtnRef.current
          || activeBtn === lightboxZoomInBtnRef.current
          || isDot;
        if (!isAllowed) {
          event?.preventDefault?.();
        }
        return;
      }
    }
    if (key === "Escape") {
      if (isMdrEditModalOpen) {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        cancelActiveMdrEditModal(activeMdrEditKey);
        return;
      }
      if (inboxProjectPopoverOpen) {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        setInboxProjectPopoverOpen(false);
        inboxProjectBtnRef.current?.focus?.({ preventScroll: true });
        return;
      }
      if (effectiveExpanded) {
        event?.preventDefault?.();
        lockPreCloseHeight();
        setExpanded(false);
      }
    }
  }, [lightbox, isMdrEditModalOpen, activeMdrEditKey, cancelActiveMdrEditModal, inboxProjectPopoverOpen, effectiveExpanded, handleSelectTab, lockPreCloseHeight]);

  const handleContainerStopPropagation = useCallback((event) => {
    event?.stopPropagation?.();
  }, []);

  const isPopupSheetViewForHook = Boolean(
    isVisible
    && effectiveExpanded
    && (
      effectiveTab === "input"
      || effectiveTab === "ready_for_test"
      || effectiveTab === "approval"
      || effectiveTab === "adr"
    ),
  );
  useLayoutEffectHook(() => {
    if (!isPopupSheetViewForHook) return undefined;
    let resizeObserver = null;
    const observedTargets = new Set();
    const syncResizeTargets = (shellEl, barEl) => {
      if (!resizeObserver) return;
      const targets = collectPopupResizeTargets({
        shellEl,
        barEl,
        documentObj: typeof document !== "undefined" ? document : null,
      });
      for (const target of targets) {
        if (target && !observedTargets.has(target)) {
          observedTargets.add(target);
          resizeObserver.observe(target);
        }
      }
    };
    const updateAvailableHeight = () => {
      if (!isPopupListViewRef.current) return;
      const shellEl = shellRef.current;
      const barEl = shellEl?.querySelector?.(".ast-tabs-wrap") ?? null;
      const measured = measureAvailablePopupPanelHeightPx({ shellEl, barEl });
      const sheetChrome = measurePopupSheetChromeHeightPx({ shellEl });
      setAvailablePopupPanelHeightPx((prev) => (prev === measured ? prev : measured));
      setPopupSheetChromeHeightPx((prev) => (prev === sheetChrome ? prev : sheetChrome));
      syncResizeTargets(shellEl, barEl);
    };
    if (typeof ResizeObserver === "function") {
      resizeObserver = new ResizeObserver(updateAvailableHeight);
    }
    updateAvailableHeight();
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("resize", updateAvailableHeight);
    }
    return () => {
      resizeObserver?.disconnect();
      if (typeof window !== "undefined") {
        window.removeEventListener?.("resize", updateAvailableHeight);
      }
    };
  }, [isPopupSheetViewForHook, effectiveTab, expandedInputId, expandedApprovalKey]);

  if (!isVisible) {
    return null;
  }

  const selectedInputQuestion = expandedInputId
    ? (regularQuestions.find((q) => q?.id === expandedInputId) ?? null)
    : null;

  let selectedApprovalEntry = null;
  if (expandedApprovalKey) {
    const matchedHost = enrichedHostApprovals.find((item) => `host:${item.requestId}` === expandedApprovalKey) ?? null;
    if (matchedHost) {
      selectedApprovalEntry = { kind: "host", key: expandedApprovalKey, item: matchedHost };
    } else {
      const matchedMomento = momentoApprovals.find((q) => `momento:${q.id}` === expandedApprovalKey) ?? null;
      if (matchedMomento) {
        selectedApprovalEntry = { kind: "momento", key: expandedApprovalKey, question: matchedMomento };
      }
    }
  }

  const isWideTab = ((effectiveTab === "input" || effectiveTab === "ready_for_test") && selectedInputQuestion !== null)
    || (effectiveTab === "approval" && selectedApprovalEntry !== null)
    || (effectiveTab === "adr" && hasOpenAdrDetail);
  const selectedInputActivePrompt = (() => {
    if (!selectedInputQuestion) return null;
    const prompts = groupReadyForTestPrompts(selectedInputQuestion);
    if (prompts.length === 0) return null;
    const rawStep = stepIndexByQuestionId[selectedInputQuestion.id] ?? 0;
    const stepIndex = Math.max(0, Math.min(prompts.length - 1, rawStep));
    return prompts[stepIndex] ?? null;
  })();
  const isPreviewWideTab = Boolean(
    (effectiveTab === "input" || effectiveTab === "ready_for_test")
    && selectedInputActivePrompt
    && resolvePromptOptionLayout(selectedInputActivePrompt, momentoOrigin) === "grid",
  );
  const holdOpen = isCollapsing || (
    !effectiveExpanded
    && prevExpandedRef.current === true
    && Boolean(shellRef.current)
    && !skipNextTransitionRef.current
    && !prefersReducedMotion()
  );
  const visuallyClosed = !effectiveExpanded && !holdOpen;
  const renderTab = effectiveExpanded ? effectiveTab : (holdOpen ? lastOpenTabRef.current : null);
  const renderIsWide = !effectiveExpanded && holdOpen ? lastOpenIsWideRef.current : isWideTab;
  const isWorkingList = !visuallyClosed && renderTab === "own" && !selectedTask;
  const isPopupListView = !visuallyClosed && (
    ((renderTab === "input" || renderTab === "ready_for_test") && !selectedInputQuestion)
    || (renderTab === "approval" && !selectedApprovalEntry)
    || (renderTab === "adr" && !hasOpenAdrDetail)
  );
  const isPopupBoundedSheet = !visuallyClosed && (
    renderTab === "input"
    || renderTab === "ready_for_test"
    || renderTab === "approval"
    || renderTab === "adr"
  );
  isPopupListViewRef.current = isPopupBoundedSheet;
  const isShortPane = isPopupBoundedSheet
    && shouldUseShortPaneScroll(availablePopupPanelHeightPx, popupSheetChromeHeightPx);
  const popupListCssVars = isPopupListView
    ? buildPopupHeightCssVars(popupVisibleItemsConfig, availablePopupPanelHeightPx)
    : (isPopupBoundedSheet ? buildAvailableHeightCssVars(availablePopupPanelHeightPx) : undefined);
  if (effectiveExpanded) {
    lastOpenTabRef.current = effectiveTab;
    lastOpenIsWideRef.current = isWideTab;
  }

  // NEVER fall back to another thread's task (activeTasks[0]) for current-thread Running state.
  const ownTask = isCurrentThreadActive ? currentThreadActiveTask : null;
  const ownActivitySource = mergeActivitySources(currentThreadActivity, ownTask);
  const primaryTask = isCurrentThreadActive ? currentThreadActiveTask : (activeTasks[0] ?? null);
  const identityKey = chatKey ?? threadId ?? null;
  const rawOwnProvider = [
    context.provider,
    context.threadProvider,
    ownTask?.provider,
    currentThreadActivity?.provider,
  ].find((value) => typeof value === "string" && value.trim())?.trim() ?? null;
  const rawOwnModel = [
    context.model,
    context.threadModel,
    ownTask?.model,
    currentThreadActivity?.model,
  ].find((value) => typeof value === "string" && value.trim())?.trim() ?? null;
  const prevIdentity = lastKnownThreadIdentityRef.current;
  const sameThreadIdentity = identityKey !== null && prevIdentity.key === identityKey;
  const resolvedOwnProvider = rawOwnProvider ?? (sameThreadIdentity ? prevIdentity.provider : null);
  const resolvedOwnModel = rawOwnModel ?? (sameThreadIdentity ? prevIdentity.model : null);
  if (identityKey !== null) {
    lastKnownThreadIdentityRef.current = {
      key: identityKey,
      provider: resolvedOwnProvider,
      model: resolvedOwnModel,
    };
  }
  const activeRingProvider = isCurrentThreadActive ? (resolvedOwnProvider ?? primaryTask?.provider ?? null) : (primaryTask?.provider ?? null);
  const activeRingModel = isCurrentThreadActive ? (resolvedOwnModel ?? primaryTask?.model ?? null) : (primaryTask?.model ?? null);
  const primaryDurationMs = ownTask ? computeTaskDurationMs(ownTask, effectiveNowMs) : null;
  const primaryDurationTicking = primaryDurationMs !== null
    && computeTaskDurationMs(ownTask, effectiveNowMs + 1000) !== primaryDurationMs;
  const primaryElapsed = primaryDurationMs !== null ? formatElapsedDurationMs(primaryDurationMs) : null;
  const ownLabel = resolveOwnActivityLabel(currentThreadActivity, ownTask);
  const primaryProjectKey = (scope === "inbox" || scope === "all")
    ? (feedState.project ?? null)
    : (feedState.project ?? primaryTask?.project ?? primaryTask?.project_key ?? projectKey ?? null);
  const headAgentLabel = resolveAgentDisplayLabel(
    activeRingModel,
    primaryTask?.runtimeLabel,
    primaryTask?.leasePrincipal,
    activeRingProvider,
    primaryProjectKey,
  ) ?? "Running";

  const panelAriaLabel = renderTab === "own"
    ? pillCopy.panelActiveAgent
    : renderTab === "waiting"
      ? pillCopy.panelWaitingAgents
      : renderTab === "approval"
        ? pillCopy.panelApprovals
        : renderTab === "ready_for_test"
          ? pillCopy.readyForTestLabel
          : pillCopy.panelNeedsYou;

  const pausedReason = typeof effectiveLoadError === "string" && effectiveLoadError.trim()
    ? effectiveLoadError.trim()
    : "Momento sync is unavailable.";
  const tooltipId = `t3-np-paused-tooltip-${widgetId}`;
  const pausedControl = syncPaused
    ? jsx("div", {
      className: "t3-np-paused-control",
      role: "status",
      "data-t3-pill-load-error": "true",
      children: jsx("button", {
        ref: pausedButtonRef,
        type: "button",
        className: "t3-np-paused-button",
        "aria-busy": retrying,
        "data-t3-pill-load-error": "true",
        "data-t3-pill-paused": "true",
        "data-t3-pill-retry": "true",
        disabled: retrying,
        "aria-label": retrying ? "Retrying Momento sync" : "Retry Momento sync",
        "aria-describedby": tooltipId,
        onClick: handleRetryLoad,
        children: renderPausedIcon(jsx, "paused"),
      }, "button"),
    }, "paused-control")
    : null;

  const renderInboxProjectsPopover = () => {
    if (!isInboxPill || !inboxProjectPopoverOpen) return null;
    const selectedCount = inboxSelectedProjects.length;
    const clearLabel = selectedCount > 0
      ? inboxFilterStrings.clearButtonCount(selectedCount)
      : inboxFilterStrings.clearButton;
    const activeLocaleCode = resolveInboxFilterLocale(inboxFilterLocale);
    const popoverNode = jsx("div", {
      ref: inboxProjectPopoverRef,
      className: "t3-np-proj-popover",
      role: "dialog",
      "aria-label": inboxFilterStrings.popoverTitle,
      "data-t3-pill-project-filter-popover": "true",
      style: inboxProjectPopoverStyle ?? undefined,
      onClick: (event) => event?.stopPropagation?.(),
      onPointerDown: (event) => event?.stopPropagation?.(),
      onMouseDown: (event) => event?.stopPropagation?.(),
      onKeyDown: (event) => {
        if (event?.key === "Escape") {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          setInboxProjectPopoverOpen(false);
          inboxProjectBtnRef.current?.focus?.({ preventScroll: true });
        }
      },
      children: [
        jsx("div", {
          className: "t3-np-proj-pop-head",
          children: [
            jsx("span", { className: "t3-np-proj-pop-title", children: inboxFilterStrings.popoverTitle }, "ptitle"),
            jsx("div", {
              className: "t3-np-proj-pop-actions",
              children: [
                jsx("select", {
                  className: "t3-np-proj-lang-select",
                  "data-t3-pill-project-filter-lang": "true",
                  "aria-label": inboxFilterStrings.languageSelectAria,
                  value: activeLocaleCode,
                  onClick: (event) => event?.stopPropagation?.(),
                  onChange: (event) => handleSelectInboxFilterLocale(event?.target?.value, event),
                  children: INBOX_FILTER_LOCALE_OPTIONS.map((opt) => jsx("option", {
                    value: opt.code,
                    children: `${opt.flag} ${opt.nativeLabel}`,
                  }, opt.code)),
                }, "lang"),
                jsx("button", {
                  type: "button",
                  className: "t3-np-proj-clear-btn",
                  "data-t3-pill-project-filter-clear": "true",
                  disabled: selectedCount === 0,
                  onClick: handleClearInboxProjects,
                  children: clearLabel,
                }, "clear"),
              ],
            }, "pactions"),
          ],
        }, "phead"),
        jsx("input", {
          ref: inboxProjectSearchInputRef,
          type: "search",
          className: "t3-np-proj-search",
          "data-t3-pill-project-filter-search": "true",
          placeholder: inboxFilterStrings.searchPlaceholder,
          "aria-label": inboxFilterStrings.searchAriaLabel,
          value: inboxProjectSearchQuery,
          onInput: (event) => setInboxProjectSearchQuery(event?.target?.value ?? ""),
          onChange: (event) => setInboxProjectSearchQuery(event?.target?.value ?? ""),
          onKeyDown: (event) => {
            if (event?.key === "Escape") {
              event?.preventDefault?.();
              event?.stopPropagation?.();
              setInboxProjectPopoverOpen(false);
              inboxProjectBtnRef.current?.focus?.({ preventScroll: true });
            }
          },
        }, "psearch"),
        jsx("div", {
          className: "t3-np-proj-list",
          "data-t3-pill-project-filter-list": "true",
          children: filteredInboxProjectCatalog.length === 0
            ? jsx("div", {
              className: "t3-np-proj-empty",
              children: inboxProjectCatalog.length === 0
                ? inboxFilterStrings.noProjects
                : inboxFilterStrings.noMatches,
            }, "empty")
            : filteredInboxProjectCatalog.map((entry) => jsx("label", {
              className: `t3-np-proj-row${entry.selected ? " is-selected" : ""}`,
              "data-t3-pill-project-filter-option": entry.canonicalKey,
              title: entry.displayKey,
              onClick: (event) => event?.stopPropagation?.(),
              children: [
                jsx("input", {
                  type: "checkbox",
                  className: "t3-np-proj-check",
                  checked: entry.selected,
                  "data-t3-pill-project-filter-checkbox": entry.canonicalKey,
                  onChange: (event) => handleToggleInboxProject(entry.canonicalKey, event),
                }, "chk"),
                renderProjectIcon(jsx, {
                  projectKey: entry.displayKey,
                  iconUrl: entry.iconUrl,
                  allowedIconOrigins,
                  onIconError: handleProjectIconError,
                }, "ico"),
                jsx("span", { className: "t3-np-proj-label", children: entry.displayKey }, "lbl"),
                jsx("span", { className: "t3-np-proj-count", children: String(entry.count) }, "cnt"),
              ],
            }, entry.canonicalKey)),
        }, "plist"),
      ],
    }, "inbox-proj-popover");
    return popoverNode;
  };

  const renderInboxProjectsHeader = (titleText, visibleCount, iconNode = null) => {
    if (!isInboxPill) return null;
    const selectedCount = inboxSelectedProjects.length;
    const toggleLabel = selectedCount > 0
      ? inboxFilterStrings.projectsButtonCount(selectedCount)
      : inboxFilterStrings.projectsButton;
    return jsx("div", {
      className: "ast-head t3-np-inbox-filter-head",
      "data-t3-pill-inbox-filter-head": "true",
      children: [
        jsx("span", {
          className: "ast-head-title t3-np-inbox-filter-title",
          children: [
            ...(iconNode ? [iconNode] : []),
            `${titleText} (${visibleCount})`,
          ],
        }, "title"),
        jsx("div", {
          className: "t3-np-proj-btn-wrap",
          children: [
            jsx("button", {
              ref: inboxProjectBtnRef,
              type: "button",
              className: `t3-np-proj-btn${selectedCount > 0 ? " is-active" : ""}${inboxProjectPopoverOpen ? " is-open" : ""}`,
              "data-t3-pill-project-filter-toggle": "true",
              "aria-expanded": inboxProjectPopoverOpen ? "true" : "false",
              "aria-haspopup": "dialog",
              onClick: (event) => {
                stopEvent(event);
                setInboxProjectPopoverOpen((prev) => !prev);
              },
              children: [
                jsx("span", { className: "t3-np-proj-btn-label", children: toggleLabel }, "lbl"),
                jsx("span", { className: "t3-np-proj-btn-caret", "aria-hidden": "true", children: inboxProjectPopoverOpen ? "▴" : "▾" }, "caret"),
              ],
            }, "toggle"),
          ],
        }, "btn-wrap"),
      ],
    }, "inbox-filter-head");
  };

  /* ---- Render Expanded Panel Content ---- */
  let panelChildren = null;
  let mdrEditModalEl = null;
  if (!visuallyClosed) {
    const taskRowProps = (issue) => ({
      type: "button",
      "data-t3-pill-task-row": issue.id,
      onClick: (event) => {
        stopEvent(event);
        setTaskSelection({ tab: renderTab, id: issue.id });
      },
    });
    if (selectedTask) {
      const project = selectedTask.project_key ?? selectedTask.project ?? projectKey;
      const taskTitle = selectedTask.title || selectedTask.id;
      panelChildren = [
        jsx("div", {
          className: "ast-qmeta-row",
          children: [
            jsx("button", {
              type: "button",
              className: "ast-qmeta-back",
              "data-t3-pill-back-list": "true",
              onClick: (event) => { stopEvent(event); setTaskSelection(null); },
              children: [renderBackChevIcon(jsx, "bc"), pillCopy.all(taskRows.length)],
            }, "back"),
            renderRowIconLinks(jsx, {
              momentoHref: !selectedTask.hostWork && project && !String(selectedTask.id).startsWith("worker-")
                ? buildCanonicalIssueUrl(momentoOrigin, project, selectedTask.id) : null,
              momentoLabel: `Open ${selectedTask.id} in Momento`,
              threadTarget: selectedTask.hostWork ? selectedTask.hostWork.target : resolveIssueThreadTarget(selectedTask, context),
              t3Label: "Open thread in T3",
              onOpenThread: handleOpenThread,
            }, "links"),
          ],
        }, "task-nav"),
        jsx("div", {
          className: "ast-list",
          "data-t3-pill-task-detail": selectedTask.id,
          children: [
            jsx("strong", { children: taskTitle }, "title"),
            jsx("span", { children: selectedTask.hostWork?.meta ?? [project, selectedTask.ref ?? selectedTask.id, selectedTask.status?.replaceAll("_", " ")].filter(Boolean).join(" · ") }, "meta"),
            ...(selectedTask.description ? [jsx("p", { children: selectedTask.description }, "description")] : []),
          ],
        }, "task"),
      ];
    } else if (renderTab === "ready_for_test" || renderTab === "input") {
      const isRftTab = renderTab === "ready_for_test";
      const tabQuestions = isRftTab ? visibleReadyForTestQuestions : visibleNonRftQuestions;
      const tabHeaderTitle = isInboxPill
        ? (isRftTab ? inboxFilterStrings.readyForTestLabel : inboxFilterStrings.questionsLabel)
        : (isRftTab ? pillCopy.readyForTestLabel : pillCopy.tabQuestions);
      const tabHeaderIcon = isRftTab
        ? renderReadyForTestIcon(jsx, "rft-head-ico")
        : renderQuestionIcon(jsx, "q-head-ico");
      const tabSelectedQuestion = selectedInputQuestion && (
        isRftTab ? isReadyForTestQuestion(selectedInputQuestion) : !isReadyForTestQuestion(selectedInputQuestion)
      )
        ? selectedInputQuestion
        : null;
      const renderTabHeader = (count) => (
        isInboxPill
          ? renderInboxProjectsHeader(tabHeaderTitle, count, tabHeaderIcon)
          : jsx("div", {
            className: "ast-head t3-np-tab-head",
            "data-t3-pill-tab-head": renderTab,
            children: [
              jsx("span", {
                className: "ast-head-title",
                children: [
                  ...(tabHeaderIcon ? [tabHeaderIcon] : []),
                  `${tabHeaderTitle} (${count})`,
                ],
              }, "title"),
            ],
          }, `tab-head-${renderTab}`)
      );
      if (!tabSelectedQuestion && tabQuestions.length === 0) {
        panelChildren = [
          renderTabHeader(0),
          jsx("div", {
            className: "ast-empty",
            "data-t3-pill-empty-state": renderTab,
            children: [
              jsx("span", {
                className: "ast-empty-text",
                children: hasActiveInboxProjectFilter
                  ? (isRftTab ? inboxFilterStrings.emptyReadyForTestFiltered : inboxFilterStrings.emptyQuestionsFiltered)
                  : (isRftTab
                    ? inboxFilterStrings.emptyReadyForTest
                    : (isInboxPill ? inboxFilterStrings.emptyQuestions : pillCopy.noOpenQuestions)),
              }, "empty-text"),
              ...(hasActiveInboxProjectFilter
                ? [jsx("button", {
                  type: "button",
                  className: "t3-np-clear-filter-btn",
                  "data-t3-pill-clear-project-filter": "true",
                  onClick: (event) => {
                    stopEvent(event);
                    handleClearInboxProjects(event);
                  },
                  children: inboxFilterStrings.clearProjectFilterButton,
                }, "clear-filter")]
                : []),
            ],
          }, isRftTab ? "rft-empty" : "q-empty"),
        ];
      } else if (!tabSelectedQuestion) {
        /* COMPACT QUESTION LIST FIRST (1:1 Momento /embed/pinned-feed parity) */
        panelChildren = [
          renderTabHeader(tabQuestions.length),
          jsx("div", {
            className: "ast-list",
            "data-t3-pill-questions-list": "true",
            ...(isRftTab ? { "data-t3-pill-rft-list": "true" } : {}),
            children: tabQuestions.map((question) => {
              const qPrompts = groupReadyForTestPrompts(question);
              const isRft = isReadyForTestQuestion(question);
              const promptCount = Math.max(1, qPrompts.length);
              const threadTarget = resolveQuestionThreadTarget(question);
              const threadLabel = resolveQuestionThreadLabel(question, contextRef.current?.threadTitles ?? EMPTY_CONTEXT);
              const qProject = question.project ?? projectKey ?? null;
              const qMomentoHref = buildCanonicalQuestionUrl(momentoOrigin, question.id);
              const askedTime = formatQuestionAskedTime(question.created_at, effectiveNowMs);
              const qRowId = `question:${question.id}`;
              const qRevision = resolveAttentionRevision("question", question);
              const isUnread = attentionSeen[qRowId] !== qRevision;
              const openDetail = (event) => {
                stopEvent(event);
                markAttentionSeen(qRowId, qRevision);
                lockedOpenTabRef.current = renderTab;
                setActiveTab(renderTab);
                setExpandedInputId(question.id);
              };
              return jsx("div", {
                className: `ast-row${isRft ? " is-rft" : ""}${isUnread ? " is-unread" : " is-read"}`,
                role: "button",
                tabIndex: 0,
                "data-qa-open": question.id,
                "data-t3-pill-question-row": question.id,
                "data-t3-pill-question-id": question.id,
                ...(isRft ? { "data-t3-pill-rft": "true" } : {}),
                ...(isUnread ? { "data-t3-pill-row-unread": "true" } : {}),
                onClick: openDetail,
                onKeyDown: (event) => {
                  if (event?.key === "Enter" || event?.key === " ") {
                    openDetail(event);
                  }
                },
                children: [
                  renderUnreadDotSlot(jsx, isUnread, renderTab, "seen-dot"),
                  jsx("span", {
                    className: "ast-row-main",
                    children: [
                      jsx("b", {
                        title: question.title || pillCopy.questionFallback,
                        children: question.title || pillCopy.questionFallback,
                      }, "b"),
                      renderMetaProjectLine(jsx, {
                        projectKey: qProject,
                        iconUrl: resolveProjectIconUrl(qProject),
                        allowedIconOrigins,
                        onIconError: handleProjectIconError,
                        threadTitle: threadLabel,
                        extraMeta: question.issue_id || null,
                      }, "meta"),
                    ],
                  }, "main"),
                  jsx("span", {
                    className: "ast-row-meta",
                    children: [
                      ...(askedTime
                        ? [jsx("time", {
                          className: "ast-question-asked-time",
                          dateTime: askedTime.iso,
                          title: askedTime.title,
                          "data-t3-live-clock": "asked",
                          "data-t3-live-at": String(question.created_at),
                          children: askedTime.label,
                        }, "asked")]
                        : []),
                      isRft
                        ? (promptCount === 1 ? pillCopy.readyForTestLabel : pillCopy.testsCount(promptCount))
                        : pillCopy.questionCount(promptCount),
                    ],
                  }, "cnt"),
                ],
              }, question.id);
            }),
          }, "q-compact-list"),
        ];
      } else {
        /* SINGLE QUESTION DETAIL VIEW (1:1 Momento parity with < All (N), Right panel, Markdown, multi-line composer) */
        const question = tabSelectedQuestion;
        const isRft = isReadyForTestQuestion(question);
        const qDrafts = getDraftForQuestion(question);
        const qPrompts = groupReadyForTestPrompts(question);
        const rawStep = stepIndexByQuestionId[question.id] ?? 0;
        const stepIndex = qPrompts.length > 0 ? Math.max(0, Math.min(qPrompts.length - 1, rawStep)) : 0;
        const activePrompt = qPrompts[stepIndex] ?? null;
        const isLastStep = qPrompts.length <= 1 || stepIndex >= qPrompts.length - 1;
        const promptDraft = activePrompt ? (qDrafts[activePrompt.id] ?? { selectedOptionIds: [], freeText: "" }) : { selectedOptionIds: [], freeText: "" };
        const options = Array.isArray(activePrompt?.options) ? activePrompt.options : EMPTY_LIST;
        const allowFreeText = activePrompt ? activePrompt.allow_free_text !== false : false;
        const showNoteComposer = Boolean(activePrompt && (allowFreeText || options.length > 0));
        const hydrationFailed = Boolean(!activePrompt && hydrationFailedById[question.id]);
        const isHydratingQuestion = Boolean(
          !activePrompt
          && (
            hydratingQuestionIds[question.id]
            || (
              activeQuestionNeedsHydration
              && !hydrationFailed
              && !hydratingQuestionAttemptedRef.current.has(question.id)
            )
          ),
        );
        const promptLayout = resolvePromptOptionLayout(activePrompt, momentoOrigin);
        const isSubmitting = Boolean(submittingById[question.id]);
        const voiceBusy = Boolean(voicePendingId?.startsWith(`native-question:${question.id}:`));
        const failedUpload = attachmentsByQuestionId[question.id]?.some((a) => a.status === "error" || (a.status === "ready" && !a.attachmentId));
        const qError = failedUpload ? "Retry or remove failed attachments before submitting."
          : errorByQuestionId[question.id] ?? draftErrorByQuestionId[question.id] ?? null;
        const threadTarget = resolveQuestionThreadTarget(question);
        const threadLabel = resolveQuestionThreadLabel(question, context.threadTitles ?? EMPTY_CONTEXT);
        const qProject = question.project ?? projectKey ?? null;
        const qMomentoHref = buildCanonicalQuestionUrl(momentoOrigin, question.id);
        const askedTime = formatQuestionAskedTime(question.created_at, effectiveNowMs);
        const effectiveQDrafts = { ...qDrafts };
        let hasOverLimitMarkdownCommentAny = false;
        let hasOverLimitMarkdownCommentCurrent = false;
        for (const p of qPrompts) {
          if (!promptHasMarkdownReview(p) || p.markdown_review.allow_comments === false) continue;
          const mdrKey = `${question.id}:${p.id}`;
          const pendingSel = mdrPendingByPromptKey[mdrKey] ?? null;
          const pendingText = String(mdrCommentInputByPromptKey[mdrKey] ?? "").trim();
          const editingItem = mdrEditingCommentByPromptKey[mdrKey] ?? null;
          const editingText = editingItem ? String(editingItem.text ?? "").trim() : "";
          const pendingOverLimit = Boolean(
            pendingSel && pendingText && unicodeCharCount(pendingText) > MAX_MARKDOWN_REVIEW_COMMENT_CHARS,
          );
          const editOverLimit = Boolean(
            editingItem?.id && editingText && unicodeCharCount(editingText) > MAX_MARKDOWN_REVIEW_COMMENT_CHARS,
          );
          if (pendingOverLimit || editOverLimit) {
            hasOverLimitMarkdownCommentAny = true;
            if (activePrompt && p.id === activePrompt.id) {
              hasOverLimitMarkdownCommentCurrent = true;
            }
          }
          if (!pendingSel || !pendingText || pendingOverLimit) continue;
          const baseDraft = effectiveQDrafts[p.id] ?? { selectedOptionIds: [], freeText: "" };
          const baseReview = baseDraft.markdownReview ?? { comments: [] };
          const existingComments = Array.isArray(baseReview.comments) ? baseReview.comments : EMPTY_LIST;
          if (existingComments.length >= MAX_MARKDOWN_REVIEW_COMMENTS) continue;
          const isGeneral = pendingSel.mode === "general";
          const generalQuoteVal = mdrGeneralQuoteByPromptKey[mdrKey] ?? "";
          const quote = isGeneral
            ? sliceUnicodeChars(String(generalQuoteVal).trim() || GENERAL_COMMENT_QUOTE, MAX_MARKDOWN_REVIEW_QUOTE_CHARS)
            : sliceUnicodeChars(String(pendingSel.quote ?? ""), MAX_MARKDOWN_REVIEW_QUOTE_CHARS);
          if (!quote) continue;
          effectiveQDrafts[p.id] = {
            ...baseDraft,
            markdownReview: {
              ...baseReview,
              comments: [...existingComments, { id: "pending", quote, comment: pendingText }],
            },
          };
        }
        const qAttachments = attachmentsByQuestionId[question.id] ?? EMPTY_LIST;
        const uploadingAttachments = qAttachments.some((a) => a.status === "uploading");
        const readyAttachmentsCount = qAttachments.filter((a) => a.status === "ready").length;
        const hasReadyAttachments = readyAttachmentsCount > 0;
        const validation = validateQuestionDrafts(question, effectiveQDrafts, {
          hasAttachments: hasReadyAttachments,
        });
        const canSubmit = !voiceBusy && !failedUpload && !hasOverLimitMarkdownCommentAny
          && validation.valid;
        const currentPromptValid = !voiceBusy && !hasOverLimitMarkdownCommentCurrent
          && Boolean(activePrompt)
          && validateQuestionDrafts({ prompts: [activePrompt] }, effectiveQDrafts, {
            hasAttachments: hasReadyAttachments,
          }).valid;
        const voiceTargetId = activePrompt ? `native-question:${question.id}:${activePrompt.id}` : null;
        const isMicListening = Boolean(voiceTargetId && voiceRecordingTargetId === voiceTargetId);
        const canOpenRightPanel = Boolean(qMomentoHref && (rightPanelAvailable || typeof onOpenRightPanel === "function"));
        const isDragActive = dragActiveQuestionId === question.id;

        const composerPlaceholder = options.length === 0
          ? (promptHasMarkdownReview(activePrompt)
            ? "Overall review note... (Shift+Enter for new line)"
            : "Type a reply... (Shift+Enter for new line)")
          : "Add a note or custom answer…";

        panelChildren = [
          jsx("form", {
            className: `ast-qview mo-question-card mo-keyline-card${isRft ? " acc-rft" : " acc-blue"}`,
            "data-t3-pill-question-detail": "true",
            "data-t3-pill-question-id": question.id,
            "data-keyline-card": "true",
            ...(isRft ? { "data-t3-pill-rft-detail": "true" } : {}),
            onSubmit: (event) => void handleSubmitQuestion(question, event),
            children: [
              jsx("div", {
                className: "ast-qmeta",
                "data-t3-pill-breadcrumb": "true",
                children: [
                  jsx("div", {
                    className: "ast-qmeta-row",
                    children: [
                      jsx("button", {
                        type: "button",
                        className: "ast-qmeta-back",
                        "data-qa-back-list": "1",
                        "data-t3-pill-back-list": "true",
                        onClick: (event) => {
                          stopEvent(event);
                          setExpandedInputId(null);
                        },
                        children: [
                          renderBackChevIcon(jsx, "bc"),
                          pillCopy.all(tabQuestions.length),
                        ],
                      }, "back"),
                      ...(isRft
                        ? [jsx("span", {
                          className: "mo-rft-header-badge",
                          "data-t3-pill-rft-badge": "true",
                          children: [
                            renderReadyForTestIcon(jsx, "rft-hico"),
                            jsx("span", { children: pillCopy.readyForTestLabel }, "rft-hlbl"),
                          ],
                        }, "rft-badge")]
                        : []),
                      ...(qPrompts.length > 1
                        ? [
                          jsx("span", { className: "ast-qmeta-sep", "aria-hidden": "true", children: "·" }, "sep"),
                          jsx("span", {
                            className: "ast-qmeta-count",
                            ...(isRft ? { "data-t3-pill-rft-pager": "true" } : {}),
                            children: isRft ? pillCopy.testPageStep(stepIndex + 1, qPrompts.length) : pillCopy.questionStep(stepIndex + 1, qPrompts.length),
                          }, "step"),
                        ]
                        : []),
                      ...(askedTime
                        ? [jsx("time", {
                          className: "ast-question-asked-time ast-question-asked-time-detail",
                          dateTime: askedTime.iso,
                          title: askedTime.title,
                          "data-t3-live-clock": "asked",
                          "data-t3-live-at": String(question.created_at),
                          children: askedTime.label,
                        }, "asked")]
                        : []),
                      jsx("span", {
                        className: "ast-qmeta-links",
                        children: [
                          ...(canOpenRightPanel
                            ? [jsx("button", {
                              type: "button",
                              className: "ast-right-panel-btn",
                              "data-t3-pill-right-panel": "true",
                              "aria-label": "Open question in right panel",
                              title: "Open question in right panel",
                              onClick: (event) => handleOpenQuestionInRightPanel(question, event),
                              children: [
                                renderRightPanelIcon(jsx, "rp"),
                                jsx("span", { className: "ast-right-panel-label", children: "Right panel" }, "rplbl"),
                              ],
                            }, "rp-btn")]
                            : []),
                          renderRowIconLinks(jsx, {
                            momentoHref: qMomentoHref,
                            momentoLabel: "Open question in Momento",
                            threadTarget,
                            t3Label: "Open thread in T3",
                            onOpenThread: handleOpenThread,
                          }, "links"),
                        ],
                      }, "qlinks"),
                    ],
                  }, "row"),
                  renderMetaProjectLine(jsx, {
                    projectKey: qProject,
                    iconUrl: resolveProjectIconUrl(qProject),
                    allowedIconOrigins,
                    onIconError: handleProjectIconError,
                    threadTitle: threadLabel,
                    extraMeta: question.issue_id || null,
                    className: "ast-qmeta-sub",
                  }, "sub"),
                ],
              }, "meta"),
              jsx("div", {
                className: "ast-qbody",
                children: [
                  ...(question.title && question.title !== activePrompt?.prompt
                    ? [jsx("strong", { className: "ast-qtitle", children: question.title }, "title")] : []),
                  ...(question.context
                    ? [jsx("div", {
                      className: "ast-qcontext",
                      children: renderQuestionMarkdown(jsx, String(question.context), {
                        inline: false,
                        momentoOrigin,
                        resolveImageSrc: resolveQuestionImageSrc,
                        onZoomImage: setLightbox,
                        onOpenThread: handleOpenThread,
                        excludeImageKeys: activePrompt
                          ? collectOptionImagePreviewCanonicalKeys(activePrompt, momentoOrigin, { allowExternalImages: true })
                          : null,
                      }, "ctx-md"),
                    }, "ctx")]
                    : []),
                  ...(activePrompt
                    ? (() => {
                      const activeOptionImageEntries = collectOptionImagePreviewEntries(activePrompt, momentoOrigin, {
                        allowExternalImages: true,
                      });
                      const activeOptionImageKeys = collectOptionImagePreviewCanonicalKeys(activePrompt, momentoOrigin, {
                        allowExternalImages: true,
                      });
                      const optionLightboxItems = [];
                      const optionLightboxIndexByOptionIndex = new Map();
                      for (const entry of activeOptionImageEntries) {
                        const resolvedOptSrc = resolveQuestionImageSrc(entry.url);
                        if (!resolvedOptSrc) continue;
                        optionLightboxIndexByOptionIndex.set(entry.optionIndex, optionLightboxItems.length);
                        optionLightboxItems.push({
                          kind: "image",
                          src: resolvedOptSrc,
                          alt: entry.alt || entry.label || pillCopy.galleryImagePreview,
                          caption: entry.caption || "",
                          label: entry.label || entry.alt || "",
                        });
                      }
                      return [jsx("div", {
                      className: "ast-qprompt",
                      "data-t3-pill-prompt-id": activePrompt.id,
                      children: [
                        jsx("div", {
                          className: "ast-qtitle",
                          children: renderQuestionMarkdown(jsx, activePrompt.prompt || "", {
                            inline: false,
                            momentoOrigin,
                            resolveImageSrc: resolveQuestionImageSrc,
                            onZoomImage: setLightbox,
                            onOpenThread: handleOpenThread,
                            excludeImageKeys: activeOptionImageKeys,
                          }, "pt-md"),
                        }, "pt"),
                        ...(() => {
                          const orderedMediaItems = collectOrderedPromptMediaItems(question, momentoOrigin, {
                            promptIndex: stepIndex,
                            allowExternalImages: true,
                            excludeCanonicalKeys: activeOptionImageKeys,
                            dedupOptionPreviews: true,
                          });
                          if (orderedMediaItems.length === 0) return [];
                          const imageGalleryItems = [];
                          const otherMediaNodes = [];
                          for (let mediaIdx = 0; mediaIdx < orderedMediaItems.length; mediaIdx += 1) {
                            const entry = orderedMediaItems[mediaIdx];
                            const item = entry.raw;
                            const ratio = sanitizeAspectRatio(entry.aspect_ratio);
                            const caption = entry.caption || null;
                            const alt = entry.alt || (caption ?? "");
                            const shortLabel = entry.label || null;
                            if (entry.kind === "image") {
                              const safeRaw = sanitizeMediaUrl(entry.url, { allowedOrigin: momentoOrigin, allowDataImage: true });
                              const fallbackImgInfo = safeRaw ? null : safeQuestionImageUrl(entry.url, momentoOrigin);
                              if (!safeRaw && !fallbackImgInfo) continue;
                              const src = safeRaw
                                ? resolveRenderableMediaSrc(entry.url, { kind: "image", allowDataImage: true })
                                : resolveQuestionImageSrc(entry.url);
                              const state = !src
                                ? (safeRaw && mediaLoadState[`image:${safeRaw}`] === "error" ? "error" : "loading")
                                : "ready";
                              imageGalleryItems.push({
                                mediaIdx,
                                safeRaw,
                                src,
                                state,
                                ratio,
                                caption,
                                alt,
                                shortLabel,
                              });
                            } else if (entry.kind === "video") {
                              const safeRaw = sanitizeMediaUrl(entry.url, { allowedOrigin: momentoOrigin, allowDataImage: false });
                              if (!safeRaw) continue;
                              const src = resolveRenderableMediaSrc(entry.url, { kind: "video", allowDataImage: false });
                              if (!src) {
                                const state = mediaLoadState[`video:${safeRaw}`] === "error" ? "error" : "loading";
                                const label = state === "error" ? "Video unavailable" : "Loading video…";
                                otherMediaNodes.push(jsx("figure", {
                                  className: "ast-qmedia-item",
                                  "data-t3-pill-media-kind": "video",
                                  "data-t3-pill-media-state": state,
                                  children: [
                                    jsx("div", {
                                      className: "ast-qmedia-placeholder",
                                      style: ratio ? { aspectRatio: ratio } : undefined,
                                      children: alt && alt !== caption ? `${label} — ${alt}` : label,
                                    }, "ph"),
                                    ...(caption
                                      ? [jsx("figcaption", { className: "ast-qmedia-caption", children: caption }, "cap")]
                                      : []),
                                  ],
                                }, `media-vid-${mediaIdx}`));
                                continue;
                              }
                              const poster = entry.poster_url
                                ? resolveRenderableMediaSrc(entry.poster_url, { kind: "image", allowDataImage: true })
                                : null;
                              otherMediaNodes.push(jsx("figure", {
                                className: "ast-qmedia-item",
                                "data-t3-pill-media-kind": "video",
                                children: [
                                  jsx("video", {
                                    className: "ast-qmedia-video",
                                    src,
                                    poster: poster || undefined,
                                    controls: true,
                                    playsInline: true,
                                    preload: "metadata",
                                    "aria-label": alt || undefined,
                                    style: ratio ? { aspectRatio: ratio } : undefined,
                                    onClick: (ev) => ev?.stopPropagation?.(),
                                  }, "vid"),
                                  ...(caption
                                    ? [jsx("figcaption", { className: "ast-qmedia-caption", children: caption }, "cap")]
                                    : []),
                                ],
                              }, `media-vid-${mediaIdx}`));
                            } else if (entry.kind === "audio") {
                              const audioMeta = extractPromptAudioMedia(item, momentoOrigin);
                              if (!audioMeta) continue;
                              const audioSrc = audioMeta.needsAuth
                                ? resolveRenderableMediaSrc(audioMeta.url, { kind: "audio", allowDataImage: false })
                                : audioMeta.url;
                              const audioState = audioMeta.needsAuth
                                ? (mediaLoadState[`audio:${audioMeta.url}`] ?? "loading")
                                : "ready";
                              otherMediaNodes.push(jsx("figure", {
                                className: "ast-qmedia-item ast-qmedia-audio-item",
                                "data-t3-pill-media-kind": "audio",
                                children: jsx(InlineAudioPlayer, {
                                  id: `${question.id}:${activePrompt.id}:media:${mediaIdx}`,
                                  audio: audioMeta,
                                  src: audioSrc,
                                  mediaState: audioState,
                                  onRetry: audioMeta.needsAuth ? () => retryAudioMedia(audioMeta.url) : undefined,
                                  copy: pillCopy,
                                }, `aud-cmp-${mediaIdx}`),
                              }, `media-aud-${mediaIdx}`));
                            }
                          }
                          const readyGalleryItems = imageGalleryItems
                            .filter((it) => Boolean(it.src))
                            .map((it) => ({
                              kind: "image",
                              src: it.src,
                              alt: it.alt || it.caption || it.shortLabel || pillCopy.galleryImagePreview,
                              caption: it.caption || "",
                              label: it.shortLabel || it.alt || it.caption || "",
                            }));
                          const mediaNodes = [];
                          if (imageGalleryItems.length > 0) {
                            const totalImgs = imageGalleryItems.length;
                            const isStrip = totalImgs > 1;
                            mediaNodes.push(jsx("div", {
                              className: isStrip ? "ast-qmedia-gallery" : "ast-qmedia-gallery is-single",
                              "data-t3-pill-gallery": "true",
                              "data-t3-pill-gallery-count": String(totalImgs),
                              role: "region",
                              "aria-label": `${pillCopy.galleryLabel}: ${pillCopy.galleryCount(totalImgs)}`,
                              children: [
                                ...(isStrip
                                  ? [jsx("div", {
                                    className: "ast-qmedia-gallery-head",
                                    children: jsx("span", {
                                      className: "ast-qmedia-gallery-badge",
                                      "data-t3-pill-gallery-badge": "true",
                                      children: pillCopy.galleryCount(totalImgs),
                                    }, "badge"),
                                  }, "ghead")]
                                  : []),
                                jsx("div", {
                                  className: isStrip ? "ast-qmedia-strip" : "ast-qmedia-strip is-single",
                                  children: imageGalleryItems.map((imgItem, gIdx) => {
                                    const { mediaIdx, safeRaw, src, state, ratio, caption, alt, shortLabel } = imgItem;
                                    const displayCaption = caption || shortLabel;
                                    if (!src) {
                                      const phLabel = state === "error" ? pillCopy.galleryUnavailable : pillCopy.galleryLoading;
                                      const phText = alt && alt !== caption ? `${phLabel} — ${alt}` : phLabel;
                                      const showRetry = state === "error" && Boolean(safeRaw);
                                      return jsx("figure", {
                                        className: isStrip ? "ast-qmedia-item ast-qmedia-thumb-card" : "ast-qmedia-item",
                                        "data-t3-pill-media-kind": "image",
                                        "data-t3-pill-media-state": state,
                                        children: [
                                          jsx("div", {
                                            className: "ast-qmedia-placeholder",
                                            style: ratio ? { aspectRatio: ratio } : undefined,
                                            children: phText,
                                          }, "ph"),
                                          ...(showRetry
                                            ? [jsx("button", {
                                              type: "button",
                                              className: "ast-qmedia-retry-btn",
                                              onClick: (ev) => {
                                                ev?.stopPropagation?.();
                                                ev?.preventDefault?.();
                                                retryImageMedia(safeRaw);
                                              },
                                              children: pillCopy.galleryRetry,
                                            }, "rbtn")]
                                            : []),
                                          ...(displayCaption
                                            ? [jsx("figcaption", { className: "ast-qmedia-caption", children: displayCaption }, "cap")]
                                            : []),
                                        ],
                                      }, `media-img-${mediaIdx}`);
                                    }
                                    const readyIndex = readyGalleryItems.findIndex((ri) => ri.src === src && ri.caption === (caption || ""));
                                    const openAtIndex = readyIndex >= 0 ? readyIndex : 0;
                                    return jsx("figure", {
                                      className: isStrip ? "ast-qmedia-item ast-qmedia-thumb-card" : "ast-qmedia-item",
                                      "data-t3-pill-media-kind": "image",
                                      children: [
                                        jsx("a", {
                                          className: isStrip ? "ast-qmedia-img-link ast-qmedia-thumb-btn" : "ast-qmedia-img-link",
                                          href: src,
                                          target: "_blank",
                                          rel: "noopener noreferrer",
                                          "aria-label": pillCopy.galleryOpenAria(gIdx + 1, totalImgs, displayCaption || alt),
                                          onClick: (ev) => {
                                            ev?.stopPropagation?.();
                                            ev?.preventDefault?.();
                                            setLightbox({
                                              kind: "image",
                                              src,
                                              alt: alt || caption || pillCopy.galleryImagePreview,
                                              caption: caption || "",
                                              label: shortLabel || alt || caption || "",
                                              items: readyGalleryItems.length > 1 ? readyGalleryItems : undefined,
                                              index: readyGalleryItems.length > 1 ? openAtIndex : undefined,
                                            });
                                          },
                                          children: jsx("img", {
                                            className: "ast-qmedia-img",
                                            src,
                                            alt,
                                            loading: "lazy",
                                            style: !isStrip && ratio ? { aspectRatio: ratio } : undefined,
                                          }, "img"),
                                        }, "link"),
                                        ...(displayCaption
                                          ? [jsx("figcaption", { className: "ast-qmedia-caption", title: displayCaption, children: displayCaption }, "cap")]
                                          : []),
                                      ],
                                    }, `media-img-${mediaIdx}`);
                                  }),
                                }, "strip"),
                              ],
                            }, "gallery"));
                          }
                          for (const node of otherMediaNodes) mediaNodes.push(node);
                          return mediaNodes.length > 0
                            ? [jsx("div", {
                              className: "ast-qmedia-grid",
                              "data-t3-pill-prompt-media": "true",
                              children: mediaNodes,
                            }, "pmedia")]
                            : [];
                        })(),
                        ...(promptHasMarkdownReview(activePrompt)
                          ? (() => {
                            const mdrKey = `${question.id}:${activePrompt.id}`;
                            const clearQuestionSubmitError = () => {
                              setApprovalError(null);
                              setErrorByQuestionId((prev) => {
                                if (!(question.id in prev)) return prev;
                                const next = { ...prev };
                                delete next[question.id];
                                return next;
                              });
                            };
                            return [renderMarkdownReviewSection(jsx, {
                              question,
                              prompt: activePrompt,
                              promptDraft,
                              disabled: isSubmitting,
                              momentoOrigin,
                              resolveImageSrc: resolveQuestionImageSrc,
                              onZoomImage: setLightbox,
                              onOpenThread: handleOpenThread,
                              mode: mdrModeByPromptKey[mdrKey] ?? "review",
                              setMode: (nextMode) => setMdrModeByPromptKey((prev) => ({ ...prev, [mdrKey]: nextMode })),
                              editDraftText: mdrEditDraftByPromptKey[mdrKey],
                              setEditDraftText: (nextVal) => setMdrEditDraftByPromptKey((prev) => {
                                if (nextVal === null || nextVal === undefined) {
                                  if (!(mdrKey in prev)) return prev;
                                  const next = { ...prev };
                                  delete next[mdrKey];
                                  return next;
                                }
                                return { ...prev, [mdrKey]: nextVal };
                              }),
                              pillCopy,
                              modalRef: mdrModalRef,
                              editorRef: mdrEditorRef,
                              onSaveTrigger: (el) => { mdrTriggerElRef.current = el; },
                              onRenderEditModal: (el) => { mdrEditModalEl = el; },
                              pendingSelection: mdrPendingByPromptKey[mdrKey] ?? null,
                              setPendingSelection: (nextSel) => {
                                setMdrPendingByPromptKey((prev) => ({ ...prev, [mdrKey]: nextSel }));
                                clearQuestionSubmitError();
                              },
                              commentInput: mdrCommentInputByPromptKey[mdrKey] ?? "",
                              setCommentInput: (nextVal) => {
                                setMdrCommentInputByPromptKey((prev) => ({ ...prev, [mdrKey]: nextVal }));
                                if (unicodeCharCount(String(nextVal ?? "").trim()) <= MAX_MARKDOWN_REVIEW_COMMENT_CHARS) {
                                  clearQuestionSubmitError();
                                }
                              },
                              generalQuote: mdrGeneralQuoteByPromptKey[mdrKey] ?? "",
                              setGeneralQuote: (nextVal) => setMdrGeneralQuoteByPromptKey((prev) => ({ ...prev, [mdrKey]: nextVal })),
                              editingComment: mdrEditingCommentByPromptKey[mdrKey] ?? null,
                              setEditingComment: (nextVal) => {
                                setMdrEditingCommentByPromptKey((prev) => ({ ...prev, [mdrKey]: nextVal }));
                                if (!nextVal || unicodeCharCount(String(nextVal.text ?? "").trim()) <= MAX_MARKDOWN_REVIEW_COMMENT_CHARS) {
                                  clearQuestionSubmitError();
                                }
                              },
                              activeCommentId: mdrActiveCommentByPromptKey[mdrKey] ?? null,
                              setActiveCommentId: (nextVal) => setMdrActiveCommentByPromptKey((prev) => ({ ...prev, [mdrKey]: nextVal })),
                              onReviewChange: handleMarkdownReviewChange,
                              keyPrefix: `mdr-${activePrompt.id}`,
                            })];
                          })()
                          : []),
                        ...(activePrompt.multi_select
                          ? [jsx("div", { className: "ast-qsub", children: "Select all that apply." }, "psub")]
                          : []),
                        ...(options.length > 0
                          ? [jsx("div", {
                            className: `ast-qopts${promptLayout === "grid" ? " is-grid" : ""}`,
                            "data-t3-pill-options-layout": promptLayout,
                            role: activePrompt.multi_select ? "group" : "radiogroup",
                            "aria-label": activePrompt.prompt || undefined,
                            children: options.map((opt, optIndex) => {
                              const picked = promptDraft.selectedOptionIds.includes(opt.id);
                              const rawPreview = opt?.preview && typeof opt.preview === "object" ? opt.preview : null;
                              const previewVideoSafe = rawPreview?.video_url
                                ? sanitizeMediaUrl(rawPreview.video_url, { allowedOrigin: momentoOrigin, allowDataImage: false })
                                : null;
                              const previewVideoSrc = previewVideoSafe
                                ? resolveRenderableMediaSrc(rawPreview.video_url, { kind: "video", allowDataImage: false })
                                : null;
                              const previewPosterSrc = rawPreview?.poster_url
                                ? resolveRenderableMediaSrc(rawPreview.poster_url, { kind: "image", allowDataImage: true })
                                : null;
                              const previewCaption = typeof rawPreview?.caption === "string" && rawPreview.caption.trim()
                                ? rawPreview.caption.trim()
                                : null;
                              const previewAlt = typeof rawPreview?.alt === "string" && rawPreview.alt.trim()
                                ? rawPreview.alt.trim()
                                : (opt.label || "");
                              const previewRatio = sanitizeAspectRatio(rawPreview?.aspect_ratio);
                              const preview = previewVideoSafe ? null : extractOptionPreview(opt);
                              const previewHtml = !previewVideoSafe && !preview
                                ? safePreviewHtml(rawPreview?.html)
                                : null;
                              const previewAudio = !previewVideoSafe && !preview && !previewHtml
                                ? extractOptionAudioPreview(opt, momentoOrigin)
                                : null;
                              const hasInlineVisualPreview = Boolean(preview || previewHtml);
                              const hasSiblingVideoPreview = Boolean(previewVideoSafe);
                              const hasSiblingAudioPreview = Boolean(previewAudio);
                              const previewSrc = preview ? resolveQuestionImageSrc(preview.imageUrl) : null;
                              const effectiveAspectRatio = sanitizeAspectRatio(preview?.aspectRatio) ?? previewRatio ?? "16 / 10";
                              const effectiveCaption = preview?.caption ?? previewCaption;
                              const mdInlineOpts = {
                                inline: true,
                                stopLinkPropagation: true,
                                momentoOrigin,
                                resolveImageSrc: resolveQuestionImageSrc,
                                onZoomImage: setLightbox,
                                onOpenThread: handleOpenThread,
                              };
                              const optionImageIdx = optionLightboxIndexByOptionIndex.get(optIndex);
                              const hasOptionLightboxNav = optionLightboxItems.length > 1 && typeof optionImageIdx === "number";
                              const optionZoomPayload = preview && previewSrc
                                ? {
                                  kind: "image",
                                  src: previewSrc,
                                  alt: preview.alt || opt.label || "",
                                  caption: preview.caption || "",
                                  label: opt.label || "",
                                  items: hasOptionLightboxNav ? optionLightboxItems : undefined,
                                  index: hasOptionLightboxNav ? optionImageIdx : undefined,
                                }
                                : null;
                              const optionBtn = jsx("button", {
                                type: "button",
                                role: activePrompt.multi_select ? "checkbox" : "radio",
                                "aria-checked": picked ? "true" : "false",
                                className: `ast-qopt${picked ? " is-picked" : ""}${hasInlineVisualPreview ? " has-preview" : ""}`,
                                "data-t3-pill-option-id": opt.id,
                                disabled: isSubmitting,
                                onClick: (event) => handleOptionToggle(question, activePrompt, opt.id, event),
                                children: [
                                  ...(preview
                                    ? [jsx("span", {
                                      className: "ast-qopt-preview-box",
                                      children: [
                                        ...(previewSrc
                                          ? [jsx("img", {
                                            className: "ast-qopt-preview-img",
                                            src: previewSrc,
                                            alt: preview.alt || opt.label || "",
                                            loading: "lazy",
                                            style: sanitizeAspectRatio(preview.aspectRatio)
                                              ? { aspectRatio: sanitizeAspectRatio(preview.aspectRatio) }
                                              : undefined,
                                            onClick: optionZoomPayload
                                              ? (event) => {
                                                event?.stopPropagation?.();
                                                event?.preventDefault?.();
                                                setLightbox(optionZoomPayload);
                                              }
                                              : undefined,
                                          }, "pimg")]
                                          : [jsx("span", {
                                            className: "ast-qopt-preview-placeholder",
                                            children: preview.alt || "Loading preview…",
                                          }, "pph")]),
                                        ...(preview.caption
                                          ? [jsx("span", {
                                            className: "ast-qopt-preview-caption",
                                            children: preview.caption,
                                          }, "pcap")]
                                          : []),
                                      ],
                                    }, "pbox")]
                                    : []),
                                  ...(previewHtml
                                    ? [jsx("span", {
                                      className: "ast-qopt-preview-box",
                                      "data-t3-pill-option-preview-kind": "html",
                                      children: [
                                        jsx("span", {
                                          className: "mo-preview-stage",
                                          style: { aspectRatio: effectiveAspectRatio },
                                          children: jsx("iframe", {
                                            className: "mo-preview-iframe",
                                            srcDoc: previewHtml,
                                            sandbox: "",
                                            title: previewAlt || opt.label || "Option preview",
                                            loading: "lazy",
                                            tabIndex: -1,
                                          }, "phtml-frame"),
                                        }, "pstage"),
                                        ...(effectiveCaption
                                          ? [jsx("span", {
                                            className: "ast-qopt-preview-caption",
                                            children: effectiveCaption,
                                          }, "pcap")]
                                          : []),
                                      ],
                                    }, "pbox-html")]
                                    : []),
                                  jsx("span", {
                                    className: "ast-qopt-main",
                                    children: [
                                      jsx("span", {
                                        className: `ast-qind${activePrompt.multi_select ? " is-box" : ""}`,
                                        "aria-hidden": "true",
                                        children: picked ? renderCheckIcon(jsx, "chk") : null,
                                      }, "ind"),
                                      jsx("span", {
                                        className: "ast-qopt-text",
                                        children: [
                                          jsx("span", {
                                            className: "ast-qopt-label",
                                            children: opt.description
                                              ? [
                                                renderQuestionMarkdown(jsx, opt.label || "", mdInlineOpts, `lbl-md-${opt.id}`),
                                                jsx("span", {
                                                  className: "ast-qopt-desc",
                                                  children: renderQuestionMarkdown(jsx, opt.description, mdInlineOpts, `desc-md-${opt.id}`),
                                                }, "desc"),
                                              ]
                                              : renderQuestionMarkdown(jsx, opt.label || "", mdInlineOpts, `lbl-md-${opt.id}`),
                                          }, "lbl"),
                                          ...(opt.recommended
                                            ? [jsx("span", { className: "ast-qopt-rec", children: "Recommended" }, "rec")]
                                            : []),
                                        ],
                                      }, "txt"),
                                    ],
                                  }, "main"),
                                ],
                              }, (hasSiblingVideoPreview || hasSiblingAudioPreview || hasInlineVisualPreview) ? "btn" : opt.id);
                              if (hasSiblingAudioPreview) {
                                const audioSrc = previewAudio.needsAuth
                                  ? resolveRenderableMediaSrc(previewAudio.url, { kind: "audio", allowDataImage: false })
                                  : previewAudio.url;
                                const audioState = previewAudio.needsAuth
                                  ? (mediaLoadState[`audio:${previewAudio.url}`] ?? "loading")
                                  : "ready";
                                const audioNode = jsx("div", {
                                  className: "ast-qopt-preview ast-qopt-audio-preview",
                                  "data-t3-pill-option-preview": "audio",
                                  onClick: (ev) => ev?.stopPropagation?.(),
                                  children: jsx(InlineAudioPlayer, {
                                    id: `${question.id}:${activePrompt.id}:opt:${opt.id}`,
                                    audio: previewAudio,
                                    src: audioSrc,
                                    mediaState: audioState,
                                    onRetry: previewAudio.needsAuth ? () => retryAudioMedia(previewAudio.url) : undefined,
                                    copy: pillCopy,
                                  }, "paud"),
                                }, "prev-aud");
                                return jsx("div", {
                                  className: "ast-qopt-wrap",
                                  "data-t3-pill-option-wrap": opt.id,
                                  children: [optionBtn, audioNode],
                                }, opt.id);
                              }
                              if (hasSiblingVideoPreview) {
                                const previewNode = previewVideoSrc
                                  ? jsx("div", {
                                    className: "ast-qopt-preview",
                                    "data-t3-pill-option-preview": "video",
                                    children: [
                                      jsx("video", {
                                        className: "ast-qopt-preview-video",
                                        src: previewVideoSrc,
                                        poster: previewPosterSrc || undefined,
                                        controls: true,
                                        playsInline: true,
                                        preload: "metadata",
                                        "aria-label": previewAlt || undefined,
                                        style: previewRatio ? { aspectRatio: previewRatio } : undefined,
                                        onClick: (ev) => ev?.stopPropagation?.(),
                                      }, "pvid"),
                                      ...(previewCaption
                                        ? [jsx("div", { className: "ast-qmedia-caption", children: previewCaption }, "pcap")]
                                        : []),
                                    ],
                                  }, "prev")
                                  : (() => {
                                    const state = mediaLoadState[`video:${previewVideoSafe}`] === "error" ? "error" : "loading";
                                    const label = state === "error" ? "Video unavailable" : "Loading video…";
                                    return jsx("div", {
                                      className: "ast-qopt-preview",
                                      "data-t3-pill-option-preview": "video",
                                      "data-t3-pill-media-state": state,
                                      children: [
                                        jsx("div", {
                                          className: "ast-qmedia-placeholder",
                                          style: previewRatio ? { aspectRatio: previewRatio } : undefined,
                                          children: previewAlt ? `${label} — ${previewAlt}` : label,
                                        }, "pph"),
                                        ...(previewCaption
                                          ? [jsx("div", { className: "ast-qmedia-caption", children: previewCaption }, "pcap")]
                                          : []),
                                      ],
                                    }, "prev");
                                  })();
                                return jsx("div", {
                                  className: "ast-qopt-wrap",
                                  "data-t3-pill-option-wrap": opt.id,
                                  children: [optionBtn, previewNode],
                                }, opt.id);
                              }
                              if (!hasInlineVisualPreview) return optionBtn;
                              const zoomPayload = optionZoomPayload
                                ?? (previewHtml
                                  ? {
                                    kind: "html",
                                    html: previewHtml,
                                    aspectRatio: effectiveAspectRatio,
                                    alt: previewAlt || opt.label || "",
                                    caption: effectiveCaption || "",
                                    label: opt.label || "",
                                  }
                                  : null);
                              return jsx("div", {
                                className: "ast-qopt-item has-preview",
                                "data-t3-pill-option-preview": opt.id,
                                children: [
                                  optionBtn,
                                  ...(zoomPayload
                                    ? [jsx("button", {
                                      type: "button",
                                      className: "mo-preview-zoom-btn",
                                      "aria-label": `Zoom ${opt.label || previewAlt || "option"} preview`,
                                      title: `Inspect ${opt.label || previewAlt || "option"}`,
                                      onClick: (event) => {
                                        event?.stopPropagation?.();
                                        event?.preventDefault?.();
                                        setLightbox(zoomPayload);
                                      },
                                      children: renderZoomIcon(jsx, "zico"),
                                    }, "zoom")]
                                    : []),
                                ],
                              }, `${opt.id}-wrap`);
                            }),
                          }, "opts")]
                          : []),
                      ],
                    }, activePrompt.id)];
                    })()
                    : [jsx("div", {
                      className: "ast-qbody-status",
                      role: "status",
                      "data-t3-pill-question-body-fallback": isHydratingQuestion ? "loading" : "empty",
                      children: [
                        ...(question.title
                          ? [jsx("div", { className: "ast-qtitle", children: question.title }, "fb-title")]
                          : []),
                        jsx("div", {
                          className: "ast-qbody-status-msg",
                          children: isHydratingQuestion
                            ? "Loading question details…"
                            : hydrationFailed
                              ? "Unable to load question details."
                              : (question.context ? null : "No prompt details available for this question."),
                        }, "fb-msg"),
                        ...(hydrationFailed && typeof client?.getQuestion === "function"
                          ? [jsx("button", {
                            type: "button",
                            className: "ast-qbtn",
                            "data-t3-pill-hydrate-retry": "true",
                            onClick: (ev) => {
                              stopEvent(ev);
                              hydratingQuestionAttemptedRef.current.delete(question.id);
                              setHydrationFailedById((prev) => {
                                const next = { ...prev };
                                delete next[question.id];
                                return next;
                              });
                              setHydrationRetryNonce((n) => n + 1);
                            },
                            children: "Retry",
                          }, "fb-retry")]
                          : []),
                      ],
                    }, "qbody-fallback")]),
                ],
              }, "body"),
              ...(qError
                ? [jsx("div", { className: "ast-qerror", role: "alert", children: qError }, "err")]
                : []),
              jsx("div", {
                className: "ast-qfoot",
                "data-composer": showNoteComposer ? "true" : undefined,
                children: [
                  ...(showNoteComposer && activePrompt
                    ? [jsx("div", {
                      className: `mo-composer${isDragActive ? " is-drag-active" : ""}${!allowFreeText ? " is-note-only" : ""}`,
                      "data-t3-pill-composer": "true",
                      "data-t3-pill-note-mode": allowFreeText ? "free-text-or-note" : "note-only",
                      onDragOver: (event) => {
                        event?.preventDefault?.();
                        if (dragActiveQuestionId !== question.id) setDragActiveQuestionId(question.id);
                      },
                      onDragLeave: () => {
                        if (dragActiveQuestionId === question.id) setDragActiveQuestionId(null);
                      },
                      onDrop: (event) => {
                        event?.preventDefault?.();
                        event?.stopPropagation?.();
                        setDragActiveQuestionId(null);
                        if (event?.dataTransfer?.files?.length) {
                          handleAttachFiles(question.id, event.dataTransfer.files);
                        }
                      },
                      children: [
                        ...(qAttachments.length > 0
                          ? [jsx("div", {
                            className: "mo-composer-chips",
                            "data-t3-pill-attachments": "true",
                            children: qAttachments.map((att) => jsx("span", {
                              className: `mo-composer-chip${att.status === "error" ? " is-error" : ""}`,
                              "data-attachment-status": att.status,
                              children: [
                                jsx("span", {
                                  className: "mo-composer-chip-name",
                                  title: att.error ? `${att.filename}: ${att.error}` : att.filename,
                                  children: att.status === "uploading" ? `${att.filename}…` : att.filename,
                                }, "name"),
                                ...(att.status === "error" && att.file
                                  ? [jsx("button", {
                                    type: "button",
                                    className: "mo-composer-chip-btn",
                                    "aria-label": `Retry upload ${att.filename}`,
                                    title: "Retry upload",
                                    onClick: (event) => {
                                      stopEvent(event);
                                      void uploadSingleAttachment(question.id, att.localId, att.file);
                                    },
                                    children: "↻",
                                  }, "retry")]
                                  : []),
                                jsx("button", {
                                  type: "button",
                                  className: "mo-composer-chip-btn",
                                  "aria-label": `Remove ${att.filename}`,
                                  title: "Remove attachment",
                                  onClick: (event) => handleRemoveAttachment(question.id, att.localId, event),
                                  children: "×",
                                }, "rm"),
                              ],
                            }, att.localId)),
                          }, "chips")]
                          : []),
                        jsx("textarea", {
                          ref: composerTextareaRef,
                          className: "mo-composer-input",
                          "data-t3-pill-free-text": "true",
                          "data-t3-pill-question-id": question.id,
                          "data-t3-pill-prompt-id": activePrompt.id,
                          rows: 1,
                          disabled: isSubmitting,
                          "aria-label": activePrompt.prompt
                            ? (allowFreeText ? `Reply for ${activePrompt.prompt}` : `Optional note for ${activePrompt.prompt}`)
                            : (allowFreeText ? "Reply" : "Optional note"),
                          placeholder: composerPlaceholder,
                          value: promptDraft.freeText,
                          onChange: (event) => {
                            activeFocusedPromptRef.current = { questionId: question.id, promptId: activePrompt.id };
                            const el = event?.target;
                            handleFreeTextChange(question, activePrompt, el?.value ?? "");
                          },
                          onFocus: () => {
                            activeFocusedPromptRef.current = { questionId: question.id, promptId: activePrompt.id };
                          },
                          onBlur: () => {
                            const focused = activeFocusedPromptRef.current;
                            if (focused && focused.questionId === question.id && focused.promptId === activePrompt.id) {
                              activeFocusedPromptRef.current = null;
                            }
                            const promptKey = `${question.id}:${activePrompt.id}`;
                            if (draftSaveTimersRef.current.has(promptKey)) {
                              flushPromptDraftSave(question, activePrompt);
                            }
                          },
                          onPaste: (event) => {
                            const files = event?.clipboardData?.files;
                            if (files && files.length > 0) {
                              handleAttachFiles(question.id, files);
                            }
                          },
                          onKeyDown: (event) => {
                            if (event?.key === "Escape") return;
                            event?.stopPropagation?.();
                            if (event?.key === "Enter" && !event.shiftKey && !event.isComposing && !event.nativeEvent?.isComposing && event.keyCode !== 229) {
                              event?.preventDefault?.();
                              if (!isLastStep) {
                                if (currentPromptValid) {
                                  flushPromptDraftSave(question, activePrompt);
                                  const nextPrompt = qPrompts[stepIndex + 1];
                                  if (nextPrompt?.id) {
                                    activeFocusedPromptRef.current = { questionId: question.id, promptId: nextPrompt.id };
                                  }
                                  setStepIndexByQuestionId((prev) => ({ ...prev, [question.id]: stepIndex + 1 }));
                                }
                              } else if (canSubmit && !isSubmitting && !uploadingAttachments) {
                                void handleSubmitQuestion(question, event);
                              }
                            }
                          },
                        }, "ta"),
                        jsx("div", {
                          className: "mo-composer-toolbar",
                          children: [
                            jsx("div", {
                              className: "mo-composer-tools-left",
                              children: [
                                jsx("input", {
                                  ref: fileInputRef,
                                  type: "file",
                                  multiple: true,
                                  className: "mo-composer-file-input",
                                  "data-t3-pill-file-input": "true",
                                  disabled: isSubmitting,
                                  onChange: (event) => {
                                    const files = event?.target?.files;
                                    if (files && files.length > 0) {
                                      handleAttachFiles(question.id, files);
                                    }
                                    if (event?.target) {
                                      event.target.value = "";
                                    }
                                  },
                                }, "file"),
                                jsx("button", {
                                  type: "button",
                                  className: `mo-composer-icon-btn mo-composer-attach-btn${uploadingAttachments ? " is-uploading" : ""}`,
                                  "data-t3-pill-attach": "true",
                                  "aria-label": "Attach files",
                                  title: "Attach files",
                                  disabled: isSubmitting,
                                  onClick: (event) => {
                                    stopEvent(event);
                                    fileInputRef.current?.click?.();
                                  },
                                  children: [
                                    renderPaperclipIcon(jsx, "clip"),
                                    ...(readyAttachmentsCount > 0
                                      ? [jsx("span", { className: "mo-composer-attach-count", children: String(readyAttachmentsCount) }, "acnt")]
                                      : []),
                                  ],
                                }, "attach"),
                              ],
                            }, "tl"),
                            jsx("div", {
                              className: "mo-composer-tools-right",
                              children: jsx("button", {
                                type: "button",
                                className: `mo-composer-icon-btn mo-composer-voice-btn${isMicListening ? " is-listening" : ""}`,
                                "data-t3-pill-mic": "true",
                                "aria-label": isMicListening ? "Stop dictation" : "Dictate reply",
                                "aria-pressed": isMicListening ? "true" : "false",
                                title: isMicListening ? "Stop dictation" : "Dictate reply",
                                disabled: isSubmitting || Boolean(voicePendingId && !isMicListening),
                                onClick: (event) => handleToggleComposerVoice(question, activePrompt, event),
                                children: renderMicIcon(jsx, "mic"),
                              }, "mic"),
                            }, "tr"),
                          ],
                        }, "tb"),
                      ],
                    }, "composer")]
                    : []),
                  jsx("div", {
                    className: "ast-qfoot-meta-row",
                    children: [
                      jsx("button", {
                        type: "button",
                        className: "ast-btn is-ghost",
                        "data-t3-pill-action": "dismiss",
                        disabled: isSubmitting || voiceBusy,
                        onClick: (event) => void handleDismissQuestion(question, event),
                        children: "Dismiss",
                      }, "dismiss"),
                      jsx("div", {
                        className: "ast-qfoot-btns",
                        children: [
                          ...(qPrompts.length > 1 && stepIndex > 0
                            ? [jsx("button", {
                              type: "button",
                              className: "ast-btn",
                              "data-t3-pill-action": "prev-step",
                              disabled: isSubmitting,
                              onClick: (event) => {
                                stopEvent(event);
                                flushPromptDraftSave(question, activePrompt);
                                setStepIndexByQuestionId((prev) => ({ ...prev, [question.id]: Math.max(0, stepIndex - 1) }));
                              },
                              children: "Back",
                            }, "prev")]
                            : []),
                          ...(!isLastStep
                            ? [jsx("button", {
                              type: "button",
                              className: "ast-btn is-primary",
                              "data-t3-pill-action": "next-step",
                              disabled: isSubmitting || !currentPromptValid,
                              onClick: (event) => {
                                stopEvent(event);
                                flushPromptDraftSave(question, activePrompt);
                                setStepIndexByQuestionId((prev) => ({ ...prev, [question.id]: Math.min(qPrompts.length - 1, stepIndex + 1) }));
                              },
                              children: "Next",
                            }, "next")]
                            : [jsx("button", {
                              type: "submit",
                              className: "ast-btn is-primary",
                              "data-t3-pill-action": "submit",
                              disabled: isSubmitting || uploadingAttachments || !canSubmit,
                              children: isSubmitting ? "Submitting…" : "Submit",
                            }, "submit")]),
                        ],
                      }, "btns"),
                    ],
                  }, "meta-row"),
                ],
              }, "foot"),
            ],
          }, `q-form-${question.id}`),
        ];
      }
    } else if (renderTab === "approval") {
      const hostItems = visibleEnrichedHostApprovals;
      const totalApprovalCards = hostItems.length + visibleMomentoApprovals.length;
      const approvalHeaderIcon = renderApprovalIcon(jsx, "ap-head-ico");
      const approvalHeaderTitle = isInboxPill
        ? inboxFilterStrings.approvalsLabel
        : pillCopy.tabApprovals;
      const renderApprovalHeader = (count) => (
        isInboxPill
          ? renderInboxProjectsHeader(approvalHeaderTitle, count, approvalHeaderIcon)
          : jsx("div", {
            className: "ast-head t3-np-tab-head",
            "data-t3-pill-tab-head": "approval",
            children: [
              jsx("span", {
                className: "ast-head-title",
                children: [
                  approvalHeaderIcon,
                  `${approvalHeaderTitle} (${count})`,
                ],
              }, "title"),
            ],
          }, "tab-head-approval")
      );
      if (!selectedApprovalEntry && totalApprovalCards === 0) {
        panelChildren = [
          renderApprovalHeader(0),
          jsx("div", {
            className: "ast-empty",
            "data-t3-pill-empty-state": "approval",
            children: [
              jsx("span", {
                className: "ast-empty-text",
                children: hasActiveInboxProjectFilter
                  ? inboxFilterStrings.emptyApprovalsFiltered
                  : (isInboxPill ? inboxFilterStrings.emptyApprovals : "No pending approvals in this scope."),
              }, "empty-text"),
              ...(hasActiveInboxProjectFilter
                ? [jsx("button", {
                  type: "button",
                  className: "t3-np-clear-filter-btn",
                  "data-t3-pill-clear-project-filter": "true",
                  onClick: (event) => {
                    stopEvent(event);
                    handleClearInboxProjects(event);
                  },
                  children: inboxFilterStrings.clearProjectFilterButton,
                }, "clear-filter")]
                : []),
            ],
          }, "a-empty"),
        ];
      } else if (!selectedApprovalEntry) {
        /* COMPACT APPROVAL LIST FIRST (binding universal list-first rule across all pill tabs) */
        const hostRows = hostItems.map((item) => {
          const entryKey = `host:${item.requestId}`;
          const itemProject = item.projectKey ?? null;
          const rawProjectName = typeof item.projectName === "string" && item.projectName.trim()
            ? item.projectName.trim()
            : null;
          const fullProjectLabel = rawProjectName || itemProject || null;
          const displayProjectLabel = rawProjectName && rawProjectName !== itemProject
            ? rawProjectName
            : formatShortProject(itemProject ?? rawProjectName);
          const rawThreadTitle = item.threadTitle ?? null;
          const itemThreadTitle = typeof rawThreadTitle === "string" && rawThreadTitle.trim() && !isOpaqueThreadId(rawThreadTitle)
            ? rawThreadTitle.trim()
            : null;
          const rawTitle = typeof item.title === "string" ? item.title.trim() : "";
          const visibleTitleText = rawTitle || formatHostApprovalKindTitle(item.requestKind);
          const titleScan = scanHiddenChars(visibleTitleText);
          const projectNameScan = displayProjectLabel ? scanHiddenChars(displayProjectLabel) : null;
          const projectTooltipScan = fullProjectLabel ? scanHiddenChars(fullProjectLabel) : null;
          const threadTitleScan = itemThreadTitle ? scanHiddenChars(itemThreadTitle) : null;
          const unavailable = item.canRespond === false;
          const hostRevision = resolveAttentionRevision("host", item);
          const isUnread = attentionSeen[entryKey] !== hostRevision;
          const openDetail = (event) => {
            stopEvent(event);
            markAttentionSeen(entryKey, hostRevision);
            lockedOpenTabRef.current = "approval";
            setActiveTab("approval");
            setExpandedApprovalKey(entryKey);
          };
          return jsx("div", {
            className: `ast-row${isUnread ? " is-unread" : " is-read"}`,
            role: "button",
            tabIndex: 0,
            "data-ap-open": entryKey,
            "data-t3-pill-approval-row": entryKey,
            "data-t3-pill-approval-id": item.requestId,
            "data-t3-pill-approval-kind": "host",
            ...(isUnread ? { "data-t3-pill-row-unread": "true" } : {}),
            onClick: openDetail,
            onKeyDown: (event) => {
              if (event?.key === "Enter" || event?.key === " ") {
                openDetail(event);
              }
            },
            children: [
              renderUnreadDotSlot(jsx, isUnread, "approval", "seen-dot"),
              jsx("span", {
                className: "ast-row-main",
                children: [
                  jsx("b", {
                    title: scannedTextToPlainString(titleScan),
                    children: renderScannedText(jsx, titleScan),
                  }, "b"),
                  renderMetaProjectLine(jsx, {
                    projectKey: itemProject,
                    projectName: rawProjectName,
                    iconUrl: item.projectIconUrl ?? resolveProjectIconUrl(itemProject),
                    allowedIconOrigins,
                    onIconError: handleProjectIconError,
                    threadTitle: itemThreadTitle,
                    projectNameScan,
                    projectTooltipScan,
                    threadTitleScan,
                  }, "meta"),
                ],
              }, "main"),
              jsx("span", {
                className: "ast-row-meta",
                children: unavailable ? "Unavailable" : "Host approval",
              }, "cnt"),
            ],
          }, entryKey);
        });

        const momentoRows = visibleMomentoApprovals.map((q) => {
          const entryKey = `momento:${q.id}`;
          const cardTitle = q.approval?.title || q.title || "Approval required";
          const currentCtx = contextRef.current ?? EMPTY_CONTEXT;
          const qResolvedMeta = resolveApprovalMetadata(q, currentCtx);
          const qProject = qResolvedMeta.project?.projectKey ?? qResolvedMeta.project?.projectName ?? null;
          const qProjectName = qResolvedMeta.project?.projectName ?? null;
          const qThreadTitle = resolveQuestionThreadLabel(q, currentCtx.threadTitles ?? EMPTY_CONTEXT, currentCtx);
          const actionBadge = q.approval?.action ? formatActionBadge(q.approval.action) : "Approval";
          const expiryRaw = getApprovalExpiryValue(q);
          const expiry = (q.approval || (expiryRaw !== null && expiryRaw !== undefined && expiryRaw !== ""))
            ? formatExpiryCountdown(expiryRaw, effectiveNowMs)
            : null;
          const qSeenId = `question:${q.id}`;
          const qRevision = resolveAttentionRevision("question", q);
          const isUnread = attentionSeen[qSeenId] !== qRevision;
          const openDetail = (event) => {
            stopEvent(event);
            markAttentionSeen(qSeenId, qRevision);
            lockedOpenTabRef.current = "approval";
            setActiveTab("approval");
            setExpandedApprovalKey(entryKey);
          };
          return jsx("div", {
            className: `ast-row${isUnread ? " is-unread" : " is-read"}`,
            role: "button",
            tabIndex: 0,
            "data-ap-open": entryKey,
            "data-t3-pill-approval-row": entryKey,
            "data-t3-pill-approval-id": q.id,
            "data-t3-pill-approval-kind": "momento",
            ...(isUnread ? { "data-t3-pill-row-unread": "true" } : {}),
            onClick: openDetail,
            onKeyDown: (event) => {
              if (event?.key === "Enter" || event?.key === " ") {
                openDetail(event);
              }
            },
            children: [
              renderUnreadDotSlot(jsx, isUnread, "approval", "seen-dot"),
              jsx("span", {
                className: "ast-row-main",
                children: [
                  jsx("b", {
                    title: cardTitle,
                    children: cardTitle,
                  }, "b"),
                  renderMetaProjectLine(jsx, {
                    projectKey: qProject,
                    projectName: qProjectName,
                    iconUrl: resolveProjectIconUrl(qProject),
                    allowedIconOrigins,
                    onIconError: handleProjectIconError,
                    threadTitle: qThreadTitle,
                    extraMeta: q.issue_id || null,
                  }, "meta"),
                ],
              }, "main"),
              jsx("span", {
                className: "ast-row-meta",
                title: expiry?.expired ? "Expired" : actionBadge,
                children: expiry?.expired ? "Expired" : actionBadge,
              }, "cnt"),
            ],
          }, entryKey);
        });

        panelChildren = [
          renderApprovalHeader(totalApprovalCards),
          ...(errorMessage
            ? [jsx("div", { className: "ast-qerror", role: "alert", children: errorMessage }, "a-err")]
            : []),
          jsx("div", {
            className: "ast-list",
            "data-t3-pill-approvals-list": "true",
            children: [...hostRows, ...momentoRows],
          }, "a-compact-list"),
        ];
      } else {
        /* SINGLE APPROVAL DETAIL VIEW (with < All (N) Back-to-list control and pinned header/footer) */
        const selectedHostItems = selectedApprovalEntry.kind === "host" ? [selectedApprovalEntry.item] : EMPTY_LIST;
        const selectedMomentoItems = selectedApprovalEntry.kind === "momento" ? [selectedApprovalEntry.question] : EMPTY_LIST;
        const approvalBackBtn = jsx("button", {
          type: "button",
          className: "ast-qmeta-back",
          "data-ap-back-list": "1",
          "data-t3-pill-back-list": "true",
          onClick: (event) => {
            stopEvent(event);
            setExpandedApprovalKey(null);
          },
          children: [
            renderBackChevIcon(jsx, "bc"),
            `All (${totalApprovalCards})`,
          ],
        }, "back");
        panelChildren = [
          jsx("div", {
            className: "ast-qlist is-single",
            "data-t3-pill-approval-detail": "true",
            "data-t3-pill-approvals-list": "true",
            children: [
              ...(errorMessage
                ? [jsx("div", { className: "ast-qerror", role: "alert", children: errorMessage }, "a-err")]
                : []),
              ...(selectedHostItems.length > 0
                ? [jsx("div", {
                  className: "mo-host-ap-list",
                  children: selectedHostItems.map((item) => {
                    const key = `host:${item.requestId}`;
                    const localBusyDecision = submittingHostDecisionById[key] ?? null;
                    const busy = Boolean(submittingById[key]) || Boolean(item.isResponding);
                    const unavailable = item.canRespond === false;
                    const controlsDisabled = busy || unavailable;
                    const actions = resolveHostApprovalActions(item);
                    const itemProject = item.projectKey ?? null;
                    const rawProjectName = typeof item.projectName === "string" && item.projectName.trim()
                      ? item.projectName.trim()
                      : null;
                    const fullProjectLabel = rawProjectName || itemProject || null;
                    const displayProjectLabel = rawProjectName && rawProjectName !== itemProject
                      ? rawProjectName
                      : formatShortProject(itemProject ?? rawProjectName);
                    const rawThreadTitle = item.threadTitle ?? null;
                    const itemThreadTitle = typeof rawThreadTitle === "string" && rawThreadTitle.trim() && !isOpaqueThreadId(rawThreadTitle)
                      ? rawThreadTitle.trim()
                      : null;
                    const hostTarget = item.chatKey || item.threadId
                      ? { ...(item.chatKey ? { chatKey: item.chatKey } : {}), ...(item.threadId ? { threadId: item.threadId } : {}) }
                      : null;

                    const isDuplicateDetail = Boolean(
                      item.detail && item.command && String(item.detail).trim() === String(item.command).trim(),
                    );
                    const rawTitle = typeof item.title === "string" ? item.title.trim() : "";
                    const visibleTitleText = rawTitle || formatHostApprovalKindTitle(item.requestKind);
                    const titleScan = scanHiddenChars(visibleTitleText);
                    const appNameScan = item.appName ? scanHiddenChars(item.appName) : null;
                    const projectNameScan = displayProjectLabel ? scanHiddenChars(displayProjectLabel) : null;
                    const projectTooltipScan = fullProjectLabel ? scanHiddenChars(fullProjectLabel) : null;
                    const threadTitleScan = itemThreadTitle ? scanHiddenChars(itemThreadTitle) : null;
                    const detailScan = item.detail && !isDuplicateDetail ? scanHiddenChars(item.detail) : null;
                    const reasonScan = item.reason ? scanHiddenChars(item.reason) : null;
                    const commandScan = item.command ? scanHiddenChars(item.command) : null;
                    const renderedActions = actions.map((act) => {
                      const labelScan = scanHiddenChars(act.label);
                      const rawBtnTitle = act.scope && act.warning
                        ? `Scope: ${act.scope} - ${act.warning}`
                        : act.scope
                          ? `Scope: ${act.scope}`
                          : act.warning ?? null;
                      const btnTitleScan = rawBtnTitle ? scanHiddenChars(rawBtnTitle) : null;
                      return { act, labelScan, btnTitleScan };
                    });
                    const optionWarnings = actions
                      .filter((act) => act.warning)
                      .map((act) => ({
                        decision: act.decision,
                        labelScan: scanHiddenChars(act.label),
                        scan: scanHiddenChars(act.warning),
                      }));
                    const hasHiddenChars = Boolean(titleScan?.hasHiddenChars)
                      || Boolean(appNameScan?.hasHiddenChars)
                      || Boolean(projectNameScan?.hasHiddenChars)
                      || Boolean(projectTooltipScan?.hasHiddenChars)
                      || Boolean(threadTitleScan?.hasHiddenChars)
                      || Boolean(detailScan?.hasHiddenChars)
                      || Boolean(reasonScan?.hasHiddenChars)
                      || Boolean(commandScan?.hasHiddenChars)
                      || renderedActions.some((entry) => entry.labelScan.hasHiddenChars || Boolean(entry.btnTitleScan?.hasHiddenChars))
                      || optionWarnings.some((w) => w.scan.hasHiddenChars || w.labelScan.hasHiddenChars);

                    return jsx("div", {
                      className: "ast-qview mo-ap-card mo-host-ap-card",
                      "data-t3-host-approval-id": item.requestId,
                      "data-approval-card": "1",
                      children: [
                        jsx("div", {
                          className: "ast-qmeta",
                          children: [
                            jsx("div", {
                              className: "ast-qmeta-row",
                              children: [
                                approvalBackBtn,
                                jsx("span", {
                                  className: "ast-qmeta-title",
                                  title: scannedTextToPlainString(titleScan),
                                  children: [
                                    jsx("span", {
                                      className: "mo-ap-badge is-action",
                                      "data-t3-approval-kind-badge": "true",
                                      children: "Host approval",
                                    }, "kind"),
                                    ...(appNameScan
                                      ? [jsx("span", {
                                        className: "mo-host-ap-app",
                                        title: scannedTextToPlainString(appNameScan),
                                        children: renderScannedText(jsx, appNameScan),
                                      }, "app")]
                                      : []),
                                  ],
                                }, "title"),
                                ...(hostTarget
                                  ? [jsx("span", {
                                    className: "ast-qmeta-links",
                                    children: renderRowIconLinks(jsx, {
                                      threadTarget: hostTarget,
                                      t3Label: "Open thread in T3",
                                      onOpenThread: handleOpenThread,
                                    }, "links"),
                                  }, "hlinks")]
                                  : []),
                              ],
                            }, "row"),
                            renderMetaProjectLine(jsx, {
                              projectKey: itemProject,
                              projectName: rawProjectName,
                              iconUrl: item.projectIconUrl ?? resolveProjectIconUrl(itemProject),
                              allowedIconOrigins,
                              onIconError: handleProjectIconError,
                              threadTitle: itemThreadTitle,
                              projectNameScan,
                              projectTooltipScan,
                              threadTitleScan,
                              className: "mo-host-ap-meta-line",
                            }, "meta-line"),
                          ],
                        }, "meta"),
                        jsx("div", {
                          className: "ast-qbody mo-ap-body",
                          children: [
                            jsx("div", {
                              className: "mo-ap-heading",
                              children: [
                                jsx("div", {
                                  className: "mo-ap-title mo-host-ap-title",
                                  children: renderScannedText(jsx, titleScan),
                                }, "t"),
                                ...(detailScan
                                  ? [jsx("div", {
                                    className: "mo-ap-summary mo-host-ap-detail",
                                    children: renderScannedText(jsx, detailScan),
                                  }, "d")]
                                  : []),
                                ...(reasonScan
                                  ? [jsx("div", {
                                    className: "mo-ap-reason mo-host-ap-reason",
                                    children: renderScannedText(jsx, reasonScan),
                                  }, "r")]
                                  : []),
                              ],
                            }, "head"),
                            ...(commandScan
                              ? [jsx("pre", {
                                className: "ast-code mo-host-ap-command",
                                "data-t3-host-approval-command": "true",
                                children: jsx("code", { children: renderScannedText(jsx, commandScan) }, "c"),
                              }, "cmd")]
                              : []),
                            ...(hasHiddenChars
                              ? [jsx("div", {
                                className: "mo-host-ap-warning mo-host-ap-hidden-warning",
                                role: "alert",
                                children: "Contains hidden or control characters. Inspect carefully before approving.",
                              }, "hc-warn")]
                              : []),
                            ...optionWarnings.map(({ decision, labelScan, scan }) => {
                              const labelNodes = renderScannedText(jsx, labelScan);
                              const warnNodes = renderScannedText(jsx, scan);
                              const children = labelScan.hasHiddenChars || scan.hasHiddenChars
                                ? [
                                  ...(Array.isArray(labelNodes) ? labelNodes : [labelNodes]),
                                  ": ",
                                  ...(Array.isArray(warnNodes) ? warnNodes : [warnNodes]),
                                ]
                                : `${scannedTextToPlainString(labelScan)}: ${scannedTextToPlainString(scan)}`;
                              return jsx("div", {
                                className: "mo-host-ap-warning",
                                role: "note",
                                "data-t3-approval-warning-for": decision,
                                children,
                              }, `warn-${decision}`);
                            }),
                          ],
                        }, "body"),
                        jsx("div", {
                          className: `ast-qfoot${unavailable ? "" : " ast-qfoot-end"}`,
                          children: [
                            ...(unavailable
                              ? [jsx("span", {
                                className: "mo-host-ap-unavailable",
                                "data-t3-approval-unavailable": "true",
                                children: "Provider process is gone. Interrupt or restart the run to respond.",
                              }, "unavail")]
                              : []),
                            jsx("div", {
                              className: "ast-qfoot-btns",
                              children: renderedActions.map(({ act, labelScan, btnTitleScan }) => {
                                const btnClass = act.variant === "primary"
                                  ? "ast-btn is-primary"
                                  : act.variant === "danger"
                                    ? "ast-btn is-danger"
                                    : "ast-btn";
                                const isThisSubmitting = localBusyDecision === act.decision;
                                const btnChildren = isThisSubmitting
                                  ? act.busyLabel
                                  : item.isResponding && !localBusyDecision
                                    ? "Pending..."
                                    : renderScannedText(jsx, labelScan);
                                return jsx("button", {
                                  type: "button",
                                  className: btnClass,
                                  "data-t3-approval-decision": act.decision,
                                  "data-t3-approval-scope": act.scope ?? undefined,
                                  title: btnTitleScan ? scannedTextToPlainString(btnTitleScan) : undefined,
                                  disabled: controlsDisabled,
                                  onClick: (event) => void handleHostApprovalClick(item, act.decision, event),
                                  children: btnChildren,
                                }, act.decision);
                              }),
                            }, "btns"),
                          ],
                        }, "foot"),
                      ],
                    }, key);
                  }),
                }, "host-list")]
                : []),
              ...selectedMomentoItems.map((q) => {
                const busy = Boolean(submittingById[q.id]);
                const localApprovalDraft = readLocalApprovalReasonDraft(q.id);
                const reasonVal = Object.prototype.hasOwnProperty.call(approvalReasonsById, q.id)
                  ? approvalReasonsById[q.id]
                  : (localApprovalDraft?.cleared ? "" : (localApprovalDraft?.reason ?? ""));
                const resolvedOptions = resolveApprovalOptions(q);
                const approveOption = resolvedOptions?.approveOption ?? null;
                const denyOption = resolvedOptions?.denyOption ?? null;
                const approveLabel = approveOption?.label || "Approve";
                const denyLabel = denyOption?.label || (q.approval ? "Decline" : "Deny");
                const details = extractApprovalDetails(q.approval, q.asked_by);
                const currentCtx = contextRef.current ?? EMPTY_CONTEXT;
                const resolvedMeta = resolveApprovalMetadata(q, currentCtx);
                const renderThreadRef = (entry, keySuffix) => {
                  if (!entry) return null;
                  const text = entry.label;
                  const titleAttr = entry.isFallback && entry.rawId
                    ? `${entry.label} (${entry.rawId})`
                    : entry.label;
                  if (entry.href) {
                    return jsx("a", {
                      className: "mo-ap-thread-link",
                      href: entry.href,
                      "data-t3-approval-thread-link": "true",
                      title: titleAttr,
                      onClick: (event) => {
                        const target = entry.target ?? null;
                        const isT3Scheme = entry.href.startsWith("t3-thread://")
                          || (typeof target?.href === "string" && target.href.startsWith("t3-thread://"));
                        const hasJsTarget = Boolean(
                          isT3Scheme
                          || target?.threadId
                          || target?.chatKey
                          || (target?.environmentId && target?.threadId),
                        );
                        if (hasJsTarget) {
                          handleOpenThread(target ?? { href: entry.href }, event, { allowNativeFallback: !isT3Scheme });
                        } else {
                          event?.stopPropagation?.();
                        }
                      },
                      children: text,
                    }, keySuffix);
                  }
                  if (entry.target) {
                    return jsx("button", {
                      type: "button",
                      className: "mo-ap-thread-link is-btn",
                      "data-t3-approval-thread-link": "true",
                      title: titleAttr,
                      onClick: (event) => handleOpenThread(entry.target, event),
                      children: text,
                    }, keySuffix);
                  }
                  return jsx("span", {
                    className: "mo-ap-thread-text",
                    title: titleAttr,
                    children: text,
                  }, keySuffix);
                };
                const effectiveControls = resolveEffectiveApprovalControls(q);
                const effectiveApprovalObj = effectiveControls.length > 0
                  ? { ...(q.approval ?? {}), controls: effectiveControls }
                  : q.approval;
                const durationControl = getDurationControl(effectiveApprovalObj);
                const durationSpec = durationControl ? resolveDurationControlSpec(durationControl) : null;
                const durationLabel = durationSpec
                  ? (uiLocale === "th" && (durationSpec.label === "Time limit" || durationSpec.label === "Grant duration")
                    ? pillCopy.timeLimitLabel
                    : durationSpec.label)
                  : "";
                const selectedDurationSecs = durationSpec
                  ? (durationSecsById[q.id] ?? durationSpec.requestedSecs)
                  : null;
                const durationInputText = durationSpec
                  ? (q.id in durationInputById ? durationInputById[q.id] : formatDurationInput(selectedDurationSecs))
                  : "";
                const durationError = durationSpec
                  ? (q.id in durationErrorById ? durationErrorById[q.id] : validateDurationValue(selectedDurationSecs, durationSpec))
                  : null;
                const sliderIndex = durationSpec
                  ? nearestStopIndex(durationSpec.stops, selectedDurationSecs)
                  : 0;
                const memoryControl = getMemoryControl(effectiveApprovalObj);
                const memorySpec = memoryControl ? resolveMemoryControlSpec(memoryControl) : null;
                const selectedMemoryBytes = memorySpec
                  ? (memoryBytesById[q.id] ?? memorySpec.requestedBytes)
                  : null;
                const memorySliderIndex = memorySpec
                  ? nearestStopIndex(memorySpec.stops, selectedMemoryBytes)
                  : 0;
                const memoryInputText = memorySpec
                  ? (q.id in memoryInputById ? memoryInputById[q.id] : formatBytesAsGibInput(selectedMemoryBytes))
                  : "";
                const memoryError = memorySpec && q.id in memoryErrorById ? memoryErrorById[q.id] : null;
                const cpuControl = getCpuControl(effectiveApprovalObj);
                const cpuSpec = cpuControl ? resolveCpuControlSpec(cpuControl) : null;
                const selectedCpuMillis = cpuSpec
                  ? (cpuMillisById[q.id] ?? cpuSpec.requestedMilli)
                  : null;
                const cpuSliderIndex = cpuSpec
                  ? nearestStopIndex(cpuSpec.stops, selectedCpuMillis)
                  : 0;
                const cpuInputText = cpuSpec
                  ? (q.id in cpuInputById ? cpuInputById[q.id] : formatMillisAsCoresInput(selectedCpuMillis))
                  : "";
                const cpuError = cpuSpec && q.id in cpuErrorById ? cpuErrorById[q.id] : null;
                const grantScopeControl = getGrantScopeControl(effectiveApprovalObj);
                const grantScopeSpec = grantScopeControl ? resolveGrantScopeControlSpec(grantScopeControl) : null;
                const storedGrantScope = grantScopeById[q.id];
                const selectedGrantScope = grantScopeSpec
                  ? (storedGrantScope && grantScopeSpec.options.includes(storedGrantScope)
                    ? storedGrantScope
                    : grantScopeSpec.defaultScope)
                  : null;
                const grantScopeLabel = grantScopeSpec
                  ? (uiLocale === "th" && (grantScopeSpec.label === "Grant scope" || grantScopeSpec.label === "Scope")
                    ? getGrantScopeHeading(uiLocale)
                    : grantScopeSpec.label)
                  : "";
                const grantScopeHelper = grantScopeSpec && selectedGrantScope
                  ? getGrantScopeHelper(selectedGrantScope, uiLocale, { hasDuration: Boolean(durationSpec) })
                  : null;
                const secretIntakeSpec = extractSecretIntakeControl(q);
                const secretCopy = getSecretIntakeCopy(uiLocale);
                const secretIntakeExpiry = secretIntakeSpec
                  ? formatExpiryCountdown(secretIntakeSpec.expires_at, effectiveNowMs)
                  : null;
                const decidedSecretReceiptId = getRecordedSecretReceiptId(q);
                const pendingSecretReceiptId = secretIntakeSpec
                  ? (pendingSecretReceipts.get(q.id) ?? secretReceiptsById[q.id] ?? null)
                  : null;
                const activeSecretReceiptId = decidedSecretReceiptId ?? pendingSecretReceiptId;
                const secretInputValue = secretValuesById[q.id] ?? "";
                const secretFileMeta = secretFileMetaById[q.id] ?? null;
                const secretRevealed = Boolean(secretRevealedById[q.id]);
                const secretFileError = secretFileErrorById[q.id] ?? null;
                const secretApproveBlocked = Boolean(
                  secretIntakeSpec && !activeSecretReceiptId && (
                    !secretIntakeSpec.validUrl
                    || secretIntakeExpiry?.expired
                    || Boolean(secretFileError)
                  ),
                );
                const keylineAccent = grantScopeSpec
                  ? "acc-violet"
                  : (memorySpec || cpuSpec)
                    ? "acc-red"
                    : durationSpec
                      ? "acc-amber"
                      : "acc-blue";
                const binaryPromptText = !q.approval && typeof q.prompts?.[0]?.prompt === "string" && q.prompts[0].prompt.trim()
                  ? q.prompts[0].prompt.trim()
                  : "";
                const cardTitle = q.approval?.title || q.title || pillCopy.approvalFallbackTitle;
                const fullLineageChain = resolvedMeta.lineage.length > 0
                  ? (resolvedMeta.thread ? [...resolvedMeta.lineage, resolvedMeta.thread] : resolvedMeta.lineage)
                  : EMPTY_LIST;
                const rawSummaryText = q.approval?.summary || q.context || "";
                const summaryText = (resolvedMeta.lineage.length > 0 || resolvedMeta.thread)
                  ? stripRedundantThreadLineageLines(rawSummaryText, {
                    hasStructuredAncestors: resolvedMeta.lineage.length > 0,
                  })
                  : rawSummaryText;
                const approvalReasonText = typeof q.approval?.reason === "string" && q.approval.reason.trim()
                  ? q.approval.reason.trim()
                  : "";
                const optionDescriptions = !q.approval
                  ? [
                    ...(approveOption?.description ? [{ label: approveLabel, description: approveOption.description }] : []),
                    ...(denyOption?.description ? [{ label: denyLabel, description: denyOption.description }] : []),
                  ]
                  : EMPTY_LIST;
                const qProject = resolvedMeta.project?.projectKey ?? resolvedMeta.project?.projectName ?? null;
                const qProjectName = resolvedMeta.project?.projectName ?? null;
                const qThreadTitle = resolveQuestionThreadLabel(q, currentCtx.threadTitles ?? EMPTY_CONTEXT, currentCtx);
                const qThreadTarget = resolveQuestionThreadTarget(q, currentCtx);
                const qMomentoHref = buildCanonicalQuestionUrl(momentoOrigin, q.id);
                const actionBadge = q.approval?.action ? formatActionBadge(q.approval.action) : pillCopy.approvalBadge;
                const scopeLabel = grantScopeSpec && selectedGrantScope
                  ? getGrantScopeOptionLabel(selectedGrantScope, uiLocale)
                  : (q.approval
                    ? formatGrantScope(q.approval.grant_scope ?? q.approval.scope)
                    : null);
                const expiryRaw = getApprovalExpiryValue(q);
                const expiry = (q.approval || (expiryRaw !== null && expiryRaw !== undefined && expiryRaw !== ""))
                  ? formatExpiryCountdown(expiryRaw, effectiveNowMs)
                  : null;

                return jsx("div", {
                  className: `ast-qview mo-ap-card mo-keyline-card ${keylineAccent}`,
                  "data-t3-momento-approval-id": q.id,
                  "data-approval-card": "1",
                  "data-keyline-card": "true",
                  children: [
                    jsx("div", {
                      className: "ast-qmeta",
                      "data-t3-pill-breadcrumb": "true",
                      children: [
                        jsx("div", {
                          className: "ast-qmeta-row",
                          children: [
                            approvalBackBtn,
                            jsx("span", {
                              className: "ast-qmeta-title",
                              title: cardTitle,
                              children: cardTitle,
                            }, "title"),
                            jsx("span", {
                              className: "ast-qmeta-links",
                              children: renderRowIconLinks(jsx, {
                                momentoHref: qMomentoHref,
                                momentoLabel: "Open approval in Momento",
                                threadTarget: qThreadTarget,
                                t3Label: "Open thread in T3",
                                onOpenThread: handleOpenThread,
                              }, "links"),
                            }, "mlinks"),
                          ],
                        }, "row"),
                        renderMetaProjectLine(jsx, {
                          projectKey: qProject,
                          projectName: qProjectName,
                          iconUrl: resolveProjectIconUrl(qProject),
                          allowedIconOrigins,
                          onIconError: handleProjectIconError,
                          threadTitle: qThreadTitle,
                          className: "mo-ap-meta-line",
                        }, "meta-line"),
                      ],
                    }, "meta"),
                    jsx("div", {
                      className: "ast-qbody mo-ap-body",
                      children: [
                        ...(q.approval || expiry
                          ? [jsx("div", {
                            className: "mo-ap-badges",
                            children: [
                              ...(q.approval
                                ? [jsx("span", { className: "mo-ap-badge is-action", children: actionBadge }, "action")]
                                : []),
                              ...(scopeLabel
                                ? [jsx("span", { className: "mo-ap-badge", "data-ap-scope": "1", children: scopeLabel }, "scope")]
                                : []),
                              ...(expiry
                                ? [jsx("span", {
                                  className: `mo-ap-expiry${expiry.expired ? " is-expired" : expiry.urgent ? " is-urgent" : ""}`,
                                  "data-ap-expiry": "1",
                                  ...(!expiry.expired && expiryRaw !== null && expiryRaw !== undefined && expiryRaw !== ""
                                    ? {
                                      "data-t3-live-clock": "expiry",
                                      "data-t3-live-expires": typeof expiryRaw === "number" && Number.isFinite(expiryRaw) && Math.abs(expiryRaw) <= 8_640_000_000_000_000
                                        ? new Date(expiryRaw).toISOString()
                                        : String(expiryRaw),
                                    }
                                    : {}),
                                  children: expiry.label,
                                }, "expiry")]
                                : []),
                            ],
                          }, "badges")]
                          : []),
                        jsx("div", {
                          className: "mo-ap-heading",
                          children: [
                            jsx("div", { className: "mo-ap-title", children: cardTitle }, "t"),
                            ...(summaryText
                              ? [jsx("div", { className: "mo-ap-summary", children: renderQuestionMarkdown(jsx, summaryText, { momentoOrigin, onOpenThread: handleOpenThread }) }, "s")]
                              : []),
                            ...(approvalReasonText
                              ? [jsx("div", { className: "mo-ap-reason", children: renderQuestionMarkdown(jsx, approvalReasonText, { momentoOrigin, onOpenThread: handleOpenThread }) }, "r")]
                              : []),
                            ...(binaryPromptText
                              ? [jsx("div", {
                                className: "mo-ap-summary",
                                "data-t3-approval-prompt": "true",
                                children: renderQuestionMarkdown(jsx, binaryPromptText, { momentoOrigin, onOpenThread: handleOpenThread }),
                              }, "bp")]
                              : []),
                          ],
                        }, "head"),
                        ...(optionDescriptions.length > 0
                          ? [jsx("dl", {
                            className: "mo-ap-meta-grid",
                            "data-t3-approval-option-descriptions": "true",
                            children: optionDescriptions.map((opt) => jsx("div", {
                              className: "mo-ap-meta-item",
                              children: [
                                jsx("dt", { children: opt.label }, "dt"),
                                jsx("dd", {
                                  children: renderQuestionMarkdown(jsx, opt.description, {
                                    inline: true, momentoOrigin, onOpenThread: handleOpenThread,
                                  }),
                                }, "dd"),
                              ],
                            }, opt.label)),
                          }, "opt-descs")]
                          : []),
                        ...(resolvedMeta.project || resolvedMeta.thread || resolvedMeta.lineage.length > 0
                          ? [jsx("dl", {
                            className: "mo-ap-meta-grid mo-ap-context-grid",
                            "data-t3-approval-context": "true",
                            children: [
                              ...(resolvedMeta.project
                                ? [jsx("div", {
                                  className: "mo-ap-meta-item",
                                  "data-t3-approval-project": "true",
                                  children: [
                                    jsx("dt", { children: "Project" }, "dt"),
                                    jsx("dd", {
                                      className: "mo-ap-meta-val-human mo-ap-meta-val-with-icon",
                                      title: resolvedMeta.project.projectName || resolvedMeta.project.projectKey || undefined,
                                      children: [
                                        renderProjectIcon(jsx, {
                                          projectKey: qProject ?? resolvedMeta.project.displayLabel ?? "",
                                          iconUrl: resolveProjectIconUrl(qProject),
                                          allowedIconOrigins,
                                          onIconError: handleProjectIconError,
                                          size: "xs",
                                          className: "mo-ap-meta-project-icon",
                                        }, "proj-icon"),
                                        jsx("span", {
                                          className: "mo-ap-meta-val-text",
                                          children: resolvedMeta.project.displayLabel,
                                        }, "proj-label"),
                                      ],
                                    }, "dd"),
                                  ],
                                }, "meta-project")]
                                : []),
                              ...(fullLineageChain.length > 0
                                ? [jsx("div", {
                                  className: "mo-ap-meta-item",
                                  "data-t3-approval-lineage": "true",
                                  children: [
                                    jsx("dt", { children: pillCopy.threadLineage }, "dt"),
                                    jsx("dd", {
                                      className: "mo-ap-meta-val-human mo-ap-meta-val-with-icon mo-ap-lineage-chain",
                                      children: [
                                        ...(qProject || resolvedMeta.project?.displayLabel
                                          ? [renderProjectIcon(jsx, {
                                            projectKey: qProject ?? resolvedMeta.project?.displayLabel ?? "",
                                            iconUrl: resolveProjectIconUrl(qProject),
                                            allowedIconOrigins,
                                            onIconError: handleProjectIconError,
                                            size: "xs",
                                            className: "mo-ap-meta-project-icon",
                                          }, "lin-proj-icon")]
                                          : []),
                                        jsx("span", {
                                          className: "mo-ap-lineage-crumbs",
                                          children: fullLineageChain.flatMap((entry, idx) => {
                                            const nodes = [renderThreadRef(entry, `lin-${idx}`)];
                                            if (idx < fullLineageChain.length - 1) {
                                              nodes.push(jsx("span", {
                                                className: "mo-ap-lineage-sep",
                                                "aria-hidden": "true",
                                                children: " / ",
                                              }, `lin-sep-${idx}`));
                                            }
                                            return nodes;
                                          }),
                                        }, "lin-crumbs"),
                                      ],
                                    }, "dd"),
                                  ],
                                }, "meta-lineage")]
                                : resolvedMeta.thread
                                  ? [jsx("div", {
                                    className: "mo-ap-meta-item",
                                    "data-t3-approval-thread": "true",
                                    children: [
                                      jsx("dt", { children: "Thread" }, "dt"),
                                      jsx("dd", {
                                        className: "mo-ap-meta-val-human",
                                        children: renderThreadRef(resolvedMeta.thread, "thr-ref"),
                                      }, "dd"),
                                    ],
                                  }, "meta-thread")]
                                  : []),
                            ],
                          }, "context-details")]
                          : []),
                        ...(details.length > 0
                          ? [jsx("dl", {
                            className: "mo-ap-meta-grid",
                            "data-t3-approval-details": "true",
                            children: details.map((row, idx) => jsx("div", {
                              className: "mo-ap-meta-item",
                              children: [
                                jsx("dt", { children: row.label }, "dt"),
                                jsx("dd", { children: row.value }, "dd"),
                              ],
                            }, `${row.label}-${idx}`)),
                          }, "details")]
                          : []),
                        ...(resolvedMeta.technicalDetails.length > 0
                          ? [jsx("details", {
                            className: "mo-ap-tech-details",
                            "data-t3-approval-technical-details": "true",
                            children: [
                              jsx("summary", {
                                className: "mo-ap-tech-summary",
                                children: pillCopy.technicalDetails,
                              }, "summary"),
                              jsx("dl", {
                                className: "mo-ap-meta-grid mo-ap-tech-grid",
                                children: resolvedMeta.technicalDetails.map((row, idx) => jsx("div", {
                                  className: "mo-ap-meta-item",
                                  children: [
                                    jsx("dt", { children: row.label }, "dt"),
                                    jsx("dd", { children: row.value }, "dd"),
                                  ],
                                }, `tech-${row.label}-${idx}`)),
                              }, "tech-dl"),
                            ],
                          }, "tech-details")]
                          : []),
                        ...(durationSpec || memorySpec || cpuSpec
                          ? [jsx("div", {
                            className: "mo-ap-controls is-keyline",
                            children: [
                              ...(durationSpec
                                ? [jsx("div", {
                                  className: "mo-ap-control is-keyline",
                                  "data-t3-duration-control": q.id,
                                  onClick: (event) => { event?.stopPropagation?.(); },
                                  onKeyDown: (event) => { event?.stopPropagation?.(); },
                                  children: [
                                    jsx("div", {
                                      className: "mo-ap-control-head",
                                      children: [
                                        jsx("span", { className: "mo-ap-control-label", children: durationLabel }, "dlbl"),
                                        jsx("span", {
                                          className: "mo-ap-control-readout",
                                          children: [
                                            jsx("span", {
                                              className: "mo-ap-control-val",
                                              "data-t3-duration-badge": q.id,
                                              "data-t3-duration-value": String(selectedDurationSecs),
                                              children: formatDurationLabel(selectedDurationSecs),
                                            }, "dval"),
                                          ],
                                        }, "readout"),
                                      ],
                                    }, "dur-header"),
                                    jsx("div", {
                                      className: "mo-ap-dur-inline",
                                      children: [
                                        jsx("div", {
                                          className: "mo-ap-dur-pills",
                                          "data-t3-duration-pills": q.id,
                                          children: durationSpec.stops.map((stopSecs) => {
                                            const active = stopSecs === selectedDurationSecs;
                                            return jsx("button", {
                                              type: "button",
                                              className: `mo-ap-dur-pill${active ? " is-selected" : ""}`,
                                              "data-t3-duration-pill": String(stopSecs),
                                              disabled: busy,
                                              onClick: (event) => {
                                                stopEvent(event);
                                                setDurationSecsById((prev) => ({ ...prev, [q.id]: stopSecs }));
                                                setDurationInputById((prev) => ({ ...prev, [q.id]: formatDurationInput(stopSecs) }));
                                                setDurationErrorById((prev) => ({ ...prev, [q.id]: null }));
                                              },
                                              children: formatDurationInput(stopSecs),
                                            }, `dur-pill-${stopSecs}`);
                                          }),
                                        }, "dur-pills"),
                                        ...(durationSpec.allowCustom
                                          ? [jsx("input", {
                                            type: "text",
                                            className: `mo-ap-input mo-ap-duration-input${durationError ? " is-invalid" : ""}`,
                                            "data-t3-duration-input": q.id,
                                            "aria-label": pillCopy.customDurationLabel,
                                            disabled: busy,
                                            placeholder: pillCopy.customDurationPlaceholder,
                                            value: durationInputText,
                                            onChange: (event) => {
                                              const val = event?.target?.value ?? "";
                                              setDurationInputById((prev) => ({ ...prev, [q.id]: val }));
                                              const parsed = parseCustomDurationInput(val, {
                                                minSecs: durationSpec.minSecs,
                                                maxSecs: durationSpec.maxSecs,
                                                allowCustom: durationSpec.allowCustom,
                                                allowedSecs: durationSpec.stops,
                                              });
                                              if (parsed.ok) {
                                                setDurationSecsById((prev) => ({ ...prev, [q.id]: parsed.secs }));
                                                setDurationErrorById((prev) => ({ ...prev, [q.id]: null }));
                                              } else {
                                                setDurationErrorById((prev) => ({ ...prev, [q.id]: parsed.error }));
                                              }
                                            },
                                            onKeyDown: (event) => { event?.stopPropagation?.(); },
                                          }, "custom-input")]
                                          : []),
                                      ],
                                    }, "dur-inline"),
                                    jsx("input", {
                                      type: "range",
                                      className: "mo-ap-range",
                                      "data-t3-duration-slider": q.id,
                                      "aria-label": pillCopy.durationSliderLabel,
                                      "aria-valuetext": formatDurationLabel(selectedDurationSecs),
                                      min: 0,
                                      max: Math.max(0, durationSpec.stops.length - 1),
                                      step: 1,
                                      disabled: busy,
                                      value: sliderIndex,
                                      onChange: (event) => {
                                        const rawIdx = Number.parseInt(String(event?.target?.value ?? ""), 10);
                                        const clampedIdx = Number.isFinite(rawIdx)
                                          ? Math.max(0, Math.min(durationSpec.stops.length - 1, rawIdx))
                                          : 0;
                                        const nextSecs = durationSpec.stops[clampedIdx];
                                        if (typeof nextSecs === "number" && Number.isFinite(nextSecs)) {
                                          setDurationSecsById((prev) => ({ ...prev, [q.id]: nextSecs }));
                                          setDurationInputById((prev) => ({ ...prev, [q.id]: formatDurationInput(nextSecs) }));
                                          setDurationErrorById((prev) => ({ ...prev, [q.id]: null }));
                                        }
                                      },
                                      onKeyDown: (event) => { event?.stopPropagation?.(); },
                                    }, "dur-slider"),
                                    jsx("div", {
                                      className: "mo-ap-range-meta",
                                      children: [
                                        jsx("span", { children: formatDurationLabel(durationSpec.sliderMinSecs) }, "min"),
                                        jsx("span", { children: `${pillCopy.requestedPrefix}: ${formatDurationLabel(durationSpec.requestedSecs)}` }, "req"),
                                        jsx("span", { children: formatDurationLabel(durationSpec.sliderMaxSecs) }, "max"),
                                      ],
                                    }, "dur-bounds"),
                                    ...(durationError
                                      ? [jsx("div", {
                                        className: "mo-ap-control-error",
                                        role: "alert",
                                        "data-t3-duration-error": q.id,
                                        children: durationError,
                                      }, "dur-err")]
                                      : []),
                                  ],
                                }, "duration-control")]
                                : []),
                              ...(memorySpec
                                ? [jsx("div", {
                                  className: "mo-ap-control is-keyline",
                                  "data-t3-memory-control": q.id,
                                  onClick: (event) => { event?.stopPropagation?.(); },
                                  onKeyDown: (event) => { event?.stopPropagation?.(); },
                                  children: [
                                    jsx("div", {
                                      className: "mo-ap-control-head",
                                      children: [
                                        jsx("span", { className: "mo-ap-control-label", children: memorySpec.label }, "mlbl"),
                                        jsx("span", {
                                          className: "mo-ap-control-readout",
                                          children: [
                                            jsx("span", {
                                              className: "mo-ap-control-val",
                                              "data-t3-memory-badge": q.id,
                                              "data-t3-memory-value": String(selectedMemoryBytes),
                                              children: formatBytes(selectedMemoryBytes) ?? `${selectedMemoryBytes} B`,
                                            }, "mval"),
                                            jsx("input", {
                                              type: "text",
                                              inputMode: "decimal",
                                              className: `mo-ap-input mo-ap-resource-input${memoryError ? " is-invalid" : ""}`,
                                              "data-t3-memory-input": q.id,
                                              "aria-label": pillCopy.memoryInputLabel,
                                              "aria-invalid": memoryError ? "true" : "false",
                                              disabled: busy,
                                              value: memoryInputText,
                                              onChange: (event) => {
                                                const nextRaw = String(event?.target?.value ?? "");
                                                setMemoryInputById((prev) => ({ ...prev, [q.id]: nextRaw }));
                                                const trimmed = nextRaw.trim();
                                                if (!trimmed) {
                                                  setMemoryErrorById((prev) => ({ ...prev, [q.id]: pillCopy.resourceNumberInvalid }));
                                                  return;
                                                }
                                                const parsed = parseGibInputToBytes(
                                                  nextRaw,
                                                  {
                                                    minBytes: memorySpec.minBytes,
                                                    maxBytes: memorySpec.maxBytes,
                                                    stepBytes: memorySpec.stepBytes,
                                                    requestedBytes: memorySpec.requestedBytes,
                                                    stops: memorySpec.stops,
                                                    hasOptions: memorySpec.hasOptions,
                                                  },
                                                  { snap: true },
                                                );
                                                if (parsed.ok) {
                                                  suppressNextApproveRef.current.delete(q.id);
                                                  approvePointerDownRef.current.delete(q.id);
                                                  setMemoryBytesById((prev) => ({ ...prev, [q.id]: parsed.value }));
                                                  setMemoryErrorById((prev) => ({ ...prev, [q.id]: null }));
                                                } else if (parsed.reason === "range") {
                                                  const fmtMin = formatBytes(memorySpec.minBytes) ?? `${memorySpec.minBytes} B`;
                                                  const fmtMax = formatBytes(memorySpec.maxBytes) ?? `${memorySpec.maxBytes} B`;
                                                  setMemoryErrorById((prev) => ({
                                                    ...prev,
                                                    [q.id]: pillCopy.resourceRangeError(fmtMin, fmtMax),
                                                  }));
                                                } else {
                                                  setMemoryErrorById((prev) => ({
                                                    ...prev,
                                                    [q.id]: pillCopy.resourceNumberInvalid,
                                                  }));
                                                }
                                              },
                                              onBlur: (event) => {
                                                if (!(q.id in memoryInputById)) return;
                                                const rawInput = memoryInputById[q.id];
                                                const parsed = parseGibInputToBytes(
                                                  rawInput,
                                                  {
                                                    minBytes: memorySpec.minBytes,
                                                    maxBytes: memorySpec.maxBytes,
                                                    stepBytes: memorySpec.stepBytes,
                                                    requestedBytes: memorySpec.requestedBytes,
                                                    stops: memorySpec.stops,
                                                    hasOptions: memorySpec.hasOptions,
                                                  },
                                                  { clamp: true, snap: true },
                                                );
                                                const committed = parsed.ok ? parsed.value : selectedMemoryBytes;
                                                const changedByClampOrSnap = !parsed.ok || parsed.clamped || parsed.snapped;
                                                if (changedByClampOrSnap) {
                                                  const related = event?.relatedTarget;
                                                  const blurredToApprove = approvePointerDownRef.current.has(q.id)
                                                    || related?.getAttribute?.("data-t3-momento-decision") === "approved"
                                                    || Boolean(related?.closest?.('[data-t3-momento-decision="approved"]'));
                                                  if (blurredToApprove) {
                                                    suppressNextApproveRef.current.add(q.id);
                                                  }
                                                  const fmtMem = formatBytes(committed) ?? `${committed} B`;
                                                  setApprovalError({
                                                    key: `momento:${q.id}`,
                                                    message: pillCopy.resourceAdjustedNotice(pillCopy.memoryLabel, fmtMem),
                                                  });
                                                }
                                                setMemoryBytesById((prev) => ({ ...prev, [q.id]: committed }));
                                                setMemoryInputById((prev) => {
                                                  if (!(q.id in prev)) return prev;
                                                  const next = { ...prev };
                                                  delete next[q.id];
                                                  return next;
                                                });
                                                setMemoryErrorById((prev) => ({ ...prev, [q.id]: null }));
                                              },
                                              onKeyDown: (event) => { event?.stopPropagation?.(); },
                                            }, "minput"),
                                            jsx("span", { className: "mo-ap-resource-unit", children: "GiB" }, "munit"),
                                          ],
                                        }, "mreadout"),
                                      ],
                                    }, "mem-header"),
                                    jsx("div", {
                                      className: "mo-ap-slider-row",
                                      children: [
                                        jsx("button", {
                                          type: "button",
                                          className: "mo-ap-step-btn",
                                          "data-t3-memory-dec": q.id,
                                          "aria-label": pillCopy.decrease(pillCopy.memoryLabel),
                                          disabled: busy || memorySliderIndex <= 0,
                                          onClick: (event) => {
                                            event?.stopPropagation?.();
                                            const nextIdx = Math.max(0, memorySliderIndex - 1);
                                            const nextBytes = memorySpec.stops[nextIdx];
                                            if (typeof nextBytes === "number" && Number.isFinite(nextBytes) && nextBytes > 0) {
                                              suppressNextApproveRef.current.delete(q.id);
                                              setMemoryBytesById((prev) => ({ ...prev, [q.id]: nextBytes }));
                                              setMemoryInputById((prev) => {
                                                if (!(q.id in prev)) return prev;
                                                const next = { ...prev };
                                                delete next[q.id];
                                                return next;
                                              });
                                              setMemoryErrorById((prev) => ({ ...prev, [q.id]: null }));
                                            }
                                          },
                                          children: "−",
                                        }, "mdec"),
                                        jsx("input", {
                                          type: "range",
                                          className: "mo-ap-range",
                                          "data-t3-memory-slider": q.id,
                                          "aria-label": pillCopy.memorySliderLabel,
                                          "aria-valuetext": formatBytes(selectedMemoryBytes) ?? `${selectedMemoryBytes} B`,
                                          min: 0,
                                          max: Math.max(0, memorySpec.stops.length - 1),
                                          step: 1,
                                          disabled: busy,
                                          value: memorySliderIndex,
                                          onChange: (event) => {
                                            const rawIdx = Number.parseInt(String(event?.target?.value ?? ""), 10);
                                            const clampedIdx = Number.isFinite(rawIdx)
                                              ? Math.max(0, Math.min(memorySpec.stops.length - 1, rawIdx))
                                              : 0;
                                            const nextBytes = memorySpec.stops[clampedIdx];
                                            if (typeof nextBytes === "number" && Number.isFinite(nextBytes) && nextBytes > 0) {
                                              suppressNextApproveRef.current.delete(q.id);
                                              setMemoryBytesById((prev) => ({ ...prev, [q.id]: nextBytes }));
                                              setMemoryInputById((prev) => {
                                                if (!(q.id in prev)) return prev;
                                                const next = { ...prev };
                                                delete next[q.id];
                                                return next;
                                              });
                                              setMemoryErrorById((prev) => ({ ...prev, [q.id]: null }));
                                            }
                                          },
                                          onKeyDown: (event) => { event?.stopPropagation?.(); },
                                        }, "mem-slider"),
                                        jsx("button", {
                                          type: "button",
                                          className: "mo-ap-step-btn",
                                          "data-t3-memory-inc": q.id,
                                          "aria-label": pillCopy.increase(pillCopy.memoryLabel),
                                          disabled: busy || memorySliderIndex >= memorySpec.stops.length - 1,
                                          onClick: (event) => {
                                            event?.stopPropagation?.();
                                            const nextIdx = Math.min(memorySpec.stops.length - 1, memorySliderIndex + 1);
                                            const nextBytes = memorySpec.stops[nextIdx];
                                            if (typeof nextBytes === "number" && Number.isFinite(nextBytes) && nextBytes > 0) {
                                              suppressNextApproveRef.current.delete(q.id);
                                              setMemoryBytesById((prev) => ({ ...prev, [q.id]: nextBytes }));
                                              setMemoryInputById((prev) => {
                                                if (!(q.id in prev)) return prev;
                                                const next = { ...prev };
                                                delete next[q.id];
                                                return next;
                                              });
                                              setMemoryErrorById((prev) => ({ ...prev, [q.id]: null }));
                                            }
                                          },
                                          children: "+",
                                        }, "minc"),
                                      ],
                                    }, "mem-row"),
                                    jsx("div", {
                                      className: "mo-ap-range-meta",
                                      children: [
                                        jsx("span", { children: formatBytes(memorySpec.sliderMinBytes) ?? `${memorySpec.sliderMinBytes} B` }, "min"),
                                        jsx("span", { children: `${pillCopy.requestedPrefix}: ${formatBytes(memorySpec.requestedBytes) ?? `${memorySpec.requestedBytes} B`}` }, "req"),
                                        jsx("span", { children: formatBytes(memorySpec.sliderMaxBytes) ?? `${memorySpec.sliderMaxBytes} B` }, "max"),
                                      ],
                                    }, "mem-bounds"),
                                    ...(memoryError
                                      ? [jsx("div", {
                                        className: "mo-ap-control-error",
                                        role: "alert",
                                        "data-t3-memory-error": q.id,
                                        children: memoryError,
                                      }, "mem-err")]
                                      : []),
                                  ],
                                }, "memory-control")]
                                : []),
                              ...(cpuSpec
                                ? [jsx("div", {
                                  className: "mo-ap-control is-keyline",
                                  "data-t3-cpu-control": q.id,
                                  onClick: (event) => { event?.stopPropagation?.(); },
                                  onKeyDown: (event) => { event?.stopPropagation?.(); },
                                  children: [
                                    jsx("div", {
                                      className: "mo-ap-control-head",
                                      children: [
                                        jsx("span", { className: "mo-ap-control-label", children: cpuSpec.label }, "clbl"),
                                        jsx("span", {
                                          className: "mo-ap-control-readout",
                                          children: [
                                            jsx("span", {
                                              className: "mo-ap-control-val",
                                              "data-t3-cpu-badge": q.id,
                                              "data-t3-cpu-value": String(selectedCpuMillis),
                                              children: formatCpuCoresLabel(selectedCpuMillis) ?? `${selectedCpuMillis}m`,
                                            }, "cval"),
                                            jsx("input", {
                                              type: "text",
                                              inputMode: "decimal",
                                              className: `mo-ap-input mo-ap-resource-input${cpuError ? " is-invalid" : ""}`,
                                              "data-t3-cpu-input": q.id,
                                              "aria-label": pillCopy.cpuInputLabel,
                                              "aria-invalid": cpuError ? "true" : "false",
                                              disabled: busy,
                                              value: cpuInputText,
                                              onChange: (event) => {
                                                const nextRaw = String(event?.target?.value ?? "");
                                                setCpuInputById((prev) => ({ ...prev, [q.id]: nextRaw }));
                                                const trimmed = nextRaw.trim();
                                                if (!trimmed) {
                                                  setCpuErrorById((prev) => ({ ...prev, [q.id]: pillCopy.resourceNumberInvalid }));
                                                  return;
                                                }
                                                const parsed = parseCoresInputToMillis(
                                                  nextRaw,
                                                  {
                                                    minMilli: cpuSpec.minMilli,
                                                    maxMilli: cpuSpec.maxMilli,
                                                    stepMilli: cpuSpec.stepMilli,
                                                    requestedMilli: cpuSpec.requestedMilli,
                                                    stops: cpuSpec.stops,
                                                    hasOptions: cpuSpec.hasOptions,
                                                  },
                                                  { snap: true },
                                                );
                                                if (parsed.ok) {
                                                  suppressNextApproveRef.current.delete(q.id);
                                                  approvePointerDownRef.current.delete(q.id);
                                                  setCpuMillisById((prev) => ({ ...prev, [q.id]: parsed.value }));
                                                  setCpuErrorById((prev) => ({ ...prev, [q.id]: null }));
                                                } else if (parsed.reason === "range") {
                                                  const fmtMin = `${formatMillisAsCoresInput(cpuSpec.minMilli) || "0"} ${pillCopy.coresUnitLabel}`;
                                                  const fmtMax = `${formatMillisAsCoresInput(cpuSpec.maxMilli) || "0"} ${pillCopy.coresUnitLabel}`;
                                                  setCpuErrorById((prev) => ({
                                                    ...prev,
                                                    [q.id]: pillCopy.resourceRangeError(fmtMin, fmtMax),
                                                  }));
                                                } else {
                                                  setCpuErrorById((prev) => ({
                                                    ...prev,
                                                    [q.id]: pillCopy.resourceNumberInvalid,
                                                  }));
                                                }
                                              },
                                              onBlur: (event) => {
                                                if (!(q.id in cpuInputById)) return;
                                                const rawInput = cpuInputById[q.id];
                                                const parsed = parseCoresInputToMillis(
                                                  rawInput,
                                                  {
                                                    minMilli: cpuSpec.minMilli,
                                                    maxMilli: cpuSpec.maxMilli,
                                                    stepMilli: cpuSpec.stepMilli,
                                                    requestedMilli: cpuSpec.requestedMilli,
                                                    stops: cpuSpec.stops,
                                                    hasOptions: cpuSpec.hasOptions,
                                                  },
                                                  { clamp: true, snap: true },
                                                );
                                                const committed = parsed.ok ? parsed.value : selectedCpuMillis;
                                                const changedByClampOrSnap = !parsed.ok || parsed.clamped || parsed.snapped;
                                                if (changedByClampOrSnap) {
                                                  const related = event?.relatedTarget;
                                                  const blurredToApprove = approvePointerDownRef.current.has(q.id)
                                                    || related?.getAttribute?.("data-t3-momento-decision") === "approved"
                                                    || Boolean(related?.closest?.('[data-t3-momento-decision="approved"]'));
                                                  if (blurredToApprove) {
                                                    suppressNextApproveRef.current.add(q.id);
                                                  }
                                                  const fmtCpu = formatCpuCoresLabel(committed) ?? `${committed}m`;
                                                  setApprovalError({
                                                    key: `momento:${q.id}`,
                                                    message: pillCopy.resourceAdjustedNotice(pillCopy.cpuLabel, fmtCpu),
                                                  });
                                                }
                                                setCpuMillisById((prev) => ({ ...prev, [q.id]: committed }));
                                                setCpuInputById((prev) => {
                                                  if (!(q.id in prev)) return prev;
                                                  const next = { ...prev };
                                                  delete next[q.id];
                                                  return next;
                                                });
                                                setCpuErrorById((prev) => ({ ...prev, [q.id]: null }));
                                              },
                                              onKeyDown: (event) => { event?.stopPropagation?.(); },
                                            }, "cinput"),
                                            jsx("span", { className: "mo-ap-resource-unit", children: pillCopy.coresUnitLabel }, "cunit"),
                                          ],
                                        }, "creadout"),
                                      ],
                                    }, "cpu-header"),
                                    jsx("div", {
                                      className: "mo-ap-slider-row",
                                      children: [
                                        jsx("button", {
                                          type: "button",
                                          className: "mo-ap-step-btn",
                                          "data-t3-cpu-dec": q.id,
                                          "aria-label": pillCopy.decrease(pillCopy.cpuLabel),
                                          disabled: busy || cpuSliderIndex <= 0,
                                          onClick: (event) => {
                                            event?.stopPropagation?.();
                                            const nextIdx = Math.max(0, cpuSliderIndex - 1);
                                            const nextMilli = cpuSpec.stops[nextIdx];
                                            if (typeof nextMilli === "number" && Number.isFinite(nextMilli) && nextMilli > 0) {
                                              suppressNextApproveRef.current.delete(q.id);
                                              setCpuMillisById((prev) => ({ ...prev, [q.id]: nextMilli }));
                                              setCpuInputById((prev) => {
                                                if (!(q.id in prev)) return prev;
                                                const next = { ...prev };
                                                delete next[q.id];
                                                return next;
                                              });
                                              setCpuErrorById((prev) => ({ ...prev, [q.id]: null }));
                                            }
                                          },
                                          children: "−",
                                        }, "cdec"),
                                        jsx("input", {
                                          type: "range",
                                          className: "mo-ap-range",
                                          "data-t3-cpu-slider": q.id,
                                          "aria-label": pillCopy.cpuSliderLabel,
                                          "aria-valuetext": formatCpuCoresLabel(selectedCpuMillis) ?? `${selectedCpuMillis}m`,
                                          min: 0,
                                          max: Math.max(0, cpuSpec.stops.length - 1),
                                          step: 1,
                                          disabled: busy,
                                          value: cpuSliderIndex,
                                          onChange: (event) => {
                                            const rawIdx = Number.parseInt(String(event?.target?.value ?? ""), 10);
                                            const clampedIdx = Number.isFinite(rawIdx)
                                              ? Math.max(0, Math.min(cpuSpec.stops.length - 1, rawIdx))
                                              : 0;
                                            const nextMilli = cpuSpec.stops[clampedIdx];
                                            if (typeof nextMilli === "number" && Number.isFinite(nextMilli) && nextMilli > 0) {
                                              suppressNextApproveRef.current.delete(q.id);
                                              setCpuMillisById((prev) => ({ ...prev, [q.id]: nextMilli }));
                                              setCpuInputById((prev) => {
                                                if (!(q.id in prev)) return prev;
                                                const next = { ...prev };
                                                delete next[q.id];
                                                return next;
                                              });
                                              setCpuErrorById((prev) => ({ ...prev, [q.id]: null }));
                                            }
                                          },
                                          onKeyDown: (event) => { event?.stopPropagation?.(); },
                                        }, "cpu-slider"),
                                        jsx("button", {
                                          type: "button",
                                          className: "mo-ap-step-btn",
                                          "data-t3-cpu-inc": q.id,
                                          "aria-label": pillCopy.increase(pillCopy.cpuLabel),
                                          disabled: busy || cpuSliderIndex >= cpuSpec.stops.length - 1,
                                          onClick: (event) => {
                                            event?.stopPropagation?.();
                                            const nextIdx = Math.min(cpuSpec.stops.length - 1, cpuSliderIndex + 1);
                                            const nextMilli = cpuSpec.stops[nextIdx];
                                            if (typeof nextMilli === "number" && Number.isFinite(nextMilli) && nextMilli > 0) {
                                              suppressNextApproveRef.current.delete(q.id);
                                              setCpuMillisById((prev) => ({ ...prev, [q.id]: nextMilli }));
                                              setCpuInputById((prev) => {
                                                if (!(q.id in prev)) return prev;
                                                const next = { ...prev };
                                                delete next[q.id];
                                                return next;
                                              });
                                              setCpuErrorById((prev) => ({ ...prev, [q.id]: null }));
                                            }
                                          },
                                          children: "+",
                                        }, "cinc"),
                                      ],
                                    }, "cpu-row"),
                                    jsx("div", {
                                      className: "mo-ap-range-meta",
                                      children: [
                                        jsx("span", { children: formatCpuCoresLabel(cpuSpec.sliderMinMilli) ?? `${cpuSpec.sliderMinMilli}m` }, "min"),
                                        jsx("span", { children: `${pillCopy.requestedPrefix}: ${formatCpuCoresLabel(cpuSpec.requestedMilli) ?? `${cpuSpec.requestedMilli}m`}` }, "req"),
                                        jsx("span", { children: formatCpuCoresLabel(cpuSpec.sliderMaxMilli) ?? `${cpuSpec.sliderMaxMilli}m` }, "max"),
                                      ],
                                    }, "cpu-bounds"),
                                    ...(cpuError
                                      ? [jsx("div", {
                                        className: "mo-ap-control-error",
                                        role: "alert",
                                        "data-t3-cpu-error": q.id,
                                        children: cpuError,
                                      }, "cpu-err")]
                                      : []),
                                  ],
                                }, "cpu-control")]
                                : []),
                            ],
                          }, "controls")]
                          : []),
                        jsx("div", {
                          className: "mo-ap-note-wrap",
                          children: jsx("input", {
                            type: "text",
                            className: "mo-ap-input",
                            "data-t3-approval-reason": q.id,
                            disabled: busy,
                            placeholder: pillCopy.optionalReasonPlaceholder,
                            value: reasonVal,
                            onChange: (event) => {
                              const val = event?.target?.value ?? "";
                              updateApprovalReasonDraft(q, val);
                            },
                            onFocus: () => {
                              activeFocusedApprovalIdRef.current = q.id;
                            },
                            onBlur: () => {
                              if (activeFocusedApprovalIdRef.current === q.id) {
                                activeFocusedApprovalIdRef.current = null;
                              }
                            },
                            onKeyDown: (event) => { event?.stopPropagation?.(); },
                          }, "reason"),
                        }, "note-wrap"),
                        ...(grantScopeSpec && selectedGrantScope
                          ? [jsx("div", {
                            className: "mo-seg-wrap is-keyline",
                            "data-t3-grant-scope-control": q.id,
                            onClick: (event) => { event?.stopPropagation?.(); },
                            onKeyDown: (event) => { event?.stopPropagation?.(); },
                            children: [
                              jsx("div", {
                                className: "mo-seg-head",
                                children: [
                                  jsx("span", { className: "mo-seg-label", children: grantScopeLabel }, "lbl"),
                                  jsx("span", { className: "mo-seg-code", children: "grant_scope_select" }, "code"),
                                ],
                              }, "head"),
                              jsx("div", {
                                className: "mo-seg-track",
                                role: "radiogroup",
                                "aria-label": grantScopeLabel,
                                style: { gridTemplateColumns: `repeat(${grantScopeSpec.options.length}, minmax(0, 1fr))` },
                                children: grantScopeSpec.options.map((scopeValue, optionIdx) => {
                                  const active = scopeValue === selectedGrantScope;
                                  return jsx("button", {
                                    type: "button",
                                    className: `mo-seg-btn${active ? " is-active" : ""}`,
                                    role: "radio",
                                    "aria-checked": active ? "true" : "false",
                                    tabIndex: active ? 0 : -1,
                                    "data-t3-grant-scope-option": scopeValue,
                                    disabled: busy,
                                    onClick: (event) => {
                                      event?.stopPropagation?.();
                                      setGrantScopeById((prev) => ({ ...prev, [q.id]: scopeValue }));
                                    },
                                    onKeyDown: (event) => {
                                      if (busy) return;
                                      const key = event?.key;
                                      const count = grantScopeSpec.options.length;
                                      let nextIdx = -1;
                                      if (key === "ArrowRight" || key === "ArrowDown") {
                                        nextIdx = (optionIdx + 1) % count;
                                      } else if (key === "ArrowLeft" || key === "ArrowUp") {
                                        nextIdx = (optionIdx - 1 + count) % count;
                                      } else if (key === "Home") {
                                        nextIdx = 0;
                                      } else if (key === "End") {
                                        nextIdx = count - 1;
                                      } else {
                                        return;
                                      }
                                      event?.preventDefault?.();
                                      event?.stopPropagation?.();
                                      const nextScope = grantScopeSpec.options[nextIdx];
                                      if (!nextScope) return;
                                      setGrantScopeById((prev) => ({ ...prev, [q.id]: nextScope }));
                                      event?.currentTarget?.parentElement?.querySelector?.(`[data-t3-grant-scope-option="${nextScope}"]`)?.focus?.();
                                    },
                                    children: getGrantScopeOptionLabel(scopeValue, uiLocale),
                                  }, scopeValue);
                                }),
                              }, "track"),
                              ...(grantScopeHelper
                                ? [jsx("p", {
                                  className: "mo-seg-helper",
                                  "data-t3-grant-scope-helper": selectedGrantScope,
                                  children: [
                                    jsx("strong", { children: grantScopeHelper.title }, "title"),
                                    " · ",
                                    jsx("code", { children: selectedGrantScope }, "code"),
                                    ` — ${grantScopeHelper.description}`,
                                  ],
                                }, "helper")]
                                : []),
                            ],
                          }, "grant-scope-control")]
                          : []),
                        ...(secretIntakeSpec
                          ? [jsx("div", {
                            className: "mo-secret-intake",
                            "data-ap-control": "secret_intake",
                            "data-secret-format": secretIntakeSpec.format,
                            "data-t3-secret-intake": q.id,
                            onClick: (event) => { event?.stopPropagation?.(); },
                            onKeyDown: (event) => { event?.stopPropagation?.(); },
                            children: [
                              jsx("div", {
                                className: "mo-secret-head",
                                children: [
                                  jsx("label", {
                                    className: "mo-secret-label",
                                    htmlFor: `mo-ap-secret-${q.id}-${secretIntakeSpec.id}`,
                                    children: secretIntakeSpec.label,
                                  }, "lbl"),
                                  secretIntakeExpiry
                                    ? jsx("span", {
                                      className: `mo-ap-expiry${secretIntakeExpiry.expired ? " is-expired" : secretIntakeExpiry.urgent ? " is-urgent" : ""}`,
                                      "data-ap-secret-expiry": "1",
                                      children: secretIntakeExpiry.label,
                                    }, "exp")
                                    : null,
                                ],
                              }, "head"),
                              jsx("div", {
                                className: "mo-secret-meta",
                                children: [
                                  jsx("span", {
                                    className: "mo-secret-meta-item",
                                    children: `${secretCopy.projectLabel}: ${secretIntakeSpec.project}`,
                                  }, "proj"),
                                  jsx("span", {
                                    className: "mo-secret-meta-item",
                                    children: jsx("code", { children: secretIntakeSpec.secret_name }, "name-code"),
                                  }, "sname"),
                                  secretIntakeSpec.destinationHost
                                    ? jsx("span", {
                                      className: "mo-secret-meta-item",
                                      "data-ap-secret-destination": secretIntakeSpec.destinationHost,
                                      children: [
                                        `${secretCopy.destinationLabel}: `,
                                        jsx("code", { children: secretIntakeSpec.destinationHost }, "host-code"),
                                      ],
                                    }, "dest")
                                    : null,
                                ],
                              }, "meta"),
                              secretIntakeSpec.note
                                ? jsx("p", { className: "mo-secret-note", children: secretIntakeSpec.note }, "note")
                                : null,
                              !secretIntakeSpec.validUrl && !activeSecretReceiptId
                                ? jsx("p", {
                                  className: "mo-secret-error",
                                  role: "alert",
                                  "data-ap-secret-url-error": "1",
                                  children: secretCopy.invalidUrl,
                                }, "url-err")
                                : null,
                              activeSecretReceiptId
                                ? jsx("div", {
                                  className: "mo-secret-receipt",
                                  "data-ap-secret-receipt": activeSecretReceiptId,
                                  children: [
                                    jsx("span", {
                                      className: "mo-secret-receipt-badge",
                                      children: secretCopy.badge,
                                    }, "badge"),
                                    jsx("span", {
                                      className: "mo-secret-receipt-text",
                                      children: [
                                        `${secretCopy.receiptLabel}: `,
                                        jsx("code", { children: activeSecretReceiptId }, "code"),
                                      ],
                                    }, "txt"),
                                  ],
                                }, "receipt")
                                : jsx("div", {
                                  className: "mo-secret-input-wrap",
                                  children: [
                                    secretIntakeSpec.format === "single_line"
                                      ? jsx("div", {
                                        className: "mo-secret-field-row",
                                        children: [
                                          jsx("input", {
                                            id: `mo-ap-secret-${q.id}-${secretIntakeSpec.id}`,
                                            type: secretRevealed ? "text" : "password",
                                            className: "mo-secret-input",
                                            "aria-label": secretCopy.valueLabel,
                                            placeholder: secretCopy.singleLinePlaceholder,
                                            autoComplete: "off",
                                            spellCheck: false,
                                            value: secretInputValue,
                                            disabled: busy || Boolean(secretIntakeExpiry?.expired) || !secretIntakeSpec.validUrl,
                                            onChange: (event) => {
                                              const nextVal = event?.currentTarget?.value ?? event?.target?.value ?? "";
                                              setSecretValuesById((prev) => ({ ...prev, [q.id]: nextVal }));
                                            },
                                          }, "input"),
                                          jsx("button", {
                                            type: "button",
                                            className: "mo-secret-toggle",
                                            "aria-label": secretRevealed ? secretCopy.hide : secretCopy.reveal,
                                            "aria-pressed": secretRevealed ? "true" : "false",
                                            "data-ap-secret-toggle": "1",
                                            disabled: busy,
                                            onClick: () => {
                                              setSecretRevealedById((prev) => ({ ...prev, [q.id]: !prev[q.id] }));
                                            },
                                            children: secretRevealed ? secretCopy.hide : secretCopy.reveal,
                                          }, "toggle"),
                                        ],
                                      }, "single")
                                      : null,
                                    secretIntakeSpec.format === "multiline"
                                      ? jsx("div", {
                                        className: "mo-secret-multiline-wrap",
                                        children: [
                                          jsx("textarea", {
                                            id: `mo-ap-secret-${q.id}-${secretIntakeSpec.id}`,
                                            className: "mo-secret-textarea",
                                            "aria-label": secretCopy.valueLabel,
                                            placeholder: secretCopy.multilinePlaceholder,
                                            autoComplete: "off",
                                            spellCheck: false,
                                            rows: 4,
                                            "data-secret-masked": secretRevealed ? "false" : "true",
                                            style: secretRevealed ? undefined : { WebkitTextSecurity: "disc" },
                                            value: secretInputValue,
                                            disabled: busy || Boolean(secretIntakeExpiry?.expired) || !secretIntakeSpec.validUrl,
                                            onChange: (event) => {
                                              const nextVal = event?.currentTarget?.value ?? event?.target?.value ?? "";
                                              setSecretValuesById((prev) => ({ ...prev, [q.id]: nextVal }));
                                            },
                                          }, "textarea"),
                                          jsx("button", {
                                            type: "button",
                                            className: "mo-secret-toggle",
                                            "aria-label": secretRevealed ? secretCopy.hide : secretCopy.reveal,
                                            "aria-pressed": secretRevealed ? "true" : "false",
                                            "data-ap-secret-toggle": "1",
                                            disabled: busy,
                                            onClick: () => {
                                              setSecretRevealedById((prev) => ({ ...prev, [q.id]: !prev[q.id] }));
                                            },
                                            children: secretRevealed ? secretCopy.hide : secretCopy.reveal,
                                          }, "toggle"),
                                        ],
                                      }, "multi")
                                      : null,
                                    secretIntakeSpec.format === "file"
                                      ? jsx("div", {
                                        className: "mo-secret-file-wrap",
                                        children: [
                                          jsx("input", {
                                            id: `mo-ap-secret-${q.id}-${secretIntakeSpec.id}`,
                                            type: "file",
                                            className: "mo-secret-file-input",
                                            "aria-label": secretCopy.fileLabel,
                                            disabled: busy || Boolean(secretIntakeExpiry?.expired) || !secretIntakeSpec.validUrl,
                                            onChange: (event) => {
                                              const file = event?.currentTarget?.files?.[0] ?? event?.target?.files?.[0] ?? null;
                                              const token = secretFileReadTokenRef.current + 1;
                                              secretFileReadTokenRef.current = token;
                                              if (!file) {
                                                wipeSecretInputForQuestion(q.id);
                                                return;
                                              }
                                              if (file.size > MAX_SECRET_INTAKE_FILE_BYTES) {
                                                setSecretFileErrorById((prev) => ({ ...prev, [q.id]: secretCopy.fileTooLarge }));
                                                setSecretValuesById((prev) => {
                                                  const next = { ...prev };
                                                  delete next[q.id];
                                                  return next;
                                                });
                                                setSecretFileMetaById((prev) => {
                                                  const next = { ...prev };
                                                  delete next[q.id];
                                                  return next;
                                                });
                                                return;
                                              }
                                              setSecretFileErrorById((prev) => {
                                                if (!(q.id in prev)) return prev;
                                                const next = { ...prev };
                                                delete next[q.id];
                                                return next;
                                              });
                                              void file.arrayBuffer().then((buf) => {
                                                if (secretFileReadTokenRef.current !== token) return;
                                                const bytes = new Uint8Array(buf);
                                                const encoded = bytesToBase64(bytes);
                                                setSecretValuesById((prev) => ({ ...prev, [q.id]: encoded }));
                                                setSecretFileMetaById((prev) => ({
                                                  ...prev,
                                                  [q.id]: { name: file.name || "secret", bytes: bytes.byteLength },
                                                }));
                                              }).catch(() => {
                                                if (secretFileReadTokenRef.current !== token) return;
                                                setSecretFileErrorById((prev) => ({ ...prev, [q.id]: secretCopy.fileReadError }));
                                              });
                                            },
                                          }, "file"),
                                          secretFileMeta
                                            ? jsx("div", {
                                              className: "mo-secret-file-meta",
                                              children: [
                                                jsx("span", {
                                                  className: "mo-secret-file-name",
                                                  children: `${secretCopy.fileSelected(secretFileMeta.name)} (${secretFileMeta.bytes} B)`,
                                                }, "fname"),
                                                jsx("button", {
                                                  type: "button",
                                                  className: "mo-secret-toggle",
                                                  disabled: busy,
                                                  onClick: () => wipeSecretInputForQuestion(q.id),
                                                  children: secretCopy.fileClear,
                                                }, "clear"),
                                              ],
                                            }, "fmeta")
                                            : null,
                                          secretFileError
                                            ? jsx("p", { className: "mo-secret-error", role: "alert", children: secretFileError }, "ferr")
                                            : null,
                                        ],
                                      }, "file-wrap")
                                      : null,
                                    jsx("p", {
                                      className: "mo-secret-notice",
                                      children: secretCopy.directNotice,
                                    }, "notice"),
                                  ],
                                }, "input-wrap"),
                            ],
                          }, "secret-intake-control")]
                          : []),
                      ],
                    }, "body"),
                    jsx("div", {
                      className: "ast-qfoot ast-qfoot-end",
                      children: jsx("div", {
                        className: "ast-qfoot-btns",
                        children: [
                          jsx("button", {
                            type: "button",
                            className: "ast-btn is-danger",
                            "data-t3-momento-decision": "declined",
                            disabled: busy,
                            onClick: (event) => void handleMomentoApprovalClick(q, "declined", event),
                            children: denyLabel,
                          }, "deny"),
                          jsx("button", {
                            type: "button",
                            className: "ast-btn is-primary",
                            "data-t3-momento-decision": "approved",
                            disabled: busy || Boolean(expiry?.expired) || Boolean(durationError) || Boolean(memoryError) || Boolean(cpuError) || secretApproveBlocked,
                            onPointerDown: () => {
                              suppressNextApproveRef.current.delete(q.id);
                              approvePointerDownRef.current.add(q.id);
                            },
                            onMouseDown: () => {
                              approvePointerDownRef.current.add(q.id);
                            },
                            onPointerUp: () => {
                              approvePointerDownRef.current.delete(q.id);
                            },
                            onMouseUp: () => {
                              approvePointerDownRef.current.delete(q.id);
                            },
                            onPointerCancel: () => {
                              approvePointerDownRef.current.delete(q.id);
                              suppressNextApproveRef.current.delete(q.id);
                            },
                            onPointerLeave: () => {
                              approvePointerDownRef.current.delete(q.id);
                            },
                            onMouseLeave: () => {
                              approvePointerDownRef.current.delete(q.id);
                            },
                            onClick: (event) => void handleMomentoApprovalClick(q, "approved", event),
                            children: approveLabel,
                          }, "approve"),
                        ],
                      }, "btns"),
                    }, "foot"),
                  ],
                }, `momento:${q.id}`);
              }),
            ],
          }, "approvals-list"),
        ];
      }
    } else if (renderTab === "adr") {
      const adrStatusLabel = (status) => {
        switch (String(status ?? "").toLowerCase()) {
          case "proposed": return pillCopy.adrStatusProposed;
          case "approved": return pillCopy.adrStatusApproved;
          case "changes_requested": return pillCopy.adrStatusChangesRequested;
          case "rejected": return pillCopy.adrStatusRejected;
          case "deprecated": return pillCopy.adrStatusDeprecated;
          case "superseded": return pillCopy.adrStatusSuperseded;
          default: return String(status ?? "");
        }
      };
      const adrImplLabel = (implStatus) => {
        switch (String(implStatus ?? "").toLowerCase()) {
          case "not_started": return pillCopy.adrImplNotStarted;
          case "in_progress": return pillCopy.adrImplInProgress;
          case "partial": return pillCopy.adrImplPartial;
          case "implemented": return pillCopy.adrImplImplemented;
          case "verified": return pillCopy.adrImplVerified;
          case "not_applicable": return pillCopy.adrImplNotApplicable;
          default: return String(implStatus ?? "");
        }
      };
      const tabHeaderTitle = pillCopy.tabAdrs;
      const tabHeaderIcon = renderAdrIcon(jsx, "adr-head-ico");
      const renderAdrHeader = (count) => (
        isInboxPill
          ? renderInboxProjectsHeader(tabHeaderTitle, count, tabHeaderIcon)
          : jsx("div", {
            className: "ast-head t3-np-tab-head",
            "data-t3-pill-tab-head": "adr",
            children: [
              jsx("span", {
                className: "ast-head-title",
                children: [tabHeaderIcon, `${tabHeaderTitle} (${count})`],
              }, "title"),
            ],
          }, "tab-head-adr")
      );
      if (expandedAdrId && !openAdrDetailObj) {
        panelChildren = [
          jsx("div", {
            className: "ast-head t3-np-detail-head",
            "data-t3-pill-adr-detail": expandedAdrId,
            children: [
              jsx("button", {
                type: "button",
                className: "ast-btn is-ghost t3-np-back",
                "data-t3-pill-adr-back": "true",
                onClick: (event) => {
                  stopEvent(event);
                  setExpandedAdrId(null);
                  setAdrHydrationError(null);
                  setAdrActionError(null);
                  setAdrActionNotice(null);
                },
                children: `← ${pillCopy.all(scopedAdrs.length)}`,
              }, "back"),
              jsx("span", { className: "ast-head-title", children: expandedAdrId }, "title"),
            ],
          }, "adr-detail-head-pending"),
          adrHydrationError
            ? jsx("div", {
              className: "mo-adr-error",
              role: "alert",
              children: [
                jsx("span", { children: adrHydrationError }, "msg"),
                jsx("button", {
                  type: "button",
                  className: "ast-btn",
                  onClick: () => void loadAdrDetail(expandedAdrId),
                  children: pillCopy.adrRetry,
                }, "retry"),
              ],
            }, "hydr-err-pending")
            : jsx("div", { className: "ast-empty", children: pillCopy.adrLoading }, "loading-pending"),
        ];
      } else if (!openAdrDetailObj && scopedAdrs.length === 0) {
        panelChildren = [
          renderAdrHeader(0),
          jsx("div", {
            className: "ast-empty",
            "data-t3-pill-empty-state": "adr",
            children: [
              jsx("span", {
                className: "ast-empty-text",
                children: hasActiveInboxProjectFilter
                  ? inboxFilterStrings.emptyAdrsFiltered
                  : pillCopy.adrEmpty,
              }, "empty-text"),
              ...(hasActiveInboxProjectFilter
                ? [jsx("button", {
                  type: "button",
                  className: "t3-np-clear-filter-btn",
                  "data-t3-pill-clear-project-filter": "true",
                  onClick: (event) => {
                    stopEvent(event);
                    handleClearInboxProjects(event);
                  },
                  children: inboxFilterStrings.clearProjectFilterButton,
                }, "clear-filter")]
                : []),
            ],
          }, "adr-empty"),
        ];
      } else if (!openAdrDetailObj) {
        panelChildren = [
          renderAdrHeader(scopedAdrs.length),
          jsx("div", {
            className: "ast-list",
            "data-t3-pill-adr-list": "true",
            role: "list",
            children: scopedAdrs.map((adr) => {
              const numLabel = adr.adr_number ? `ADR-${adr.adr_number}` : adr.id;
              const titleText = adr.title ? `${numLabel}: ${adr.title}` : numLabel;
              const adrSeenId = `adr:${adr.id}`;
              const adrRevision = resolveAttentionRevision("adr", adr);
              const isUnread = attentionSeen[adrSeenId] !== adrRevision;
              const askedTime = formatQuestionAskedTime(adr.created_at ?? adr.updated_at, effectiveNowMs);
              const openDetail = (event) => handleOpenAdr(adr.id, event);
              return jsx("div", {
                className: `ast-row${isUnread ? " is-unread" : " is-read"}`,
                role: "button",
                tabIndex: 0,
                "data-t3-pill-adr-row": adr.id,
                ...(isUnread ? { "data-t3-pill-row-unread": "true" } : {}),
                onClick: openDetail,
                onKeyDown: (event) => {
                  if (event?.key === "Enter" || event?.key === " ") {
                    openDetail(event);
                  }
                },
                children: [
                  renderUnreadDotSlot(jsx, isUnread, "adr", "seen-dot"),
                  jsx("span", {
                    className: "ast-row-main",
                    children: [
                      jsx("b", {
                        title: titleText,
                        children: titleText,
                      }, "b"),
                      renderMetaProjectLine(jsx, {
                        projectKey: adr.project || null,
                        iconUrl: resolveProjectIconUrl(adr.project),
                        allowedIconOrigins,
                        onIconError: handleProjectIconError,
                        extraMeta: adr.issue_id || null,
                      }, "meta"),
                    ],
                  }, "main"),
                  askedTime
                    ? jsx("span", {
                      className: "ast-row-meta",
                      children: jsx("time", {
                        className: "ast-question-asked-time",
                        dateTime: askedTime.iso,
                        title: askedTime.title,
                        "data-t3-live-clock": "asked",
                        "data-t3-live-at": String(adr.created_at ?? adr.updated_at),
                        children: askedTime.label,
                      }, "asked"),
                    }, "cnt")
                    : null,
                ].filter(Boolean),
              }, `adr-row:${adr.id}`);
            }),
          }, "adr-list"),
        ];
      } else {
        const adr = openAdrDetailObj;
        const adrKey = `adr:${adr.id}`;
        const hasBody = typeof adr.body_markdown === "string";
        const isHydrating = adrHydratingId === adr.id;
        const isProposed = String(adr.status ?? "").toLowerCase() === "proposed";
        const decisionDisabled = adrSubmitting || !hasBody || isHydrating;
        const rawDraft = adrReviewDraftById[adr.id];
        const draft = rawDraft && (rawDraft.baseRevision === undefined || rawDraft.baseRevision === adr.revision)
          ? rawDraft
          : { baseRevision: adr.revision, editedContent: undefined, comments: adr.inline_comments ?? [] };
        const isBodyModified = hasBody && typeof draft.editedContent === "string" && draft.editedContent !== adr.body_markdown;
        const synthQuestion = { id: adrKey };
        const synthPrompt = {
          id: adrKey,
          __adrId: adr.id,
          markdown_review: {
            title: adr.adr_number ? `ADR-${adr.adr_number}: ${adr.title}` : (adr.title || adr.id),
            filename: adr.source?.path || undefined,
            content: hasBody ? adr.body_markdown : (adr.summary || ""),
            allow_edit: isProposed && hasBody && !adrSubmitting,
            allow_comments: isProposed && hasBody && !adrSubmitting,
            max_content_bytes: MAX_ADR_CONTENT_BYTES,
          },
        };
        const synthDraft = { markdownReview: draft };
        const adrProjIcon = resolveProjectIconUrl(adr.project);
        const supersedesList = Array.isArray(adr.supersedes) ? adr.supersedes : [];
        const adrUrl = momentoOrigin ? `${momentoOrigin}/adrs/${encodeURIComponent(adr.id)}` : null;

        const normalizedConflicts = normalizeAdrConflicts(adr);
        const adrComments = Array.isArray(adr.comments) ? adr.comments : [];
        const adrQuestionDraft = adrQuestionDraftById[adr.id] ?? "";
        const adrQuestionSubmitting = adrQuestionSubmittingId === adr.id;
        const adrQuestionError = adrQuestionErrorById[adr.id] ?? null;
        const formatAdrCommentTime = (iso) => {
          if (typeof iso !== "string" || !iso.trim()) return "";
          const ts = Date.parse(iso);
          if (!Number.isFinite(ts)) return iso;
          const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
          if (diffSec < 60) return pillCopy.adrJustNow;
          if (diffSec < 3600) return pillCopy.adrMinutesAgo(Math.floor(diffSec / 60));
          if (diffSec < 86400) return pillCopy.adrHoursAgo(Math.floor(diffSec / 3600));
          return new Date(ts).toISOString().slice(0, 10);
        };
        const formatAdrCommentKind = (kind) => {
          const k = String(kind ?? "").toLowerCase();
          if (k === "question") return pillCopy.adrCommentKindQuestion;
          if (k === "reply") return pillCopy.adrCommentKindReply;
          return pillCopy.adrCommentKindComment;
        };

        panelChildren = [
          jsx("div", {
            className: "ast-head t3-np-detail-head",
            "data-t3-pill-adr-detail": adr.id,
            children: [
              jsx("button", {
                type: "button",
                className: "ast-btn is-ghost t3-np-back",
                "data-t3-pill-adr-back": "true",
                onClick: (event) => {
                  stopEvent(event);
                  setExpandedAdrId(null);
                  setAdrActionError(null);
                  setAdrActionNotice(null);
                },
                children: `← ${pillCopy.all(scopedAdrs.length)}`,
              }, "back"),
              jsx("span", {
                className: "ast-head-title",
                children: [
                  adr.adr_number ? `ADR-${adr.adr_number}` : adr.id,
                ],
              }, "title"),
              ...(adrUrl ? [jsx("a", {
                href: adrUrl,
                target: "_blank",
                rel: "noopener noreferrer",
                className: "mo-adr-ext-link",
                children: pillCopy.adrOpenInMomento,
              }, "ext")] : []),
            ],
          }, "adr-detail-head"),
          jsx("div", {
            className: "mo-adr-detail",
            children: [
              jsx("div", {
                className: "mo-adr-meta",
                children: [
                  jsx("h3", { className: "mo-adr-title", children: adr.title || adr.id }, "title"),
                  jsx("div", {
                    className: "mo-adr-chips",
                    children: [
                      adr.project ? jsx("span", {
                        className: "mo-adr-chip",
                        children: [
                          adrProjIcon && !failedIconUrls.has(adrProjIcon)
                            ? jsx("img", { src: adrProjIcon, alt: "", width: 12, height: 12, className: "mo-adr-proj-ico" }, "p")
                            : null,
                          adr.project,
                        ].filter(Boolean),
                      }, "proj") : null,
                      jsx("span", { className: "mo-adr-chip", children: adrStatusLabel(adr.status) }, "status"),
                      jsx("span", { className: "mo-adr-chip", children: pillCopy.adrRevision(adr.revision ?? 1) }, "rev"),
                      adr.implementation_status ? jsx("span", {
                        className: "mo-adr-chip",
                        children: adr.implementation_progress !== null && adr.implementation_progress !== undefined
                          ? `${pillCopy.adrImplementation}: ${adrImplLabel(adr.implementation_status)} (${adr.implementation_progress}%)`
                          : `${pillCopy.adrImplementation}: ${adrImplLabel(adr.implementation_status)}`,
                      }, "impl") : null,
                    ].filter(Boolean),
                  }, "chips"),
                  adr.source?.path ? jsx("div", {
                    className: "mo-adr-source",
                    children: `${pillCopy.adrSourcePath}: ${adr.source.path}`,
                  }, "src") : null,
                  adr.implementation_notes ? jsx("div", {
                    className: "mo-adr-notes",
                    children: adr.implementation_notes,
                  }, "notes") : null,
                  supersedesList.length > 0 ? jsx("div", {
                    className: "mo-adr-links",
                    children: [
                      `${pillCopy.adrSupersedes}: `,
                      ...supersedesList.map((sid, idx) => jsx("button", {
                        type: "button",
                        className: "mo-adr-ref-btn",
                        onClick: (e) => handleOpenAdr(sid, e),
                        children: idx < supersedesList.length - 1 ? `${sid}, ` : sid,
                      }, `sup-${sid}`)),
                    ],
                  }, "supersedes") : null,
                  adr.superseded_by ? jsx("div", {
                    className: "mo-adr-links",
                    children: [
                      `${pillCopy.adrSupersededBy}: `,
                      jsx("button", {
                        type: "button",
                        className: "mo-adr-ref-btn",
                        onClick: (e) => handleOpenAdr(adr.superseded_by, e),
                        children: adr.superseded_by,
                      }, "sup-by-btn"),
                    ],
                  }, "superseded-by") : null,
                  normalizedConflicts.length > 0 ? jsx("div", {
                    className: "mo-adr-conflicts",
                    role: "alert",
                    "data-t3-pill-adr-conflicts": String(normalizedConflicts.length),
                    children: [
                      jsx("strong", {
                        className: "mo-adr-conflicts-heading",
                        children: `${pillCopy.adrConflictsTitle} (${normalizedConflicts.length})`,
                      }, "ct"),
                      jsx("div", {
                        className: "mo-adr-conflict-list",
                        children: normalizedConflicts.map((cf, idx) => jsx("div", {
                          className: "mo-adr-conflict-item",
                          "data-t3-pill-adr-conflict-target": cf.adr_id || "",
                          children: [
                            jsx("div", {
                              className: "mo-adr-conflict-head",
                              children: [
                                cf.adr_id
                                  ? jsx("button", {
                                    type: "button",
                                    className: "mo-adr-ref-btn mo-adr-conflict-link",
                                    onClick: (e) => handleOpenAdr(cf.adr_id, e),
                                    children: cf.label || cf.adr_id,
                                  }, "link")
                                  : jsx("span", {
                                    className: "mo-adr-conflict-label",
                                    children: cf.label || String(idx + 1),
                                  }, "lbl"),
                                cf.status ? jsx("span", {
                                  className: "mo-adr-chip mo-adr-conflict-chip",
                                  children: adrStatusLabel(cf.status),
                                }, "st") : null,
                                cf.cross_project && cf.project ? jsx("span", {
                                  className: "mo-adr-chip mo-adr-conflict-chip",
                                  children: cf.project,
                                }, "prj") : null,
                              ].filter(Boolean),
                            }, "head"),
                            cf.reason ? jsx("div", {
                              className: "mo-adr-conflict-reason",
                              children: cf.reason,
                            }, "reason") : null,
                          ].filter(Boolean),
                        }, `cf-${cf.adr_id || idx}`)),
                      }, "cl"),
                    ],
                  }, "conflicts") : null,
                ].filter(Boolean),
              }, "meta"),
              isHydrating && !hasBody
                ? jsx("div", { className: "ast-empty", children: pillCopy.adrLoading }, "loading")
                : (adrHydrationError && !hasBody
                  ? jsx("div", {
                    className: "mo-adr-error",
                    children: [
                      jsx("span", { children: adrHydrationError }, "msg"),
                      jsx("button", {
                        type: "button",
                        className: "ast-btn",
                        onClick: () => void loadAdrDetail(adr.id),
                        children: pillCopy.adrRetry,
                      }, "retry"),
                    ],
                  }, "hydr-err")
                  : renderMarkdownReviewSection(jsx, {
                    question: synthQuestion,
                    prompt: synthPrompt,
                    promptDraft: synthDraft,
                    disabled: adrSubmitting,
                    momentoOrigin,
                    resolveImageSrc: resolveQuestionImageSrc,
                    onZoomImage: setLightbox,
                    onOpenThread: handleOpenThread,
                    mode: mdrModeByPromptKey[adrKey] ?? "review",
                    setMode: (nextMode) => setMdrModeByPromptKey((prev) => ({ ...prev, [adrKey]: nextMode })),
                    editDraftText: mdrEditDraftByPromptKey[adrKey],
                    setEditDraftText: (nextVal) => setMdrEditDraftByPromptKey((prev) => {
                      if (nextVal === null || nextVal === undefined) {
                        if (!(adrKey in prev)) return prev;
                        const next = { ...prev };
                        delete next[adrKey];
                        return next;
                      }
                      return { ...prev, [adrKey]: nextVal };
                    }),
                    pillCopy,
                    modalRef: mdrModalRef,
                    editorRef: mdrEditorRef,
                    onSaveTrigger: (el) => { mdrTriggerElRef.current = el; },
                    onRenderEditModal: (el) => { mdrEditModalEl = el; },
                    pendingSelection: mdrPendingByPromptKey[adrKey] ?? null,
                    setPendingSelection: (nextSel) => setMdrPendingByPromptKey((prev) => ({ ...prev, [adrKey]: nextSel })),
                    commentInput: mdrCommentInputByPromptKey[adrKey] ?? "",
                    setCommentInput: (nextVal) => setMdrCommentInputByPromptKey((prev) => ({ ...prev, [adrKey]: nextVal })),
                    generalQuote: mdrGeneralQuoteByPromptKey[adrKey] ?? "",
                    setGeneralQuote: (nextVal) => setMdrGeneralQuoteByPromptKey((prev) => ({ ...prev, [adrKey]: nextVal })),
                    editingComment: mdrEditingCommentByPromptKey[adrKey] ?? null,
                    setEditingComment: (nextVal) => setMdrEditingCommentByPromptKey((prev) => ({ ...prev, [adrKey]: nextVal })),
                    activeCommentId: mdrActiveCommentByPromptKey[adrKey] ?? null,
                    setActiveCommentId: (nextVal) => setMdrActiveCommentByPromptKey((prev) => ({ ...prev, [adrKey]: nextVal })),
                    onReviewChange: handleAdrReviewChange,
                    keyPrefix: `adr-mdr-${adr.id}`,
                  })),
              jsx("section", {
                className: "mo-adr-qa",
                "data-t3-pill-adr-qa": adr.id,
                children: [
                  jsx("div", {
                    className: "mo-adr-qa-head",
                    children: [
                      jsx("span", {
                        className: "mo-adr-qa-title",
                        children: `${pillCopy.adrCommentsTitle} (${adrComments.length})`,
                      }, "t"),
                      typeof client?.getAdr === "function" ? jsx("button", {
                        type: "button",
                        className: "ast-btn is-ghost mo-adr-qa-refresh",
                        disabled: isHydrating,
                        onClick: () => void loadAdrDetail(adr.id),
                        children: pillCopy.adrCommentsRefresh,
                      }, "ref") : null,
                    ].filter(Boolean),
                  }, "qa-head"),
                  adrComments.length === 0
                    ? jsx("div", { className: "mo-adr-qa-empty", children: pillCopy.adrCommentsEmpty }, "empty")
                    : jsx("div", {
                      className: "mo-adr-qa-list",
                      children: adrComments.map((item, idx) => jsx("article", {
                        className: `mo-adr-qa-item${item.author_is_human ? " is-human" : " is-agent"}`,
                        "data-t3-pill-adr-comment-id": String(item.id),
                        children: [
                          jsx("div", {
                            className: "mo-adr-qa-meta",
                            children: [
                              jsx("span", {
                                className: "mo-adr-qa-author",
                                children: item.author || (item.author_is_human ? pillCopy.adrCommentHumanRole : pillCopy.adrCommentAgentRole),
                              }, "author"),
                              jsx("span", {
                                className: "mo-adr-chip mo-adr-qa-kind",
                                children: formatAdrCommentKind(item.kind),
                              }, "kind"),
                              item.created_at ? jsx("span", {
                                className: "mo-adr-qa-time",
                                children: formatAdrCommentTime(item.created_at),
                              }, "time") : null,
                            ].filter(Boolean),
                          }, "meta"),
                          jsx("div", {
                            className: "mo-adr-qa-body",
                            children: item.body,
                          }, "body"),
                        ],
                      }, `qa-${item.id || idx}`)),
                    }, "qa-list"),
                  jsx("div", {
                    className: "mo-adr-qa-composer",
                    children: [
                      jsx("textarea", {
                        id: `mo-adr-ask-${adr.id}`,
                        className: "ast-textarea mo-adr-comment-input mo-adr-qa-input",
                        rows: 2,
                        disabled: adrQuestionSubmitting,
                        placeholder: pillCopy.adrAskPlaceholder,
                        value: adrQuestionDraft,
                        onChange: (e) => {
                          const val = e?.target?.value ?? "";
                          const curEntry = adrQuestionIdempotencyKeyByIdRef.current[adr.id];
                          if (curEntry && curEntry.text !== val.trim()) {
                            delete adrQuestionIdempotencyKeyByIdRef.current[adr.id];
                          }
                          setAdrQuestionErrorById((prev) => {
                            if (!(adr.id in prev)) return prev;
                            const next = { ...prev };
                            delete next[adr.id];
                            return next;
                          });
                          setAdrQuestionDraftById((prev) => ({ ...prev, [adr.id]: val }));
                        },
                        onKeyDown: (e) => {
                          if ((e?.metaKey || e?.ctrlKey) && e?.key === "Enter") {
                            e.preventDefault?.();
                            void handleAdrAskQuestion(adr.id);
                          }
                        },
                      }, "ta"),
                      adrQuestionError ? jsx("div", { className: "mo-adr-error", role: "alert", children: adrQuestionError }, "qerr") : null,
                      jsx("div", {
                        className: "mo-adr-qa-actions",
                        children: jsx("button", {
                          type: "button",
                          className: "ast-btn is-primary",
                          "data-t3-pill-adr-ask-submit": "true",
                          disabled: adrQuestionSubmitting || !adrQuestionDraft.trim(),
                          onClick: () => void handleAdrAskQuestion(adr.id),
                          children: adrQuestionSubmitting ? pillCopy.adrAskSubmitting : pillCopy.adrAskSubmit,
                        }, "ask"),
                      }, "qact"),
                    ].filter(Boolean),
                  }, "qa-composer"),
                ],
              }, "qa"),
              isProposed ? jsx("div", {
                className: "mo-adr-comment-box",
                children: [
                  jsx("label", {
                    className: "mo-adr-comment-label",
                    htmlFor: `mo-adr-comment-${adr.id}`,
                    children: pillCopy.adrCommentLabel,
                  }, "lbl"),
                  jsx("textarea", {
                    id: `mo-adr-comment-${adr.id}`,
                    className: "ast-textarea mo-adr-comment-input",
                    rows: 2,
                    disabled: decisionDisabled,
                    placeholder: pillCopy.adrCommentPlaceholder,
                    value: adrCommentById[adr.id] ?? "",
                    onChange: (e) => {
                      const val = e?.target?.value ?? "";
                      setAdrActionError(null);
                      setAdrCommentById((prev) => ({ ...prev, [adr.id]: val }));
                    },
                  }, "ta"),
                ],
              }, "comment-box") : null,
              adrActionError ? jsx("div", { className: "mo-adr-error", role: "alert", children: adrActionError }, "err") : null,
              adrActionNotice ? jsx("div", { className: "mo-adr-notice", role: "status", children: adrActionNotice }, "ok") : null,
              isProposed ? jsx("div", {
                className: "ast-foot mo-adr-actions",
                children: [
                  jsx("div", {
                    className: "ast-btns",
                    children: [
                      isBodyModified ? jsx("button", {
                        type: "button",
                        className: "ast-btn",
                        disabled: decisionDisabled,
                        "data-t3-pill-adr-action": "save-edit",
                        onClick: () => void handleAdrSaveEdit(adr),
                        children: adrSubmitting ? pillCopy.adrSaving : pillCopy.adrSaveEdit,
                      }, "save-edit") : null,
                      jsx("button", {
                        type: "button",
                        className: "ast-btn is-ghost",
                        disabled: decisionDisabled,
                        "data-t3-pill-adr-action": "reject",
                        onClick: () => void handleAdrDecision(adr, "reject"),
                        children: pillCopy.adrReject,
                      }, "reject"),
                      jsx("button", {
                        type: "button",
                        className: "ast-btn",
                        disabled: decisionDisabled,
                        "data-t3-pill-adr-action": "request_changes",
                        onClick: () => void handleAdrDecision(adr, "request_changes"),
                        children: pillCopy.adrRequestChanges,
                      }, "req-changes"),
                      jsx("button", {
                        type: "button",
                        className: "ast-btn is-primary",
                        disabled: decisionDisabled,
                        "data-t3-pill-adr-action": "approve",
                        onClick: () => void handleAdrDecision(adr, "approve"),
                        children: adrSubmitting ? pillCopy.adrSubmitting : pillCopy.adrApprove,
                      }, "approve"),
                    ].filter(Boolean),
                  }, "btns"),
                ],
              }, "foot") : null,
            ],
          }, `adr-detail:${adr.id}`),
        ];
      }
    } else if (renderTab === "own") {
      if (workingRows.length === 0) {
        panelChildren = [
          jsx("div", { className: "ast-empty", children: "No active tasks in this scope." }, "own-empty"),
        ];
      } else {
        const trackedItems = scopedIssues.filter(
          (t) => t?.status !== "dropped" && t?.status !== "superseded" && t?.status !== "deferred",
        );
        const doneCount = trackedItems.filter((t) => t?.status === "done").length;
        const planSummaryLabel = feedState.hasCompleteCounts && trackedItems.length > 1
          ? `Plan ${doneCount} of ${trackedItems.length}`
          : doneCount > 0
            ? `Plan ${doneCount} of ${doneCount + activeTasks.length}`
            : (activeTasks.length === 1 ? "1 active" : `${activeTasks.length} active`);
        const segments = feedState.hasCompleteCounts && trackedItems.length > 1
          ? buildPlanSegments(doneCount, trackedItems.length, primaryTask?.progress)
          : doneCount > 0
            ? buildPlanSegments(doneCount, doneCount + activeTasks.length, primaryTask?.progress)
            : buildPlanSegments(0, 0, primaryTask?.progress);
        const primaryProj = primaryProjectKey;
        const headerMomentoHref = primaryProj && momentoOrigin
          ? `${String(momentoOrigin).replace(/\/+$/, "")}/p/${encodeURIComponent(primaryProj)}`
          : buildCanonicalIssueUrl(momentoOrigin, primaryTask?.project_key ?? primaryTask?.project, primaryTask?.id);
        const headerThreadTarget = feedState.projectThreadLink
          ? { href: feedState.projectThreadLink }
          : resolveIssueThreadTarget(primaryTask, context);
        panelChildren = [
          ...(activeTasks.length ? [
            jsx("div", {
              className: "ast-head mo-project-header",
              children: [
                renderModelIcon(jsx, { model: activeRingModel, provider: activeRingProvider, size: 14, className: "ast-head-ico" }, "ico"),
                jsx("span", { className: "ast-head-title", title: headAgentLabel, children: headAgentLabel }, "title"),
                jsx("span", { className: "n", children: planSummaryLabel }, "n"),
                ...(headerMomentoHref || headerThreadTarget
                  ? [jsx("span", {
                    className: "ast-qmeta-links",
                    children: renderRowIconLinks(jsx, {
                      momentoHref: headerMomentoHref,
                      momentoLabel: primaryProj ? `Open ${primaryProj} in Momento` : "Open in Momento",
                      threadTarget: headerThreadTarget,
                      t3Label: "Open thread in T3",
                      onOpenThread: handleOpenThread,
                    }, "hlinks"),
                  }, "links")]
                  : []),
              ],
            }, "head"),
            jsx("div", {
              className: "ast-bar",
              "aria-hidden": "true",
              children: segments.map((isDone, idx) => jsx("i", { className: isDone ? "done" : undefined }, `seg-${idx}`)),
            }, "bar"),
          ] : []),
          jsx("ol", {
            className: "ast-steps",
            "data-t3-pill-tasks-list": "own",
            children: workingRows.map((issue, idx) => {
              if (issue.hostWork) {
                const { meta, target } = issue.hostWork;
                return jsx("li", {
                  className: "ast-step-item",
                  "data-t3-pill-host-work": issue.kind,
                  "data-t3-pill-current-thread": issue.kind === "turn" ? "true" : undefined,
                  children: jsx("div", {
                    className: "ast-step is-live",
                    children: jsx("div", {
                      className: "ast-step-row",
                      children: [
                        jsx("span", {
                          className: "ast-step-ico",
                          children: renderRunIcon(jsx, "c-green", "icon", issue.kind === "turn" ? ownActivitySource : issue),
                        }, "icon"),
                        jsx("button", {
                          ...taskRowProps(issue),
                          className: "ast-step-text",
                          children: [
                            jsx("span", { className: "lbl", children: issue.title }, "title"),
                            jsx("span", { className: "ast-meta-line ast-step-meta-line", children: meta }, "meta"),
                          ],
                        }, "task"),
                        renderRowIconLinks(jsx, {
                          threadTarget: target,
                          t3Label: `Open thread for ${issue.title}`,
                          onOpenThread: handleOpenThread,
                        }),
                      ],
                    }, "row"),
                  }, "step"),
                }, issue.id);
              }
              const isLive = RUNNING_TASK_STATUSES.has(String(issue.status ?? "").toLowerCase()) || idx === hostWork.length;
              const isDone = issue.status === "done";
              const isFirst = idx === hostWork.length;
              const isLast = idx === workingRows.length - 1;
              const issueProj = issue.project_key ?? issue.project ?? (scope === "inbox" || scope === "all" ? null : projectKey) ?? null;
              const stepDurationMs = computeTaskDurationMs(issue, effectiveNowMs);
              const stepDurationTicking = stepDurationMs !== null
                && computeTaskDurationMs(issue, effectiveNowMs + 1000) !== stepDurationMs;
              const elapsed = stepDurationMs !== null ? formatElapsedDurationMs(stepDurationMs) : null;
              const issueHref = issueProj && !String(issue.id ?? "").startsWith("worker-")
                ? buildCanonicalIssueUrl(momentoOrigin, issueProj, issue.id)
                : null;
              const currentCtx = contextRef.current ?? EMPTY_CONTEXT;
              const issueThreadTarget = resolveIssueThreadTarget(issue, currentCtx);
              const issueThreadTitle = resolveIssueThreadLabel(issue, currentCtx.threadTitles ?? EMPTY_CONTEXT, null);
              return jsx("li", {
                className: "ast-step-item",
                "data-t3-pill-issue-id": issue.id,
                children: jsx("div", {
                  className: `ast-step${isLive ? " is-live" : ""}`,
                  children: [
                    jsx("div", {
                      className: "ast-step-row",
                      children: [
                        jsx("span", {
                          className: "ast-step-rail",
                          "aria-hidden": "true",
                          children: [
                            jsx("span", { className: `ast-step-line${isFirst ? " is-hidden" : ""}${isDone ? " is-done" : ""}` }, "top"),
                            jsx("span", {
                              className: "ast-step-ico",
                              children: isDone
                                ? renderStepDoneIcon(jsx, "d")
                                : isLive
                                  ? renderRunIcon(jsx, "c-green", "r", issue)
                                  : renderStepPlanIcon(jsx, "p"),
                            }, "ico"),
                            jsx("span", { className: `ast-step-line${isLast ? " is-hidden" : ""}${isDone ? " is-done" : ""}` }, "bot"),
                          ],
                        }, "rail"),
                        jsx("button", {
                          ...taskRowProps(issue),
                          className: "ast-step-text",
                          children: [
                            jsx("span", { className: "lbl", title: issue.title || issue.id, children: issue.title || issue.id }, "lbl"),
                            renderMetaProjectLine(jsx, {
                              projectKey: issueProj,
                              iconUrl: resolveProjectIconUrl(issueProj),
                              allowedIconOrigins,
                              onIconError: handleProjectIconError,
                              threadTitle: issueThreadTitle,
                              className: "ast-step-meta-line",
                            }, "meta"),
                          ],
                        }, "txt"),
                        ...(elapsed
                          ? [jsx("time", {
                            ...(stepDurationTicking
                              ? {
                                "data-t3-live-clock": "duration",
                                "data-t3-live-base-ms": String(stepDurationMs),
                                "data-t3-live-anchor-ms": String(effectiveNowMs),
                              }
                              : {}),
                            children: elapsed,
                          }, "time")]
                          : []),
                        ...(issueHref || issueThreadTarget
                          ? [renderRowIconLinks(jsx, {
                            momentoHref: issueHref,
                            momentoLabel: `Open ${issue.id} in Momento`,
                            threadTarget: issueThreadTarget,
                            t3Label: "Open thread in T3",
                            onOpenThread: handleOpenThread,
                          }, "ilinks")]
                          : []),
                      ],
                    }, "sum"),
                  ],
                }, "det"),
              }, issue.id);
            }),
          }, "steps"),
        ];
      }
    } else {
      /* Waiting tab */
      if (waitingTasks.length === 0) {
        panelChildren = [
          jsx("div", { className: "ast-empty", children: pillCopy.noWaitingTasks }, "w-empty"),
        ];
      } else {
        panelChildren = [
          jsx("div", {
            className: "ast-head mo-project-header",
            children: [
              renderClockIcon(jsx, "ico"),
              jsx("span", { className: "ast-head-title", children: pillCopy.tabWaiting }, "title"),
              jsx("span", { className: "n", children: String(waitingTasks.length) }, "n"),
            ],
          }, "head"),
          jsx("div", {
            className: "ast-list",
            "data-t3-pill-tasks-list": "waiting",
            children: waitingTasks.map((issue) => {
              const issueProj = issue.project_key ?? issue.project ?? (scope === "inbox" || scope === "all" ? null : projectKey) ?? null;
              const bars = waitingBarsForProgress(issue.progress);
              const issueHref = issueProj && !String(issue.id ?? "").startsWith("worker-")
                ? buildCanonicalIssueUrl(momentoOrigin, issueProj, issue.id)
                : null;
              const currentCtx = contextRef.current ?? EMPTY_CONTEXT;
              const issueThreadTarget = resolveIssueThreadTarget(issue, currentCtx);
              const issueThreadTitle = resolveIssueThreadLabel(issue, currentCtx.threadTitles ?? EMPTY_CONTEXT, null);
              const waitDurationMs = computeTaskDurationMs(issue, effectiveNowMs);
              const waitDurationTicking = waitDurationMs !== null
                && computeTaskDurationMs(issue, effectiveNowMs + 1000) !== waitDurationMs;
              const waitElapsed = waitDurationMs !== null ? formatElapsedDurationMs(waitDurationMs) : null;
              return jsx("div", {
                className: "ast-row",
                "data-t3-pill-issue-id": issue.id,
                children: [
                  jsx("span", {
                    className: "ast-row-ico",
                    "aria-hidden": "true",
                    children: renderModelIcon(jsx, { model: issue.model, provider: issue.provider, size: 15 }, "ico"),
                  }, "ico"),
                  jsx("button", {
                    ...taskRowProps(issue),
                    className: "ast-row-main",
                    children: [
                      jsx("b", { title: issue.title || issue.id, children: issue.title || issue.id }, "b"),
                      renderMetaProjectLine(jsx, {
                        projectKey: issueProj,
                        iconUrl: resolveProjectIconUrl(issueProj),
                        allowedIconOrigins,
                        onIconError: handleProjectIconError,
                        threadTitle: issueThreadTitle,
                        extraMeta: issue.ref && issue.ref !== issue.id ? issue.ref : null,
                      }, "meta"),
                    ],
                  }, "main"),
                  jsx("span", {
                    className: "ast-row-bars",
                    "aria-hidden": "true",
                    children: bars.map((on, idx) => jsx("i", { className: on ? "on" : undefined }, `b-${idx}`)),
                  }, "bars"),
                  ...(waitElapsed
                    ? [jsx("time", {
                      ...(waitDurationTicking
                        ? {
                          "data-t3-live-clock": "duration",
                          "data-t3-live-base-ms": String(waitDurationMs),
                          "data-t3-live-anchor-ms": String(effectiveNowMs),
                        }
                        : {}),
                      children: waitElapsed,
                    }, "time")]
                    : []),
                  ...(issueHref || issueThreadTarget
                    ? [renderRowIconLinks(jsx, {
                      momentoHref: issueHref,
                      momentoLabel: `Open ${issue.id} in Momento`,
                      threadTarget: issueThreadTarget,
                      t3Label: "Open thread in T3",
                      onOpenThread: handleOpenThread,
                    }, "links")]
                    : []),
                ],
              }, issue.id);
            }),
          }, "list"),
        ];
      }
    }
  }

  /* ---- Render Bottom Pill Tab Strip (1:1 Momento + inline voice dock + degraded-only) ---- */
  const voiceDockNode = jsx("div", {
    ref: voiceDockRef,
    className: "t3-composer-voice-dock t3-np-voice-dock",
    "data-t3-voice-dock-slot": chatKey ?? "",
    "data-t3-native-voice-dock": "true",
    "data-voice-dock-active": voiceDockActive ? "true" : "false",
    "data-transcript-open": voiceDockActive && transcriptOpen ? "true" : "false",
    tabIndex: voiceDockActive ? 0 : undefined,
    "aria-expanded": voiceDockActive ? transcriptOpen : undefined,
    "aria-label": voiceDockActive ? "Toggle live voice transcript" : undefined,
    title: voiceDockActive ? (transcriptOpen ? "Hide live transcript" : "Click to show live transcript") : undefined,
    onKeyDown: onVoiceDockKeyDown,
  }, "inline-voice-dock");

  const hasRunning = isCurrentThreadActive || (!isMomentoUnavailable && activeCount > 0);
  const hasWaiting = !isMomentoUnavailable && waitingCount > 0;
  const hasRft = !isMomentoUnavailable && unfilteredRftCount > 0;
  const hasInput = !isMomentoUnavailable && unfilteredQuestionCount > 0;
  const hasApproval = unfilteredApprovalCount > 0;
  const hasAdr = !isMomentoUnavailable && unfilteredAdrCount > 0;
  const hasExtra = hasWaiting || hasRft || hasInput || hasApproval || hasAdr;

  const tabItems = [];
  if (hasRunning) {
    const isFleetStatic = !isCurrentThreadActive;
    const ownAriaLabel = isFleetStatic
      ? "Fleet active, expand agent status"
      : visuallyClosed
        ? (primaryElapsed ? `${ownLabel} ${primaryElapsed}, expand agent status` : `${ownLabel}, expand agent status`)
        : (primaryElapsed ? `${ownLabel} ${primaryElapsed}` : ownLabel);
    tabItems.push(
      jsx("div", {
        className: `ast-tab-group is-own${isFleetStatic ? " is-fleet-static" : ""}${renderTab === "own" ? " is-selected" : ""}`,
        children: jsx("button", {
          type: "button",
          className: `ast-tab is-own${isFleetStatic ? " is-fleet-static" : ""}${renderTab === "own" ? " is-selected" : ""}`,
          "data-t": "own",
          "data-segment": "active",
          "data-t3-pill-tab": "own",
          "data-t3-pill-spinning": isFleetStatic ? "false" : "true",
          "data-t3-pill-active-state": isFleetStatic ? "fleet-active" : "thread-running",
          role: "tab",
          tabIndex: effectiveTab === "own" ? 0 : -1,
          "aria-selected": renderTab === "own" ? "true" : "false",
          "aria-label": ownAriaLabel,
          title: isFleetStatic ? "Fleet active" : ownLabel,
          onClick: (event) => handleSelectTab("own", event),
          children: isFleetStatic
            ? [
              renderActiveAgentRing(jsx, {
                model: primaryTask?.model,
                provider: primaryTask?.provider,
                staticFleet: true,
              }, "ring"),
            ]
            : [
              renderActiveAgentRing(jsx, {
                model: activeRingModel,
                provider: activeRingProvider,
                paused: false,
                staticFleet: false,
              }, "ring"),
              renderRunIcon(jsx, "c-green", "run", ownActivitySource),
              jsx("span", { className: "lbl", title: ownLabel, children: ownLabel }, "lbl"),
              ...(primaryElapsed
                ? [jsx("time", {
                  ...(primaryDurationTicking
                    ? {
                      "data-t3-live-clock": "duration",
                      "data-t3-live-base-ms": String(primaryDurationMs),
                      "data-t3-live-anchor-ms": String(effectiveNowMs),
                    }
                    : {}),
                  children: primaryElapsed,
                }, "time")]
                : []),
            ],
        }, "btn-own"),
      }, "tab-own"),
    );
  }
  if (hasRunning && hasExtra) {
    tabItems.push(jsx("span", { className: "ast-div", "aria-hidden": "true" }, "div"));
  }
  if (hasWaiting) {
    tabItems.push(
      jsx("button", {
        type: "button",
        className: `ast-tab${renderTab === "waiting" ? " is-selected" : ""}`,
        "data-t": "waiting",
        "data-segment": "waiting",
        "data-t3-pill-tab": "waiting",
        role: "tab",
        tabIndex: effectiveTab === "waiting" ? 0 : -1,
        "aria-selected": renderTab === "waiting" ? "true" : "false",
        "aria-label": pillCopy.waitingAria(waitingCount),
        title: pillCopy.waitingAria(waitingCount),
        onClick: (event) => handleSelectTab("waiting", event),
        children: [
          renderClockIcon(jsx, "ico"),
          jsx("b", { children: String(waitingCount) }, "cnt"),
        ],
      }, "tab-waiting"),
    );
  }
  if (hasRft) {
    const rftAriaLabel = pillCopy.readyForTestAria(unfilteredRftCount);
    tabItems.push(
      jsx("button", {
        type: "button",
        className: `ast-tab is-rft${renderTab === "ready_for_test" ? " is-selected" : ""}`,
        "data-t": "ready_for_test",
        "data-segment": "ready_for_test",
        "data-t3-pill-tab": "ready_for_test",
        "data-t3-pill-rft-count": String(unfilteredRftCount),
        role: "tab",
        tabIndex: effectiveTab === "ready_for_test" ? 0 : -1,
        "aria-selected": renderTab === "ready_for_test" ? "true" : "false",
        "aria-label": rftAriaLabel,
        title: rftAriaLabel,
        onClick: (event) => handleSelectTab("ready_for_test", event),
        children: [
          renderReadyForTestIcon(jsx, "ico-rft"),
          jsx("b", { children: String(unfilteredRftCount) }, "cnt-rft"),
        ],
      }, "tab-ready-for-test"),
    );
  }
  if (hasAdr) {
    const adrAriaLabel = pillCopy.adrsAria(unfilteredAdrCount);
    tabItems.push(
      jsx("button", {
        type: "button",
        className: `ast-tab is-adr${renderTab === "adr" ? " is-selected" : ""}`,
        "data-t": "adr",
        "data-segment": "adr",
        "data-t3-pill-tab": "adr",
        "data-t3-pill-adr-count": String(unfilteredAdrCount),
        role: "tab",
        tabIndex: effectiveTab === "adr" ? 0 : -1,
        "aria-selected": renderTab === "adr" ? "true" : "false",
        "aria-label": adrAriaLabel,
        title: adrAriaLabel,
        onClick: (event) => handleSelectTab("adr", event),
        children: [
          renderAdrIcon(jsx, "ico-adr"),
          jsx("b", { children: String(unfilteredAdrCount) }, "cnt-adr"),
        ],
      }, "tab-adr"),
    );
  }
  if (hasInput) {
    const inputAriaLabel = pillCopy.questionsAria(unfilteredQuestionCount);
    tabItems.push(
      jsx("button", {
        type: "button",
        className: `ast-tab${renderTab === "input" ? " is-selected" : ""}`,
        "data-t": "input",
        "data-segment": "needs",
        "data-t3-pill-tab": "input",
        role: "tab",
        tabIndex: effectiveTab === "input" ? 0 : -1,
        "aria-selected": renderTab === "input" ? "true" : "false",
        "aria-label": inputAriaLabel,
        title: inputAriaLabel,
        onClick: (event) => handleSelectTab("input", event),
        children: [
          renderQuestionIcon(jsx, "ico"),
          jsx("b", { children: String(unfilteredQuestionCount) }, "cnt"),
        ],
      }, "tab-input"),
    );
  }
  if (hasApproval) {
    tabItems.push(
      jsx("button", {
        type: "button",
        className: `ast-tab${renderTab === "approval" ? " is-selected" : ""}`,
        "data-t": "approval",
        "data-segment": "approval",
        "data-t3-pill-tab": "approval",
        "data-t3-pill-approval-amber": "true",
        role: "tab",
        tabIndex: effectiveTab === "approval" ? 0 : -1,
        "aria-selected": renderTab === "approval" ? "true" : "false",
        "aria-label": pillCopy.approvalsAria(unfilteredApprovalCount),
        title: pillCopy.approvalsAria(unfilteredApprovalCount),
        onClick: (event) => handleSelectTab("approval", event),
        children: [
          renderApprovalIcon(jsx, "ico"),
          jsx("b", { children: String(unfilteredApprovalCount) }, "cnt"),
        ],
      }, "tab-approval"),
    );
  }

  const barChildren = [
    ...tabItems,
    ...(pausedControl ? [pausedControl] : []),
    voiceDockNode,
    ...(effectiveExpanded && tabItems.length ? [jsx("button", {
      type: "button",
      className: "ast-chev",
      "data-close": "1",
      "data-t3-pill-toggle": "true",
      "aria-expanded": "true",
      "aria-label": pillCopy.collapse,
      title: pillCopy.collapse,
      onClick: handleToggleExpanded,
      children: renderDownChevIcon(jsx, "chev"),
    }, "pill-chevron")] : []),
  ];

  const safeLightbox = (() => {
    if (!lightbox || typeof lightbox !== "object") return null;
    if (lightbox.kind === "html") {
      if (typeof lightbox.html !== "string" || !lightbox.html) return null;
      return {
        kind: "html",
        html: lightbox.html,
        aspectRatio: sanitizeAspectRatio(lightbox.aspectRatio),
        alt: typeof lightbox.alt === "string" ? lightbox.alt : "",
        caption: typeof lightbox.caption === "string" ? lightbox.caption : "",
        label: typeof lightbox.label === "string" ? lightbox.label : "",
        items: null,
        index: 0,
      };
    }
    const validateLightboxSrc = (candidate) => {
      const s = typeof candidate === "string" ? candidate.trim() : "";
      if (!s) return null;
      const isBlob = /^blob:/i.test(s) && !/[\u0000-\u001f\u007f\\]/.test(s);
      return isBlob
        ? s
        : (sanitizeMediaUrl(s, { allowDataImage: true }) ?? safeQuestionImageUrl(s, momentoOrigin)?.url ?? null);
    };
    const safeSrc = validateLightboxSrc(lightbox.src);
    if (!safeSrc) return null;
    let safeItems = null;
    let safeIndex = 0;
    if (Array.isArray(lightbox.items) && lightbox.items.length > 1) {
      const filtered = lightbox.items
        .map((it) => {
          const itemSrc = validateLightboxSrc(it?.src);
          if (!itemSrc) return null;
          return {
            kind: "image",
            src: itemSrc,
            alt: typeof it?.alt === "string" ? it.alt : "",
            caption: typeof it?.caption === "string" ? it.caption : "",
            label: typeof it?.label === "string" ? it.label : "",
          };
        })
        .filter(Boolean);
      if (filtered.length > 1) {
        safeItems = filtered;
        const reqIdx = typeof lightbox.index === "number" && Number.isFinite(lightbox.index)
          ? Math.floor(lightbox.index)
          : 0;
        safeIndex = Math.max(0, Math.min(filtered.length - 1, reqIdx));
      }
    }
    const activeItem = safeItems ? safeItems[safeIndex] : null;
    return {
      kind: "image",
      src: activeItem?.src ?? safeSrc,
      alt: activeItem?.alt ?? (typeof lightbox.alt === "string" ? lightbox.alt : ""),
      caption: activeItem?.caption ?? (typeof lightbox.caption === "string" ? lightbox.caption : ""),
      label: activeItem?.label ?? (typeof lightbox.label === "string" ? lightbox.label : ""),
      items: safeItems,
      index: safeIndex,
    };
  })();

  const stepLightbox = (delta, event) => {
    event?.stopPropagation?.();
    event?.preventDefault?.();
    setLightbox((prev) => {
      if (!prev || !Array.isArray(prev.items) || prev.items.length <= 1) return prev;
      const len = prev.items.length;
      const cur = typeof prev.index === "number" ? prev.index : 0;
      const nextIdx = (cur + delta + len) % len;
      const nextItem = prev.items[nextIdx];
      return { ...prev, ...nextItem, index: nextIdx, items: prev.items };
    });
  };

  const lightboxHasGallery = Boolean(safeLightbox?.items && safeLightbox.items.length > 1);
  const lightboxIsImage = Boolean(safeLightbox && safeLightbox.kind !== "html");
  const lightboxIsZoomed = lightboxIsImage && isZoomed(lightboxZoom.scale);
  const lightboxDialogEl = safeLightbox
    ? jsx("dialog", {
      ref: lightboxDialogRef,
      className: "mo-preview-lightbox",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": safeLightbox.alt || safeLightbox.label || pillCopy.galleryImagePreview,
      "data-t3-pill-lightbox": "true",
      "data-t3-pill-lightbox-count": lightboxHasGallery ? String(safeLightbox.items.length) : "1",
      "data-t3-pill-lightbox-index": lightboxHasGallery ? String(safeLightbox.index) : "0",
      "data-t3-pill-lightbox-zoom": lightboxIsImage ? formatZoomPercent(lightboxZoom.scale) : undefined,
      onCancel: (event) => {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        setLightbox(null);
      },
      onKeyDown: handleContainerKeyDown,
      onClick: (event) => {
        event?.stopPropagation?.();
        if (lightboxSuppressBackdropClickRef.current) {
          lightboxSuppressBackdropClickRef.current = false;
          return;
        }
        setLightbox(null);
      },
      children: jsx("div", {
        className: "mo-preview-lightbox-card",
        onClick: (event) => {
          event?.stopPropagation?.();
          lightboxSuppressBackdropClickRef.current = false;
        },
        children: [
          jsx("div", {
            className: "mo-preview-lightbox-topbar",
            children: [
              ...(lightboxHasGallery
                ? [jsx("span", {
                  className: "mo-preview-lightbox-counter",
                  "data-t3-pill-lightbox-counter": "true",
                  children: pillCopy.galleryCounter(safeLightbox.index + 1, safeLightbox.items.length),
                }, "lb-counter")]
                : [jsx("span", { className: "mo-preview-lightbox-spacer" }, "lb-spacer")]),
              ...(safeLightbox.label && safeLightbox.label !== safeLightbox.caption
                ? [jsx("span", {
                  className: "mo-preview-lightbox-title",
                  title: safeLightbox.label,
                  children: safeLightbox.label,
                }, "lb-title")]
                : []),
              ...(lightboxIsImage
                ? [jsx("div", {
                  className: "mo-preview-lightbox-zoom-controls",
                  role: "group",
                  "aria-label": pillCopy.galleryImagePreview,
                  children: [
                    jsx("button", {
                      ref: lightboxZoomOutBtnRef,
                      type: "button",
                      className: "mo-preview-lightbox-zoom-ctrl",
                      "aria-label": pillCopy.galleryZoomOut,
                      title: pillCopy.galleryZoomOut,
                      "data-t3-pill-lightbox-zoom-out": "true",
                      disabled: lightboxZoom.scale <= LIGHTBOX_ZOOM_MIN,
                      onClick: (event) => {
                        event?.stopPropagation?.();
                        stepLightboxZoom(-1);
                      },
                      children: "−",
                    }, "lb-zoom-out"),
                    jsx("button", {
                      ref: lightboxZoomResetBtnRef,
                      type: "button",
                      className: "mo-preview-lightbox-zoom-ctrl is-label",
                      "aria-label": pillCopy.galleryZoomReset,
                      title: pillCopy.galleryZoomReset,
                      "data-t3-pill-lightbox-zoom-reset": "true",
                      onClick: (event) => {
                        event?.stopPropagation?.();
                        resetLightboxZoom();
                      },
                      children: lightboxIsZoomed ? formatZoomPercent(lightboxZoom.scale) : pillCopy.galleryZoomFit,
                    }, "lb-zoom-reset"),
                    jsx("button", {
                      ref: lightboxZoomInBtnRef,
                      type: "button",
                      className: "mo-preview-lightbox-zoom-ctrl",
                      "aria-label": pillCopy.galleryZoomIn,
                      title: pillCopy.galleryZoomIn,
                      "data-t3-pill-lightbox-zoom-in": "true",
                      disabled: lightboxZoom.scale >= LIGHTBOX_ZOOM_MAX,
                      onClick: (event) => {
                        event?.stopPropagation?.();
                        stepLightboxZoom(1);
                      },
                      children: "+",
                    }, "lb-zoom-in"),
                  ],
                }, "lb-zoom-controls")]
                : []),
              jsx("button", {
                ref: lightboxCloseBtnRef,
                type: "button",
                className: "mo-preview-lightbox-close",
                "aria-label": pillCopy.galleryClose,
                title: pillCopy.galleryClose,
                onClick: (event) => {
                  event?.stopPropagation?.();
                  setLightbox(null);
                },
                children: "×",
              }, "lb-close"),
            ],
          }, "lb-top"),
          jsx("div", {
            className: "mo-preview-lightbox-stage",
            children: [
              ...(lightboxHasGallery
                ? [jsx("button", {
                  ref: lightboxPrevBtnRef,
                  type: "button",
                  className: "mo-preview-lightbox-nav is-prev",
                  "aria-label": pillCopy.galleryPrev,
                  title: pillCopy.galleryPrev,
                  "data-t3-pill-lightbox-prev": "true",
                  onClick: (event) => stepLightbox(-1, event),
                  children: "‹",
                }, "lb-prev")]
                : []),
              ...(safeLightbox.kind === "html" && safeLightbox.html
                ? [jsx("iframe", {
                  className: "mo-preview-lightbox-iframe",
                  srcDoc: safeLightbox.html,
                  sandbox: "",
                  title: safeLightbox.alt || safeLightbox.label || "Option preview",
                  style: safeLightbox.aspectRatio ? { aspectRatio: safeLightbox.aspectRatio } : undefined,
                }, "lb-iframe")]
                : [jsx("div", {
                  ref: lightboxViewportRef,
                  className: `mo-preview-lightbox-viewport${lightboxIsZoomed ? " is-zoomed" : ""}${lightboxPanning ? " is-panning" : ""}`,
                  children: jsx("img", {
                    ref: lightboxImgRef,
                    className: `mo-preview-lightbox-img${lightboxIsZoomed ? " is-zoomed" : ""}${lightboxPanning ? " is-panning" : ""}`,
                    src: safeLightbox.src,
                    alt: safeLightbox.alt || safeLightbox.label || "",
                    draggable: false,
                    style: {
                      transform: buildZoomTransformStyle(lightboxZoom),
                      transformOrigin: "center center",
                    },
                    onDoubleClick: (event) => {
                      event?.preventDefault?.();
                      event?.stopPropagation?.();
                      const vp = getLightboxViewportSize();
                      const focalX = typeof event?.clientX === "number" ? event.clientX - vp.centerX : 0;
                      const focalY = typeof event?.clientY === "number" ? event.clientY - vp.centerY : 0;
                      applyLightboxZoom(
                        toggleZoomAtPoint(lightboxZoomRef.current, {
                          focalX,
                          focalY,
                          viewportWidth: vp.width,
                          viewportHeight: vp.height,
                        }),
                      );
                    },
                    onPointerDown: (event) => {
                      lightboxSuppressBackdropClickRef.current = false;
                      const cur = lightboxZoomRef.current;
                      if (!isZoomed(cur.scale)) return;
                      if (typeof event?.button === "number" && event.button !== 0) return;
                      event?.preventDefault?.();
                      event?.stopPropagation?.();
                      lightboxPanDragRef.current = {
                        pointerId: event?.pointerId ?? null,
                        startX: event?.clientX ?? 0,
                        startY: event?.clientY ?? 0,
                        startOffsetX: cur.offsetX,
                        startOffsetY: cur.offsetY,
                        moved: false,
                      };
                      event?.currentTarget?.setPointerCapture?.(event.pointerId);
                      setLightboxPanning(true);
                    },
                    onPointerMove: (event) => {
                      const drag = lightboxPanDragRef.current;
                      if (!drag) return;
                      if (drag.pointerId !== null && event?.pointerId !== undefined && event.pointerId !== drag.pointerId) return;
                      const dx = (event?.clientX ?? 0) - drag.startX;
                      const dy = (event?.clientY ?? 0) - drag.startY;
                      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                        drag.moved = true;
                      }
                      const vp = getLightboxViewportSize();
                      const cur = lightboxZoomRef.current;
                      const clamped = clampPanOffset(
                        drag.startOffsetX + dx,
                        drag.startOffsetY + dy,
                        cur.scale,
                        vp.width,
                        vp.height,
                      );
                      applyLightboxZoom({
                        scale: cur.scale,
                        offsetX: clamped.offsetX,
                        offsetY: clamped.offsetY,
                      });
                    },
                    onPointerUp: (event) => {
                      const drag = lightboxPanDragRef.current;
                      if (!drag) return;
                      if (drag.moved) {
                        lightboxSuppressBackdropClickRef.current = true;
                      }
                      lightboxPanDragRef.current = null;
                      event?.currentTarget?.releasePointerCapture?.(event.pointerId);
                      setLightboxPanning(false);
                    },
                    onPointerCancel: (event) => {
                      lightboxPanDragRef.current = null;
                      event?.currentTarget?.releasePointerCapture?.(event.pointerId);
                      setLightboxPanning(false);
                    },
                  }, "lb-img"),
                }, "lb-viewport")]),
              ...(lightboxHasGallery
                ? [jsx("button", {
                  ref: lightboxNextBtnRef,
                  type: "button",
                  className: "mo-preview-lightbox-nav is-next",
                  "aria-label": pillCopy.galleryNext,
                  title: pillCopy.galleryNext,
                  "data-t3-pill-lightbox-next": "true",
                  onClick: (event) => stepLightbox(1, event),
                  children: "›",
                }, "lb-next")]
                : []),
            ],
          }, "lb-stage"),
          ...(safeLightbox.caption || lightboxHasGallery
            ? [jsx("div", {
              className: "mo-preview-lightbox-footer",
              children: [
                ...(safeLightbox.caption
                  ? [jsx("div", {
                    className: "mo-preview-lightbox-caption",
                    children: safeLightbox.caption,
                  }, "lb-cap")]
                  : []),
                ...(lightboxHasGallery
                  ? [jsx("div", {
                    className: "mo-preview-lightbox-dots",
                    role: "tablist",
                    "aria-label": pillCopy.galleryLabel,
                    children: safeLightbox.items.map((thumb, tIdx) => jsx("button", {
                      type: "button",
                      role: "tab",
                      "aria-selected": tIdx === safeLightbox.index ? "true" : "false",
                      "aria-label": pillCopy.galleryCounter(tIdx + 1, safeLightbox.items.length),
                      className: `mo-preview-lightbox-dot${tIdx === safeLightbox.index ? " is-active" : ""}`,
                      onClick: (event) => {
                        event?.stopPropagation?.();
                        event?.preventDefault?.();
                        setLightbox((prev) => {
                          if (!prev || !Array.isArray(prev.items)) return prev;
                          const nextItem = prev.items[tIdx];
                          return nextItem ? { ...prev, ...nextItem, index: tIdx, items: prev.items } : prev;
                        });
                      },
                    }, `lb-dot-${tIdx}`)),
                  }, "lb-dots")]
                  : []),
              ],
            }, "lb-footer")]
            : []),
        ],
      }, "lb-card"),
    }, "pill-lightbox")
    : null;

  const portalTarget = typeof globalThis?.document !== "undefined" ? globalThis.document.body ?? null : null;
  const renderedLightbox = lightboxDialogEl
    ? (typeof createPortal === "function" && portalTarget
      ? createPortal(lightboxDialogEl, portalTarget)
      : lightboxDialogEl)
    : null;
  const inboxProjectPopoverEl = !visuallyClosed && isInboxPill && inboxProjectPopoverOpen
    ? renderInboxProjectsPopover()
    : null;
  const renderedInboxProjectPopover = inboxProjectPopoverEl
    ? (typeof createPortal === "function" && portalTarget
      ? createPortal(inboxProjectPopoverEl, portalTarget)
      : inboxProjectPopoverEl)
    : null;
  const renderedMdrEditModal = mdrEditModalEl
    ? (typeof createPortal === "function" && portalTarget
      ? createPortal(mdrEditModalEl, portalTarget)
      : mdrEditModalEl)
    : null;

  return jsx("div", {
    className: `t3-native-bottom-pill${effectiveExpanded ? " is-expanded" : " is-collapsed"}`,
    "data-t3-native-bottom-pill": "true",
    "data-pill-kind": "native",
    "data-t3-pill-container": `native:${widgetId}`,
    "data-t3-pill-widget-id": widgetId,
    "data-t3-pill-scope": scope,
    ...(chatKey ? { "data-t3-chat-key": chatKey } : {}),
    "data-expanded": effectiveExpanded ? "true" : "false",
    "data-voice-dock-active": voiceDockActive ? "true" : "false",
    onClick: handleContainerStopPropagation,
    onKeyDown: handleContainerKeyDown,
    onKeyUp: handleContainerStopPropagation,
    children: [
      jsx("div", {
        ref: shellRef,
        className: `ast-shell${isWorkingList ? " is-working-list" : ""}${isPopupListView ? " is-popup-list-shell" : ""}${visuallyClosed ? " is-closed" : ""}${effectiveExpanded && motionStage === "opening-x" ? " is-opening-x" : ""}${effectiveExpanded && motionStage === "opening-y" ? " is-opening-y" : ""}${!effectiveExpanded && holdOpen ? " is-collapsing" : ""}${!effectiveExpanded && holdOpen && motionStage === "closing-y" ? " is-closing-y" : ""}${!effectiveExpanded && holdOpen && motionStage === "closing-x" ? " is-closing-x" : ""}${!visuallyClosed && renderIsWide ? " is-wide" : ""}${!visuallyClosed && isPreviewWideTab ? " is-preview-wide" : ""}`,
        style: popupListCssVars,
        "data-pill-stage": visuallyClosed ? "closed" : (motionStage || (effectiveExpanded ? "open" : "closing-y")),
        "data-short-pane": isShortPane ? "true" : undefined,
        children: [
          ...(!visuallyClosed
            ? [jsx("div", {
              className: `ast-panel${renderIsWide ? " is-qview" : isWorkingList ? "" : isPopupListView ? " is-popup-list" : " is-fixed-h"}${effectiveExpanded ? " is-fade" : ""}`,
              role: "region",
              "aria-label": panelAriaLabel,
              onScrollCapture: (event) => {
                if (!detailId) listScroll.current = event.target.scrollTop;
              },
              "aria-hidden": !effectiveExpanded && holdOpen ? "true" : undefined,
              inert: !effectiveExpanded && holdOpen ? true : undefined,
              "data-t3-pill-popover": "true",
              "data-t3-pill-active-tab": renderTab,
              children: panelChildren,
            }, `pill-panel-${renderTab}`)]
            : []),
          jsx("div", {
            className: "ast-tabs-wrap",
            children: jsx("div", {
              role: isDegradedOnly ? undefined : "tablist",
              "aria-label": isDegradedOnly ? undefined : "Agent status",
              className: `ast-tabs${isDegradedOnly ? " is-degraded" : ""}`,
              "data-t3-pill-bar": "true",
              "data-t3-pill-degraded": isDegradedOnly ? "true" : undefined,
              children: barChildren,
            }, "pill-bar"),
          }, "tabs-wrap"),
        ],
      }, "ast-shell"),
      ...(syncPaused ? [jsx("div", {
        ref: pausedTooltipRef,
        id: tooltipId,
        className: "t3-np-paused-tooltip",
        role: "tooltip",
        popover: "manual",
        hidden: true,
        "data-t3-pill-paused-tooltip": "true",
        children: [
          jsx("strong", { className: "t3-np-load-error-text", children: "Momento sync paused" }, "headline"),
          jsx("span", { className: "t3-np-paused-action", children: retrying ? "Retrying…" : "Click to retry" }, "action"),
          jsx("span", { className: "t3-np-paused-reason", children: `Reason: ${pausedReason}` }, "reason"),
        ],
      }, "tooltip")] : []),
      ...(renderedLightbox ? [renderedLightbox] : []),
      ...(renderedInboxProjectPopover ? [renderedInboxProjectPopover] : []),
      ...(renderedMdrEditModal ? [renderedMdrEditModal] : []),
    ],
  });
}
