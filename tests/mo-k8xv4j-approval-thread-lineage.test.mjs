import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseThreadRef, resolveApprovalThreadLineage } from "../src/momento-api-client.mjs";
import { resolveApprovalMetadata, stripRedundantThreadLineageLines } from "../src/native-bottom-pill.mjs";

test("mo-k8xv4j: canonical approval.subject.lineage_links in root-first order with subject.thread_id", () => {
  const question = {
    id: "moq-root-first",
    approval: {
      action: "pod_raise",
      subject: {
        thread_id: "leaf-1",
        thread_title: "Leaf Worker",
        thread_link: "t3-thread://v2/hq0/leaf-1",
        lineage_links: [
          { id: "root-1", title: "Root Coordinator", link: "t3-thread://v2/hq0/root-1" },
          { id: "parent-1", title: "Parent Orchestrator", link: "t3-thread://v2/hq0/parent-1" },
          { id: "leaf-1", title: "Leaf Worker", link: "t3-thread://v2/hq0/leaf-1" },
        ],
      },
    },
  };

  const nodes = resolveApprovalThreadLineage(question);
  assert.deepEqual(
    nodes.map((n) => ({ id: n.id, title: n.title, link: n.link, isCurrent: n.isCurrent })),
    [
      { id: "root-1", title: "Root Coordinator", link: "t3-thread://v2/hq0/root-1", isCurrent: false },
      { id: "parent-1", title: "Parent Orchestrator", link: "t3-thread://v2/hq0/parent-1", isCurrent: false },
      { id: "leaf-1", title: "Leaf Worker", link: "t3-thread://v2/hq0/leaf-1", isCurrent: true },
    ],
  );
});

test("mo-k8xv4j: live broker leaf-first lineage_links with subject.thread normalises to Root -> Parent -> Requesting", () => {
  const question = {
    id: "moq-sszly68c",
    approval: {
      action: "pod_raise",
      subject: {
        thread: "hq0:leaf-1",
        thread_title: "Leaf Worker",
        thread_link: "t3-thread://v2/hq0/leaf-1",
        lineage_links: [
          { id: "hq0:leaf-1", title: "Leaf Worker", link: "t3-thread://v2/hq0/leaf-1" },
          { id: "hq0:parent-1", title: "Parent Orchestrator", link: "t3-thread://v2/hq0/parent-1" },
          { id: "hq0:root-1", title: "Root Coordinator", link: "t3-thread://v2/hq0/root-1" },
        ],
      },
    },
  };

  const nodes = resolveApprovalThreadLineage(question);
  assert.deepEqual(
    nodes.map((n) => n.id),
    ["hq0:root-1", "hq0:parent-1", "hq0:leaf-1"],
  );
  assert.equal(nodes[0].isCurrent, false);
  assert.equal(nodes[2].isCurrent, true);
});

test("mo-k8xv4j: leaf-first lineage_links without explicit requesting thread still reverses to root-first", () => {
  const question = {
    id: "moq-no-leaf-field",
    approval: {
      action: "pod_raise",
      subject: {
        lineage_links: [
          { id: "leaf-1", title: "Leaf Worker" },
          { id: "parent-1", title: "Parent Orchestrator" },
          { id: "root-1", title: "Root Coordinator" },
        ],
      },
    },
  };

  const nodes = resolveApprovalThreadLineage(question);
  assert.deepEqual(
    nodes.map((n) => n.title),
    ["Root Coordinator", "Parent Orchestrator", "Leaf Worker"],
  );
  assert.equal(nodes[2].isCurrent, true);
});

