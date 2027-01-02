import type { WatchedIssue } from "./momento-api-client.mjs";

const WATCHED_ISSUE_COMPLETED_STATUSES = new Set(["done", "closed", "cancelled", "dropped", "superseded"]);

export type WatchedTasksLocale = "en-GB" | "th";
export type WatchedTaskBadgeTone = "active" | "ready" | "blocked" | "waiting" | "done" | "neutral";
export type WatchedTaskRingTone = WatchedTaskBadgeTone | "expired";
export type WatchedTaskPriorityTone = "p0" | "p1" | "p2" | "p3" | "neutral";

const STATUS_LABELS: Record<WatchedTasksLocale, Record<string, string>> = {
  "en-GB": {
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
  },
  th: {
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
  },
};

const COPY = {
  "en-GB": {
    title: "Watched tasks",
    empty: "No watched tasks",
    loading: "Loading…",
    syncPaused: "Sync paused",
    completedToggle: (n: number) => `Completed (${n})`,
    openQuestions: (n: number) => `${n} Q`,
    truncated: (limit: number) => `Showing first ${limit}`,
    tasksPillLabel: "Tasks",
    tasksPillAccessibilityLabel: "watched tasks",
    leaseExpired: "Lease expired",
    leaseActive: "Active",
    leaseNone: "No active lease",
    leaseExpiredAt: (formatted: string) => `Expired ${formatted}`,
    leaseExpiresAt: (formatted: string) => `Expires ${formatted}`,
    progressLabel: "Progress",
    etaLabel: "ETA",
    leaseLabel: "Claim lease",
    questionsLabel: "Open questions",
    openInMomento: "Open in Momento",
    close: "Close",
    overdue: (rel: string) => `Overdue ${rel}`,
    inRelative: (rel: string) => `in ${rel}`,
    now: "now",
    expandSubtasks: (title: string) => `Expand subtasks for ${title}`,
    collapseSubtasks: (title: string) => `Collapse subtasks for ${title}`,
    subtaskCount: (done: number, total: number) => `${done}/${total}`,
  },
  th: {
    title: "งานที่ติดตาม",
    empty: "ไม่มีงานที่ติดตาม",
    loading: "กำลังโหลด…",
    syncPaused: "หยุดซิงก์ชั่วคราว",
    completedToggle: (n: number) => `เสร็จสิ้น (${n})`,
    openQuestions: (n: number) => `${n} คำถาม`,
    truncated: (limit: number) => `แสดง ${limit} รายการแรก`,
    tasksPillLabel: "งาน",
    tasksPillAccessibilityLabel: "งานที่ติดตาม",
    leaseExpired: "สิทธิ์การจองหมดอายุ",
    leaseActive: "ใช้งานอยู่",
    leaseNone: "ไม่มีสิทธิ์การจอง",
    leaseExpiredAt: (formatted: string) => `หมดอายุเมื่อ ${formatted}`,
    leaseExpiresAt: (formatted: string) => `หมดอายุ ${formatted}`,
    progressLabel: "ความคืบหน้า",
    etaLabel: "เวลาคาดว่าเสร็จ",
    leaseLabel: "สิทธิ์การจอง",
    questionsLabel: "คำถามที่เปิดอยู่",
    openInMomento: "เปิดใน Momento",
    close: "ปิด",
    overdue: (rel: string) => `เลยกำหนด ${rel}`,
    inRelative: (rel: string) => `อีก ${rel}`,
    now: "ตอนนี้",
    expandSubtasks: (title: string) => `ขยายงานย่อยของ ${title}`,
    collapseSubtasks: (title: string) => `ย่องานย่อยของ ${title}`,
    subtaskCount: (done: number, total: number) => `${done}/${total}`,
  },
} as const;

export function resolveWatchedTasksLocale(locale?: string | null): WatchedTasksLocale {
  const normalized = typeof locale === "string"
    ? locale.trim().toLowerCase().replaceAll("_", "-")
    : "";
  if (normalized === "th" || normalized.startsWith("th-")) return "th";
  return "en-GB";
}

export function getWatchedTasksCopy(locale: WatchedTasksLocale = "en-GB") {
  return locale === "th" ? COPY.th : COPY["en-GB"];
}

