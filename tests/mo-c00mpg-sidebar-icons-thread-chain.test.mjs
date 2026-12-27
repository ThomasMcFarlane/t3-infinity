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
} from "../src/sidebar-sections.js";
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

test("mo-c00mpg: sidebar attention icons render shield for approval, question for input, and both stacked", () => {
  assert.equal(classifySidebarAttention({ hasApproval: true, hasInput: false }), "approval");
  assert.equal(classifySidebarAttention({ hasApproval: false, hasInput: true }), "input");
  assert.equal(classifySidebarAttention({ hasApproval: true, hasInput: true }), "both");
  assert.equal(classifySidebarAttention({ hasApproval: false, hasInput: false }), "none");

  const approvalNode = renderSidebarAttentionIcons(jsx, { hasApproval: true, hasInput: false });
  assert.equal(approvalNode.props["data-t3-attention-kind"], "approval");
  assert.equal(approvalNode.props.children.length, 1);
  assert.equal(approvalNode.props.children[0].props["data-t3-attention-icon"], "approval");

  const inputNode = renderSidebarAttentionIcons(jsx, { hasApproval: false, hasInput: true });
  assert.equal(inputNode.props["data-t3-attention-kind"], "input");
  assert.equal(inputNode.props.children.length, 1);
  assert.equal(inputNode.props.children[0].props["data-t3-attention-icon"], "input");

  const bothNode = renderSidebarAttentionIcons(jsx, { hasApproval: true, hasInput: true });
  assert.equal(bothNode.props["data-t3-attention-kind"], "both");
  assert.equal(bothNode.props.children.length, 2);
  assert.equal(bothNode.props.children[0].props["data-t3-attention-icon"], "approval");
  assert.equal(bothNode.props.children[1].props["data-t3-attention-icon"], "input");
});

test("mo-c00mpg: sub-thread orchestratorChildRow sets icon-only attribute and never renders 'Input' text label", () => {
  const row = orchestratorChildRow(jsx, "hq0:orch-1", "hq0:child-1", jsx("span", { children: "Worker" }, "w"), {
    isPending: true,
    hasApproval: true,
    hasInput: true,
  });
  assert.equal(row.props["data-t3-icon-only-status"], "true");
  assert.equal(row.props["data-t3-attention-kind"], "both");
  const serialized = JSON.stringify(row);
  assert.equal(serialized.includes('"Input"'), false);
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

  // When issueIds is provided (tree constraint), approvals in descendant thread chains still match,
  // while non-approval questions outside active issue IDs remain fail-closed unless linked by issue_id.
  const matchedWithIssueConstraint = filterQuestionsByScope(
    [
      approvalWithLineage,
      { ...questionWithEncodedLink, issue_id: "mo-abc123" },
      { ...questionWithEncodedLink, id: "moq-stale-child-q", issue_id: "mo-closed-999" },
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
  assert.deepEqual(matchedWithIssueConstraint.map((q) => q.id).sort(), ["moq-55ufy48q", "moq-encoded"]);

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
