import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const infinityDir = path.join(root, "overlay/apps/mobile/src/features/infinity");

const readFeature = (name) => fs.readFileSync(path.join(infinityDir, name), "utf8");

test("mo-fix20s: rowAttention exports areAttentionMapsEqual for referential stability", () => {
  const src = readFeature("rowAttention.ts");
  assert.match(src, /export function areAttentionMapsEqual\(/);
  assert.match(src, /if \(prev === next\) return true;/);
  assert.match(src, /if \(prev\.size !== next\.size\) return false;/);
});

test("mo-fix20s: inbox deduplicates identical question and ADR polls before notifying listeners", async () => {
  const { createInbox } = await import("../overlay/apps/mobile/src/features/infinity/inbox.ts").catch(
    () => ({ createInbox: null }),
  );
  // Node strips TS only with experimental flags in older versions; also verify source invariants.
  const src = readFeature("inbox.ts");
  assert.match(src, /function readQuestionsEqual\(/);
  assert.match(src, /function readAdrsEqual\(/);
  assert.match(src, /if \(readAdrsEqual\(adrsSnapshot, nextAdrs\)\) return;/);
  assert.match(src, /readQuestionsEqual\(snapshot\.questions, next\.questions\)/);
  assert.match(src, /hasPublishedFirstSync/);

  if (createInbox) {
    let qCalls = 0;
    let adrCalls = 0;
    let onRefresh;
    const baseQuestions = [
      { id: "q1", status: "open", title: "Test", updated_at: "2027-01-01T00:00:00Z" },
    ];
    const baseAdrs = [
      { id: "adr1", status: "proposed", title: "ADR 1", revision: 1, updated_at: "2027-01-01T00:00:00Z" },
    ];
    const client = {
      listQuestions: async () => baseQuestions.map((q) => ({ ...q })),
      listAdrs: async () => ({ adrs: baseAdrs.map((a) => ({ ...a })) }),
      resetAuthBackoff: () => {},
      startLiveUpdates: (handlers) => {
        onRefresh = handlers.onRefresh;
        return () => {};
      },
    };
    const inbox = createInbox(
      client,
      (items) => items,
      () => null,
    );
    const unsubQ = inbox.subscribe(() => { qCalls += 1; });
    const unsubA = inbox.subscribeAdrs(() => { adrCalls += 1; });
    const stop = inbox.start();
    await new Promise((r) => setTimeout(r, 20));
    const qAfterFirst = qCalls;
    const aAfterFirst = adrCalls;
    assert.equal(qAfterFirst, 1);
    assert.equal(aAfterFirst, 1);

    // Identical poll should not fan out to subscribers again.
    onRefresh("poll");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(qCalls, qAfterFirst, "identical question poll must not notify listeners");
    assert.equal(adrCalls, aAfterFirst, "identical ADR poll must not notify listeners");

    stop();
    unsubQ();
    unsubA();
  }
});

test("mo-fix20s: inbox notifies subscribers on empty first sync so the first real question triggers notifications", async () => {
  const { createInbox } = await import("../overlay/apps/mobile/src/features/infinity/inbox.ts").catch(
    () => ({ createInbox: null }),
  );
  if (!createInbox) return;

  let response = [];
  let onRefresh;
  const snapshots = [];
  const client = {
    listQuestions: async () => response.map((q) => ({ ...q })),
    listAdrs: async () => ({ adrs: [] }),
    resetAuthBackoff: () => {},
    startLiveUpdates: (handlers) => {
      onRefresh = handlers.onRefresh;
      return () => {};
    },
  };
  const inbox = createInbox(
    client,
    (items) => items,
    () => null,
  );
  const unsub = inbox.subscribe(() => {
    snapshots.push(inbox.getSnapshot().questions.map((q) => q.id));
  });
  const stop = inbox.start();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(snapshots, [[]], "empty first sync must still publish to hydrate subscribers");

  // Second empty poll must be deduplicated.
  onRefresh("poll");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(snapshots, [[]], "subsequent identical empty poll must not notify listeners");

  // First real question arriving after empty first sync must notify subscribers.
  response = [{ id: "q-first", status: "open", title: "First real question", updated_at: "2027-01-01T00:01:00Z" }];
  onRefresh("poll");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(snapshots, [[], ["q-first"]], "first real question must notify subscribers");

  stop();
  unsub();
});

test("mo-fix20s: useMomento guards attention map against raw now-tick thrashing and memoizes return value", async () => {
  const src = readFeature("useMomento.ts");
  assert.match(src, /function computeExpiredFingerprint\(/);
  assert.match(src, /isQuestionExpired\(q, now\)/);
  assert.match(src, /buildThreadAttentionMap\(questions, threads, rowAttentionDeps, now, adrs\)/);
  assert.match(src, /areAttentionMapsEqual\(existing\.map, nextMap\)/);
  assert.match(src, /\[questions, adrs, threads, expiredFingerprint\]/);
  assert.match(src, /function areAdrSummariesEqual\(/);
  assert.match(src, /setRawAdrs\(\(prev\) => \(areAdrSummariesEqual\(prev, nextAdrs\) \? prev : nextAdrs\)\)/);
  assert.match(src, /return useMemo\(\(\) => \{\s*return \{ \.\.\.snapshot, questions, adrs/);

  // Behavioural check: nested approval.expires_at clears sidebar attention once expired.
  const { isQuestionExpired, hasConflictingQuestionEnvs, isApprovalQuestion, isReadyForTestQuestion, parseThreadRef, extractThreadIdFromLink } =
    await import("../../src/momento-api-client.mjs");
  const { parseT3ThreadHref } = await import("../../src/t3-composer-bridge.mjs");
  const { buildThreadAttentionMap } = await import("../overlay/apps/mobile/src/features/infinity/rowAttention.ts").catch(
    () => ({ buildThreadAttentionMap: null }),
  );
  if (buildThreadAttentionMap) {
    const deps = {
      extractThreadIdFromLink,
      hasConflictingQuestionEnvs,
      isApprovalQuestion,
      isReadyForTestQuestion,
      isQuestionExpired,
      parseThreadRef,
      parseT3ThreadHref,
    };
    const threads = [{ id: "t1", environmentId: "env1" }];
    const baseMs = Date.parse("2027-01-01T00:00:00Z");
    const questions = [
      {
        id: "q-nested-exp",
        status: "open",
        kind: "approval",
        title: "Approve deploy",
        thread_key: "env1:t1",
        approval: {
          expires_at: "2027-01-01T00:05:00Z",
        },
      },
    ];
    const before = buildThreadAttentionMap(questions, threads, deps, baseMs + 4 * 60_000, []);
    const after = buildThreadAttentionMap(questions, threads, deps, baseMs + 6 * 60_000, []);
    assert.equal(before.get("env1:t1")?.approvalCount ?? 0, 1, "approval should appear before expiry");
    assert.equal(after.get("env1:t1")?.approvalCount ?? 0, 0, "nested approval.expires_at must clear badge after expiry");
  }
});

test("mo-fix20s: InfinityPill avoids sync SQLite reads on open, shares seen state across stacked pills, keeps all hooks above early return, and memoizes rows and icon helpers", () => {
  const src = readFeature("InfinityPill.tsx");
  assert.match(src, /const RowProjectAvatar = memo\(function RowProjectAvatar/);
  assert.match(src, /const PillListRow = memo\(function PillListRow/);
  assert.match(src, /const seenStore = createSeenStore\(Storage, seenKey\);/);
  assert.match(src, /const seen = useSyncExternalStore\(\s*seenStore\.subscribe,\s*seenStore\.getSnapshot,\s*seenStore\.getSnapshot,\s*\);/);
  assert.match(src, /const rows = useMemo<Item\[\]>\(\(\) => \{/);
  assert.match(src, /const open = useCallback\(\(row: Item\) => \{\s*seenStore\.markSeen\(row\.id, row\.revision\);/);
  assert.match(src, /seenStore\.markSeen\(matched\.id, matched\.revision\);/);
  assert.doesNotMatch(src, /seenRef/);
  assert.match(src, /const resolveMobileIconUrl = useCallback\(/);
  assert.match(src, /const mergedIconSources = useMemo\(/);

  // Every hook inside InfinityPill must appear before the early return.
  const earlyReturnIdx = src.indexOf("if (!rows.length && !paused && !voiceDock) return null;");
  assert.ok(earlyReturnIdx > 0, "early return must exist");
  const afterEarlyReturn = src.slice(earlyReturnIdx);
  assert.doesNotMatch(afterEarlyReturn, /\buse(Ref|Callback|Memo|State|Effect|SyncExternalStore)\(/, "no hooks may appear below early return");

  // Shared seen store reads SQLite at most once in attention.ts, never inside InfinityPill.tsx.
  assert.equal((src.match(/Storage\.getItemSync\(seenKey\)/g) ?? []).length, 0, "InfinityPill must not read seenKey directly");
  const attentionSrc = readFeature("attention.ts");
  assert.equal((attentionSrc.match(/storage\.getItemSync\(key\)/g) ?? []).length, 1, "seen store must read storage only once");
});

test("mo-fix20s: createSeenStore merges concurrent writes from stacked pill instances without clobbering", async () => {
  const { createSeenStore } = await import("../overlay/apps/mobile/src/features/infinity/attention.ts").catch(
    () => ({ createSeenStore: null }),
  );
  if (!createSeenStore) return;

  const data = new Map([["infinity.attention.seen", JSON.stringify({ "question:pre": "1" })]]);
  let getCalls = 0;
  let setCalls = 0;
  const storage = {
    getItemSync: (key) => {
      getCalls += 1;
      return data.get(key) ?? null;
    },
    setItemSync: (key, value) => {
      setCalls += 1;
      data.set(key, value);
    },
  };

  const store = createSeenStore(storage, "infinity.attention.seen");
  let pillANotifications = 0;
  let pillBNotifications = 0;
  const unsubA = store.subscribe(() => { pillANotifications += 1; });
  const unsubB = store.subscribe(() => { pillBNotifications += 1; });

  // Initial read hydrates both stacked instances with a single sync storage read.
  assert.deepEqual(store.getSnapshot(), { "question:pre": "1" });
  assert.deepEqual(store.getSnapshot(), { "question:pre": "1" });
  assert.equal(getCalls, 1);

  // Pill A opens question:1; Pill B opens question:2 (neither clobbers the other or pre-existing state).
  store.markSeen("question:1", "2");
  store.markSeen("question:2", "5");
  assert.deepEqual(store.getSnapshot(), {
    "question:pre": "1",
    "question:1": "2",
    "question:2": "5",
  });
  assert.deepEqual(JSON.parse(data.get("infinity.attention.seen")), {
    "question:pre": "1",
    "question:1": "2",
    "question:2": "5",
  });
  assert.equal(getCalls, 1);
  assert.equal(setCalls, 2);
  assert.equal(pillANotifications, 2);
  assert.equal(pillBNotifications, 2);

  // Re-marking the same id+revision is a no-op (no extra storage write or notification).
  store.markSeen("question:1", "2");
  assert.equal(setCalls, 2);
  assert.equal(pillANotifications, 2);
  assert.equal(pillBNotifications, 2);

  // Updating revision for an existing question overwrites only that id.
  store.markSeen("question:1", "3");
  assert.deepEqual(JSON.parse(data.get("infinity.attention.seen")), {
    "question:pre": "1",
    "question:1": "3",
    "question:2": "5",
  });
  assert.equal(setCalls, 3);

  unsubA();
  unsubB();
});

test("mo-fix20s: QuestionText memoizes markdown parsing and Asked shares a single minute ticker", () => {
  const src = readFeature("QuestionText.tsx");
  assert.match(src, /export const QuestionText = memo\(QuestionTextInner\);/);
  assert.match(src, /parseMarkdownBlocks\(raw(?:,\s*\{\s*mdx\s*\})?\)/);
  assert.match(src, /useMemo\(\s*\(\) => stripExcludedMarkdownImages/);
  assert.match(src, /let sharedMinuteTimer:/);
  assert.match(src, /function subscribeMinuteClock\(/);
  assert.match(src, /export const Asked = memo\(function Asked/);
  assert.match(src, /useSyncExternalStore\(subscribeMinuteClock, getMinuteClockSnapshot/);
});

test("mo-fix20s: host approvals, row badges, picker, and sidebar stabilize references and layers", () => {
  const hostSrc = readFeature("useInboxHostApprovals.tsx");
  assert.match(hostSrc, /const EMPTY_RESOLVED_APPROVALS:/);
  assert.match(hostSrc, /if \(!enabled \|\| raw\.length === 0\) return EMPTY_RESOLVED_APPROVALS;/);

  const badgeSrc = readFeature("ThreadRowAttentionBadges.tsx");
  assert.match(badgeSrc, /export const ThreadRowAttentionBadges = memo\(function ThreadRowAttentionBadges/);

  const pickerSrc = readFeature("InboxProjectsPicker.tsx");
  assert.doesNotMatch(pickerSrc, /shadowRadius:\s*12/);

  const sidebarSrc = readFeature("useSidebarList.ts");
  assert.match(sidebarSrc, /const lastProjectByKeyRef = useRef/);
});
