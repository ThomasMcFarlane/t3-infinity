import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ORCHESTRATORS_GROUP_ID,
  ORCHESTRATORS_SECTION_ID,
  assignThreadToCustomGroup,
  assignThreadsToCustomGroup,
  autoSeedOrchestratorThreads,
  createCustomGroup,
  customGroupsKey,
  customSectionId,
  deleteCustomGroup,
  expandedKey,
  getSidebarState,
  getVisibleCustomGroupEntries,
  handleStorageEvent,
  orchestratorGroupsKey,
  orchestratorsSeededKey,
  partitionSidebarThreads,
  pruneSelectedThreadKeys,
  reloadSidebarState,
  renameCustomGroup,
  setCustomGroupIcon,
  setKeepPendingInGroup,
  subagentsExpandedKey,
  toggleCustomGroupExpanded,
  toggleOrchestratorGroup,
  toggleSection,
  toggleSubagentsExpanded,
  unassignThreadFromCustomGroup,
  unassignThreadsFromCustomGroup,
} from "../src/sidebar-sections.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function createMemoryStorage() {
  const map = new Map();
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
  };
}

function withMemoryStorage(fn) {
  const prevStorage = globalThis.localStorage;
  const storage = createMemoryStorage();
  globalThis.localStorage = storage;
  reloadSidebarState();
  try {
    return fn(storage);
  } finally {
    globalThis.localStorage = prevStorage;
    reloadSidebarState();
  }
}

function dispatchStorageEvent(key, newValue, oldValue = null) {
  if (typeof globalThis.dispatchEvent === "function") {
    const event = new Event("storage");
    Object.defineProperty(event, "key", { value: key });
    Object.defineProperty(event, "newValue", { value: newValue });
    Object.defineProperty(event, "oldValue", { value: oldValue });
    globalThis.dispatchEvent(event);
    return;
  }
  handleStorageEvent({ key, newValue, oldValue });
}

function getGroupExpanded(groupId) {
  return getSidebarState().customGroups.groups.find((g) => g.id === groupId)?.expanded;
}

test("mo-r1frg7 1: collapsed Orchestrators, built-in sections, and custom groups stay collapsed across empty snapshot / disconnect / reconnect", () => {
  withMemoryStorage((storage) => {
    const custom = createCustomGroup("Focus");
    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), true);
    assert.equal(getGroupExpanded(custom.id), true);

    // Collapse Orchestrators (via bare alias and custom section), custom group, and built-in sections.
    toggleSection("orchestrators");
    toggleSection(customSectionId(custom.id));
    toggleSection("pending");
    toggleSection("everything");
    toggleSection("working");
    toggleSection("snoozed");
    toggleSection("settled");

    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), false);
    assert.equal(getGroupExpanded(custom.id), false);
    assert.equal(getSidebarState().expanded.pending, false);
    assert.equal(getSidebarState().expanded.everything, false);
    assert.equal(getSidebarState().expanded.working, false);
    assert.equal(getSidebarState().expanded.snoozed, false);
    assert.equal(getSidebarState().expanded.settled, false);

    // Simulate server disconnect: empty thread snapshot + prune selected keys + empty partition.
    assert.equal(autoSeedOrchestratorThreads([]), false);
    pruneSelectedThreadKeys(new Set());
    partitionSidebarThreads({
      pinned: [],
      active: [],
      working: [],
      snoozed: [],
      settled: [],
      allThreads: [],
      projects: [],
      connectedEnvironmentIds: [],
      isSnoozed: () => false,
      pendingKeys: new Set(),
      customGroups: getSidebarState().customGroups,
      sectionOrder: getSidebarState().order,
      pinnedGroups: getSidebarState().pinnedGroups,
      orchestratorExpanded: getSidebarState().orchestratorExpanded,
      subagentsExpanded: getSidebarState().subagentsExpanded,
      getKey: (t) => `${t.environmentId}:${t.id}`,
    });

    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), false);
    assert.equal(getGroupExpanded(custom.id), false);
    assert.equal(getSidebarState().expanded.pending, false);
    assert.equal(getSidebarState().expanded.everything, false);

    // Simulate reconnect with full thread re-sync including new orchestrators.
    const orch1 = { environmentId: "hq0", id: "o-1", title: "Alpha Orchestrator", updatedAt: 1000 };
    const orch2 = { environmentId: "hq0", id: "o-2", title: "Beta Orchestrator", updatedAt: 2000 };
    const worker = { environmentId: "hq0", id: "w-1", title: "Task 1", updatedAt: 3000 };
    assert.equal(autoSeedOrchestratorThreads([orch1, orch2, worker]), true);
    assignThreadToCustomGroup("hq0:w-1", custom.id);

    partitionSidebarThreads({
      pinned: [],
      active: [orch1, orch2, worker],
      working: [],
      snoozed: [],
      settled: [],
      allThreads: [orch1, orch2, worker],
      projects: [],
      connectedEnvironmentIds: ["hq0"],
      isSnoozed: () => false,
      pendingKeys: new Set(),
      customGroups: getSidebarState().customGroups,
      sectionOrder: getSidebarState().order,
      pinnedGroups: getSidebarState().pinnedGroups,
      orchestratorExpanded: getSidebarState().orchestratorExpanded,
      subagentsExpanded: getSidebarState().subagentsExpanded,
      getKey: (t) => `${t.environmentId}:${t.id}`,
    });

    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), false);
    assert.equal(getGroupExpanded(custom.id), false);
    assert.equal(getSidebarState().expanded.pending, false);
    assert.equal(getSidebarState().expanded.everything, false);
    assert.equal(getSidebarState().expanded.working, false);
    assert.equal(getSidebarState().expanded.snoozed, false);
    assert.equal(getSidebarState().expanded.settled, false);

    // Verify persisted JSON matches collapsed state.
    const savedGroups = JSON.parse(storage.getItem(customGroupsKey));
    assert.equal(savedGroups.groups.find((g) => g.id === ORCHESTRATORS_GROUP_ID).expanded, false);
    assert.equal(savedGroups.groups.find((g) => g.id === custom.id).expanded, false);
    const savedExpanded = JSON.parse(storage.getItem(expandedKey));
    assert.equal(savedExpanded.pending, false);
    assert.equal(savedExpanded.everything, false);
    assert.equal(savedExpanded.working, false);
    assert.equal(savedExpanded.snoozed, false);
    assert.equal(savedExpanded.settled, false);
  });
});

