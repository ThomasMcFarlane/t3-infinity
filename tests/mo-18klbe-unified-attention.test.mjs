import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createTrialPendingAtom, hasOpenPendingQuestion } from "../src/pending-requests.js";
import { WIDGET_PROTOCOL, createWidgetAttentionStore } from "../src/widget-attention.mjs";
import {
  PILL_TABS,
  buildAdrAttentionItems,
  buildQuestionAttentionItems,
  selectDefaultPillTab,
} from "../src/native-bottom-pill.mjs";
import {
  applySectionSortMode,
  classifySidebarAttention,
  getSidebarAttentionRank,
  partitionSidebarThreads,
  renderSidebarAttentionIcons,
  sidebarRequestKeys,
} from "../src/sidebar-sections.js";
import { sortMobileSidebarThreads } from "../src/mobile-sidebar-parity.mjs";

const jsx = (type, props, key) => ({ type, props, key });
const keyOf = (ref) => `${ref.environmentId}:${ref.threadId}`;

function createPendingFixture(t, initialShells, knownEnvs = ["hq0", "hq1"]) {
  const atom = (value) => ({ value });
  const get = (token) => (typeof token.value === "function" ? token.value(get) : token.value);
  const registry = { get, set(token, value) { token.value = value; } };
  const shells = atom(initialShells);
  const connected = atom(knownEnvs);
  const detail = atom(null);
  const store = createWidgetAttentionStore({ storage: null });
  const pending = createTrialPendingAtom(
    atom,
    registry,
    shells,
    connected,
    () => detail,
    atom(knownEnvs),
    store,
    null,
    null,
  );
  t.after(() => pending.dispose());
  return {
    shells,
    connected,
    store,
    read: () => get(pending),
    send(sourceId, items, mode = "replace") {
      store.applyMessage(sourceId, {
        protocol: WIDGET_PROTOCOL,
        type: "t3:widget_attention",
        items,
        mode,
      });
    },
  };
}

test("mo-18klbe: bottom pill order is Green (ready_for_test), Purple (adr), Blue (input), Yellow (approval)", () => {
  assert.deepEqual(PILL_TABS, ["own", "waiting", "ready_for_test", "adr", "input", "approval"]);

  const pillBarPath = path.resolve("mobile/overlay/apps/mobile/src/features/infinity/PillBar.tsx");
  const pillBarSrc = fs.readFileSync(pillBarPath, "utf8");
  assert.match(
    pillBarSrc,
    /const\s+segments\s*=\s*\["waiting",\s*"ready_for_test",\s*"adr",\s*"input",\s*"approval"\]\s+as\s+const;/,
  );

  const webSrc = fs.readFileSync(path.resolve("src/native-bottom-pill.mjs"), "utf8");
  const idxRft = webSrc.indexOf('key = "tab-ready-for-test"');
  const idxRftAlt = webSrc.indexOf('"tab-ready-for-test"');
  const idxAdr = webSrc.indexOf('"tab-adr"');
  const idxInput = webSrc.indexOf('"tab-input"');
  const idxApproval = webSrc.indexOf('"tab-approval"');
  assert.ok((idxRft >= 0 ? idxRft : idxRftAlt) < idxAdr, "ready_for_test must precede adr");
  assert.ok(idxAdr < idxInput, "adr must precede input");
  assert.ok(idxInput < idxApproval, "input must precede approval");
});

