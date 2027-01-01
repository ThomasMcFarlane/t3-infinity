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

test("mo-fix20s: useMomento guards attention map against raw now-tick thrashing and memoizes return value", () => {
  const src = readFeature("useMomento.ts");
  assert.match(src, /function computeExpiryBucketMs\(/);
  assert.match(src, /areAttentionMapsEqual\(existing\.map, nextMap\)/);
  assert.match(src, /\[questions, adrs, threads, expiryBucketMs\]/);
  assert.match(src, /function areAdrSummariesEqual\(/);
  assert.match(src, /setRawAdrs\(\(prev\) => \(areAdrSummariesEqual\(prev, nextAdrs\) \? prev : nextAdrs\)\)/);
  assert.match(src, /return useMemo\(\(\) => \{\s*return \{ \.\.\.snapshot, questions, adrs/);
});

test("mo-fix20s: InfinityPill avoids sync SQLite reads on open and memoizes rows and icon helpers", () => {
  const src = readFeature("InfinityPill.tsx");
  assert.match(src, /const RowProjectAvatar = memo\(function RowProjectAvatar/);
  assert.match(src, /const PillListRow = memo\(function PillListRow/);
  assert.match(src, /const seenRef = useRef\(seen\);/);
  assert.match(src, /const open = useCallback\(\(row: Item\) => \{\s*const latest = \{ \.\.\.seenRef\.current, \[row\.id\]: row\.revision \};/);
  assert.match(src, /const resolveMobileIconUrl = useCallback\(/);
  assert.match(src, /const mergedIconSources = useMemo\(/);
  // Only initial lazy state initializer may call Storage.getItemSync(seenKey).
  const getSeenMatches = src.match(/Storage\.getItemSync\(seenKey\)/g) ?? [];
  assert.equal(getSeenMatches.length, 1, "seenKey must only be read synchronously once at mount");
});

test("mo-fix20s: QuestionText memoizes markdown parsing and Asked shares a single minute ticker", () => {
  const src = readFeature("QuestionText.tsx");
  assert.match(src, /export const QuestionText = memo\(QuestionTextInner\);/);
  assert.match(src, /parseMarkdownBlocks\(raw\)/);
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
