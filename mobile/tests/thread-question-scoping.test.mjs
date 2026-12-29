import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  filterQuestionsByScope,
  isApprovalQuestion,
} from "../../src/momento-api-client.mjs";
import { deriveWidgetScope } from "../../src/t3-composer-bridge.mjs";
import { selectScopedQuestions } from "../overlay/apps/mobile/src/features/infinity/inbox.ts";

const mobileRoot = fileURLToPath(new URL("..", import.meta.url));
const useMomentoSource = readFileSync(
  join(mobileRoot, "overlay/apps/mobile/src/features/infinity/useMomento.ts"),
  "utf8",
);
const pillSource = readFileSync(
  join(mobileRoot, "overlay/apps/mobile/src/features/infinity/InfinityPill.tsx"),
  "utf8",
);
const patch02Source = readFileSync(
  join(mobileRoot, "patches/02-native-attention.patch"),
  "utf8",
);

const sampleQuestions = [
  {
    id: "q-thread-a-input",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:thread-a",
    prompts: [{ id: "p1", prompt: "Question for thread A?" }],
  },
  {
    id: "q-thread-a-approval",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:thread-a",
    approval: { action: "deploy" },
  },
  {
    id: "q-thread-b-input",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:thread-b",
    prompts: [{ id: "p2", prompt: "Question for thread B?" }],
  },
  {
    id: "q-thread-b-approval",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:thread-b",
    approval: { action: "restart" },
  },
  {
    id: "q-thread-a-other-env",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq1:thread-a",
    prompts: [{ id: "p3", prompt: "Same bare id on different env" }],
  },
  {
    id: "q-global-unattached",
    status: "open",
    project: null,
    prompts: [{ id: "p4", prompt: "Global owner question?" }],
  },
  {
    id: "q-project-only",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    prompts: [{ id: "p5", prompt: "Project-wide question without thread" }],
  },
  {
    id: "q-project-alias",
    status: "open",
    project: "DynacomSolutions/t3-infinity",
    prompts: [{ id: "p5b", prompt: "Project-wide question under alias" }],
  },
  {
    id: "q-thread-a-child",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:child-of-a",
    prompts: [{ id: "p6", prompt: "Descendant question for thread A" }],
  },
  {
    id: "q-thread-a-child-other-env",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq1:child-of-a-other-env",
    prompts: [{ id: "p6b", prompt: "Cross-env descendant excluded by env isolation" }],
  },
  {
    id: "q-thread-a-issue",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    issue_id: "mo-issue-a",
    prompts: [{ id: "p7", prompt: "Issue question linked to thread A" }],
  },
  {
    id: "q-closed",
    status: "answered",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:thread-a",
    prompts: [{ id: "p8", prompt: "Already answered" }],
  },
  {
    id: "q-conflict",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:thread-a",
    host_context: { chat_key: "hq1:thread-a" },
    prompts: [{ id: "p9", prompt: "Conflicting envs" }],
  },
];

function summarize(items) {
  let input = 0;
  let approval = 0;
  for (const q of items) {
    if (isApprovalQuestion(q)) approval++;
    else input++;
  }
  return {
    ids: items.map((q) => q.id),
    input,
    approval,
    total: items.length,
  };
}

test("mo-vgzbn2: thread titled Inbox with a real threadId aggregates all open non-conflicting questions", () => {
  const scope = deriveWidgetScope({ threadTitle: "Inbox" });
  assert.equal(scope, "inbox");
  const result = summarize(
    selectScopedQuestions(sampleQuestions, filterQuestionsByScope, {
      scope,
      threadId: "real-inbox-thread-id",
      environmentId: "hq0",
    }),
  );
  assert.deepEqual(result.ids, [
    "q-thread-a-input",
    "q-thread-a-approval",
    "q-thread-b-input",
    "q-thread-b-approval",
    "q-thread-a-other-env",
    "q-global-unattached",
    "q-project-only",
    "q-project-alias",
    "q-thread-a-child",
    "q-thread-a-child-other-env",
    "q-thread-a-issue",
  ]);
  assert.equal(result.input, 9);
  assert.equal(result.approval, 2);
});

