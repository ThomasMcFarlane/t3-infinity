import test from "node:test";
import assert from "node:assert/strict";

import {
  ALLOWED_ATTENTION_STATES,
  createWidgetAttentionStore,
  parseWidgetAttentionMessage,
} from "../src/widget-attention.mjs";
import {
  filterIssuesByScope,
  filterQuestionsByScope,
  scopeItemsToThreadTree,
  extractQuestionThreadCandidates,
} from "../src/momento-api-client.mjs";
import {
  buildQuestionAttentionItems,
} from "../src/native-bottom-pill.mjs";
import {
  classifySidebarAttention,
  renderSidebarAttentionIcons,
  orchestratorChildRow,
  orchestratorParentRow,
  renderOrchestratorTree,
} from "../src/sidebar-sections.js";
import { collectThreadChainKeys } from "../src/composer-widget-slot.mjs";
import { createTrialPendingAtom } from "../src/pending-requests.js";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeFakeAtoms() {
  const values = new Map();
  const makeAtom = (init) => {
    const atom = {
      id: Symbol("atom"),
      init,
      read: null,
    };
    if (typeof init !== "function") values.set(atom.id, init);
    return atom;
  };
  const registry = {
    get(atom) {
      if (typeof atom.init === "function") {
        return atom.init((dep) => registry.get(dep));
      }
      return values.get(atom.id);
    },
    set(atom, value) {
      values.set(atom.id, value);
    },
  };
  return { makeAtom, registry };
}

function jsx(type, props, key) {
  return { type, props: props ?? {}, key };
}

test("mo-c00mpg: ALLOWED_ATTENTION_STATES supports needs_input, needs_approval, both, and none", () => {
  assert.deepEqual(ALLOWED_ATTENTION_STATES, ["needs_input", "needs_approval", "both", "none"]);

  const parsedApproval = parseWidgetAttentionMessage({
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    state: "needs_approval",
    threadKey: "hq0:mcp:launch:borderbreak",
    project: "PsychoZone/Borderbreak",
    label: "moq-55ufy48q",
  });
  assert.equal(parsedApproval.kind, "single");
  assert.equal(parsedApproval.item.state, "needs_approval");

  const parsedBoth = parseWidgetAttentionMessage({
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { state: "needs_input", chatKey: "hq0:t1", project: "Org/Repo", label: "Question 1" },
      { state: "needs_approval", chatKey: "hq0:t1", project: "Org/Repo", label: "Approval 1" },
    ],
  });
  assert.equal(parsedBoth.kind, "batch");
  assert.equal(parsedBoth.items.length, 2);
});

test("mo-c00mpg: widgetAttentionStore merges same-target input and approval into both and preserves approval-only", () => {
  const store = createWidgetAttentionStore({ storage: makeMemoryStorage(), now: () => 1000 });
  store.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { state: "needs_approval", chatKey: "hq0:borderbreak-1", project: "PsychoZone/Borderbreak", label: "moq-55ufy48q" },
      { state: "needs_input", chatKey: "hq0:contract-1", project: "Org/ContractFinder", label: "Pick option" },
      { state: "needs_input", chatKey: "hq0:dual-1", project: "Org/Dual", label: "Q1" },
      { state: "needs_approval", chatKey: "hq0:dual-1", project: "Org/Dual", label: "A1" },
    ],
  });

  const snap = store.getSnapshot();
  const bb = snap.find((e) => e.chatKey === "hq0:borderbreak-1");
  const cf = snap.find((e) => e.chatKey === "hq0:contract-1");
  const dual = snap.find((e) => e.chatKey === "hq0:dual-1");

  assert.equal(bb?.state, "needs_approval");
  assert.equal(cf?.state, "needs_input");
  assert.equal(dual?.state, "both");
});