test("mo-r1frg7 2: incoming thread updates, pending requests, and group metadata edits do not expand collapsed groups", () => {
  withMemoryStorage(() => {
    const custom = createCustomGroup("Ops");
    const orch = { environmentId: "hq0", id: "o-1", title: "Main Orchestrator", updatedAt: 1000 };
    autoSeedOrchestratorThreads([orch]);

    toggleCustomGroupExpanded(ORCHESTRATORS_GROUP_ID);
    toggleCustomGroupExpanded(custom.id);
    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), false);
    assert.equal(getGroupExpanded(custom.id), false);

    // Non-pending incoming thread updates inside collapsed group remain hidden.
    const entries = [{ key: "hq0:o-1", thread: { ...orch, updatedAt: 9999 }, section: "active", isPending: false }];
    const orchGroup = getSidebarState().customGroups.groups.find((g) => g.id === ORCHESTRATORS_GROUP_ID);
    assert.deepEqual(
      getVisibleCustomGroupEntries(entries, orchGroup, { routeKey: "hq0:other", pendingKeys: new Set() }),
      [],
    );

    // Incoming pending update when keepPendingInGroup is false keeps collapsed state false and rows hidden.
    const pendingEntries = [{ key: "hq0:o-1", thread: { ...orch, hasPendingUserInput: true }, section: "pending", isPending: true }];
    assert.deepEqual(
      getVisibleCustomGroupEntries(pendingEntries, orchGroup, { routeKey: "hq0:other", pendingKeys: new Set(["hq0:o-1"]) }),
      [],
    );

    // Group metadata / assignment edits preserve expanded: false.
    renameCustomGroup(custom.id, "Operations");
    setCustomGroupIcon(custom.id, "terminal");
    setKeepPendingInGroup(custom.id, true);
    assignThreadToCustomGroup("hq0:t-1", custom.id);
    assignThreadsToCustomGroup(["hq0:t-2"], custom.id);
    unassignThreadFromCustomGroup("hq0:t-1");
    unassignThreadsFromCustomGroup(["hq0:t-2"]);
    const temp = createCustomGroup("Temp");
    deleteCustomGroup(temp.id);

    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), false);
    assert.equal(getGroupExpanded(custom.id), false);
  });
});

