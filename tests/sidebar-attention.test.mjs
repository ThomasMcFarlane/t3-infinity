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
  const registry = { get, set(token, value) { token.value = value; } };
  const shells = atom(initial);
  const connected = atom(["one", "two"]);
  const detail = atom(null);
  const store = createWidgetAttentionStore({ storage: null });
  const pending = createTrialPendingAtom(atom, registry, shells, connected, () => detail,
    atom(["one", "two"]), store, null, null);
  t.after(() => pending.dispose());
  return {
    shells, connected, detail, read: () => get(pending),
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