test("mo-c00mpg: buildQuestionAttentionItems classifies approval-only, input-only, and both", () => {
  const approvalOnly = {
    id: "moq-55ufy48q",
    status: "open",
    thread_key: "hq0:borderbreak-1",
    project: "PsychoZone/Borderbreak",
    title: "Grant SSH lease",
    approval: {
      title: "Grant SSH lease",
      action: "ssh_lease",
      subject: { thread: "mcp:launch:child-1", lineage: ["mcp:launch:borderbreak-1"] },
    },
  };
  const questionOnly = {
    id: "moq-q1",
    status: "open",
    thread_key: "hq0:contract-1",
    project: "Org/ContractFinder",
    title: "Select region",
    prompts: [{ id: "p1", prompt: "Which?", options: [{ id: "a", label: "UK" }, { id: "b", label: "EU" }] }],
  };
  const dualApproval = { ...approvalOnly, id: "moq-a2", thread_key: "hq0:dual-1", project: "Org/Dual" };
  const dualQuestion = { ...questionOnly, id: "moq-q2", thread_key: "hq0:dual-1", project: "Org/Dual" };

  const items = buildQuestionAttentionItems([approvalOnly, questionOnly, dualApproval, dualQuestion]);
  const byChat = new Map(items.map((i) => [i.chatKey ?? i.threadKey, i]));

  assert.equal(byChat.get("hq0:borderbreak-1")?.state, "needs_approval");
  assert.equal(byChat.get("hq0:contract-1")?.state, "needs_input");
  assert.equal(byChat.get("hq0:dual-1")?.state, "both");
  assert.equal(byChat.get("hq0:dual-1")?.count, 2);
});

test("mo-c00mpg: pending atom emits widget_approval (never widget_attention) for approval-only entries", () => {
  const { makeAtom, registry } = makeFakeAtoms();
  const store = createWidgetAttentionStore({ storage: makeMemoryStorage(), now: () => 2000 });
  const shellsAtom = makeAtom([
    { environmentId: "hq0", id: "borderbreak-1", title: "Borderbreak Orchestrator", source: {} },
    { environmentId: "hq0", id: "contract-1", title: "ContractFinder Orchestrator", source: {} },
    { environmentId: "hq0", id: "dual-1", title: "Dual Orchestrator", source: {} },
  ]);
  const connectedIdsAtom = makeAtom(["hq0"]);
  const knownIdsAtom = makeAtom(["hq0"]);
  const detailAtom = () => makeAtom({ projection: null });

  const pendingAtom = createTrialPendingAtom(
    makeAtom,
    registry,
    shellsAtom,
    connectedIdsAtom,
    detailAtom,
    knownIdsAtom,
    store,
  );

  store.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { state: "needs_approval", chatKey: "hq0:borderbreak-1", label: "moq-55ufy48q" },
      { state: "needs_input", chatKey: "hq0:contract-1", label: "Pick option" },
      { state: "both", chatKey: "hq0:dual-1", label: "Mixed" },
    ],
  });

  const pending = registry.get(pendingAtom);
  const bbReqs = pending.filter((r) => r.threadKey === "hq0:borderbreak-1");
  const cfReqs = pending.filter((r) => r.threadKey === "hq0:contract-1");
  const dualReqs = pending.filter((r) => r.threadKey === "hq0:dual-1");

  assert.deepEqual(bbReqs.map((r) => r.kind), ["widget_approval"]);
  assert.deepEqual(cfReqs.map((r) => r.kind), ["widget_attention"]);
  assert.deepEqual(dualReqs.map((r) => r.kind).sort(), ["widget_approval", "widget_attention"]);

  pendingAtom.dispose?.();
});

