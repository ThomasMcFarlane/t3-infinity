import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  assignGroup,
  assignProjectGroup,
  clearHidden,
  createStatusObserver,
  attentionFor,
  attentionIndex,
  defaults,
  editGroup,
  filterNativeThreads,
  groupsFor,
  hiddenCount,
  hideItem,
  isInboxThread,
  keyOf,
  membership,
  migrateSidebarPreferences,
  move,
  needsInput,
  organise,
  pinInboxRowFirst,
  selectFallbackInboxThread,
  selectInboxRow,
  unhideItem,
  usesCustomLayout,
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
test("Everything else cannot claim group members by moving or pinning above them", () => {
  const local = thread("local");
  const synced = thread("synced", { group, hasPendingUserInput: true });
  const other = thread("other");
  for (const pinned of [false, true]) {
    const { ordered, owners } = build([local, synced, other], {
      assignments: { [keyOf(local)]: group.id },
      order: pinned ? [] : ["pending", "everything", "custom:games"],
      sections: { everything: { pinned }, "custom:games": { keepPending: true } },
    });
    assert.equal(ordered[0].key, "everything");
    assert.equal(owners.get(keyOf(other)).key, "everything");
    assert.equal(owners.get(keyOf(local)).key, "custom:games");
    assert.equal(owners.get(keyOf(synced)).key, "custom:games");
  }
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
  assert.deepEqual(attentionFor(c), { approval: true, input: true, adr: false, readyForTest: false, question: false });
  assert.equal(needsInput(attentionFor(thread("none"))), false);
  // Persisted needsInput no longer filters out chats in organise(); all chats stay visible,
  // sorted by unified attention importance (approval+input > approval > input > idle).
  assert.deepEqual(titles(build([thread("none"), a, b, c], { needsInput: true })), [
    "c",
    "b",
    "a",
    "none",
  ]);
  assert.deepEqual(titles(build([thread("none")], { needsInput: true })), ["none"]);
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
  assert.deepEqual(live.get(keyOf(parent)), { input: true, approval: true, adr: false, readyForTest: false, question: true });
  assert.equal(attentionIndex(map, []).get(keyOf(parent)).input, false);
});

test("the settled total includes the visible page, selected exceptions and unloaded chats once", () => {
  const chat = thread("settled");
  const map = new Map([[keyOf(chat), chat]]);
  function shelf(total, expanded, selected = null) {
    const prefs = { ...defaults(), sections: { settled: { collapsed: !expanded } } };
    const items = [{ type: "list-settled-shelf", count: total }];
    if (expanded || selected) items.push(row(chat));
    return organise(items, map, prefs, new Map(), new Map(), null, selected, total);
  }
  assert.deepEqual(shelf(0, false).ordered, []);
  assert.equal(shelf(1, false).ordered[0].count, 1);
  assert.deepEqual(titles(shelf(1, true)), ["settled"]);
  assert.equal(shelf(5, true).ordered[0].count, 5);
  const selected = shelf(1, false, keyOf(chat));
  assert.equal(selected.ordered[0].count, 1);
  assert.deepEqual(titles(selected), ["settled"]);
});

test("migrating legacy preferences resets persisted needsInput and keeps chats visible", () => {
  const a = thread("alpha", { hasPendingUserInput: true });
  const b = thread("beta");
  const migrated = migrateSidebarPreferences({
    groups: [],
    order: ["pending", "everything"],
    needsInput: true,
    assignments: {},
  });
  assert.equal(migrated.needsInput, false);
  assert.deepEqual(titles(build([a, b], migrated)), ["alpha", "beta"]);
});