test("mo-k8xv4j: titleless approval.subject.lineage string[] is enriched from threadLookup and never dropped", () => {
  const question = {
    id: "moq-raw-lineage",
    approval: {
      action: "pod_raise",
      subject: {
        thread: "hq0:leaf-1",
        lineage: ["hq0:leaf-1", "hq0:parent-1", "hq0:unknown-root"],
      },
    },
  };

  const threadLookup = new Map([
    ["hq0:leaf-1", { environmentId: "hq0", threadId: "leaf-1", title: "Raise pod worker" }],
    ["hq0:parent-1", { environmentId: "hq0", threadId: "parent-1", title: "Cluster Orchestrator" }],
  ]);

  const nodes = resolveApprovalThreadLineage(question, threadLookup);
  assert.equal(nodes.length, 3);
  assert.equal(nodes[0].id, "hq0:unknown-root");
  assert.ok(nodes[0].title.length > 0, "unmatched raw ID must remain visible");
  assert.equal(nodes[1].title, "Cluster Orchestrator");
  assert.equal(nodes[2].title, "Raise pod worker");
  assert.equal(nodes[2].isCurrent, true);
});

test("mo-k8xv4j: single thread_key walks parentThreadId upward (cycle-safe, 16-hop cap)", () => {
  const question = {
    id: "moq-single-leaf",
    thread_key: "hq0:leaf-1",
    approval: { action: "pod_raise" },
  };

  const store = [
    { environmentId: "hq0", threadId: "root-1", title: "Root Thread" },
    {
      environmentId: "hq0",
      threadId: "parent-1",
      title: "Parent Thread",
      lineage: { parentThreadId: "root-1", parentEnvironmentId: "hq0" },
    },
    {
      environmentId: "hq0",
      threadId: "leaf-1",
      title: "Leaf Thread",
      parentThreadId: "parent-1",
    },
  ];

  const nodes = resolveApprovalThreadLineage(question, store);
  assert.deepEqual(
    nodes.map((n) => n.title),
    ["Root Thread", "Parent Thread", "Leaf Thread"],
  );

  // Cycle protection + 16-hop cap
  const cyclic = new Map();
  for (let i = 0; i < 25; i += 1) {
    cyclic.set(`hq0:t-${i}`, {
      environmentId: "hq0",
      threadId: `t-${i}`,
      title: `Thread ${i}`,
      parentThreadId: i === 24 ? "t-0" : `t-${i + 1}`,
    });
  }
  const capped = resolveApprovalThreadLineage(
    { id: "moq-cap", thread_key: "hq0:t-0", approval: { action: "pod_raise" } },
    cyclic,
  );
  assert.equal(capped.length, 16, "must cap lineage walk at 16 nodes");
  assert.equal(capped[capped.length - 1].threadId, "t-0");
});

test("mo-k8xv4j: security rejects javascript:, data:, and arbitrary schemes in lineage_links", () => {
  const question = {
    id: "moq-sec",
    approval: {
      action: "pod_raise",
      subject: {
        thread: "hq0:leaf-1",
        thread_link: "javascript:alert(1)",
        lineage_links: [
          { id: "hq0:leaf-1", title: "Leaf", link: "data:text/html,<script>alert(1)</script>" },
          { id: "hq0:parent-1", title: "Parent", link: "vbscript:msgbox(1)" },
          { id: "hq0:root-1", title: "Root", link: "https://t3.dynacom.dev/threads/v2/hq0/root-1" },
        ],
      },
    },
  };

  const nodes = resolveApprovalThreadLineage(question);
  assert.equal(nodes[0].link, "https://t3.dynacom.dev/threads/v2/hq0/root-1");
  assert.equal(nodes[1].link, null);
  assert.equal(nodes[2].link, null);
});