function titleCaseStatus(raw: string): string {
  return raw
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

export function formatWatchedTaskStatus(status?: string | null, locale: WatchedTasksLocale = "en-GB"): string {
  const dict = STATUS_LABELS[locale] ?? STATUS_LABELS["en-GB"];
  const key = String(status ?? "").trim().toLowerCase();
  if (!key) return dict.unknown ?? "Unknown";
  return Object.hasOwn(dict, key) ? (dict[key] ?? titleCaseStatus(key)) : titleCaseStatus(key);
}

export function formatWatchedTaskPriority(priority?: string | number | null): string {
  if (typeof priority === "string") return priority.trim().toUpperCase();
  if (typeof priority === "number" && Number.isFinite(priority)) return `P${priority}`;
  return "";
}

export function getWatchedTaskPriorityTone(priority?: string | number | null): WatchedTaskPriorityTone {
  const clean = formatWatchedTaskPriority(priority);
  if (clean === "P0") return "p0";
  if (clean === "P1") return "p1";
  if (clean === "P2") return "p2";
  if (clean === "P3") return "p3";
  return "neutral";
}

export function formatWatchedTaskBadge(
  status?: string | null,
  priority?: string | number | null,
  locale: WatchedTasksLocale = "en-GB",
): string {
  const statusLabel = formatWatchedTaskStatus(status, locale);
  const cleanPriority = formatWatchedTaskPriority(priority);
  return cleanPriority ? `${statusLabel} · ${cleanPriority}` : statusLabel;
}

export function getWatchedTaskBadgeTone(status?: string | null): WatchedTaskBadgeTone {
  const key = String(status ?? "").trim().toLowerCase();
  if (key === "in_progress" || key === "running" || key === "working") return "active";
  if (key === "ready_for_test") return "ready";
  if (key === "blocked" || key === "blocked_on_owner") return "blocked";
  if (key === "waiting" || key === "needs_input" || key === "in_review" || key === "review" || key === "parked") return "waiting";
  if (key === "done" || key === "closed" || key === "cancelled" || key === "dropped" || key === "superseded") return "done";
  return "neutral";
}

export function isWatchedIssueCompleted(item: { status?: string | null } | null | undefined): boolean {
  if (!item || typeof item !== "object") return false;
  const status = String(item.status ?? "").trim().toLowerCase();
  return WATCHED_ISSUE_COMPLETED_STATUSES.has(status);
}

export function getWatchedIssueLeaseExpiresAt(
  item: Pick<WatchedIssue, "lease" | "lease_expires_at"> | null | undefined,
): string | null {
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

export function isWatchedIssueLeaseExpired(
  item: Partial<WatchedIssue> | null | undefined,
  nowMs: number = Date.now(),
): boolean {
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

export interface WatchedIssueTreeNode<T extends { status?: string | null } = WatchedIssue> {
  item: T;
  id: string;
  children: Array<WatchedIssueTreeNode<T>>;
  childCount: number;
  doneChildCount: number;
  activeChildCount: number;
}

export interface WatchedTaskProgressRingResult {
  percent: number;
  explicit: boolean;
  tone: WatchedTaskRingTone;
  leaseExpired: boolean;
  fromChildren?: boolean;
}

export type WatchedIssueChildLike =
  | { status?: string | null }
  | { item: { status?: string | null }; children?: ReadonlyArray<WatchedIssueChildLike> };

export interface WatchedIssueNodeLike {
  childCount?: number;
  doneChildCount?: number;
  children?: ReadonlyArray<WatchedIssueChildLike>;
}

function hasActiveDescendantNode(node: unknown): boolean {
  const kids = node && typeof node === "object" && "children" in node && Array.isArray((node as WatchedIssueNodeLike).children)
    ? (node as WatchedIssueNodeLike).children!
    : null;
  if (!kids || kids.length === 0) return false;
  for (const child of kids) {
    const childItem = child && typeof child === "object" && "item" in child ? child.item : child;
    if (!isWatchedIssueCompleted(childItem) || hasActiveDescendantNode(child)) return true;
  }
  return false;
}

export function getWatchedTaskProgressRing(
  item: Partial<WatchedIssue> | null | undefined,
  nowMs: number = Date.now(),
  children?: ReadonlyArray<WatchedIssueChildLike> | WatchedIssueNodeLike | null,
): WatchedTaskProgressRingResult {
  const leaseExpired = isWatchedIssueLeaseExpired(item, nowMs);
  const rawProgress = item?.progress ?? item?.progress_pct;
  const num = rawProgress === null || rawProgress === undefined ? NaN : Number(rawProgress);
  const explicit = Number.isFinite(num);
  let percent: number;
  let fromChildren = false;
  if (explicit) {
    percent = Math.max(0, Math.min(100, Math.round(num)));
  } else if (isWatchedIssueCompleted(item)) {
    percent = 100;
  } else if (
    children
    && "childCount" in children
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
  const tone: WatchedTaskRingTone = leaseExpired ? "expired" : getWatchedTaskBadgeTone(item?.status);
  return fromChildren
    ? { percent, explicit, tone, leaseExpired, fromChildren }
    : { percent, explicit, tone, leaseExpired };
}

export function formatWatchedTaskIconTooltip(
  item: { status?: string | null } | null | undefined,
  ring: WatchedTaskProgressRingResult,
  locale: WatchedTasksLocale = "en-GB",
): string {
  const copy = getWatchedTasksCopy(locale);
  const statusLabel = formatWatchedTaskStatus(item?.status, locale);
  const showPercent = Boolean(ring.explicit || ring.fromChildren || isWatchedIssueCompleted(item));
  const parts = [showPercent ? `${statusLabel} · ${ring.percent}%` : statusLabel];
  if (ring.leaseExpired) parts.push(copy.leaseExpired);
  return parts.join(" · ");
}

function getTreeItemId(item: { issue_id?: string | null; id?: string | null }): string {
  const raw = item.issue_id || item.id || "";
  return typeof raw === "string" ? raw.trim() : "";
}

function getTreeParentId(item: { parent_id?: string | null }): string | null {
  const raw = typeof item.parent_id === "string" ? item.parent_id.trim() : "";
  return raw || null;
}

export function buildWatchedIssuesTree<
  T extends { issue_id?: string | null; id?: string | null; parent_id?: string | null; status?: string | null },
>(items: ReadonlyArray<T>): {
  active: Array<WatchedIssueTreeNode<T>>;
  completed: Array<WatchedIssueTreeNode<T>>;
} {
  const nodeById = new Map<string, WatchedIssueTreeNode<T>>();
  const nodes: Array<WatchedIssueTreeNode<T>> = [];

  if (Array.isArray(items)) {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (!item || typeof item !== "object") continue;
      const realId = getTreeItemId(item);
      const id = realId || `__idx_${i}`;
      const node: WatchedIssueTreeNode<T> = {
        item,
        id,
        children: [],
        childCount: 0,
        doneChildCount: 0,
        activeChildCount: 0,
      };
      nodes.push(node);
      if (realId) {
        nodeById.set(realId, node);
      }
    }
  }

  const parentOf = new Map<string, string>();
  const createsCycle = (childId: string, candidateParentId: string): boolean => {
    const seen = new Set<string>([childId]);
    let cur: string | null = candidateParentId;
    while (cur) {
      if (seen.has(cur)) return true;
      seen.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
    return false;
  };

  const roots: Array<WatchedIssueTreeNode<T>> = [];
  for (const node of nodes) {
    const parentId = getTreeParentId(node.item);
    const parentNode = parentId && parentId !== node.id ? nodeById.get(parentId) : undefined;
    if (parentId && parentNode && !createsCycle(node.id, parentId)) {
      parentNode.children.push(node);
      parentOf.set(node.id, parentId);
    } else {
      roots.push(node);
    }
  }

  const hasActiveDescendant = (node: WatchedIssueTreeNode<T>): boolean => {
    for (const child of node.children) {
      if (!isWatchedIssueCompleted(child.item) || hasActiveDescendant(child)) return true;
    }
    return false;
  };

  const computeStats = (node: WatchedIssueTreeNode<T>): void => {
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

  const active: Array<WatchedIssueTreeNode<T>> = [];
  const completed: Array<WatchedIssueTreeNode<T>> = [];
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

function formatShortDuration(absMs: number, locale: WatchedTasksLocale = "en-GB"): string {
  const mins = Math.max(1, Math.round(absMs / 60_000));
  if (mins < 60) return locale === "th" ? `${mins} นาที` : `${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return locale === "th" ? `${hours} ชม.` : `${hours}h`;
  const days = Math.round(hours / 24);
  return locale === "th" ? `${days} วัน` : `${days}d`;
}

export function formatWatchedTaskShortTime(
  rawTimestamp?: string | null,
  locale: WatchedTasksLocale = "en-GB",
  nowMs: number = Date.now(),
): string {
  if (typeof rawTimestamp !== "string" || !rawTimestamp.trim()) return "";
  const parsed = Date.parse(rawTimestamp);
  if (!Number.isFinite(parsed)) return "";
  const diffMs = nowMs - parsed;
  if (diffMs < 60_000) return locale === "th" ? "ตอนนี้" : "now";
  return formatShortDuration(diffMs, locale);
}

function formatDualTime(ms: number, locale: WatchedTasksLocale = "en-GB"): string {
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

export function formatWatchedTaskEta(
  eta?: string | null,
  locale: WatchedTasksLocale = "en-GB",
  nowMs: number = Date.now(),
): string {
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

export function formatWatchedTaskEtaDetail(
  eta?: string | null,
  locale: WatchedTasksLocale = "en-GB",
  nowMs: number = Date.now(),
): string {
  if (typeof eta !== "string") return "";
  const trimmed = eta.trim();
  if (!trimmed) return "";
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return trimmed;
  const rel = formatWatchedTaskEta(trimmed, locale, nowMs);
  return `${rel} (${formatDualTime(parsed, locale)})`;
}

const LEASE_STATE_LABELS: Record<WatchedTasksLocale, Record<string, string>> = {
  "en-GB": {
    active: "Active",
    expired: "Lease expired",
    released: "Released",
    completed: "Completed",
    reclaimed: "Reclaimed",
  },
  th: {
    active: "ใช้งานอยู่",
    expired: "สิทธิ์การจองหมดอายุ",
    released: "ปล่อยสิทธิ์แล้ว",
    completed: "เสร็จสิ้นแล้ว",
    reclaimed: "ดึงสิทธิ์คืนแล้ว",
  },
};

export function formatWatchedLeaseState(
  rawState?: string | null,
  locale: WatchedTasksLocale = "en-GB",
): string {
  const key = String(rawState ?? "").trim().toLowerCase();
  if (!key) return "";
  const dict = LEASE_STATE_LABELS[locale] ?? LEASE_STATE_LABELS["en-GB"];
  if (Object.hasOwn(dict, key)) return dict[key] ?? titleCaseStatus(key);
  return titleCaseStatus(key);
}

export function getWatchedIssueLeaseSummary(
  item: Partial<WatchedIssue> | null | undefined,
  locale: WatchedTasksLocale = "en-GB",
  nowMs: number = Date.now(),
): {
  expired: boolean;
  hasInfo: boolean;
  stateLabel: string;
  detailText: string;
  expiresAt: string | null;
  lastLeaseEndedAt: string | null;
  expiresFormatted: string | null;
} {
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

export function partitionWatchedIssues<T extends { status?: string | null }>(items: T[]): {
  active: T[];
  completed: T[];
} {
  const active: T[] = [];
  const completed: T[] = [];
  if (!Array.isArray(items)) return { active, completed };
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    if (isWatchedIssueCompleted(item)) completed.push(item);
    else active.push(item);
  }
  return { active, completed };
}

export function safeWatchedTaskUrl(
  rawUrl: string | null | undefined,
  allowedOrigin?: string | null,
): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (allowedOrigin) {
      const expected = new URL(String(allowedOrigin));
      if (parsed.origin !== expected.origin) return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function watchedIssuesEqual(
  a: ReadonlyArray<WatchedIssue>,
  b: ReadonlyArray<WatchedIssue>,
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const ia = a[i];
    const ib = b[i];
    if (ia === ib) continue;
    if (!ia || !ib) return false;
    if (
      ia.issue_id !== ib.issue_id ||
      ia.status !== ib.status ||
      ia.title !== ib.title ||
      ia.updated_at !== ib.updated_at ||
      ia.finished_at !== ib.finished_at ||
      ia.note !== ib.note ||
      ia.open_question_count !== ib.open_question_count ||
      ia.eta !== ib.eta ||
      ia.progress !== ib.progress ||
      ia.progress_pct !== ib.progress_pct ||
      ia.priority !== ib.priority ||
      ia.lease_expired !== ib.lease_expired ||
      ia.lease_expires_at !== ib.lease_expires_at ||
      ia.lease_state !== ib.lease_state ||
      ia.last_lease_outcome !== ib.last_lease_outcome ||
      ia.last_lease_ended_at !== ib.last_lease_ended_at ||
      ia.lease?.t3_thread_link !== ib.lease?.t3_thread_link ||
      ia.lease?.state !== ib.lease?.state ||
      ia.lease?.outcome !== ib.lease?.outcome ||
      ia.lease?.expires_at !== ib.lease?.expires_at ||
      ia.url !== ib.url
    ) {
      return false;
    }
  }
  return true;
}

export type { WatchedIssue };