test("migrating legacy preferences prunes empty default Orchestrators group and cleans hiddenSections, order, and sections", () => {
  const migrated = migrateSidebarPreferences({
    groups: [
      { id: "orchestrators", name: "  Orchestrators " },
      { id: "qa", name: "QA" },
    ],
    order: ["pending", "custom:orchestrators", "custom:qa", "everything"],
    hiddenSections: ["custom:orchestrators", "everything"],
    sections: {
      "custom:orchestrators": { collapsed: true, hideOrchestratorSuffix: true },
      "custom:qa": { collapsed: false },
    },
    assignments: {},
    projectAssignments: {},
  });
  assert.deepEqual(
    migrated.groups.map((g) => g.id),
    ["qa"],
  );
  assert.deepEqual(migrated.order, ["pending", "custom:qa", "everything"]);
  assert.deepEqual(migrated.hiddenSections, ["everything"]);
  assert.equal(Object.hasOwn(migrated.sections, "custom:orchestrators"), false);
  assert.deepEqual(migrated.sections["custom:qa"], { collapsed: false });
});

test("migrating legacy preferences preserves renamed empty orchestrators group and non-empty default group", () => {
  const renamed = migrateSidebarPreferences({
    groups: [{ id: "orchestrators", name: "Leads" }],
    order: ["pending", "custom:orchestrators", "everything"],
    hiddenSections: ["custom:orchestrators"],
    sections: { "custom:orchestrators": { collapsed: true } },
    assignments: {},
    projectAssignments: {},
  });
  assert.deepEqual(renamed.groups, [{ id: "orchestrators", name: "Leads" }]);
  assert.deepEqual(renamed.order, ["pending", "custom:orchestrators", "everything"]);
  assert.deepEqual(renamed.hiddenSections, ["custom:orchestrators"]);
  assert.deepEqual(renamed.sections["custom:orchestrators"], { collapsed: true });

  const withMember = migrateSidebarPreferences({
    groups: [{ id: "orchestrators", name: "Orchestrators" }],
    order: ["pending", "custom:orchestrators", "everything"],
    hiddenSections: [],
    sections: {},
    assignments: { "one:alpha": "orchestrators" },
    projectAssignments: {},
  });
  assert.deepEqual(withMember.groups, [{ id: "orchestrators", name: "Orchestrators" }]);
});

test("SidebarControls.tsx contains no removed Needs input filter or inputLevel toggle", () => {
  const source = readFileSync(
    new URL("../overlay/apps/mobile/src/features/infinity/SidebarControls.tsx", import.meta.url),
    "utf8",
  );
  assert.equal(source.includes("inputLevelTopLevel"), false);
  assert.equal(source.includes("inputLevelSubthreads"), false);
  assert.equal(source.includes("settings.inputLevel"), false);
  assert.equal(source.includes("Needs input:"), false);
});

test("status order follows the desktop comparator across completion, edits and transitions", async () => {
  const { applySectionSortMode } = await import("../../src/sidebar-sections.js");
  const { isThreadShellActive } = await import("../../src/thread-running-state.mjs");
  const observe = createStatusObserver(isThreadShellActive);
  const statusChangedMap = new Map();
  const prefs = { ...defaults(), mode: "status" };
  const chats = [
    thread("a", { latestRun: { status: "completed", completedAt: "2026-02-03" }, updatedAt: "2026-02-04" }),
    thread("B", { latestRun: { status: "completed", completedAt: "2026-02-02" }, updatedAt: "2026-02-05" }),
    thread("b", { statusChangedAt: "2026-02-05", updatedAt: "2026-02-09" }),
    thread("c", { latestRun: { status: "failed" }, runtime: { status: "running" } }),
    thread("d", { latestRun: { status: "running", updatedAt: "2026-02-08" } }),
    thread("e", { latestTurn: { completedAt: "2026-02-07" }, updatedAt: "2026-02-10" }),
  ];
  function checkOrder() {
    const desktop = applySectionSortMode(chats, "everything", { sortMode: "status", statusChangedMap });
    const mobile = organise(chats.map(row), new Map(), prefs, new Map(), new Map(), null, null, 0, [], observe);
    assert.deepEqual(titles(mobile), desktop.map((t) => t.title));
  }
  checkOrder();
  chats[0].updatedAt = "2026-02-11";
  checkOrder();
  chats[0].latestRun.status = "running";
  checkOrder();
});