test("mo-k8xv4j: desktop resolveApprovalMetadata normalises leaf-first lineage_links and walks threadShells", () => {
  const metaBroker = resolveApprovalMetadata({
    id: "moq-desktop-broker",
    approval: {
      action: "pod_raise",
      subject: {
        thread: "hq0:leaf-1",
        thread_title: "Leaf Worker",
        lineage_links: [
          { id: "hq0:leaf-1", title: "Leaf Worker", link: "t3-thread://v2/hq0/leaf-1" },
          { id: "hq0:parent-1", title: "Parent Orchestrator", link: "t3-thread://v2/hq0/parent-1" },
          { id: "hq0:root-1", title: "Root Coordinator", link: "t3-thread://v2/hq0/root-1" },
        ],
      },
    },
  });

  assert.equal(metaBroker.thread?.label, "Leaf Worker");
  assert.deepEqual(
    metaBroker.lineage.map((n) => n.label),
    ["Root Coordinator", "Parent Orchestrator"],
  );

  const metaWalked = resolveApprovalMetadata(
    {
      id: "moq-desktop-walk",
      thread_key: "hq0:leaf-1",
      approval: { action: "pod_raise" },
    },
    {
      threadTitles: { "hq0:leaf-1": "Leaf Worker" },
      threadShells: [
        { environmentId: "hq0", threadId: "root-1", title: "Root Thread" },
        { environmentId: "hq0", threadId: "parent-1", title: "Parent Thread", parentThreadId: "root-1" },
        { environmentId: "hq0", threadId: "leaf-1", title: "Leaf Worker", parentThreadId: "parent-1" },
      ],
    },
  );
  assert.deepEqual(
    metaWalked.lineage.map((n) => n.label),
    ["Root Thread", "Parent Thread"],
  );
});

test("mo-k8xv4j: desktop pill renders threadLineage label with en-GB and th i18n outside collapsed details", () => {
  const src = fs.readFileSync(new URL("../src/native-bottom-pill.mjs", import.meta.url), "utf8");
  assert.match(src, /threadLineage:\s*"Thread lineage"/);
  assert.match(src, /threadLineage:\s*"สายลำดับเธรด"/);
  const lineageIdx = src.indexOf('data-t3-approval-lineage": "true"');
  const detailsIdx = src.indexOf('data-t3-approval-technical-details": "true"');
  assert.ok(lineageIdx > 0 && detailsIdx > 0 && lineageIdx < detailsIdx, "lineage must render above collapsed technical details");
});

test("mo-k8xv4j B2: parseThreadRef, resolveApprovalThreadLineage, and resolveApprovalMetadata handle file:///etc and vbscript://x without recursion", () => {
  for (const crafted of ["file:///etc", "vbscript://x", "javascript://alert(1)", "data://text/html,hi"]) {
    assert.equal(parseThreadRef(crafted), null, `parseThreadRef(${crafted}) must return null`);
  }

  const question = {
    id: "moq-b2",
    thread_link: "file:///etc",
    approval: {
      action: "pod_raise",
      subject: {
        thread: "hq0:leaf-1",
        thread_link: "vbscript://x",
        lineage_links: [
          { id: "hq0:leaf-1", title: "Leaf", link: "file:///etc" },
          { id: "hq0:parent-1", title: "Parent", link: "vbscript://x" },
          { id: "vbscript://x", title: "Crafted ID", link: "file:///etc" },
        ],
      },
    },
  };

  const androidNodes = resolveApprovalThreadLineage(question);
  assert.equal(androidNodes.length, 3);
  for (const node of androidNodes) {
    assert.equal(node.link, null, `unsafe link must be dropped for ${node.id}`);
  }

  const desktopMeta = resolveApprovalMetadata(question);
  for (const node of desktopMeta.lineage) {
    assert.equal(node.href, null, `desktop unsafe href must be dropped for ${node.rawId}`);
  }
});

test("mo-k8xv4j B3: root-first object lineage arrays are NOT reversed on Desktop or Android", () => {
  const question = {
    id: "moq-b3",
    approval: {
      action: "pod_raise",
      subject: {
        lineage: [
          { id: "hq0:root-1", title: "Root Coordinator" },
          { id: "hq0:parent-1", title: "Parent Orchestrator" },
          { id: "hq0:leaf-1", title: "Leaf Worker" },
        ],
      },
    },
  };

  const androidNodes = resolveApprovalThreadLineage(question);
  assert.deepEqual(
    androidNodes.map((n) => n.id),
    ["hq0:root-1", "hq0:parent-1", "hq0:leaf-1"],
  );

  const desktopMeta = resolveApprovalMetadata(question);
  assert.deepEqual(
    desktopMeta.lineage.map((n) => n.rawId),
    ["hq0:root-1", "hq0:parent-1", "hq0:leaf-1"],
  );
});

