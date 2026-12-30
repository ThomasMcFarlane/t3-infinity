import test from "node:test";
import assert from "node:assert/strict";
import { createTrialPendingAtom } from "../src/pending-requests.js";
import { WIDGET_PROTOCOL, createWidgetAttentionStore } from "../src/widget-attention.mjs";
import {
  partitionSidebarThreads, reconcileSidebarAttention, setSidebarHoverFrozen, sidebarRequestKeys,
  shouldShowNeedsInputIndicator,
} from "../src/sidebar-sections.js";

const key = ref => ref.environmentId + ":" + ref.threadId;
const row = { environmentId: "one", id: "a", title: "Project Orchestrator", hasPendingUserInput: true };
const projection = (runtimeRequests = [], turnItems = []) => ({
  projection: { runtimeRequests, turnItems, messages: [], runs: [] },
});

function fixture(t, initial = [row]) {
  const atom = value => ({ value });
  const get = token => typeof token.value === "function" ? token.value(get) : token.value;
  const writes = [];
  const registry = { get, set(token, value) { token.value = value; writes.push(token); } };
  const shells = atom(initial);
  const connected = atom(["one", "two"]);
  const detail = atom(null);
  const store = createWidgetAttentionStore({ storage: null });
  const pending = createTrialPendingAtom(atom, registry, shells, connected, () => detail,
    atom(["one", "two"]), store, null, null);
  t.after(() => pending.dispose());
  return {
    shells, connected, detail, store, pending, writes, read: () => get(pending),
    send(items, mode = "replace") {
      store.applyMessage("feed", { protocol: WIDGET_PROTOCOL, type: "t3:widget_attention", items, mode });
    },
  };
}

test("a stale shell cannot reopen a closed summary on reconnect or hide a new request", t => {
  const request = { kind: "user_input", id: "old", status: "pending" };
  const f = fixture(t, [{ ...row, source: { pendingRuntimeRequest: request } }]);
  assert.equal(f.read()[0].id, "old");
  f.detail.value = projection();
  assert.deepEqual(f.read(), []);
  f.connected.value = [];
  const previousShells = f.shells.value;
  f.shells.value = [];
  f.detail.value = null;
  assert.deepEqual(f.read(), []);
  f.shells.value = previousShells;
  f.connected.value = ["one"];
  assert.deepEqual(f.read(), []);
  f.shells.value = [{ ...row, source: { pendingRuntimeRequest: { ...request, id: "new" } } }];
  assert.equal(f.read()[0].id, "new");
  f.shells.value = [{ ...f.shells.value[0], settledOverride: "settled" }];
  assert.deepEqual(f.read(), []);
});

test("prior requests and retained detail cannot keep disconnected, archived or missing rows", t => {
  const f = fixture(t);
  f.detail.value = projection([{ kind: "approval", id: "r", status: "pending" }]);
  assert.equal(f.read().length, 1);
  f.connected.value = [];
  assert.deepEqual(f.read(), []);
  f.connected.value = ["one"];
  assert.equal(f.read().length, 1);
  f.shells.value = [{ ...row, archivedAt: "2026-01-01" }];
  assert.deepEqual(f.read(), []);
  f.shells.value = [row];
  assert.equal(f.read().length, 1);
  f.shells.value = [];
  assert.deepEqual(f.read(), []);
});

test("permission prompts use the pill's approval channel and keep the native response target", t => {
  const f = fixture(t);
  const input = { id: "permission", kind: "user_input", status: "pending", responseCapability: { type: "live" } };
  const prompt = { type: "user_input_request", requestId: input.id, questions: [{
    id: "access", header: "Allow access", question: "Allow access?",
    options: [{ label: "Allow once" }, { label: "Deny" }],
  }] };
  f.detail.value = projection([input], [prompt]);
  const requests = f.read();
  assert.equal(requests[0].kind, "question");
  const keys = sidebarRequestKeys(requests, key);
  assert.deepEqual([...keys.approval], ["one:a"]);
  assert.equal(keys.input.size, 0);
  f.detail.value = projection([input], []);
  assert.equal(sidebarRequestKeys(f.read(), key).input.size, 1);
  f.detail.value = projection([{ ...input, kind: "approval", expiresAt: "2000-01-01T00:00:00Z" }]);
  assert.deepEqual(f.read(), []);
});