test("mo-18klbe: sidebar float-to-top sorting ranks Yellow > Blue > Purple > Green with multi-bucket tie-breaking", () => {
  assert.equal(getSidebarAttentionRank({ hasApproval: true }), 1);
  assert.equal(getSidebarAttentionRank({ hasInput: true }), 2);
  assert.equal(getSidebarAttentionRank({ hasAdr: true }), 3);
  assert.equal(getSidebarAttentionRank({ hasReadyForTest: true }), 4);
  assert.equal(getSidebarAttentionRank({}), 5);

  const items = [
    { key: "hq0:idle", thread: { environmentId: "hq0", id: "idle", title: "Idle", updatedAt: 500 } },
    { key: "hq0:rft", thread: { environmentId: "hq0", id: "rft", title: "RFT", updatedAt: 400 } },
    { key: "hq0:adr", thread: { environmentId: "hq0", id: "adr", title: "ADR", updatedAt: 300 } },
    { key: "hq0:q-only", thread: { environmentId: "hq0", id: "q-only", title: "Question", updatedAt: 200 } },
    { key: "hq0:q-adr", thread: { environmentId: "hq0", id: "q-adr", title: "Question+ADR", updatedAt: 150 } },
    { key: "hq0:appr-only", thread: { environmentId: "hq0", id: "appr-only", title: "Approval", updatedAt: 100 } },
    { key: "hq0:all-four", thread: { environmentId: "hq0", id: "all-four", title: "All Four", updatedAt: 50 } },
  ];
  const attentionKeys = {
    approval: new Set(["hq0:appr-only", "hq0:all-four"]),
    input: new Set(["hq0:q-only", "hq0:q-adr", "hq0:all-four"]),
    adr: new Set(["hq0:adr", "hq0:q-adr", "hq0:all-four"]),
    readyForTest: new Set(["hq0:rft", "hq0:all-four"]),
  };

  for (const sortMode of ["custom", "status"]) {
    const sorted = applySectionSortMode(items, "orchestrators", {
      sortMode,
      sectionSortModes: {},
      pinnedThreads: {},
      threadOrder: {},
      attentionKeys,
    });
    assert.deepEqual(
      sorted.map((x) => x.key),
      [
        "hq0:all-four",
        "hq0:appr-only",
        "hq0:q-adr",
        "hq0:q-only",
        "hq0:adr",
        "hq0:rft",
        "hq0:idle",
      ],
      `sortMode=${sortMode} must float Yellow > Blue > Purple > Green with multi-bucket tie-breaking`,
    );
  }
});

test("mo-18klbe: Android/mobile sidebar parity sorts Yellow > Blue > Purple > Green", () => {
  const sorted = sortMobileSidebarThreads([
    { environmentId: "hq0", id: "idle", title: "Idle", updatedAt: 500 },
    { environmentId: "hq0", id: "rft", title: "RFT", hasPendingReadyForTest: true, updatedAt: 400 },
    { environmentId: "hq0", id: "adr", title: "ADR", hasPendingAdrs: true, updatedAt: 300 },
    { environmentId: "hq0", id: "q", title: "Question", hasPendingUserInput: true, updatedAt: 200 },
    { environmentId: "hq0", id: "appr", title: "Approval", hasPendingApprovals: true, updatedAt: 100 },
  ], "status");
  assert.deepEqual(
    sorted.map((t) => t.id),
    ["appr", "q", "adr", "rft", "idle"],
  );
});

test("mo-18klbe: stacked sidebar icons render back-to-front Green -> Purple -> Blue -> Yellow with ascending z-index", () => {
  assert.equal(
    classifySidebarAttention({ hasApproval: true, hasInput: true, hasAdr: true, hasReadyForTest: true }),
    "approval+input+adr+ready_for_test",
  );
  const stack = renderSidebarAttentionIcons(jsx, {
    hasApproval: true,
    hasInput: true,
    hasAdr: true,
    hasReadyForTest: true,
  });
  assert.equal(stack.props.children.length, 4);
  assert.deepEqual(
    stack.props.children.map((c) => c.props["data-t3-attention-icon"]),
    ["ready_for_test", "adr", "input", "approval"],
  );
  assert.deepEqual(
    stack.props.children.map((c) => c.props.style.zIndex),
    [1, 2, 3, 4],
  );
});

test("mo-18klbe: HoardDB ephemeral child-pod approval (agent-run-8444a4dcef) bubbles to HoardDB orchestrator", (t) => {
  const hoardDbOrch = {
    environmentId: "hq0",
    id: "hoarddb-orch",
    title: "HoardDB Orchestrator",
    projectId: "proj-hoarddb",
    projectName: "DynacomSolutions/HoardDB",
    updatedAt: 1000,
  };
  const f = createPendingFixture(t, [hoardDbOrch], ["hq0"]);

  const approvalQuestion = {
    id: "moq-hoarddb-raise",
    status: "open",
    title: "Raise pod resources for agent-run-8444a4dcef",
    project: "HoardDB",
    thread_key: "hq0:agent-run-8444a4dcef",
    approval: {
      action: "pod_raise",
      source: "agent-resource-broker",
      subject: {
        thread: "hq0:agent-run-8444a4dcef",
        lineage: ["hq0:hoarddb-orch", "hq0:agent-run-8444a4dcef"],
      },
    },
  };
  const items = buildQuestionAttentionItems([approvalQuestion]);
  assert.equal(items.length, 1);
  assert.equal(items[0].state, "needs_approval");
  assert.deepEqual(items[0].lineageKeys, ["hq0:agent-run-8444a4dcef", "hq0:hoarddb-orch"]);

  f.send("momento-questions", items);
  const requests = f.read();
  assert.ok(requests.length >= 1, "HoardDB approval must not be dropped when child pod shell is missing");
  const keys = sidebarRequestKeys(requests, keyOf);
  assert.ok(keys.approval.has("hq0:hoarddb-orch"), "HoardDB orchestrator must receive the yellow approval badge");
});

