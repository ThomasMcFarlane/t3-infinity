// Live Watched Tasks panel rendered directly below Thread Info (mo-aenf56, mo-7gxpyg, mo-ln1rgf).
// Backed by Momento's ADR 0046 watched_by API via momento-api-client.mjs.

import {
  DEFAULT_POLL_INTERVAL_MS,
  WATCHED_ISSUES_DEFAULT_LIMIT,
  createMomentoApiClient,
  isMomentoAuthError,
  isWatchedIssueCompleted,
  isWatchedIssueIgnoredEvent,
  isWatchedIssueRefreshEvent,
  sanitizeWatchedIssueUrl,
  validateMomentoOrigin,
} from "./momento-api-client.mjs";
import { DEFAULT_MOMENTO_BASE_URL } from "./momento-bridge.mjs";
import { getSharedMomentoApiClient } from "./native-bottom-pill.mjs";

const SSE_FALLBACK_COALESCE_MS = 500;
const RING_RADIUS = 9;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const STATUS_LABELS = Object.freeze({
  "en-GB": Object.freeze({
    in_progress: "In Progress",
    running: "Running",
    working: "Working",
    ready_for_test: "Ready for Test",
    blocked: "Blocked",
    blocked_on_owner: "Waiting for owner",
    waiting: "Waiting",
    needs_input: "Needs Input",
    in_review: "In Review",
    review: "In Review",
    open: "Open",
    todo: "To Do",
    backlog: "Backlog",
    queued: "Queued",
    parked: "Parked",
    done: "Done",
    closed: "Closed",
    cancelled: "Cancelled",
    dropped: "Cancelled",
    superseded: "Superseded",
    deferred: "Deferred",
    unknown: "Unknown",
  }),
  th: Object.freeze({
    in_progress: "กำลังดำเนินการ",
    running: "กำลังทำงาน",
    working: "กำลังทำงาน",
    ready_for_test: "พร้อมทดสอบ",
    blocked: "ติดขัด",
    blocked_on_owner: "รอเจ้าของ",
    waiting: "รอข้อมูล",
    needs_input: "ต้องการคำตอบ",
    in_review: "กำลังตรวจสอบ",
    review: "กำลังตรวจสอบ",
    open: "เปิด",
    todo: "ต้องทำ",
    backlog: "รอดำเนินการ",
    queued: "อยู่ในคิว",
    parked: "พักไว้",
    done: "เสร็จสิ้น",
    closed: "ปิดแล้ว",
    cancelled: "ยกเลิก",
    dropped: "ยกเลิก",
    superseded: "ถูกแทนที่",
    deferred: "เลื่อนออกไป",
    unknown: "ไม่ทราบสถานะ",
  }),
});

const COPY = Object.freeze({
  "en-GB": Object.freeze({
    title: "Watched tasks",
    empty: "No watched tasks",
    loading: "Loading…",
    syncPaused: "Sync paused",
    completedToggle: (n) => `Completed (${n})`,
    openQuestions: (n) => `${n} Q`,
    truncated: (limit) => `Showing first ${limit}`,
    leaseExpired: "Lease expired",
    leaseActive: "Active",
    leaseNone: "No active lease",
    leaseExpiredAt: (formatted) => `Expired ${formatted}`,
    leaseExpiresAt: (formatted) => `Expires ${formatted}`,
    statusLabel: "Status",
    priorityLabel: "Priority",
    progressLabel: "Progress",
    etaLabel: "ETA",
    leaseLabel: "Claim lease",
    questionsLabel: "Open questions",
    openInMomento: "Open in Momento",
    close: "Close",
    overdue: (rel) => `Overdue ${rel}`,
    inRelative: (rel) => `in ${rel}`,
    now: "now",
    expandSubtasks: (title) => `Expand subtasks for ${title}`,
    collapseSubtasks: (title) => `Collapse subtasks for ${title}`,
    subtaskCount: (done, total) => `${done}/${total}`,
  }),
  th: Object.freeze({
    title: "งานที่ติดตาม",
    empty: "ไม่มีงานที่ติดตาม",
    loading: "กำลังโหลด…",
    syncPaused: "หยุดซิงก์ชั่วคราว",
    completedToggle: (n) => `เสร็จสิ้น (${n})`,
    openQuestions: (n) => `${n} คำถาม`,
    truncated: (limit) => `แสดง ${limit} รายการแรก`,
    leaseExpired: "สิทธิ์การจองหมดอายุ",
    leaseActive: "ใช้งานอยู่",
    leaseNone: "ไม่มีสิทธิ์การจอง",
    leaseExpiredAt: (formatted) => `หมดอายุเมื่อ ${formatted}`,
    leaseExpiresAt: (formatted) => `หมดอายุ ${formatted}`,
    statusLabel: "สถานะ",
    priorityLabel: "ลำดับความสำคัญ",
    progressLabel: "ความคืบหน้า",
    etaLabel: "เวลาคาดว่าเสร็จ",
    leaseLabel: "สิทธิ์การจอง",
    questionsLabel: "คำถามที่เปิดอยู่",
    openInMomento: "เปิดใน Momento",
    close: "ปิด",
    overdue: (rel) => `เลยกำหนด ${rel}`,
    inRelative: (rel) => `อีก ${rel}`,
    now: "ตอนนี้",
    expandSubtasks: (title) => `ขยายงานย่อยของ ${title}`,
    collapseSubtasks: (title) => `ย่องานย่อยของ ${title}`,
    subtaskCount: (done, total) => `${done}/${total}`,
  }),
});

const sharedClients = new Map();

export function resolveWatchedTasksLocale(explicitLocale = null) {
  const candidates = [
    explicitLocale,
    typeof globalThis.document?.documentElement?.lang === "string"
      ? globalThis.document.documentElement.lang
      : null,
    typeof globalThis.navigator?.language === "string"
      ? globalThis.navigator.language
      : null,
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const normalized = candidate.trim().toLowerCase().replaceAll("_", "-");
    if (!normalized) continue;
    if (normalized === "th" || normalized.startsWith("th-")) return "th";
    if (normalized === "en" || normalized.startsWith("en-")) return "en-GB";
  }
  return "en-GB";
}

export function getWatchedTasksCopy(locale = "en-GB") {
  return locale === "th" ? COPY.th : COPY["en-GB"];
}

