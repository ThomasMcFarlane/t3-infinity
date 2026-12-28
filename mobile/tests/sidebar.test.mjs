import test from "node:test";
import assert from "node:assert/strict";
import {
  attentionFor,
  attentionIndex,
  defaults,
  editGroup,
  groupsFor,
  keyOf,
  membership,
  move,
  needsInput,
  organise,
} from "../overlay/apps/mobile/src/features/infinity/sidebar.ts";

const group = { id: "games", name: "Games" };
const thread = (id, overrides = {}) => ({
  environmentId: "one",
  projectId: "repo",
  id,
  title: id,
  createdAt: "2026-02-01",
  updatedAt: "2026-02-01",
  ...overrides,
});
const row = (t) => ({ type: "list-thread", key: keyOf(t), item: { thread: t, pinned: false } });
function build(threads, settings = {}, projects = null, selected = null) {
  const prefs = { ...defaults(), ...settings };
  const entries = threads.filter((t) => t.id);
  const map = new Map(entries.map((t) => [keyOf(t), t]));
  const pending = new Map(
    entries.filter((t) => needsInput(attentionFor(t))).map((t) => [keyOf(t), attentionFor(t)]),
  );
  return organise(
    threads.map((t) => (t.id ? row(t) : t)),
    map,
    prefs,
    groupsFor(prefs, entries),
    pending,
    projects,
    selected,
    0,
  );
}
const titles = (result) => result.rows.flatMap((r) => (r.item ? [r.item.thread.title] : []));

test("server groups override stale device membership and never cross machine IDs", () => {
  const a = thread("alpha", { group });
  const b = thread("alpha", { environmentId: "two" });
  const prefs = { assignments: { "one:alpha": "orchestrators" } };
  const { owners } = build([a, b], prefs);
  assert.equal(owners.get(keyOf(a)).key, "custom:games");
  assert.equal(owners.get(keyOf(b)).key, "everything");
  assert.equal(owners.size, 2);
});
test("create, rename, assign, remove and delete retain chats and clean saved group settings", () => {
  const a = thread("a");
  let prefs = editGroup(defaults(), group.id, group);
  assert.ok(build([], prefs).rows.some((r) => r.name === group.name && !r.count));
  prefs.assignments[keyOf(a)] = group.id;
  prefs = editGroup(prefs, group.id, { ...group, name: "Hobbies" });
  assert.equal(build([a], prefs).owners.get(keyOf(a)).name, "Hobbies");
  prefs.sections["custom:games"] = { collapsed: true };
  assert.deepEqual(titles(build([a], prefs)), []);
  assert.deepEqual(titles(build([a], prefs, null, keyOf(a))), ["a"]);
  prefs.order = ["custom:games", "everything"];
  prefs = editGroup(prefs, group.id, null);
  assert.deepEqual(prefs.sections, {});
  assert.deepEqual(prefs.order, ["everything"]);
  assert.equal(membership(prefs, a), null);
  assert.deepEqual(titles(build([a], prefs)), ["a"]);
});
test("attention covers native input, subagent requests, approvals and simultaneous flags", () => {
  const a = thread("a", { hasPendingUserInput: true });
  const b = thread("b", { pendingSubagentRequest: "approval" });
  const c = thread("c", { hasPendingApprovals: true, pendingSubagentRequest: "user_input" });
  assert.deepEqual(attentionFor(c), { approval: true, input: true, question: false });
  assert.equal(needsInput(attentionFor(thread("none"))), false);
  assert.deepEqual(titles(build([thread("none"), a, b, c], { needsInput: true })), ["a", "b", "c"]);
  assert.deepEqual(titles(build([thread("none")], { needsInput: true })), []);
});
test("keep pending, pin and collapse only display a member once", () => {
  const a = thread("a", { hasPendingApprovals: true, group });
  const b = thread("b", { group });
  assert.equal(build([a, b]).owners.get(keyOf(a)).key, "pending");
  const prefs = { sections: { "custom:games": { collapsed: true, keepPending: true } } };
  const result = build([a, b], prefs);
  assert.deepEqual(titles(result), ["a"]);
  assert.equal(result.owners.get(keyOf(a)).count, 2);
  assert.equal(
    build([a], { sections: { "custom:games": { pinned: true } } }).owners.get(keyOf(a)).key,
    "custom:games",
  );
});
test("sort modes, per-section overrides, pinned rows and manual positions", () => {
  const threads = [
    thread("Z", { updatedAt: "2026-02-02" }),
    thread("A", { createdAt: "2026-02-02" }),
    thread("B", { latestRun: { status: "running" } }),
  ];
  assert.deepEqual(titles(build(threads, { mode: "alphabetical" })), ["A", "B", "Z"]);
  assert.deepEqual(titles(build(threads, { mode: "created_at" })), ["A", "B", "Z"]);
  assert.deepEqual(titles(build(threads, { mode: "updated_at" })), ["Z", "A", "B"]);
  assert.deepEqual(titles(build(threads, { mode: "status" })), ["B", "Z", "A"]);
  const sections = { everything: { mode: "custom", pins: ["one:B"], order: ["one:Z", "one:A"] } };
  assert.deepEqual(titles(build(threads, { mode: "alphabetical", sections })), ["B", "Z", "A"]);
  assert.deepEqual(move(["a", "hidden", "b"], ["a", "b"], "a", 1), ["b", "hidden", "a"]);
});
test("project order and dedicated shelves keep every thread accessible", () => {
  const map = new Map([["one:repo", { key: "repo", name: "Project" }]]);
  const result = build(
    [
      thread("a"),
      { type: "list-snoozed-shelf" },
      thread("b"),
      { type: "list-settled-shelf" },
      thread("c"),
    ],
    { sections: { settled: { collapsed: false } } },
    map,
  );
  assert.deepEqual(titles(result), ["a", "c"]);
  assert.equal(result.owners.get("one:a").name, "Project");
  assert.equal(result.owners.get("one:b").key, "snoozed");
  assert.equal(result.owners.get("one:c").key, "settled");
});
test("ambiguous question keys fail closed and delegated attention reaches the correct parent", () => {
  const a = thread("shared", { delegatedFrom: { environmentId: "two", threadId: "parent" } });
  const b = thread("shared", { environmentId: "two" });
  const parent = thread("parent", { environmentId: "two", hasPendingApprovals: true });
  const map = new Map([a, b, parent].map((t) => [keyOf(t), t]));
  const question = { bare: a.id, approval: false, env: null };
  assert.deepEqual([...attentionIndex(map, [question]).keys()], ["two:parent"]);
  const live = attentionIndex(map, [{ ...question, env: "one" }]);
  assert.equal(live.has(keyOf(b)), false);
  assert.equal(live.get(keyOf(a)).input, true);
  assert.deepEqual(live.get(keyOf(parent)), { input: true, approval: true, question: true });
  assert.equal(attentionIndex(map, []).get(keyOf(parent)).input, false);
});
