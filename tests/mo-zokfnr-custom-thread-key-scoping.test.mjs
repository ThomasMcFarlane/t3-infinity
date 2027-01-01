import assert from "node:assert/strict";
import test from "node:test";
import {
  extractQuestionDeclaredEnvs,
  extractThreadIdFromLink,
  filterQuestionsByScope,
  hasConflictingQuestionEnvs,
  isApprovalQuestion,
  isQuestionExpired,
  isReadyForTestQuestion,
  parseScopedThreadId,
  parseThreadRef,
} from "../src/momento-api-client.mjs";
import { buildQuestionAttentionItems } from "../src/native-bottom-pill.mjs";
import { parseChatKey, parseT3ThreadHref } from "../src/t3-composer-bridge.mjs";
import {
  buildThreadAttentionIndex,
  resolveThreadRowAttention,
} from "../mobile/overlay/apps/mobile/src/features/infinity/rowAttention.ts";

const mobileDeps = {
  extractThreadIdFromLink,
  hasConflictingQuestionEnvs,
  isApprovalQuestion,
  isQuestionExpired,
  isReadyForTestQuestion,
  parseThreadRef,
  parseT3ThreadHref,
};

test("mo-zokfnr: custom multi-colon logical thread_keys are not misparsed as envId:threadId", () => {
  const customKeys = [
    "alpha:signoff:consolidated-20270101",
    "project-x:release:wave-2",
    "app:qa:batch:3",
  ];
  for (const key of customKeys) {
    assert.deepEqual(parseThreadRef(key), { env: null, bare: key, full: key });
    assert.deepEqual(parseScopedThreadId(key), { envId: null, threadId: key });
    assert.equal(parseChatKey(key), null);
  }
});