test("widget patch clears the scoped indicator and Inbox despite cached native parent hints", t => {
  const f = fixture(t, [row, { ...row, environmentId: "two" }]);
  f.send([{ threadId: "a", state: "needs_input" }]);
  assert.deepEqual(f.read(), []);
  f.send([{ chatKey: "missing:a", state: "needs_input", project: "Project" }]);
  assert.deepEqual(f.read(), []);
  const item = { chatKey: "one:a", state: "both" };
  f.send([item]);
  const { approval, input } = sidebarRequestKeys(f.read(), key);
  assert.deepEqual([...approval], ["one:a"]);
  assert.deepEqual([...input], ["one:a"]);
  f.send([{ ...item, status: "answered" }], "patch");
  const cleared = sidebarRequestKeys(f.read(), key);
  assert.equal(shouldShowNeedsInputIndicator("one:inbox", cleared.input, { inTrialShelf: "inbox" }), false);
  const clean = reconcileSidebarAttention({ ...row, hasPendingApprovals: true, pendingSubagentRequest: {} },
    { trialNeedsApproval: cleared.approval.has("one:a"), trialNeedsInput: cleared.input.has("one:a") });
  assert.equal(clean.hasPendingApprovals, false);
  assert.equal(clean.hasPendingUserInput, false);
  assert.equal(clean.pendingSubagentRequest, null);
});

test("hover preserves ordering without pinning a removed row or resolved request", t => {
  t.after(() => setSidebarHoverFrozen(false));
  const active = [{ ...row, title: "A" }];
  const list = (allThreads, pendingKeys) => partitionSidebarThreads({ active, allThreads, pendingKeys });
  assert.ok(list(active, ["one:a"]).pendingKeys.has("one:a"));
  setSidebarHoverFrozen(true);
  assert.equal(list(active, []).pendingKeys.size, 0);
  assert.equal(list([{ ...row, settledOverride: "settled" }], []).active.length, 0);
  const gone = list([], ["one:a"]);
  assert.equal(gone.pendingKeys.size, 0);
  assert.equal(gone.active.length, 0);
  assert.equal(gone.renderedThreadKeys.has("one:a"), false);
});

const summaryRow = (id, extra = {}) => ({
  ...row, source: { pendingRuntimeRequest: { id, kind: "user_input", ...extra } },
});

const datedDetail = (request, updatedAt) => ({
  projection: { ...projection([request]).projection, updatedAt: { epochMilliseconds: updatedAt } },
});

test("resolution survives stale detail, partial sources and sibling summaries across reconnect", t => {
  const a = { id: "a", kind: "user_input", status: "pending", createdAt: 500 };
  const shell = summaryRow("a", a);
  const f = fixture(t, [shell]);
  assert.equal(f.read()[0].id, "a");
  f.detail.value = datedDetail({ ...a, status: "resolved", resolvedAt: 2000 }, 2000);
  assert.deepEqual(f.read(), []);
  f.shells.value = [{ ...row, source: {} }];
  assert.deepEqual(f.read(), []);
  f.detail.value = null;
  f.connected.value = [];
  f.shells.value = [];
  assert.deepEqual(f.read(), []);
  f.connected.value = ["one"];
  assert.deepEqual(f.read(), []);
  f.shells.value = [shell];
  assert.deepEqual(f.read(), []);
  for (const time of [1000, 2000, undefined]) {
    f.detail.value = time ? datedDetail(a, time) : projection([{ ...a, createdAt: undefined }]);
    assert.deepEqual(f.read(), []);
    f.detail.value = null;
    assert.deepEqual(f.read(), []);
  }
  f.shells.value = [summaryRow("b", { createdAt: 3000 })];
  assert.equal(f.read()[0].id, "b");
  f.shells.value = [shell, { ...shell, environmentId: "two" }];
  f.connected.value = ["one", "two"];
  assert.deepEqual(f.read().map(r => r.threadKey), ["two:a"]);
  f.shells.value = [summaryRow("a", { createdAt: 3000 })];
  assert.equal(f.read()[0].id, "a");
  f.shells.value = [shell];
  assert.deepEqual(f.read(), []);
  f.detail.value = datedDetail({ ...a, updatedAt: 4000 }, 4000);
  assert.equal(f.read()[0].id, "a");
  f.detail.value = null;
  assert.deepEqual(f.read(), []);
});

test("a newer summary does not mask resolution of an older version of the same ID", t => {
  const f = fixture(t, [summaryRow("a", { createdAt: 3000 })]);
  f.detail.value = datedDetail({ id: "a", status: "resolved", resolvedAt: 2000 }, 2000);
  assert.equal(f.read()[0].id, "a");
  f.detail.value = null;
  f.shells.value = [summaryRow("a", { createdAt: 1000 })];
  assert.deepEqual(f.read(), []);
});

test("only a newer revision can reopen the same undated request in detail", t => {
  const f = fixture(t);
  const a = { id: "a", kind: "user_input", status: "pending" };
  f.detail.value = projection([{ ...a, status: "resolved", revision: 2 }]);
  assert.deepEqual(f.read(), []);
  for (const revision of [1, 2, undefined, 3]) {
    f.detail.value = projection([{ ...a, revision }]);
    assert.equal(f.read().length, revision === 3 ? 1 : 0);
  }
});

