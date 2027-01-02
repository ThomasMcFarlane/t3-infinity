import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
  deduplicateProviderErrorEntries,
  parseTurnFailedNotice,
} from "../../src/provider-error-dedup.mjs";
import { createMomentoApiClient } from "../../src/momento-api-client.mjs";
import {
  MAX_HYDRATED_HOST_APPROVAL_THREADS,
  MAX_HYDRATED_USER_INPUT_PROBE_THREADS,
  capHydratedApprovalThreads,
  deriveShellHostPendingSnapshot,
  isHostApprovalExpired,
  isInternalRuntimeRequestKind,
  isUserInputApprovalCandidateThread,
  mergeHydratedHostApprovalsWithShellFallback,
  selectInboxApprovalThreads,
} from "../overlay/apps/mobile/src/features/infinity/hostApprovals.ts";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  buildLiveThreadShellsNotificationSignature,
  createNotificationEngine,
  ingestLiveEnvironmentThreadShells,
  shouldFlushThreadShellsNotificationImmediately,
  threadShellsToCandidates,
} from "../overlay/apps/mobile/src/features/infinity/notifications.ts";
import { createInbox } from "../overlay/apps/mobile/src/features/infinity/inbox.ts";
import { watchedIssuesEqual } from "../overlay/apps/mobile/src/features/infinity/watchedTasks.ts";
import { reconcile } from "../overlay/apps/mobile/src/features/infinity/attention.ts";

const OVERLAY_INFINITY = "mobile/overlay/apps/mobile/src/features/infinity/";
const OVERLAY_HOME = "mobile/overlay/apps/mobile/src/features/home/";

// Exact pre-fix O(2N) + full-clone baseline for deterministic before/after benchmarking.
function baselineDeduplicateProviderErrorEntries(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return entries;
  const errorInfos = new Array(entries.length).fill(null);
  const errorRunIds = new Set();
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || typeof entry !== "object") continue;
    let info = null;
    if (entry.type === "activity-group" && Array.isArray(entry.activities)) {
      for (const act of entry.activities) {
        if (act?.tone === "error") {
          info = {
            runId: act?.turnId ?? entry?.turnId ?? null,
            isGeneric: !act?.detail || String(act.detail).trim().toLowerCase() === "provider turn failed.",
          };
          break;
        }
      }
    } else if (
      entry.kind === "event" &&
      entry.projectedItem?.item?.type === "error" &&
      entry.projectedItem?.item?.status === "failed"
    ) {
      const failureMsg = entry.projectedItem.item.failure?.message ?? "";
      info = {
        runId: entry.projectedItem.item.runId ?? entry.runId ?? null,
        isGeneric: !failureMsg || String(failureMsg).trim().toLowerCase() === "provider turn failed.",
      };
    }
    if (info) {
      errorInfos[i] = info;
      if (info.runId) errorRunIds.add(info.runId);
    }
  }
  const hiddenIndices = new Set();
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || typeof entry !== "object") continue;
    const msg = entry.message && typeof entry.message === "object" ? entry.message : entry;
    if (msg.role !== "assistant" || typeof msg.text !== "string") continue;
    const parsed = parseTurnFailedNotice(msg.text);
    if (!parsed) continue;
    const noticeRunId = entry.runId ?? msg.runId ?? null;
    if (noticeRunId && errorRunIds.has(noticeRunId)) {
      hiddenIndices.add(i);
      continue;
    }
    for (const neighborIdx of [i + 1, i - 1]) {
      const neighbor = errorInfos[neighborIdx];
      if (!neighbor) continue;
      if (!noticeRunId || !neighbor.runId || noticeRunId === neighbor.runId) {
        hiddenIndices.add(i);
        break;
      }
    }
  }
  const out = [];
  for (let i = 0; i < entries.length; i += 1) {
    if (hiddenIndices.has(i)) continue;
    out.push(entries[i]);
  }
  return out;
}

function build15kFeed({ errorCount = 0 } = {}) {
  const entries = [];
  const total = 15_000;
  const errorEvery = errorCount > 0 ? Math.floor(total / (errorCount + 1)) : 0;
  let emittedErrors = 0;
  for (let i = 0; i < total; i += 1) {
    if (errorEvery > 0 && emittedErrors < errorCount && i > 0 && i % errorEvery === 0) {
      const runId = `run-err-${emittedErrors}`;
      entries.push({
        id: `err-evt-${i}`,
        kind: "event",
        runId,
        projectedItem: {
          item: {
            id: `err-item-${i}`,
            type: "error",
            status: "failed",
            runId,
            failure: { message: "Provider turn failed." },
          },
        },
      });
      entries.push({
        id: `err-msg-${i}`,
        kind: "message",
        runId,
        message: {
          id: `m-err-${i}`,
          role: "assistant",
          runId,
          text: `[Turn failed: Upstream 503 for run ${emittedErrors}. This reply was not completed.]`,
        },
      });
      emittedErrors += 1;
      continue;
    }
    entries.push({
      id: `msg-${i}`,
      kind: "message",
      runId: `run-${Math.floor(i / 4)}`,
      message: {
        id: `m-${i}`,
        role: i % 2 === 0 ? "user" : "assistant",
        text: `Deterministic message #${i} with normal conversation content and code snippets.`,
      },
    });
  }
  return entries;
}