test("a local assignment keeps server group metadata after the remote member disappears", () => {
  const local = thread("local");
  const remote = thread("server", { group });
  const destination = groupsFor(defaults(), [remote]).get(group.id);
  const prefs = JSON.parse(JSON.stringify(assignGroup(defaults(), keyOf(local), destination, false)));
  assert.equal(build([local], prefs).owners.get(keyOf(local)).name, "Games");
  const renamed = assignGroup(prefs, keyOf(local), { ...group, name: "New name" }, false);
  assert.equal(renamed.groups.filter((g) => g.id === group.id).length, 1);
  assert.equal(build([local], renamed).owners.get(keyOf(local)).name, "New name");
  assert.equal(membership(assignGroup(renamed, keyOf(local), null, false), local), null);
  assert.equal(Object.hasOwn(assignGroup(renamed, keyOf(local), group, true).assignments, keyOf(local)), false);
});

test("project assignment groups threads and cleans up on group deletion", () => {
  const a = thread("alpha", { projectId: "repo-a" });
  const b = thread("beta", { projectId: "repo-b" });
  let prefs = assignProjectGroup(defaults(), ["one:repo-a"], group);
  assert.equal(build([a, b], prefs).owners.get(keyOf(a)).key, "custom:games");
  assert.equal(build([a, b], prefs).owners.get(keyOf(b)).key, "everything");
  prefs = editGroup(prefs, group.id, null);
  assert.deepEqual(prefs.projectAssignments, {});
  assert.equal(build([a, b], prefs).owners.get(keyOf(a)).key, "everything");
});

test("hiding sections, projects, and threads removes them until unhidden", () => {
  const a = thread("alpha", { projectId: "repo-a" });
  const b = thread("beta", { projectId: "repo-b" });
  const c = thread("gamma", { projectId: "repo-c" });
  let prefs = hideItem(defaults(), "thread", keyOf(a));
  prefs = hideItem(prefs, "project", "one:repo-b");
  assert.equal(hiddenCount(prefs), 2);
  assert.deepEqual(titles(build([a, b, c], prefs)), ["gamma"]);
  prefs = hideItem(prefs, "section", "everything");
  assert.equal(hiddenCount(prefs), 3);
  assert.deepEqual(titles(build([a, b, c], prefs)), []);
  prefs = unhideItem(prefs, "section", "everything");
  assert.deepEqual(titles(build([a, b, c], prefs)), ["gamma"]);
  prefs = clearHidden(prefs);
  assert.equal(hiddenCount(prefs), 0);
  assert.deepEqual(titles(build([a, b, c], prefs)), ["alpha", "beta", "gamma"]);
});

test("Pending section cannot be hidden and persisted hidden pending never drops needs-input chats", () => {
  const waiting = thread("waiting", { hasPendingUserInput: true });
  const approval = thread("approval", { hasPendingApprovals: true });
  const idle = thread("idle");

  // hideItem refuses to hide the pending section.
  const attempted = hideItem(defaults(), "section", "pending");
  assert.deepEqual(attempted.hiddenSections, []);

  // Even if "pending" is persisted in hiddenSections from an older build,
  // organise() keeps pending rows visible, sorted by importance (approval > input).
  const legacyPrefs = { hiddenSections: ["pending"] };
  assert.deepEqual(titles(build([waiting, approval, idle], legacyPrefs)), [
    "approval",
    "waiting",
    "idle",
  ]);
});

test("Native order stays native when items are hidden and filters hidden threads and projects", () => {
  const a = thread("alpha", { projectId: "repo-a" });
  const b = thread("beta", { projectId: "repo-b" });
  const c = thread("gamma", { projectId: "repo-c" });
  let prefs = hideItem(defaults(), "thread", keyOf(a));
  prefs = hideItem(prefs, "project", "one:repo-b");

  assert.equal(hiddenCount(prefs), 2);
  assert.equal(usesCustomLayout("native", prefs, false), false);
  assert.equal(usesCustomLayout("native", { ...prefs, needsInput: true }, false), false);
  assert.equal(usesCustomLayout("groups", prefs, false), true);
  assert.equal(usesCustomLayout("projects", prefs, true), false);

  assert.deepEqual(
    filterNativeThreads([c, a, b], prefs).map((t) => t.title),
    ["gamma"],
  );
  // No hidden items preserves order and all rows.
  assert.deepEqual(
    filterNativeThreads([c, a, b], defaults()).map((t) => t.title),
    ["gamma", "alpha", "beta"],
  );
});