test("mo-c00mpg / mo-m3t8oc: sidebar attention icons use exact native cutout SVGs + theme classes and support native renderIcon", () => {
  assert.equal(classifySidebarAttention({ hasApproval: true, hasInput: false }), "approval");
  assert.equal(classifySidebarAttention({ hasApproval: false, hasInput: true }), "input");
  assert.equal(classifySidebarAttention({ hasApproval: true, hasInput: true }), "both");
  assert.equal(classifySidebarAttention({ hasApproval: false, hasInput: false }), "none");

  const approvalNode = renderSidebarAttentionIcons(jsx, { hasApproval: true, hasInput: false });
  assert.equal(approvalNode.props["data-t3-attention-kind"], "approval");
  assert.equal(approvalNode.props.children.length, 1);
  assert.equal(approvalNode.props.children[0].props["data-t3-attention-icon"], "approval");
  assert.ok(approvalNode.props.children[0].props.className.includes("text-warning-foreground"));
  assert.equal(approvalNode.props.children[0].props.children.props.fill, "currentColor");
  assert.ok(approvalNode.props.children[0].props.children.props.className.includes("size-3.5"));

  const inputNode = renderSidebarAttentionIcons(jsx, { hasApproval: false, hasInput: true });
  assert.equal(inputNode.props["data-t3-attention-kind"], "input");
  assert.equal(inputNode.props.children.length, 1);
  assert.equal(inputNode.props.children[0].props["data-t3-attention-icon"], "input");
  assert.ok(inputNode.props.children[0].props.className.includes("text-indigo-600"));
  assert.ok(inputNode.props.children[0].props.className.includes("dark:text-indigo-300"));
  assert.equal(inputNode.props.children[0].props.children.props.fill, "currentColor");
  assert.ok(inputNode.props.children[0].props.children.props.className.includes("size-3.5"));

  const bothNode = renderSidebarAttentionIcons(jsx, {
    hasApproval: true,
    hasInput: true,
    renderIcon: (icon) => jsx("native-icon", { icon }, icon),
  });
  assert.equal(bothNode.props["data-t3-attention-kind"], "both");
  assert.equal(bothNode.props.children.length, 2);
  // Back-to-front / left-to-right stack (mo-18klbe): Blue (input, z=3) underneath, Yellow (approval, z=4) on top/rightmost.
  assert.equal(bothNode.props.children[0].props["data-t3-attention-icon"], "input");
  assert.equal(bothNode.props.children[0].props.children.type, "native-icon");
  assert.equal(bothNode.props.children[0].props.children.props.icon, "input");
  assert.equal(bothNode.props.children[1].props["data-t3-attention-icon"], "approval");
  assert.equal(bothNode.props.children[1].props.children.type, "native-icon");
  assert.equal(bothNode.props.children[1].props.children.props.icon, "approval");
});

test("mo-m3t8oc: sub-thread orchestratorChildRow never renders sibling attention icons outside the inner item", () => {
  const innerItem = jsx("li", { "data-thread-item": "hq0:child-1", children: "Worker" }, "w");
  const row = orchestratorChildRow(jsx, "hq0:orch-1", "hq0:child-1", innerItem, {
    isPending: true,
    hasApproval: true,
    hasInput: true,
  });
  assert.equal(row.props["data-t3-icon-only-status"], "true");
  assert.equal(row.props["data-t3-attention-kind"], "both");
  // The drag wrapper inside orchestratorChildRow must contain ONLY the inner item (no sibling .t3-attention-icons outside it).
  const dragWrap = row.props.children;
  assert.equal(dragWrap.props.children, innerItem);
  const serialized = JSON.stringify(row);
  assert.equal(serialized.includes('"Input"'), false);
  assert.equal(serialized.includes('"Approval"'), false);
  assert.equal(serialized.includes('"t3-attention-icons"'), false);
});