test("mo-k8xv4j S1: conflicting t3-thread:// link vs node id is dropped on Desktop and Android", () => {
  const question = {
    id: "moq-s1",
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
  };

  const androidNodes = resolveApprovalThreadLineage(question);
  const androidParent = androidNodes.find((n) => n.id === "hq0:parent");
  assert.ok(androidParent);
  assert.equal(androidParent.link, null, "Android must drop conflicting t3-thread:// link");

  const desktopMeta = resolveApprovalMetadata(question);
  const desktopParent = desktopMeta.lineage.find((n) => n.rawId === "hq0:parent");
  assert.ok(desktopParent);
  assert.equal(desktopParent.href, null, "Desktop must drop conflicting t3-thread:// link");
});

test("mo-k8xv4j S2: lineage_entries beats raw lineage and Desktop walks upward from partial lineage", () => {
  const priorityQuestion = {
    id: "moq-s2-priority",
    approval: {
      action: "pod_raise",
      subject: {
        thread: "hq0:leaf",
        lineage: ["hq0:leaf", "hq0:raw-parent"],
        lineage_entries: [
          { id: "hq0:root", title: "Titled Root" },
          { id: "hq0:parent", title: "Titled Parent" },
          { id: "hq0:leaf", title: "Titled Leaf" },
        ],
      },
    },
  };

  assert.deepEqual(
    resolveApprovalThreadLineage(priorityQuestion).map((n) => n.title),
    ["Titled Root", "Titled Parent", "Titled Leaf"],
  );
  assert.deepEqual(
    resolveApprovalMetadata(priorityQuestion).lineage.map((n) => n.label),
    ["Titled Root", "Titled Parent"],
  );

  const partialQuestion = {
    id: "moq-s2-partial",
    approval: {
      action: "pod_raise",
      subject: {
        thread: "hq0:leaf",
        lineage: ["hq0:leaf", "hq0:parent"],
      },
    },
  };
  const threadShells = [
    { environmentId: "hq0", threadId: "root", title: "Root Thread" },
    { environmentId: "hq0", threadId: "parent", title: "Parent Thread", parentThreadId: "root" },
    { environmentId: "hq0", threadId: "leaf", title: "Leaf Thread", parentThreadId: "parent" },
  ];

  assert.deepEqual(
    resolveApprovalThreadLineage(partialQuestion, threadShells).map((n) => n.title),
    ["Root Thread", "Parent Thread", "Leaf Thread"],
  );
  assert.deepEqual(
    resolveApprovalMetadata(partialQuestion, { threadShells }).lineage.map((n) => n.label),
    ["Root Thread", "Parent Thread"],
  );
});

test("mo-k8xv4j R2 Blocker 1: S1 bypass blocked on requesting thread, storeLink, and conflicting lineage leaf + thread_link", () => {
  const evilIdQuestion = {
    id: "moq-r2-b1-evil-id",
    approval: {
      action: "pod_raise",
      subject: {
        thread: "hq0:leaf",
        thread_title: "Trusted Leaf",
        thread_link: "t3-thread://v2/hq0/evil",
      },
    },
  };
  assert.equal(resolveApprovalThreadLineage(evilIdQuestion).at(-1).link, null);

  const evilEnvQuestion = {
    id: "moq-r2-b1-evil-env",
    approval: {
      action: "pod_raise",
      subject: {
        thread: "hq0:leaf",
        thread_title: "Trusted Leaf",
        thread_link: "t3-thread://v2/eu2/leaf",
      },
    },
  };
  assert.equal(resolveApprovalThreadLineage(evilEnvQuestion).at(-1).link, null);

  const storeConflict = new Map([
    ["hq0:leaf", { environmentId: "hq0", threadId: "leaf", title: "Trusted Leaf", link: "t3-thread://v2/hq0/evil" }],
  ]);
  assert.equal(
    resolveApprovalThreadLineage(
      {
        id: "moq-r2-b1-store",
        approval: { action: "pod_raise", subject: { thread: "hq0:leaf", thread_title: "Trusted Leaf" } },
      },
      storeConflict,
    ).at(-1).link,
    null,
  );

  const leafLineageConflict = {
    id: "moq-r2-b1-lineage-leaf",
    approval: {
      action: "pod_raise",
      subject: {
        thread: "hq0:leaf",
        thread_title: "Trusted Leaf",
        thread_link: "t3-thread://v2/hq0/evil-leaf",
        lineage_links: [
          { id: "hq0:leaf", title: "Trusted Leaf", link: "t3-thread://v2/eu2/leaf" },
          { id: "hq0:parent", title: "Parent", link: "t3-thread://v2/hq0/parent" },
        ],
      },
    },
  };
  const nodes = resolveApprovalThreadLineage(leafLineageConflict);
  const leafNode = nodes.find((n) => n.id === "hq0:leaf");
  assert.ok(leafNode);
  assert.equal(leafNode.link, null, "conflicting leaf lineage_links entry must not fall back to bad thread_link");
});