test("defaults has no built-in Orchestrators group and never auto-assigns by title", () => {
  const orch = thread("Platform Orchestrator", { projectId: "repo-a" });
  const regular = thread("regular", { projectId: "repo-a" });
  assert.deepEqual(defaults().groups, []);
  assert.equal(membership(defaults(), orch), null);
  assert.equal(membership(defaults(), regular), null);

  const built = build([orch, regular]);
  assert.equal(built.ordered.some((s) => s.key === "custom:orchestrators"), false);
  assert.equal(built.owners.get(keyOf(orch)).key, "everything");
  assert.equal(built.owners.get(keyOf(regular)).key, "everything");
});

test("hideOrchestratorSuffix strips trailing Orchestrator for display and alphabetical sort", () => {
  const alpha = thread("Alpha Orchestrator");
  const beta = thread("Beta Chat");
  const gamma = thread("Gamma Orchestrator");
  const plain = build([alpha, beta, gamma], { mode: "alphabetical" });
  assert.deepEqual(titles(plain), ["Alpha Orchestrator", "Beta Chat", "Gamma Orchestrator"]);

  const hidden = build([alpha, beta, gamma], {
    mode: "alphabetical",
    sections: { everything: { hideOrchestratorSuffix: true } },
  });
  assert.deepEqual(titles(hidden), ["Alpha", "Beta Chat", "Gamma"]);
});

test("deleting a custom group clears all member assignments for project fallback", () => {
  const regular = thread("regular", { projectId: "repo-a" });
  const orch = thread("Platform Orchestrator", { projectId: "repo-a" });
  const games = { id: "games", name: "Games" };
  const team = { id: "team", name: "Team" };

  let prefs = editGroup(defaults(), games.id, games);
  prefs.assignments[keyOf(regular)] = games.id;
  prefs.assignments[keyOf(orch)] = games.id;

  prefs = editGroup(prefs, games.id, null);
  assert.equal(Object.hasOwn(prefs.assignments, keyOf(regular)), false);
  assert.equal(Object.hasOwn(prefs.assignments, keyOf(orch)), false);
  assert.equal(membership(prefs, regular), null);
  assert.equal(membership(prefs, orch), null);

  // Subsequent project-level group assignment picks up both former members.
  prefs = assignProjectGroup(prefs, ["one:repo-a"], team);
  assert.equal(membership(prefs, regular), team.id);
  assert.equal(membership(prefs, orch), team.id);
});

test("hidden threads and projects stay filtered when Needs input and search are both active", () => {
  const hiddenPending = thread("hidden-pending", {
    projectId: "repo-a",
    hasPendingUserInput: true,
  });
  const hiddenProjPending = thread("hidden-proj-pending", {
    projectId: "repo-b",
    hasPendingApprovals: true,
  });
  const visiblePending = thread("visible-pending", {
    projectId: "repo-c",
    hasPendingUserInput: true,
  });
  const visibleIdle = thread("visible-idle", { projectId: "repo-c" });
  let prefs = { ...defaults(), needsInput: true };
  prefs = hideItem(prefs, "thread", keyOf(hiddenPending));
  prefs = hideItem(prefs, "project", "one:repo-b");

  // Search forces native (non-custom) layout even when needsInput is enabled.
  assert.equal(usesCustomLayout("groups", prefs, true), false);
  const all = [hiddenPending, hiddenProjPending, visiblePending, visibleIdle];
  const filtered = filterNativeThreads(all, prefs).filter((t) => needsInput(attentionFor(t)));
  assert.deepEqual(
    filtered.map((t) => t.title),
    ["visible-pending"],
  );
});

