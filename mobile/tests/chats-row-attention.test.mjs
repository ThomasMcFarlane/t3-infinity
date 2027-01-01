import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  extractThreadIdFromLink,
  hasConflictingQuestionEnvs,
  isApprovalQuestion,
  isQuestionExpired,
  isReadyForTestQuestion,
  parseThreadRef,
} from "../../src/momento-api-client.mjs";
import { parseT3ThreadHref } from "../../src/t3-composer-bridge.mjs";
import {
  buildThreadAttentionIndex,
  buildThreadAttentionMap,
  classifyRowAttention,
  formatRowAttentionLabel,
  resolveThreadRowAttention,
} from "../overlay/apps/mobile/src/features/infinity/rowAttention.ts";

const deps = {
  extractThreadIdFromLink,
  hasConflictingQuestionEnvs,
  isApprovalQuestion,
  isQuestionExpired,
  isReadyForTestQuestion,
  parseThreadRef,
  parseT3ThreadHref,
};

const mobileRoot = fileURLToPath(new URL("..", import.meta.url));
const patch02 = readFileSync(join(mobileRoot, "patches/02-native-attention.patch"), "utf8");
const patch06 = readFileSync(join(mobileRoot, "patches/06-chats-row-attention.patch"), "utf8");
const badgesSource = readFileSync(
  join(mobileRoot, "overlay/apps/mobile/src/features/infinity/ThreadRowAttentionBadges.tsx"),
  "utf8",
);

test("02-native-attention.patch removes InfinityPill from HomeRouteScreen and keeps it in ThreadDetailScreen", () => {
  const [homeSection, detailSection] = patch02.split("--- a/apps/mobile/src/features/threads/ThreadDetailScreen.tsx");
  assert.ok(homeSection, "HomeRouteScreen diff section must exist");
  assert.ok(detailSection, "ThreadDetailScreen diff section must exist");
  assert.doesNotMatch(homeSection, /InfinityPill/, "HomeRouteScreen must not import or mount InfinityPill");
  assert.match(homeSection, /<UnofficialNotice dismissible/, "HomeRouteScreen keeps UnofficialNotice");
  assert.match(detailSection, /<InfinityPill\b/, "ThreadDetailScreen must still mount InfinityPill");
});

test("06-chats-row-attention.patch wires live attention map into HomeScreen and ThreadListRow", () => {
  assert.match(patch06, /useMomentoThreadAttentionMap/);
  assert.match(patch06, /attention=\{threadAttentionMap\.get\(threadKey\) \?\? null\}/);
  assert.match(patch06, /<ThreadRowAttentionBadges attention=\{props\.attention\} selected=\{selected\} \/>/);
});

test("classifyRowAttention maps input, approval, both, and none", () => {
  assert.equal(classifyRowAttention({ totalInput: 0, totalApproval: 0 }), "none");
  assert.equal(classifyRowAttention({ totalInput: 1, totalApproval: 0 }), "input");
  assert.equal(classifyRowAttention({ totalInput: 0, totalApproval: 2 }), "approval");
  assert.equal(classifyRowAttention({ totalInput: 1, totalApproval: 1 }), "both");
});