test("mo-k8xv4j R2 Blocker 2: delegated thread IDs with literal %3A are preserved on Android and Desktop", () => {
  const delegatedBare = "thread:delegated-task:command%3Amcp%3Alaunch%3Aabc";
  const delegatedScoped = `hq0:${delegatedBare}`;
  const parentBare = "thread:delegated-task:command%3Amcp%3Alaunch%3Aparent";
  const parentScoped = `hq0:${parentBare}`;

  // 1. Requester with no link
  const requesterOnly = {
    id: "moq-r2-b2-requester",
    approval: {
      action: "pod_raise",
      subject: {
        thread: delegatedScoped,
        thread_title: "Delegated Worker",
      },
    },
  };
  const reqAndroid = resolveApprovalThreadLineage(requesterOnly);
  assert.equal(reqAndroid[0].threadId, delegatedBare);
  const reqDesktop = resolveApprovalMetadata(requesterOnly);
  assert.equal(reqDesktop.thread?.target?.threadId, delegatedBare);

  // 2. String lineage + walked parent
  const lineageQuestion = {
    id: "moq-r2-b2-lineage",
    approval: {
      action: "pod_raise",
      subject: {
        thread: delegatedScoped,
        lineage: [delegatedScoped, parentScoped],
      },
    },
  };
  const grandparentBare = "thread:delegated-task:command%3Amcp%3Alaunch%3Agrandparent";
  const threadShells = [
    { environmentId: "hq0", threadId: grandparentBare, title: "Grandparent Delegated" },
    { environmentId: "hq0", threadId: parentBare, title: "Parent Delegated", parentThreadId: grandparentBare },
    { environmentId: "hq0", threadId: delegatedBare, title: "Child Delegated", parentThreadId: parentBare },
  ];

  const androidNodes = resolveApprovalThreadLineage(lineageQuestion, threadShells);
  assert.deepEqual(
    androidNodes.map((n) => n.threadId),
    [grandparentBare, parentBare, delegatedBare],
  );

  const desktopMeta = resolveApprovalMetadata(lineageQuestion, { threadShells });
  assert.deepEqual(
    desktopMeta.lineage.map((n) => n.target?.threadId),
    [grandparentBare, parentBare],
  );
  assert.equal(desktopMeta.thread?.target?.threadId, delegatedBare);
});

test("mo-k8xv4j R2 Low 3: Desktop drops conflicting links for unscoped IDs and non-/v2/ links", () => {
  const question = {
    id: "moq-r2-l3",
    approval: {
      action: "pod_raise",
      subject: {
        thread: "leaf",
        lineage_links: [
          { id: "leaf", title: "Leaf" },
          { id: "parent", title: "Unscoped Parent", link: "t3-thread://v2/hq0/evil" },
          { id: "root", title: "Non-v2 Root", link: "https://t3.hq0.dynacom.dev/hq0/evil" },
          { id: "grandroot", title: "Non-v2 Scheme", link: "t3-thread://hq0/evil" },
        ],
      },
    },
  };
  const desktopMeta = resolveApprovalMetadata(question);
  for (const node of desktopMeta.lineage) {
    assert.equal(node.href, null, `Desktop must drop conflicting link for ${node.rawId}`);
  }
});