test("mo-xyf6sj P0-3: deduplicateProviderErrorEntries 15,000-item deterministic benchmark and exact equivalence", () => {
  // Scenario A: 15,000-item clean feed (no provider errors) — returns original reference unchanged
  const cleanFeed = build15kFeed({ errorCount: 0 });
  const cleanBaseline = baselineDeduplicateProviderErrorEntries(cleanFeed);
  const cleanOptimized = deduplicateProviderErrorEntries(cleanFeed);
  assert.equal(cleanOptimized, cleanFeed, "clean 15k feed must return exact original array reference");
  assert.equal(cleanOptimized.length, cleanBaseline.length);

  // Scenario B: 15,000-item feed with 5 historical error pairs + 100 streaming tail appends
  const baseWithErrors = build15kFeed({ errorCount: 5 });
  const deltas = [];
  let current = baseWithErrors;
  for (let d = 0; d < 100; d += 1) {
    current = [
      ...current,
      {
        id: `stream-${d}`,
        kind: "message",
        runId: `run-live-${d}`,
        message: {
          id: `m-live-${d}`,
          role: d % 2 === 0 ? "user" : "assistant",
          text: `Streaming delta message ${d}`,
        },
      },
    ];
    deltas.push(current);
  }

  // Verify exact structural equivalence & stable promoted error object identity across tail appends
  const initialOpt = deduplicateProviderErrorEntries(baseWithErrors);
  const firstDeltaOpt = deduplicateProviderErrorEntries(deltas[0]);
  const lastDeltaOpt = deduplicateProviderErrorEntries(deltas[deltas.length - 1]);
  const lastDeltaBase = baselineDeduplicateProviderErrorEntries(deltas[deltas.length - 1]);
  assert.equal(lastDeltaOpt.length, lastDeltaBase.length);
  assert.equal(
    initialOpt.length,
    baseWithErrors.length - 5,
    "5 paired turn-failed notices must be deduplicated",
  );
  // Promoted error entry should keep exact object identity across tail appends
  const promotedIdx = initialOpt.findIndex((e) => e?.id?.startsWith("err-evt-"));
  assert.ok(promotedIdx >= 0, "expected promoted error entry");
  assert.match(initialOpt[promotedIdx].projectedItem.item.failure.message, /Upstream 503/);
  assert.equal(
    firstDeltaOpt[promotedIdx],
    initialOpt[promotedIdx],
    "promoted error entry must preserve object identity across tail appends",
  );
  assert.equal(
    lastDeltaOpt[promotedIdx],
    initialOpt[promotedIdx],
    "promoted error entry must remain identical across 100 tail appends",
  );

  // Warmup
  for (let w = 0; w < 3; w += 1) {
    baselineDeduplicateProviderErrorEntries(cleanFeed);
    deduplicateProviderErrorEntries(cleanFeed);
  }

  // Deterministic benchmark: 100 tail appends on 15,000-item feed with errors
  const freshBase = build15kFeed({ errorCount: 5 });
  const benchDeltas = [];
  let benchCur = freshBase;
  for (let d = 0; d < 100; d += 1) {
    benchCur = [
      ...benchCur,
      {
        id: `bench-stream-${d}`,
        kind: "message",
        runId: `run-bench-${d}`,
        message: { id: `mb-${d}`, role: "assistant", text: `Bench streaming delta ${d}` },
      },
    ];
    benchDeltas.push(benchCur);
  }

  const t0Before = performance.now();
  let beforeCount = 0;
  for (const feed of benchDeltas) {
    beforeCount += baselineDeduplicateProviderErrorEntries(feed).length;
  }
  const beforeMs = performance.now() - t0Before;

  // Prime with freshBase then run the 100 tail deltas
  deduplicateProviderErrorEntries(freshBase);
  const t0After = performance.now();
  let afterCount = 0;
  for (const feed of benchDeltas) {
    afterCount += deduplicateProviderErrorEntries(feed).length;
  }
  const afterMs = performance.now() - t0After;

  // Also benchmark 100 repeated calls on unchanged 15k clean feed
  const t0RepeatBefore = performance.now();
  for (let i = 0; i < 100; i += 1) {
    baselineDeduplicateProviderErrorEntries(cleanFeed);
  }
  const repeatBeforeMs = performance.now() - t0RepeatBefore;

  const t0RepeatAfter = performance.now();
  for (let i = 0; i < 100; i += 1) {
    deduplicateProviderErrorEntries(cleanFeed);
  }
  const repeatAfterMs = performance.now() - t0RepeatAfter;

  assert.equal(afterCount, beforeCount);
  assert.ok(
    afterMs < beforeMs,
    `Expected optimized 15k tail-append benchmark (${afterMs.toFixed(2)}ms) to beat baseline (${beforeMs.toFixed(2)}ms)`,
  );
  assert.ok(
    repeatAfterMs < repeatBeforeMs,
    `Expected optimized 15k cached benchmark (${repeatAfterMs.toFixed(2)}ms) to beat baseline (${repeatBeforeMs.toFixed(2)}ms)`,
  );

  // Emit deterministic benchmark report line for verification logs
  console.log(
    `[mo-xyf6sj BENCH P0-3 15k] 100 tail appends: before=${beforeMs.toFixed(2)}ms after=${afterMs.toFixed(2)}ms (${(beforeMs / Math.max(afterMs, 0.01)).toFixed(1)}x faster) | 100 repeated 15k reads: before=${repeatBeforeMs.toFixed(2)}ms after=${repeatAfterMs.toFixed(2)}ms (${(repeatBeforeMs / Math.max(repeatAfterMs, 0.01)).toFixed(1)}x faster)`,
  );
});