test("buildThreadAttentionMap indexes direct input, approval, both, closed/expired, and child rollup", () => {
  const now = Date.parse("2026-12-29T00:00:00Z");
  const threads = [
    { environmentId: "hq0", id: "parent-1" },
    {
      environmentId: "hq1",
      id: "child-1",
      delegatedFrom: { environmentId: "hq0", threadId: "parent-1" },
    },
    {
      environmentId: "hq0",
      id: "sub-1",
      lineage: { parentThreadId: "parent-1" },
    },
    { environmentId: "hq0", id: "input-only" },
    { environmentId: "hq0", id: "approval-only" },
    { environmentId: "hq0", id: "both-row" },
    { environmentId: "hq0", id: "quiet-row" },
  ];

  const questions = [
    {
      id: "q-input",
      status: "open",
      thread_key: "hq0:input-only",
      prompts: [{ id: "p1", prompt: "Which branch?" }],
    },
    {
      id: "q-approval",
      status: "open",
      thread_key: "hq0:approval-only",
      approval: { action: "deploy" },
    },
    {
      id: "q-both-1",
      status: "open",
      thread_key: "hq0:both-row",
      prompts: [{ id: "p1", prompt: "Pick one" }],
    },
    {
      id: "q-both-2",
      status: "open",
      thread_key: "hq0:both-row",
      approval: { action: "grant" },
    },
    {
      id: "q-child-approval",
      status: "open",
      thread_key: "hq1:child-1",
      approval: { action: "ssh" },
    },
    {
      id: "q-sub-input",
      status: "open",
      thread_key: "hq0:sub-1",
      prompts: [{ id: "p2", prompt: "Proceed?" }],
    },
    {
      id: "q-closed",
      status: "answered",
      thread_key: "hq0:quiet-row",
      prompts: [{ id: "p3", prompt: "Old" }],
    },
    {
      id: "q-expired",
      status: "open",
      expires_at: "2026-12-28T00:00:00Z",
      thread_key: "hq0:quiet-row",
      prompts: [{ id: "p4", prompt: "Expired" }],
    },
  ];

  const map = buildThreadAttentionMap(questions, threads, deps, now);
  assert.equal(map.has("hq0:quiet-row"), false);

  const inputOnly = map.get("hq0:input-only");
  assert.equal(inputOnly.kind, "input");
  assert.equal(inputOnly.totalInput, 1);
  assert.equal(inputOnly.totalApproval, 0);
  assert.equal(inputOnly.fromChild, false);
  assert.equal(formatRowAttentionLabel(inputOnly), "1 pending question");

  const approvalOnly = map.get("hq0:approval-only");
  assert.equal(approvalOnly.kind, "approval");
  assert.equal(approvalOnly.totalApproval, 1);
  assert.equal(approvalOnly.totalInput, 0);
  assert.equal(formatRowAttentionLabel(approvalOnly), "1 pending approval");

  const bothRow = map.get("hq0:both-row");
  assert.equal(bothRow.kind, "both");
  assert.equal(bothRow.totalInput, 1);
  assert.equal(bothRow.totalApproval, 1);
  assert.equal(formatRowAttentionLabel(bothRow), "1 pending approval, 1 pending question");

  const parent = map.get("hq0:parent-1");
  assert.equal(parent.kind, "both");
  assert.equal(parent.inputCount, 0);
  assert.equal(parent.approvalCount, 0);
  assert.equal(parent.totalApproval, 1);
  assert.equal(parent.totalInput, 1);
  assert.equal(parent.fromChild, true);
  assert.equal(
    formatRowAttentionLabel(parent),
    "1 pending approval, 1 pending question, from delegated child",
  );
});

test("buildThreadAttentionIndex skips conflicting envs and deduplicates same-question refs", () => {
  const index = buildThreadAttentionIndex([
    {
      id: "q-dup",
      status: "open",
      thread_key: "hq0:abc",
      host_context: { chat_key: "hq0:abc" },
      prompts: [{ id: "p1", prompt: "One question" }],
    },
    {
      id: "q-conflict",
      status: "open",
      thread_key: "hq0:xyz",
      host_context: { chat_key: "hq1:xyz" },
      prompts: [{ id: "p2", prompt: "Conflict" }],
    },
  ], deps);

  const dup = resolveThreadRowAttention(index, "hq0", "abc");
  assert.equal(dup.totalInput, 1, "multiple identical refs on one question count once");
  assert.equal(resolveThreadRowAttention(index, "hq0", "xyz").kind, "none");
  assert.equal(resolveThreadRowAttention(index, "hq1", "xyz").kind, "none");
});

