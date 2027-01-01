// Host-agnostic widget attention protocol, persisted attention store,
// hidden background attention-feed registry, and <AttentionFeedHost />.
//
// Zero host-specific coupling: hosts (such as T3 Code or Ergon) plug in
// thin adapters for thread-ID resolution and sidebar/pending presentation.

import {
  WIDGET_PROTOCOL,
  isTrustedComposerFrame,
  parseChatKey,
  parseThreadTarget,
} from "./t3-composer-bridge.mjs";

export { WIDGET_PROTOCOL };

export const ATTENTION_STORAGE_KEY = "t3code:widget-attention:v1";
export const ATTENTION_FEEDS_STORAGE_KEY = "t3code:attention-feeds:v1";
export const ALLOWED_ATTENTION_STATES = Object.freeze(["needs_input", "needs_approval", "both", "none"]);
export const ALLOWED_ATTENTION_MODES = Object.freeze(["replace", "patch"]);
export const MAX_ATTENTION_LABEL_LENGTH = 200;
export const MAX_ATTENTION_PROJECT_LENGTH = 200;
export const MAX_FEED_ID_LENGTH = 256;
export const MAX_PROCESSED_FEED_DIRECTIVES = 500;

const EMPTY_LIST = Object.freeze([]);
const UNSAFE_ID_PATTERN = /[\u0000-\u001f\u007f]/;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function getDefaultStorage(windowImpl = globalThis.window ?? null) {
  try {
    const candidate = windowImpl?.localStorage ?? globalThis.localStorage ?? null;
    if (
      candidate &&
      typeof candidate.getItem === "function" &&
      typeof candidate.setItem === "function" &&
      typeof candidate.removeItem === "function"
    ) {
      return candidate;
    }
  } catch {
    // Storage unavailable in restricted runtimes.
  }
  return null;
}

export function normaliseAttentionSourceId(rawId) {
  if (typeof rawId !== "string") return null;
  const trimmed = rawId.trim();
  if (!trimmed || trimmed.length > MAX_FEED_ID_LENGTH) return null;
  if (UNSAFE_ID_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function parseAllowedAttentionFeedUrl(rawUrl, { windowImpl = globalThis.window ?? null } = {}) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol === "https:") {
    return { url: parsed.href, origin: parsed.origin };
  }
  if (parsed.protocol === "http:") {
    const hostOrigin = windowImpl?.location?.origin;
    const isSameOrigin = typeof hostOrigin === "string"
      && hostOrigin.length > 0
      && hostOrigin !== "null"
      && parsed.origin === hostOrigin;
    const hostname = parsed.hostname.toLowerCase();
    if (isSameOrigin || LOOPBACK_HOSTS.has(hostname)) {
      return { url: parsed.href, origin: parsed.origin };
    }
  }
  return null;
}

export function normaliseAttentionLabel(rawLabel) {
  if (typeof rawLabel !== "string") return null;
  const trimmed = rawLabel.trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_ATTENTION_LABEL_LENGTH
    ? trimmed.slice(0, MAX_ATTENTION_LABEL_LENGTH)
    : trimmed;
}

