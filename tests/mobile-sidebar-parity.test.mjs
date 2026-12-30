import test from "node:test";
import assert from "node:assert/strict";
import {
  MOBILE_SIDEBAR_STRINGS,
  assignMobileSidebarProject,
  assignMobileSidebarThread,
  clearHiddenMobileSidebarItems,
  createMobileSidebarGroup,
  deleteMobileSidebarGroup,
  filterMobileSidebarThreads,
  formatOrchestratorDisplayTitle,
  getMobileSidebarStrings,
  hideMobileSidebarItem,
  isMobileSidebarItemHidden,
  isOrchestratorTitle,
  normaliseMobileSidebarGroups,
  renameMobileSidebarGroup,
  resolveMobileSidebarLocale,
  sortMobileSidebarThreads,
  toggleMobileSidebarGroup,
  unassignMobileSidebarProject,
  unassignMobileSidebarThread,
  unhideMobileSidebarItem,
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

test("projects can be assigned, filtered, unassigned, and cleaned up on group delete", () => {
  let state = createMobileSidebarGroup({}, "Ops", "ops");
  state = assignMobileSidebarProject(state, "hq0:infra", "ops");
  assert.deepEqual(state.projectAssignments, { "hq0:infra": "ops" });
  const scoped = [
    { key: "hq0:t1", environmentId: "hq0", projectId: "infra", title: "Deploy" },
    { key: "hq0:t2", environmentId: "hq0", projectId: "web", title: "Homepage" },
  ];
  assert.deepEqual(
    filterMobileSidebarThreads(scoped, {
      groupId: "ops",
      assignments: state.assignments,
      projectAssignments: state.projectAssignments,
    }).map((t) => t.key),
    ["hq0:t1"],
  );
  state = unassignMobileSidebarProject(state, "hq0:infra");
  assert.equal(state.projectAssignments, undefined);
  state = assignMobileSidebarProject(state, "hq0:infra", "ops");
  state = deleteMobileSidebarGroup(state, "ops");
  assert.deepEqual(state, { groups: [], assignments: {} });
});

test("sections, projects, and threads can be hidden and unhidden", () => {
  let state = hideMobileSidebarItem({}, "section", "settled");
  state = hideMobileSidebarItem(state, "project", "hq0:infra");
  state = hideMobileSidebarItem(state, "thread", "hq0:t1");
  assert.equal(isMobileSidebarItemHidden(state, "section", "settled"), true);
  assert.equal(isMobileSidebarItemHidden(state, "project", "hq0:infra"), true);
  assert.equal(isMobileSidebarItemHidden(state, "thread", "hq0:t1"), true);
  const scoped = [
    { key: "hq0:t1", environmentId: "hq0", projectId: "web", title: "One" },
    { key: "hq0:t2", environmentId: "hq0", projectId: "infra", title: "Two" },
    { key: "hq0:t3", environmentId: "hq0", projectId: "web", title: "Three" },
  ];
  assert.deepEqual(
    filterMobileSidebarThreads(scoped, {
      hiddenThreads: state.hiddenThreads,
      hiddenProjects: state.hiddenProjects,
    }).map((t) => t.key),
    ["hq0:t3"],
  );
  state = unhideMobileSidebarItem(state, "thread", "hq0:t1");
  assert.equal(isMobileSidebarItemHidden(state, "thread", "hq0:t1"), false);
  state = clearHiddenMobileSidebarItems(state);
  assert.deepEqual(state.hiddenSections, []);
  assert.deepEqual(state.hiddenProjects, []);
  assert.deepEqual(state.hiddenThreads, []);
});

test("en-GB and th sidebar i18n dictionaries have matching keys", () => {
  const enKeys = Object.keys(MOBILE_SIDEBAR_STRINGS["en-GB"]).sort();
  const thKeys = Object.keys(MOBILE_SIDEBAR_STRINGS.th).sort();
  assert.deepEqual(thKeys, enKeys);
  assert.equal(resolveMobileSidebarLocale("th-TH"), "th");
  assert.equal(resolveMobileSidebarLocale("en-US"), "en-GB");
  assert.equal(getMobileSidebarStrings("th").needsInput, "รอข้อมูล");
  assert.equal(getMobileSidebarStrings("en-GB").needsInput, "Needs input");
  assert.equal(getMobileSidebarStrings("th").hiddenButton(3), "ซ่อนอยู่ (3)");
  assert.equal(getMobileSidebarStrings("en-GB").hiddenButton(3), "Hidden (3)");
  assert.equal(getMobileSidebarStrings("en-GB").hideOrchestratorSuffix, "Hide 'Orchestrator' suffix");
  assert.equal(getMobileSidebarStrings("th").hideOrchestratorSuffix, "ซ่อนคำว่า 'Orchestrator' ต่อท้าย");
});

test("orchestrator title helpers match desktop suffix stripping", () => {
  assert.equal(isOrchestratorTitle("Platform Orchestrator"), true);
  assert.equal(isOrchestratorTitle("Orchestrator"), true);
  assert.equal(isOrchestratorTitle("Short"), false);
  assert.equal(formatOrchestratorDisplayTitle("Platform Orchestrator"), "Platform");
  assert.equal(formatOrchestratorDisplayTitle("Orchestrator"), "Orchestrator");
  assert.equal(formatOrchestratorDisplayTitle("Regular chat"), "Regular chat");
});
