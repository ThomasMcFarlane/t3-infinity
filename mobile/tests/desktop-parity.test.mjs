import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  reconcile,
  selectDefaultTab,
  selectTab,
} from "../overlay/apps/mobile/src/features/infinity/attention.ts";
import {
  formatActionBadge,
  formatExpiryCountdown,
  formatGrantScope,
  parseApprovalCard,
  resolveEffectiveApprovalQuestion,
  tryParseApprovalJson,
} from "../overlay/apps/mobile/src/features/infinity/approvalCard.ts";
import { buildApprovalAnswerBody } from "../../src/momento-api-client.mjs";
import {
  parseInlineMarkdown,
  parseMarkdownBlocks,
} from "../overlay/apps/mobile/src/features/infinity/markdown.ts";
import {
  clampStepIndex,
  getPromptPaginationState,
  stepNext,
  stepPrev,
} from "../overlay/apps/mobile/src/features/infinity/pagination.ts";

const INFINITY_DIR = "mobile/overlay/apps/mobile/src/features/infinity/";

test("mo-xexe5i: popup removes top tabs and filter icon; bottom pill highlights active segment", () => {
  const pill = readFileSync(INFINITY_DIR + "InfinityPill.tsx", "utf8");
  const bar = readFileSync(INFINITY_DIR + "PillBar.tsx", "utf8");

  assert.doesNotMatch(pill, /\bFilterBar\b/, "top FilterBar must be removed from popup");
  assert.doesNotMatch(pill, /\bFilterIcon\b/, "top filter icon must be removed from popup");
  assert.doesNotMatch(pill, /All \$\{rows\.length\}/, "top All <N> tab strip must be removed");
  assert.match(pill, /selectDefaultTab\(\s*(?:hasActiveProjectFilter \? unfilteredCounts : )?counts,\s*activeDrawer\?\.tab,?\s*\)/);
  assert.match(pill, /current=\{activeDrawer\?\.tab\}/);

  assert.match(bar, /activeSegmentStyle\(/, "PillBar must apply active segment highlight styles");
  assert.match(bar, /expanded && current === "own"/);
  assert.match(bar, /expanded && current === tab/);

  // Desktop priority: approval > input > own > waiting
  assert.equal(selectDefaultTab({ own: 1, waiting: 2, input: 44, approval: 2 }), "approval");
  assert.equal(selectDefaultTab({ own: 1, waiting: 2, input: 44, approval: 0 }), "input");
  assert.equal(selectDefaultTab({ own: 1, waiting: 2, input: 0, approval: 0 }), "own");
  assert.equal(selectDefaultTab({ own: 0, waiting: 2, input: 0, approval: 0 }), "waiting");
  assert.equal(selectDefaultTab({ own: 0, waiting: 0, input: 0, approval: 0 }), null);
  assert.equal(selectDefaultTab({ own: 1, waiting: 0, input: 5, approval: 2 }, "input"), "input");

  // Segment switching & detail-to-list toggle
  assert.deepEqual(selectTab(null, "input"), { tab: "input" });
  assert.deepEqual(selectTab({ tab: "input" }, "approval"), { tab: "approval" });
  assert.deepEqual(selectTab({ tab: "approval", selected: "q:1" }, "approval"), { tab: "approval" });
  assert.equal(selectTab({ tab: "approval" }, "approval"), null);

  const rows = [
    { id: "q:1", tab: "input", project: "p", severity: "Normal", title: "Q1", revision: "1" },
    { id: "a:1", tab: "approval", project: "p", severity: "High", title: "A1", revision: "1" },
  ];
  assert.deepEqual(reconcile({ tab: "approval", selected: "a:1" }, rows), { tab: "approval", selected: "a:1" });
  assert.deepEqual(reconcile({ tab: "approval", selected: "gone" }, rows), { tab: "approval", all: undefined });
});

test("mo-xexe5i: approval JSON payload parses into structured card and hides raw JSON behind collapsed Details", () => {
  const payload = {
    schema_version: 1,
    approval_id: "gws-c7480dfc-c712-4a31-8b1d-9bb728109c89",
    request_hash: "aec66b248962a1019d67887ad832a55b4e92c35f7beb88f9e923c5f3d5baf998",
    action: "gws_token",
    grant_scope: "one_shot",
    title: "Allow Google Workspace readonly for dynacom",
    summary: "Project: ThomasMcFarlane/ContractFinder. Mint Google Workspace readonly token for account dynacom.",
    reason: "ContractFinder scheduled review of Dynacom Gmail for interview invites",
    expires_at: "2026-12-29T06:11:17.879407867Z",
    subject: {
      node: "hq0",
      pod: "agent-run-328fd0fc90",
      pod_uid: "4c9828aa-5723-4e92-9e1b-7cab00d999a5",
      session: "run-328fd0fc90",
      thread: "thread:project:debfe671-ec69-42c9-b0f0-9130070ee3f0:026b21e0-da24-4944-9da8-a76630a113a5",
      thread_title: "Twice-Daily Tailored Job Applications & Review",
      thread_link: "t3-thread://v2/f3837a5f-1d84-4e86-83e2-67f505c42446/thread:project:debfe671-ec69-42c9-b0f0-9130070ee3f0:026b21e0-da24-4944-9da8-a76630a113a5",
    },
    target: {
      account: "dynacom",
      mode: "readonly",
      request_id: "c7480dfc-c712-4a31-8b1d-9bb728109c89",
    },
    controls: [],
  };

  // Works both when passed as question.approval AND when encoded as JSON string in prompt
  for (const question of [
    { id: "q-ap-1", title: payload.title, approval: payload },
    { id: "q-ap-2", title: payload.title, prompts: [{ id: "p1", prompt: JSON.stringify(payload, null, 2) }] },
  ]) {
    const card = parseApprovalCard(question);
    assert.equal(card.title, "Allow Google Workspace readonly for dynacom");
    assert.equal(card.actionBadge, "Google Workspace");
    assert.equal(card.scopeBadge, "One-shot");
    assert.match(card.summary, /Mint Google Workspace readonly token/);
    assert.match(card.reason, /ContractFinder scheduled review/);
    assert.equal(card.promptText, "", "JSON-encoded prompt must not be rendered as raw prompt text");
    assert.equal(card.threadLink, payload.subject.thread_link);

    const metaMap = Object.fromEntries(card.metadataRows.map((r) => [r.label, r.value]));
    assert.equal(metaMap.Account, "dynacom");
    assert.equal(metaMap.Mode, "readonly");
    assert.equal(metaMap.Node, "hq0");
    assert.equal(metaMap.Pod, "agent-run-328fd0fc90");
    assert.equal(metaMap.Thread, "Twice-Daily Tailored Job Applications & Review");

    // Technical keys must NOT appear in primary metadataRows
    const metaText = JSON.stringify(card.metadataRows);
    assert.doesNotMatch(metaText, /schema_version|request_hash|approval_id|pod_uid/);

    const techText = JSON.stringify(card.technicalRows);
    assert.match(techText, /aec66b248962/);
    assert.match(techText, /gws-c7480dfc/);
  }

  assert.equal(tryParseApprovalJson("Plain prompt text"), null);
  assert.equal(formatActionBadge("pod_raise"), "Pod raise");
  assert.equal(formatGrantScope("thread_tree"), "This thread & children");

  const now = Date.parse("2026-12-29T06:00:00Z");
  assert.deepEqual(formatExpiryCountdown("2026-12-29T06:05:30Z", now), {
    label: "Expires in 5m 30s",
    expired: false,
    urgent: false,
  });
  assert.deepEqual(formatExpiryCountdown("2026-12-29T06:01:00Z", now), {
    label: "Expires in 1m",
    expired: false,
    urgent: true,
  });
  assert.deepEqual(formatExpiryCountdown("2026-12-29T05:59:00Z", now), {
    label: "Expired",
    expired: true,
    urgent: false,
  });

  // Verify QuestionDetail.tsx does not dump JSON.stringify(q.approval) inline unconditionally
  const detailSrc = readFileSync(INFINITY_DIR + "QuestionDetail.tsx", "utf8");
  assert.doesNotMatch(detailSrc, /JSON\.stringify\(q\.approval/);
  assert.match(detailSrc, /showTechDetails && \(/, "raw technical details must be behind collapsed toggle");
});

test("mo-xexe5i: Markdown parser handles bold, italic, inline code, fenced code, lists, headings, and safe links", () => {
  const sample = [
    "Review the **Instagram Story (3-frame 9:16 sequence, 1080x1920)** with *safe zones*.",
    "",
    "- **Frame 1 (Hook):** Stop cycling through 12 Chrome windows.",
    "- **Frame 2 (Proof):** Sticker text: `Try AppSwitcher Free`",
    "- URL: [Dynacom](https://dynacom.solutions/appswitcher)",
    "",
    "### Code check",
    "```ts",
    "const ok = true;",
    "```",
  ].join("\n");

  const blocks = parseMarkdownBlocks(sample);
  assert.equal(blocks[0]?.type, "paragraph");
  assert.ok(blocks[0].children.some((n) => n.type === "bold"));
  assert.ok(blocks[0].children.some((n) => n.type === "italic"));

  assert.equal(blocks[1]?.type, "list");
  assert.equal(blocks[1].ordered, false);
  assert.equal(blocks[1].items.length, 3);
  assert.ok(blocks[1].items[1].children.some((n) => n.type === "code" && n.text === "Try AppSwitcher Free"));
  assert.ok(
    blocks[1].items[2].children.some(
      (n) => n.type === "link" && n.text === "Dynacom" && n.href === "https://dynacom.solutions/appswitcher",
    ),
  );

  assert.equal(blocks[2]?.type, "heading");
  assert.equal(blocks[2].level, 3);

  assert.equal(blocks[3]?.type, "code_block");
  assert.equal(blocks[3].lang, "ts");
  assert.equal(blocks[3].code, "const ok = true;");

  // Unsafe links must not be parsed as links
  const unsafe = parseInlineMarkdown("[bad](javascript:alert(1)) and **bold**");
  assert.equal(unsafe.some((n) => n.type === "link"), false);
  assert.equal(unsafe.some((n) => n.type === "bold"), true);

  // PromptEditor must not wrap the whole prompt body in font-t3-bold
  const detailSrc = readFileSync(INFINITY_DIR + "QuestionDetail.tsx", "utf8");
  assert.doesNotMatch(detailSrc, /<QuestionText className="font-t3-bold">\{prompt\.prompt/);
});

test("mo-xexe5i: multi-prompt per-question pagination steps cleanly and tracks answered prompts", () => {
  const prompts = [
    { id: "p1", prompt: "First?", options: [{ id: "o1", label: "Yes" }] },
    { id: "p2", prompt: "Second?", options: [{ id: "o2", label: "No" }] },
    { id: "p3", prompt: "Third?", allow_free_text: true },
  ];
  const drafts = {
    p1: { selectedOptionIds: ["o1"], freeText: "" },
    p2: { selectedOptionIds: [], freeText: "" },
    p3: { selectedOptionIds: [], freeText: "Looks good" },
  };

  assert.equal(clampStepIndex(-5, 3), 0);
  assert.equal(clampStepIndex(99, 3), 2);
  assert.equal(stepNext(0, 3), 1);
  assert.equal(stepNext(2, 3), 2);
  assert.equal(stepPrev(2, 3), 1);
  assert.equal(stepPrev(0, 3), 0);

  const page1 = getPromptPaginationState(prompts, 0, drafts);
  assert.equal(page1.isMulti, true);
  assert.equal(page1.isFirst, true);
  assert.equal(page1.isLast, false);
  assert.equal(page1.stepLabel, "1 / 3");
  assert.equal(page1.currentPrompt?.id, "p1");
  assert.deepEqual(page1.answeredSteps, [true, false, true]);

  const page3 = getPromptPaginationState(prompts, 2, drafts);
  assert.equal(page3.isFirst, false);
  assert.equal(page3.isLast, true);
  assert.equal(page3.stepLabel, "3 / 3");
  assert.equal(page3.currentPrompt?.id, "p3");

  const single = getPromptPaginationState([prompts[0]], 0, drafts);
  assert.equal(single.isMulti, false);
  assert.equal(single.isLast, true);
});

test("mo-xexe5i: QuestionMedia preserves natural aspect ratio and supports tap-to-zoom modal", () => {
  const mediaSrc = readFileSync(INFINITY_DIR + "QuestionMedia.tsx", "utf8");
  assert.match(mediaSrc, /Image\.getSize/);
  assert.match(mediaSrc, /aspectRatio: ratio/);
  assert.match(mediaSrc, /<Modal/);
  assert.match(mediaSrc, /galleryOpenAria/);
});

test("mo-xexe5i: approval label lookups are prototype-safe for __proto__, constructor, and toString", () => {
  for (const key of ["__proto__", "constructor", "toString", "valueOf", "hasOwnProperty"]) {
    const action = formatActionBadge(key);
    assert.equal(typeof action, "string");
    assert.ok(action.length > 0);
    const scope = formatGrantScope(key);
    assert.equal(typeof scope, "string");
    assert.ok(scope && scope.length > 0);
  }
  assert.equal(formatActionBadge("gws_token"), "Google Workspace");
  assert.equal(formatGrantScope("one_shot"), "One-shot");
});

test("mo-xexe5i: approval cards surface target project and top-level paired resources", () => {
  const card = parseApprovalCard({
    id: "q-res-1",
    title: "Raise pod memory and CPU",
    approval: {
      schema_version: 1,
      action: "pod_raise",
      grant_scope: "one_shot",
      current_memory_bytes: 2 * 1024 ** 3,
      requested_memory_bytes: 4 * 1024 ** 3,
      current_cpu_milli: 1000,
      requested_cpu_milli: 2500,
      disk_bytes: 10 * 1024 ** 3,
      subject: {
        project_key: "org/requester",
        node: "hq0",
      },
      target: {
        project_key: "org/target-app",
        service: "worker",
      },
      resource: {
        tier: "burst",
      },
    },
  });
  const metaMap = Object.fromEntries(card.metadataRows.map((r) => [r.label, r.value]));
  assert.equal(metaMap["Target project"], "org/target-app");
  assert.equal(metaMap.Memory, "2 GiB -> 4 GiB");
  assert.equal(metaMap.CPU, "1 cores -> 2.5 cores");
  assert.equal(metaMap.Disk, "10 GiB");
  assert.equal(metaMap.Tier, "burst");
  assert.equal(metaMap.Service, "worker");
  assert.equal(metaMap.Node, "hq0");

  // Same requester and target project must not duplicate Target project row
  const sameProjectCard = parseApprovalCard({
    id: "q-res-2",
    title: "Same project",
    approval: {
      action: "pod_raise",
      subject: { project_key: "org/app" },
      target: { project_key: "org/app", service: "api" },
    },
  });
  const sameMap = Object.fromEntries(sameProjectCard.metadataRows.map((r) => [r.label, r.value]));
  assert.equal(sameMap["Target project"], undefined);
});

test("mo-xexe5i: server approval controls submit granted overrides; prompt/context-only controls stay read-only", () => {
  const realControls = [
    { type: "duration_select", label: "Duration", requested_secs: 900, min_secs: 300, max_secs: 3600, stops: [300, 900, 1800], allow_custom: true },
    { type: "memory_slider", label: "Memory", requested_bytes: 2 * 1024 ** 3, min_bytes: 1024 ** 3, max_bytes: 8 * 1024 ** 3 },
    { type: "cpu_slider", label: "CPU", requested_milli: 1000, min_milli: 500, max_milli: 4000 },
  ];

  // When q.approval.controls is present, buildApprovalAnswerBody submits granted overrides
  const serverQuestion = {
    id: "q-ctrl-server",
    title: "Raise resources",
    approval: {
      schema_version: 1,
      action: "pod_raise",
      title: "Raise resources",
      controls: realControls,
    },
  };
  const serverBody = buildApprovalAnswerBody(serverQuestion, {
    decision: "approved",
    reason: "Needed for build",
    grantedOverrides: {
      duration_seconds: 1800,
      memory_bytes: 4 * 1024 ** 3,
      cpu_millis: 2000,
    },
  });
  assert.deepEqual(serverBody, {
    approval_decision: {
      decision: "approved",
      granted: {
        duration_seconds: 1800,
        memory_bytes: 4 * 1024 ** 3,
        cpu_millis: 2000,
      },
      reason: "Needed for build",
    },
    answer_source: null,
  });

  // Controls present ONLY in prompt/context JSON must never be synthesized into approval_decision.granted
  const jsonOnlyPayload = {
    schema_version: 1,
    action: "pod_raise",
    title: "Raise resources",
    controls: realControls,
  };
  for (const question of [
    {
      id: "q-ctrl-prompt",
      kind: "approval",
      title: "Raise",
      prompts: [{ id: "p1", prompt: JSON.stringify(jsonOnlyPayload), options: [{ id: "allow", label: "Approve" }, { id: "deny", label: "Deny" }] }],
    },
    {
      id: "q-ctrl-context",
      kind: "approval",
      title: "Raise",
      context: JSON.stringify(jsonOnlyPayload),
      prompts: [{ id: "p1", prompt: "Confirm raise", options: [{ id: "allow", label: "Approve" }, { id: "deny", label: "Deny" }] }],
    },
  ]) {
    const parsed = parseApprovalCard(question);
    assert.ok(parsed.readOnlyControlRows.length === 3, "prompt/context-only controls must render as read-only rows");
    const effective = resolveEffectiveApprovalQuestion(question, parsed);
    assert.equal(effective, question, "must never synthesize q.approval or q.approval.controls");
    const body = buildApprovalAnswerBody(effective, { decision: "approved", reason: "Needed for build" });
    assert.ok(body.answers && typeof body.answers === "object", "option-based question submits normal answers");
    assert.equal(body.approval_decision, undefined);
  }

  // Server approval WITHOUT controls submits approval_decision with empty granted even if prompt JSON has controls
  const serverNoControls = {
    id: "q-srv-no-ctrl",
    title: "Raise",
    approval: { schema_version: 1, action: "pod_raise" },
    prompts: [{ id: "p1", prompt: JSON.stringify(jsonOnlyPayload) }],
  };
  const parsedNoCtrl = parseApprovalCard(serverNoControls);
  assert.equal(parsedNoCtrl.readOnlyControlRows.length, 3);
  assert.equal(resolveEffectiveApprovalQuestion(serverNoControls, parsedNoCtrl), serverNoControls);
  const noCtrlBody = buildApprovalAnswerBody(serverNoControls, {
    decision: "approved",
    grantedOverrides: { duration_seconds: 1800, memory_bytes: 4 * 1024 ** 3, cpu_millis: 2000 },
  });
  assert.deepEqual(noCtrlBody, {
    approval_decision: { decision: "approved", granted: {} },
    answer_source: null,
  });

  // Deny always works even when prompt/context JSON is malformed
  const malformedQuestion = {
    id: "q-bad-json",
    kind: "approval",
    title: "Malformed",
    context: "{not valid json",
    prompts: [{ id: "p1", prompt: "{broken", options: [{ id: "allow", label: "Approve" }, { id: "deny", label: "Deny" }] }],
  };
  const denyBody = buildApprovalAnswerBody(malformedQuestion, { decision: "denied", reason: "No" });
  assert.ok(denyBody.answers && typeof denyBody.answers === "object");
  assert.equal(denyBody.approval_decision, undefined);

  // Option-based approval without controls keeps option answers intact
  const optQuestion = {
    id: "q-opt-only",
    kind: "approval",
    title: "Allow access?",
    prompts: [
      {
        id: "p1",
        prompt: "Allow access?",
        options: [
          { id: "allow", label: "Approve", description: "Grants readonly", warning: "Exposes metadata" },
          { id: "deny", label: "Deny", description: "Cancels request" },
        ],
      },
    ],
  };
  const optEffective = resolveEffectiveApprovalQuestion(optQuestion, parseApprovalCard(optQuestion));
  assert.equal(optEffective, optQuestion);
  const optBody = buildApprovalAnswerBody(optEffective, { decision: "approved", reason: "ok" });
  assert.ok(optBody.answers && typeof optBody.answers === "object");
  assert.equal(optBody.approval_decision, undefined);
});

test("mo-xexe5i: nested target values display, subject/target host+node disambiguate, plain subject and control resources show", () => {
  const card = parseApprovalCard({
    id: "q-nested-target",
    title: "DB grant",
    approval: {
      schema_version: 1,
      action: "access_grant",
      subject: { node: "hq0", host: "workstation-a" },
      target: {
        node: "hq1",
        host: "db-prod-1",
        service: "postgres",
        database: { name: "prod", role: "superuser" },
        grants: [{ table: "users", mode: "read" }],
      },
      controls: [
        { type: "memory_slider", requested_bytes: 3 * 1024 ** 3, min_bytes: 1024 ** 3, max_bytes: 8 * 1024 ** 3 },
        { type: "cpu_slider", requested_milli: 1500, min_milli: 500, max_milli: 4000 },
      ],
    },
  });
  const map = Object.fromEntries(card.metadataRows.map((r) => [r.label, r.value]));
  assert.equal(map.Node, "hq0");
  assert.equal(map["Target node"], "hq1");
  assert.equal(map.Host, "workstation-a");
  assert.equal(map["Target host"], "db-prod-1");
  assert.equal(map.Database, "name: prod · role: superuser");
  assert.equal(map.Grants, "table: users · mode: read");
  assert.equal(map.Memory, "3 GiB");
  assert.equal(map.CPU, "1.5 cores");
  assert.equal(card.readOnlyControlRows.length, 0);

  // Plain-text subject is surfaced in main rows matching Desktop
  const plainCard = parseApprovalCard({
    id: "q-plain-subj",
    title: "Plain subject",
    approval: { action: "access_grant", subject: "agent-worker-7", target: "prod-bucket" },
  });
  const plainMap = Object.fromEntries(plainCard.metadataRows.map((r) => [r.label, r.value]));
  assert.equal(plainMap.Subject, "agent-worker-7");
  assert.equal(plainMap.Target, "prod-bucket");
});

test("mo-xexe5i: pagination is prototype-safe for __proto__ prompt IDs", () => {
  const state = getPromptPaginationState(
    [{ id: "__proto__", prompt: "Test?", options: [{ id: "o1", label: "Yes" }] }],
    0,
    {},
  );
  assert.deepEqual(state.answeredSteps, [false]);
});

test("mo-xexe5i: approval card renders option descriptions and warnings and submits original q", () => {
  const detailSrc = readFileSync(INFINITY_DIR + "QuestionDetail.tsx", "utf8");
  assert.doesNotMatch(detailSrc, /resolveEffectiveApprovalQuestion/);
  assert.match(detailSrc, /buildApprovalAnswerBody\(q,/);
  assert.match(detailSrc, /readOnlyControlRows/);
  assert.match(detailSrc, /disabled=\{Boolean\(invalid \|\| isExpired\)\}/);
  assert.match(detailSrc, /\[labels\.approveOption,\s*labels\.denyOption\]\.map/);
  assert.match(detailSrc, /option\.description/);
  assert.match(detailSrc, /option\.warning/);
});

test("mo-xexe5i: top-level array target and subject render formatted rows", () => {
  const stringTargetCard = parseApprovalCard({
    id: "q-arr-target-str",
    title: "Array target",
    approval: {
      action: "access_grant",
      subject: ["worker-a", "worker-b"],
      target: ["a", "b"],
    },
  });
  const stringMap = Object.fromEntries(stringTargetCard.metadataRows.map((r) => [r.label, r.value]));
  assert.equal(stringMap.Subject, "worker-a, worker-b");
  assert.equal(stringMap.Target, "a, b");

  const objectArrayCard = parseApprovalCard({
    id: "q-arr-target-obj",
    title: "Object array target and subject",
    approval: {
      action: "access_grant",
      subject: [{ pod: "p1" }, { pod: "p2" }],
      target: [{ host: "hq0" }, { host: "hq1" }],
    },
  });
  const objMap = Object.fromEntries(objectArrayCard.metadataRows.map((r) => [r.label, r.value]));
  assert.equal(objMap.Subject, "pod: p1, pod: p2");
  assert.equal(objMap.Target, "host: hq0, host: hq1");
});

test("mo-xexe5i: entry limit applies after filtering blank entries and appends ellipsis on truncation", () => {
  const twentyBlanksThenReal = [...Array.from({ length: 20 }, () => "   "), "real-21st"];
  const objBlanksThenReal = Object.fromEntries([
    ...Array.from({ length: 20 }, (_, i) => [`blank_${i}`, ""]),
    ["real", "entry-21"],
  ]);
  const truncatedArray = Array.from({ length: 22 }, (_, i) => `item-${i + 1}`);
  const truncatedObject = Object.fromEntries(
    Array.from({ length: 22 }, (_, i) => [`k${i + 1}`, `v${i + 1}`]),
  );

  const card = parseApprovalCard({
    id: "q-blank-limit",
    title: "Blank entries before real entry",
    approval: {
      action: "access_grant",
      target: {
        arr: twentyBlanksThenReal,
        obj: objBlanksThenReal,
        trunc_arr: truncatedArray,
        trunc_obj: truncatedObject,
      },
    },
  });
  const map = Object.fromEntries(card.metadataRows.map((r) => [r.label, r.value]));
  assert.equal(map.Arr, "real-21st");
  assert.equal(map.Obj, "real: entry-21");
  assert.match(map["Trunc arr"], /item-20, …$/);
  assert.doesNotMatch(map["Trunc arr"], /item-21/);
  assert.match(map["Trunc obj"], /k20: v20 · …$/);
  assert.doesNotMatch(map["Trunc obj"], /k21/);
});

test("mo-xexe5i: depth limit renders ellipsis marker for non-empty nested object and array", () => {
  const deepObject = { l1: { l2: { l3: { l4: { secret: "hidden" } } } } };
  const deepArray = { l1: { l2: { l3: { l4: ["hidden"] } } } };
  const emptyDeep = { l1: { l2: { l3: { l4: {} } } } };

  const card = parseApprovalCard({
    id: "q-depth-limit",
    title: "Deep nesting",
    approval: {
      action: "access_grant",
      target: {
        deep_obj: deepObject,
        deep_arr: deepArray,
        empty_deep: emptyDeep,
      },
    },
  });
  const map = Object.fromEntries(card.metadataRows.map((r) => [r.label, r.value]));
  assert.equal(map["Deep obj"], "l1: l2: l3: l4: …");
  assert.equal(map["Deep arr"], "l1: l2: l3: l4: …");
  assert.equal(map["Empty deep"], undefined);
});