test("mo-18klbe: proposed ADRs and ready_for_test questions populate separate sidebar attention buckets", (t) => {
  const orch = {
    environmentId: "hq0",
    id: "orch-1",
    title: "Cluster Orchestrator",
    projectId: "proj-cluster",
    projectName: "DynacomSolutions/cluster",
    updatedAt: 1000,
  };
  const f = createPendingFixture(t, [orch], ["hq0"]);

  const rftQuestion = {
    id: "moq-rft-1",
    status: "open",
    kind: "sign_off",
    title: "Ready for test: verify dark mode",
    thread_key: "hq0:orch-1",
    prompts: [{ id: "p1", question: "Does it look right?" }],
  };
  const qItems = buildQuestionAttentionItems([rftQuestion]);
  const adrItems = buildAdrAttentionItems([
    { id: "adr-1", status: "proposed", title: "Use HoardDB for agent cache", thread_key: "hq0:orch-1" },
    { id: "adr-2", status: "accepted", title: "Old accepted ADR", thread_key: "hq0:orch-1" },
  ]);
  assert.equal(adrItems.length, 1);
  assert.equal(adrItems[0].itemKind, "adr");

  f.send("momento-questions", qItems);
  f.send("momento-adrs", adrItems);
  const keys = sidebarRequestKeys(f.read(), keyOf);
  assert.ok(keys.readyForTest.has("hq0:orch-1"));
  assert.ok(keys.adr.has("hq0:orch-1"));
});

test("mo-18klbe R2 Blocker 1 & 2: partitionSidebarThreads and alphabetical mode float Yellow > Blue > Purple > Green", () => {
  const th = (id, title, extra = {}) => ({
    environmentId: "h",
    id,
    title,
    projectId: "p-" + id,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  });
  const threads = [
    th("idle-a", "Alpha idle", { updatedAt: 950 }),
    th("rft", "Beta rft", { updatedAt: 900 }),
    th("adr", "Gamma adr", { updatedAt: 850 }),
    th("input", "Delta input", { updatedAt: 800 }),
    th("appr", "Zeta appr", { updatedAt: 100 }),
    th("idle-b", "Epsilon idle", { updatedAt: 50 }),
  ];
  const attentionKeys = {
    approval: new Set(["h:appr"]),
    input: new Set(["h:input"]),
    adr: new Set(["h:adr"]),
    readyForTest: new Set(["h:rft"]),
  };
  const pendingKeys = new Set(["h:appr", "h:input", "h:adr", "h:rft"]);
  const assignments = Object.fromEntries(threads.map((t) => [`h:${t.id}`, "g"]));

  for (const mode of ["custom", "status", "alphabetical"]) {
    const r = partitionSidebarThreads({
      active: threads,
      allThreads: threads,
      connectedEnvironmentIds: ["h"],
      pendingKeys,
      attentionKeys,
      customGroups: { groups: [{ id: "g", name: "Orchestrators", expanded: true }], assignments },
      sectionOrder: ["custom:g", "pending", "orchestrators", "working", "everything"],
      pinnedSections: [],
      sectionSortModes: { "custom:g": mode },
      pinnedThreads: {},
      threadOrder: {},
      getKey: (t) => `${t.environmentId}:${t.id}`,
    });
    const order = (r.customGroupThreads.get("g") ?? []).map((e) => e.key);
    assert.deepEqual(
      order.slice(0, 4),
      ["h:appr", "h:input", "h:adr", "h:rft"],
      `custom group above Pending in mode=${mode} must order Yellow > Blue > Purple > Green`,
    );
    if (mode === "alphabetical") {
      assert.deepEqual(order.slice(4), ["h:idle-a", "h:idle-b"]);
    }
  }

  // keepPendingInGroup also ranks floated items by bucket importance.
  const keepPendingResult = partitionSidebarThreads({
    active: threads,
    allThreads: threads,
    connectedEnvironmentIds: ["h"],
    pendingKeys,
    attentionKeys,
    customGroups: {
      groups: [{ id: "g", name: "Team", expanded: true, keepPendingInGroup: true }],
      assignments,
    },
    sectionOrder: ["pending", "custom:g", "orchestrators", "working", "everything"],
    pinnedSections: [],
    sectionSortModes: { "custom:g": "custom" },
    pinnedThreads: {},
    threadOrder: {},
    getKey: (t) => `${t.environmentId}:${t.id}`,
  });
  assert.deepEqual(
    (keepPendingResult.customGroupThreads.get("g") ?? []).slice(0, 4).map((e) => e.key),
    ["h:appr", "h:input", "h:adr", "h:rft"],
  );
});

