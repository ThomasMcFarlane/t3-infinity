import assert from "node:assert/strict";
import test from "node:test";

import {
  deduplicateProviderErrorEntries,
  extractProviderErrorReason,
  isGenericProviderErrorMessage,
  parseTurnFailedNotice,
} from "../src/provider-error-dedup.mjs";
import { normalizeTimelineEntries } from "../src/timeline-order.mjs";

const SAMPLE_REASON =
  "ECONNREFUSED Cannot connect to API: connect ECONNREFUSED 127.0.0.1:40429 (Turn execution failed).";
const SAMPLE_NOTICE =
  `[Turn failed: ${SAMPLE_REASON} This reply was not completed — resolve the cause above, then resend.]`;

test("isGenericProviderErrorMessage recognises generic fallbacks only", () => {
  assert.equal(isGenericProviderErrorMessage(""), true);
  assert.equal(isGenericProviderErrorMessage("Provider turn failed."), true);
  assert.equal(isGenericProviderErrorMessage("  provider turn failed  "), true);
  assert.equal(isGenericProviderErrorMessage("Turn execution failed."), true);
  assert.equal(isGenericProviderErrorMessage("Unknown error."), true);
  assert.equal(isGenericProviderErrorMessage("Provider turn failed. (ECONNREFUSED)"), true);
  assert.equal(isGenericProviderErrorMessage("Provider turn failed. (HTTP_502)"), true);
  assert.equal(isGenericProviderErrorMessage(SAMPLE_REASON), false);
  assert.equal(isGenericProviderErrorMessage("HTTP 502 Bad Gateway"), false);
});

test("parseTurnFailedNotice extracts reason and strips boilerplate", () => {
  const parsed = parseTurnFailedNotice(SAMPLE_NOTICE);
  assert.deepEqual(parsed, {
    reason: SAMPLE_REASON,
    rawText: SAMPLE_NOTICE,
  });
});

test("parseTurnFailedNotice preserves messages with prose before or after notice", () => {
  assert.equal(
    parseTurnFailedNotice(`Here is what I found so far.\n\n${SAMPLE_NOTICE}`),
    null,
  );
  assert.equal(
    parseTurnFailedNotice(`${SAMPLE_NOTICE}\nAdditional assistant explanation.`),
    null,
  );
  assert.equal(
    parseTurnFailedNotice("[Turn failed: error] trailing note [ref]"),
    null,
  );
  // Nested brackets inside the error message itself are still handled cleanly.
  const nested = "[Turn failed: [HTTP 502] Upstream error. This reply was not completed — retry.]";
  assert.equal(parseTurnFailedNotice(nested)?.reason, "[HTTP 502] Upstream error.");
});

test("extractProviderErrorReason prefers non-generic detail fields over fallback", () => {
  assert.equal(
    extractProviderErrorReason({
      type: "error",
      status: "failed",
      failure: { class: "provider_error", message: "Provider turn failed.", detail: SAMPLE_REASON },
    }),
    SAMPLE_REASON,
  );
  assert.equal(
    extractProviderErrorReason({
      type: "error",
      status: "failed",
      failure: { class: "transport_error", message: "Provider turn failed.", cause: { message: "Socket hang up" } },
    }),
    "Socket hang up",
  );
  assert.equal(
    extractProviderErrorReason(
      {
        type: "error",
        status: "failed",
        failure: { class: "provider_error", message: "Provider turn failed.", code: null },
      },
      { detail: "API key expired" },
    ),
    "API key expired",
  );
  assert.equal(
    extractProviderErrorReason({
      type: "error",
      status: "failed",
      failure: { class: "provider_error", message: "Provider turn failed.", code: "ECONNREFUSED" },
    }),
    "Provider turn failed. (ECONNREFUSED)",
  );
  assert.equal(
    extractProviderErrorReason({
      type: "error",
      status: "failed",
      failure: { class: "provider_error", message: "Provider turn failed.", code: null },
    }),
    "Provider turn failed.",
  );
});

