import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { resolveApprovalThreadLineage } from "../../src/momento-api-client.mjs";
import { parseApprovalCard } from "../overlay/apps/mobile/src/features/infinity/approvalCard.ts";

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

test("mo-k8xv4j mobile: approvalCard stays free of runtime momento-api-client import and accepts injected resolver", () => {
  assert.doesNotMatch(
    approvalCardSrc,
    /import\s*\{[^}]*\}\s*from\s*["']\.\/momento-api-client\.mjs["']/,
    "approvalCard.ts must only use import type for momento-api-client.mjs",
  );
  assert.match(approvalCardSrc, /import\s+type\s*\{[\s\S]*?\}\s*from\s*["']\.\/momento-api-client\.mjs["']/);
  assert.match(approvalCardSrc, /lineageNodes:\s*ApprovalThreadLineageNode\[\]/);
  assert.match(approvalCardSrc, /if \(lineageNodes\.length > 0 && k === "lineage"\) continue;/);
});

test("mo-k8xv4j mobile runtime: parseApprovalCard with injected resolver handles B2, B3, and S1", () => {
  const b2Card = parseApprovalCard(
    {
      id: "moq-mobile-b2",
      thread_link: "file:///etc",
      approval: {
        action: "pod_raise",
        subject: {
          thread: "hq0:leaf",
          thread_link: "vbscript://x",
          lineage_links: [
            { id: "hq0:leaf", title: "Leaf", link: "file:///etc" },
            { id: "vbscript://x", title: "Crafted", link: "vbscript://x" },
          ],
        },
      },
    },
    null,
    resolveApprovalThreadLineage,
  );
  assert.equal(b2Card.lineageNodes.length, 2);
  for (const node of b2Card.lineageNodes) {
    assert.equal(node.link, null);
  }

  const b3Card = parseApprovalCard(
    {
      id: "moq-mobile-b3",
      approval: {
        action: "pod_raise",
        subject: {
          lineage: [
            { id: "hq0:root", title: "Root" },
            { id: "hq0:parent", title: "Parent" },
            { id: "hq0:leaf", title: "Leaf" },
          ],
        },
      },
    },
    null,
    resolveApprovalThreadLineage,
  );
  assert.deepEqual(b3Card.lineageNodes.map((n) => n.id), ["hq0:root", "hq0:parent", "hq0:leaf"]);

  const s1Card = parseApprovalCard(
    {
      id: "moq-mobile-s1",
      approval: {
        action: "pod_raise",
        subject: {
          thread: "hq0:leaf",
          lineage_links: [
            { id: "hq0:leaf", title: "Leaf", link: "t3-thread://v2/hq0/leaf" },
            { id: "hq0:parent", title: "Trusted Parent", link: "t3-thread://v2/hq0/evil" },
          ],
        },
      },
    },
    null,
    resolveApprovalThreadLineage,
  );
  const parentNode = s1Card.lineageNodes.find((n) => n.id === "hq0:parent");
  assert.ok(parentNode);
  assert.equal(parentNode.link, null);
});

test("mo-k8xv4j mobile S3: QuestionDetail handles Linking.openURL rejection and omits selectable inside Pressable", () => {
  assert.match(questionDetailSrc, /Linking\.openURL\(href\)\.catch\(\(\) =>\s*Alert\.alert\("Could not open link", href\)/);
  const pressableStart = questionDetailSrc.indexOf('key={`lin-${idx}-${node.id}`}');
  const pressableEnd = questionDetailSrc.indexOf("</Pressable>", pressableStart);
  assert.ok(pressableStart > 0 && pressableEnd > pressableStart);
  const pressableBlock = questionDetailSrc.slice(pressableStart, pressableEnd);
  assert.doesNotMatch(pressableBlock, /\bselectable\b/, "clickable lineage Text inside Pressable must not set selectable");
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