test("mo-18klbe R2 Blocker 5: hasOpenPendingQuestion blocks settle for sign_off (widget_ready_for_test) and proposed ADR (widget_adr)", (t) => {
  const orch = {
    environmentId: "h",
    id: "orch",
    title: "HoardDB Orchestrator",
    projectId: "ph",
    projectName: "DynacomSolutions/HoardDB",
    updatedAt: 1000,
  };
  const f = createPendingFixture(t, [orch], ["h"]);

  f.send("momento-questions", buildQuestionAttentionItems([{
    id: "q-rft",
    status: "open",
    kind: "sign_off",
    title: "Ready for test: verify fix",
    thread_key: "h:orch",
    prompts: [{ id: "p", question: "ok?" }],
  }]));
  const rftRequests = f.read();
  assert.deepEqual(rftRequests.map((x) => x.kind), ["widget_ready_for_test"]);
  assert.equal(hasOpenPendingQuestion("h:orch"), true, "settle guard must block when open sign_off exists");

  f.send("momento-questions", []);
  f.send("momento-adrs", buildAdrAttentionItems([{
    id: "adr-1",
    status: "proposed",
    title: "Proposed ADR",
    thread_key: "h:orch",
  }]));
  const adrRequests = f.read();
  assert.deepEqual(adrRequests.map((x) => x.kind), ["widget_adr"]);
  assert.equal(hasOpenPendingQuestion("h:orch"), true, "settle guard must block when proposed ADR exists");
});

