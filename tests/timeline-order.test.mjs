import assert from "node:assert/strict";
import test from "node:test";

import { collapseJevDroppedEntries, normalizeTimelineEntries } from "../src/timeline-order.mjs";
import { AssistantReplyBlocks } from "../src/reply-chips.mjs";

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

test("folds 42 interspersed marker-only [jev dropped] assistant messages into one entry per turn segment (mo-qthgpc)", () => {
  const base = Date.parse("2026-12-31T08:00:00.000Z");
  const entries = [
    makeMsg({ id: "u0", role: "user", createdAt: base, runId: "r1", text: "Continue" }),
    makeWork({ id: "compact-1", createdAt: base + 1000, runId: "r1", label: "Context compacted (200k -> 40k)" }),
  ];

  const expectedProseIds = [];
  let expectedCalls = 0;
  let markerCount = 0;
  let proseCount = 0;

  // 42 marker-only assistant messages interspersed with 14 prose assistant messages.
  for (let i = 0; i < 14; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      markerCount += 1;
      const calls = (markerCount % 3) + 1;
      expectedCalls += calls;
      const text =
        calls === 1
          ? `[jev dropped Bash: command-${markerCount}]`
          : `[jev dropped ${calls} calls: Bash ×${calls}]`;
      entries.push(
        makeMsg({
          id: `jev-${markerCount}`,
          role: "assistant",
          createdAt: base + 2000 + markerCount * 100 + proseCount * 10,
          runId: "r1",
          text,
        }),
      );
    }
    proseCount += 1;
    const proseId = `prose-${proseCount}`;
    expectedProseIds.push(proseId);
    entries.push(
      makeMsg({
        id: proseId,
        role: "assistant",
        createdAt: base + 2000 + markerCount * 100 + proseCount * 10,
        runId: "r1",
        text: `Assistant progress update ${proseCount}.`,
      }),
    );
  }

  // Second turn segment bounded by a user message.
  entries.push(
    makeMsg({ id: "u1", role: "user", createdAt: base + 20000, runId: "r2", text: "Next" }),
    makeMsg({ id: "jev2-1", role: "assistant", createdAt: base + 21000, runId: "r2", text: "[jev dropped Read: a.js]" }),
    makeMsg({ id: "prose2-1", role: "assistant", createdAt: base + 22000, runId: "r2", text: "Second turn prose." }),
    makeMsg({ id: "jev2-2", role: "assistant", createdAt: base + 23000, runId: "r2", text: "[jev dropped 2 calls: Edit ×2]" }),
  );

  const normalized = normalizeTimelineEntries(entries);
  assert.notEqual(normalized, entries);

  // Zero empty row gaps and exact expected row count:
  // u0, compact-1, jev-1 (consolidated 42), 14 prose rows, u1, jev2-1 (consolidated 2), prose2-1
  assert.equal(normalized.length, 2 + 1 + 14 + 1 + 1 + 1);
  assert.deepEqual(ids(normalized), [
    "u0",
    "compact-1",
    "jev-1",
    ...expectedProseIds,
    "u1",
    "jev2-1",
    "prose2-1",
  ]);
  for (const row of normalized) {
    assert.ok(row && row.id, "must not contain empty/null row gaps");
  }

  // Consolidated entry renders as ONE collapsed muted <details> with combined counts.
  const makeJsx = () => ({
    jsx: (type, props, key) => ({ type, props: props ?? {}, key }),
    jsxs: (type, props, key) => ({ type, props: props ?? {}, key }),
  });
  let mdCalls = 0;
  const rendered = AssistantReplyBlocks({
    jsx: makeJsx(),
    text: normalized[2].message.text,
    messageId: normalized[2].id,
    locale: "en-GB",
    renderMarkdown: () => {
      mdCalls += 1;
      return { type: "ChatMarkdown", props: {} };
    },
  });
  assert.equal(mdCalls, 0);
  assert.equal(rendered.type, "details");
  assert.equal(rendered.props.open, undefined);
  assert.equal(rendered.props["data-t3-jev-dropped-count"], String(expectedCalls));
  assert.equal(rendered.props["data-t3-jev-dropped-entries"], "42");
  assert.equal(rendered.props.children[1].props.children.length, 42);

  // Second segment consolidated independently with 3 calls across 2 entries.
  const seg2 = normalized[normalized.length - 2];
  assert.equal(seg2.id, "jev2-1");
  assert.equal(seg2.__t3JevFoldedKey, "[jev dropped Read: a.js]\n[jev dropped 2 calls: Edit ×2]");

  // Idempotence / memoization: normalizing an already-folded array returns exact same reference.
  assert.equal(normalizeTimelineEntries(normalized), normalized);

  // Incremental append: pushing a 43rd marker-only message to the first segment (before u1)
  // or to the active second segment folds cleanly into 1 entry without duplication.
  const appended = [
    ...normalized,
    makeMsg({ id: "jev2-3", role: "assistant", createdAt: base + 24000, runId: "r2", text: "[jev dropped 4 calls: Grep ×4]" }),
  ];
  const refolded = normalizeTimelineEntries(appended);
  assert.equal(refolded.length, normalized.length);
  const seg2Updated = refolded[refolded.length - 2];
  assert.equal(seg2Updated.id, "jev2-1");
  assert.equal(
    seg2Updated.__t3JevFoldedKey,
    "[jev dropped Read: a.js]\n[jev dropped 2 calls: Edit ×2]\n[jev dropped 4 calls: Grep ×4]",
  );
  const seg2Rendered = AssistantReplyBlocks({
    jsx: makeJsx(),
    text: seg2Updated.message.text,
    messageId: seg2Updated.id,
    locale: "en-GB",
    renderMarkdown: () => ({ type: "ChatMarkdown", props: {} }),
  });
  assert.equal(seg2Rendered.props["data-t3-jev-dropped-count"], "7");
  assert.equal(seg2Rendered.props["data-t3-jev-dropped-entries"], "3");
});