test("mo-vgzbn2: orchestrator thread with a real threadId and projectKey returns project-scoped questions", () => {
  const scope = deriveWidgetScope({ threadTitle: "T3 Infinity Orchestrator" });
  assert.equal(scope, "project");
  const result = summarize(
    selectScopedQuestions(sampleQuestions, filterQuestionsByScope, {
      scope,
      threadId: "orch-thread-id",
      environmentId: "hq0",
      projectKey: "ThomasMcFarlane/t3-infinity",
      projectAliases: ["DynacomSolutions/t3-infinity"],
    }),
  );
  assert.deepEqual(result.ids, [
    "q-thread-a-input",
    "q-thread-a-approval",
    "q-thread-b-input",
    "q-thread-b-approval",
    "q-project-only",
    "q-project-alias",
    "q-thread-a-child",
    "q-thread-a-issue",
  ]);
  assert.ok(!result.ids.includes("q-global-unattached"));
  assert.ok(!result.ids.includes("q-thread-a-other-env"));
  assert.ok(!result.ids.includes("q-thread-a-child-other-env"));
  assert.ok(!result.ids.includes("q-closed"));
  assert.ok(!result.ids.includes("q-conflict"));
});

test("mo-vgzbn2: non-Inbox thread A shows only thread A questions/approvals and never bleeds thread B, other envs, or global items", () => {
  const scope = deriveWidgetScope({ threadTitle: "Fix login bug" });
  assert.equal(scope, "thread");
  const result = summarize(
    selectScopedQuestions(sampleQuestions, filterQuestionsByScope, {
      scope,
      threadId: "thread-a",
      environmentId: "hq0",
    }),
  );
  assert.deepEqual(result.ids, ["q-thread-a-input", "q-thread-a-approval"]);
  assert.equal(result.input, 1);
  assert.equal(result.approval, 1);
  assert.ok(!result.ids.includes("q-thread-b-input"));
  assert.ok(!result.ids.includes("q-thread-b-approval"));
  assert.ok(!result.ids.includes("q-thread-a-other-env"));
  assert.ok(!result.ids.includes("q-global-unattached"));
  assert.ok(!result.ids.includes("q-project-only"));
  assert.ok(!result.ids.includes("q-closed"));
  assert.ok(!result.ids.includes("q-conflict"));
});

test("mo-vgzbn2: thread scope matches Desktop descendant subtaskThreadKeys and active issueIds parity", () => {
  const result = summarize(
    selectScopedQuestions(sampleQuestions, filterQuestionsByScope, {
      scope: "thread",
      threadId: "thread-a",
      environmentId: "hq0",
      subtaskThreadKeys: ["hq0:child-of-a", "hq1:child-of-a-other-env"],
      issueIds: ["mo-issue-a"],
    }),
  );
  assert.deepEqual(result.ids, [
    "q-thread-a-input",
    "q-thread-a-approval",
    "q-thread-a-child",
    "q-thread-a-issue",
  ]);
  assert.ok(!result.ids.includes("q-thread-a-child-other-env"));
  assert.ok(!result.ids.includes("q-thread-b-input"));
  assert.ok(!result.ids.includes("q-global-unattached"));
});

test("mo-vgzbn2: blank or null threadId with thread scope fails closed and never returns the inbox", () => {
  assert.deepEqual(
    selectScopedQuestions(sampleQuestions, filterQuestionsByScope, {
      scope: "thread",
      threadId: null,
      environmentId: "hq0",
    }),
    [],
  );
  assert.deepEqual(
    selectScopedQuestions(sampleQuestions, filterQuestionsByScope, {
      scope: "thread",
      threadId: "   ",
      environmentId: "hq0",
    }),
    [],
  );
  assert.deepEqual(
    selectScopedQuestions(sampleQuestions, filterQuestionsByScope, {}),
    [],
  );
});

