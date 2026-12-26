import assert from "node:assert/strict";
import test from "node:test";

import { normalizeTimelineEntries } from "../src/timeline-order.mjs";

function makeMsg({
  id,
  role,
  createdAt,
  runId = null,
  inputIntent,
  text = id,
  projected = true,
  extra = {},
}) {
  const entry = {
    id,
    kind: "message",
    createdAt,
    message: {
      id,
      role,
      text,
      runId,
      createdAt,
      ...(inputIntent !== undefined ? { inputIntent } : {}),
    },
    ...extra,
  };
  if (projected) {
    entry.projectedItem = { item: { id, type: `${role}_message` } };
  }
  return entry;
}

function makeWork({ id, createdAt, runId = null, label = id }) {
  return {
    id,
    kind: "work",
    createdAt,
    entry: {
      id,
      createdAt,
      runId,
      label,
      tone: "info",
      itemType: "notification",
    },
  };
}

function ids(entries) {
  return entries.map((e) => e.id);
}

test("returns exact same array reference when already ordered", () => {
  const entries = [
    makeMsg({ id: "u1", role: "user", createdAt: "2026-12-26T10:00:00.000Z", runId: "r1", inputIntent: "turn_start" }),
    makeWork({ id: "w1", createdAt: "2026-12-26T10:00:01.000Z", runId: "r1" }),
    makeMsg({ id: "a1", role: "assistant", createdAt: "2026-12-26T10:00:02.000Z", runId: "r1" }),
    makeMsg({ id: "u2", role: "user", createdAt: "2026-12-26T10:00:05.000Z", runId: "r1", inputIntent: "steer" }),
    makeMsg({ id: "a2", role: "assistant", createdAt: "2026-12-26T10:00:06.000Z", runId: "r1" }),
  ];

  const normalized = normalizeTimelineEntries(entries);
  assert.equal(normalized, entries);
});

test("handles empty and single-element arrays without cloning", () => {
  const empty = [];
  const single = [makeMsg({ id: "u1", role: "user", createdAt: "2026-12-26T10:00:00.000Z" })];
  assert.equal(normalizeTimelineEntries(empty), empty);
  assert.equal(normalizeTimelineEntries(single), single);
});

test("equal createdAt tie-break places user message strictly before assistant message", () => {
  const ts = "2026-12-26T10:00:00.000Z";
  const a1 = makeMsg({ id: "a1", role: "assistant", createdAt: ts, runId: "r1" });
  const u1 = makeMsg({ id: "u1", role: "user", createdAt: ts, runId: "r1" });
  const entries = [a1, u1];

  const normalized = normalizeTimelineEntries(entries);
  assert.notEqual(normalized, entries);
  assert.deepEqual(ids(normalized), ["u1", "a1"]);
  // Entry object references are preserved untouched (no mutation/cloning).
  assert.equal(normalized[0], u1);
  assert.equal(normalized[1], a1);
});

test("equal createdAt tie-break works across numeric ms and ISO strings", () => {
  const ms = Date.parse("2026-12-26T10:00:00.500Z");
  const entries = [
    makeMsg({ id: "a1", role: "assistant", createdAt: ms, runId: null }),
    makeMsg({ id: "u1", role: "user", createdAt: "2026-12-26T10:00:00.500Z", runId: null }),
  ];

  const normalized = normalizeTimelineEntries(entries);
  assert.deepEqual(ids(normalized), ["u1", "a1"]);
});

test("optimistic steer pushed after assistant with createdAt >= steer.createdAt moves above it", () => {
  const entries = [
    makeMsg({ id: "u0", role: "user", createdAt: "2026-12-26T10:00:00.000Z", runId: "r1", inputIntent: "turn_start" }),
    makeMsg({ id: "a1", role: "assistant", createdAt: "2026-12-26T10:00:02.000Z", runId: "r1" }),
    makeMsg({ id: "a2", role: "assistant", createdAt: "2026-12-26T10:00:05.000Z", runId: "r1" }),
    makeMsg({
      id: "opt-steer",
      role: "user",
      createdAt: "2026-12-26T10:00:04.000Z",
      runId: "r1",
      inputIntent: "steer",
      projected: false,
    }),
  ];

  const normalized = normalizeTimelineEntries(entries);
  assert.deepEqual(ids(normalized), ["u0", "a1", "opt-steer", "a2"]);
});