export function normaliseAttentionProject(rawProject) {
  if (typeof rawProject !== "string") return null;
  const trimmed = rawProject.trim();
  if (!trimmed || trimmed.length > MAX_ATTENTION_PROJECT_LENGTH) return null;
  if (UNSAFE_ID_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function normaliseAttentionExpiresAt(rawExpiresAt) {
  if (rawExpiresAt === null || rawExpiresAt === undefined || rawExpiresAt === "") return null;
  const ms = typeof rawExpiresAt === "number" ? rawExpiresAt : Date.parse(String(rawExpiresAt));
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.round(ms);
}

export function attentionExpiry(entry) {
  return normaliseAttentionExpiresAt(entry?.expiresAt ?? entry?.expires_at ?? entry?.expiry
    ?? entry?.approval?.expires_at ?? entry?.approval?.expiry);
}

export function isAttentionEntryExpired(entry, nowMs = Date.now()) {
  if (!entry || typeof entry !== "object") return false;
  if (Array.isArray(entry.members) && entry.members.length > 0) {
    return entry.members.every((m) => m && m.expiresAt !== null && m.expiresAt <= nowMs);
  }
  const expiresMs = attentionExpiry(entry);
  if (expiresMs === null) return false;
  return expiresMs <= nowMs;
}

function normaliseSourceThreadKeyValue(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function normaliseItemSourceThreadKeys(rawMap) {
  if (!rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) return null;
  const entries = [];
  for (const [rawKey, rawVal] of Object.entries(rawMap)) {
    const key = normaliseAttentionItemId(rawKey);
    if (!key) continue;
    entries.push([key, normaliseSourceThreadKeyValue(rawVal)]);
  }
  if (entries.length === 0) return null;
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const out = {};
  for (const [k, v] of entries) {
    out[k] = v;
  }
  return Object.freeze(out);
}

function itemSourceThreadKeysEqual(a, b) {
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

function deriveSourceThreadKeyFromItemMap(itemSourceThreadKeys, fallback = null) {
  if (itemSourceThreadKeys && typeof itemSourceThreadKeys === "object" && !Array.isArray(itemSourceThreadKeys)) {
    const values = Object.values(itemSourceThreadKeys);
    if (values.length > 0) {
      const distinct = new Set(values.map((v) => normaliseSourceThreadKeyValue(v)));
      if (distinct.size === 1) {
        const [only] = distinct;
        return only ?? null;
      }
      return null;
    }
  }
  return normaliseSourceThreadKeyValue(fallback);
}

function normaliseAttentionMembers(rawMembers) {
  if (!Array.isArray(rawMembers) || rawMembers.length === 0) return null;
  const out = [];
  for (const m of rawMembers) {
    if (!m || typeof m !== "object") continue;
    const rawState = m.state;
    if (rawState !== "needs_input" && rawState !== "needs_approval") continue;
    const expiresAt = normaliseAttentionExpiresAt(m.expiresAt ?? m.expires_at ?? m.expiry);
    const count = normaliseAttentionCount(m.count, rawState);
    const label = normaliseAttentionLabel(m.label);
    const meta = extractAttentionItemMeta(m);
    const hasSourceThreadKey = Object.prototype.hasOwnProperty.call(m, "sourceThreadKey");
    out.push(Object.freeze({
      state: rawState,
      expiresAt,
      count,
      ...(label ? { label } : {}),
      ...meta,
      ...(hasSourceThreadKey ? { sourceThreadKey: normaliseSourceThreadKeyValue(m.sourceThreadKey) } : {}),
    }));
  }
  return out.length > 0 ? Object.freeze(out) : null;
}

// v1 persisted grouped items predate the `members` array. Recreate the
// individual entries from their stable ID map so a targeted response can
// remove one sibling at a time after hydration.
function reconstructLegacyAttentionMembers(item, itemSourceThreadKeys, state, primary) {
  if (Array.isArray(item?.members) && item.members.length > 0) return normaliseAttentionMembers(item.members);
  if (!itemSourceThreadKeys || typeof itemSourceThreadKeys !== "object" || Array.isArray(itemSourceThreadKeys)) return null;
  const itemIds = Object.keys(itemSourceThreadKeys);
  if (itemIds.length < 2) return null;
  const totalCount = normaliseAttentionCount(item.count, state);
  const expiresAt = normaliseAttentionExpiresAt(item.expiresAt ?? item.expires_at ?? item.expiry);
  // The map is sorted by ID. Only the saved primary owns the label and kind.
  const primaryId = itemIds.includes(primary.itemId) ? primary.itemId : null;
  const primaryKind = primary.itemKind ?? (primary.questionId ? "question" : null);
  const countId = primaryId ?? itemIds[0];
  const members = itemIds.map((itemId) => {
    const isPrimary = itemId === primaryId;
    let itemKind = primaryKind;
    let memberState = state;
    if (state === "both") {
      // A mixed pair has one of each kind. Without primary metadata retain
      // the legacy input-first fallback, but never transfer the saved label.
      if (!primaryId || !primaryKind) {
        itemKind = itemId === itemIds[0] ? "question" : "approval";
      } else if (!isPrimary) {
        itemKind = primaryKind === "approval" ? "question" : "approval";
      }
      memberState = itemKind === "approval" ? "needs_approval" : "needs_input";
    }
    const meta = itemKind === "approval"
      ? { approvalId: itemId, questionId: itemId, itemId, itemKind }
      : itemKind === "question"
        ? { questionId: itemId, itemId, itemKind }
        : { itemId };
    return {
      state: memberState,
      expiresAt,
      count: itemId === countId ? Math.max(1, totalCount - itemIds.length + 1) : 1,
      ...(isPrimary && item.label ? { label: item.label } : {}),
      ...meta,
      sourceThreadKey: normaliseSourceThreadKeyValue(itemSourceThreadKeys[itemId]),
    };
  });
  return normaliseAttentionMembers(members);
}

function membersEqual(a, b) {
  const listA = Array.isArray(a) && a.length > 0 ? a : null;
  const listB = Array.isArray(b) && b.length > 0 ? b : null;
  if (listA === listB) return true;
  if (!listA || !listB || listA.length !== listB.length) return false;
  for (let i = 0; i < listA.length; i += 1) {
    if (
      listA[i].state !== listB[i].state
      || (listA[i].expiresAt ?? null) !== (listB[i].expiresAt ?? null)
      || (listA[i].count ?? 1) !== (listB[i].count ?? 1)
      || (listA[i].label ?? null) !== (listB[i].label ?? null)
      || (listA[i].questionId ?? null) !== (listB[i].questionId ?? null)
      || (listA[i].approvalId ?? null) !== (listB[i].approvalId ?? null)
      || (listA[i].itemId ?? null) !== (listB[i].itemId ?? null)
      || (listA[i].itemKind ?? null) !== (listB[i].itemKind ?? null)
      || (listA[i].sourceThreadKey ?? null) !== (listB[i].sourceThreadKey ?? null)
    ) {
      return false;
    }
  }
  return true;
}

function earliestExpiryForEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  if (Array.isArray(entry.members) && entry.members.length > 0) {
    let earliest = Infinity;
    for (const m of entry.members) {
      if (typeof m?.expiresAt === "number" && Number.isFinite(m.expiresAt) && m.expiresAt < earliest) {
        earliest = m.expiresAt;
      }
    }
    return Number.isFinite(earliest) ? earliest : null;
  }
  return typeof entry.expiresAt === "number" && Number.isFinite(entry.expiresAt) ? entry.expiresAt : null;
}

function deriveEntryFromMembers(entry, nowMs) {
  if (!entry || typeof entry !== "object") return null;
  if (!Array.isArray(entry.members) || entry.members.length === 0) {
    return isAttentionEntryExpired(entry, nowMs) ? null : entry;
  }
  const live = entry.members.filter((m) => m && (m.expiresAt === null || m.expiresAt > nowMs));
  if (live.length === 0) return null;
  if (live.length === entry.members.length) return entry;
  return withLiveMembers(entry, live);
}

// Expiry and targeted responses must rebuild the same count, state, jump
// destination and source mapping from the surviving requests.
function withLiveMembers(entry, live) {
  const hasInput = live.some((m) => m.state === "needs_input");
  const hasApproval = live.some((m) => m.state === "needs_approval");
  const nextState = hasInput && hasApproval ? "both" : hasApproval ? "needs_approval" : "needs_input";
  const nextCount = live.reduce((sum, m) => sum + (m.count ?? 1), 0);
  const allExpire = live.every((m) => m.expiresAt !== null);
  const nextExpiresAt = allExpire ? Math.max(...live.map((m) => m.expiresAt)) : null;
  const nextMembers = live.length > 1 ? Object.freeze(live) : null;
  const primary = live[0] ?? null;
  const nextItemKind = primary?.itemKind
    ?? (primary?.approvalId ? "approval" : primary?.questionId ? "question" : null);
  const nextApprovalId = nextItemKind === "approval" ? (primary?.approvalId ?? null) : null;
  const nextQuestionId = primary?.questionId ?? null;
  const nextItemId = primary?.itemId ?? nextApprovalId ?? nextQuestionId ?? null;
  const nextLabel = primary?.label ?? null;
  const liveSourceMap = {};
  let hasLiveSourceEntries = false;
  for (const m of live) {
    const mId = m.itemId ?? m.approvalId ?? m.questionId ?? null;
    if (!mId) continue;
    const mHasKey = Object.prototype.hasOwnProperty.call(m, "sourceThreadKey");
    const mKey = mHasKey
      ? normaliseSourceThreadKeyValue(m.sourceThreadKey)
      : (entry.itemSourceThreadKeys && Object.prototype.hasOwnProperty.call(entry.itemSourceThreadKeys, mId)
        ? normaliseSourceThreadKeyValue(entry.itemSourceThreadKeys[mId])
        : normaliseSourceThreadKeyValue(entry.sourceThreadKey));
    liveSourceMap[mId] = mKey;
    hasLiveSourceEntries = true;
  }
  const nextItemSourceThreadKeys = hasLiveSourceEntries ? normaliseItemSourceThreadKeys(liveSourceMap) : null;
  const nextSourceThreadKey = nextItemSourceThreadKeys
    ? deriveSourceThreadKeyFromItemMap(nextItemSourceThreadKeys, null)
    : (primary && Object.prototype.hasOwnProperty.call(primary, "sourceThreadKey")
      ? normaliseSourceThreadKeyValue(primary.sourceThreadKey)
      : normaliseSourceThreadKeyValue(entry.sourceThreadKey));
  return Object.freeze({
    ...entry,
    state: nextState,
    count: nextCount,
    expiresAt: nextExpiresAt,
    members: nextMembers,
    label: nextLabel,
    questionId: nextQuestionId,
    approvalId: nextApprovalId,
    itemId: nextItemId,
    itemKind: nextItemKind,
    sourceThreadKey: nextSourceThreadKey,
    itemSourceThreadKeys: nextItemSourceThreadKeys,
  });
}

function expandItemToMembers(itemState, itemCount, itemExpiresAt, explicitMembers, itemMeta = null) {
  if (Array.isArray(explicitMembers) && explicitMembers.length > 0) {
    return [...explicitMembers];
  }
  const label = normaliseAttentionLabel(itemMeta?.label);
  const meta = itemMeta ? extractAttentionItemMeta(itemMeta) : {};
  const hasSourceThreadKey = Boolean(itemMeta && Object.prototype.hasOwnProperty.call(itemMeta, "sourceThreadKey"));
  const sourceThreadKeyProp = hasSourceThreadKey
    ? { sourceThreadKey: normaliseSourceThreadKeyValue(itemMeta.sourceThreadKey) }
    : {};
  if (itemState === "both") {
    return [
      Object.freeze({ state: "needs_input", expiresAt: null, count: 1, ...sourceThreadKeyProp }),
      Object.freeze({
        state: "needs_approval",
        expiresAt: itemExpiresAt,
        count: Math.max(1, (itemCount ?? 2) - 1),
        ...(label ? { label } : {}),
        ...meta,
        ...sourceThreadKeyProp,
      }),
    ];
  }
  return [Object.freeze({
    state: itemState,
    expiresAt: itemExpiresAt,
    count: itemCount ?? 1,
    ...(label ? { label } : {}),
    ...meta,
    ...sourceThreadKeyProp,
  })];
}

function isActiveAttentionState(state) {
  return state === "needs_input" || state === "needs_approval" || state === "both";
}

function normalizeStoredAttentionState(state) {
  if (state === "needs_approval") return "needs_approval";
  if (state === "both") return "both";
  return "needs_input";
}

function mergeAttentionStates(a, b) {
  const aInput = a === "needs_input" || a === "both";
  const aApproval = a === "needs_approval" || a === "both";
  const bInput = b === "needs_input" || b === "both";
  const bApproval = b === "needs_approval" || b === "both";
  const hasInput = aInput || bInput;
  const hasApproval = aApproval || bApproval;
  if (hasInput && hasApproval) return "both";
  if (hasApproval) return "needs_approval";
  return "needs_input";
}

export function normaliseAttentionCount(rawCount, state) {
  if (state === "none") return 0;
  if (rawCount === undefined || rawCount === null) return 1;
  const numeric = Number(rawCount);
  if (!Number.isFinite(numeric) || numeric < 1) return 1;
  return Math.floor(numeric);
}

function projectKeySuffix(project) {
  return project ? `::project:${project.toLowerCase()}` : "";
}

function entryTargetKey(target) {
  const projSuffix = projectKeySuffix(target.project);
  if (target.chatKey) return `chat:${target.chatKey}${projSuffix}`;
  const envPrefix = target.environmentId ? `env:${target.environmentId}::` : "";
  if (target.threadId) return `${envPrefix}thread:${target.threadId}${projSuffix}`;
  if (target.project) return `${envPrefix}project:${target.project.toLowerCase()}`;
  return null;
}

function matchesProjectForClear(targetProject, existingProject, exactProject = false) {
  if (!targetProject) return exactProject ? !existingProject : true;
  if (!existingProject) return false;
  return existingProject.toLowerCase() === targetProject.toLowerCase();
}

function resolveTarget(rawTarget, { defaultChatKey = null, resolveThreadId = null } = {}) {
  const project = normaliseAttentionProject(rawTarget?.project ?? rawTarget?.projectKey);
  const rawEnv = typeof rawTarget?.environmentId === "string" && rawTarget.environmentId.trim()
    ? rawTarget.environmentId.trim()
    : (typeof rawTarget?.environment_id === "string" && rawTarget.environment_id.trim()
      ? rawTarget.environment_id.trim()
      : (typeof rawTarget?.envId === "string" && rawTarget.envId.trim()
        ? rawTarget.envId.trim()
        : (typeof rawTarget?.env_id === "string" && rawTarget.env_id.trim()
          ? rawTarget.env_id.trim()
          : null)));
  const hasExplicit = rawTarget && typeof rawTarget === "object" && (
    (typeof rawTarget.chatKey === "string" && rawTarget.chatKey.trim().length > 0) ||
    (typeof rawTarget.threadKey === "string" && rawTarget.threadKey.trim().length > 0) ||
    rawEnv !== null ||
    (typeof rawTarget.threadId === "string" && rawTarget.threadId.trim().length > 0) ||
    (typeof rawTarget.href === "string" && rawTarget.href.trim().length > 0) ||
    (typeof rawTarget.threadLink === "string" && rawTarget.threadLink.trim().length > 0)
  );

  if (!hasExplicit) {
    if (defaultChatKey) {
      const parsedDefault = parseChatKey(defaultChatKey);
      if (parsedDefault) {
        return {
          chatKey: `${parsedDefault.environmentId}:${parsedDefault.threadId}`,
          environmentId: parsedDefault.environmentId,
          threadId: parsedDefault.threadId,
          project,
        };
      }
    }
    if (project) {
      return {
        chatKey: null,
        environmentId: null,
        threadId: null,
        rawThreadId: null,
        project,
      };
    }
    return null;
  }

  const parsed = parseThreadTarget(rawTarget, { allowBareThreadId: true });
  if (!parsed.ok) {
    if (project) {
      return {
        chatKey: null,
        environmentId: rawEnv,
        threadId: null,
        rawThreadId: null,
        project,
      };
    }
    return null;
  }

  if (parsed.environmentId && parsed.threadId) {
    return {
      chatKey: `${parsed.environmentId}:${parsed.threadId}`,
      environmentId: parsed.environmentId,
      threadId: parsed.threadId,
      sourceThreadKey: null,
      project,
    };
  }

  if (parsed.threadId) {
    if (typeof resolveThreadId === "function") {
      const resolved = resolveThreadId(parsed.threadId);
      if (resolved) {
        if (typeof resolved === "string") {
          const parsedResolved = parseChatKey(resolved);
          if (parsedResolved) {
            return {
              chatKey: `${parsedResolved.environmentId}:${parsedResolved.threadId}`,
              environmentId: parsedResolved.environmentId,
              threadId: parsedResolved.threadId,
              rawThreadId: parsedResolved.threadId !== parsed.threadId ? parsed.threadId : null,
              sourceThreadKey: parsed.threadId,
              project,
            };
          }
        } else if (
          typeof resolved === "object" &&
          typeof resolved.environmentId === "string" &&
          typeof resolved.threadId === "string"
        ) {
          const parsedResolved = parseChatKey(`${resolved.environmentId}:${resolved.threadId}`);
          if (parsedResolved) {
            return {
              chatKey: `${parsedResolved.environmentId}:${parsedResolved.threadId}`,
              environmentId: parsedResolved.environmentId,
              threadId: parsedResolved.threadId,
              rawThreadId: parsedResolved.threadId !== parsed.threadId ? parsed.threadId : null,
              sourceThreadKey: parsed.threadId,
              project,
            };
          }
        }
      }
    }
    return {
      chatKey: null,
      environmentId: null,
      threadId: parsed.threadId,
      rawThreadId: null,
      sourceThreadKey: parsed.threadId,
      project,
    };
  }

  if (project) {
    return {
      chatKey: null,
      environmentId: rawEnv,
      threadId: null,
      rawThreadId: null,
      project,
    };
  }

  return null;
}

export function normaliseAttentionItemId(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (
    !trimmed
    || trimmed.startsWith("widget-attention:")
    || trimmed.startsWith("widget-approval:")
    || trimmed.startsWith("shell-pending:")
  ) {
    return null;
  }
  return trimmed.slice(0, 160);
}

function normaliseAttentionItemKind(rawItem, approvalId) {
  const raw = typeof rawItem?.itemKind === "string"
    ? rawItem.itemKind
    : typeof rawItem?.kind === "string"
      ? rawItem.kind
      : typeof rawItem?.category === "string"
        ? rawItem.category
        : "";
  const lower = raw.trim().toLowerCase();
  if (lower === "approval" || lower === "secret_request" || rawItem?.isApproval === true || approvalId) {
    return "approval";
  }
  if (lower === "adr" || lower === "widget_adr") return "adr";
  if (lower === "ready_for_test" || lower === "sign_off" || lower === "widget_ready_for_test") return "ready_for_test";
  if (lower === "question") return "question";
  return null;
}

function normaliseAttentionLineageKeys(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    let candidate = null;
    if (typeof item === "string" && item.trim()) {
      candidate = item.trim();
    } else if (item && typeof item === "object") {
      candidate = typeof item.id === "string" && item.id.trim()
        ? item.id.trim()
        : typeof item.thread_id === "string" && item.thread_id.trim()
          ? item.thread_id.trim()
          : typeof item.threadId === "string" && item.threadId.trim()
            ? item.threadId.trim()
            : typeof item.link === "string" && item.link.trim()
              ? item.link.trim()
              : null;
    }
    if (!candidate || candidate.length > MAX_FEED_ID_LENGTH || UNSAFE_ID_PATTERN.test(candidate)) continue;
    if (!seen.has(candidate)) {
      seen.add(candidate);
      out.push(candidate);
      if (out.length >= 16) break;
    }
  }
  return out.length > 0 ? Object.freeze(out) : null;
}

function extractAttentionItemMeta(rawItem) {
  const questionId = normaliseAttentionItemId(rawItem?.questionId ?? rawItem?.question_id);
  const approvalId = normaliseAttentionItemId(rawItem?.approvalId ?? rawItem?.approval_id ?? rawItem?.requestId ?? rawItem?.request_id);
  const itemId = approvalId ?? questionId ?? normaliseAttentionItemId(rawItem?.itemId ?? rawItem?.item_id ?? rawItem?.id);
  const itemKind = normaliseAttentionItemKind(rawItem, approvalId);
  return {
    ...(questionId ? { questionId } : {}),
    ...(approvalId ? { approvalId } : {}),
    ...(itemId ? { itemId } : {}),
    ...(itemKind ? { itemKind } : {}),
  };
}

// A terminal update can still carry the previous presentation state. Treat
// it as a targeted clear in patch mode as well as in a complete snapshot.
function attentionState(item) {
  if (["answered", "resolved", "cancelled", "closed", "expired", "dismissed"].includes(item.status)) {
    return "none";
  }
  return ALLOWED_ATTENTION_STATES.includes(item.state) ? item.state : null;
}

export function parseWidgetAttentionMessage(data, { defaultChatKey = null, resolveThreadId = null } = {}) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  if (data.protocol !== WIDGET_PROTOCOL || data.type !== "t3:widget_attention") return null;

  if (Array.isArray(data.items)) {
    const mode = data.mode === undefined || data.mode === null ? "replace" : data.mode;
    if (typeof mode !== "string" || !ALLOWED_ATTENTION_MODES.includes(mode)) return null;

    const items = [];
    for (const rawItem of data.items) {
      if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
      const nextState = attentionState(rawItem);
      if (!nextState) continue;
      const target = resolveTarget(rawItem, { defaultChatKey: null, resolveThreadId });
      if (!target) continue;
      const hasExplicitNullProject =
        rawItem.exactProject === true
        || (Object.prototype.hasOwnProperty.call(rawItem, "project") && rawItem.project === null)
        || (Object.prototype.hasOwnProperty.call(rawItem, "projectKey") && rawItem.projectKey === null);
      const explicitSourceThreadKey = Object.prototype.hasOwnProperty.call(rawItem, "sourceThreadKey")
        ? { sourceThreadKey: normaliseSourceThreadKeyValue(rawItem.sourceThreadKey) }
        : {};
      const itemSourceThreadKeys = normaliseItemSourceThreadKeys(rawItem.itemSourceThreadKeys);
      const lineageKeys = normaliseAttentionLineageKeys(
        rawItem.lineageKeys ?? rawItem.lineage ?? rawItem.approval?.subject?.lineage_links ?? rawItem.approval?.subject?.lineage,
      );
      items.push({
        ...target,
        ...explicitSourceThreadKey,
        ...(itemSourceThreadKeys ? { itemSourceThreadKeys } : {}),
        ...(lineageKeys ? { lineageKeys } : {}),
        exactProject: hasExplicitNullProject,
        ...extractAttentionItemMeta(rawItem),
        state: nextState,
        hasCount: rawItem.count != null,
        count: normaliseAttentionCount(rawItem.count, nextState),
        label: normaliseAttentionLabel(rawItem.label),
        expiresAt: normaliseAttentionExpiresAt(
          rawItem.expiresAt ?? rawItem.expires_at ?? rawItem.expiry ?? rawItem.approval?.expires_at ?? rawItem.approval?.expiry,
        ),
        members: normaliseAttentionMembers(rawItem.members),
      });
    }
    return { kind: "batch", mode, items };
  }

  const state = attentionState(data);
  if (!state) return null;
  const target = resolveTarget(data, { defaultChatKey, resolveThreadId });
  if (!target) return null;
  const hasExplicitNullProject =
    data.exactProject === true
    || (Object.prototype.hasOwnProperty.call(data, "project") && data.project === null)
    || (Object.prototype.hasOwnProperty.call(data, "projectKey") && data.projectKey === null);
  const explicitSourceThreadKey = Object.prototype.hasOwnProperty.call(data, "sourceThreadKey")
    ? { sourceThreadKey: normaliseSourceThreadKeyValue(data.sourceThreadKey) }
    : {};
  const itemSourceThreadKeys = normaliseItemSourceThreadKeys(data.itemSourceThreadKeys);
  const lineageKeys = normaliseAttentionLineageKeys(
    data.lineageKeys ?? data.lineage ?? data.approval?.subject?.lineage_links ?? data.approval?.subject?.lineage,
  );
  return {
    kind: "single",
    item: {
      ...target,
      ...explicitSourceThreadKey,
      ...(itemSourceThreadKeys ? { itemSourceThreadKeys } : {}),
      ...(lineageKeys ? { lineageKeys } : {}),
      exactProject: hasExplicitNullProject,
      ...extractAttentionItemMeta(data),
      state,
      hasCount: data.count != null,
      count: normaliseAttentionCount(data.count, state),
      label: normaliseAttentionLabel(data.label),
      expiresAt: normaliseAttentionExpiresAt(
        data.expiresAt ?? data.expires_at ?? data.expiry ?? data.approval?.expires_at ?? data.approval?.expiry,
      ),
      members: normaliseAttentionMembers(data.members),
    },
  };
}

let hostThreadIdResolver = null;

export function setHostThreadIdResolver(resolver) {
  const next = typeof resolver === "function" ? resolver : null;
  hostThreadIdResolver = next;
  return () => {
    if (hostThreadIdResolver === next) {
      hostThreadIdResolver = null;
    }
  };
}

export function getHostThreadIdResolver() {
  return hostThreadIdResolver;
}

export function createWidgetAttentionStore({
  windowImpl = globalThis.window ?? null,
  storage = getDefaultStorage(windowImpl),
  storageKey = ATTENTION_STORAGE_KEY,
  resolveThreadId = null,
  now = () => Date.now(),
} = {}) {
  // sourceId -> Map<targetKey, FrozenEntry>
  const entriesBySource = new Map();
  // A response may arrive before its open event. Keep its identity until
  // a complete source snapshot acknowledges the removal.
  const closedBySource = new Map();
  const identity = (target, id) => JSON.stringify([entryTargetKey(target), id]);

  function rememberClosed(sourceId, item) {
    if (!item.itemId) return;
    let closed = closedBySource.get(sourceId);
    if (!closed) closedBySource.set(sourceId, closed = new Set());
    closed.add(identity(item, item.itemId));
  }

  function filterClosed(sourceId, item, retained = null) {
    const closed = closedBySource.get(sourceId);
    if (!closed) return item;
    const isClosed = member => {
      if (!member.itemId) return false;
      const key = identity(item, member.itemId);
      if (!closed.has(key)) return false;
      retained?.add(key);
      return true;
    };
    if (!item.members) return isClosed(item) ? null : item;
    const live = item.members.filter(m => !isClosed(m));
    if (live.length === item.members.length) return item;
    return live.length ? withLiveMembers(item, live) : null;
  }
  const listeners = new Set();
  const routedListeners = new Set();
  let routedProjectsByChatKey = new Map();
  let routedTargetsByChatKey = new Map();
  let routedNotifyScheduled = false;
  let expiryTimer = null;
  let snapshot = EMPTY_LIST;

  function activeResolver(override) {
    return override ?? resolveThreadId ?? getHostThreadIdResolver();
  }

  function clearExpiryTimer() {
    if (expiryTimer !== null) {
      if (typeof clearTimeout === "function") clearTimeout(expiryTimer);
      expiryTimer = null;
    }
  }

  function scheduleExpiryPrune() {
    clearExpiryTimer();
    if (typeof setTimeout !== "function") return;
    let earliest = Infinity;
    for (const sourceMap of entriesBySource.values()) {
      for (const entry of sourceMap.values()) {
        const nextDeadline = earliestExpiryForEntry(entry);
        if (typeof nextDeadline === "number" && Number.isFinite(nextDeadline) && nextDeadline < earliest) {
          earliest = nextDeadline;
        }
      }
    }
    if (!Number.isFinite(earliest)) return;
    const delay = Math.max(0, Math.min(2_147_483_647, earliest - now()));
    expiryTimer = setTimeout(() => {
      expiryTimer = null;
      pruneExpired();
    }, delay);
    if (expiryTimer && typeof expiryTimer.unref === "function") {
      expiryTimer.unref();
    }
  }

  function pruneExpired() {
    const nowMs = now();
    let changed = false;
    for (const [sourceId, sourceMap] of [...entriesBySource.entries()]) {
      for (const [tKey, entry] of [...sourceMap.entries()]) {
        const next = deriveEntryFromMembers(entry, nowMs);
        if (!next) {
          sourceMap.delete(tKey);
          changed = true;
        } else if (next !== entry) {
          sourceMap.set(tKey, next);
          changed = true;
        }
      }
      if (sourceMap.size === 0) {
        entriesBySource.delete(sourceId);
      }
    }
    if (changed) {
      persist();
      notify();
    } else {
      scheduleExpiryPrune();
    }
    return changed;
  }

  function rebuildSnapshot() {
    const all = [];
    const nowMs = now();
    for (const sourceMap of entriesBySource.values()) {
      for (const entry of sourceMap.values()) {
        const live = deriveEntryFromMembers(entry, nowMs);
        if (!live) continue;
        all.push(live);
      }
    }
    all.sort((a, b) => b.updatedAt - a.updatedAt || a.sourceId.localeCompare(b.sourceId)
      || (a.chatKey ?? a.threadId ?? a.project ?? "").localeCompare(b.chatKey ?? b.threadId ?? b.project ?? ""));
    snapshot = all.length > 0 ? Object.freeze(all) : EMPTY_LIST;
    scheduleExpiryPrune();
  }

  function notify() {
    rebuildSnapshot();
    for (const listener of listeners) listener();
  }

  function persist() {
    if (!storage) return;
    if (entriesBySource.size === 0) {
      try {
        storage.removeItem(storageKey);
      } catch {
        // Ignore storage errors.
      }
      return;
    }
    const items = [];
    for (const sourceMap of entriesBySource.values()) {
      for (const entry of sourceMap.values()) {
        items.push({
          sourceId: entry.sourceId,
          chatKey: entry.chatKey,
          environmentId: entry.environmentId,
          threadId: entry.threadId,
          ...(entry.rawThreadId ? { rawThreadId: entry.rawThreadId } : {}),
          ...(entry.sourceThreadKey ? { sourceThreadKey: entry.sourceThreadKey } : {}),
          ...(entry.itemSourceThreadKeys ? { itemSourceThreadKeys: entry.itemSourceThreadKeys } : {}),
          ...(entry.lineageKeys ? { lineageKeys: entry.lineageKeys } : {}),
          ...(entry.project ? { project: entry.project } : {}),
          ...(entry.expiresAt ? { expiresAt: entry.expiresAt } : {}),
          ...(Array.isArray(entry.members) && entry.members.length > 0 ? { members: entry.members } : {}),
          ...(entry.questionId ? { questionId: entry.questionId } : {}),
          ...(entry.approvalId ? { approvalId: entry.approvalId } : {}),
          ...(entry.itemId ? { itemId: entry.itemId } : {}),
          ...(entry.itemKind ? { itemKind: entry.itemKind } : {}),
          state: entry.state,
          count: entry.count,
          label: entry.label,
          updatedAt: entry.updatedAt,
        });
      }
    }
    try {
      storage.setItem(storageKey, JSON.stringify({ v: 1, items }));
    } catch {
      // Ignore quota or restricted storage errors.
    }
  }

  function hydrate() {
    if (!storage) return;
    let raw = null;
    try {
      raw = storage.getItem(storageKey);
    } catch {
      return;
    }
    if (typeof raw !== "string" || !raw.trim()) return;
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.items)) return;

    for (const item of parsed.items) {
      if (!item || typeof item !== "object") continue;
      if (!isActiveAttentionState(attentionState(item))) continue;
      const expiresAt = normaliseAttentionExpiresAt(item.expiresAt ?? item.expires_at ?? item.expiry);
      if (expiresAt !== null && expiresAt <= now()) continue;
      const sourceId = normaliseAttentionSourceId(item.sourceId);
      if (!sourceId) continue;
      const target = resolveTarget(item, { resolveThreadId: activeResolver(null) });
      if (!target) continue;
      const tKey = entryTargetKey(target);
      if (!tKey) continue;
      const updatedAt = Number.isFinite(Number(item.updatedAt)) && Number(item.updatedAt) > 0
        ? Math.round(Number(item.updatedAt))
        : now();
      const persistedAlias = typeof item.rawThreadId === "string" && item.rawThreadId.trim()
        ? item.rawThreadId.trim()
        : null;
      const persistedSourceThreadKey = typeof item.sourceThreadKey === "string" && item.sourceThreadKey.trim()
        ? item.sourceThreadKey.trim()
        : null;
      const persistedItemSourceThreadKeys = normaliseItemSourceThreadKeys(item.itemSourceThreadKeys);
      const persistedLineageKeys = normaliseAttentionLineageKeys(item.lineageKeys);
      const itemMeta = extractAttentionItemMeta(item);
      const storedState = normalizeStoredAttentionState(item.state);
      const resolvedSourceFallback = target.sourceThreadKey ?? persistedSourceThreadKey ?? null;
      const storedMembers = normaliseAttentionMembers(item.members)
        ?? reconstructLegacyAttentionMembers(item, persistedItemSourceThreadKeys, storedState, itemMeta);
      const rawEntry = Object.freeze({
        sourceId,
        chatKey: target.chatKey,
        environmentId: target.environmentId,
        threadId: target.threadId,
        rawThreadId: target.rawThreadId ?? persistedAlias ?? null,
        sourceThreadKey: deriveSourceThreadKeyFromItemMap(persistedItemSourceThreadKeys, resolvedSourceFallback),
        itemSourceThreadKeys: persistedItemSourceThreadKeys,
        ...(persistedLineageKeys ? { lineageKeys: persistedLineageKeys } : {}),
        project: target.project ?? null,
        expiresAt,
        members: storedMembers,
        questionId: itemMeta.questionId ?? null,
        approvalId: itemMeta.approvalId ?? null,
        itemId: itemMeta.itemId ?? null,
        itemKind: itemMeta.itemKind ?? null,
        state: storedState,
        count: normaliseAttentionCount(item.count, storedState),
        label: normaliseAttentionLabel(item.label),
        updatedAt,
      });
      const entry = deriveEntryFromMembers(rawEntry, now());
      if (!entry) continue;
      let sourceMap = entriesBySource.get(sourceId);
      if (!sourceMap) {
        sourceMap = new Map();
        entriesBySource.set(sourceId, sourceMap);
      }
      sourceMap.set(tKey, entry);
    }
    rebuildSnapshot();
  }

  function entriesEqual(a, b) {
    if (!a || !b) return false;
    return a.sourceId === b.sourceId
      && a.chatKey === b.chatKey
      && a.environmentId === b.environmentId
      && a.threadId === b.threadId
      && (a.rawThreadId ?? null) === (b.rawThreadId ?? null)
      && (a.sourceThreadKey ?? null) === (b.sourceThreadKey ?? null)
      && itemSourceThreadKeysEqual(a.itemSourceThreadKeys, b.itemSourceThreadKeys)
      && (a.project ?? null) === (b.project ?? null)
      && (a.expiresAt ?? null) === (b.expiresAt ?? null)
      && membersEqual(a.members, b.members)
      && (a.questionId ?? null) === (b.questionId ?? null)
      && (a.approvalId ?? null) === (b.approvalId ?? null)
      && (a.itemId ?? null) === (b.itemId ?? null)
      && (a.itemKind ?? null) === (b.itemKind ?? null)
      && a.state === b.state
      && a.count === b.count
      && a.label === b.label;
  }

  function removeMatchingTarget(sourceMap, target) {
    let removed = false;
    const tKey = entryTargetKey(target);
    const aliasIds = new Set();
    if (target.threadId) aliasIds.add(target.threadId);
    if (target.rawThreadId) aliasIds.add(target.rawThreadId);
    for (const [k, existing] of sourceMap.entries()) {
      const targetEnv = target.environmentId ?? null;
      const existingEnv = existing.environmentId ?? null;
      const envCompatible = !targetEnv || !existingEnv || targetEnv === existingEnv;
      const matchesThread = envCompatible && (
        (target.chatKey && existing.chatKey === target.chatKey) ||
        (existing.rawThreadId && aliasIds.has(existing.rawThreadId)) ||
        (existing.threadId && aliasIds.has(existing.threadId))
      );
      const matchesProjectOnly =
        !target.chatKey && !target.threadId && target.project &&
        !existing.chatKey && !existing.threadId &&
        existing.project && existing.project.toLowerCase() === target.project.toLowerCase() &&
        (existing.environmentId ?? null) === (target.environmentId ?? null);
      if (
        k === tKey ||
        (matchesThread && matchesProjectForClear(target.project, existing.project, Boolean(target.exactProject))) ||
        matchesProjectOnly
      ) {
        if (target.itemId) {
          const members = existing.members ?? [existing];
          const live = members.filter(member => member.itemId !== target.itemId);
          if (live.length === members.length) continue;
          if (live.length) {
            sourceMap.set(k, withLiveMembers(existing, live));
            removed = true;
            continue;
          }
        }
        sourceMap.delete(k);
        removed = true;
      }
    }
    return removed;
  }

  function applySingleItem(sourceId, item) {
    const tKey = entryTargetKey(item);
    if (!tKey) return false;

    if (item.state === "none" || isAttentionEntryExpired(item, now())) {
      rememberClosed(sourceId, item);
      const sourceMap = entriesBySource.get(sourceId);
      if (!sourceMap) return false;
      const removed = removeMatchingTarget(sourceMap, item);
      if (sourceMap.size === 0) entriesBySource.delete(sourceId);
      return removed;
    }

    item = filterClosed(sourceId, item);
    if (!item) return false;
    const itemExpiresAt = item.expiresAt;
    let sourceMap = entriesBySource.get(sourceId);
    if (!sourceMap) {
      sourceMap = new Map();
      entriesBySource.set(sourceId, sourceMap);
    }

    // If we previously stored an unresolved bare threadId (or alias slug) and now have a full chatKey, migrate it.
    const projSuffix = projectKeySuffix(item.project);
    if (item.chatKey && item.threadId) {
      sourceMap.delete(`thread:${item.threadId}${projSuffix}`);
    }
    if (item.chatKey && item.rawThreadId) {
      sourceMap.delete(`thread:${item.rawThreadId}${projSuffix}`);
    }

    const prev = sourceMap.get(tKey);
    const rawThreadId = item.rawThreadId ?? prev?.rawThreadId ?? null;
    const project = item.project ?? prev?.project ?? null;
    const incomingKind = item.itemKind ?? (item.approvalId ? "approval" : item.questionId ? "question" : null);
    const prevKind = prev?.itemKind ?? (prev?.approvalId ? "approval" : prev?.questionId ? "question" : null);
    const kindChanged = Boolean(incomingKind && prevKind && incomingKind !== prevKind);
    const itemKind = incomingKind ?? prevKind ?? null;
    let questionId = null;
    let approvalId = null;
    if (itemKind === "approval") {
      approvalId = item.approvalId ?? (!kindChanged ? (prev?.approvalId ?? null) : null);
      questionId = item.questionId ?? (!kindChanged ? (prev?.questionId ?? null) : null);
    } else if (itemKind === "question") {
      questionId = item.questionId ?? (!kindChanged ? (prev?.questionId ?? null) : null);
      approvalId = null;
    } else {
      questionId = item.questionId ?? prev?.questionId ?? null;
      approvalId = item.approvalId ?? prev?.approvalId ?? null;
    }
    const itemId = item.itemId
      ?? (itemKind === "question" ? questionId : (approvalId ?? questionId))
      ?? (!kindChanged ? (prev?.itemId ?? null) : null);
    const incomingSourceThreadKey = item.sourceThreadKey !== undefined
      ? normaliseSourceThreadKeyValue(item.sourceThreadKey)
      : (prev?.sourceThreadKey ?? null);
    const itemSourceThreadKeys = item.itemSourceThreadKeys
      ? normaliseItemSourceThreadKeys(item.itemSourceThreadKeys)
      : (itemId ? normaliseItemSourceThreadKeys({ [itemId]: incomingSourceThreadKey }) : null);
    const lineageKeys = normaliseAttentionLineageKeys(item.lineageKeys ?? prev?.lineageKeys);
    const sourceThreadKey = deriveSourceThreadKeyFromItemMap(itemSourceThreadKeys, incomingSourceThreadKey);
    const storedState = normalizeStoredAttentionState(item.state);
    const itemMembers = normaliseAttentionMembers(item.members);
    const rawNext = Object.freeze({
      sourceId,
      chatKey: item.chatKey,
      environmentId: item.environmentId,
      threadId: item.threadId,
      rawThreadId,
      sourceThreadKey,
      itemSourceThreadKeys,
      ...(lineageKeys ? { lineageKeys } : {}),
      project,
      expiresAt: itemExpiresAt,
      members: itemMembers,
      questionId,
      approvalId,
      itemId,
      itemKind,
      state: storedState,
      count: item.count,
      label: item.label,
      updatedAt: prev && entriesEqual(prev, { ...item, state: storedState, rawThreadId, sourceThreadKey, itemSourceThreadKeys, project, expiresAt: itemExpiresAt, members: itemMembers, questionId, approvalId, itemId, itemKind, sourceId }) ? prev.updatedAt : now(),
    });
    let next = deriveEntryFromMembers(rawNext, now());
    // A counted patch describes the whole target. An individual event
    // changes just its own member, including when it arrives out of order.
    if (prev && next && !item.hasCount && !item.members && item.itemId && item.state !== "both") {
      const siblings = (prev.members ?? [prev]).filter(m => m.itemId && m.itemId !== item.itemId);
      if (siblings.length) {
        const members = normaliseAttentionMembers([item, ...siblings]);
        next = withLiveMembers(next, members);
      }
    }
    if (!next) {
      const removed = removeMatchingTarget(sourceMap, item);
      if (sourceMap.size === 0) entriesBySource.delete(sourceId);
      return removed;
    }

    if (prev && entriesEqual(prev, next)) return false;
    sourceMap.set(tKey, next);
    return true;
  }

  function applyMessage(rawSourceId, data, { defaultChatKey = null, resolveThreadId: overrideResolver = null } = {}) {
    const sourceId = normaliseAttentionSourceId(rawSourceId);
    if (!sourceId) return false;
    const parsed = parseWidgetAttentionMessage(data, {
      defaultChatKey,
      resolveThreadId: activeResolver(overrideResolver),
    });
    if (!parsed) return false;

    let changed = false;
    if (parsed.kind === "single") {
      changed = applySingleItem(sourceId, parsed.item);
    } else if (parsed.mode === "patch") {
      for (const item of parsed.items) {
        if (applySingleItem(sourceId, item)) changed = true;
      }
    } else {
      // mode === "replace"
      const prevMap = entriesBySource.get(sourceId) ?? new Map();
      const nextMap = new Map();
      const retained = new Set();
      for (const item of parsed.items) {
        if (item.state === "none" && item.itemId) {
          rememberClosed(sourceId, item);
          retained.add(identity(item, item.itemId));
        }
      }
      for (const raw of parsed.items) {
        if (!isActiveAttentionState(raw.state)) continue;
        const item = filterClosed(sourceId, raw, retained);
        if (!item) continue;
        const itemExpiresAt = normaliseAttentionExpiresAt(item.expiresAt ?? item.expires_at ?? item.expiry);
        if (itemExpiresAt !== null && itemExpiresAt <= now()) continue;
        const tKey = entryTargetKey(item);
        if (!tKey) continue;
        const prev = prevMap.get(tKey);
        const existingInBatch = nextMap.get(tKey);
        const rawThreadId = item.rawThreadId ?? existingInBatch?.rawThreadId ?? prev?.rawThreadId ?? null;
        const currentSourceKey = normaliseSourceThreadKeyValue(item.sourceThreadKey);
        const project = item.project ?? existingInBatch?.project ?? null;
        const isProjectOnly = !item.chatKey && !item.threadId;
        const itemState = normalizeStoredAttentionState(item.state);
        const mergedState = existingInBatch
          ? mergeAttentionStates(existingInBatch.state, itemState)
          : itemState;
        const incomingKind = item.itemKind ?? (item.approvalId ? "approval" : item.questionId ? "question" : null);
        const currentItemId = item.itemId
          ?? (incomingKind === "question" ? (item.questionId ?? null) : (item.approvalId ?? item.questionId ?? null));
        const isDistinctThreadItem = Boolean(
          currentItemId
          && existingInBatch?.itemSourceThreadKeys
          && !Object.prototype.hasOwnProperty.call(existingInBatch.itemSourceThreadKeys, currentItemId),
        );
        const count = existingInBatch && (isProjectOnly || isDistinctThreadItem)
          ? (existingInBatch.count ?? 1) + (item.count ?? 1)
          : item.count;
        const label = existingInBatch && isProjectOnly ? (existingInBatch.label ?? item.label) : item.label;
        const itemMembers = normaliseAttentionMembers(item.members);
        const mergedMembersList = existingInBatch
          ? [
            ...expandItemToMembers(existingInBatch.state, existingInBatch.count, existingInBatch.expiresAt, existingInBatch.members, existingInBatch),
            ...expandItemToMembers(itemState, item.count, itemExpiresAt, itemMembers, { ...item, sourceThreadKey: currentSourceKey }),
          ]
          : itemMembers;
        const mergedMembers = Array.isArray(mergedMembersList) && mergedMembersList.length > 1
          ? Object.freeze(mergedMembersList)
          : null;
        const mergedExpiresAt = existingInBatch
          ? (existingInBatch.expiresAt !== null && itemExpiresAt !== null
            ? Math.max(existingInBatch.expiresAt, itemExpiresAt)
            : null)
          : itemExpiresAt;
        const batchKind = existingInBatch?.itemKind ?? (existingInBatch?.approvalId ? "approval" : existingInBatch?.questionId ? "question" : null);
        const batchKindChanged = Boolean(incomingKind && batchKind && incomingKind !== batchKind);
        const itemKind = incomingKind ?? batchKind ?? null;
        let questionId = null;
        let approvalId = null;
        if (itemKind === "approval") {
          approvalId = item.approvalId ?? (!batchKindChanged ? (existingInBatch?.approvalId ?? null) : null);
          questionId = item.questionId ?? (!batchKindChanged ? (existingInBatch?.questionId ?? null) : null);
        } else if (itemKind === "question") {
          questionId = item.questionId ?? (!batchKindChanged ? (existingInBatch?.questionId ?? null) : null);
          approvalId = null;
        } else {
          questionId = item.questionId ?? existingInBatch?.questionId ?? null;
          approvalId = item.approvalId ?? existingInBatch?.approvalId ?? null;
        }
        const itemId = item.itemId
          ?? (itemKind === "question" ? questionId : (approvalId ?? questionId))
          ?? (!batchKindChanged ? (existingInBatch?.itemId ?? null) : null);
        const mergedSourceMapObj = {
          ...(existingInBatch?.itemSourceThreadKeys ?? {}),
          ...(item.itemSourceThreadKeys ?? {}),
          ...(currentItemId ? { [currentItemId]: currentSourceKey } : {}),
        };
        const itemSourceThreadKeys = Object.keys(mergedSourceMapObj).length > 0
          ? normaliseItemSourceThreadKeys(mergedSourceMapObj)
          : null;
        const mergedLineageKeys = normaliseAttentionLineageKeys([
          ...(existingInBatch?.lineageKeys ?? []),
          ...(item.lineageKeys ?? []),
        ]);
        const sourceThreadKey = itemSourceThreadKeys
          ? deriveSourceThreadKeyFromItemMap(itemSourceThreadKeys, null)
          : existingInBatch
            ? ((existingInBatch.sourceThreadKey ?? null) === currentSourceKey ? currentSourceKey : null)
            : currentSourceKey;
        const rawCandidate = Object.freeze({
          sourceId,
          chatKey: item.chatKey,
          environmentId: item.environmentId,
          threadId: item.threadId,
          rawThreadId,
          sourceThreadKey,
          itemSourceThreadKeys,
          ...(mergedLineageKeys ? { lineageKeys: mergedLineageKeys } : {}),
          project,
          expiresAt: mergedExpiresAt,
          members: mergedMembers,
          questionId,
          approvalId,
          itemId,
          itemKind,
          state: mergedState,
          count,
          label,
          updatedAt: prev && entriesEqual(prev, { ...item, state: mergedState, count, label, rawThreadId, sourceThreadKey, itemSourceThreadKeys, project, expiresAt: mergedExpiresAt, members: mergedMembers, questionId, approvalId, itemId, itemKind, sourceId }) ? prev.updatedAt : now(),
        });
        const candidate = deriveEntryFromMembers(rawCandidate, now());
        if (!candidate) continue;
        nextMap.set(tKey, candidate);
      }

      if (retained.size) closedBySource.set(sourceId, retained);
      else closedBySource.delete(sourceId);

      if (prevMap.size !== nextMap.size) {
        changed = true;
      } else {
        for (const [k, v] of nextMap.entries()) {
          if (!entriesEqual(prevMap.get(k), v)) {
            changed = true;
            break;
          }
        }
      }

      if (changed) {
        if (nextMap.size === 0) {
          entriesBySource.delete(sourceId);
        } else {
          entriesBySource.set(sourceId, nextMap);
        }
      }
    }

    if (changed) {
      persist();
      notify();
    }
    return changed;
  }

  function patchTargetAcrossSources(
    data,
    {
      defaultChatKey = null,
      resolveThreadId: overrideResolver = null,
      fallbackSourceId = null,
      sourceIds = null,
      openedItemId = null,
    } = {},
  ) {
    const parsed = parseWidgetAttentionMessage(data, {
      defaultChatKey,
      resolveThreadId: activeResolver(overrideResolver),
    });
    if (!parsed) return false;
    const items = parsed.kind === "single" ? [parsed.item] : parsed.items;
    if (items.length === 0) return false;

    const allowedSources = sourceIds
      ? new Set(
        [...sourceIds]
          .map((id) => normaliseAttentionSourceId(id))
          .filter(Boolean),
      )
      : null;
    const primaryFallback = normaliseAttentionSourceId(fallbackSourceId);

    let changed = false;
    for (const item of items) {
      if (item.state === "none") {
        const candidateSourceIds = allowedSources
          ? [...allowedSources]
          : [...entriesBySource.keys()];
        for (const sid of candidateSourceIds) {
          if (applySingleItem(sid, item)) {
            changed = true;
          }
        }
        continue;
      }

      // Only an explicit live open event can undo a targeted response.
      // Snapshot refreshes and sibling updates must still filter closed IDs.
      const opened = normaliseAttentionItemId(openedItemId);
      if (opened && (item.members ?? [item]).some(member => member.itemId === opened)) {
        const key = identity(item, opened);
        for (const [sid, closed] of closedBySource) {
          if (allowedSources && !allowedSources.has(sid)) continue;
          if (closed.delete(key) && !closed.size) closedBySource.delete(sid);
        }
      }
      // state === "needs_input": update any existing source tracking this target,
      // and ensure the fallback source records it if none currently track it.
      let matchedExisting = false;
      const candidateSourceIds = allowedSources
        ? [...allowedSources]
        : [...entriesBySource.keys()];
      for (const sid of candidateSourceIds) {
        const sourceMap = entriesBySource.get(sid);
        if (!sourceMap) continue;
        const tKey = entryTargetKey(item);
        const hasTarget = Boolean(
          (tKey && sourceMap.has(tKey))
          || (item.threadId && sourceMap.has(`thread:${item.threadId}`))
          || (item.rawThreadId && sourceMap.has(`thread:${item.rawThreadId}`)),
        );
        if (hasTarget) {
          matchedExisting = true;
          if (applySingleItem(sid, item)) {
            changed = true;
          }
        }
      }
      if (!matchedExisting && primaryFallback) {
        if (applySingleItem(primaryFallback, item)) {
          changed = true;
        }
      }
    }

    if (changed) {
      persist();
      notify();
    }
    return changed;
  }

  function clearSource(rawSourceId) {
    const sourceId = normaliseAttentionSourceId(rawSourceId);
    closedBySource.delete(sourceId);
    if (!sourceId || !entriesBySource.has(sourceId)) return false;
    entriesBySource.delete(sourceId);
    persist();
    notify();
    return true;
  }

  function clearSourceForChat(rawSourceId, chatKey) {
    const sourceId = normaliseAttentionSourceId(rawSourceId);
    if (!sourceId || !chatKey) return false;
    const sourceMap = entriesBySource.get(sourceId);
    if (!sourceMap) return false;
    const parsed = parseChatKey(chatKey);
    const target = parsed
      ? { chatKey: `${parsed.environmentId}:${parsed.threadId}`, environmentId: parsed.environmentId, threadId: parsed.threadId }
      : { chatKey, environmentId: null, threadId: null };
    const removed = removeMatchingTarget(sourceMap, target);
    if (!removed) return false;
    if (sourceMap.size === 0) entriesBySource.delete(sourceId);
    persist();
    notify();
    return true;
  }

  function getSnapshot() {
    return snapshot;
  }

  function getNeedsInputForChat(chatKey) {
    if (!chatKey) return EMPTY_LIST;
    const parsed = parseChatKey(chatKey);
    const matches = snapshot.filter((entry) =>
      entry.chatKey === chatKey || (parsed && entry.chatKey === null && entry.threadId === parsed.threadId));
    return matches.length > 0 ? Object.freeze(matches) : EMPTY_LIST;
  }

  function setRoutedProjects(nextMap) {
    const normalized = new Map();
    if (nextMap instanceof Map) {
      for (const [chatKey, projects] of nextMap.entries()) {
        if (typeof chatKey !== "string" || !chatKey.trim()) continue;
        const key = chatKey.trim();
        const items = [];
        const seen = new Set();
        const iter = projects instanceof Set || Array.isArray(projects) ? projects : [];
        for (const p of iter) {
          const norm = normaliseAttentionProject(p);
          if (!norm) continue;
          const lower = norm.toLowerCase();
          if (seen.has(lower)) continue;
          seen.add(lower);
          items.push(norm);
        }
        if (items.length > 0) {
          items.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
          normalized.set(key, Object.freeze(items));
        }
      }
    }
    let changed = normalized.size !== routedProjectsByChatKey.size;
    if (!changed) {
      for (const [k, nextList] of normalized.entries()) {
        const prevList = routedProjectsByChatKey.get(k);
        if (!prevList || prevList.length !== nextList.length || prevList.some((v, i) => v !== nextList[i])) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return false;
    routedProjectsByChatKey = normalized;
    if (!routedNotifyScheduled && routedListeners.size > 0) {
      routedNotifyScheduled = true;
      const run = () => {
        routedNotifyScheduled = false;
        for (const listener of routedListeners) listener();
      };
      if (typeof globalThis.queueMicrotask === "function") {
        globalThis.queueMicrotask(run);
      } else {
        Promise.resolve().then(run);
      }
    }
    return true;
  }

  function getRoutedProjectsForChat(chatKey) {
    if (typeof chatKey !== "string" || !chatKey.trim()) return EMPTY_LIST;
    return routedProjectsByChatKey.get(chatKey.trim()) ?? EMPTY_LIST;
  }

  function setRoutedTargets(nextMap) {
    const normalized = new Map();
    if (nextMap instanceof Map) {
      for (const [chatKey, targets] of nextMap.entries()) {
        if (typeof chatKey !== "string" || !chatKey.trim()) continue;
        const key = chatKey.trim();
        const items = [];
        const seen = new Set();
        const iter = Array.isArray(targets) || targets instanceof Set ? targets : [];
        for (const t of iter) {
          if (!t || typeof t !== "object") continue;
          const project = normaliseAttentionProject(t.project);
          const tChatKey = typeof t.chatKey === "string" && t.chatKey.trim() ? t.chatKey.trim() : null;
          const tThreadId = typeof t.threadId === "string" && t.threadId.trim() ? t.threadId.trim() : null;
          const tEnvId = typeof t.environmentId === "string" && t.environmentId.trim() ? t.environmentId.trim() : null;
          if (!project && !tChatKey && !tThreadId) continue;
          const sig = `${(project ?? "").toLowerCase()}|${tChatKey ?? ""}|${tThreadId ?? ""}|${tEnvId ?? ""}`;
          if (seen.has(sig)) continue;
          seen.add(sig);
          items.push(Object.freeze({
            project,
            chatKey: tChatKey,
            threadId: tThreadId,
            environmentId: tEnvId,
            _sig: sig,
          }));
        }
        if (items.length > 0) {
          items.sort((a, b) => a._sig.localeCompare(b._sig));
          normalized.set(key, Object.freeze(items));
        }
      }
    }
    let changed = normalized.size !== routedTargetsByChatKey.size;
    if (!changed) {
      for (const [k, nextList] of normalized.entries()) {
        const prevList = routedTargetsByChatKey.get(k);
        if (!prevList || prevList.length !== nextList.length || prevList.some((v, i) => v._sig !== nextList[i]._sig)) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return false;
    routedTargetsByChatKey = normalized;
    if (!routedNotifyScheduled && routedListeners.size > 0) {
      routedNotifyScheduled = true;
      const run = () => {
        routedNotifyScheduled = false;
        for (const listener of routedListeners) listener();
      };
      if (typeof globalThis.queueMicrotask === "function") {
        globalThis.queueMicrotask(run);
      } else {
        Promise.resolve().then(run);
      }
    }
    return true;
  }

  function getRoutedTargetsForChat(chatKey) {
    if (typeof chatKey !== "string" || !chatKey.trim()) return EMPTY_LIST;
    return routedTargetsByChatKey.get(chatKey.trim()) ?? EMPTY_LIST;
  }

  function subscribeRoutedProjects(listener) {
    routedListeners.add(listener);
    return () => {
      routedListeners.delete(listener);
    };
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  hydrate();

  return {
    applyMessage,
    patchTargetAcrossSources,
    clearSource,
    clearSourceForChat,
    pruneExpired,
    getSnapshot,
    getEntries: getSnapshot,
    getNeedsInputForChat,
    setRoutedProjects,
    getRoutedProjectsForChat,
    setRoutedTargets,
    getRoutedTargetsForChat,
    subscribeRoutedProjects,
    getResolveThreadId: () => activeResolver(null),
    subscribe,
  };
}

export function createAttentionFeedRegistry({
  windowImpl = globalThis.window ?? null,
  documentImpl = globalThis.document ?? null,
  storage = getDefaultStorage(windowImpl),
  storageKey = ATTENTION_FEEDS_STORAGE_KEY,
  isTrustedFrame = (source, event) => isTrustedComposerFrame(source, documentImpl, event, windowImpl),
  onUnregister = null,
  maxProcessedDirectives = MAX_PROCESSED_FEED_DIRECTIVES,
  now = () => Date.now(),
} = {}) {
  const feedsById = new Map();
  const processedDirectives = new Set();
  const listeners = new Set();
  let snapshot = EMPTY_LIST;
  let listening = false;
  let explicitStartCount = 0;

  function rebuildSnapshot() {
    const list = [...feedsById.values()];
    snapshot = list.length > 0 ? Object.freeze(list) : EMPTY_LIST;
  }

  function notify() {
    rebuildSnapshot();
    for (const listener of listeners) listener();
  }

  function persist() {
    if (!storage) return;
    const feeds = [...feedsById.values()].map((feed) => ({
      id: feed.id,
      url: feed.url,
      origin: feed.origin,
      registeredAt: feed.registeredAt,
    }));
    const processed = [...processedDirectives].slice(-maxProcessedDirectives);
    if (feeds.length === 0 && processed.length === 0) {
      try {
        storage.removeItem(storageKey);
      } catch {
        // Ignore storage errors.
      }
      return;
    }
    try {
      storage.setItem(storageKey, JSON.stringify({ v: 1, feeds, processedDirectives: processed }));
    } catch {
      // Ignore quota or restricted storage errors.
    }
  }

  function hydrate() {
    if (!storage) return;
    let raw = null;
    try {
      raw = storage.getItem(storageKey);
    } catch {
      return;
    }
    if (typeof raw !== "string" || !raw.trim()) return;
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") return;

    if (Array.isArray(parsed.feeds)) {
      for (const entry of parsed.feeds) {
        if (!entry || typeof entry !== "object") continue;
        const id = normaliseAttentionSourceId(entry.id);
        if (!id) continue;
        const validUrl = parseAllowedAttentionFeedUrl(entry.url, { windowImpl });
        if (!validUrl) continue;
        const registeredAt = Number.isFinite(Number(entry.registeredAt)) && Number(entry.registeredAt) > 0
          ? Math.round(Number(entry.registeredAt))
          : now();
        feedsById.set(id, Object.freeze({
          id,
          url: validUrl.url,
          origin: validUrl.origin,
          registeredAt,
        }));
      }
    }
    if (Array.isArray(parsed.processedDirectives)) {
      for (const key of parsed.processedDirectives.slice(-maxProcessedDirectives)) {
        if (typeof key === "string" && key.length > 0) processedDirectives.add(key);
      }
    }
    rebuildSnapshot();
  }

  function register(raw) {
    if (!raw || typeof raw !== "object") {
      return { ok: false, error: "attention feed payload must be an object" };
    }
    const id = normaliseAttentionSourceId(raw.id ?? raw.feedId);
    if (!id) {
      return { ok: false, error: "attention feed requires a valid id" };
    }
    const validUrl = parseAllowedAttentionFeedUrl(raw.url, { windowImpl });
    if (!validUrl) {
      return { ok: false, error: "attention feed url must be https or localhost/same-origin http" };
    }
    const existing = feedsById.get(id);
    if (existing && existing.url === validUrl.url && existing.origin === validUrl.origin) {
      return { ok: true, feed: existing, changed: false };
    }
    const feed = Object.freeze({
      id,
      url: validUrl.url,
      origin: validUrl.origin,
      registeredAt: now(),
    });
    feedsById.set(id, feed);
    persist();
    notify();
    return { ok: true, feed, changed: true };
  }

  function unregister(rawId) {
    const id = normaliseAttentionSourceId(rawId);
    if (!id || !feedsById.has(id)) return false;
    feedsById.delete(id);
    persist();
    notify();
    onUnregister?.(id);
    return true;
  }

  function applyDirectives(chatKey, directives) {
    if (!Array.isArray(directives) || directives.length === 0) return false;
    let feedsChanged = false;
    let processedChanged = false;

    for (const directive of directives) {
      if (!directive || typeof directive !== "object") continue;
      const baseKey = typeof directive.key === "string" ? directive.key.trim() : "";
      if (!baseKey) continue;
      const scopedKey = chatKey ? `${chatKey}:${baseKey}` : baseKey;
      if (processedDirectives.has(scopedKey)) continue;

      processedDirectives.add(scopedKey);
      processedChanged = true;

      if (directive.action === "register_attention_feed") {
        const res = register(directive.payload);
        if (res.ok && res.changed) feedsChanged = true;
      } else if (directive.action === "unregister_attention_feed") {
        if (unregister(directive.payload?.id ?? directive.payload?.feedId)) {
          feedsChanged = true;
        }
      }
    }

    if (processedDirectives.size > maxProcessedDirectives) {
      const trimmed = [...processedDirectives].slice(-maxProcessedDirectives);
      processedDirectives.clear();
      for (const k of trimmed) processedDirectives.add(k);
    }

    if (processedChanged && !feedsChanged) {
      persist();
    }
    return feedsChanged;
  }

  function onMessage(event) {
    const data = event?.data;
    if (!data || typeof data !== "object") return;
    if (data.protocol !== WIDGET_PROTOCOL) return;
    if (data.type !== "t3:register_attention_feed" && data.type !== "t3:unregister_attention_feed") return;

    const source = event.source;
    if (!source || source === windowImpl) return;
    if (!isTrustedFrame(source, event)) return;

    if (data.type === "t3:register_attention_feed") {
      register(data);
      return;
    }

    unregister(data.id ?? data.feedId);
  }

  function syncListening() {
    const shouldListen = explicitStartCount > 0 || listeners.size > 0;
    if (shouldListen && !listening) {
      listening = true;
      windowImpl?.addEventListener?.("message", onMessage);
    } else if (!shouldListen && listening) {
      listening = false;
      windowImpl?.removeEventListener?.("message", onMessage);
    }
  }

  function start() {
    explicitStartCount += 1;
    syncListening();
  }

  function stop() {
    if (explicitStartCount > 0) {
      explicitStartCount -= 1;
    }
    syncListening();
  }

  function subscribe(listener) {
    listeners.add(listener);
    syncListening();
    return () => {
      listeners.delete(listener);
      syncListening();
    };
  }

  function getFeeds() {
    return snapshot;
  }

  hydrate();

  return {
    register,
    unregister,
    getFeeds,
    applyDirectives,
    onMessage,
    start,
    stop,
    subscribe,
  };
}

export function buildAttentionFeedIframeUrl(
  rawUrl,
  { origin = globalThis.window?.location?.origin ?? null } = {},
) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return rawUrl;
  if (typeof origin !== "string" || !origin.trim() || origin === "null") return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has("parentOrigin")) {
      parsed.searchParams.set("parentOrigin", origin);
    }
    return parsed.href;
  } catch {
    return rawUrl;
  }
}

export function buildAttentionFeedContextMessage({
  feedId,
  origin = globalThis.window?.location?.origin ?? null,
} = {}) {
  return {
    protocol: WIDGET_PROTOCOL,
    type: "t3:attention_feed_context",
    feedId: feedId ?? null,
    origin: origin ?? null,
  };
}

export function handleAttentionFeedMessage(event, {
  iframeWindow,
  feedId,
  feedOrigin,
  onReady = null,
  attentionStore = null,
  resolveThreadId = null,
} = {}) {
  if (!iframeWindow || event?.source !== iframeWindow) return false;
  if (event.origin !== feedOrigin) return false;
  const data = event.data;
  if (!data || typeof data !== "object" || data.protocol !== WIDGET_PROTOCOL) return false;

  if (data.type === "t3:widget_ready") {
    onReady?.();
    return true;
  }

  if (data.type === "t3:widget_attention") {
    attentionStore?.applyMessage?.(feedId, data, { resolveThreadId });
    return true;
  }

  return false;
}

let sharedAttentionStore = null;
export function getWidgetAttentionStore() {
  if (!sharedAttentionStore) {
    sharedAttentionStore = createWidgetAttentionStore();
  }
  return sharedAttentionStore;
}

let sharedFeedRegistry = null;
export function getAttentionFeedRegistry() {
  if (!sharedFeedRegistry) {
    const attentionStore = getWidgetAttentionStore();
    sharedFeedRegistry = createAttentionFeedRegistry({
      onUnregister: (feedId) => {
        attentionStore.clearSource(feedId);
      },
    });
  }
  return sharedFeedRegistry;
}

const HIDDEN_FEED_STYLE = Object.freeze({
  position: "fixed",
  width: "0px",
  height: "0px",
  border: 0,
  opacity: 0,
  pointerEvents: "none",
  overflow: "hidden",
  visibility: "hidden",
});

function AttentionFeedFrame({
  React,
  jsx,
  feed,
  attentionStore,
  resolveThreadId,
}) {
  const { useCallback, useEffect, useRef } = React;
  const iframeRef = useRef(null);

  const postContext = useCallback(() => {
    const target = iframeRef.current?.contentWindow;
    if (!target || target.closed || typeof target.postMessage !== "function") return;
    try {
      target.postMessage(
        buildAttentionFeedContextMessage({
          feedId: feed.id,
          origin: globalThis.window?.location?.origin ?? null,
        }),
        feed.origin,
      );
    } catch {
      // Ignore postMessage errors during iframe teardown.
    }
  }, [feed.id, feed.origin]);

  useEffect(() => {
    const onMessage = (event) => {
      handleAttentionFeedMessage(event, {
        iframeWindow: iframeRef.current?.contentWindow ?? null,
        feedId: feed.id,
        feedOrigin: feed.origin,
        onReady: postContext,
        attentionStore,
        resolveThreadId,
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [feed.id, feed.origin, postContext, attentionStore, resolveThreadId]);

  return jsx("iframe", {
    ref: iframeRef,
    src: buildAttentionFeedIframeUrl(feed.url),
    title: `Background attention feed: ${feed.id}`,
    "aria-hidden": "true",
    tabIndex: -1,
    referrerPolicy: "no-referrer",
    "data-t3-attention-feed": feed.id,
    "data-t3-attention-feed-origin": feed.origin,
    style: HIDDEN_FEED_STYLE,
    onLoad: postContext,
  });
}

export function AttentionFeedHost({
  React,
  jsx,
  feedRegistry = getAttentionFeedRegistry(),
  attentionStore = getWidgetAttentionStore(),
  resolveThreadId = null,
}) {
  const { useCallback, useSyncExternalStore } = React;

  const subscribe = useCallback((listener) => feedRegistry.subscribe(listener), [feedRegistry]);
  const getSnapshot = useCallback(() => feedRegistry.getFeeds(), [feedRegistry]);
  const feeds = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  if (!feeds || feeds.length === 0) return null;

  return jsx("div", {
    "data-t3-attention-feed-host": "true",
    "aria-hidden": "true",
    style: HIDDEN_FEED_STYLE,
    children: feeds.map((feed) =>
      jsx(AttentionFeedFrame, {
        React,
        jsx,
        feed,
        attentionStore,
        resolveThreadId,
      }, `attention-feed:${feed.id}`)),
  });
}