test("mo-vgzbn2: switching Inbox -> Orchestrator -> Thread A -> Thread B -> Inbox updates counts and items with zero bleed", () => {
  const views = [
    {
      label: "inbox",
      ctx: {
        scope: deriveWidgetScope({ threadTitle: "Inbox" }),
        threadId: "real-inbox-thread-id",
        environmentId: "hq0",
      },
    },
    {
      label: "orchestrator",
      ctx: {
        scope: deriveWidgetScope({ threadTitle: "T3 Infinity Orchestrator" }),
        threadId: "orch-thread-id",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
      },
    },
    {
      label: "thread-a",
      ctx: {
        scope: deriveWidgetScope({ threadTitle: "Thread A" }),
        threadId: "thread-a",
        environmentId: "hq0",
      },
    },
    {
      label: "thread-b",
      ctx: {
        scope: deriveWidgetScope({ threadTitle: "Thread B" }),
        threadId: "thread-b",
        environmentId: "hq0",
      },
    },
    {
      label: "inbox-again",
      ctx: {
        scope: deriveWidgetScope({ threadTitle: "Inbox" }),
        threadId: "real-inbox-thread-id",
        environmentId: "hq0",
      },
    },
  ].map(({ label, ctx }) => ({
    label,
    ...summarize(selectScopedQuestions(sampleQuestions, filterQuestionsByScope, ctx)),
  }));

  assert.equal(views[0].total, 11);
  assert.equal(views[1].total, 7);
  assert.deepEqual(views[2].ids, ["q-thread-a-input", "q-thread-a-approval"]);
  assert.equal(views[2].input, 1);
  assert.equal(views[2].approval, 1);
  assert.deepEqual(views[3].ids, ["q-thread-b-input", "q-thread-b-approval"]);
  assert.equal(views[3].input, 1);
  assert.equal(views[3].approval, 1);
  assert.deepEqual(views[4].ids, views[0].ids);
  assert.equal(views[4].total, 11);
});

test("mo-vgzbn2: thread scope with no matching questions returns empty list instead of global inbox", () => {
  const result = selectScopedQuestions(sampleQuestions, filterQuestionsByScope, {
    scope: "thread",
    threadId: "quiet-thread",
    environmentId: "hq0",
  });
  assert.deepEqual(result, []);
});

test("mo-vgzbn2: patch, useMomento, and InfinityPill wire threadTitle and derived scope consistently", () => {
  assert.match(
    patch02Source,
    /<InfinityPill[\s\S]*?threadId=\{props\.selectedThread\.id\}[\s\S]*?threadTitle=\{props\.selectedThread\.title\}/,
  );
  assert.match(useMomentoSource, /deriveWidgetScope\(\{\s*scope:\s*explicitScope,\s*threadTitle\s*\}\)/);
  assert.match(useMomentoSource, /selectScopedQuestions\(/);
  assert.match(useMomentoSource, /scope:\s*derivedScope,/);
  assert.match(useMomentoSource, /projectKey,/);
  assert.match(useMomentoSource, /projectAliases,/);
  assert.match(useMomentoSource, /subtaskThreadKeys:\s*feed\?\.treeThreadKeys/);
  assert.match(useMomentoSource, /issueIds:\s*derivedScope === "thread" \? feed\?\.activeTreeIssueIds : undefined/);
  assert.match(useMomentoSource, /derivedScope === "inbox"\s*\?\s*\{\s*scope:\s*"inbox"\s*\}/);
  assert.match(useMomentoSource, /return\s*\{\s*\.\.\.snapshot,\s*questions,/);
  assert.match(
    useMomentoSource,
    /chatKey:\s*environmentId && threadId \? environmentId \+ ":" \+ threadId : undefined/,
  );
  assert.match(
    useMomentoSource,
    /export function useMomentoQuestions\(\)[\s\S]*?inbox\.getSnapshot\(\)\.questions/,
  );
  assert.match(
    pillSource,
    /deriveWidgetScope\(\{\s*scope:\s*props\.scope,\s*threadTitle:\s*props\.threadTitle\s*\}\)/,
  );
  assert.match(
    pillSource,
    /useEffect\(\(\) => \{\s*setDrawer\(null\);\s*setFilters\(\{\}\);\s*setShowFilters\(false\);\s*setShowReason\(false\);\s*\}, \[threadKey\]\);/,
  );
});