test("mo-r1frg7 3: reloadSidebarState preserves collapsed state and never overwrites corrupt storage", () => {
  withMemoryStorage((storage) => {
    const custom = createCustomGroup("Infra");
    toggleSection(ORCHESTRATORS_SECTION_ID);
    toggleSection(customSectionId(custom.id));
    toggleSection("pending");
    toggleSection("everything");
    toggleOrchestratorGroup("hq0:o-1", true);
    toggleSubagentsExpanded("hq0:o-1");

    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), false);
    assert.equal(getGroupExpanded(custom.id), false);
    assert.equal(getSidebarState().expanded.pending, false);
    assert.equal(getSidebarState().expanded.everything, false);
    assert.equal(getSidebarState().orchestratorExpanded["hq0:o-1"], false);
    assert.equal(getSidebarState().subagentsExpanded["hq0:o-1"], true);

    reloadSidebarState();
    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), false);
    assert.equal(getGroupExpanded(custom.id), false);
    assert.equal(getSidebarState().expanded.pending, false);
    assert.equal(getSidebarState().expanded.everything, false);
    assert.equal(getSidebarState().orchestratorExpanded["hq0:o-1"], false);
    assert.equal(getSidebarState().subagentsExpanded["hq0:o-1"], true);

    // Non-object expandedKey falls back safely to defaults without crashing.
    storage.setItem(expandedKey, JSON.stringify(["invalid"]));
    reloadSidebarState();
    assert.equal(getSidebarState().expanded.pending, true);
    assert.equal(getSidebarState().expanded.everything, true);

    // Corrupt customGroupsKey when orchestratorsSeededKey is missing must NOT be overwritten.
    storage.removeItem(orchestratorsSeededKey);
    storage.setItem(customGroupsKey, "{not-valid-json");
    reloadSidebarState();
    assert.equal(storage.getItem(customGroupsKey), "{not-valid-json");
    assert.equal(storage.getItem(orchestratorsSeededKey), null);
  });
});

test("mo-r1frg7 4: explicit expand/collapse persists, stale-tab writes never clobber collapsed groups, and storage events sync safely", () => {
  withMemoryStorage((storage) => {
    const custom = createCustomGroup("Alpha");

    // Simulate another tab collapsing Orchestrators, Pending, and an orchestrator node in localStorage
    // without this tab having reloaded memory state yet.
    const otherTabGroups = JSON.parse(storage.getItem(customGroupsKey));
    otherTabGroups.groups = otherTabGroups.groups.map((g) =>
      g.id === ORCHESTRATORS_GROUP_ID ? { ...g, expanded: false } : g);
    storage.setItem(customGroupsKey, JSON.stringify(otherTabGroups));
    storage.setItem(expandedKey, JSON.stringify({ pending: false, everything: true }));
    storage.setItem(orchestratorGroupsKey, JSON.stringify({ "hq0:other-orch": false }));
    storage.setItem(subagentsExpandedKey, JSON.stringify({ "hq0:other-parent": false }));

    // This stale tab toggles a DIFFERENT group/section; other tab's collapsed state must survive.
    toggleCustomGroupExpanded(custom.id);
    toggleSection("everything");
    toggleOrchestratorGroup("hq0:my-orch", false);
    toggleSubagentsExpanded("hq0:my-parent");

    const savedGroups = JSON.parse(storage.getItem(customGroupsKey));
    assert.equal(savedGroups.groups.find((g) => g.id === ORCHESTRATORS_GROUP_ID).expanded, false);
    assert.equal(savedGroups.groups.find((g) => g.id === custom.id).expanded, false);

    const savedExpanded = JSON.parse(storage.getItem(expandedKey));
    assert.equal(savedExpanded.pending, false);
    assert.equal(savedExpanded.everything, false);

    assert.equal(JSON.parse(storage.getItem(orchestratorGroupsKey))["hq0:other-orch"], false);
    assert.equal(JSON.parse(storage.getItem(subagentsExpandedKey))["hq0:other-parent"], false);

    // Explicit click to expand Orchestrators expands and persists.
    toggleSection(ORCHESTRATORS_SECTION_ID);
    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), true);
    assert.equal(
      JSON.parse(storage.getItem(customGroupsKey)).groups.find((g) => g.id === ORCHESTRATORS_GROUP_ID).expanded,
      true,
    );

    // Cross-tab storage event updates in-memory state cleanly.
    const syncedGroups = JSON.parse(storage.getItem(customGroupsKey));
    syncedGroups.groups = syncedGroups.groups.map((g) =>
      g.id === ORCHESTRATORS_GROUP_ID ? { ...g, expanded: false } : g);
    dispatchStorageEvent(customGroupsKey, JSON.stringify(syncedGroups));
    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), false);

    // Transient storage removal (newValue === null) must NOT wipe in-memory collapsed state.
    dispatchStorageEvent(customGroupsKey, null);
    dispatchStorageEvent(expandedKey, null);
    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), false);
    assert.equal(getSidebarState().expanded.pending, false);
  });
});