test("mo-zokfnr: genuine scoped multi-colon T3 thread IDs still parse envId and threadId", () => {
  const envUuid = "11111111-2222-4333-8444-555555555555";
  const cases = [
    [
      `${envUuid}:mcp:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee`,
      envUuid,
      "mcp:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    ],
    [
      "env-a:thread:delegated-task:command%3Amcp%3Aabc",
      "env-a",
      "thread:delegated-task:command%3Amcp%3Aabc",
    ],
    ["env-b:mcp:launch:deadbeef01", "env-b", "mcp:launch:deadbeef01"],
    ["env-a:node:delegated-task:step-1", "env-a", "node:delegated-task:step-1"],
    ["env-a:draft:1234", "env-a", "draft:1234"],
  ];

  for (const [raw, expectedEnv, expectedBare] of cases) {
    assert.deepEqual(parseThreadRef(raw), {
      env: expectedEnv,
      bare: expectedBare,
      full: `${expectedEnv}:${expectedBare}`,
    });
    assert.deepEqual(parseScopedThreadId(raw), {
      envId: expectedEnv,
      threadId: expectedBare,
    });
    assert.deepEqual(parseChatKey(raw), {
      environmentId: expectedEnv,
      threadId: expectedBare,
      chatKey: `${expectedEnv}:${expectedBare}`,
    });
  }
});

test("mo-zokfnr: open sign_off with custom multi-colon thread_key and v2 thread_link renders in Inbox, project, thread, Desktop sidebar, and Android sidebar", () => {
  const envUuid = "11111111-2222-4333-8444-555555555555";
  const threadId = "mcp:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const chatKey = `${envUuid}:${threadId}`;
  const signOffQuestion = {
    id: "moq-signoff-custom-key",
    kind: "sign_off",
    status: "open",
    project: "OrgAlpha/ProjectAlpha",
    title: "Ready for test: ProjectAlpha consolidated sign-off",
    thread_key: "alpha:signoff:consolidated-20270101",
    thread_link: `t3-thread://v2/${envUuid}/${threadId}`,
    prompts: [
      {
        id: "p-1",
        prompt: "Verify feature A",
        options: [{ id: "approve", label: "Approve" }],
      },
    ],
  };

  assert.deepEqual([...extractQuestionDeclaredEnvs(signOffQuestion)], [envUuid]);
  assert.equal(hasConflictingQuestionEnvs(signOffQuestion), false);

  assert.deepEqual(
    filterQuestionsByScope([signOffQuestion], { scope: "inbox" }).map((q) => q.id),
    [signOffQuestion.id],
    "Inbox scope must include sign_off with custom multi-colon thread_key",
  );
  assert.deepEqual(
    filterQuestionsByScope([signOffQuestion], {
      scope: "project",
      projectKey: "OrgAlpha/ProjectAlpha",
      environmentId: envUuid,
    }).map((q) => q.id),
    [signOffQuestion.id],
    "Project scope must include sign_off with custom multi-colon thread_key",
  );
  assert.deepEqual(
    filterQuestionsByScope([signOffQuestion], {
      scope: "thread",
      chatKey,
      threadId,
      environmentId: envUuid,
    }).map((q) => q.id),
    [signOffQuestion.id],
    "Thread scope must match via v2 thread_link",
  );

  const desktopAttention = buildQuestionAttentionItems([signOffQuestion]);
  assert.equal(desktopAttention.length, 1);
  assert.equal(desktopAttention[0].chatKey, chatKey);
  assert.equal(desktopAttention[0].itemKind, "ready_for_test");
  assert.equal(desktopAttention[0].environmentId, envUuid);
  assert.equal(desktopAttention[0].project, "OrgAlpha/ProjectAlpha");

  const mobileIndex = buildThreadAttentionIndex(
    [signOffQuestion],
    mobileDeps,
    [
      {
        environmentId: envUuid,
        id: threadId,
        title: "ProjectAlpha Orchestrator",
        projectName: "OrgAlpha/ProjectAlpha",
      },
    ],
  );
  const mobileRow = resolveThreadRowAttention(mobileIndex, envUuid, threadId);
  assert.equal(mobileRow.kind, "ready_for_test");
  assert.equal(mobileRow.totalReadyForTest, 1);
});

test("mo-zokfnr: genuine cross-environment conflicts remain rejected across Desktop and Android", () => {
  const realConflicts = [
    {
      id: "moq-conflict-plain",
      kind: "sign_off",
      status: "open",
      project: "OrgAlpha/ProjectAlpha",
      title: "Conflicting plain thread_key vs thread_link",
      thread_key: "env-a:worker-1",
      thread_link: "t3-thread://v2/env-b/worker-1",
      prompts: [{ id: "p-1", prompt: "Verify", options: [{ id: "ok", label: "OK" }] }],
    },
    {
      id: "moq-conflict-mcp",
      kind: "sign_off",
      status: "open",
      project: "OrgAlpha/ProjectAlpha",
      title: "Conflicting scoped mcp thread_key vs thread_link",
      thread_key: "env-a:mcp:launch:deadbeef",
      thread_link: "t3-thread://v2/env-b/mcp:launch:deadbeef",
      prompts: [{ id: "p-1", prompt: "Verify", options: [{ id: "ok", label: "OK" }] }],
    },
  ];

  for (const q of realConflicts) {
    assert.equal(hasConflictingQuestionEnvs(q), true, `${q.id} must be flagged as conflicting`);
  }
  assert.deepEqual(filterQuestionsByScope(realConflicts, { scope: "inbox" }), []);
  assert.deepEqual(
    filterQuestionsByScope(realConflicts, {
      scope: "project",
      projectKey: "OrgAlpha/ProjectAlpha",
      environmentId: "env-a",
    }),
    [],
  );
  assert.deepEqual(buildQuestionAttentionItems(realConflicts), []);

  const mobileIndex = buildThreadAttentionIndex(realConflicts, mobileDeps, [
    { environmentId: "env-a", id: "worker-1", title: "Worker 1" },
    { environmentId: "env-b", id: "worker-1", title: "Worker 1" },
    { environmentId: "env-a", id: "mcp:launch:deadbeef", title: "MCP Thread" },
    { environmentId: "env-b", id: "mcp:launch:deadbeef", title: "MCP Thread" },
  ]);
  assert.equal(resolveThreadRowAttention(mobileIndex, "env-a", "worker-1").kind, "none");
  assert.equal(resolveThreadRowAttention(mobileIndex, "env-b", "worker-1").kind, "none");
  assert.equal(resolveThreadRowAttention(mobileIndex, "env-a", "mcp:launch:deadbeef").kind, "none");
  assert.equal(resolveThreadRowAttention(mobileIndex, "env-b", "mcp:launch:deadbeef").kind, "none");
});

test("mo-zokfnr R1 Blocker 1: v2/HTTPS thread links with colon-containing threadIds preserve env and reject cross-env conflicts", () => {
  assert.deepEqual(parseThreadRef("t3-thread://v2/env-b/foo:bar"), {
    env: "env-b",
    bare: "foo:bar",
    full: "env-b:foo:bar",
  });
  assert.deepEqual(parseThreadRef("https://t3.dynacom.dev/t3/env-b/foo:bar"), {
    env: "env-b",
    bare: "foo:bar",
    full: "env-b:foo:bar",
  });

  const crossEnvColonLink = {
    id: "moq-r1-colon-link-conflict",
    kind: "sign_off",
    status: "open",
    project: "OrgAlpha/ProjectAlpha",
    title: "Cross-env conflict with colon threadId in v2 link",
    environment_id: "env-a",
    thread_link: "t3-thread://v2/env-b/foo:bar",
    prompts: [{ id: "p-1", prompt: "Verify", options: [{ id: "ok", label: "OK" }] }],
  };
  assert.deepEqual(
    [...extractQuestionDeclaredEnvs(crossEnvColonLink)].sort(),
    ["env-a", "env-b"],
  );
  assert.equal(hasConflictingQuestionEnvs(crossEnvColonLink), true);
  assert.deepEqual(filterQuestionsByScope([crossEnvColonLink], { scope: "inbox" }), []);
  assert.deepEqual(buildQuestionAttentionItems([crossEnvColonLink]), []);
});

test("mo-zokfnr R1 Should-Fix 2: custom multi-colon chat_key or host_context.chat_key with v2 thread_link badges the canonical thread on Desktop and Android", () => {
  const envUuid = "11111111-2222-4333-8444-555555555555";
  const threadId = "mcp:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const chatKey = `${envUuid}:${threadId}`;
  const customChatKeyQuestion = {
    id: "moq-r1-custom-chat-key",
    kind: "sign_off",
    status: "open",
    project: "OrgAlpha/ProjectAlpha",
    title: "Custom chat_key sign-off",
    chat_key: "alpha:signoff:consolidated-20270101",
    host_context: { chat_key: "alpha:signoff:consolidated-20270101" },
    thread_link: `t3-thread://v2/${envUuid}/${threadId}`,
    prompts: [{ id: "p-1", prompt: "Verify", options: [{ id: "ok", label: "OK" }] }],
  };

  assert.equal(hasConflictingQuestionEnvs(customChatKeyQuestion), false);
  const desktopAttention = buildQuestionAttentionItems([customChatKeyQuestion]);
  assert.equal(desktopAttention.length, 1);
  assert.equal(desktopAttention[0].chatKey, chatKey);

  const mobileIndex = buildThreadAttentionIndex(
    [customChatKeyQuestion],
    mobileDeps,
    [{ environmentId: envUuid, id: threadId, title: "ProjectAlpha Orchestrator", projectName: "OrgAlpha/ProjectAlpha" }],
  );
  const mobileRow = resolveThreadRowAttention(mobileIndex, envUuid, threadId);
  assert.equal(mobileRow.kind, "ready_for_test");
  assert.equal(mobileRow.totalReadyForTest, 1);
});

test("mo-zokfnr R2 Blocker 1: angle-bracketed v2 thread links with colon threadIds preserve env and reject cross-env conflicts", () => {
  assert.deepEqual(parseThreadRef("<t3-thread://v2/env-b/foo:bar>"), {
    env: "env-b",
    bare: "foo:bar",
    full: "env-b:foo:bar",
  });

  const bracketedLinkQuestion = {
    id: "moq-r2-bracketed-link-conflict",
    kind: "sign_off",
    status: "open",
    project: "OrgAlpha/ProjectAlpha",
    title: "Cross-env conflict with bracketed v2 thread_link",
    environment_id: "env-a",
    thread_link: "<t3-thread://v2/env-b/foo:bar>",
    prompts: [{ id: "p-1", prompt: "Verify", options: [{ id: "ok", label: "OK" }] }],
  };
  assert.deepEqual(
    [...extractQuestionDeclaredEnvs(bracketedLinkQuestion)].sort(),
    ["env-a", "env-b"],
  );
  assert.equal(hasConflictingQuestionEnvs(bracketedLinkQuestion), true);
  assert.deepEqual(filterQuestionsByScope([bracketedLinkQuestion], { scope: "inbox" }), []);
  assert.deepEqual(buildQuestionAttentionItems([bracketedLinkQuestion]), []);

  const bracketedSubjectApproval = {
    id: "moq-r2-bracketed-subject-conflict",
    kind: "approval",
    status: "open",
    project: "OrgAlpha/ProjectAlpha",
    title: "Cross-env conflict with bracketed approval.subject.thread",
    environment_id: "env-a",
    approval: {
      subject: {
        thread: "<t3-thread://v2/env-b/foo:bar>",
      },
    },
    prompts: [{ id: "p-1", prompt: "Approve", options: [{ id: "ok", label: "OK" }] }],
  };
  assert.deepEqual(
    [...extractQuestionDeclaredEnvs(bracketedSubjectApproval)].sort(),
    ["env-a", "env-b"],
  );
  assert.equal(hasConflictingQuestionEnvs(bracketedSubjectApproval), true);
  assert.deepEqual(filterQuestionsByScope([bracketedSubjectApproval], { scope: "inbox" }), []);
  assert.deepEqual(buildQuestionAttentionItems([bracketedSubjectApproval]), []);
});

test("mo-zokfnr R2 Should-Fix 2: Desktop badge chatKey does not triple-prefix env for colon-containing threadIds", () => {
  const colonThreadQuestion = {
    id: "moq-r2-colon-thread-badge",
    kind: "sign_off",
    status: "open",
    project: "OrgAlpha/ProjectAlpha",
    title: "Colon threadId without known prefix",
    thread_link: "t3-thread://v2/env-b/foo:bar",
    prompts: [{ id: "p-1", prompt: "Verify", options: [{ id: "ok", label: "OK" }] }],
  };
  const items = buildQuestionAttentionItems([colonThreadQuestion]);
  assert.equal(items.length, 1);
  assert.equal(items[0].chatKey, "env-b:foo:bar");
});

test("mo-zokfnr R3 Blocker 1: bracketed HTTPS, uppercase, and unclosed links never recurse or corrupt valid batches", () => {
  assert.deepEqual(parseThreadRef("<https://t3.dynacom.dev/t3/env-b/foo:bar>"), {
    env: "env-b",
    bare: "foo:bar",
    full: "env-b:foo:bar",
  });
  assert.deepEqual(parseThreadRef("<T3-THREAD://v2/env-b/foo:bar>"), {
    env: "env-b",
    bare: "foo:bar",
    full: "env-b:foo:bar",
  });
  // Unclosed bracketed link must not recurse or throw.
  assert.doesNotThrow(() => parseThreadRef("<t3-thread://v2/env-b/foo:bar"));
  assert.doesNotThrow(() => parseThreadRef("<https://t3.dynacom.dev/env-b/foo:bar>"));

  const validQuestion = {
    id: "moq-r3-valid",
    kind: "sign_off",
    status: "open",
    project: "OrgAlpha/ProjectAlpha",
    title: "Valid sign-off in same batch",
    environment_id: "env-a",
    thread_link: "t3-thread://v2/env-a/worker-1",
    prompts: [{ id: "p-1", prompt: "Verify", options: [{ id: "ok", label: "OK" }] }],
  };
  const badBatch = [
    {
      id: "moq-r3-https-bracket",
      kind: "sign_off",
      status: "open",
      project: "OrgAlpha/ProjectAlpha",
      title: "Bracketed HTTPS link",
      environment_id: "env-a",
      thread_link: "<https://t3.dynacom.dev/env-b/foo:bar>",
      prompts: [{ id: "p-1", prompt: "Verify", options: [{ id: "ok", label: "OK" }] }],
    },
    {
      id: "moq-r3-upper-bracket",
      kind: "sign_off",
      status: "open",
      project: "OrgAlpha/ProjectAlpha",
      title: "Uppercase bracketed link conflict",
      environment_id: "env-a",
      thread_link: "<T3-THREAD://v2/env-b/foo:bar>",
      prompts: [{ id: "p-1", prompt: "Verify", options: [{ id: "ok", label: "OK" }] }],
    },
    {
      id: "moq-r3-unclosed-bracket",
      kind: "sign_off",
      status: "open",
      project: "OrgAlpha/ProjectAlpha",
      title: "Unclosed bracketed link",
      environment_id: "env-a",
      thread_link: "<t3-thread://v2/env-b/foo:bar",
      prompts: [{ id: "p-1", prompt: "Verify", options: [{ id: "ok", label: "OK" }] }],
    },
    validQuestion,
  ];

  // Uppercase bracketed cross-env conflict must be rejected.
  assert.equal(hasConflictingQuestionEnvs(badBatch[1]), true);
  // Batch filtering must not throw and must still return the valid question.
  const inboxFiltered = filterQuestionsByScope(badBatch, { scope: "inbox" });
  assert.equal(inboxFiltered.some((q) => q.id === "moq-r3-valid"), true);
  assert.equal(inboxFiltered.some((q) => q.id === "moq-r3-upper-bracket"), false);
});

test("mo-zokfnr R3 Should-Fix 2: already-prefixed colon thread_key keeps chatKey and merges with thread_link question", () => {
  const q1 = {
    id: "moq-r3-prefixed-tk",
    kind: "sign_off",
    status: "open",
    project: "OrgAlpha/ProjectAlpha",
    title: "Prefixed thread_key",
    environment_id: "env-b",
    thread_key: "env-b:foo:bar",
    prompts: [{ id: "p-1", prompt: "Verify", options: [{ id: "ok", label: "OK" }] }],
  };
  const q2 = {
    id: "moq-r3-v2-link",
    kind: "sign_off",
    status: "open",
    project: "OrgAlpha/ProjectAlpha",
    title: "Same thread via v2 thread_link",
    thread_link: "t3-thread://v2/env-b/foo:bar",
    prompts: [{ id: "p-1", prompt: "Verify", options: [{ id: "ok", label: "OK" }] }],
  };
  const items = buildQuestionAttentionItems([q1, q2]);
  assert.equal(items.length, 1);
  assert.equal(items[0].chatKey, "env-b:foo:bar");
  assert.equal(items[0].count, 2);
});