test("optimistic steer stays below earlier assistant with createdAt < steer.createdAt", () => {
  const entries = [
    makeMsg({ id: "a1", role: "assistant", createdAt: "2026-12-26T10:00:02.000Z", runId: "r1" }),
    makeMsg({
      id: "opt-steer",
      role: "user",
      createdAt: "2026-12-26T10:00:03.000Z",
      runId: "r1",
      inputIntent: "steer",
      projected: false,
    }),
  ];

  const normalized = normalizeTimelineEntries(entries);
  assert.equal(normalized, entries);
});

test("anchored user message with equal createdAt lands before assistant message", () => {
  const ts = "2026-12-26T10:00:02.000Z";
  const entries = [
    makeMsg({ id: "a0", role: "assistant", createdAt: "2026-12-26T10:00:01.000Z", runId: "r0" }),
    makeMsg({ id: "a1", role: "assistant", createdAt: ts, runId: "r1" }),
    makeMsg({ id: "anch-u", role: "user", createdAt: ts, runId: "r1", projected: false }),
  ];

  const normalized = normalizeTimelineEntries(entries);
  assert.deepEqual(ids(normalized), ["a0", "anch-u", "a1"]);
});

test("same-runId non-steer user_message arriving after assistant moves before first same-run entry even with clock skew", () => {
  const entries = [
    makeMsg({ id: "prev-u", role: "user", createdAt: "2026-12-26T09:59:50.000Z", runId: "r0" }),
    makeMsg({ id: "prev-a", role: "assistant", createdAt: "2026-12-26T09:59:55.000Z", runId: "r0" }),
    makeWork({ id: "w1", createdAt: "2026-12-26T10:00:00.000Z", runId: "r1" }),
    makeMsg({ id: "a1", role: "assistant", createdAt: "2026-12-26T10:00:01.000Z", runId: "r1" }),
    // Clock skewed 2s ahead of server work/assistant timestamps.
    makeMsg({ id: "u1", role: "user", createdAt: "2026-12-26T10:00:03.000Z", runId: "r1", inputIntent: "turn_start" }),
  ];

  const normalized = normalizeTimelineEntries(entries);
  assert.deepEqual(ids(normalized), ["prev-u", "prev-a", "u1", "w1", "a1"]);
});

test("same-runId steer moves before post-steer assistant while staying after pre-steer assistant", () => {
  const entries = [
    makeMsg({ id: "u0", role: "user", createdAt: "2026-12-26T10:00:00.000Z", runId: "r1", inputIntent: "turn_start" }),
    makeMsg({ id: "a-pre", role: "assistant", createdAt: "2026-12-26T10:00:02.000Z", runId: "r1" }),
    makeMsg({ id: "a-post", role: "assistant", createdAt: "2026-12-26T10:00:05.000Z", runId: "r1" }),
    makeMsg({ id: "u-steer", role: "user", createdAt: "2026-12-26T10:00:05.000Z", runId: "r1", inputIntent: "steer" }),
  ];

  const normalized = normalizeTimelineEntries(entries);
  assert.deepEqual(ids(normalized), ["u0", "a-pre", "u-steer", "a-post"]);
});

test("preserves relative order of multiple turns, work items, and other entry kinds", () => {
  const entries = [
    makeMsg({ id: "u1", role: "user", createdAt: "2026-12-26T10:00:00.000Z", runId: "r1", inputIntent: "turn_start" }),
    makeWork({ id: "w1", createdAt: "2026-12-26T10:00:01.000Z", runId: "r1" }),
    { id: "plan1", kind: "proposed-plan", createdAt: "2026-12-26T10:00:02.000Z" },
    makeMsg({ id: "a1", role: "assistant", createdAt: "2026-12-26T10:00:03.000Z", runId: "r1" }),
    makeMsg({ id: "u2", role: "user", createdAt: "2026-12-26T10:01:00.000Z", runId: "r2", inputIntent: "turn_start" }),
    makeMsg({ id: "a2", role: "assistant", createdAt: "2026-12-26T10:01:01.000Z", runId: "r2" }),
  ];

  const normalized = normalizeTimelineEntries(entries);
  assert.equal(normalized, entries);
  assert.deepEqual(ids(normalized), ["u1", "w1", "plan1", "a1", "u2", "a2"]);
});