test("mo-r1frg7 5: build-assets.py keeps persisted collapse state untouched across search and clear in both 0.1.17 and 0.1.19", () => {
  const buildAssets = fs.readFileSync(path.join(repoRoot, "src/build-assets.py"), "utf8");

  // Both 0.1.17 and 0.1.19 must read persisted expanded state when search is inactive
  // and use ephemeral trialSearchSecExpanded only while trialSearchActive is true.
  const pendingMatches = buildAssets.match(
    /const trialPendingExpanded=trialSearchActive\?trialSearchSecExpanded\("pending"\):trialSections\.expanded\.pending!==false;/g,
  ) ?? [];
  assert.equal(pendingMatches.length, 2, "expected both 0.1.17 and 0.1.19 to restore pending collapse after search");

  const customMatches = buildAssets.match(
    /const expanded=trialSearchActive\?trialSearchSecExpanded\(customSecId\):customGroup\.expanded!==false;/g,
  ) ?? [];
  assert.equal(customMatches.length, 2, "expected both 0.1.17 and 0.1.19 to restore custom group/Orchestrators collapse after search");

  const everythingMatches = buildAssets.match(
    /const trialEverythingExpanded=trialSections\.expanded\.everything!==false;/g,
  ) ?? [];
  assert.equal(everythingMatches.length, 2, "expected both 0.1.17 and 0.1.19 to read persisted everything collapse state");

  // Search reset effect must only reset ephemeral search state, never toggleSection/toggleCustomGroupExpanded.
  const resetMatches = buildAssets.match(/setTrialSearchCollapsed\(prev=>prev\.size===0\?prev:new Set\);/g) ?? [];
  assert.equal(resetMatches.length, 2, "expected both 0.1.17 and 0.1.19 to reset only ephemeral search collapse state");
});

test("mo-r1frg7 6 (R1): quota-full localStorage, malformed customGroups, and malformed storage events never reopen or wipe collapsed groups", () => {
  withMemoryStorage((storage) => {
    const custom = createCustomGroup("Ops");
    const orch1 = { environmentId: "hq0", id: "o-1", title: "Alpha Orchestrator", updatedAt: 1000 };
    autoSeedOrchestratorThreads([orch1]);

    // Simulate quota-full localStorage when user collapses Orchestrators via toggleCustomGroupExpanded.
    const realSetItem = storage.setItem.bind(storage);
    let quotaFull = true;
    storage.setItem = (key, value) => {
      if (quotaFull) throw new Error("QuotaExceededError");
      return realSetItem(key, value);
    };

    toggleCustomGroupExpanded(ORCHESTRATORS_GROUP_ID);
    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), false);

    // Reconnect brings a new orchestrator thread while storage is still full:
    // autoSeedOrchestratorThreads must NOT re-read stale localStorage and reopen Orchestrators.
    const orch2 = { environmentId: "hq0", id: "o-2", title: "Beta Orchestrator", updatedAt: 2000 };
    autoSeedOrchestratorThreads([orch1, orch2]);
    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), false);

    // Once quota recovers, a subsequent write persists the collapsed state cleanly.
    quotaFull = false;
    toggleCustomGroupExpanded(custom.id);
    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), false);
    assert.equal(getGroupExpanded(custom.id), false);
    const saved = JSON.parse(storage.getItem(customGroupsKey));
    assert.equal(saved.groups.find((g) => g.id === ORCHESTRATORS_GROUP_ID).expanded, false);
    assert.equal(saved.groups.find((g) => g.id === custom.id).expanded, false);

    // Malformed customGroupsKey in storage ({} or {"groups":{}}) must NOT prevent toggling in-memory groups.
    storage.setItem(customGroupsKey, "{}");
    toggleCustomGroupExpanded(ORCHESTRATORS_GROUP_ID);
    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), true);
    storage.setItem(customGroupsKey, JSON.stringify({ groups: {} }));
    toggleCustomGroupExpanded(ORCHESTRATORS_GROUP_ID);
    assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), false);

    // Malformed cross-tab storage events (null, [], {}, {"groups":{}}) must NOT wipe custom groups or expanded state.
    for (const badPayload of ["null", "[]", "{}", JSON.stringify({ groups: {} })]) {
      dispatchStorageEvent(customGroupsKey, badPayload);
      assert.equal(getGroupExpanded(ORCHESTRATORS_GROUP_ID), false);
      assert.equal(getGroupExpanded(custom.id), false);
    }
    toggleSection("pending");
    assert.equal(getSidebarState().expanded.pending, false);
    for (const badPayload of ["null", "[]"]) {
      dispatchStorageEvent(expandedKey, badPayload);
      assert.equal(getSidebarState().expanded.pending, false);
    }
  });
});