test("deduplicates paired [Turn failed] message and generic Desktop event Provider error", () => {
  const entries = [
    {
      id: "m-fail",
      kind: "message",
      createdAt: "2026-12-31T10:00:00.000Z",
      message: { id: "m-fail", role: "assistant", text: SAMPLE_NOTICE, runId: "r1" },
    },
    {
      id: "e-fail",
      kind: "event",
      createdAt: "2026-12-31T10:00:01.000Z",
      projectedItem: {
        item: {
          id: "e-fail",
          type: "error",
          status: "failed",
          runId: "r1",
          failure: { class: "provider_error", message: "Provider turn failed.", code: null },
        },
      },
    },
  ];

  const out = deduplicateProviderErrorEntries(entries);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "e-fail");
  assert.equal(out[0].projectedItem.item.failure.message, SAMPLE_REASON);

  // Also works end-to-end through normalizeTimelineEntries.
  const normalized = normalizeTimelineEntries(entries);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].projectedItem.item.failure.message, SAMPLE_REASON);
});

test("deduplicates paired [Turn failed] message and generic Desktop work Provider error", () => {
  const entries = [
    {
      id: "w-fail",
      kind: "work",
      createdAt: "2026-12-31T10:00:00.000Z",
      entry: {
        id: "w-fail",
        runId: "r2",
        itemType: "error",
        tone: "error",
        label: "Provider error",
        detail: "Provider turn failed.",
        structuredPayload: {
          type: "error",
          status: "failed",
          runId: "r2",
          failure: { class: "transport_error", message: "Provider turn failed.", code: null },
        },
      },
    },
    {
      id: "m-fail",
      kind: "message",
      createdAt: "2026-12-31T10:00:01.000Z",
      message: { id: "m-fail", role: "assistant", text: SAMPLE_NOTICE, runId: "r2" },
    },
  ];

  const out = deduplicateProviderErrorEntries(entries);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "w-fail");
  assert.equal(out[0].entry.detail, SAMPLE_REASON);
  assert.equal(out[0].entry.structuredPayload.failure.message, SAMPLE_REASON);
});

test("enriches standalone Provider error card when detail field holds real reason", () => {
  const entries = [
    {
      id: "e-only",
      kind: "event",
      createdAt: "2026-12-31T10:00:00.000Z",
      projectedItem: {
        item: {
          id: "e-only",
          type: "error",
          status: "failed",
          runId: "r3",
          failure: {
            class: "provider_error",
            message: "Provider turn failed.",
            detail: "Upstream timeout after 30s",
            code: null,
          },
        },
      },
    },
  ];

  const out = deduplicateProviderErrorEntries(entries);
  assert.equal(out.length, 1);
  assert.equal(out[0].projectedItem.item.failure.message, "Upstream timeout after 30s");
});

test("preserves user-authored messages, attachments, and non-empty assistant replies", () => {
  const userMsg = {
    id: "u1",
    kind: "message",
    message: { id: "u1", role: "user", text: SAMPLE_NOTICE, runId: "r1" },
  };
  const webMsg = {
    id: "w1",
    kind: "message",
    message: { id: "w1", role: "assistant", creationSource: "web", text: SAMPLE_NOTICE, runId: "r1" },
  };
  const createdByUser = {
    id: "cu1",
    kind: "message",
    message: { id: "cu1", role: "assistant", createdBy: "user", text: SAMPLE_NOTICE, runId: "r1" },
  };
  const withAttachment = {
    id: "att1",
    kind: "message",
    message: {
      id: "att1",
      role: "assistant",
      text: SAMPLE_NOTICE,
      attachments: [{ id: "file-1", name: "log.txt" }],
      runId: "r1",
    },
  };
  const withProse = {
    id: "prose1",
    kind: "message",
    message: {
      id: "prose1",
      role: "assistant",
      text: `Partial reply before crash.\n${SAMPLE_NOTICE}`,
      runId: "r1",
    },
  };
  const errCard = {
    id: "e1",
    kind: "event",
    projectedItem: {
      item: {
        id: "e1",
        type: "error",
        status: "failed",
        runId: "r1",
        failure: { class: "provider_error", message: "Provider turn failed.", code: null },
      },
    },
  };

  for (const protectedEntry of [userMsg, webMsg, createdByUser, withAttachment, withProse]) {
    const entries = [protectedEntry, errCard];
    const out = deduplicateProviderErrorEntries(entries);
    assert.equal(out, entries, `expected exact same array reference for ${protectedEntry.id}`);
  }
});