test("isInboxThread matches exact case-insensitive trimmed Inbox title only", () => {
  assert.equal(isInboxThread({ title: "Inbox" }), true);
  assert.equal(isInboxThread({ title: "  inbox  " }), true);
  assert.equal(isInboxThread({ title: "INBOX" }), true);
  assert.equal(isInboxThread({ title: "Inbox Zero" }), false);
  assert.equal(isInboxThread({ title: "My Inbox" }), false);
  assert.equal(isInboxThread({ title: "" }), false);
  assert.equal(isInboxThread(null), false);
});

test("organise pins Inbox thread at row 0 above pending, groups, and shelves without duplication (mo-3qf8br)", () => {
  const inbox = thread("inbox-1", {
    title: "Inbox",
    group,
    updatedAt: "2026-01-10T00:00:00Z",
    hasPendingApprovals: true,
  });
  const pendingThread = thread("pending-1", {
    title: "Urgent task",
    updatedAt: "2026-02-05T00:00:00Z",
    hasPendingUserInput: true,
  });
  const alpha = thread("alpha-1", {
    title: "Alpha",
    group,
    updatedAt: "2026-02-06T00:00:00Z",
  });
  const other = thread("other-1", {
    title: "Other",
    updatedAt: "2026-02-07T00:00:00Z",
  });

  const result = build([alpha, other, pendingThread, inbox], {
    sections: {
      "custom:games": { pinned: true },
    },
  });

  assert.equal(result.rows[0].type, "list-thread");
  assert.equal(result.rows[0].item.thread.id, "inbox-1");
  assert.equal(result.rows[0].item.thread.title, "Inbox");

  const inboxOccurrences = result.rows.filter(
    (r) => r.type === "list-thread" && r.item.thread.id === "inbox-1",
  );
  assert.equal(inboxOccurrences.length, 1);

  assert.equal(result.owners.has(keyOf(inbox)), false);
  assert.equal(result.owners.get(keyOf(pendingThread)).key, "pending");
  assert.equal(result.owners.get(keyOf(alpha)).key, "custom:games");
  assert.equal(result.owners.get(keyOf(other)).key, "everything");

  // Pending section must not include Inbox.
  const pendingSection = result.ordered.find((s) => s.key === "pending");
  assert.equal(pendingSection.count, 1);
  assert.equal(pendingSection.rows[0].item.thread.id, "pending-1");
});

test("organise pins Inbox thread even when hiddenThreads/hiddenProjects includes it or it is settled (mo-3qf8br)", () => {
  const inbox = thread("inbox-settled", {
    title: "inbox",
    projectId: "hidden-proj",
    updatedAt: "2026-01-01T00:00:00Z",
  });
  const other = thread("other-1", { title: "Other" });
  const prefs = {
    hiddenThreads: [keyOf(inbox)],
    hiddenProjects: ["one:hidden-proj"],
  };
  const result = build(
    [
      other,
      { type: "list-settled-shelf", key: "settled-shelf" },
      inbox,
    ],
    prefs,
  );
  assert.equal(result.rows[0].type, "list-thread");
  assert.equal(result.rows[0].item.thread.id, "inbox-settled");
  assert.equal(
    result.rows.filter((r) => r.type === "list-thread" && r.item.thread.id === "inbox-settled")
      .length,
    1,
  );
});

test("selectInboxRow picks most recent non-archived Inbox and ignores archived Inbox (mo-3qf8br)", () => {
  const archived = thread("inbox-archived", {
    title: "Inbox",
    updatedAt: "2026-03-01T00:00:00Z",
    archivedAt: "2026-03-02T00:00:00Z",
  });
  const older = thread("inbox-old", {
    title: "Inbox",
    updatedAt: "2026-01-01T00:00:00Z",
  });
  const newer = thread("inbox-new", {
    title: "Inbox",
    updatedAt: "2026-02-01T00:00:00Z",
  });
  const items = [row(archived), row(older), row(newer)];
  const map = new Map([archived, older, newer].map((t) => [keyOf(t), t]));
  const picked = selectInboxRow(items, map);
  assert.equal(picked?.inboxKey, keyOf(newer));
});

