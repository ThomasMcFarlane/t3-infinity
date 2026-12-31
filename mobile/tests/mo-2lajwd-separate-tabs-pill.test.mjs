import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const infinityDir = path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity");

test("Android attention.ts defines ready_for_test and adr as distinct first-class Tabs", () => {
  const src = fs.readFileSync(path.join(infinityDir, "attention.ts"), "utf8");
  assert.match(src, /export type Tab = "own" \| "waiting" \| "ready_for_test" \| "input" \| "approval" \| "adr";/);
  assert.match(src, /DEFAULT_TAB_PRIORITY: readonly Tab\[\] = \["approval", "ready_for_test", "input", "adr", "own", "waiting"\];/);
});

test("Android PillBar renders separate segments for waiting, ready_for_test, input, approval, and adr", () => {
  const src = fs.readFileSync(path.join(infinityDir, "PillBar.tsx"), "utf8");
  assert.match(src, /const segments = \["waiting", "ready_for_test", "input", "approval", "adr"\] as const;/);
  assert.match(src, /if \(tab === "ready_for_test"\) \{\s*return <ReadyForTestIcon size=\{13\} \/>;/);
  assert.match(src, /if \(tab === "adr"\) \{\s*return <AdrIcon size=\{13\} \/>;/);
  assert.match(src, /const selected = expanded && current === tab;/);
  assert.doesNotMatch(src, /hasMixedRft/);
  assert.doesNotMatch(src, /hasOnlyRft/);
});

test("Android InfinityPill classifies sign_off into ready_for_test and keeps bottom pill unfiltered", () => {
  const src = fs.readFileSync(path.join(infinityDir, "InfinityPill.tsx"), "utf8");
  assert.match(src, /const rft = !approval && isReadyForTestQuestion\(q\);/);
  assert.match(src, /const tab: Tab = approval \? "approval" : rft \? "ready_for_test" : "input";/);
  assert.match(src, /const unfilteredCounts = \{ own: 0, waiting: 0, ready_for_test: 0, input: 0, approval: 0, adr: 0 \};/);
  assert.match(src, /counts=\{unfilteredCounts\}/);
  assert.match(src, /row\.tab === "ready_for_test" \|\| row\.tab === "input" \|\| row\.tab === "approval"/);
  assert.match(src, /filterStrings\.emptyReadyForTestFiltered/);
  assert.match(src, /filterStrings\.emptyQuestionsFiltered/);
  assert.match(src, /filterStrings\.emptyApprovalsFiltered/);
  assert.match(src, /filterStrings\.clearProjectFilterButton/);
  assert.match(src, /current\.tab === "ready_for_test" \|\| current\.tab === "input" \|\| current\.tab === "approval" \|\| current\.tab === "adr"\s*\?\s*\(\s*<SymbolIcon tab=\{current\.tab\} \/>/);
});

test("Android pillI18n provides en-GB and th labels for tabReadyForTest", () => {
  const src = fs.readFileSync(path.join(infinityDir, "pillI18n.ts"), "utf8");
  assert.match(src, /tabReadyForTest: "Ready for test",/);
  assert.match(src, /tabReadyForTest: "พร้อมทดสอบ",/);
});