test("ignores missing or unparseable timestamps without scrambling order", () => {
  const entries = [
    makeMsg({ id: "a1", role: "assistant", createdAt: "not-a-date", runId: "r1" }),
    makeMsg({ id: "u1", role: "user", createdAt: "", runId: "r2" }),
    makeMsg({ id: "a2", role: "assistant", createdAt: undefined, runId: "r3" }),
    makeMsg({ id: "u2", role: "user", createdAt: Number.NaN, runId: "r4", projected: false }),
  ];

  const normalized = normalizeTimelineEntries(entries);
  assert.equal(normalized, entries);
  assert.deepEqual(ids(normalized), ["a1", "u1", "a2", "u2"]);
});

test("never reorders a later user message ahead of an earlier user message or earlier assistant in same run", () => {
  const entries = [
    makeMsg({ id: "u1", role: "user", createdAt: "2026-12-26T10:00:00.000Z", runId: "r1" }),
    makeMsg({ id: "a1", role: "assistant", createdAt: "2026-12-26T10:00:01.000Z", runId: "r1" }),
    makeMsg({ id: "u2", role: "user", createdAt: "2026-12-26T10:00:02.000Z", runId: "r1" }),
    makeMsg({ id: "a2", role: "assistant", createdAt: "2026-12-26T10:00:03.000Z", runId: "r1" }),
  ];

  const normalized = normalizeTimelineEntries(entries);
  assert.equal(normalized, entries);
  assert.deepEqual(ids(normalized), ["u1", "a1", "u2", "a2"]);
});

test("scales linearly on a 2000-entry ordered timeline and preserves referential identity", () => {
  const entries = [];
  const base = Date.parse("2026-12-26T10:00:00.000Z");
  for (let i = 0; i < 500; i += 1) {
    const runId = `r-${i}`;
    entries.push(
      makeMsg({ id: `u-${i}`, role: "user", createdAt: base + i * 4000, runId }),
      makeWork({ id: `w-${i}`, createdAt: base + i * 4000 + 1000, runId }),
      makeWork({ id: `w2-${i}`, createdAt: base + i * 4000 + 2000, runId }),
      makeMsg({ id: `a-${i}`, role: "assistant", createdAt: base + i * 4000 + 3000, runId }),
    );
  }
  const t0 = performance.now();
  const normalized = normalizeTimelineEntries(entries);
  const elapsedMs = performance.now() - t0;
  assert.equal(normalized, entries);
  assert.ok(elapsedMs < 100, `expected linear scan <100ms, got ${elapsedMs.toFixed(2)}ms`);
});

