import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const questionDetailSrc = fs.readFileSync(
  new URL("../overlay/apps/mobile/src/features/infinity/QuestionDetail.tsx", import.meta.url),
  "utf8",
);
const approvalCardSrc = fs.readFileSync(
  new URL("../overlay/apps/mobile/src/features/infinity/approvalCard.ts", import.meta.url),
  "utf8",
);
const infinityPillSrc = fs.readFileSync(
  new URL("../overlay/apps/mobile/src/features/infinity/InfinityPill.tsx", import.meta.url),
  "utf8",
);
const pillI18nSrc = fs.readFileSync(
  new URL("../overlay/apps/mobile/src/features/infinity/pillI18n.ts", import.meta.url),
  "utf8",
);

test("mo-k8xv4j mobile: pillI18n defines threadLineage for en-GB and th", () => {
  assert.match(pillI18nSrc, /threadLineage:\s*"Thread lineage"/);
  assert.match(pillI18nSrc, /threadLineage:\s*"สายลำดับเธรด"/);
});

test("mo-k8xv4j mobile: approvalCard resolves lineageNodes via shared resolveApprovalThreadLineage", () => {
  assert.match(approvalCardSrc, /resolveApprovalThreadLineage/);
  assert.match(approvalCardSrc, /lineageNodes:\s*ApprovalThreadLineageNode\[\]/);
  assert.match(approvalCardSrc, /if \(lineageNodes\.length > 0 && k === "lineage"\) continue;/);
});

test("mo-k8xv4j mobile: QuestionDetail renders approval-thread-lineage visibly outside collapsed Details", () => {
  const lineageIdx = questionDetailSrc.indexOf('testID="approval-thread-lineage"');
  const detailsIdx = questionDetailSrc.indexOf("showTechDetails && (");
  assert.ok(lineageIdx > 0, "QuestionDetail must render approval-thread-lineage block");
  assert.ok(detailsIdx > 0, "QuestionDetail must have collapsed showTechDetails block");
  assert.ok(lineageIdx < detailsIdx, "approval-thread-lineage must render above/outside collapsed Details");
  assert.match(questionDetailSrc, /accessibilityRole="link"/);
  assert.doesNotMatch(
    questionDetailSrc.slice(lineageIdx, lineageIdx + 2000),
    /border-l-(?:2|3|4|\[)/,
    "lineage block must not use thick left accent borders",
  );
});

test("mo-k8xv4j mobile: InfinityPill wires useThreadShells and onOpenThread into QuestionDetail", () => {
  assert.match(infinityPillSrc, /useThreadShells/);
  assert.match(infinityPillSrc, /threadLookup=\{threadShells\}/);
  assert.match(infinityPillSrc, /onOpenThread=\{\(params\) =>/);
});