test("keeps standalone [Turn failed] notice and respects runId boundaries", () => {
  const standalone = [
    {
      id: "m-solo",
      kind: "message",
      message: { id: "m-solo", role: "assistant", text: SAMPLE_NOTICE, runId: "r1" },
    },
  ];
  assert.equal(deduplicateProviderErrorEntries(standalone), standalone);

  const differentRuns = [
    {
      id: "m-r1",
      kind: "message",
      message: { id: "m-r1", role: "assistant", text: SAMPLE_NOTICE, runId: "r1" },
    },
    {
      id: "e-r2",
      kind: "event",
      projectedItem: {
        item: {
          id: "e-r2",
          type: "error",
          status: "failed",
          runId: "r2",
          failure: { class: "provider_error", message: "Provider turn failed.", code: null },
        },
      },
    },
  ];
  assert.equal(deduplicateProviderErrorEntries(differentRuns), differentRuns);
});

test("returns exact same array reference when nothing changes", () => {
  const clean = [
    {
      id: "u1",
      kind: "message",
      message: { id: "u1", role: "user", text: "Hello", runId: "r1" },
    },
    {
      id: "a1",
      kind: "message",
      message: { id: "a1", role: "assistant", text: "Hi there!", runId: "r1" },
    },
  ];
  assert.equal(deduplicateProviderErrorEntries(clean), clean);
});

test("B1: promotes reason onto projectedItem.item and toolData on upstream-shaped Desktop/Web work entry", () => {
  const original = {
    id: "w-upstream",
    kind: "work",
    createdAt: "2026-12-31T10:00:00.000Z",
    projectedItem: {
      item: {
        id: "w-upstream-item",
        type: "error",
        status: "failed",
        runId: "r-b1",
        detail: "Provider turn failed.",
        failure: {
          class: "transport_error",
          message: "Provider turn failed.",
          code: "ECONNREFUSED",
        },
      },
    },
    toolData: {
      detail: "Provider turn failed.",
      failure: {
        message: "Provider turn failed.",
        code: "ECONNREFUSED",
      },
    },
    entry: {
      id: "w-upstream-entry",
      runId: "r-b1",
      itemType: "error",
      tone: "error",
      label: "Provider error",
      detail: "Provider turn failed.",
      structuredPayload: {
        id: "w-upstream-payload",
        type: "error",
        status: "failed",
        runId: "r-b1",
        failure: {
          class: "transport_error",
          message: "Provider turn failed.",
          code: "ECONNREFUSED",
        },
      },
    },
  };
  const notice = {
    id: "m-b1",
    kind: "message",
    createdAt: "2026-12-31T10:00:01.000Z",
    message: { id: "m-b1", role: "assistant", text: SAMPLE_NOTICE, runId: "r-b1" },
  };

  const out = deduplicateProviderErrorEntries([original, notice]);
  assert.equal(out.length, 1);
  assert.equal(out[0].projectedItem.item.failure.message, SAMPLE_REASON);
  assert.equal(out[0].projectedItem.item.detail, SAMPLE_REASON);
  assert.equal(out[0].toolData.detail, SAMPLE_REASON);
  assert.equal(out[0].toolData.failure.message, SAMPLE_REASON);
  assert.equal(out[0].entry.detail, SAMPLE_REASON);
  assert.equal(out[0].entry.structuredPayload.failure.message, SAMPLE_REASON);
  // Original fixture remains untouched (immutable update).
  assert.equal(original.projectedItem.item.failure.message, "Provider turn failed.");
  assert.equal(original.toolData.failure.message, "Provider turn failed.");
  assert.equal(original.entry.detail, "Provider turn failed.");
});

test("B2: generic failure message with error code still receives promoted reason from notice", () => {
  const entries = [
    {
      id: "e-b2",
      kind: "event",
      createdAt: "2026-12-31T10:00:00.000Z",
      projectedItem: {
        item: {
          id: "e-b2-item",
          type: "error",
          status: "failed",
          runId: "r-b2",
          failure: {
            class: "transport_error",
            message: "Provider turn failed.",
            code: "ECONNREFUSED",
          },
        },
      },
    },
    {
      id: "m-b2",
      kind: "message",
      createdAt: "2026-12-31T10:00:01.000Z",
      message: { id: "m-b2", role: "assistant", text: SAMPLE_NOTICE, runId: "r-b2" },
    },
  ];

  const out = deduplicateProviderErrorEntries(entries);
  assert.equal(out.length, 1);
  assert.equal(out[0].projectedItem.item.failure.message, SAMPLE_REASON);
  assert.equal(out[0].projectedItem.item.failure.code, "ECONNREFUSED");
});