test("detail expiry wakes the remaining summary and rejects replays after disconnection", t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const f = fixture(t, [summaryRow("a", { createdAt: 500 })]);
  f.detail.value = datedDetail({
    id: "a", kind: "user_input", status: "pending", createdAt: 500, expiresAt: 2000,
  }, 900);
  assert.equal(f.read().length, 1);
  f.detail.value = null;
  assert.equal(f.read().length, 1);
  t.mock.timers.tick(1000);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.read(), []);
  f.shells.value = [summaryRow("a", { createdAt: 500 })];
  assert.deepEqual(f.read(), []);
  f.shells.value = [summaryRow("a", { createdAt: 2001 })];
  assert.equal(f.read().length, 1);
});

test("a newer request replaces a learned deadline without inheriting stale expiry", t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const f = fixture(t, [summaryRow("a", { createdAt: 500 })]);
  const old = { id: "a", kind: "user_input", status: "pending", createdAt: 500, expiresAt: 1500 };
  f.detail.value = datedDetail(old, 900);
  assert.equal(f.read().length, 1);
  f.shells.value = [summaryRow("a", { createdAt: 1100 })];
  assert.equal(f.read().length, 1);
  f.detail.value = null;
  assert.equal(f.read().length, 1);
  t.mock.timers.tick(500);
  assert.equal(f.writes.length, 0);
  assert.equal(f.read().length, 1);
  f.detail.value = datedDetail({ ...old, createdAt: 1100, expiresAt: 2000 }, 1600);
  assert.equal(f.read().length, 1);
  f.detail.value = null;
  assert.equal(f.read().length, 1);
  t.mock.timers.tick(500);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.read(), []);
});

test("connection and partial list updates do not acknowledge closed request IDs", t => {
  for (const offline of [true, false]) {
    const f = fixture(t, [summaryRow("old")]);
    f.detail.value = projection([{ id: "old", kind: "user_input", status: "answered" }]);
    assert.deepEqual(f.read(), []);
    f.detail.value = null;
    if (offline) f.connected.value = [];
    f.shells.value = [];
    assert.deepEqual(f.read(), []);
    f.connected.value = ["one"];
    assert.deepEqual(f.read(), []);
    f.shells.value = [summaryRow("old")];
    assert.deepEqual(f.read(), []);
    f.shells.value = [summaryRow("next")];
    assert.equal(f.read()[0].id, "next");
  }
});

test("older detail cannot close a later request or hide it when the stream stops", t => {
  const f = fixture(t, [summaryRow("next", { createdAt: "2026-02-01T12:00:02Z" })]);
  const old = { id: "other", kind: "approval", status: "pending" };
  f.detail.value = projection([old]);
  f.detail.value.projection.updatedAt = "2026-02-01T12:00:01Z";
  assert.deepEqual(f.read().map(r => r.id), ["next", "other"]);
  f.detail.value = null;
  assert.deepEqual(f.read().map(r => r.id), ["next"]);
  f.detail.value = projection();
  f.detail.value.projection.thread = { updatedAt: "2026-02-01T12:00:03Z" };
  assert.deepEqual(f.read(), []);
  f.detail.value = null;
  assert.deepEqual(f.read(), []);
});

test("settlement suppresses stale loaded detail including request cards", t => {
  const f = fixture(t, [summaryRow("a")]);
  f.detail.value = projection([{ id: "a", kind: "user_input", status: "pending" }],
    [{ threadId: "a", id: "card", type: "feedback_request", feedbackStatus: "pending" }]);
  assert.equal(f.read().length, 2);
  f.shells.value = [{ ...f.shells.value[0], settledOverride: "settled" }];
  assert.deepEqual(f.read(), []);
});

test("the next expiry invalidates pending without another shell or detail update", t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  const f = fixture(t, [summaryRow("a")]);
  f.detail.value = projection([
    { id: "a", kind: "user_input", status: "pending", expiresAt: 1100 },
    { id: "b", kind: "approval", status: "pending" },
  ], [{ type: "approval_request", requestId: "b", expires_at: 1200 }]);
  assert.equal(f.read().length, 2);
  t.mock.timers.tick(100);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.read().map(r => r.id), ["b"]);
  t.mock.timers.tick(100);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.read(), []);
  f.detail.value = null;
  assert.deepEqual(f.read(), []);
  f.shells.value = [summaryRow("later", { expiresAt: 1300 })];
  assert.equal(f.read().length, 1);
  f.pending.dispose();
  t.mock.timers.tick(100);
  assert.equal(f.writes.length, 2);
});

