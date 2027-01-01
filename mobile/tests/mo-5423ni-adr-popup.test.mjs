import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { getPillCopy } from "../overlay/apps/mobile/src/features/infinity/pillI18n.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const infinityDir = path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity");

test("mo-5423ni Android: PillBar renders Beaker icon for ready_for_test and Scroll & Seal icon for adr with count only", () => {
  const src = fs.readFileSync(path.join(infinityDir, "PillBar.tsx"), "utf8");
  assert.match(src, /export function ReadyForTestIcon\(/);
  assert.match(src, /export function AdrIcon\(/);
  assert.match(src, /M9 3h6M10 3v5\.5/);
  assert.match(src, /<Circle cx=\{17\} cy=\{17\} r=\{3\.5\} \/>/);
  assert.match(src, /#a78bfa/);
  assert.match(src, /#7c3aed/);
  assert.match(src, /const segments = \["waiting", "ready_for_test", "adr", "input", "approval"\] as const;/);
});

test("mo-5423ni Android: InfinityPill shows AdrIcon via SymbolIcon in header only and RowProjectAvatar on ADR list rows", () => {
  const src = fs.readFileSync(path.join(infinityDir, "InfinityPill.tsx"), "utf8");
  const barSrc = fs.readFileSync(path.join(infinityDir, "PillBar.tsx"), "utf8");
  assert.match(barSrc, /if \(tab === "adr"\) \{\s*return <AdrIcon size=\{13\} \/>;/);
  assert.match(src, /current\.tab === "approval" \|\| current\.tab === "adr" \?\s*\(\s*<SymbolIcon tab=\{current\.tab\} \/>/);
  const adrRowStart = src.indexOf('row.tab === "adr"');
  assert.ok(adrRowStart > 0, "InfinityPill must render adr list rows");
  // Check that the ADR row rendering block uses RowProjectAvatar for project icon and does NOT render AdrIcon.
  const adrSection = src.slice(Math.max(0, adrRowStart - 400), adrRowStart + 800);
  assert.doesNotMatch(adrSection, /<AdrIcon/);
  assert.match(src, /<RowProjectAvatar/);
  assert.match(src, /<AdrDetail/);
});

test("mo-5423ni Android: AdrDetail uses standardized monochrome buttons, conflict warning box without thick left border, and request_changes validation", () => {
  const src = fs.readFileSync(path.join(infinityDir, "AdrDetail.tsx"), "utf8");
  assert.match(src, /validateAdrDecisionPayload/);
  assert.match(src, /client\.patchAdr/);
  assert.match(src, /client\.decideAdr/);
  assert.match(src, /copy\.adrConflictsTitle/);
  assert.match(src, /copy\.adrSaveEdit/);
  assert.match(src, /copy\.adrReject/);
  assert.match(src, /copy\.adrRequestChanges/);
  assert.match(src, /copy\.adrApprove/);
  assert.doesNotMatch(src, /borderLeftWidth:\s*[34]/);
  assert.doesNotMatch(src, /backgroundColor:\s*["']#(16a34a|22c55e|d97706|f59e0b|dc2626|ef4444)/i);
  // R1 regression checks: QuestionText children (never text=), valid theme key, loading gate, non-proposed read-only, non-empty quote fallback, localized errors.
  assert.doesNotMatch(src, /<QuestionText\s+text=/);
  assert.match(src, /<QuestionText(?:\s+mdx=\{isMdxDocument\([^}]*\)\})?>\s*\{/);
  assert.doesNotMatch(src, /colors\["--color-background"\]/);
  assert.match(src, /colors\["--color-card"\]/);
  assert.match(src, /GENERAL_COMMENT_QUOTE/);
  assert.match(src, /const detailLoaded = Boolean\(detail\) && !loading && !loadError;/);
  assert.match(src, /const isProposed = String\(active\.status \?\? ""\)\.toLowerCase\(\) === "proposed";/);
  assert.match(src, /copy\.adrEditSaveError/);
  assert.match(src, /copy\.adrDecisionError/);
  assert.match(src, /copy\.adrInvalidDecision/);
});

test("mo-5423ni Android R1: InfinityPill uses resolveMobileIconUrl via RowProjectAvatar, emptyAdrsFiltered, and fetches linked ADRs outside list", () => {
  const pillSrc = fs.readFileSync(path.join(infinityDir, "InfinityPill.tsx"), "utf8");
  assert.match(pillSrc, /resolveMobileIconUrl=\{resolveMobileIconUrl\}/);
  assert.match(pillSrc, /filterStrings\.emptyAdrsFiltered/);
  assert.match(pillSrc, /setLinkedAdrId\(cleanId\)/);

  const inboxSrc = fs.readFileSync(path.join(infinityDir, "inbox.ts"), "utf8");
  assert.match(inboxSrc, /isAdrRefreshEvent\(evt, eventName\)/);
  assert.match(inboxSrc, /subscribeAdrRefresh/);

  const hookSrc = fs.readFileSync(path.join(infinityDir, "useMomento.ts"), "utf8");
  assert.match(hookSrc, /inbox\.subscribeAdrRefresh/);
});

test("mo-5423ni Android: pillI18n provides en-GB and th ADR strings", () => {
  const en = getPillCopy("en-GB");
  const th = getPillCopy("th");
  for (const key of [
    "tabAdrs",
    "adrEmpty",
    "adrApprove",
    "adrRequestChanges",
    "adrReject",
    "adrSaveEdit",
    "adrEditSaveError",
    "adrDecisionError",
    "adrInvalidDecision",
    "adrConflictsTitle",
    "adrCommentRequired",
    "adrStatusProposed",
    "adrImplInProgress",
  ]) {
    assert.ok(en[key] && en[key].length > 0, `en-GB missing ${key}`);
    assert.ok(th[key] && th[key].length > 0, `th missing ${key}`);
    assert.notEqual(en[key], th[key], `th must differ from en-GB for ${key}`);
  }
});