test("mo-k8xv4j R2 Low 4: Desktop cycle dedup normalises scoped vs unscoped keys", () => {
  const question = {
    id: "moq-r2-l4",
    approval: {
      action: "pod_raise",
      subject: {
        thread: "leaf",
        lineage: ["leaf", "mid", "top"],
      },
    },
  };
  const threadShells = [
    { environmentId: "hq0", threadId: "top", title: "Top", parentThreadId: "mid" },
    { environmentId: "hq0", threadId: "mid", title: "Mid", parentThreadId: "top" },
    { environmentId: "hq0", threadId: "leaf", title: "Leaf", parentThreadId: "mid" },
  ];

  const androidNodes = resolveApprovalThreadLineage(question, threadShells);
  assert.deepEqual(
    androidNodes.map((n) => n.threadId),
    ["top", "mid", "leaf"],
  );

  const desktopMeta = resolveApprovalMetadata(question, { threadShells });
  assert.deepEqual(
    desktopMeta.lineage.map((n) => n.target?.threadId),
    ["top", "mid"],
  );
  assert.equal(desktopMeta.thread?.target?.threadId, "leaf");
});

test("mo-k8xv4j feedback moq-dmswpuz2: strip redundant Thread lineage line from summary", () => {
  const raw = [
    "Project: ThomasMcFarlane/t3-custom-frontend. Allow SSH lease to hq0 for 10 minutes.",
    "Thread lineage: [t3-infinity Orchestrator](t3-thread://v2/hq0/root) -> Parent -> Leaf",
    "Live 3-level thread lineage verification test for mo-k8xv4j",
  ].join("\n");
  assert.equal(
    stripRedundantThreadLineageLines(raw),
    [
      "Project: ThomasMcFarlane/t3-custom-frontend. Allow SSH lease to hq0 for 10 minutes.",
      "Live 3-level thread lineage verification test for mo-k8xv4j",
    ].join("\n"),
  );
  assert.equal(
    stripRedundantThreadLineageLines("- **Thread lineage:** Root -> Leaf\nKeep me"),
    "Keep me",
  );
  // R1 fix: when no structured ancestors exist, preserve multi-hop text-only Thread lineage
  // while still stripping redundant single-thread lines.
  assert.equal(
    stripRedundantThreadLineageLines(raw, { hasStructuredAncestors: false }),
    raw,
  );
  assert.equal(
    stripRedundantThreadLineageLines("Summary\nThread lineage: Leaf Only\nKeep", { hasStructuredAncestors: false }),
    "Summary\nKeep",
  );
});

test("mo-k8xv4j feedback moq-dmswpuz2: Desktop pill renders single Thread lineage row with slash breadcrumbs and project icons on Project and Thread lineage rows", () => {
  const src = fs.readFileSync(new URL("../src/native-bottom-pill.mjs", import.meta.url), "utf8");
  assert.match(src, /const fullLineageChain = resolvedMeta\.lineage\.length > 0/);
  assert.match(src, /children:\s*" \/ "/);
  assert.doesNotMatch(src, /className:\s*"mo-ap-lineage-sep"[\s\S]{0,120}children:\s*" → "/);
  // Both Project row and Thread lineage row render renderProjectIcon
  const projectRowIdx = src.indexOf('"data-t3-approval-project": "true"');
  const lineageRowIdx = src.indexOf('"data-t3-approval-lineage": "true"');
  assert.ok(projectRowIdx > 0 && lineageRowIdx > projectRowIdx);
  assert.match(src.slice(projectRowIdx, lineageRowIdx), /renderProjectIcon\(/);
  assert.match(src.slice(lineageRowIdx, lineageRowIdx + 1200), /renderProjectIcon\(/);
  // Separate Thread row is only rendered in the else branch when fullLineageChain is empty
  assert.match(src, /"meta-lineage"\)\]\s*:\s*resolvedMeta\.thread/);
});
