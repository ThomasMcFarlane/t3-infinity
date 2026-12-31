import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { deduplicateProviderErrorEntries } from "../../src/provider-error-dedup.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(join(repo, path), "utf8");

const SAMPLE_REASON =
  "ECONNREFUSED Cannot connect to API: connect ECONNREFUSED 127.0.0.1:40429 (Turn execution failed).";
const SAMPLE_NOTICE =
  `[Turn failed: ${SAMPLE_REASON} This reply was not completed — resolve the cause above, then resend.]`;

test("mo-pxqtmd: Android activity-group dedup promotes reason and drops duplicate notice", () => {
  const entries = [
    {
      type: "message",
      id: "m-fail",
      runId: "r1",
      message: { id: "m-fail", role: "assistant", text: SAMPLE_NOTICE, runId: "r1" },
    },
    {
      type: "activity-group",
      id: "ag-fail",
      runId: "r1",
      activities: [
        {
          id: "act-err",
          runId: "r1",
          summary: "Provider error",
          projectedItem: {
            item: {
              id: "err-1",
              type: "error",
              status: "failed",
              runId: "r1",
              failure: {
                class: "provider_error",
                message: "Provider turn failed.",
                code: null,
              },
            },
          },
          workEntry: {
            id: "err-1",
            label: "Provider error",
            detail: "Provider turn failed.",
          },
        },
      ],
    },
  ];

  const out = deduplicateProviderErrorEntries(entries);
  assert.equal(out.length, 1);
  assert.equal(out[0].type, "activity-group");
  assert.equal(out[0].activities[0].projectedItem.item.failure.message, SAMPLE_REASON);
  assert.equal(out[0].activities[0].workEntry.detail, SAMPLE_REASON);
});

test("mo-pxqtmd: Android activity-group deduplicates matching non-generic notice", () => {
  const entries = [
    {
      type: "message",
      id: "m-dup",
      runId: "r1",
      message: { id: "m-dup", role: "assistant", text: SAMPLE_NOTICE, runId: "r1" },
    },
    {
      type: "activity-group",
      id: "ag-dup",
      runId: "r1",
      activities: [
        {
          id: "act-err",
          runId: "r1",
          summary: "Provider error",
          projectedItem: {
            item: {
              id: "err-1",
              type: "error",
              status: "failed",
              runId: "r1",
              failure: {
                class: "transport_error",
                message: "ECONNREFUSED Cannot connect to API: connect ECONNREFUSED 127.0.0.1:40429",
                code: "ECONNREFUSED",
              },
            },
          },
          workEntry: {
            id: "err-1",
            label: "Provider error",
            detail: "ECONNREFUSED Cannot connect to API: connect ECONNREFUSED 127.0.0.1:40429",
          },
        },
      ],
    },
  ];

  const out = deduplicateProviderErrorEntries(entries);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "ag-dup");
});

test("mo-pxqtmd: Android shared module, patch files, and selector wiring are registered", () => {
  const shared = JSON.parse(read("mobile/shared.json"));
  assert.ok(
    shared.shared.some(
      (entry) =>
        entry.from === "src/provider-error-dedup.mjs" &&
        entry.to === "apps/mobile/src/features/infinity/provider-error-dedup.mjs",
    ),
  );

  const selectApk = read("mobile/scripts/select-apk.sh");
  assert.match(selectApk, /src\/provider-error-dedup\.mjs/);

  const buildAssets = read("src/build-assets.py");
  assert.match(buildAssets, /"provider-error-dedup"/);

  const patch17 = read("mobile/patches/17-provider-error-reason.patch");
  assert.match(patch17, /resolveProviderErrorDetail/);

  const patch18 = read("mobile/patches/18-provider-error-dedup.patch");
  assert.match(patch18, /deduplicateProviderErrorEntries/);
  assert.match(patch18, /row\.workEntry\.detail\?\.trim\(\)\s*\|\|\s*failureItem\.failure\.message/);
  assert.match(patch18, /min-w-0 shrink/);
});

test("mo-pxqtmd S3: updates activity.detail and wraps getCopyText to return promoted reason", () => {
  const entries = [
    {
      type: "message",
      id: "m-s3",
      runId: "r-s3",
      message: { id: "m-s3", role: "assistant", text: SAMPLE_NOTICE, runId: "r-s3" },
    },
    {
      type: "activity-group",
      id: "ag-s3",
      runId: "r-s3",
      activities: [
        {
          id: "act-s3",
          runId: "r-s3",
          summary: "Provider error",
          detail: "Provider turn failed.",
          getCopyText() {
            return "Provider error: Provider turn failed.";
          },
          projectedItem: {
            item: {
              id: "err-s3",
              type: "error",
              status: "failed",
              runId: "r-s3",
              failure: {
                class: "provider_error",
                message: "Provider turn failed.",
                code: "ECONNREFUSED",
              },
            },
          },
          workEntry: {
            id: "err-s3",
            label: "Provider error",
            detail: "Provider turn failed.",
            getCopyText() {
              return "Provider turn failed.";
            },
          },
        },
      ],
    },
  ];

  const out = deduplicateProviderErrorEntries(entries);
  assert.equal(out.length, 1);
  const act = out[0].activities[0];
  assert.equal(act.detail, SAMPLE_REASON);
  assert.equal(act.projectedItem.item.failure.message, SAMPLE_REASON);
  assert.equal(act.workEntry.detail, SAMPLE_REASON);
  assert.equal(act.getCopyText(), `Provider error: ${SAMPLE_REASON}`);
  assert.equal(act.workEntry.getCopyText(), SAMPLE_REASON);
});

