import type { WatchedIssue } from "./momento-api-client.mjs";

const WATCHED_ISSUE_COMPLETED_STATUSES = new Set(["done", "closed", "cancelled", "dropped", "superseded"]);

export type WatchedTasksLocale = "en-GB" | "th";
export type WatchedTaskBadgeTone = "active" | "ready" | "blocked" | "waiting" | "done" | "neutral";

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

export function formatWatchedTaskBadge(
  status?: string | null,
  priority?: string | number | null,
  locale: WatchedTasksLocale = "en-GB",
): string {
  const statusLabel = formatWatchedTaskStatus(status, locale);
  const cleanPriority = typeof priority === "string"
    ? priority.trim().toUpperCase()
    : (typeof priority === "number" && Number.isFinite(priority) ? `P${priority}` : "");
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

export type { WatchedIssue };