test("mo-xyf6sj P0-2: shell-only host pending derivation avoids detail WS leaks and caps on-demand hydration", () => {
  const nowMs = Date.parse("2027-01-02T00:00:00.000Z");
  const threads = [];
  for (let i = 0; i < 500; i += 1) {
    const envId = i % 3 === 0 ? "hq0" : i % 3 === 1 ? "hq1" : "offline-env";
    threads.push({
      id: `t-${i}`,
      environmentId: envId,
      projectId: `p-${i % 10}`,
      title: `Thread ${i}`,
      archivedAt: i === 3 ? "2027-01-01T00:00:00.000Z" : null,
      settledAt: i === 6 ? "2027-01-01T00:00:00.000Z" : null,
      hasPendingApprovals: i < 60 && i % 3 !== 2,
      hasPendingUserInput: i === 10 || i === 11,
      updatedAt: new Date(nowMs - i * 1000).toISOString(),
      source:
        i === 0
          ? {
              pendingRuntimeRequest: {
                id: "req-active-0",
                kind: "command",
                title: "Run deploy",
                createdAt: new Date(nowMs - 30_000).toISOString(),
              },
            }
          : i === 1
            ? {
                pendingRuntimeRequest: {
                  id: "req-stale-1",
                  kind: "command",
                  title: "Expired request",
                  createdAt: new Date(nowMs - 48 * 60 * 60 * 1000).toISOString(),
                  expiresAt: new Date(nowMs - 60_000).toISOString(),
                },
              }
            : null,
    });
  }

  const connected = new Set(["hq0", "hq1"]);
  const snapshot = deriveShellHostPendingSnapshot(threads, {
    connectedEnvironmentIds: connected,
  });

  const approvalByThreadKey = new Map(
    snapshot.approvals.map((entry) => [`${entry.thread.environmentId}:${entry.thread.threadId}`, entry]),
  );
  const inputByThreadKey = new Map(
    snapshot.userInputs.map((entry) => [`${entry.thread.environmentId}:${entry.thread.threadId}`, entry]),
  );

  // Offline env, archived (i=3), and settled (i=6) must be excluded.
  assert.equal(approvalByThreadKey.has("offline-env:t-2"), false);
  assert.equal(approvalByThreadKey.has("hq0:t-3"), false);
  assert.equal(approvalByThreadKey.has("hq0:t-6"), false);

  // Active request summary (i=0) is extracted directly from shell metadata without opening WS details.
  assert.equal(snapshot.loadedThreadKeys.has("hq0:t-0"), true);
  assert.equal(approvalByThreadKey.get("hq0:t-0")?.approval.requestId, "req-active-0");
  assert.equal(approvalByThreadKey.get("hq0:t-0")?.approval.appName, "Run deploy");
  assert.equal(
    isHostApprovalExpired(
      {
        requestId: approvalByThreadKey.get("hq0:t-0")?.approval.requestId,
        status: approvalByThreadKey.get("hq0:t-0")?.approval.status,
        expiresAt: approvalByThreadKey.get("hq0:t-0")?.expiresAtMs,
      },
      nowMs,
    ),
    false,
  );

  // Expired summary (i=1) carries expiresAtMs so useInboxHostApprovals filters it out without WS hydration.
  const staleEntry = approvalByThreadKey.get("hq1:t-1");
  assert.ok(staleEntry, "stale shell summary is surfaced with expiresAtMs for expiry filtering");
  assert.equal(
    isHostApprovalExpired(
      {
        requestId: staleEntry.approval.requestId,
        status: staleEntry.approval.status,
        expiresAt: staleEntry.expiresAtMs,
      },
      nowMs,
    ),
    true,
    "expired shell summary must be flagged expired",
  );

  assert.equal(inputByThreadKey.has("hq1:t-10"), true);
  assert.equal(approvalByThreadKey.has("hq1:t-10"), true);
  assert.ok(snapshot.approvals.length > MAX_HYDRATED_HOST_APPROVAL_THREADS);

  // Cap hydration strictly to MAX_HYDRATED_HOST_APPROVAL_THREADS sorted by recency.
  const pendingCandidates = threads.filter(
    (t) => connected.has(t.environmentId) && !t.archivedAt && !t.settledAt && t.hasPendingApprovals,
  );
  const capped = capHydratedApprovalThreads(pendingCandidates);
  assert.equal(capped.length, MAX_HYDRATED_HOST_APPROVAL_THREADS);
  assert.equal(capped[0].id, "t-0", "most recent pending thread must be prioritized first");

  // Verify source invariants: zero global allThreadsHostPendingSnapshotAtom, sidebar uses shell-only atom,
  // and InfinityPill only hydrates details when approval tab is open.
  const hookSrc = readFileSync(`${OVERLAY_INFINITY}useInboxHostApprovals.tsx`, "utf8");
  assert.doesNotMatch(hookSrc, /allThreadsHostPendingSnapshotAtom/);
  assert.match(hookSrc, /shellHostPendingSnapshotAtom/);
  assert.match(hookSrc, /capHydratedApprovalThreads/);
  assert.match(
    hookSrc,
    /export function useSidebarHostPendingRequests[\s\S]*?useAtomValue\(shellWithBridgedUserInputsSnapshotAtom\)/,
  );
  assert.match(hookSrc, /mergeHydratedHostApprovalsWithShellFallback/);
  assert.match(hookSrc, /MAX_HYDRATED_USER_INPUT_PROBE_THREADS/);
  assert.match(hookSrc, /hydrateDetails\?: boolean/);
  assert.match(hookSrc, /const sourceAtom = !enabled\s*\?\s*emptyRawApprovalsAtom\s*:\s*hydrateDetails\s*\?\s*hydratedPendingApprovalsAtom\s*:\s*shellPendingApprovalsAtom/);

  const pillSrc = readFileSync(`${OVERLAY_INFINITY}InfinityPill.tsx`, "utf8");
  assert.match(
    pillSrc,
    /hydrateDetails:\s*hydrateApprovalDetails/,
  );
  assert.match(
    pillSrc,
    /drawer\?\.tab === "approval" \|\| closingDrawer\?\.tab === "approval"/,
  );
});