test("mo-pxqtmd S4: multi-error activity group promotes the error adjacent to the notice", () => {
  const entries = [
    {
      type: "activity-group",
      id: "ag-s4",
      runId: "r-s4",
      activities: [
        {
          id: "act-s4-first",
          runId: "r-s4",
          summary: "Provider error",
          projectedItem: {
            item: {
              id: "err-s4-first",
              type: "error",
              status: "failed",
              runId: "r-s4",
              failure: {
                class: "provider_error",
                message: "First unrelated error.",
                code: null,
              },
            },
          },
          workEntry: {
            id: "err-s4-first",
            label: "Provider error",
            detail: "First unrelated error.",
          },
        },
        {
          id: "act-s4-last",
          runId: "r-s4",
          summary: "Provider error",
          projectedItem: {
            item: {
              id: "err-s4-last",
              type: "error",
              status: "failed",
              runId: "r-s4",
              failure: {
                class: "provider_error",
                message: "Provider turn failed.",
                code: null,
              },
            },
          },
          workEntry: {
            id: "err-s4-last",
            label: "Provider error",
            detail: "Provider turn failed.",
          },
        },
      ],
    },
    {
      type: "message",
      id: "m-s4",
      runId: "r-s4",
      message: { id: "m-s4", role: "assistant", text: SAMPLE_NOTICE, runId: "r-s4" },
    },
  ];

  const out = deduplicateProviderErrorEntries(entries);
  assert.equal(out.length, 1);
  assert.equal(
    out[0].activities[0].projectedItem.item.failure.message,
    "First unrelated error.",
  );
  assert.equal(
    out[0].activities[1].projectedItem.item.failure.message,
    SAMPLE_REASON,
  );
  assert.equal(out[0].activities[1].workEntry.detail, SAMPLE_REASON);
  assert.equal(out[0].activities[1].detail, SAMPLE_REASON);
});

test("mo-pxqtmd Android B2: generic detail with trailing error code is promoted (notice before and after)", () => {
  const makeEntries = (noticePosition) => {
    const notice = {
      type: "message",
      id: `m-b2-${noticePosition}`,
      runId: "r-b2",
      message: { id: `m-b2-${noticePosition}`, role: "assistant", text: SAMPLE_NOTICE, runId: "r-b2" },
    };
    const card = {
      type: "activity-group",
      id: `ag-b2-${noticePosition}`,
      runId: "r-b2",
      activities: [
        {
          id: `act-b2-${noticePosition}`,
          runId: "r-b2",
          summary: "Provider error",
          detail: "Provider turn failed. (ECONNREFUSED)",
          getCopyText() {
            return "Provider error: Provider turn failed. (ECONNREFUSED)";
          },
          projectedItem: {
            item: {
              id: `err-b2-${noticePosition}`,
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
          workEntry: {
            id: `err-b2-${noticePosition}`,
            label: "Provider error",
            detail: "Provider turn failed. (ECONNREFUSED)",
            getCopyText() {
              return "Provider turn failed. (ECONNREFUSED)";
            },
          },
        },
      ],
    };
    return noticePosition === "before" ? [notice, card] : [card, notice];
  };

  for (const position of ["before", "after"]) {
    const out = deduplicateProviderErrorEntries(makeEntries(position));
    assert.equal(out.length, 1, `expected 1 entry for notice ${position}`);
    assert.equal(out[0].type, "activity-group");
    const act = out[0].activities[0];
    assert.equal(act.detail, SAMPLE_REASON);
    assert.equal(act.projectedItem.item.failure.message, SAMPLE_REASON);
    assert.equal(act.projectedItem.item.failure.code, "ECONNREFUSED");
    assert.equal(act.workEntry.detail, SAMPLE_REASON);
    assert.equal(act.getCopyText(), `Provider error: ${SAMPLE_REASON}`);
    assert.equal(act.workEntry.getCopyText(), SAMPLE_REASON);
  }
});

test("mo-pxqtmd N1: wrapGetCopyText does not expand $& or $$ replacement patterns", () => {
  const dollarReason = "Upstream failed with token $& and cost $$100";
  const entries = [
    {
      type: "message",
      id: "m-n1",
      runId: "r-n1",
      message: {
        id: "m-n1",
        role: "assistant",
        text: `[Turn failed: ${dollarReason}. This reply was not completed.]`,
        runId: "r-n1",
      },
    },
    {
      type: "activity-group",
      id: "ag-n1",
      runId: "r-n1",
      activities: [
        {
          id: "act-n1",
          runId: "r-n1",
          summary: "Provider error",
          detail: "Provider turn failed.",
          getCopyText() {
            return "Provider error: Provider turn failed.";
          },
          projectedItem: {
            item: {
              id: "err-n1",
              type: "error",
              status: "failed",
              runId: "r-n1",
              failure: {
                class: "provider_error",
                message: "Provider turn failed.",
                code: null,
              },
            },
          },
          workEntry: {
            id: "err-n1",
            label: "Provider error",
            detail: "Provider turn failed.",
            getCopyText() {
              return "Provider turn failed.";
            },
          },
        },
      ],
    },
  ];

  const out = deduplicateProviderErrorEntries(entries);
  assert.equal(out.length, 1);
  const act = out[0].activities[0];
  assert.equal(act.getCopyText(), `Provider error: ${dollarReason}.`);
  assert.equal(act.workEntry.getCopyText(), `${dollarReason}.`);
});