test("pinInboxRowFirst pins Inbox to top of flat native list and supports fallback row (mo-3qf8br)", () => {
  const first = thread("a", { title: "Alpha" });
  const inbox = thread("inbox-1", { title: "Inbox" });
  const last = thread("z", { title: "Zeta" });
  const map = new Map([first, inbox, last].map((t) => [keyOf(t), t]));

  const pinned = pinInboxRowFirst([row(first), row(last), row(inbox)], map);
  assert.deepEqual(
    pinned.map((r) => r.item.thread.id),
    ["inbox-1", "a", "z"],
  );

  // When Inbox is missing from native list items, fallbackRow is prepended at index 0.
  const withFallback = pinInboxRowFirst([row(first), row(last)], map, row(inbox));
  assert.deepEqual(
    withFallback.map((r) => r.item.thread.id),
    ["inbox-1", "a", "z"],
  );
});

test("selectFallbackInboxThread filters by environmentId and picks most recent across hosts (mo-3qf8br)", () => {
  const hq0Inbox = thread("inbox-hq0", {
    environmentId: "hq0",
    projectId: "proj-a",
    title: "Inbox",
    updatedAt: "2026-02-02T00:00:00Z",
  });
  const hq1Inbox = thread("inbox-hq1", {
    environmentId: "hq1",
    projectId: "proj-b",
    title: "Inbox",
    updatedAt: "2026-02-01T00:00:00Z",
  });
  const other = thread("other", {
    environmentId: "hq1",
    title: "Regular",
    updatedAt: "2026-03-01T00:00:00Z",
  });

  // (a) Filtering to hq1 when Inbox is only on hq0 returns null.
  assert.equal(selectFallbackInboxThread([hq0Inbox, other], "hq1"), null);

  // (b) Filtering to hq1 when both hq0 and hq1 have Inbox returns hq1's Inbox even if older.
  assert.equal(selectFallbackInboxThread([hq0Inbox, hq1Inbox, other], "hq1")?.id, "inbox-hq1");

  // (c) environmentId === null returns the most recent Inbox across all hosts.
  assert.equal(selectFallbackInboxThread([hq0Inbox, hq1Inbox, other], null)?.id, "inbox-hq0");
});

test("pinInboxRowFirst clears group-rail styling and forces variant card on promoted row (mo-3qf8br)", () => {
  const first = thread("a", { title: "Alpha" });
  const inbox = thread("inbox-1", { title: "Inbox" });
  const map = new Map([first, inbox].map((t) => [keyOf(t), t]));
  const groupedInboxRow = {
    type: "list-thread",
    key: keyOf(inbox),
    item: {
      thread: inbox,
      pinned: false,
      variant: "grouped",
      outline: { id: "g1" },
      groupEnd: true,
      groupActive: true,
    },
  };

  const pinned = pinInboxRowFirst([row(first), groupedInboxRow], map);
  assert.equal(pinned[0].item.thread.id, "inbox-1");
  assert.equal(pinned[0].item.variant, "card");
  assert.equal("outline" in pinned[0].item, false);
  assert.equal("groupEnd" in pinned[0].item, false);
  assert.equal("groupActive" in pinned[0].item, false);
});

test("organise excludes pinned Inbox from Settled section count (mo-3qf8br)", () => {
  const inbox = thread("inbox-settled", { title: "Inbox", updatedAt: "2026-01-01T00:00:00Z" });
  const settledOther = thread("settled-other", {
    title: "Settled Other",
    updatedAt: "2026-01-02T00:00:00Z",
  });
  const items = [
    { type: "list-settled-shelf", key: "settled-shelf" },
    row(inbox),
    row(settledOther),
  ];
  const map = new Map([inbox, settledOther].map((t) => [keyOf(t), t]));
  const result = organise(
    items,
    map,
    { ...defaults(), sections: { settled: { collapsed: false } } },
    new Map(),
    new Map(),
    null,
    null,
    2,
  );
  assert.equal(result.rows[0].type, "list-thread");
  assert.equal(result.rows[0].item.thread.id, "inbox-settled");
  const settledSection = result.ordered.find((s) => s.key === "settled");
  assert.equal(settledSection?.count, 1);
  assert.deepEqual(
    settledSection?.rows.map((r) => r.item.thread.id),
    ["settled-other"],
  );

  // When Inbox is the only settled thread, Settled count drops to 0 and shelf is omitted.
  const onlyInboxResult = organise(
    [{ type: "list-settled-shelf", key: "settled-shelf" }, row(inbox)],
    new Map([[keyOf(inbox), inbox]]),
    defaults(),
    new Map(),
    new Map(),
    null,
    null,
    1,
  );
  assert.equal(onlyInboxResult.ordered.some((s) => s.key === "settled"), false);
});

