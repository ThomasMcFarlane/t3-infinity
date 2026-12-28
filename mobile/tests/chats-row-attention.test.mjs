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
  assert.match(badgesSource, /#fbbf24/);
  assert.match(badgesSource, /#a16207/);
  assert.match(badgesSource, /#7ba7ff/);
  assert.match(badgesSource, /#2563eb/);
  assert.match(badgesSource, /min-w-0 shrink-0/);
  assert.match(badgesSource, /numberOfLines=\{1\}/);
});
