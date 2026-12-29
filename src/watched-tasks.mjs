// Live Watched Tasks panel rendered directly below Thread Info (mo-aenf56).
// Backed by Momento's ADR 0046 watched_by API via momento-api-client.mjs.

import {
  DEFAULT_POLL_INTERVAL_MS,
  WATCHED_ISSUES_DEFAULT_LIMIT,
  createMomentoApiClient,
  isMomentoAuthError,
  isWatchedIssueIgnoredEvent,
  isWatchedIssueRefreshEvent,
  partitionWatchedIssues,
  sanitizeWatchedIssueUrl,
  validateMomentoOrigin,
} from "./momento-api-client.mjs";
import { DEFAULT_MOMENTO_BASE_URL } from "./momento-bridge.mjs";
import { getSharedMomentoApiClient } from "./native-bottom-pill.mjs";

const SSE_FALLBACK_COALESCE_MS = 500;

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
  }),
  th: Object.freeze({
    title: "งานที่ติดตาม",
    empty: "ไม่มีงานที่ติดตาม",
    loading: "กำลังโหลด…",
    syncPaused: "หยุดซิงก์ชั่วคราว",
    completedToggle: (n) => `เสร็จสิ้น (${n})`,
    openQuestions: (n) => `${n} คำถาม`,
    truncated: (limit) => `แสดง ${limit} รายการแรก`,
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
  if (key === "waiting" || key === "needs_input" || key === "in_review" || key === "review" || key === "parked") return "waiting";
  if (key === "done" || key === "closed" || key === "cancelled" || key === "dropped" || key === "superseded") return "done";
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

export function createWatchedTasksComponent(React, jsx, jsxs, options = {}) {
  const {
    client: explicitClient = null,
    origin: explicitOrigin = null,
    locale: explicitLocale = null,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  } = options ?? {};

  function renderTaskRow(item, copy, locale, allowedOrigin, keyPrefix) {
    const itemId = getWatchedItemId(item);
    const refText = getWatchedItemLabel(item);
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
        "data-t3-wt-item": itemId,
        "data-t3-wt-url": safeUrl,
        children: inner,
      }, `${keyPrefix}:${itemId}`);
    }

    return jsx("div", {
      className: "t3-wt-row",
      "data-t3-wt-item": itemId,
      children: inner,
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
        isTruncated
          ? jsx("div", {
            className: "t3-wt-truncated",
            "data-t3-wt-truncated": "true",
            children: copy.truncated(WATCHED_ISSUES_DEFAULT_LIMIT),
          }, "truncated")
          : null,
      ],
    });
  };
}