test("ThreadRowAttentionBadges matches Desktop amber approval and blue/indigo input palette", () => {
  assert.match(badgesSource, /#fde047/);
  assert.match(badgesSource, /#92400e/);
  assert.match(badgesSource, /#93c5fd/);
  assert.match(badgesSource, /#1d4ed8/);
  assert.match(badgesSource, /#c4b5fd/);
  assert.match(badgesSource, /#6d28d9/);
  assert.match(badgesSource, /#4ade80/);
  assert.match(badgesSource, /#15803d/);
  assert.match(badgesSource, /min-w-0 shrink-0/);
  assert.match(badgesSource, /marginLeft:\s*index > 0 \? -6 : 0/);
});

test("mo-9i6m65: secret_request approval rolls up to project orchestrator and Inbox row alongside questions", () => {
  const now = Date.parse("2026-12-29T00:00:00Z");
  const threads = [
    { environmentId: "hq0", id: "inbox-thread", title: "Inbox", projectId: "No project" },
    { environmentId: "hq0", id: "otherkin-orch", title: "Otherkin Orchestrator", projectName: "PsychoZone/Otherkin" },
    { environmentId: "hq0", id: "unrelated-thread", title: "Unrelated", projectName: "DynacomSolutions/Ergo" },
  ];
  const questions = [
    {
      id: "q-otherkin-input",
      status: "open",
      project: "PsychoZone/Otherkin",
      host_context: { chatKey: "hq0:otherkin-orch" },
      prompts: [{ id: "p1", prompt: "Which option?" }],
    },
    {
      id: "q-otherkin-secret",
      status: "open",
      project: "PsychoZone/Otherkin",
      kind: "approval",
      approval: { action: "secret_read", subject: { thread: "hq0:inbox-thread" } },
      title: "Secret read for psychozone",
    },
  ];

  const map = buildThreadAttentionMap(questions, threads, deps, now);
  const otherkin = map.get("hq0:otherkin-orch");
  assert.equal(otherkin.kind, "both");
  assert.equal(otherkin.totalInput, 1);
  assert.equal(otherkin.totalApproval, 1);

  const inbox = map.get("hq0:inbox-thread");
  assert.equal(inbox.kind, "both");
  assert.equal(inbox.totalInput, 1);
  assert.equal(inbox.totalApproval, 1);

  assert.equal(map.has("hq0:unrelated-thread"), false);
});

test("mo-9i6m65: project-only secret_request routes to orchestrator and Inbox without phantom icons when empty", () => {
  const now = Date.parse("2026-12-29T00:00:00Z");
  const threads = [
    { environmentId: "hq0", id: "inbox-thread", title: "Inbox" },
    { environmentId: "hq0", id: "otherkin-orch", title: "Otherkin Orchestrator", projectName: "PsychoZone/Otherkin" },
    { environmentId: "hq0", id: "otherkin-worker", title: "Worker task", projectName: "PsychoZone/Otherkin" },
  ];
  const mapEmpty = buildThreadAttentionMap([], threads, deps, now);
  assert.equal(mapEmpty.size, 0);

  const map = buildThreadAttentionMap([
    {
      id: "q-secret-project-only",
      status: "open",
      project: "PsychoZone/Otherkin",
      approval: { action: "secret_read" },
      title: "Secret read for psychozone",
    },
  ], threads, deps, now);

  assert.equal(map.get("hq0:otherkin-orch")?.kind, "approval");
  assert.equal(map.get("hq0:otherkin-orch")?.totalApproval, 1);
  assert.equal(map.get("hq0:inbox-thread")?.kind, "approval");
  assert.equal(map.get("hq0:inbox-thread")?.totalApproval, 1);
  assert.equal(map.has("hq0:otherkin-worker"), false);
});

test("mo-oi63dv: settled Cluster Orchestrator never receives project-level fallback question on mobile", () => {
  const now = Date.parse("2026-12-29T00:00:00Z");
  const settledOld = {
    environmentId: "hq",
    id: "mcp:launch:e4f29ee12451303302880511d22332b9eabb6eb8b20a9072c1a9fc313a05ffd3",
    title: "Cluster Orchestrator",
    projectName: "DynacomSolutions/.cluster",
    settled: true,
    settledAt: "2026-12-06T10:42:02Z",
  };
  const liveOrch = {
    environmentId: "hq0",
    id: "mcp:launch:active-cluster-orch",
    title: ".cluster Orchestrator",
    projectName: "DynacomSolutions/.cluster",
    settled: false,
  };
  const inbox = {
    environmentId: "hq",
    id: "inbox-hq",
    title: "Inbox",
  };
  const map = buildThreadAttentionMap([
    {
      id: "q-cluster-proj",
      status: "open",
      project: "DynacomSolutions/.cluster",
      host_context: { chat_key: "hq:inbox-hq" },
      prompts: [{ id: "p1", prompt: "Approve rollout?" }],
    },
  ], [settledOld, liveOrch, inbox], deps, now);

  assert.equal(map.has(`hq:${settledOld.id}`), false, "settled Cluster Orchestrator must not receive project question");
  assert.equal(map.get(`hq0:${liveOrch.id}`)?.kind, "input", "live .cluster Orchestrator receives project question");
});

test("mo-oi63dv: settledOverride active overrides stale settledAt and settled true on mobile", () => {
  const now = Date.parse("2026-12-29T00:00:00Z");
  const inbox = { environmentId: "hq", id: "inbox-hq", title: "Inbox" };

  const activeWithSettledAt = {
    environmentId: "hq0",
    id: "orch-active-settled-at",
    title: "Alpha Orchestrator",
    projectName: "DynacomSolutions/alpha",
    settledOverride: "active",
    settledAt: "2026-12-06T10:42:02Z",
  };
  const mapA = buildThreadAttentionMap([
    {
      id: "q-alpha",
      status: "open",
      project: "DynacomSolutions/alpha",
      host_context: { chat_key: "hq:inbox-hq" },
      prompts: [{ id: "p1", prompt: "Proceed?" }],
    },
  ], [activeWithSettledAt, inbox], deps, now);
  assert.equal(
    mapA.get(`hq0:${activeWithSettledAt.id}`)?.kind,
    "input",
    "settledOverride: active must override stale settledAt",
  );

  const activeWithSettledTrue = {
    environmentId: "hq0",
    id: "orch-active-settled-true",
    title: "Beta Orchestrator",
    projectName: "DynacomSolutions/beta",
    settledOverride: "active",
    settled: true,
  };
  const mapB = buildThreadAttentionMap([
    {
      id: "q-beta",
      status: "open",
      project: "DynacomSolutions/beta",
      host_context: { chat_key: "hq:inbox-hq" },
      prompts: [{ id: "p1", prompt: "Proceed?" }],
    },
  ], [activeWithSettledTrue, inbox], deps, now);
  assert.equal(
    mapB.get(`hq0:${activeWithSettledTrue.id}`)?.kind,
    "input",
    "settledOverride: active must override stale settled: true",
  );
});

test("mo-z8x8s9: Android routes SSH approval cards strictly to approval badge, never input (?)", () => {
  const now = Date.parse("2026-12-29T00:00:00Z");
  const threads = [
    { environmentId: "hq0", id: "inbox-thread", title: "Inbox" },
    { environmentId: "hq0", id: "t3-orch", title: "T3 Orchestrator", projectName: "ThomasMcFarlane/t3-infinity" },
  ];
  const binaryOpts = [{
    id: "ssh_approval",
    prompt: "Approve SSH to hq0?",
    allow_free_text: false,
    options: [
      { id: "allow", label: "Approve this exact SSH request" },
      { id: "deny", label: "Refuse this exact SSH request" },
    ],
  }];
  const questions = [
    {
      id: "q-ssh-kind",
      status: "open",
      kind: "ssh_approval",
      project: "ThomasMcFarlane/t3-infinity",
      host_context: { environment_id: "hq0", thread_id: "t3-orch" },
      title: "SSH to hq0",
      prompts: binaryOpts,
    },
    {
      id: "q-ssh-action",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      host_context: { environment_id: "hq0", thread_id: "t3-orch", action: "host_ssh" },
      title: "Host SSH",
      prompts: binaryOpts,
    },
    {
      id: "q-ssh-signal",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      host_context: { environment_id: "hq0", thread_id: "t3-orch" },
      title: "Keywarden T3 SSH approval v1",
      prompts: binaryOpts,
    },
    {
      id: "q-broker-product-decision",
      status: "open",
      kind: "product_decision",
      asked_by: "agent-resource-broker",
      project: "ThomasMcFarlane/t3-infinity",
      host_context: { environment_id: "hq0", thread_id: "t3-orch" },
      title: "SSH access to hq0",
      prompts: [],
      approval: {
        action: "host_ssh",
        subject: { environment_id: "hq0", host: "hq0" },
        controls: [],
      },
    },
  ];
  for (const q of questions) {
    assert.equal(isApprovalQuestion(q), true, `Expected ${q.id} to be classified as approval`);
  }
  const map = buildThreadAttentionMap(questions, threads, deps, now);
  assert.equal(map.get("hq0:t3-orch")?.kind, "approval");
  assert.equal(map.get("hq0:t3-orch")?.totalApproval, 4);
  assert.equal(map.get("hq0:t3-orch")?.totalInput, 0);
  assert.equal(map.get("hq0:inbox-thread")?.kind, "approval");
  assert.equal(map.get("hq0:inbox-thread")?.totalApproval, 4);
  assert.equal(map.get("hq0:inbox-thread")?.totalInput, 0);

  // Ordinary product questions mentioning Keywarden, pod raise, or SSH stay in Questions (input).
  const ordinaryQuestions = [
    {
      id: "q-kw-thai",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      host_context: { environment_id: "hq0", thread_id: "t3-orch" },
      title: "Should Keywarden support Thai?",
      prompts: [{
        id: "i18n",
        prompt: "Should Keywarden support Thai?",
        allow_free_text: false,
        options: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
      }],
    },
    {
      id: "q-pod-redesign",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      host_context: { environment_id: "hq0", thread_id: "t3-orch" },
      title: "Redesign the pod raise card?",
      prompts: [{
        id: "ui_redesign",
        prompt: "Redesign the pod raise card?",
        allow_free_text: false,
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Deny" },
        ],
      }],
    },
    {
      id: "q-ssh-lib",
      status: "open",
      project: "ThomasMcFarlane/t3-infinity",
      host_context: { environment_id: "hq0", thread_id: "t3-orch" },
      title: "Which SSH library should we use?",
      prompts: [{
        id: "ssh_lib",
        prompt: "Which SSH library should we use?",
        allow_free_text: false,
        options: [
          { id: "russh", label: "russh" },
          { id: "libssh2", label: "libssh2" },
        ],
      }],
    },
  ];
  for (const q of ordinaryQuestions) {
    assert.equal(isApprovalQuestion(q), false, `Expected ${q.id} to stay in Questions`);
  }
  const mixedMap = buildThreadAttentionMap([...questions, ...ordinaryQuestions], threads, deps, now);
  assert.equal(mixedMap.get("hq0:t3-orch")?.totalApproval, 4);
  assert.equal(mixedMap.get("hq0:t3-orch")?.totalInput, 3);
});

test("mo-18klbe R2 Blocker 3, 4, 6 & Should-Fix 3: Android sidebar organise, 4-bucket attentionIndex, dedup, and cross-org guard", async () => {
  const sidebar = await import("../overlay/apps/mobile/src/features/infinity/sidebar.ts");
  const now = Date.parse("2026-03-15T00:00:00Z");
  const t = (id, extra = {}) => ({
    environmentId: "h",
    projectId: "p",
    id,
    title: id,
    createdAt: "2026-02-01T00:00:00Z",
    updatedAt: "2026-02-01T00:00:00Z",
    ...extra,
  });

  // (a) organise() sorts Yellow > Blue > Purple > Green in status, custom, alphabetical, and updated_at modes
  const ths = [
    t("idle", { title: "Alpha idle", updatedAt: "2026-03-10T00:00:00Z" }),
    t("rft", { title: "Beta rft", updatedAt: "2026-03-09T00:00:00Z" }),
    t("adr", { title: "Gamma adr", updatedAt: "2026-03-08T00:00:00Z" }),
    t("input", { title: "Delta input", updatedAt: "2026-03-07T00:00:00Z" }),
    t("appr", { title: "Zeta appr", updatedAt: "2026-03-01T00:00:00Z" }),
  ];
  const map = new Map(ths.map((x) => [sidebar.keyOf(x), x]));
  const at = sidebar.attentionIndex(map, [
    { env: "h", bare: "rft", approval: false, input: false, readyForTest: true },
    { env: "h", bare: "adr", approval: false, input: false, adr: true },
    { env: "h", bare: "input", approval: false, input: true },
    { env: "h", bare: "appr", approval: true, input: false },
  ]);
  assert.equal(at.get("h:rft")?.readyForTest, true);
  assert.equal(at.get("h:rft")?.input, false);
  assert.equal(at.get("h:adr")?.adr, true);
  assert.equal(at.get("h:adr")?.input, false);
  assert.equal(sidebar.attentionStatus(at.get("h:rft")), "ready_for_test");
  assert.equal(sidebar.attentionStatus(at.get("h:adr")), "adr");

  for (const mode of ["status", "custom", "alphabetical", "updated_at"]) {
    const prefs = { ...sidebar.defaults(), mode };
    const r = sidebar.organise(
      ths.map((x) => ({ type: "list-thread", key: sidebar.keyOf(x), item: { thread: x, pinned: false } })),
      map,
      prefs,
      sidebar.groupsFor(prefs, ths),
      at,
      null,
      null,
      0,
    );
    const ids = r.rows.filter((x) => x.item).map((x) => x.item.thread.id);
    assert.deepEqual(ids, ["appr", "input", "adr", "rft", "idle"], `Android organise mode=${mode}`);
  }

  // (b) No double-count when parent appears in both lineage and shell parent
  const ap = (subjectExtra = {}, project) => ({
    id: "a1",
    status: "open",
    ...(project ? { project } : {}),
    thread_key: "h:child",
    approval: {
      action: "pod_raise",
      source: "agent-resource-broker",
      subject: { thread: "h:child", ...subjectExtra },
    },
  });
  const lin = { parentThreadId: "orch", relationshipToParent: "subagent" };
  const dedupMap = buildThreadAttentionMap(
    [ap({ lineage: ["h:orch", "h:child"] })],
    [t("orch"), t("child", { lineage: lin })],
    deps,
    now,
  );
  assert.equal(dedupMap.get("h:orch")?.totalApproval, 1, "parent in both lineage and shell parent must not double-count");
  assert.equal(dedupMap.get("h:child")?.totalApproval, 1);

  // (c) Settled parent in lineage is skipped
  const settledMap = buildThreadAttentionMap(
    [ap({ lineage: ["h:orch", "h:child"] })],
    [t("orch", { settledAt: "2026-01-01", settledOverride: "settled" }), t("child")],
    deps,
    now,
  );
  assert.equal(settledMap.has("h:orch"), false, "settled parent in lineage must not receive approval badge");

  // (d) Cross-org thread in lineage is blocked
  const crossOrgMap = buildThreadAttentionMap(
    [ap({ lineage: ["h:other", "h:child"] }, "DynacomSolutions/HoardDB")],
    [t("other", { projectName: "OrgB/secret" }), t("child")],
    deps,
    now,
  );
  assert.equal(crossOrgMap.has("h:other"), false, "unrelated OrgB thread in lineage must not receive HoardDB approval");

  // (e) No orchestrator -> does not fall back to unrelated non-orchestrator thread
  const noOrchMap = buildThreadAttentionMap(
    [{
      id: "a2",
      status: "open",
      project: "DynacomSolutions/HoardDB",
      thread_key: "h:ephemeral-pod",
      approval: { action: "pod_raise", source: "agent-resource-broker", subject: { thread: "h:ephemeral-pod" } },
    }],
    [t("random", { title: "Fix typo", projectName: "DynacomSolutions/HoardDB" })],
    deps,
    now,
  );
  assert.equal(noOrchMap.has("h:random"), false, "must not fall back to unrelated non-orchestrator thread");

  // (f) R3 Finding 1: Leaf-first broker lineage [child, worker, orch, root] picks nearest ancestor (worker)
  const leafFirstMap = buildThreadAttentionMap(
    [ap({ lineage: ["h:child", "h:worker", "h:orch", "h:root"] })],
    [t("worker"), t("orch"), t("root")],
    deps,
    now,
  );
  assert.equal(leafFirstMap.get("h:worker")?.totalApproval, 1, "nearest live ancestor (worker) must receive badge");
  assert.equal(leafFirstMap.has("h:root"), false, "root must not shadow nearest live ancestor");

  // (g) R3 Finding 3: Opaque projectId on shell (no projectName) does not drop parent badge when question has org/repo project
  const opaqueParentMap = buildThreadAttentionMap(
    [ap({}, "DynacomSolutions/HoardDB")],
    [
      t("worker", { projectId: "550e8400-e29b-41d4-a716-446655440000" }),
      t("child", { projectId: "550e8400-e29b-41d4-a716-446655440000", lineage: { parentThreadId: "worker", relationshipToParent: "subagent" } }),
    ],
    deps,
    now,
  );
  assert.equal(opaqueParentMap.get("h:worker")?.totalApproval, 1, "parent with opaque projectId must keep its approval badge");

  // (h) R4 Finding 1-4: buildSidebarAttentionMap + resolveProjectNameForAttention + shared rowAttentionMap patch
  const projectIconMatch = await import("../overlay/apps/mobile/src/features/infinity/projectIconMatch.ts");
  assert.equal(
    projectIconMatch.resolveProjectNameForAttention({
      title: "HoardDB",
      repositoryIdentity: { canonicalKey: "DynacomSolutions/HoardDB" },
    }),
    "dynacomsolutions/hoarddb",
  );
  assert.equal(
    projectIconMatch.resolveProjectNameForAttention({ title: "HoardDB" }),
    "HoardDB",
  );
  const allThreadsMap = new Map([
    ["h:appr", t("appr", { settledAt: "2026-01-01", settledOverride: "settled" })],
    ["h:input", t("input")],
    ["h:adr", t("adr")],
    ["h:rft", t("rft")],
    ["h:native-parent", t("native-parent")],
    ["h:native-child", t("native-child", {
      hasPendingUserInput: true,
      lineage: { parentThreadId: "native-parent", relationshipToParent: "subagent" },
    })],
  ]);
  const r4RowMap = buildThreadAttentionMap(
    [
      { id: "q-appr", status: "open", thread_key: "h:appr", approval: { action: "pod_raise", source: "broker", subject: { thread: "h:appr" } } },
      { id: "q-input", status: "open", thread_key: "h:input", prompts: [{ id: "p", prompt: "choose", options: [{ id: "a", label: "A" }] }] },
      { id: "q-rft", status: "open", kind: "sign_off", thread_key: "h:rft", prompts: [{ id: "s", prompt: "ok?" }] },
    ],
    [...allThreadsMap.values()],
    deps,
    now,
    [{ id: "adr-1", status: "proposed", thread_key: "h:adr" }],
  );
  const sidebarAttn = sidebar.buildSidebarAttentionMap(allThreadsMap, r4RowMap);
  assert.equal(sidebarAttn.get("h:input")?.input, true, "questions must set input=true");
  assert.equal(sidebarAttn.get("h:input")?.question, true);
  assert.equal(sidebar.attentionRank(sidebarAttn.get("h:input")), 2);
  assert.equal(sidebarAttn.get("h:appr")?.approval, true);
  assert.equal(sidebarAttn.get("h:appr")?.question, true, "settled thread with approval must set question=true so it unparks");
  assert.equal(sidebarAttn.get("h:adr")?.adr, true);
  assert.equal(sidebarAttn.get("h:adr")?.question, true);
  assert.equal(sidebarAttn.get("h:rft")?.readyForTest, true);
  assert.equal(sidebarAttn.get("h:rft")?.question, true);
  assert.equal(sidebarAttn.get("h:native-child")?.input, true, "native prompt must keep sidebar attention");
  assert.equal(sidebarAttn.get("h:native-parent")?.input, true, "native prompt must roll up to parent");
  assert.equal(sidebar.attentionRank(sidebarAttn.get("h:appr")) < sidebar.attentionRank(sidebarAttn.get("h:input")), true);
  assert.equal(sidebar.attentionRank(sidebarAttn.get("h:input")) < sidebar.attentionRank(sidebarAttn.get("h:adr")), true);
  assert.equal(sidebar.attentionRank(sidebarAttn.get("h:adr")) < sidebar.attentionRank(sidebarAttn.get("h:rft")), true);

  // Verify HomeScreen patch wires sidebar.rowAttentionMap into ThreadListRow with NO fallback to threadAttentionMap
  const patch09 = readFileSync(new URL("../patches/09-mobile-sidebar-parity.patch", import.meta.url), "utf8");
  assert.match(patch09, /attention=\{sidebar\.rowAttentionMap\.get\(threadKey\) \?\? null\}/);
  assert.match(patch09, /-\s*const threadAttentionMap = useMomentoThreadAttentionMap\(props\.threads\);/);

  // (j) R5 Blocker 1: ISO `now` parsed via Date.parse clears expired approvals
  const useSidebarListSrc = readFileSync(
    new URL("../overlay/apps/mobile/src/features/infinity/useSidebarList.ts", import.meta.url),
    "utf8",
  );
  assert.match(useSidebarListSrc, /Date\.parse\(now\)/);
  const isoNow = "2026-03-15T12:00:00Z";
  const expiredMap = buildThreadAttentionMap(
    [{
      id: "q-exp",
      status: "open",
      thread_key: "h:input",
      expires_at: "2026-03-15T11:00:00Z",
      approval: { action: "pod_raise", source: "broker", subject: { thread: "h:input" } },
    }],
    [t("input")],
    deps,
    Date.parse(isoNow),
  );
  assert.equal(expiredMap.has("h:input"), false, "expired approval must clear when numeric Date.parse(isoNow) is passed");

  // (k) R5 Blocker 3: Momento attention does NOT re-propagate to settled or cross-org parents in buildSidebarAttentionMap
  const guardedThreads = new Map([
    ["h:settled-orch", t("settled-orch", { settledAt: "2026-01-01", settledOverride: "settled", projectName: "DynacomSolutions/HoardDB" })],
    ["h:settled-child", t("settled-child", { projectName: "DynacomSolutions/HoardDB", lineage: { parentThreadId: "settled-orch", relationshipToParent: "subagent" } })],
    ["h:orgA-orch", t("orgA-orch", { projectName: "OrgA/HoardDB" })],
    ["h:orgB-child", t("orgB-child", { projectName: "OrgB/HoardDB", lineage: { parentThreadId: "orgA-orch", relationshipToParent: "subagent" } })],
  ]);
  const guardedRowMap = buildThreadAttentionMap(
    [
      { id: "q-rft-child", status: "open", kind: "sign_off", project: "DynacomSolutions/HoardDB", thread_key: "h:settled-child", prompts: [{ id: "s", prompt: "ok?" }] },
      { id: "q-orgB", status: "open", project: "OrgB/HoardDB", thread_key: "h:orgB-child", approval: { action: "pod_raise", source: "broker", subject: { thread: "h:orgB-child" } } },
    ],
    [...guardedThreads.values()],
    deps,
    now,
  );
  const guardedSidebar = sidebar.buildSidebarAttentionMap(guardedThreads, guardedRowMap);
  assert.equal(guardedSidebar.has("h:settled-orch"), false, "settled parent must not receive child Momento ready_for_test");
  assert.equal(guardedSidebar.has("h:orgA-orch"), false, "cross-org parent must not receive OrgB child Momento approval");
  assert.equal(guardedSidebar.get("h:settled-child")?.readyForTest, true);
  assert.equal(guardedSidebar.get("h:orgB-child")?.approval, true);

  // (i) R4 Should-Fix 2: root-first lineage_links [root, worker, child] still picks nearest ancestor (worker)
  const rootFirstLinksMap = buildThreadAttentionMap(
    [ap({
      lineage_links: [
        { thread_id: "h:root", title: "Root" },
        { thread_id: "h:worker", title: "Worker" },
        { thread_id: "h:child", title: "Child" },
      ],
    })],
    [t("worker"), t("root")],
    deps,
    now,
  );
  assert.equal(rootFirstLinksMap.get("h:worker")?.totalApproval, 1, "root-first lineage_links must pick nearest ancestor (worker)");
  assert.equal(rootFirstLinksMap.has("h:root"), false, "root-first lineage_links must not pick root over worker");
});
