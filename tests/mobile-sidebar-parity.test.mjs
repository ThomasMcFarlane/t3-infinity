import test from "node:test";
import assert from "node:assert/strict";
import {
  assignMobileSidebarThread,
  createMobileSidebarGroup,
  deleteMobileSidebarGroup,
  filterMobileSidebarThreads,
  normaliseMobileSidebarGroups,
  renameMobileSidebarGroup,
  sortMobileSidebarThreads,
  toggleMobileSidebarGroup,
  unassignMobileSidebarThread,
} from "../src/mobile-sidebar-parity.mjs";

const threads = [
  { key: "a", id: "a", title: "Zeta", updatedAt: "2026-12-27T00:00:00Z" },
  { key: "b", id: "b", title: "Alpha", updatedAt: "2026-12-28T00:00:00Z", hasPendingUserInput: true },
  { key: "c", id: "c", title: "Beta", updatedAt: "2026-12-26T00:00:00Z", latestRun: { status: "failed" } },
];

test("mobile sidebar ordering matches the desktop modes", () => {
  assert.deepEqual(sortMobileSidebarThreads(threads, "alphabetical").map((thread) => thread.key), ["b", "c", "a"]);
  assert.deepEqual(sortMobileSidebarThreads(threads, "status").map((thread) => thread.key), ["b", "c", "a"]);
  assert.deepEqual(sortMobileSidebarThreads(threads, "custom", ["c", "a", "b"]).map((thread) => thread.key), ["c", "a", "b"]);
});

test("needs-input filtering is opt-in and includes pending user input", () => {
  assert.deepEqual(filterMobileSidebarThreads(threads, { needsInputOnly: true }).map((thread) => thread.key), ["b"]);
  assert.equal(filterMobileSidebarThreads(threads).length, 3);
});

test("groups can be created, renamed, collapsed, assigned, removed, and deleted", () => {
  let state = createMobileSidebarGroup({}, "Priority", "priority");
  state = assignMobileSidebarThread(state, "a", "priority");
  assert.deepEqual(state.assignments, { a: "priority" });
  state = renameMobileSidebarGroup(state, "priority", "Urgent");
  assert.equal(state.groups[0].name, "Urgent");
  assert.equal(state.groups[0].inputLevel, "subthreads");
  state = toggleMobileSidebarGroup(state, "priority");
  assert.equal(state.groups[0].expanded, false);
  state = unassignMobileSidebarThread(state, "a");
  assert.deepEqual(state.assignments, {});
  state = deleteMobileSidebarGroup(state, "priority");
  assert.deepEqual(state, { groups: [], assignments: {} });
});

test("invalid persisted groups and assignments are discarded", () => {
  assert.deepEqual(normaliseMobileSidebarGroups({ groups: [{ id: "ok", name: "  Games  " }, { id: "bad", name: " " }], assignments: { a: "ok", b: "bad" } }), {
    groups: [{ id: "ok", name: "Games", expanded: true, inputLevel: "subthreads" }],
    assignments: { a: "ok" },
  });
});