test("mo-c00mpg: thread-chain matching handles approval.subject.thread, lineage, %3A, t3-thread://v2, and isolates unrelated threads", () => {
  const orchId = "mcp:launch:borderbreak-orch";
  const childId = "thread:delegated-task:child-99";
  const unrelatedId = "mcp:launch:other-project";

  const approvalWithLineage = {
    id: "moq-55ufy48q",
    status: "open",
    project: "PsychoZone/Borderbreak",
    approval: {
      title: "Secret read",
      subject: {
        thread: childId,
        lineage: [orchId],
      },
    },
  };
  const questionWithEncodedLink = {
    id: "moq-encoded",
    status: "open",
    project: "PsychoZone/Borderbreak",
    thread_link: `t3-thread://v2/hq0/${encodeURIComponent(childId)}`,
    prompts: [{ id: "p1", prompt: "Choose?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }],
  };
  const questionWithHostContextParent = {
    id: "moq-host-ctx",
    status: "open",
    project: "PsychoZone/Borderbreak",
    host_context: {
      threadId: "thread:delegated-task:grandchild-1",
      parentThreadId: orchId,
    },
    prompts: [{ id: "p1", prompt: "Choose?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }],
  };
  const unrelatedQuestion = {
    id: "moq-unrelated",
    status: "open",
    project: "Org/Other",
    thread_key: `hq1:${unrelatedId}`,
    prompts: [{ id: "p1", prompt: "Other?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }],
  };

  const candidates = extractQuestionThreadCandidates(approvalWithLineage);
  assert.ok(candidates.includes(orchId));
  assert.ok(candidates.includes(childId));

  const matched = filterQuestionsByScope(
    [approvalWithLineage, questionWithEncodedLink, questionWithHostContextParent, unrelatedQuestion],
    {
      scope: "thread",
      environmentId: "hq0",
      threadId: orchId,
      chatKey: `hq0:${orchId}`,
      subtaskThreadKeys: [`hq0:${childId}`],
    },
  );
  const matchedIds = matched.map((q) => q.id).sort();
  assert.deepEqual(matchedIds, ["moq-55ufy48q", "moq-encoded", "moq-host-ctx"]);

  // R1-4a: When issueIds is provided (tree constraint), BOTH questions and approvals
  // matching the thread chain (ancestor, sibling, descendant) remain visible inclusively.
  const matchedWithIssueConstraint = filterQuestionsByScope(
    [
      approvalWithLineage,
      { ...questionWithEncodedLink, issue_id: "mo-abc123" },
      { ...questionWithEncodedLink, id: "moq-descendant-other-issue", issue_id: "mo-other-999" },
      unrelatedQuestion,
    ],
    {
      scope: "thread",
      environmentId: "hq0",
      threadId: orchId,
      chatKey: `hq0:${orchId}`,
      subtaskThreadKeys: [`hq0:${childId}`],
      issueIds: ["mo-abc123"],
    },
  );
  assert.deepEqual(
    matchedWithIssueConstraint.map((q) => q.id).sort(),
    ["moq-55ufy48q", "moq-descendant-other-issue", "moq-encoded"],
  );

  const issues = [
    { id: "mo-run-1", status: "in_progress", thread_link: `t3-thread://v2/hq0/${encodeURIComponent(childId)}` },
    { id: "mo-wait-1", status: "blocked", host_context: { threadId: "child-2", lineage: [orchId] } },
    { id: "mo-other", status: "in_progress", thread_key: `hq1:${unrelatedId}` },
  ];
  const scopedIssues = filterIssuesByScope(issues, {
    scope: "thread",
    environmentId: "hq0",
    threadId: orchId,
    chatKey: `hq0:${orchId}`,
    subtaskThreadKeys: [`hq0:${childId}`],
  });
  assert.deepEqual(scopedIssues.map((i) => i.id).sort(), ["mo-run-1", "mo-wait-1"]);

  const tree = scopeItemsToThreadTree(
    [
      { id: "i1", project: "PsychoZone/Borderbreak", status: "in_progress", agentSessionId: childId },
      { id: "i2", project: "PsychoZone/Borderbreak", status: "blocked", parentId: "i1" },
      { id: "i3", project: "Org/Other", status: "in_progress", agentSessionId: unrelatedId },
    ],
    {
      environmentId: "hq0",
      threadId: orchId,
      chatKey: `hq0:${orchId}`,
      subtaskThreadKeys: [childId],
    },
  );
  assert.deepEqual(tree.items.map((i) => i.id).sort(), ["i1", "i2"]);
});

test("mo-c00mpg R1-1: project-scoped orchestrator matches project:null approval via subject.lineage", () => {
  const orchId = "mcp:launch:borderbreak-orch";
  const childId = "thread:delegated-task:bb-child";
  const approvalNullProject = {
    id: "moq-null-proj-appr",
    status: "open",
    project: null,
    approval: {
      title: "Secret read",
      action: "secret_request",
      subject: {
        thread: childId,
        lineage: [`hq0:${orchId}`],
      },
    },
  };
  const unrelatedNullProject = {
    id: "moq-other-null",
    status: "open",
    project: null,
    thread_key: "hq0:mcp:launch:other-orch",
    prompts: [{ id: "p1", prompt: "Other?", options: [{ id: "a", label: "A" }] }],
  };
  const projMatch = {
    id: "moq-proj-match",
    status: "open",
    project: "PsychoZone/Borderbreak",
    thread_key: "hq0:mcp:launch:unrelated-in-proj",
    prompts: [{ id: "p1", prompt: "Same proj?", options: [{ id: "a", label: "A" }] }],
  };

  // Without thread context, project:null still stays out of project scope (fail-closed).
  const withoutThread = filterQuestionsByScope(
    [approvalNullProject, unrelatedNullProject, projMatch],
    { scope: "project", projectKey: "PsychoZone/Borderbreak" },
  );
  assert.deepEqual(withoutThread.map((q) => q.id), ["moq-proj-match"]);

  // With orchestrator thread context, project:null approval matching lineage IS included.
  const withOrchThread = filterQuestionsByScope(
    [approvalNullProject, unrelatedNullProject, projMatch],
    {
      scope: "project",
      projectKey: "PsychoZone/Borderbreak",
      environmentId: "hq0",
      threadId: orchId,
      chatKey: `hq0:${orchId}`,
      subtaskThreadKeys: [`hq0:${childId}`],
    },
  );
  assert.deepEqual(withOrchThread.map((q) => q.id).sort(), ["moq-null-proj-appr", "moq-proj-match"]);
});

test("mo-c00mpg / mo-m3t8oc: orchestratorParentRow and renderOrchestratorTree keep attention icons inside inner row items (never as outside siblings)", () => {
  const parentChild = jsx("li", { "data-thread-item": "hq0:orch-1", children: "Borderbreak Orchestrator" }, "label");
  const parent = orchestratorParentRow(
    jsx,
    "hq0:orch-1",
    parentChild,
    {
      expanded: true,
      childCount: 1,
      hasApproval: true,
      hasInput: true,
    },
  );
  assert.equal(parent.props["data-t3-attention-kind"], "both");
  const parentSerialized = JSON.stringify(parent);
  // Dual icons are rendered inside the native status slot of parentChild, never appended outside as a sibling.
  assert.equal(parentSerialized.includes('"t3-attention-icons"'), false);

  const node = {
    key: "hq0:orch-1",
    visibleChildren: [
      {
        key: "hq0:child-both",
        thread: { id: "child-both", environmentId: "hq0", title: "Worker" },
        children: [],
      },
      {
        key: "hq0:child-appr",
        thread: { id: "child-appr", environmentId: "hq0", title: "Approver" },
        children: [],
      },
    ],
  };
  const group = renderOrchestratorTree(
    jsx,
    "hq0:orch-1",
    node,
    (child) => jsx("li", { "data-thread-item": child.key, children: child.thread.title }, child.key),
    {
      pendingKeys: new Set(["hq0:child-both", "hq0:child-appr"]),
      approvalKeys: new Set(["hq0:child-both", "hq0:child-appr"]),
      inputKeys: new Set(["hq0:child-both"]),
    },
  );
  const children = group.props.children.props.children;
  assert.equal(children.length, 2);
  assert.equal(children[0].props["data-t3-icon-only-status"], "true");
  assert.equal(children[0].props["data-t3-attention-kind"], "both");
  const child0Str = JSON.stringify(children[0]);
  assert.equal(child0Str.includes('"t3-attention-icons"'), false);
  assert.equal(child0Str.includes('"Input"'), false);
  assert.equal(child0Str.includes('"Approval"'), false);

  assert.equal(children[1].props["data-t3-icon-only-status"], "true");
  assert.equal(children[1].props["data-t3-attention-kind"], "approval");
  assert.equal(JSON.stringify(children[1]).includes('"t3-attention-icons"'), false);
});

test("mo-c00mpg R1-4: collectThreadChainKeys gathers ancestors, descendants, and siblings while respecting env boundaries", () => {
  const shells = [
    { environmentId: "hq0", id: "mcp:launch:root" },
    { environmentId: "hq0", id: "thread:delegated-task:child-a", parentThreadId: "mcp:launch:root" },
    { environmentId: "hq0", id: "thread:delegated-task:child-b", delegatedFrom: "mcp:launch:root" },
    { environmentId: "hq0", id: "thread:delegated-task:grandchild-a", lineage: { parentThreadId: "thread:delegated-task:child-a" } },
    { environmentId: "hq1", id: "thread:delegated-task:child-a", parentThreadId: "mcp:launch:root" },
    { environmentId: "hq1", id: "mcp:launch:other" },
  ];
  const fromRoot = collectThreadChainKeys(shells, {
    environmentId: "hq0",
    threadId: "mcp:launch:root",
    chatKey: "hq0:mcp:launch:root",
  });
  assert.ok(fromRoot.includes("hq0:mcp:launch:root"));
  assert.ok(fromRoot.includes("hq0:thread:delegated-task:child-a"));
  assert.ok(fromRoot.includes("hq0:thread:delegated-task:child-b"));
  assert.ok(fromRoot.includes("hq0:thread:delegated-task:grandchild-a"));
  assert.equal(fromRoot.includes("hq1:thread:delegated-task:child-a"), false);
  assert.equal(fromRoot.includes("hq1:mcp:launch:other"), false);

  // Sibling / descendant discovery from child-b finds root, child-a, grandchild-a
  const fromChildB = collectThreadChainKeys(shells, {
    environmentId: "hq0",
    threadId: "thread:delegated-task:child-b",
    chatKey: "hq0:thread:delegated-task:child-b",
  });
  assert.ok(fromChildB.includes("hq0:mcp:launch:root"));
  assert.ok(fromChildB.includes("hq0:thread:delegated-task:child-a"));
  assert.ok(fromChildB.includes("hq0:thread:delegated-task:grandchild-a"));

  // scopeItemsToThreadTree forwards subtaskThreadKeys so child running/waiting tasks match
  const tree = scopeItemsToThreadTree(
    [
      { id: "run-child", project: "Org/Repo", status: "in_progress", agentSessionId: "hq0:thread:delegated-task:child-a" },
      { id: "wait-grand", project: "Org/Repo", status: "blocked", leaseThreadLink: "t3-thread://v2/hq0/thread%3Adelegated-task%3Agrandchild-a" },
      { id: "other-env", project: "Org/Repo", status: "in_progress", agentSessionId: "hq1:thread:delegated-task:child-a" },
    ],
    {
      environmentId: "hq0",
      threadId: "mcp:launch:root",
      chatKey: "hq0:mcp:launch:root",
      subtaskThreadKeys: fromRoot,
    },
  );
  assert.deepEqual(tree.items.map((i) => i.id).sort(), ["run-child", "wait-grand"]);
});

test("mo-c00mpg R1-5: environment isolation never matches envA:thread1 against envB:thread1", () => {
  const sharedId = "thread-same-id";
  const envBQuestion = {
    id: "moq-envb",
    status: "open",
    project: "Org/Repo",
    thread_key: `envB:${sharedId}`,
    prompts: [{ id: "p1", prompt: "EnvB?", options: [{ id: "a", label: "A" }] }],
  };
  const envBLinkQuestion = {
    id: "moq-envb-link",
    status: "open",
    project: "Org/Repo",
    thread_link: `t3-thread://v2/envB/${sharedId}`,
    prompts: [{ id: "p1", prompt: "EnvB link?", options: [{ id: "a", label: "A" }] }],
  };
  const envAQuestion = {
    id: "moq-enva",
    status: "open",
    project: "Org/Repo",
    thread_key: `envA:${sharedId}`,
    prompts: [{ id: "p1", prompt: "EnvA?", options: [{ id: "a", label: "A" }] }],
  };
  const bareQuestion = {
    id: "moq-bare",
    status: "open",
    project: "Org/Repo",
    thread_key: sharedId,
    prompts: [{ id: "p1", prompt: "Bare?", options: [{ id: "a", label: "A" }] }],
  };

  const matched = filterQuestionsByScope(
    [envBQuestion, envBLinkQuestion, envAQuestion, bareQuestion],
    {
      scope: "thread",
      environmentId: "envA",
      threadId: sharedId,
      chatKey: `envA:${sharedId}`,
    },
  );
  assert.deepEqual(matched.map((q) => q.id).sort(), ["moq-bare", "moq-enva"]);

  const issues = [
    { id: "iss-enva", status: "in_progress", thread_key: `envA:${sharedId}` },
    { id: "iss-envb", status: "in_progress", thread_key: `envB:${sharedId}` },
    { id: "iss-envb-link", status: "blocked", thread_link: `t3-thread://v2/envB/${sharedId}` },
    { id: "iss-bare", status: "blocked", thread_key: sharedId },
  ];
  const scopedIssues = filterIssuesByScope(issues, {
    scope: "thread",
    environmentId: "envA",
    threadId: sharedId,
    chatKey: `envA:${sharedId}`,
  });
  assert.deepEqual(scopedIssues.map((i) => i.id).sort(), ["iss-bare", "iss-enva"]);
});

test("mo-c00mpg R2-4a: ancestor, sibling, and descendant questions stay visible when issueIds are supplied", () => {
  const rootId = "mcp:launch:orch-root";
  const siblingId = "thread:delegated-task:sibling-1";
  const selfId = "thread:delegated-task:worker-self";
  const descendantId = "thread:delegated-task:grandchild-1";
  const unrelatedId = "thread:delegated-task:unrelated-99";

  const ancestorQ = {
    id: "moq-ancestor",
    status: "open",
    project: "Org/Repo",
    thread_key: `hq0:${rootId}`,
    prompts: [{ id: "p1", prompt: "Ancestor?", options: [{ id: "a", label: "A" }] }],
  };
  const siblingQ = {
    id: "moq-sibling",
    status: "open",
    project: "Org/Repo",
    thread_key: `hq0:${siblingId}`,
    prompts: [{ id: "p1", prompt: "Sibling?", options: [{ id: "a", label: "A" }] }],
  };
  const descendantQ = {
    id: "moq-descendant",
    status: "open",
    project: "Org/Repo",
    thread_key: `hq0:${descendantId}`,
    prompts: [{ id: "p1", prompt: "Descendant?", options: [{ id: "a", label: "A" }] }],
  };
  const unrelatedQ = {
    id: "moq-unrelated",
    status: "open",
    project: "Org/Repo",
    thread_key: `hq0:${unrelatedId}`,
    prompts: [{ id: "p1", prompt: "Unrelated?", options: [{ id: "a", label: "A" }] }],
  };

  // Even when issueIds is non-empty (or empty array from activeTreeIssueIds), all three
  // ancestor, sibling, and descendant questions match inclusively via subtaskThreadKeys.
  const matchedNonEmpty = filterQuestionsByScope(
    [ancestorQ, siblingQ, descendantQ, unrelatedQ],
    {
      scope: "thread",
      environmentId: "hq0",
      threadId: selfId,
      chatKey: `hq0:${selfId}`,
      subtaskThreadKeys: [`hq0:${rootId}`, `hq0:${siblingId}`, `hq0:${descendantId}`],
      issueIds: ["mo-active-1"],
    },
  );
  assert.deepEqual(
    matchedNonEmpty.map((q) => q.id).sort(),
    ["moq-ancestor", "moq-descendant", "moq-sibling"],
  );

  const matchedEmptyIssueIds = filterQuestionsByScope(
    [ancestorQ, siblingQ, descendantQ, unrelatedQ],
    {
      scope: "thread",
      environmentId: "hq0",
      threadId: selfId,
      chatKey: `hq0:${selfId}`,
      subtaskThreadKeys: [`hq0:${rootId}`, `hq0:${siblingId}`, `hq0:${descendantId}`],
      issueIds: [],
    },
  );
  assert.deepEqual(
    matchedEmptyIssueIds.map((q) => q.id).sort(),
    ["moq-ancestor", "moq-descendant", "moq-sibling"],
  );
});

test("mo-c00mpg R2-5: scopeItemsToThreadTree never leaks environment B active/waiting tasks into environment A via bare-ID fallback", () => {
  const sharedTid = "mcp:launch:same-thread-id";
  const encodedTid = encodeURIComponent(sharedTid);

  const envAActive = {
    id: "task-envA-active",
    project: "Org/Repo",
    status: "in_progress",
    leaseThreadLink: `t3-thread://v2/envA/${encodedTid}`,
    agentSessionId: sharedTid,
  };
  const envBActiveViaLink = {
    id: "task-envB-active-link",
    project: "Org/Repo",
    status: "in_progress",
    leaseThreadLink: `t3-thread://v2/envB/${encodedTid}`,
  };
  const envBWaitingViaLinkAndBareSession = {
    id: "task-envB-waiting-mixed",
    project: "Org/Repo",
    status: "blocked",
    leaseThreadLink: `t3-thread://v2/envB/${encodedTid}`,
    agentSessionId: sharedTid,
  };
  const envBWaitingViaEnvField = {
    id: "task-envB-waiting-envfield",
    project: "Org/Repo",
    status: "blocked",
    environmentId: "envB",
    agentSessionId: sharedTid,
  };
  const envBActiveHttpLink = {
    id: "task-envB-active-http",
    project: "Org/Repo",
    status: "in_progress",
    leaseThreadLink: `https://t3.example.test/threads/envB/${encodedTid}`,
  };
  const bareOnlyTask = {
    id: "task-bare-only",
    project: "Org/Repo",
    status: "blocked",
    agentSessionId: sharedTid,
  };

  const tree = scopeItemsToThreadTree(
    [
      envAActive,
      envBActiveViaLink,
      envBWaitingViaLinkAndBareSession,
      envBWaitingViaEnvField,
      envBActiveHttpLink,
      bareOnlyTask,
    ],
    {
      environmentId: "envA",
      threadId: sharedTid,
      chatKey: `envA:${sharedTid}`,
    },
  );
  assert.deepEqual(
    tree.items.map((item) => item.id).sort(),
    ["task-bare-only", "task-envA-active"],
  );
});