function titleCaseStatus(raw) {
  return raw
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

export function formatWatchedTaskStatus(status, locale = "en-GB") {
  const dict = locale === "th" ? STATUS_LABELS.th : STATUS_LABELS["en-GB"];
  const key = String(status ?? "").trim().toLowerCase();
  if (!key) return dict.unknown;
  if (Object.hasOwn(dict, key)) return dict[key];
  return titleCaseStatus(key);
}

export function formatWatchedTaskPriority(priority = null) {
  if (typeof priority === "string") {
    const clean = priority.trim().toUpperCase();
    return clean;
  }
  if (typeof priority === "number" && Number.isFinite(priority)) {
    return `P${priority}`;
  }
  return "";
}

export function getWatchedTaskPriorityTone(priority = null) {
  const clean = formatWatchedTaskPriority(priority);
  if (clean === "P0") return "p0";
  if (clean === "P1") return "p1";
  if (clean === "P2") return "p2";
  if (clean === "P3") return "p3";
  return "neutral";
}

export function formatWatchedTaskBadge(status, priority = null, locale = "en-GB") {
  const statusLabel = formatWatchedTaskStatus(status, locale);
  const cleanPriority = formatWatchedTaskPriority(priority);
  return cleanPriority ? `${statusLabel} · ${cleanPriority}` : statusLabel;
}

export function getWatchedTaskBadgeTone(status) {
  const key = String(status ?? "").trim().toLowerCase();
  if (key === "in_progress" || key === "running" || key === "working") return "active";
  if (key === "ready_for_test") return "ready";
  if (key === "blocked" || key === "blocked_on_owner") return "blocked";
  if (key === "waiting" || key === "needs_input" || key === "in_review" || key === "review" || key === "parked") return "waiting";
  if (key === "done" || key === "closed" || key === "cancelled" || key === "dropped" || key === "superseded") return "done";
  return "neutral";
}

export function getWatchedIssueLeaseExpiresAt(item) {
  if (!item || typeof item !== "object") return null;
  const fromNested = typeof item.lease?.expires_at === "string" && item.lease.expires_at.trim()
    ? item.lease.expires_at.trim()
    : null;
  if (fromNested) return fromNested;
  const fromFlat = typeof item.lease_expires_at === "string" && item.lease_expires_at.trim()
    ? item.lease_expires_at.trim()
    : null;
  return fromFlat;
}

export function isWatchedIssueLeaseExpired(item, nowMs = Date.now()) {
  if (!item || typeof item !== "object") return false;
  if (isWatchedIssueCompleted(item)) return false;
  if (typeof item.lease_expired === "boolean") return item.lease_expired;
  const statusKey = String(item.status ?? "").trim().toLowerCase();
  const lastOutcome = String(item.last_lease_outcome ?? "").trim().toLowerCase();
  if (statusKey === "todo" && lastOutcome === "expired") return true;
  if (String(item.lease_state ?? "").trim().toLowerCase() === "expired") return true;
  if (lastOutcome === "expired") return true;
  if (String(item.lease?.outcome ?? "").trim().toLowerCase() === "expired") return true;
  const expiresAt = getWatchedIssueLeaseExpiresAt(item);
  if (expiresAt) {
    const parsed = Date.parse(expiresAt);
    if (Number.isFinite(parsed) && parsed < nowMs) return true;
  }
  return false;
}

function hasActiveDescendantNode(node) {
  const kids = node && typeof node === "object" && Array.isArray(node.children) ? node.children : null;
  if (!kids || kids.length === 0) return false;
  for (const child of kids) {
    const childItem = child && typeof child === "object" && "item" in child ? child.item : child;
    if (!isWatchedIssueCompleted(childItem) || hasActiveDescendantNode(child)) return true;
  }
  return false;
}

export function getWatchedTaskProgressRing(item, nowMs = Date.now(), children = null) {
  const leaseExpired = isWatchedIssueLeaseExpired(item, nowMs);
  const rawProgress = item?.progress ?? item?.progress_pct;
  const num = rawProgress === null || rawProgress === undefined || rawProgress === ""
    ? NaN
    : Number(rawProgress);
  const explicit = Number.isFinite(num);
  let percent;
  let fromChildren = false;
  if (explicit) {
    percent = Math.max(0, Math.min(100, Math.round(num)));
  } else if (isWatchedIssueCompleted(item)) {
    percent = 100;
  } else if (
    children
    && !Array.isArray(children)
    && typeof children === "object"
    && typeof children.childCount === "number"
    && children.childCount > 0
  ) {
    const doneCount = typeof children.doneChildCount === "number" ? children.doneChildCount : 0;
    percent = Math.round((doneCount / children.childCount) * 100);
    fromChildren = true;
  } else if (Array.isArray(children) && children.length > 0) {
    let doneCount = 0;
    for (const child of children) {
      const childItem = child && typeof child === "object" && "item" in child ? child.item : child;
      if (isWatchedIssueCompleted(childItem) && !hasActiveDescendantNode(child)) doneCount += 1;
    }
    percent = Math.round((doneCount / children.length) * 100);
    fromChildren = true;
  } else {
    percent = 0;
  }
  const tone = leaseExpired ? "expired" : getWatchedTaskBadgeTone(item?.status);
  return fromChildren
    ? { percent, explicit, tone, leaseExpired, fromChildren }
    : { percent, explicit, tone, leaseExpired };
}

export function formatWatchedTaskIconTooltip(item, ring, locale = "en-GB") {
  const copy = getWatchedTasksCopy(locale);
  const statusLabel = formatWatchedTaskStatus(item?.status, locale);
  const showPercent = Boolean(ring?.explicit || ring?.fromChildren || isWatchedIssueCompleted(item));
  const parts = [showPercent ? `${statusLabel} · ${ring.percent}%` : statusLabel];
  if (ring?.leaseExpired) parts.push(copy.leaseExpired);
  return parts.join(" · ");
}

function getTreeItemId(item) {
  const raw = item?.issue_id || item?.id || "";
  return typeof raw === "string" ? raw.trim() : "";
}

function getTreeParentId(item) {
  const raw = typeof item?.parent_id === "string" ? item.parent_id.trim() : "";
  return raw || null;
}

export function buildWatchedIssuesTree(items) {
  const validItems = [];
  if (Array.isArray(items)) {
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      validItems.push(item);
    }
  }
  const nodeById = new Map();
  const nodes = [];
  for (let i = 0; i < validItems.length; i += 1) {
    const item = validItems[i];
    const id = getTreeItemId(item) || `__idx_${i}`;
    const node = {
      item,
      id,
      children: [],
      childCount: 0,
      doneChildCount: 0,
      activeChildCount: 0,
    };
    nodes.push(node);
    if (getTreeItemId(item)) {
      nodeById.set(id, node);
    }
  }

  const parentOf = new Map();
  const createsCycle = (childId, candidateParentId) => {
    const seen = new Set([childId]);
    let cur = candidateParentId;
    while (cur) {
      if (seen.has(cur)) return true;
      seen.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
    return false;
  };

  const roots = [];
  for (const node of nodes) {
    const parentId = getTreeParentId(node.item);
    if (parentId && parentId !== node.id && nodeById.has(parentId) && !createsCycle(node.id, parentId)) {
      const parentNode = nodeById.get(parentId);
      parentNode.children.push(node);
      parentOf.set(node.id, parentId);
    } else {
      roots.push(node);
    }
  }

  const hasActiveDescendant = (node) => {
    for (const child of node.children) {
      if (!isWatchedIssueCompleted(child.item) || hasActiveDescendant(child)) return true;
    }
    return false;
  };

  const computeStats = (node) => {
    let done = 0;
    let activeCount = 0;
    for (const child of node.children) {
      computeStats(child);
      if (isWatchedIssueCompleted(child.item) && !hasActiveDescendant(child)) {
        done += 1;
      } else {
        activeCount += 1;
      }
    }
    node.childCount = node.children.length;
    node.doneChildCount = done;
    node.activeChildCount = activeCount;
  };

  const active = [];
  const completed = [];
  for (const root of roots) {
    computeStats(root);
    if (isWatchedIssueCompleted(root.item) && !hasActiveDescendant(root)) {
      completed.push(root);
    } else {
      active.push(root);
    }
  }
  return { active, completed };
}

function formatShortDuration(absMs, locale = "en-GB") {
  const mins = Math.max(1, Math.round(absMs / 60_000));
  if (mins < 60) return locale === "th" ? `${mins} นาที` : `${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return locale === "th" ? `${hours} ชม.` : `${hours}h`;
  const days = Math.round(hours / 24);
  return locale === "th" ? `${days} วัน` : `${days}d`;
}

export function formatWatchedTaskShortTime(rawTimestamp, locale = "en-GB", nowMs = Date.now()) {
  if (typeof rawTimestamp !== "string" || !rawTimestamp.trim()) return "";
  const parsed = Date.parse(rawTimestamp);
  if (!Number.isFinite(parsed)) return "";
  const diffMs = nowMs - parsed;
  if (diffMs < 60_000) return locale === "th" ? "ตอนนี้" : "now";
  return formatShortDuration(diffMs, locale);
}

function formatDualTime(ms, locale = "en-GB") {
  try {
    const date = new Date(ms);
    const intlLocale = locale === "th" ? "th-TH" : "en-GB";
    const ict = new Intl.DateTimeFormat(intlLocale, {
      timeZone: "Asia/Bangkok",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
    const uk = new Intl.DateTimeFormat(intlLocale, {
      timeZone: "Europe/London",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZoneName: "short",
    }).format(date);
    return `${ict} ICT / ${uk}`;
  } catch {
    return new Date(ms).toISOString();
  }
}

export function formatWatchedTaskEta(eta, locale = "en-GB", nowMs = Date.now()) {
  if (typeof eta !== "string") return "";
  const trimmed = eta.trim();
  if (!trimmed) return "";
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return trimmed;
  const copy = getWatchedTasksCopy(locale);
  const diff = parsed - nowMs;
  if (Math.abs(diff) < 60_000) return copy.now;
  const rel = formatShortDuration(Math.abs(diff), locale);
  return diff >= 0 ? copy.inRelative(rel) : copy.overdue(rel);
}

export function formatWatchedTaskEtaDetail(eta, locale = "en-GB", nowMs = Date.now()) {
  if (typeof eta !== "string") return "";
  const trimmed = eta.trim();
  if (!trimmed) return "";
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return trimmed;
  const rel = formatWatchedTaskEta(trimmed, locale, nowMs);
  return `${rel} (${formatDualTime(parsed, locale)})`;
}

const LEASE_STATE_LABELS = Object.freeze({
  "en-GB": Object.freeze({
    active: "Active",
    expired: "Lease expired",
    released: "Released",
    completed: "Completed",
    reclaimed: "Reclaimed",
  }),
  th: Object.freeze({
    active: "ใช้งานอยู่",
    expired: "สิทธิ์การจองหมดอายุ",
    released: "ปล่อยสิทธิ์แล้ว",
    completed: "เสร็จสิ้นแล้ว",
    reclaimed: "ดึงสิทธิ์คืนแล้ว",
  }),
});

export function formatWatchedLeaseState(rawState, locale = "en-GB") {
  const key = String(rawState ?? "").trim().toLowerCase();
  if (!key) return "";
  const dict = locale === "th" ? LEASE_STATE_LABELS.th : LEASE_STATE_LABELS["en-GB"];
  if (Object.hasOwn(dict, key)) return dict[key];
  return titleCaseStatus(key);
}

export function getWatchedIssueLeaseSummary(item, locale = "en-GB", nowMs = Date.now()) {
  const copy = getWatchedTasksCopy(locale);
  const expired = isWatchedIssueLeaseExpired(item, nowMs);
  const lastEndedAt = typeof item?.last_lease_ended_at === "string" && item.last_lease_ended_at.trim()
    ? item.last_lease_ended_at.trim()
    : null;
  const expiresAt = getWatchedIssueLeaseExpiresAt(item);
  const parsedExpiresAt = expiresAt ? Date.parse(expiresAt) : NaN;
  const hasUnexpiredLease = Number.isFinite(parsedExpiresAt) && parsedExpiresAt > nowMs;
  const rawState = String(item?.lease_state ?? item?.lease?.state ?? "").trim();
  const stateKey = rawState.toLowerCase();
  const lastOutcomeKey = String(item?.last_lease_outcome ?? "").trim().toLowerCase();
  const hasExplicitActiveState = stateKey === "active";

  if (expired) {
    const relevantTimestamp = lastEndedAt || expiresAt;
    const parsed = relevantTimestamp ? Date.parse(relevantTimestamp) : NaN;
    const formattedTs = Number.isFinite(parsed)
      ? formatDualTime(parsed, locale)
      : (relevantTimestamp || null);
    return {
      expired: true,
      hasInfo: true,
      stateLabel: copy.leaseExpired,
      detailText: formattedTs ? copy.leaseExpiredAt(formattedTs) : copy.leaseExpired,
      expiresAt,
      lastLeaseEndedAt: lastEndedAt,
      expiresFormatted: formattedTs,
    };
  }

  if (hasUnexpiredLease || hasExplicitActiveState) {
    const stateLabel = (stateKey && stateKey !== "active")
      ? formatWatchedLeaseState(rawState, locale)
      : copy.leaseActive;
    const formattedTs = Number.isFinite(parsedExpiresAt)
      ? formatDualTime(parsedExpiresAt, locale)
      : (expiresAt || null);
    const rel = hasUnexpiredLease ? formatWatchedTaskEta(expiresAt, locale, nowMs) : "";
    const detailText = rel && formattedTs
      ? `${stateLabel} · ${copy.leaseExpiresAt(rel)} (${formattedTs})`
      : (formattedTs ? `${stateLabel} · ${copy.leaseExpiresAt(formattedTs)}` : stateLabel);
    return {
      expired: false,
      hasInfo: true,
      stateLabel,
      detailText,
      expiresAt,
      lastLeaseEndedAt: lastEndedAt,
      expiresFormatted: formattedTs,
    };
  }

  if (
    isWatchedIssueCompleted(item)
    || lastOutcomeKey === "completed"
    || lastOutcomeKey === "released"
    || stateKey === "completed"
    || stateKey === "released"
    || stateKey === "reclaimed"
  ) {
    const stateLabel = stateKey ? formatWatchedLeaseState(rawState, locale) : copy.leaseNone;
    return {
      expired: false,
      hasInfo: false,
      stateLabel,
      detailText: stateLabel,
      expiresAt: null,
      lastLeaseEndedAt: lastEndedAt,
      expiresFormatted: null,
    };
  }

  if (rawState) {
    const stateLabel = formatWatchedLeaseState(rawState, locale);
    return {
      expired: false,
      hasInfo: true,
      stateLabel,
      detailText: stateLabel,
      expiresAt: null,
      lastLeaseEndedAt: lastEndedAt,
      expiresFormatted: null,
    };
  }

  return {
    expired: false,
    hasInfo: false,
    stateLabel: copy.leaseNone,
    detailText: copy.leaseNone,
    expiresAt: null,
    lastLeaseEndedAt: lastEndedAt,
    expiresFormatted: null,
  };
}

export function resolveWatchedTasksOrigin(explicitOrigin = null) {
  const candidates = [
    explicitOrigin,
    globalThis.__t3MomentoConfig?.baseUrl,
    DEFAULT_MOMENTO_BASE_URL,
  ];
  for (const candidate of candidates) {
    const valid = validateMomentoOrigin(candidate);
    if (valid) return valid;
  }
  return null;
}

export function getSharedWatchedTasksClient(origin) {
  const valid = validateMomentoOrigin(origin);
  if (!valid) return null;
  if (typeof getSharedMomentoApiClient === "function") {
    const shared = getSharedMomentoApiClient(valid);
    if (shared) return shared;
  }
  if (!sharedClients.has(valid)) {
    sharedClients.set(valid, createMomentoApiClient({ origin: valid }));
  }
  return sharedClients.get(valid);
}

function getWatchedItemId(item) {
  return item?.issue_id || item?.id || "";
}

function getWatchedItemLabel(item) {
  return item?.ref || item?.issue_id || item?.id || "";
}

function renderStatusIconPath(tone, jsx) {
  switch (tone) {
    case "expired":
      return jsx("path", {
        d: "M12 8v5M12 16.5v.01",
        stroke: "currentColor",
        strokeWidth: 2.2,
        strokeLinecap: "round",
      }, "icon");
    case "blocked":
      return jsx("path", {
        d: "M9 9l6 6M15 9l-6 6",
        stroke: "currentColor",
        strokeWidth: 2,
        strokeLinecap: "round",
      }, "icon");
    case "done":
      return jsx("path", {
        d: "M8.5 12.2l2.4 2.4 4.8-5",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 2,
        strokeLinecap: "round",
        strokeLinejoin: "round",
      }, "icon");
    case "ready":
      return jsx("path", {
        d: "M8.5 12.2l2.4 2.4 4.8-5",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.9,
        strokeLinecap: "round",
        strokeLinejoin: "round",
      }, "icon");
    case "active":
      return jsx("circle", {
        cx: 12,
        cy: 12,
        r: 3.2,
        fill: "currentColor",
      }, "icon");
    case "waiting":
      return jsx("path", {
        d: "M12 8.2V12l2.5 1.8",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.9,
        strokeLinecap: "round",
        strokeLinejoin: "round",
      }, "icon");
    default:
      return jsx("circle", {
        cx: 12,
        cy: 12,
        r: 2.5,
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.6,
      }, "icon");
  }
}

function renderProgressRing(ring, tooltip, jsx, jsxs) {
  const dashOffset = RING_CIRCUMFERENCE * (1 - ring.percent / 100);
  return jsx("span", {
    className: `t3-wt-ring-wrap t3-wt-ring--${ring.tone}`,
    "data-t3-wt-ring": ring.tone,
    ...(ring.explicit || ring.fromChildren ? { "data-t3-wt-progress": String(ring.percent) } : {}),
    ...(ring.fromChildren ? { "data-t3-wt-progress-derived": "true" } : {}),
    ...(tooltip ? { title: tooltip, "aria-label": tooltip, role: "img" } : { "aria-hidden": true }),
    children: jsxs("svg", {
      className: "t3-wt-ring-svg",
      viewBox: "0 0 24 24",
      width: 20,
      height: 20,
      "aria-hidden": true,
      children: [
        jsx("circle", {
          className: "t3-wt-ring-track",
          cx: 12,
          cy: 12,
          r: RING_RADIUS,
          fill: "none",
          strokeWidth: 2.2,
        }, "track"),
        ring.percent > 0
          ? jsx("circle", {
            className: "t3-wt-ring-arc",
            cx: 12,
            cy: 12,
            r: RING_RADIUS,
            fill: "none",
            strokeWidth: 2.2,
            strokeLinecap: "round",
            strokeDasharray: RING_CIRCUMFERENCE.toFixed(2),
            strokeDashoffset: dashOffset.toFixed(2),
            transform: "rotate(-90 12 12)",
          }, "arc")
          : null,
        renderStatusIconPath(ring.tone, jsx),
      ],
    }),
  }, "ring");
}

function computePopoverStyle(anchorRect) {
  if (!anchorRect || typeof globalThis.window === "undefined") return undefined;
  const vw = Number(globalThis.window.innerWidth) || 0;
  const vh = Number(globalThis.window.innerHeight) || 0;
  if (vw <= 0 || vh <= 0) return undefined;
  const width = Math.min(300, Math.max(220, vw - 24));
  let left = anchorRect.left - width - 8;
  if (left < 12) {
    left = Math.min(vw - width - 12, Math.max(12, anchorRect.left));
  }
  const estimatedHeight = Math.min(260, Math.max(120, vh - 24));
  let top = anchorRect.top;
  if (top + estimatedHeight > vh - 12) {
    top = Math.max(12, vh - estimatedHeight - 12);
  }
  if (top < 12) {
    top = 12;
  }
  return {
    position: "fixed",
    top: `${Math.round(top)}px`,
    left: `${Math.round(left)}px`,
    width: `${Math.round(width)}px`,
    maxHeight: "calc(100vh - 24px)",
    overflowY: "auto",
    zIndex: 80,
  };
}

export function createWatchedTasksComponent(React, jsx, jsxs, options = {}) {
  const {
    client: explicitClient = null,
    origin: explicitOrigin = null,
    locale: explicitLocale = null,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    createPortal: explicitCreatePortal = null,
  } = options ?? {};

  function renderDetailPopover(item, copy, locale, allowedOrigin, opts) {
    const { isPinned, anchorRect, onClose, popoverRef, node = null, nowMs = Date.now() } = opts;
    const itemId = getWatchedItemId(item);
    const refText = getWatchedItemLabel(item);
    const titleText = item.title || refText;
    const statusLabel = formatWatchedTaskStatus(item.status, locale);
    const statusTone = getWatchedTaskBadgeTone(item.status);
    const priorityLabel = formatWatchedTaskPriority(item.priority);
    const priorityTone = getWatchedTaskPriorityTone(item.priority);
    const ring = getWatchedTaskProgressRing(item, nowMs, node && node.childCount > 0 ? node : null);
    const showProgress = Boolean(ring.explicit || ring.fromChildren);
    const leaseSummary = getWatchedIssueLeaseSummary(item, locale, nowMs);
    const etaDetail = formatWatchedTaskEtaDetail(item.eta, locale, nowMs);
    const openQuestions = Number(item.open_question_count) > 0 ? Math.floor(item.open_question_count) : 0;
    const safeUrl = sanitizeWatchedIssueUrl(item.url, allowedOrigin);

    return jsxs("div", {
      ref: popoverRef,
      className: "t3-wt-popover",
      role: isPinned ? "dialog" : "tooltip",
      "aria-label": titleText,
      "data-t3-wt-popover": itemId,
      style: computePopoverStyle(anchorRect),
      onClick: (e) => {
        e?.stopPropagation?.();
      },
      children: [
        jsxs("div", {
          className: "t3-wt-popover-head",
          children: [
            jsx("span", { className: "t3-wt-popover-ref", children: refText }, "ref"),
            isPinned
              ? jsx("button", {
                type: "button",
                className: "t3-wt-popover-close",
                "aria-label": copy.close,
                onClick: (e) => {
                  e?.stopPropagation?.();
                  onClose();
                },
                children: "×",
              }, "close")
              : null,
          ],
        }, "head"),
        jsx("div", { className: "t3-wt-popover-title", children: titleText }, "title"),
        jsxs("div", {
          className: "t3-wt-popover-badges",
          children: [
            jsx("span", {
              className: `t3-wt-badge t3-wt-badge--${statusTone}`,
              "data-t3-wt-popover-status": statusTone,
              children: statusLabel,
            }, "status"),
            leaseSummary.expired
              ? jsx("span", {
                className: "t3-wt-badge t3-wt-badge--expired",
                "data-t3-wt-popover-lease-expired": "true",
                children: copy.leaseExpired,
              }, "expired")
              : null,
            priorityLabel
              ? jsx("span", {
                className: `t3-wt-badge t3-wt-badge--priority t3-wt-badge--priority-${priorityTone}`,
                "data-t3-wt-popover-priority": priorityLabel,
                children: priorityLabel,
              }, "priority")
              : null,
          ],
        }, "badges"),
        jsxs("dl", {
          className: "t3-wt-popover-grid",
          children: [
            showProgress
              ? jsx("dt", { className: "t3-wt-popover-dt", children: copy.progressLabel }, "p-dt")
              : null,
            showProgress
              ? jsx("dd", { className: "t3-wt-popover-dd", children: `${ring.percent}%` }, "p-dd")
              : null,
            etaDetail
              ? jsx("dt", { className: "t3-wt-popover-dt", children: copy.etaLabel }, "eta-dt")
              : null,
            etaDetail
              ? jsx("dd", { className: "t3-wt-popover-dd", children: etaDetail }, "eta-dd")
              : null,
            leaseSummary.hasInfo
              ? jsx("dt", { className: "t3-wt-popover-dt", children: copy.leaseLabel }, "lease-dt")
              : null,
            leaseSummary.hasInfo
              ? jsx("dd", {
                className: `t3-wt-popover-dd${leaseSummary.expired ? " t3-wt-popover-dd--expired" : ""}`,
                "data-t3-wt-popover-lease": leaseSummary.expired ? "expired" : "active",
                children: leaseSummary.detailText,
              }, "lease-dd")
              : null,
            openQuestions > 0
              ? jsx("dt", { className: "t3-wt-popover-dt", children: copy.questionsLabel }, "q-dt")
              : null,
            openQuestions > 0
              ? jsx("dd", { className: "t3-wt-popover-dd", children: String(openQuestions) }, "q-dd")
              : null,
          ],
        }, "grid"),
        safeUrl
          ? jsx("a", {
            href: safeUrl,
            target: "_blank",
            rel: "noopener noreferrer",
            className: "t3-wt-popover-link",
            "data-t3-wt-popover-link": safeUrl,
            children: copy.openInMomento,
          }, "open-link")
          : null,
      ],
    }, `popover:${itemId}`);
  }

  function renderTaskRow(node, copy, locale, allowedOrigin, keyPrefix, interaction, depth = 0) {
    const item = node?.item ?? node;
    const children = Array.isArray(node?.children) ? node.children : [];
    const hasChildren = children.length > 0;
    const itemId = getWatchedItemId(item);
    const refText = getWatchedItemLabel(item);
    const titleText = item.title || refText;
    const priorityLabel = formatWatchedTaskPriority(item.priority);
    const priorityTone = getWatchedTaskPriorityTone(item.priority);
    const ring = getWatchedTaskProgressRing(item, Date.now(), hasChildren ? node : null);
    const iconTooltip = formatWatchedTaskIconTooltip(item, ring, locale);
    const etaText = formatWatchedTaskEta(item.eta, locale);
    const safeUrl = sanitizeWatchedIssueUrl(item.url, allowedOrigin);
    const openQuestions = Number(item.open_question_count) > 0 ? Math.floor(item.open_question_count) : 0;
    const isHovered = interaction.hoveredId === itemId;
    const isPinned = interaction.pinnedId === itemId;
    const showPopover = isPinned || (isHovered && !interaction.pinnedId);
    const isExpanded = hasChildren && interaction.isParentExpanded(itemId);
    const hasMetaLeft = Boolean(etaText || ring.leaseExpired || openQuestions > 0);
    const hasRow2 = Boolean(hasMetaLeft || refText);

    const rowInner = [
      renderProgressRing(ring, iconTooltip, jsx, jsxs),
      jsxs("div", {
        className: "t3-wt-row-body",
        children: [
          jsxs("div", {
            className: "t3-wt-row-title-line",
            children: [
              jsx("span", {
                className: "t3-wt-row-title",
                title: titleText,
                children: titleText,
              }, "title"),
              jsxs("span", {
                className: "t3-wt-row-top-right",
                children: [
                  priorityLabel
                    ? jsx("span", {
                      className: `t3-wt-badge t3-wt-badge--priority t3-wt-badge--priority-${priorityTone}`,
                      "data-t3-wt-priority-badge": priorityLabel,
                      children: priorityLabel,
                    }, "priority")
                    : null,
                  hasChildren
                    ? jsxs("button", {
                      type: "button",
                      className: "t3-wt-tree-toggle",
                      "data-t3-wt-tree-toggle": itemId,
                      "aria-expanded": isExpanded ? "true" : "false",
                      "aria-label": isExpanded ? copy.collapseSubtasks(titleText) : copy.expandSubtasks(titleText),
                      onClick: (evt) => {
                        evt?.preventDefault?.();
                        evt?.stopPropagation?.();
                        interaction.toggleParentExpanded(itemId);
                      },
                      onKeyDown: (evt) => {
                        if (evt?.key === "Enter" || evt?.key === " ") {
                          evt?.stopPropagation?.();
                        }
                      },
                      children: [
                        jsx("span", {
                          className: "t3-wt-tree-count",
                          "data-t3-wt-child-count": copy.subtaskCount(node.doneChildCount, node.childCount),
                          children: copy.subtaskCount(node.doneChildCount, node.childCount),
                        }, "count"),
                        jsx("span", {
                          className: `t3-wt-chevron${isExpanded ? " t3-wt-chevron--open" : ""}`,
                          "aria-hidden": true,
                          children: "›",
                        }, "chev"),
                      ],
                    }, "tree-toggle")
                    : null,
                ],
              }, "top-right"),
            ],
          }, "title-line"),
          hasRow2
            ? jsxs("div", {
              className: "t3-wt-row-meta",
              children: [
                jsxs("span", {
                  className: "t3-wt-row-meta-left",
                  children: [
                    etaText
                      ? jsx("span", {
                        className: "t3-wt-row-eta",
                        "data-t3-wt-eta": etaText,
                        children: etaText,
                      }, "eta")
                      : null,
                    ring.leaseExpired
                      ? jsx("span", {
                        className: "t3-wt-row-expired",
                        "data-t3-wt-lease-expired": "true",
                        children: copy.leaseExpired,
                      }, "lease-expired")
                      : null,
                    openQuestions > 0
                      ? jsx("span", {
                        className: "t3-wt-row-questions",
                        "data-t3-wt-questions": String(openQuestions),
                        children: copy.openQuestions(openQuestions),
                      }, "q")
                      : null,
                  ],
                }, "meta-left"),
                refText
                  ? jsx("span", {
                    className: "t3-wt-row-ref",
                    "data-t3-wt-ref": refText,
                    title: refText,
                    children: refText,
                  }, "ref")
                  : null,
              ],
            }, "meta")
            : null,
        ],
      }, "body"),
    ];

    const captureAnchor = (evt) => {
      const rect = evt?.currentTarget?.getBoundingClientRect?.();
      return rect ? { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom } : null;
    };

    const rowClassName = `t3-wt-row${safeUrl ? " t3-wt-row--link" : ""}${ring.leaseExpired ? " t3-wt-row--expired" : ""}${showPopover ? " t3-wt-row--active" : ""}${depth > 0 ? " t3-wt-row--child" : ""}${hasChildren ? " t3-wt-row--parent" : ""}`;
    const indentStyle = depth > 0 ? { paddingLeft: `${Math.min(depth, 4) * 1.125 + 0.375}rem` } : undefined;

    const handleKeyDown = (evt) => {
      if (evt?.target?.closest?.("[data-t3-wt-tree-toggle]") || evt?.target?.getAttribute?.("data-t3-wt-tree-toggle")) {
        return;
      }
      if (evt?.key === "Escape") {
        interaction.closeAll();
      } else if (evt?.key === "Enter" || evt?.key === " ") {
        if (!safeUrl || evt?.key === " ") {
          evt?.preventDefault?.();
          interaction.togglePinned(itemId, captureAnchor(evt));
        }
      }
    };

    const rowProps = {
      className: rowClassName,
      style: indentStyle,
      "data-t3-wt-item": itemId,
      "data-t3-wt-depth": String(depth),
      "aria-expanded": showPopover ? "true" : "false",
      onClick: (evt) => {
        if (evt?.metaKey || evt?.ctrlKey || evt?.shiftKey || evt?.altKey || (typeof evt?.button === "number" && evt.button !== 0)) {
          return;
        }
        if (safeUrl) {
          evt?.preventDefault?.();
        }
        interaction.togglePinned(itemId, captureAnchor(evt));
      },
      onKeyDown: handleKeyDown,
      onFocus: (evt) => {
        interaction.setHover(itemId, captureAnchor(evt));
      },
      onBlur: (evt) => {
        const nextTarget = evt?.relatedTarget;
        if (nextTarget && interaction.isInsideRowOrPopover(itemId, nextTarget)) return;
        interaction.clearHover(itemId);
      },
      onMouseEnter: (evt) => {
        interaction.setHover(itemId, captureAnchor(evt));
      },
      onMouseLeave: () => {
        interaction.clearHover(itemId);
      },
      children: rowInner,
    };

    const rowEl = safeUrl
      ? jsx("a", {
        ...rowProps,
        href: safeUrl,
        target: "_blank",
        rel: "noopener noreferrer",
        "data-t3-wt-url": safeUrl,
      }, `${keyPrefix}:${itemId}`)
      : jsx("button", {
        ...rowProps,
        type: "button",
      }, `${keyPrefix}:${itemId}`);

    return jsxs("div", {
      className: "t3-wt-row-wrap",
      "data-t3-wt-depth": String(depth),
      ref: (el) => {
        interaction.setRowRef(itemId, el);
      },
      children: [
        rowEl,
        hasChildren && isExpanded
          ? jsx("div", {
            className: "t3-wt-children",
            "data-t3-wt-children": itemId,
            children: children.map((childNode) =>
              renderTaskRow(childNode, copy, locale, allowedOrigin, keyPrefix, interaction, depth + 1),
            ),
          }, `${keyPrefix}:children:${itemId}`)
          : null,
      ],
    }, `${keyPrefix}:${itemId}`);
  }

  return function WatchedTasksSection(props) {
    const threadId = typeof props?.threadId === "string" ? props.threadId.trim() : "";
    const locale = resolveWatchedTasksLocale(props?.locale ?? explicitLocale);
    const copy = getWatchedTasksCopy(locale);
    const client = React.useMemo(() => {
      if (props?.client) return props.client;
      if (explicitClient) return explicitClient;
      const origin = resolveWatchedTasksOrigin(props?.momentoOrigin ?? explicitOrigin);
      return origin ? getSharedWatchedTasksClient(origin) : null;
    }, [props?.client, props?.momentoOrigin]);

    const [snapshot, setSnapshot] = React.useState(() => {
      if (!client || !threadId) {
        return { threadId, items: [], loading: false, syncPaused: false, completedExpanded: false };
      }
      const cached = typeof client.getCachedWatchedIssues === "function"
        ? client.getCachedWatchedIssues(threadId)
        : null;
      return {
        threadId,
        items: cached ?? [],
        loading: !cached,
        syncPaused: false,
        completedExpanded: false,
      };
    });

    const [popoverState, setPopoverState] = React.useState({
      hoveredId: null,
      pinnedId: null,
      anchorRect: null,
    });
    const [expandedParentIds, setExpandedParentIds] = React.useState(() => new Set());
    const rowWrapRefs = React.useRef(new Map());
    const popoverRef = React.useRef(null);

    React.useEffect(() => {
      setPopoverState({ hoveredId: null, pinnedId: null, anchorRect: null });
      setExpandedParentIds(new Set());
    }, [threadId]);

    React.useEffect(() => {
      if (!popoverState.pinnedId && !popoverState.hoveredId) return undefined;
      if (typeof globalThis.document?.addEventListener !== "function") return undefined;
      const onKey = (evt) => {
        if (evt?.key === "Escape") {
          setPopoverState({ hoveredId: null, pinnedId: null, anchorRect: null });
        }
      };
      const onDocClick = (evt) => {
        const target = evt?.target;
        if (target) {
          const pinnedEl = popoverState.pinnedId ? rowWrapRefs.current.get(popoverState.pinnedId) : null;
          const hoveredEl = popoverState.hoveredId ? rowWrapRefs.current.get(popoverState.hoveredId) : null;
          if (pinnedEl?.contains?.(target) || hoveredEl?.contains?.(target)) return;
          if (popoverRef.current?.contains?.(target)) return;
        }
        setPopoverState((prev) => (prev.pinnedId ? { hoveredId: null, pinnedId: null, anchorRect: null } : prev));
      };
      globalThis.document.addEventListener("keydown", onKey);
      globalThis.document.addEventListener("click", onDocClick);
      return () => {
        globalThis.document.removeEventListener("keydown", onKey);
        globalThis.document.removeEventListener("click", onDocClick);
      };
    }, [popoverState.pinnedId, popoverState.hoveredId]);

    React.useEffect(() => {
      if (!client || !threadId) {
        setSnapshot({ threadId, items: [], loading: false, syncPaused: false, completedExpanded: false });
        return undefined;
      }

      let disposed = false;
      const cached = typeof client.getCachedWatchedIssues === "function"
        ? client.getCachedWatchedIssues(threadId)
        : null;
      setSnapshot({
        threadId,
        items: cached ?? [],
        loading: !cached,
        syncPaused: false,
        completedExpanded: false,
      });

      let abortController = typeof AbortController === "function" ? new AbortController() : null;
      let inFlight = false;
      let pendingRefresh = false;
      let lastEventRefreshAt = 0;
      let needsRecoveryRefresh = false;

      const load = async () => {
        if (disposed) return;
        if (inFlight) {
          pendingRefresh = true;
          return;
        }
        inFlight = true;
        try {
          do {
            pendingRefresh = false;
            try {
              const next = await client.fetchWatchedIssues(
                { threadKey: threadId, includeCompleted: true, limit: WATCHED_ISSUES_DEFAULT_LIMIT },
                abortController?.signal,
              );
              if (disposed) return;
              needsRecoveryRefresh = false;
              setSnapshot((prev) => ({
                ...prev,
                threadId,
                items: Array.isArray(next) ? next : prev.items,
                syncPaused: false,
                loading: false,
              }));
            } catch (err) {
              if (disposed || err?.name === "AbortError") return;
              const isAuthErr = isMomentoAuthError(err) || err?.status === 401 || err?.status === 403;
              needsRecoveryRefresh = true;
              setSnapshot((prev) => ({
                ...prev,
                threadId,
                items: isAuthErr ? [] : prev.items,
                syncPaused: true,
                loading: false,
              }));
              if (isAuthErr) return;
            }
          } while (pendingRefresh && !disposed);
        } finally {
          inFlight = false;
        }
      };

      void load();

      let stopLive = null;
      if (typeof client.startLiveUpdates === "function") {
        stopLive = client.startLiveUpdates({
          intervalMs: pollIntervalMs,
          onEvent: (evt, _id, eventName) => {
            if (isWatchedIssueRefreshEvent(evt, eventName)) {
              lastEventRefreshAt = Date.now();
              void load();
              return true;
            }
            if (isWatchedIssueIgnoredEvent(evt, eventName)) {
              return true;
            }
            return false;
          },
          onRefresh: (reason) => {
            if (reason !== "poll" && lastEventRefreshAt > 0 && (Date.now() - lastEventRefreshAt) < SSE_FALLBACK_COALESCE_MS) {
              return;
            }
            void load();
          },
          onOpen: () => {
            if (!disposed && needsRecoveryRefresh) {
              lastEventRefreshAt = 0;
              void load();
            }
          },
          onError: () => {
            if (!disposed) {
              needsRecoveryRefresh = true;
              setSnapshot((prev) => (prev.threadId === threadId ? { ...prev, syncPaused: true } : prev));
            }
          },
        });
      }

      return () => {
        disposed = true;
        abortController?.abort();
        if (typeof stopLive === "function") stopLive();
      };
    }, [client, threadId]);

    if (!threadId || !client) return null;

    const sameThread = snapshot.threadId === threadId;
    const cachedForThread = !sameThread && typeof client.getCachedWatchedIssues === "function"
      ? client.getCachedWatchedIssues(threadId)
      : null;
    const items = sameThread ? snapshot.items : (cachedForThread ?? []);
    const loading = sameThread ? snapshot.loading : !cachedForThread;
    const syncPaused = sameThread ? snapshot.syncPaused : false;
    const completedExpanded = sameThread ? snapshot.completedExpanded : false;
    const isTruncated = items.length >= WATCHED_ISSUES_DEFAULT_LIMIT;
    const setCompletedExpanded = (updater) => {
      setSnapshot((prev) => {
        const current = prev.threadId === threadId ? prev.completedExpanded : false;
        const nextExpanded = typeof updater === "function" ? updater(current) : updater;
        return {
          ...prev,
          threadId,
          items: prev.threadId === threadId ? prev.items : (cachedForThread ?? []),
          completedExpanded: Boolean(nextExpanded),
        };
      });
    };

    const interaction = {
      hoveredId: popoverState.hoveredId,
      pinnedId: popoverState.pinnedId,
      anchorRect: popoverState.anchorRect,
      isParentExpanded: (id) => expandedParentIds.has(id),
      toggleParentExpanded: (id) => {
        if (!id) return;
        setExpandedParentIds((prev) => {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        });
      },
      setRowRef: (id, el) => {
        if (!id) return;
        if (el) rowWrapRefs.current.set(id, el);
        else rowWrapRefs.current.delete(id);
      },
      isInsideRowOrPopover: (id, target) => {
        if (!target) return false;
        const rowEl = id ? rowWrapRefs.current.get(id) : null;
        if (rowEl?.contains?.(target)) return true;
        if (popoverRef.current?.contains?.(target)) return true;
        return false;
      },
      setHover: (id, rect) => {
        setPopoverState((prev) => (prev.pinnedId ? prev : { hoveredId: id, pinnedId: null, anchorRect: rect }));
      },
      clearHover: (id) => {
        setPopoverState((prev) => (prev.hoveredId === id && !prev.pinnedId ? { hoveredId: null, pinnedId: null, anchorRect: null } : prev));
      },
      togglePinned: (id, rect) => {
        setPopoverState((prev) => (prev.pinnedId === id
          ? { hoveredId: null, pinnedId: null, anchorRect: null }
          : { hoveredId: id, pinnedId: id, anchorRect: rect }));
      },
      closeAll: () => {
        setPopoverState({ hoveredId: null, pinnedId: null, anchorRect: null });
      },
    };

    const { active, completed } = buildWatchedIssuesTree(items);
    const nowMs = Date.now();
    const treeNodeById = new Map();
    const indexTreeNodes = (list) => {
      for (const n of list) {
        treeNodeById.set(getWatchedItemId(n.item), n);
        if (Array.isArray(n.children) && n.children.length > 0) indexTreeNodes(n.children);
      }
    };
    indexTreeNodes(active);
    indexTreeNodes(completed);
    const allowedOrigin = client.origin ?? null;
    const activePopoverId = popoverState.pinnedId || popoverState.hoveredId;
    const activePopoverNode = activePopoverId ? treeNodeById.get(activePopoverId) ?? null : null;
    const activePopoverItem = activePopoverNode
      ? activePopoverNode.item
      : (activePopoverId ? items.find((entry) => getWatchedItemId(entry) === activePopoverId) ?? null : null);
    const rawPopoverEl = activePopoverItem
      ? renderDetailPopover(activePopoverItem, copy, locale, allowedOrigin, {
        isPinned: popoverState.pinnedId === activePopoverId,
        anchorRect: popoverState.anchorRect,
        onClose: interaction.closeAll,
        popoverRef,
        node: activePopoverNode,
        nowMs,
      })
      : null;
    const createPortalFn = typeof props?.createPortal === "function"
      ? props.createPortal
      : (typeof explicitCreatePortal === "function"
        ? explicitCreatePortal
        : (typeof globalThis.ReactDOM?.createPortal === "function" ? globalThis.ReactDOM.createPortal : null));
    const portalTarget = typeof globalThis.document?.body === "object" && globalThis.document?.body
      ? globalThis.document.body
      : null;
    const popoverNode = rawPopoverEl && createPortalFn && portalTarget
      ? createPortalFn(rawPopoverEl, portalTarget)
      : rawPopoverEl;

    return jsxs("section", {
      className: "t3-rt-card t3-wt-card dropdown-glass isolate contain-paint overflow-hidden rounded-2xl",
      "data-t3-watched-tasks": "true",
      "data-t3-watched-thread": threadId,
      "data-locale": locale,
      "aria-label": copy.title,
      children: [
        jsxs("div", {
          className: "t3-wt-header",
          children: [
            jsx("span", { className: "t3-wt-title", children: copy.title }, "title"),
            jsxs("span", {
              className: "t3-wt-header-meta",
              children: [
                syncPaused
                  ? jsx("span", {
                    className: "t3-wt-badge t3-wt-badge--blocked",
                    "data-t3-wt-sync-paused": "true",
                    children: copy.syncPaused,
                  }, "paused")
                  : null,
                jsx("span", {
                  className: "t3-wt-count",
                  "data-t3-wt-active-count": String(active.length),
                  children: String(active.length),
                }, "count"),
              ],
            }, "meta"),
          ],
        }, "header"),
        loading && items.length === 0
          ? jsx("div", { className: "t3-wt-empty", children: copy.loading }, "loading")
          : null,
        !loading && !syncPaused && active.length === 0 && completed.length === 0
          ? jsx("div", {
            className: "t3-wt-empty",
            "data-t3-wt-empty": "true",
            children: copy.empty,
          }, "empty")
          : null,
        active.length > 0
          ? jsx("div", {
            className: "t3-wt-list",
            "data-t3-wt-active-list": "true",
            children: active.map((item) => renderTaskRow(item, copy, locale, allowedOrigin, "active", interaction)),
          }, "active")
          : null,
        completed.length > 0
          ? jsxs("div", {
            className: "t3-wt-completed",
            "data-t3-wt-completed-expanded": completedExpanded ? "true" : "false",
            children: [
              jsxs("button", {
                type: "button",
                className: "t3-wt-completed-toggle",
                "data-t3-wt-completed-toggle": "true",
                "aria-expanded": completedExpanded ? "true" : "false",
                onClick: () => setCompletedExpanded((open) => !open),
                children: [
                  jsx("span", { children: copy.completedToggle(completed.length) }, "label"),
                  jsx("span", {
                    className: `t3-wt-chevron${completedExpanded ? " t3-wt-chevron--open" : ""}`,
                    "aria-hidden": true,
                    children: "›",
                  }, "chev"),
                ],
              }, "toggle"),
              completedExpanded
                ? jsx("div", {
                  className: "t3-wt-list t3-wt-list--completed",
                  "data-t3-wt-completed-list": "true",
                  children: completed.map((item) => renderTaskRow(item, copy, locale, allowedOrigin, "done", interaction)),
                }, "list")
                : null,
            ],
          }, "completed")
          : null,
        isTruncated
          ? jsx("div", {
            className: "t3-wt-truncated",
            "data-t3-wt-truncated": "true",
            children: copy.truncated(WATCHED_ISSUES_DEFAULT_LIMIT),
          }, "truncated")
          : null,
        popoverNode,
      ],
    });
  };
}