test("collapseJevDroppedEntries ignores indented code and messages with attachments (mo-qthgpc)", () => {
  const entries = [
    makeMsg({ id: "a1", role: "assistant", createdAt: 1000, text: "[jev dropped Read: a]" }),
    makeMsg({ id: "a2", role: "assistant", createdAt: 2000, text: "    [jev dropped Read: indented]" }),
    makeMsg({
      id: "a3",
      role: "assistant",
      createdAt: 3000,
      text: "[jev dropped Read: with-attachment]",
      extra: { message: { id: "a3", role: "assistant", text: "[jev dropped Read: with-attachment]", attachments: [{ id: "att-1" }] } },
    }),
  ];
  const collapsed = collapseJevDroppedEntries(entries);
  assert.equal(collapsed, entries);
});

test("collapseJevDroppedEntries does not fold streaming assistant messages on incremental updates (mo-qthgpc)", () => {
  const base = Date.parse("2026-12-31T09:00:00.000Z");
  const u1 = makeMsg({ id: "u1", role: "user", createdAt: base, runId: "r1", text: "Go" });
  const a1 = makeMsg({ id: "a1", role: "assistant", createdAt: base + 1000, runId: "r1", text: "[jev dropped Read: a]" });
  const a2StreamingMarker = makeMsg({
    id: "a2",
    role: "assistant",
    createdAt: base + 2000,
    runId: "r1",
    text: "[jev dropped Read: b]",
    extra: {
      message: {
        id: "a2",
        role: "assistant",
        text: "[jev dropped Read: b]",
        createdAt: base + 2000,
        runId: "r1",
        streaming: true,
      },
    },
  });

  // Step 1: Streaming message currently containing only a marker stays separate (not folded).
  const step1 = normalizeTimelineEntries([u1, a1, a2StreamingMarker]);
  assert.deepEqual(ids(step1), ["u1", "a1", "a2"]);
  assert.equal(step1[1].message.text, "[jev dropped Read: a]");
  assert.equal(step1[2].message.streaming, true);

  // Step 2: Incremental update appends prose to the still-streaming message; prose remains visible.
  const a2StreamingProse = {
    ...a2StreamingMarker,
    message: {
      ...a2StreamingMarker.message,
      text: "[jev dropped Read: b]\nHere is the live prose reply.",
    },
  };
  const step2 = normalizeTimelineEntries([...step1.slice(0, 2), a2StreamingProse]);
  assert.deepEqual(ids(step2), ["u1", "a1", "a2"]);
  assert.equal(step2[2].message.text, "[jev dropped Read: b]\nHere is the live prose reply.");

  // Step 3: Once a marker-only message finishes streaming (streaming: false), it folds cleanly.
  const a3CompletedMarker = makeMsg({
    id: "a3",
    role: "assistant",
    createdAt: base + 3000,
    runId: "r1",
    text: "[jev dropped Read: c]",
    extra: {
      message: {
        id: "a3",
        role: "assistant",
        text: "[jev dropped Read: c]",
        createdAt: base + 3000,
        runId: "r1",
        streaming: false,
      },
    },
  });
  const step3 = normalizeTimelineEntries([...step2, a3CompletedMarker]);
  assert.deepEqual(ids(step3), ["u1", "a1", "a2"]);
  assert.equal(step3[1].message.text, "[jev dropped Read: a]\n[jev dropped Read: c]");
  assert.equal(step3[1].__t3JevFoldedKey, "[jev dropped Read: a]\n[jev dropped Read: c]");
});