test("answering one widget question preserves its sibling approval and newer question", t => {
  const f = fixture(t);
  const a = { chatKey: "one:a", state: "needs_input", questionId: "old" };
  const b = { chatKey: "one:a", state: "needs_approval", approvalId: "approve" };
  const answer = { ...a, status: "answered" };
  for (const items of [[a, b], [b, a]]) {
    f.send([]);
    f.send(items);
    assert.equal(f.read().length, 2);
    f.send([answer], "patch");
    assert.deepEqual(f.read().map(r => r.approvalId), ["approve"]);
    assert.equal(f.store.getSnapshot()[0].count, 1);
  }
  f.send([{ ...a, questionId: "new" }]);
  f.send([answer], "patch");
  assert.deepEqual(f.read().map(r => r.questionId), ["new"]);
  f.send([a], "patch");
  assert.deepEqual(f.read().map(r => r.questionId), ["new"]);
});

test("a terminal widget event before its pending replay is scoped to its source and target", t => {
  const f = fixture(t);
  const a = { chatKey: "one:a", state: "needs_input", questionId: "q" };
  f.send([{ ...a, status: "answered" }], "patch");
  f.send([a], "patch");
  assert.deepEqual(f.read(), []);
  f.send([{ ...a, chatKey: "one:b" }], "patch");
  assert.equal(f.store.getSnapshot()[0].chatKey, "one:b");
  f.store.applyMessage("second", { protocol: WIDGET_PROTOCOL, type: "t3:widget_attention", ...a });
  assert.equal(f.read()[0].questionId, "q");
});

test("an expiry on the summary also applies to undated live detail", t => {
  const f = fixture(t, [summaryRow("a", { expiresAt: "2000-01-01T00:00:00Z" })]);
  f.detail.value = projection([{ id: "a", kind: "user_input", status: "pending" }]);
  assert.deepEqual(f.read(), []);
});

test("individual patches retain all live members and stale snapshots cannot restore answers", t => {
  const f = fixture(t);
  const a = { chatKey: "one:a", state: "needs_input", questionId: "old" };
  const b = { chatKey: "one:a", state: "needs_approval", approvalId: "approve" };
  const c = { ...a, questionId: "new" };
  for (const item of [a, b, c]) f.send([item], "patch");
  assert.equal(f.store.getSnapshot()[0].count, 3);
  f.send([{ ...a, status: "answered" }], "patch");
  assert.equal(f.store.getSnapshot()[0].count, 2);
  f.send([a, b, c]);
  assert.equal(f.store.getSnapshot()[0].count, 2);
  f.send([{ ...b, status: "resolved" }], "patch");
  assert.deepEqual(f.read().map(r => r.questionId), ["new"]);
});

test("mo-9i6m65: question and secret_request approval for same orchestrator yield both icons and Inbox attrs", async t => {
  const { inboxTopRow, renderSidebarAttentionIcons } = await import("../src/sidebar-sections.js");
  const f = fixture(t);
  f.send([
    { chatKey: "one:a", state: "needs_input", questionId: "q-1", label: "Need decision" },
    { chatKey: "one:a", state: "needs_approval", kind: "secret_request", approvalId: "sec-1", label: "Secret read for psychozone" },
  ]);
  const keys = sidebarRequestKeys(f.read(), ref => `${ref.environmentId}:${ref.threadId}`);
  assert.equal(keys.approval.has("one:a"), true);
  assert.equal(keys.input.has("one:a"), true);
  assert.equal(shouldShowNeedsInputIndicator("one:inbox", keys.approval, { inTrialShelf: "inbox" }), true);
  assert.equal(shouldShowNeedsInputIndicator("one:inbox", keys.input, { inTrialShelf: "inbox" }), true);

  const jsx = (type, props, key) => ({ type, props, key });
  const icons = renderSidebarAttentionIcons(jsx, {
    hasApproval: keys.approval.has("one:a"),
    hasInput: keys.input.has("one:a"),
  });
  assert.equal(icons.props["data-t3-attention-kind"], "both");
  assert.equal(icons.props.children.length, 2);

  const inboxRow = inboxTopRow(jsx, { id: "inbox", title: "Inbox" }, {
    key: "one:inbox",
    hasPending: true,
    hasApproval: shouldShowNeedsInputIndicator("one:inbox", keys.approval, { inTrialShelf: "inbox" }),
    hasInput: shouldShowNeedsInputIndicator("one:inbox", keys.input, { inTrialShelf: "inbox" }),
  });
  assert.equal(inboxRow.props["data-t3-inbox-needs-approval"], "true");
  assert.equal(inboxRow.props["data-t3-inbox-attention-kind"], "both");

  const emptyInboxRow = inboxTopRow(jsx, { id: "inbox", title: "Inbox" }, {
    key: "one:inbox",
    hasPending: false,
    hasApproval: false,
    hasInput: false,
  });
  assert.equal(emptyInboxRow.props["data-t3-inbox-needs-approval"], undefined);
  assert.equal(emptyInboxRow.props["data-t3-inbox-attention-kind"], undefined);
});
