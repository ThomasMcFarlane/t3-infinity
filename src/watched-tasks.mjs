// Live Watched Tasks panel rendered directly below Thread Info (mo-aenf56).
// Backed by Momento's ADR 0046 watched_by API via momento-api-client.mjs.

import {
  DEFAULT_POLL_INTERVAL_MS,
  createMomentoApiClient,
  isWatchedIssueRefreshEvent,
  partitionWatchedIssues,
  sanitizeWatchedIssueUrl,
  validateMomentoOrigin,
} from "./momento-api-client.mjs";
import { DEFAULT_MOMENTO_BASE_URL } from "./momento-bridge.mjs";

const STATUS_LABELS = Object.freeze({
  "en-GB": Object.freeze({
    in_progress: "In Progress",
    running: "Running",
    working: "Working",
    ready_for_test: "Ready for Test",
    blocked: "Blocked",
    blocked_on_owner: "Blocked",
    waiting: "Waiting",
    needs_input: "Needs Input",
    in_review: "In Review",
    review: "In Review",
    open: "Open",
    todo: "To Do",
    backlog: "Backlog",
    queued: "Queued",
    done: "Done",
    closed: "Closed",
    cancelled: "Cancelled",
    dropped: "Cancelled",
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
    done: "เสร็จสิ้น",
    closed: "ปิดแล้ว",
    cancelled: "ยกเลิก",
    dropped: "ยกเลิก",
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
  }),
  th: Object.freeze({
    title: "งานที่ติดตาม",
    empty: "ไม่มีงานที่ติดตาม",
    loading: "กำลังโหลด…",
    syncPaused: "หยุดซิงก์ชั่วคราว",
    completedToggle: (n) => `เสร็จสิ้น (${n})`,
    openQuestions: (n) => `${n} คำถาม`,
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

export function formatWatchedTaskBadge(status, priority = null, locale = "en-GB") {
  const statusLabel = formatWatchedTaskStatus(status, locale);
  const cleanPriority = typeof priority === "string"
    ? priority.trim().toUpperCase()
    : (typeof priority === "number" && Number.isFinite(priority) ? `P${priority}` : "");
  return cleanPriority ? `${statusLabel} · ${cleanPriority}` : statusLabel;
}

export function getWatchedTaskBadgeTone(status) {
  const key = String(status ?? "").trim().toLowerCase();
  if (key === "in_progress" || key === "running" || key === "working") return "active";
  if (key === "ready_for_test") return "ready";
  if (key === "blocked" || key === "blocked_on_owner") return "blocked";
  if (key === "waiting" || key === "needs_input" || key === "in_review" || key === "review") return "waiting";
  if (key === "done" || key === "closed" || key === "cancelled" || key === "dropped") return "done";
  return "neutral";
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
  if (!sharedClients.has(valid)) {
    sharedClients.set(valid, createMomentoApiClient({ origin: valid }));
  }
  return sharedClients.get(valid);
}

export function createWatchedTasksComponent(React, jsx, jsxs, options = {}) {
  const {
    client: explicitClient = null,
    origin: explicitOrigin = null,
    locale: explicitLocale = null,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  } = options ?? {};

  function renderTaskRow(item, copy, locale, allowedOrigin, keyPrefix) {
    const refText = item.ref || item.id;
    const titleText = item.title || refText;
    const badgeText = formatWatchedTaskBadge(item.status, item.priority, locale);
    const tone = getWatchedTaskBadgeTone(item.status);
    const safeUrl = sanitizeWatchedIssueUrl(item.url, allowedOrigin);
    const openQuestions = Number(item.open_question_count) > 0 ? Math.floor(item.open_question_count) : 0;

    const inner = [
      jsxs("div", {
        className: "t3-wt-row-top",
        children: [
          jsx("span", {
            className: "t3-wt-row-ref",
            title: refText,
            children: refText,
          }, "ref"),
          jsxs("span", {
            className: "t3-wt-row-badges",
            children: [
              openQuestions > 0
                ? jsx("span", {
                  className: "t3-wt-badge t3-wt-badge--waiting",
                  "data-t3-wt-questions": String(openQuestions),
                  children: copy.openQuestions(openQuestions),
                }, "q")
                : null,
              jsx("span", {
                className: `t3-wt-badge t3-wt-badge--${tone}`,
                "data-t3-wt-status-badge": tone,
                children: badgeText,
              }, "status"),
            ],
          }, "badges"),
        ],
      }, "top"),
      jsx("div", {
        className: "t3-wt-row-title",
        title: titleText,
        children: titleText,
      }, "title"),
    ];

    if (safeUrl) {
      return jsx("a", {
        href: safeUrl,
        target: "_blank",
        rel: "noopener noreferrer",
        className: "t3-wt-row t3-wt-row--link",
        "data-t3-wt-item": item.id || refText,
        "data-t3-wt-url": safeUrl,
        children: inner,
      }, `${keyPrefix}:${item.id || refText}`);
    }

    return jsx("div", {
      className: "t3-wt-row",
      "data-t3-wt-item": item.id || refText,
      children: inner,
    }, `${keyPrefix}:${item.id || refText}`);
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

    const [items, setItems] = React.useState(() => {
      if (!client || !threadId || typeof client.getCachedWatchedIssues !== "function") return [];
      return client.getCachedWatchedIssues(threadId) ?? [];
    });
    const [loading, setLoading] = React.useState(() => {
      if (!client || !threadId) return false;
      const cached = typeof client.getCachedWatchedIssues === "function"
        ? client.getCachedWatchedIssues(threadId)
        : null;
      return !cached;
    });
    const [syncPaused, setSyncPaused] = React.useState(false);
    const [completedExpanded, setCompletedExpanded] = React.useState(false);
    const itemsRef = React.useRef(items);
    itemsRef.current = items;

    React.useEffect(() => {
      if (!client || !threadId) {
        setItems([]);
        setLoading(false);
        setSyncPaused(false);
        return undefined;
      }

      let disposed = false;
      const cached = typeof client.getCachedWatchedIssues === "function"
        ? client.getCachedWatchedIssues(threadId)
        : null;
      if (cached) {
        setItems(cached);
        setLoading(false);
      } else {
        setItems([]);
        setLoading(true);
      }
      setSyncPaused(false);
      setCompletedExpanded(false);

      let abortController = null;
      const load = async () => {
        if (disposed) return;
        abortController?.abort();
        abortController = typeof AbortController === "function" ? new AbortController() : null;
        try {
          const next = await client.fetchWatchedIssues(
            { threadKey: threadId, includeCompleted: true },
            abortController?.signal,
          );
          if (disposed) return;
          if (Array.isArray(next)) {
            setItems(next);
          }
          setSyncPaused(false);
          setLoading(false);
        } catch (err) {
          if (disposed || err?.name === "AbortError") return;
          // Retain last-known-good watched items on transient errors.
          setSyncPaused(true);
          setLoading(false);
        }
      };

      void load();

      let stopLive = null;
      if (typeof client.startLiveUpdates === "function") {
        stopLive = client.startLiveUpdates({
          intervalMs: pollIntervalMs,
          onEvent: (evt, _id, eventName) => {
            if (isWatchedIssueRefreshEvent(evt, eventName)) {
              void load();
              return true;
            }
            return false;
          },
          onRefresh: () => {
            void load();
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

    const { active, completed } = partitionWatchedIssues(items);
    const allowedOrigin = client.origin ?? null;

    return jsxs("section", {
      className: "t3-rt-card t3-wt-card rounded-xl border bg-popover/95 shadow-sm",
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
        !loading && active.length === 0 && completed.length === 0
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
            children: active.map((item) => renderTaskRow(item, copy, locale, allowedOrigin, "active")),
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
                  children: completed.map((item) => renderTaskRow(item, copy, locale, allowedOrigin, "done")),
                }, "list")
                : null,
            ],
          }, "completed")
          : null,
      ],
    });
  };
}
