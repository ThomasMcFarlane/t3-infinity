import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isPendingAdrSignOff, normalizeAdrSummary } from "../src/momento-api-client.mjs";
import { buildAdrAttentionItems } from "../src/native-bottom-pill.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

test("mo-xbvq52: isPendingAdrSignOff keeps genuinely pending ADRs and excludes finished/implemented/verified ones", () => {
  // Pending statuses remain visible
  assert.equal(isPendingAdrSignOff({ id: "a1", status: "proposed" }), true);
  assert.equal(isPendingAdrSignOff({ id: "a2", status: "draft" }), true);
  assert.equal(isPendingAdrSignOff({ id: "a3", status: "pending" }), true);
  assert.equal(isPendingAdrSignOff({ id: "a4", status: "under_review" }), true);
  assert.equal(isPendingAdrSignOff({ id: "a5", status: "open" }), true);
  assert.equal(
    isPendingAdrSignOff({ id: "a6", status: "proposed", implementation_status: "in_progress", implementation_progress: 50 }),
    true,
  );
  assert.equal(
    isPendingAdrSignOff({ id: "a7", status: "proposed", implementation_status: "not_started", implementation_progress: 0 }),
    true,
  );
  assert.equal(
    isPendingAdrSignOff({ id: "a8", status: "proposed", implementation_status: "partial", implementation_progress: 75 }),
    true,
  );

  // Finished / terminal statuses excluded
  for (const status of ["accepted", "approved", "implemented", "verified", "done", "closed", "superseded", "deprecated", "rejected", "changes_requested"]) {
    assert.equal(isPendingAdrSignOff({ id: `s-${status}`, status }), false, `status=${status} must be excluded`);
  }

  // Implementation statuses excluded even if status is still "proposed"
  for (const impl of ["implemented", "verified", "done", "completed", "complete", "closed"]) {
    assert.equal(
      isPendingAdrSignOff({ id: `i-${impl}`, status: "proposed", implementation_status: impl }),
      false,
      `implementation_status=${impl} must be excluded`,
    );
  }

  // 100% progress excluded
  assert.equal(isPendingAdrSignOff({ id: "p100", status: "proposed", implementation_progress: 100 }), false);
  assert.equal(isPendingAdrSignOff({ id: "prog100", status: "proposed", progress: 100 }), false);

  // Boolean flags & timestamps excluded
  assert.equal(isPendingAdrSignOff({ id: "f1", status: "proposed", implemented: true }), false);
  assert.equal(isPendingAdrSignOff({ id: "f2", status: "proposed", verified: true }), false);
  assert.equal(isPendingAdrSignOff({ id: "f3", status: "proposed", closed_at: "2026-12-01T00:00:00Z" }), false);
  assert.equal(isPendingAdrSignOff({ id: "f4", status: "proposed", approved_at: "2026-12-01T00:00:00Z" }), false);
  assert.equal(isPendingAdrSignOff({ id: "f5", status: "proposed", signed_off_at: "2026-12-01T00:00:00Z" }), false);
  assert.equal(isPendingAdrSignOff({ id: "f6", status: "proposed", superseded_by: "moadr-new" }), false);
  assert.equal(isPendingAdrSignOff({ id: "f7", status: "proposed", decision: "approved" }), false);
  assert.equal(isPendingAdrSignOff({ id: "f8", status: "proposed", decision: "accepted" }), false);

  // Proposed ADRs with hyphenated/percent words in titles MUST stay visible (structured fields govern)
  assert.equal(isPendingAdrSignOff({ id: "t1", status: "proposed", title: "Auth gateway must fail-closed" }), true);
  assert.equal(isPendingAdrSignOff({ id: "t2", status: "proposed", title: "Commands run only when pre-approved" }), true);
  assert.equal(isPendingAdrSignOff({ id: "t3", status: "proposed", title: "Images must be digest-verified" }), true);
  assert.equal(isPendingAdrSignOff({ id: "t4", status: "proposed", title: "Sampling rate (100%)" }), true);

  // Non-objects rejected
  assert.equal(isPendingAdrSignOff(null), false);
  assert.equal(isPendingAdrSignOff(undefined), false);
  assert.equal(isPendingAdrSignOff("adr"), false);
  assert.equal(isPendingAdrSignOff([]), false);
});