test("promoted_queued_to_steer moves above later post-steer reply and never jumps above earlier replies when run start is unloaded", () => {
  // Case 1: promoted steer (t=5) arrived after post-steer reply (t=6)
  const reordered = normalizeTimelineEntries([
    makeMsg({ id: "u", role: "user", createdAt: "2026-12-26T10:00:00.000Z", runId: "r1", inputIntent: "turn_start" }),
    makeMsg({ id: "pre", role: "assistant", createdAt: "2026-12-26T10:00:02.000Z", runId: "r1" }),
    makeMsg({ id: "post", role: "assistant", createdAt: "2026-12-26T10:00:06.000Z", runId: "r1" }),
    makeMsg({ id: "promoted", role: "user", createdAt: "2026-12-26T10:00:05.000Z", runId: "r1", inputIntent: "promoted_queued_to_steer" }),
  ]);
  assert.deepEqual(ids(reordered), ["u", "pre", "promoted", "post"]);

  // Case 2: start of run not loaded (no initial user message in slice); promoted steer must stay after pre1/cmd/pre2
  const unloaded = [
    makeMsg({ id: "pre1", role: "assistant", createdAt: "2026-12-26T10:00:01.000Z", runId: "r1" }),
    makeWork({ id: "cmd", createdAt: "2026-12-26T10:00:02.000Z", runId: "r1" }),
    makeMsg({ id: "pre2", role: "assistant", createdAt: "2026-12-26T10:00:03.000Z", runId: "r1" }),
    makeMsg({ id: "promoted", role: "user", createdAt: "2026-12-26T10:00:05.000Z", runId: "r1", inputIntent: "promoted_queued_to_steer" }),
    makeMsg({ id: "post", role: "assistant", createdAt: "2026-12-26T10:00:06.000Z", runId: "r1" }),
  ];
  const checked = normalizeTimelineEntries(unloaded);
  assert.equal(checked, unloaded);
  assert.deepEqual(ids(checked), ["pre1", "cmd", "pre2", "promoted", "post"]);
});

test("event and proposed-plan rows carry runId so steer and initial-prompt scans cross them cleanly", () => {
  const subagentEvent = {
    id: "subagent",
    kind: "event",
    createdAt: "2026-12-26T10:00:04.000Z",
    projectedItem: { item: { id: "subagent", type: "subagent", runId: "r1" } },
  };
  const planEntry = {
    id: "plan",
    kind: "proposed-plan",
    createdAt: "2026-12-26T10:00:04.500Z",
    proposedPlan: { id: "plan", runId: "r1", planMarkdown: "# Plan" },
  };

  // Steer after post-steer reply + event + proposed-plan
  const steerEntries = [
    makeMsg({ id: "u", role: "user", createdAt: "2026-12-26T10:00:00.000Z", runId: "r1", inputIntent: "turn_start" }),
    makeMsg({ id: "pre", role: "assistant", createdAt: "2026-12-26T10:00:02.000Z", runId: "r1" }),
    makeMsg({ id: "post", role: "assistant", createdAt: "2026-12-26T10:00:06.000Z", runId: "r1" }),
    subagentEvent,
    planEntry,
    makeMsg({ id: "steer", role: "user", createdAt: "2026-12-26T10:00:05.000Z", runId: "r1", inputIntent: "steer" }),
  ];
  assert.deepEqual(ids(normalizeTimelineEntries(steerEntries)), ["u", "pre", "steer", "post", "subagent", "plan"]);

  // Initial prompt after work + event + assistant in same run
  const initEntries = [
    makeWork({ id: "cmd", createdAt: "2026-12-26T10:00:01.000Z", runId: "r1" }),
    subagentEvent,
    makeMsg({ id: "a", role: "assistant", createdAt: "2026-12-26T10:00:02.000Z", runId: "r1" }),
    makeMsg({ id: "u", role: "user", createdAt: "2026-12-26T10:00:03.000Z", runId: "r1", inputIntent: "turn_start" }),
  ];
  assert.deepEqual(ids(normalizeTimelineEntries(initEntries)), ["u", "cmd", "subagent", "a"]);
});

test("equal-timestamp projected messages from distinct runs do not collapse across runs", () => {
  const ts = "2026-12-26T10:00:00.000Z";
  const entries = [
    makeMsg({ id: "u1", role: "user", createdAt: ts, runId: "r1" }),
    makeMsg({ id: "a1", role: "assistant", createdAt: ts, runId: "r1" }),
    makeMsg({ id: "u2", role: "user", createdAt: ts, runId: "r2" }),
    makeMsg({ id: "a2", role: "assistant", createdAt: ts, runId: "r2" }),
    makeMsg({ id: "u3", role: "user", createdAt: ts, runId: "r3" }),
    makeMsg({ id: "a3", role: "assistant", createdAt: ts, runId: "r3" }),
  ];
  const normalized = normalizeTimelineEntries(entries);
  assert.equal(normalized, entries);
  assert.deepEqual(ids(normalized), ["u1", "a1", "u2", "a2", "u3", "a3"]);
});