test("mo-18klbe R2 Blocker 6: nearest ancestor, no cross-org leakage, no unrelated fallback, unique bare-name mapping", (t) => {
  const q = (project, extra = {}) => ({
    id: "a1",
    status: "open",
    title: "Raise",
    project,
    thread_key: "h:agent-run-8444a4dcef",
    approval: {
      action: "pod_raise",
      source: "agent-resource-broker",
      subject: { thread: "h:agent-run-8444a4dcef", ...extra },
    },
  });
  const orch = {
    environmentId: "h",
    id: "orch",
    title: "HoardDB Orchestrator",
    projectId: "ph",
    projectName: "DynacomSolutions/HoardDB",
    updatedAt: 1000,
  };

  // (a) Bare project name with no lineage maps to unique live HoardDB orchestrator
  {
    const f = createPendingFixture(t, [orch], ["h"]);
    f.send("momento-questions", buildQuestionAttentionItems([q("HoardDB")]));
    const keys = sidebarRequestKeys(f.read(), keyOf);
    assert.deepEqual([...keys.approval], ["h:orch"]);
  }

  // (b) Ambiguous bare project name across two orgs does not leak to either
  {
    const orgBOrch = {
      environmentId: "h",
      id: "orch-b",
      title: "HoardDB Orchestrator",
      projectId: "pb",
      projectName: "OrgB/HoardDB",
      updatedAt: 900,
    };
    const f = createPendingFixture(t, [orch, orgBOrch], ["h"]);
    f.send("momento-questions", buildQuestionAttentionItems([q("HoardDB")]));
    const keys = sidebarRequestKeys(f.read(), keyOf);
    assert.deepEqual([...keys.approval], []);
  }

  // (c) No orchestrator: never fall through to an unrelated live thread
  {
    const random = {
      environmentId: "h",
      id: "random",
      title: "Fix typo",
      projectId: "ph",
      projectName: "DynacomSolutions/HoardDB",
      updatedAt: 5,
    };
    const f = createPendingFixture(t, [random], ["h"]);
    f.send("momento-questions", buildQuestionAttentionItems([q("DynacomSolutions/HoardDB")]));
    const keys = sidebarRequestKeys(f.read(), keyOf);
    assert.deepEqual([...keys.approval], []);
  }

  // (d) Lineage naming an unrelated OrgB thread never leaks to OrgB
  {
    const other = {
      environmentId: "h",
      id: "other",
      title: "OrgB Orchestrator",
      projectId: "pb",
      projectName: "OrgB/secret",
      updatedAt: 5,
    };
    const f = createPendingFixture(t, [orch, other], ["h"]);
    f.send("momento-questions", buildQuestionAttentionItems([
      q("DynacomSolutions/HoardDB", { lineage: ["h:other", "h:orch"] }),
    ]));
    const keys = sidebarRequestKeys(f.read(), keyOf);
    assert.deepEqual([...keys.approval], ["h:orch"]);
  }

  // (e) Leaf-first broker lineage [child, worker, orch, inbox] (with or without project) picks nearest live ancestor (worker)
  {
    const worker = {
      environmentId: "h",
      id: "worker",
      title: "HoardDB Worker",
      projectId: "ph",
      projectName: "DynacomSolutions/HoardDB",
      updatedAt: 2000,
    };
    const inbox = {
      environmentId: "h",
      id: "inbox",
      title: "Inbox",
      projectId: "px",
      projectName: "DynacomSolutions/inbox",
      updatedAt: 5,
    };
    const fNoProj = createPendingFixture(t, [worker, orch, inbox], ["h"]);
    fNoProj.send("momento-questions", buildQuestionAttentionItems([
      q(undefined, { lineage: ["h:agent-run-8444a4dcef", "h:worker", "h:orch", "h:inbox"] }),
    ]));
    assert.deepEqual([...sidebarRequestKeys(fNoProj.read(), keyOf).approval], ["h:worker"]);

    const fWithProj = createPendingFixture(t, [worker, orch, inbox], ["h"]);
    fWithProj.send("momento-questions", buildQuestionAttentionItems([
      q("DynacomSolutions/HoardDB", {
        lineage_links: [
          { thread_id: "h:agent-run-8444a4dcef", title: "Child" },
          { thread_id: "h:worker", title: "Worker" },
          { thread_id: "h:orch", title: "HoardDB Orchestrator" },
          { thread_id: "h:inbox", title: "Inbox" },
        ],
      }),
    ]));
    assert.deepEqual([...sidebarRequestKeys(fWithProj.read(), keyOf).approval], ["h:worker"]);

    // (f) parent_thread_id + root_thread_id picks nearest ancestor (worker), not root (orch)
    const fParentRoot = createPendingFixture(t, [worker, orch], ["h"]);
    fParentRoot.send("momento-questions", buildQuestionAttentionItems([
      q("DynacomSolutions/HoardDB", {
        parent_thread_id: "h:worker",
        root_thread_id: "h:orch",
      }),
    ]));
    assert.deepEqual([...sidebarRequestKeys(fParentRoot.read(), keyOf).approval], ["h:worker"]);

    // (g) Root-first lineage_links [inbox, orch, worker, child] still picks nearest ancestor (worker) on Desktop
    const fRootFirstLinks = createPendingFixture(t, [worker, orch, inbox], ["h"]);
    fRootFirstLinks.send("momento-questions", buildQuestionAttentionItems([
      q("DynacomSolutions/HoardDB", {
        lineage_links: [
          { thread_id: "h:inbox", title: "Inbox" },
          { thread_id: "h:orch", title: "HoardDB Orchestrator" },
          { thread_id: "h:worker", title: "Worker" },
          { thread_id: "h:agent-run-8444a4dcef", title: "Child" },
        ],
      }),
    ]));
    assert.deepEqual([...sidebarRequestKeys(fRootFirstLinks.read(), keyOf).approval], ["h:worker"]);
  }
});

test("mo-18klbe R2 Should-Fix 5: selectDefaultPillTab aligns with Android precedence (approval -> input -> adr -> ready_for_test)", () => {
  assert.equal(selectDefaultPillTab({ approvalCount: 1, questionCount: 2, adrCount: 3, readyForTestCount: 4 }), "approval");
  assert.equal(selectDefaultPillTab({ approvalCount: 0, questionCount: 2, adrCount: 3, readyForTestCount: 4 }), "input");
  assert.equal(selectDefaultPillTab({ approvalCount: 0, questionCount: 0, adrCount: 3, readyForTestCount: 4 }), "adr");
  assert.equal(selectDefaultPillTab({ approvalCount: 0, questionCount: 0, adrCount: 0, readyForTestCount: 4 }), "ready_for_test");
});