test("mo-xbvq52: normalizeAdrSummary preserves optional completion metadata used by isPendingAdrSignOff", () => {
  const normalized = normalizeAdrSummary({
    id: "moadr-done-1",
    project: "DynacomSolutions/t3-infinity",
    title: "Done ADR",
    status: "proposed",
    implemented: true,
    verified: true,
    decision: "Accepted",
    closed_at: "2026-12-20T00:00:00Z",
    approved_at: "2026-12-19T00:00:00Z",
    signed_off_at: "2026-12-19T01:00:00Z",
  });
  assert.equal(normalized.implemented, true);
  assert.equal(normalized.verified, true);
  assert.equal(normalized.decision, "accepted");
  assert.equal(normalized.closed_at, "2026-12-20T00:00:00Z");
  assert.equal(normalized.approved_at, "2026-12-19T00:00:00Z");
  assert.equal(normalized.signed_off_at, "2026-12-19T01:00:00Z");
  assert.equal(isPendingAdrSignOff(normalized), false);
});

test("mo-xbvq52: buildAdrAttentionItems excludes finished, implemented, and 100%-complete ADRs", () => {
  const items = buildAdrAttentionItems([
    { id: "adr-open", status: "proposed", project: "DynacomSolutions/t3-infinity", thread_id: "t1", title: "Open ADR" },
    { id: "adr-impl", status: "proposed", implementation_status: "implemented", project: "DynacomSolutions/t3-infinity", thread_id: "t1", title: "Impl ADR" },
    { id: "adr-ver", status: "proposed", implementation_status: "verified", project: "DynacomSolutions/t3-infinity", thread_id: "t1", title: "Ver ADR" },
    { id: "adr-100", status: "proposed", implementation_progress: 100, project: "DynacomSolutions/t3-infinity", thread_id: "t1", title: "100% ADR" },
    { id: "adr-acc", status: "accepted", project: "DynacomSolutions/t3-infinity", thread_id: "t1", title: "Accepted ADR" },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].itemId, "adr-open");
});

test("mo-xbvq52: Desktop/Web ADR list pop-up matches Ready for Test & Question list structure with no bottom border or chip clutter", () => {
  const pillSrc = readFileSync(path.join(repoRoot, "src", "native-bottom-pill.mjs"), "utf8");
  const css = readFileSync(path.join(repoRoot, "src", "native-bottom-pill.css"), "utf8");

  assert.doesNotMatch(pillSrc, /className:\s*"ast-list mo-adr-list"/);
  assert.doesNotMatch(pillSrc, /className:\s*`ast-row mo-adr-row/);
  assert.doesNotMatch(css, /\.t3-native-bottom-pill\s+\.mo-adr-row\s*\{/);
  assert.doesNotMatch(css, /\.t3-native-bottom-pill\s+\.mo-adr-list\s*\{/);

  const adrListStart = pillSrc.indexOf('"data-t3-pill-adr-list": "true"');
  assert.ok(adrListStart !== -1, "Expected data-t3-pill-adr-list");
  const adrListBlock = pillSrc.slice(Math.max(0, adrListStart - 100), adrListStart + 1800);
  assert.match(adrListBlock, /className:\s*"ast-list"/);
  assert.match(adrListBlock, /className:\s*`ast-row\$\{isUnread \? " is-unread" : " is-read"\}`/);
  assert.match(adrListBlock, /renderUnreadDotSlot\(jsx, isUnread, "adr", "seen-dot"\)/);
  assert.match(adrListBlock, /renderMetaProjectLine\(jsx,/);
  assert.doesNotMatch(adrListBlock, /mo-adr-chip/);
});

test("mo-xbvq52: Mobile ADR pop-up uses shared isPendingAdrSignOff filter and matches RFT/Question row chrome", () => {
  const infPill = readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/InfinityPill.tsx"),
    "utf8",
  );
  const useMomento = readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/useMomento.ts"),
    "utf8",
  );
  const rowAttention = readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/rowAttention.ts"),
    "utf8",
  );

  assert.match(infPill, /if \(!isPendingAdrSignOff\(adr\)\) continue;/);
  assert.match(useMomento, /rawAdrs\.filter\(isPendingAdrSignOff\)/);
  assert.match(rowAttention, /const checkPendingAdr = deps\.isPendingAdrSignOff/);
  assert.match(useMomento, /isPendingAdrSignOff,/);
  assert.doesNotMatch(infPill, /Array\.isArray\(adr\.conflicts_with\) && adr\.conflicts_with\.length > 0 \? "High" : "Normal"/);
  assert.match(infPill, /<Asked at=\{row\.adr\.created_at \?\? row\.adr\.updated_at \?\? undefined\} \/>/);
});