test("mo-xyf6sj P0-4: SplitThreadRoute drops unused thread-shell subscription and MobileSplitWorkspace removes per-touch measure()", () => {
  const splitRouteSrc = readFileSync(`${OVERLAY_INFINITY}SplitThreadRoute.tsx`, "utf8");
  assert.doesNotMatch(splitRouteSrc, /useDestinationThreadShells/);
  assert.match(splitRouteSrc, /useMemo/);
  assert.match(splitRouteSrc, /useCallback/);

  const splitWorkspaceSrc = readFileSync(`${OVERLAY_INFINITY}MobileSplitWorkspace.tsx`, "utf8");
  assert.doesNotMatch(splitWorkspaceSrc, /onStartShouldSetResponderCapture/);
  assert.match(
    splitWorkspaceSrc,
    /setSize\(\(prev\) =>\s*prev\.width === layout\.width && prev\.height === layout\.height\s*\?\s*prev\s*:\s*\{ width: layout\.width, height: layout\.height \}/,
  );
  assert.match(splitWorkspaceSrc, /const SplitPane = memo\(function SplitPane/);
});

test("mo-xyf6sj P1-1: InfinityPill removes component-body try/catch for React Compiler, memoizes props, and drops duplicate Momento sub", () => {
  const pillSrc = readFileSync(`${OVERLAY_INFINITY}InfinityPill.tsx`, "utf8");
  const componentStart = pillSrc.indexOf("export const InfinityPill = memo(function InfinityPill");
  assert.ok(componentStart > 0, "InfinityPill must be wrapped in memo");
  const moduleHeader = pillSrc.slice(0, componentStart);
  const componentBody = pillSrc.slice(componentStart);

  // React Compiler bailout fix: try/catch for URL parsing lives in module-level helper, NOT component body
  assert.match(moduleHeader, /function resolveMobileIconUrlWithOrigins\(/);
  assert.doesNotMatch(
    componentBody,
    /\btry\s*\{/,
    "InfinityPill component body must not contain try/catch blocks that cause React Compiler bailout",
  );
  // No duplicate subscribeMomento / getMomentoSnapshot subscription in InfinityPill
  assert.doesNotMatch(pillSrc, /globalMomentoSnapshot/);
  // PillBar receives explicit stabilized props (no {...props} spread, no inline closures)
  assert.doesNotMatch(pillSrc, /<PillBar[\s\S]*?\{\.\.\.props\}/);
  assert.match(pillSrc, /select=\{handleSelectTab\}/);
  assert.match(pillSrc, /onPause=\{paused \? handlePressPause : undefined\}/);
  // projectCatalog is memoized and gated on showProjectPicker
  assert.match(pillSrc, /if \(!isInboxPill \|\| !showProjectPicker\) return EMPTY_PROJECT_CATALOG;/);

  const useMomentoSrc = readFileSync(`${OVERLAY_INFINITY}useMomento.ts`, "utf8");
  assert.match(
    useMomentoSrc,
    /const hostDescendantThreadKeysSig = useMemo\(\s*\(\) =>/,
  );
});

test("mo-xyf6sj P1-2: sidebar hooks memoize return objects and gate PanResponder on splitActive", () => {
  const useSidebarSrc = readFileSync(`${OVERLAY_INFINITY}useSidebarList.ts`, "utf8");
  assert.match(useSidebarSrc, /const resolveThreadProject = useCallback\(/);
  assert.match(useSidebarSrc, /const sidebar = useMemo\(/);
  assert.match(useSidebarSrc, /return useMemo\(\(\) => \(\{ \.\.\.native, items: rows, sidebar \}\), \[native, rows, sidebar\]\);/);

  const controlsSrc = readFileSync(`${OVERLAY_INFINITY}SidebarControls.tsx`, "utf8");
  assert.match(controlsSrc, /function SidebarDragRowActive\(/);
  assert.match(controlsSrc, /if \(!splitActive\) \{\s*return <View className="min-w-0 flex-1">\{children\}<\/View>;\s*\}/);
  assert.match(controlsSrc, /\}, \[pan, thread, splitActive\]\);/);
  assert.match(controlsSrc, /registerThreadOrganiseHandler\(key, \(\) =>\s*latestRef\.current\.sidebar\.open/);

  const paritySrc = readFileSync(`${OVERLAY_HOME}mobile-sidebar-parity.tsx`, "utf8");
  assert.match(
    paritySrc,
    /const groups = useMemo\(\s*\(\) => normaliseMobileSidebarGroups\(preferences\.mobileSidebarGroups\),\s*\[preferences\.mobileSidebarGroups\],\s*\);/,
  );
  assert.match(paritySrc, /return useMemo\(/);
});

test("mo-xyf6sj P1-3: notifications signature skips unrelated 500-thread streaming deltas and debounces shell updates", () => {
  const envStatuses = new Map([
    ["hq0", "live"],
    ["hq1", "live"],
  ]);
  const threads = [];
  for (let i = 0; i < 500; i += 1) {
    threads.push({
      environmentId: i % 2 === 0 ? "hq0" : "hq1",
      id: `thread-${i}`,
      title: `Thread ${i}`,
      updatedAt: "2027-01-02T00:00:00.000Z",
      archivedAt: null,
      settledAt: null,
      hasPendingApprovals: i === 5,
      hasPendingUserInput: i === 12,
      pendingSubagentRequest: null,
      hasActionableProposedPlan: false,
      latestRun: { runId: `run-${i}`, status: "running", completedAt: null },
      runtime: { status: "running", lastError: null },
      source: null,
    });
  }

  const sig1 = buildLiveThreadShellsNotificationSignature(
    threads,
    envStatuses,
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  // Simulate an unrelated streaming delta (updatedAt + title change on idle thread 100)
  const mutatedUnrelated = threads.slice();
  mutatedUnrelated[100] = {
    ...mutatedUnrelated[100],
    updatedAt: "2027-01-02T00:00:01.000Z",
    title: "Updated title while streaming",
  };
  const sig2 = buildLiveThreadShellsNotificationSignature(
    mutatedUnrelated,
    envStatuses,
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.equal(sig2, sig1, "unrelated streaming deltas must produce identical notification signature");

  // Mutating an actual alert field must immediately invalidate the signature
  const mutatedApproval = threads.slice();
  mutatedApproval[200] = { ...mutatedApproval[200], hasPendingApprovals: true };
  const sig3 = buildLiveThreadShellsNotificationSignature(
    mutatedApproval,
    envStatuses,
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.notEqual(sig3, sig1, "new pending approval must change notification signature");

  // Only threads with active alerts produce candidates (2 out of 500)
  assert.equal(threadShellsToCandidates(threads).length, 2);

  // Benchmark 100 streaming deltas on 500 threads: before (full ingest every delta) vs after (signature skip)
  const engineBefore = createNotificationEngine();
  ingestLiveEnvironmentThreadShells(engineBefore, threads, envStatuses, DEFAULT_NOTIFICATION_PREFERENCES, {
    preferencesReady: true,
  });
  const t0Before = performance.now();
  for (let i = 0; i < 100; i += 1) {
    ingestLiveEnvironmentThreadShells(
      engineBefore,
      mutatedUnrelated,
      envStatuses,
      DEFAULT_NOTIFICATION_PREFERENCES,
      { preferencesReady: true },
    );
  }
  const beforeMs = performance.now() - t0Before;

  let lastSig = sig1;
  let skipped = 0;
  const t0After = performance.now();
  for (let i = 0; i < 100; i += 1) {
    const nextSig = buildLiveThreadShellsNotificationSignature(
      mutatedUnrelated,
      envStatuses,
      DEFAULT_NOTIFICATION_PREFERENCES,
    );
    if (nextSig === lastSig) {
      skipped += 1;
      continue;
    }
    lastSig = nextSig;
  }
  const afterMs = performance.now() - t0After;
  assert.equal(skipped, 100);
  console.log(
    `[mo-xyf6sj BENCH P1-3 500-thread] 100 streaming deltas: before=${beforeMs.toFixed(2)}ms after=${afterMs.toFixed(2)}ms (100/100 skipped)`,
  );

  const useNotifSrc = readFileSync(`${OVERLAY_INFINITY}useNotifications.ts`, "utf8");
  assert.match(useNotifSrc, /THREAD_SHELLS_NOTIFICATION_DEBOUNCE_MS/);
  assert.match(useNotifSrc, /scheduleThreadShellsSnapshot\(\)/);
  assert.match(useNotifSrc, /cancelScheduledThreadShellsSnapshot\(\)/);
  assert.match(useNotifSrc, /buildLiveThreadShellsNotificationSignature/);
});

test("mo-xyf6sj P1-4: Momento SSE prevents RN response.text() socket hang, canonicalizes subscription keys, and inbox/watched tasks fast-path equality", async () => {
  // 1. RN non-streaming SSE response (no body.getReader, text/event-stream, text() hangs forever)
  let sseFetchCalls = 0;
  let textCalled = false;
  let sseSignal = null;
  let pollRefreshCount = 0;

  const client = createMomentoApiClient({
    origin: "https://momento.example",
    pollIntervalMs: 25,
    tokenExchangeImpl: async () => ({ token: "tok-rn", ttl_seconds: 3600 }),
    fetchImpl: async (url, { signal }) => {
      if (String(url).includes("/api/v1/events/stream")) {
        sseFetchCalls += 1;
        sseSignal = signal;
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "text/event-stream" }),
          body: null,
          text: () => {
            textCalled = true;
            return new Promise(() => {});
          },
        };
      }
      return new Response("[]", { status: 200 });
    },
  });

  const stopRn = client.startLiveUpdates({
    onRefresh: (source) => {
      if (source === "poll") pollRefreshCount += 1;
    },
  });
  await new Promise((r) => setTimeout(r, 85));
  stopRn();

  assert.equal(sseFetchCalls, 1, "non-streaming SSE must not reconnect in a tight loop");
  assert.equal(textCalled, false, "must NEVER call response.text() on non-streaming text/event-stream");
  assert.equal(sseSignal?.aborted, true, "non-streaming SSE response must be aborted immediately");
  assert.ok(pollRefreshCount >= 1, "periodic poll fallback must continue running");

  // 2. Canonical subscription deduplication
  let dedupFetchCalls = 0;
  const dedupClient = createMomentoApiClient({
    origin: "https://momento.example",
    pollIntervalMs: 0,
    tokenExchangeImpl: async () => ({ token: "tok-dedup", ttl_seconds: 3600 }),
    fetchImpl: async (_url, { signal }) => {
      dedupFetchCalls += 1;
      return new Response(
        new ReadableStream({
          start(controller) {
            signal.addEventListener("abort", () => {
              try {
                controller.close();
              } catch {
                // Already closed.
              }
            });
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    },
  });

  const s1 = dedupClient.startLiveUpdates({});
  const s2 = dedupClient.startLiveUpdates({ eventTypes: [] });
  const s3 = dedupClient.startLiveUpdates({ eventTypes: null, intervalMs: 0 });
  const s4 = dedupClient.startLiveUpdates({ eventTypes: ["question.opened", "adr.updated"] });
  const s5 = dedupClient.startLiveUpdates({ eventTypes: "adr.updated, question.opened, adr.updated" });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(dedupFetchCalls, 2, "equivalent empty and reordered eventTypes must share streams");
  s1();
  s2();
  s3();
  s4();
  s5();

  // 3. inbox.ts setFeed fast-path equality skips notify on identical feed and notifies on change
  const inbox = createInbox(
    {
      listQuestions: async () => [],
      startLiveUpdates: () => () => {},
      resetAuthBackoff: () => {},
    },
    (items) => items,
  );
  let feedNotifications = 0;
  inbox.subscribeFeed(() => {
    feedNotifications += 1;
  });
  const feedA = {
    project: "org/repo",
    unavailable: false,
    activeTasks: [{ id: "mo-1", status: "in_progress", title: "Task 1", updated_at: "2027-01-02T00:00:00Z" }],
    waitingTasks: [],
  };
  inbox.setFeed("inbox", feedA, 1000);
  assert.equal(feedNotifications, 1);
  inbox.setFeed("inbox", structuredClone(feedA), 2000);
  assert.equal(feedNotifications, 1, "identical cloned feed must not notify subscribers");
  inbox.setFeed(
    "inbox",
    {
      ...feedA,
      activeTasks: [{ id: "mo-1", status: "in_progress", title: "Task 1", updated_at: "2027-01-02T00:01:00Z" }],
    },
    3000,
  );
  assert.equal(feedNotifications, 2, "changed task updated_at must notify subscribers");

  // 4. useWatchedTasks.ts shallow equality + memoized return value
  const watchedSrc = readFileSync(`${OVERLAY_INFINITY}useWatchedTasks.ts`, "utf8");
  assert.match(watchedSrc, /watchedIssuesEqual/);
  assert.match(watchedSrc, /return useMemo\(/);
  assert.doesNotMatch(watchedSrc, /\bthread_link\b/, "WatchedIssue has no top-level thread_link field");
});

test("mo-xyf6sj P2-5: selfUpdate.ts performs zero synchronous SQLite KV reads at module import time", async () => {
  const selfUpdateSrc = readFileSync(`${OVERLAY_INFINITY}selfUpdate.ts`, "utf8");
  const firstExportIdx = selfUpdateSrc.indexOf("export async function checkForSelfUpdate");
  const topSection = selfUpdateSrc.slice(0, firstExportIdx);
  assert.match(topSection, /function buildInitialSnapshot\(\): SelfUpdateSnapshot/);
  assert.match(topSection, /let snapshot: SelfUpdateSnapshot \| null = null;/);
  assert.match(topSection, /function ensureSnapshot\(\): SelfUpdateSnapshot/);
  assert.doesNotMatch(
    topSection,
    /^const persistedCandidate = parsePersistedCandidate/m,
    "must not eagerly read persistedCandidate at module top level",
  );
  assert.doesNotMatch(
    topSection,
    /lastCheckedAt: readStoredNumber\(LAST_CHECKED_KEY\),\n\s*lastFailedCheckAt: readStoredNumber\(LAST_FAILED_CHECK_KEY\),\n\s*dismissedVersionCode: readStoredNumber\(DISMISSED_VERSION_KEY\),[\s\S]*?\n\};\n\nconst listeners/,
    "must not eagerly initialize snapshot with Storage.getItemSync at module load",
  );

  // Also verify dynamically via Node module hooks? Simply verify buildInitialSnapshot is only called inside ensureSnapshot
  const callMatches = selfUpdateSrc.match(/buildInitialSnapshot\(\)/g) ?? [];
  assert.equal(callMatches.length, 2, "buildInitialSnapshot should appear only in its declaration and inside ensureSnapshot()");

  // Ensure file URL resolves cleanly (smoke check)
  assert.ok(pathToFileURL(`${OVERLAY_INFINITY}selfUpdate.ts`).href.endsWith("selfUpdate.ts"));
});

test("mo-xyf6sj R1 B2 & 16-thread cap: Approvals tab stays open while details are null and retains >16 shell fallbacks", () => {
  // Cold open: 20 pending approval threads in shell snapshot, hydrated details still loading (null -> empty)
  const shellApprovals = Array.from({ length: 20 }, (_, i) => ({
    thread: { environmentId: "hq0", threadId: `t-${i}` },
    title: `Worker ${i}`,
    projectId: "proj-1",
    approval: {
      requestId: `shell-approval:hq0:t-${i}:0`,
      requestKind: "permission",
      createdAt: "2027-01-02T00:00:00.000Z",
    },
    expiresAtMs: null,
  }));

  // Step 1: cold open from collapsed -> Approvals tab while all hydrated details are null
  const coldMerged = mergeHydratedHostApprovalsWithShellFallback(
    shellApprovals,
    [],
    new Set(),
  );
  assert.equal(coldMerged.length, 20, "cold open with null details must retain all shell fallback rows");
  const coldRows = coldMerged.map((entry) => ({
    id: `host:${entry.approval.requestId}`,
    tab: "approval",
  }));
  const reconciledCold = reconcile({ tab: "approval" }, coldRows);
  assert.deepEqual(
    reconciledCold,
    { tab: "approval" },
    "Approvals drawer must stay open on cold open while details are null",
  );

  // Step 2: top 16 threads finish hydrating (t-0..t-14 hydrated with real requestIds, t-15 live-empty/resolved)
  const hydratedLoaded = new Set(Array.from({ length: 16 }, (_, i) => `hq0:t-${i}`));
  const hydratedRows = Array.from({ length: 15 }, (_, i) => ({
    thread: { environmentId: "hq0", threadId: `t-${i}` },
    title: `Worker ${i}`,
    projectId: "proj-1",
    approval: {
      requestId: `real-req-${i}`,
      requestKind: "command",
      createdAt: "2027-01-02T00:00:00.000Z",
    },
    expiresAtMs: null,
  }));
  const warmMerged = mergeHydratedHostApprovalsWithShellFallback(
    shellApprovals,
    hydratedRows,
    hydratedLoaded,
  );
  // 15 real hydrated approvals + 4 overflow threads beyond the 16 cap (t-16..t-19); t-15 dropped cleanly
  assert.equal(warmMerged.length, 19);
  assert.equal(
    warmMerged.some((e) => e.thread.threadId === "t-15"),
    false,
    "live-empty hydrated thread must drop its shell fallback",
  );
  assert.equal(
    warmMerged.filter((e) => e.thread.threadId === "t-0").length,
    1,
    "hydrated thread must replace (not duplicate) its shell fallback",
  );
  assert.equal(
    warmMerged.find((e) => e.thread.threadId === "t-0")?.approval.requestId,
    "real-req-0",
  );
  assert.equal(
    warmMerged.some((e) => e.thread.threadId === "t-19"),
    true,
    "threads beyond MAX_HYDRATED_HOST_APPROVAL_THREADS must stay visible as shell summaries",
  );
});

test("mo-xyf6sj R1 B3 & B4: Keywarden user_input candidates are boundedly probed while auth_refresh and dynamic_tool_call produce 0 approvals", () => {
  const connected = new Set(["hq0"]);
  const utcLike = { epochMilliseconds: Date.parse("2027-01-02T00:00:00.000Z") };
  const threads = [
    {
      environmentId: "hq0",
      id: "t-auth",
      title: "Auth refresh thread",
      hasPendingApprovals: true,
      pendingRequestCount: 1,
      source: {
        updatedAt: utcLike,
        pendingRuntimeRequest: {
          id: "req-auth-1",
          kind: "auth_refresh",
          createdAt: utcLike,
        },
      },
    },
    {
      environmentId: "hq0",
      id: "t-dyn",
      title: "Dynamic tool call thread",
      hasPendingApprovals: true,
      pendingRequestCount: 1,
      source: {
        updatedAt: utcLike,
        pendingRuntimeRequest: {
          id: "req-dyn-1",
          kind: "dynamic_tool_call",
          createdAt: utcLike,
        },
      },
    },
    {
      environmentId: "hq0",
      id: "t-ssh",
      title: "Keywarden SSH prompt",
      hasPendingApprovals: false,
      hasPendingUserInput: true,
      source: {
        updatedAt: utcLike,
        pendingRuntimeRequest: {
          id: "req-kw-1",
          kind: "user_input",
          createdAt: utcLike,
        },
      },
    },
    {
      environmentId: "hq0",
      id: "t-cmd",
      title: "Normal command approval",
      hasPendingApprovals: true,
      hasPendingUserInput: false,
      source: {
        updatedAt: utcLike,
        pendingRuntimeRequest: {
          id: "req-cmd-1",
          kind: "command",
          title: "Run tests",
          createdAt: utcLike,
        },
      },
    },
  ];

  assert.equal(isInternalRuntimeRequestKind("auth_refresh"), true);
  assert.equal(isInternalRuntimeRequestKind("dynamic_tool_call"), true);
  assert.equal(isInternalRuntimeRequestKind("command"), false);

  const selected = selectInboxApprovalThreads(threads, null, {
    connectedEnvironmentIds: connected,
  });
  assert.deepEqual(
    selected.map((t) => t.id),
    ["t-ssh", "t-cmd"],
    "auth_refresh and dynamic_tool_call must be excluded from candidate threads",
  );

  const snapshot = deriveShellHostPendingSnapshot(threads, {
    connectedEnvironmentIds: connected,
  });
  assert.deepEqual(
    snapshot.approvals.map((a) => a.approval.requestId),
    ["req-cmd-1"],
    "auth_refresh and dynamic_tool_call must produce 0 phantom approvals",
  );
  assert.equal(
    snapshot.approvals[0].approval.createdAt,
    "2027-01-02T00:00:00.000Z",
    "Effect DateTime.Utc-like createdAt must normalise cleanly to ISO string",
  );

  // Only user_input threads (e.g., Keywarden SSH) are probed in collapsed/sidebar mode, never normal approvals.
  const userInputProbes = selected.filter(isUserInputApprovalCandidateThread);
  assert.deepEqual(userInputProbes.map((t) => t.id), ["t-ssh"]);
  assert.ok(MAX_HYDRATED_USER_INPUT_PROBE_THREADS <= 8);
});

test("mo-xyf6sj R1 B5: watchedIssuesEqual detects open_question_count, eta, and lease changes", () => {
  const base = {
    issue_id: "mo-1",
    ref: "mo-1",
    project: "org/repo",
    title: "Fix overlay perf",
    kind: "task",
    status: "in_progress",
    priority: "P0",
    parent_ref: null,
    updated_at: "2027-01-02T00:00:00Z",
    finished_at: null,
    watched_at: "2027-01-02T00:00:00Z",
    note: null,
    open_question_count: 0,
    progress: 0.5,
    progress_pct: 50,
    eta: "2027-01-02T01:00:00Z",
    lease_expired: false,
    lease_expires_at: "2027-01-02T00:30:00Z",
    lease_state: "active",
    lease: { t3_thread_link: "t3://thread/1", state: "active", outcome: null, expires_at: null },
    url: "https://momento.example/issues/mo-1",
  };
  assert.equal(watchedIssuesEqual([base], [{ ...base, lease: { ...base.lease } }]), true);
  assert.equal(
    watchedIssuesEqual([base], [{ ...base, open_question_count: 1 }]),
    false,
    "open_question_count change must trigger watched tasks update",
  );
  assert.equal(
    watchedIssuesEqual([base], [{ ...base, eta: "2027-01-02T02:00:00Z" }]),
    false,
    "eta change must trigger watched tasks update",
  );
  assert.equal(
    watchedIssuesEqual([base], [{ ...base, lease: { ...base.lease, t3_thread_link: "t3://thread/2" } }]),
    false,
    "lease.t3_thread_link change must trigger watched tasks update",
  );
});

test("mo-xyf6sj R1 B6: notifications flush immediately when backgrounded and debounce only when active", () => {
  assert.equal(shouldFlushThreadShellsNotificationImmediately("active"), false);
  assert.equal(shouldFlushThreadShellsNotificationImmediately("background"), true);
  assert.equal(shouldFlushThreadShellsNotificationImmediately("inactive"), true);
  assert.equal(shouldFlushThreadShellsNotificationImmediately(undefined), true);

  const useNotifSrc = readFileSync(`${OVERLAY_INFINITY}useNotifications.ts`, "utf8");
  assert.match(
    useNotifSrc,
    /if \(shouldFlushThreadShellsNotificationImmediately\(AppState\.currentState\)\) \{\s*handleThreadShellsSnapshot\(\);\s*return;\s*\}/,
  );
});

test("mo-xyf6sj R1 Should-Fix: dedup cache caps at 2 feeds, invalidates on promotion version bump, and components avoid render-phase ref writes", () => {
  const dedupSrc = readFileSync("src/provider-error-dedup.mjs", "utf8");
  assert.match(dedupSrc, /const MAX_FEED_PREFIX_CACHE = 2;/);

  // Version invalidation: feedA with unpromoted error cached at version V must re-promote
  // once feedB promotes the same error cacheKey (bumping promotedReasonCacheVersion).
  const sharedErrId = "err-version-test-unique-r1";
  const unpromotedErr = {
    id: sharedErrId,
    kind: "event",
    runId: "run-v1",
    projectedItem: {
      item: {
        id: sharedErrId,
        type: "error",
        status: "failed",
        runId: "run-v1",
        failure: { message: "Provider turn failed." },
      },
    },
  };
  const feedA = [unpromotedErr];
  const resBefore = deduplicateProviderErrorEntries(feedA);
  assert.equal(resBefore[0].projectedItem.item.failure.message, "Provider turn failed.");

  const feedB = [
    unpromotedErr,
    {
      id: "notice-v1",
      kind: "message",
      runId: "run-v1",
      message: {
        id: "m-notice-v1",
        role: "assistant",
        runId: "run-v1",
        text: "[Turn failed: Quota exceeded on worker node. This reply was not completed.]",
      },
    },
  ];
  const resB = deduplicateProviderErrorEntries(feedB);
  assert.equal(resB.length, 1);
  assert.match(resB[0].projectedItem.item.failure.message, /Quota exceeded on worker node/);

  // Re-running exact same feedA reference must NOT return stale unpromoted cache entry!
  const resAfter = deduplicateProviderErrorEntries(feedA);
  assert.match(
    resAfter[0].projectedItem.item.failure.message,
    /Quota exceeded on worker node/,
    "exactResultCache must invalidate when promotedReasonCacheVersion increments",
  );

  // React Compiler safety: zero render-phase ref.current writes in InfinityPill, MobileSplitWorkspace, SidebarControls.
  const pillSrc = readFileSync(`${OVERLAY_INFINITY}InfinityPill.tsx`, "utf8");
  assert.doesNotMatch(pillSrc, /lastUnfilteredCountsRef/);

  const splitSrc = readFileSync(`${OVERLAY_INFINITY}MobileSplitWorkspace.tsx`, "utf8");
  assert.match(
    splitSrc,
    /useLayoutEffect\(\(\) => \{\s*latestRef\.current = \{ tree, active, onSelect, size, display \};\s*\}\);/,
  );

  const controlsSrc = readFileSync(`${OVERLAY_INFINITY}SidebarControls.tsx`, "utf8");
  assert.match(
    controlsSrc,
    /useLayoutEffect\(\(\) => \{\s*latestRef\.current = \{ sidebar, thread \};\s*\}\);/,
  );
});