test("B3: handles 40,000 spaces and 40,000 dots without quadratic backtracking (< 50ms)", () => {
  const manySpaces = `[Turn failed: error${" ".repeat(40000)}This reply was not completed.]`;
  const manyDots = `Request failed${".".repeat(40000)}`;

  const start = performance.now();
  const parsed = parseTurnFailedNotice(manySpaces);
  assert.equal(parsed?.reason, "error");

  const entries = [
    {
      id: "e-b3",
      kind: "event",
      projectedItem: {
        item: {
          id: "e-b3-item",
          type: "error",
          status: "failed",
          runId: "r-b3",
          failure: { class: "provider_error", message: manyDots, code: null },
        },
      },
    },
    {
      id: "m-b3",
      kind: "message",
      message: { id: "m-b3", role: "assistant", text: `[Turn failed: ${manyDots}]`, runId: "r-b3" },
    },
  ];
  const out = deduplicateProviderErrorEntries(entries);
  const elapsedMs = performance.now() - start;

  assert.equal(out.length, 1);
  assert.ok(elapsedMs < 50, `expected < 50ms, got ${elapsedMs.toFixed(2)}ms`);
});

test("S1: promotes strictly more specific notice text over shorter matching card message", () => {
  const specificReason = "Request failed: 529 overloaded, request id abc";
  const entries = [
    {
      id: "e-s1",
      kind: "event",
      projectedItem: {
        item: {
          id: "e-s1-item",
          type: "error",
          status: "failed",
          runId: "r-s1",
          failure: { class: "provider_error", message: "Request failed", code: null },
        },
      },
    },
    {
      id: "m-s1",
      kind: "message",
      message: {
        id: "m-s1",
        role: "assistant",
        text: `[Turn failed: ${specificReason}. This reply was not completed.]`,
        runId: "r-s1",
      },
    },
  ];

  const out = deduplicateProviderErrorEntries(entries);
  assert.equal(out.length, 1);
  assert.equal(out[0].projectedItem.item.failure.message, specificReason + ".");
});

test("S2: re-applies cached promoted reason when upstream rebuilds error entry after notice removal", () => {
  const firstPass = deduplicateProviderErrorEntries([
    {
      id: "e-s2",
      kind: "event",
      projectedItem: {
        item: {
          id: "e-s2-cached-item",
          type: "error",
          status: "failed",
          runId: "r-s2",
          failure: { class: "provider_error", message: "Provider turn failed.", code: null },
        },
      },
    },
    {
      id: "m-s2",
      kind: "message",
      message: { id: "m-s2", role: "assistant", text: SAMPLE_NOTICE, runId: "r-s2" },
    },
  ]);
  assert.equal(firstPass.length, 1);
  assert.equal(firstPass[0].projectedItem.item.failure.message, SAMPLE_REASON);

  // Incremental rebuild without the notice message.
  const rebuilt = [
    {
      id: "e-s2",
      kind: "event",
      projectedItem: {
        item: {
          id: "e-s2-cached-item",
          type: "error",
          status: "failed",
          runId: "r-s2",
          failure: { class: "provider_error", message: "Provider turn failed.", code: null },
        },
      },
    },
  ];
  const secondPass = deduplicateProviderErrorEntries(rebuilt);
  assert.equal(secondPass.length, 1);
  assert.equal(secondPass[0].projectedItem.item.failure.message, SAMPLE_REASON);
});

test("N2: work entry falls back to projectedItem.item.runId when isolating run boundaries", () => {
  const entries = [
    {
      id: "w-run-a",
      kind: "work",
      projectedItem: {
        item: {
          id: "w-run-a-item",
          type: "error",
          status: "failed",
          runId: "run-a",
          failure: {
            class: "provider_error",
            message: "Provider turn failed.",
            code: null,
          },
        },
      },
      entry: {
        id: "w-run-a-entry",
        itemType: "error",
        tone: "error",
        label: "Provider error",
        detail: "Provider turn failed.",
      },
    },
    {
      id: "m-run-b",
      kind: "message",
      message: { id: "m-run-b", role: "assistant", text: SAMPLE_NOTICE, runId: "run-b" },
    },
  ];

  const out = deduplicateProviderErrorEntries(entries);
  assert.equal(out, entries);
});