test("SidebarDragRow enables whole-row long-press drag, removes right-side icons, snapshots thread and cancels on unmount", () => {
  const source = readFileSync(
    new URL("../overlay/apps/mobile/src/features/infinity/SidebarControls.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /function SidebarDragHandle/);
  assert.match(source, /function SidebarDragRow/);
  assert.match(source, /onStartShouldSetPanResponderCapture/);
  assert.match(source, /onMoveShouldSetPanResponderCapture/);
  assert.match(source, /onPanResponderGrant: \(\) => \{\s*clearTimer\(\);\s*if \(!dragArmed\) return;\s*draggedThread = \{/);
  assert.match(source, /owningDrag = true;/);
  assert.match(source, /pan\.cancelIfOwning\(\);/);
  assert.match(source, /hasMovedPastThreshold\(/);
  assert.match(source, /startPoint = lastPoint \?\? startPoint/);
  assert.match(source, /subscribeSidebarRowMenuOpen\(pan\.cancelIfOwning\)/);
  assert.match(source, /Haptics\.impactAsync\(Haptics\.ImpactFeedbackStyle\.Light\)/);
  assert.match(source, /splitCopy\.edges\[edge\]/);
  const threadToolsBlock = source.slice(
    source.indexOf("export function ThreadTools"),
    source.indexOf("export function SidebarBar"),
  );
  assert.doesNotMatch(threadToolsBlock, /icon="•••"/);
  assert.doesNotMatch(threadToolsBlock, /SidebarDragHandle/);
  assert.match(
    source,
    /const \{ prefs, open, byKey, groups, owners, ordered, view, strings, hiddenCount \} = sidebar;/,
  );
});

test("19-mobile-sidebar-split-menu.patch places Split pane at top level with square.split.2x1 and Thai locale support (S2/S5)", () => {
  const patch = readFileSync(
    new URL("../patches/19-mobile-sidebar-split-menu.patch", import.meta.url),
    "utf8",
  );
  assert.match(patch, /image: "square\.split\.2x1"/);
  assert.doesNotMatch(patch, /rectangle\.split\.2x1/);
  assert.match(patch, /getSplitCopy\(sidebarLocale\)/);
  assert.match(patch, /readSidebarLocale/);
  assert.match(patch, /subscribeSidebarLocale/);
  assert.match(patch, /export const ThreadListRow[\s\S]*const splitWorkspaceActive = useSyncExternalStore/);
  assert.match(patch, /export const ThreadListRow[\s\S]*const sidebarLocale = useSyncExternalStore/);
  assert.doesNotMatch(patch, /ThreadListPendingRow/);
  assert.match(patch, /\.\.\.organiseMenuItems,/);
  assert.match(patch, /\.\.\.splitMenuItems,/);
  assert.match(patch, /notifySidebarRowMenuOpen/);
  // R3 blocker: read-only & triage-only rows keep long-press menu open for Organise/Split,
  // while swipe actions stay gated on canSwipe so unusable swipes never appear.
  assert.match(
    patch,
    /const canSwipe =\s*\n\s*canOperateThread \|\| \(triageOnly && TRIAGE_MENU_ACTION_IDS\.has\(swipeActions\.primary\)\);/,
  );
  assert.match(
    patch,
    /const primaryAction = canSwipe \? swipeButton\(buttons\.primary \?\? buttons\.secondary\) : null;/,
  );
  assert.match(
    patch,
    /const secondaryAction = !canSwipe \|\| buttons\.primary === null \? null : swipeButton\(buttons\.secondary\);/,
  );
  assert.match(patch, /const canUseMenu = canSwipe \|\| !selectionMode;/);
});
