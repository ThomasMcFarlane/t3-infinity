import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  INBOX_PROJECT_FILTER_LOCALE_STORAGE_KEY,
  INBOX_PROJECT_FILTER_STORAGE_KEY,
  INBOX_PROJECT_FILTER_STRINGS,
  buildInboxProjectCatalog,
  buildProjectMonogram,
  canonicalizeProjectKey,
  filterInboxProjectsByQuery,
  getInboxFilterStrings,
  isCanonicalOwnerRepo,
  isInboxFilterScope,
  matchesSelectedProjects,
  normalizeSelectedProjectKeys,
  readPersistedInboxFilterLocale,
  readPersistedInboxProjectFilter,
  resolveInboxFilterLocale,
  resolveStrictCanonicalProjectIconUrl,
  toggleSelectedProjectKey,
  writePersistedInboxFilterLocale,
  writePersistedInboxProjectFilter,
} from "../src/inbox-project-filter.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    size() {
      return map.size;
    },
  };
}

test("isInboxFilterScope only enables filter for inbox scope", () => {
  assert.equal(isInboxFilterScope("inbox"), true);
  assert.equal(isInboxFilterScope(" INBOX "), true);
  assert.equal(isInboxFilterScope("thread"), false);
  assert.equal(isInboxFilterScope("project"), false);
  assert.equal(isInboxFilterScope("all"), false);
  assert.equal(isInboxFilterScope(""), false);
  assert.equal(isInboxFilterScope(null), false);
});

test("canonicalizeProjectKey rejects synthetic keys and preserves owner/repo lowercase", () => {
  assert.equal(canonicalizeProjectKey("ThomasMcFarlane/t3-infinity"), "thomasmcfarlane/t3-infinity");
  assert.equal(canonicalizeProjectKey("/DynacomSolutions/Momento/"), "dynacomsolutions/momento");
  assert.equal(canonicalizeProjectKey("_questions"), null);
  assert.equal(canonicalizeProjectKey("DynacomSolutions/_questions"), null);
  assert.equal(canonicalizeProjectKey("   "), null);
  assert.equal(isCanonicalOwnerRepo("ThomasMcFarlane/t3-infinity"), true);
  assert.equal(isCanonicalOwnerRepo("t3-infinity"), false);
  assert.equal(isCanonicalOwnerRepo("a/b/c"), false);
});

test("resolveStrictCanonicalProjectIconUrl enforces strict owner/repo matching without short-name collision", () => {
  const iconSources = [
    {
      "orgA/app": "https://icons.example/org-a.png",
      "orgB/app": "https://icons.example/org-b.png",
      app: "https://icons.example/bare-app.png",
      "DynacomSolutions/Momento": "https://icons.example/momento.png",
      solo: "https://icons.example/solo.png",
      "orgC/bad": "javascript:alert(1)",
    },
  ];
  assert.equal(
    resolveStrictCanonicalProjectIconUrl("orga/app", iconSources),
    "https://icons.example/org-a.png",
  );
  assert.equal(
    resolveStrictCanonicalProjectIconUrl("orgb/app", iconSources),
    "https://icons.example/org-b.png",
  );
  // Missing owner/repo MUST NOT fall back to bare `app` icon!
  assert.equal(resolveStrictCanonicalProjectIconUrl("orgC/app", iconSources), null);
  // Bare key only matches bare key.
  assert.equal(resolveStrictCanonicalProjectIconUrl("solo", iconSources), "https://icons.example/solo.png");
  assert.equal(
    resolveStrictCanonicalProjectIconUrl("dynacomsolutions/momento", iconSources),
    "https://icons.example/momento.png",
  );
  // Dangerous scheme rejected.
  assert.equal(resolveStrictCanonicalProjectIconUrl("orgc/bad", iconSources), null);
});

test("buildInboxProjectCatalog aggregates live counts across prompts, ready_for_test, and approvals", () => {
  const items = [
    { projectKey: "ThomasMcFarlane/t3-infinity", tab: "input" },
    { projectKey: "ThomasMcFarlane/t3-infinity", tab: "ready_for_test" },
    { projectKey: "ThomasMcFarlane/t3-infinity", tab: "approval" },
    { projectKey: "DynacomSolutions/Momento", tab: "input" },
    { projectKey: "DynacomSolutions/Momento", tab: "approval" },
    { projectKey: "orgX/empty-when-cleared", tab: "input" },
  ];
  const catalog = buildInboxProjectCatalog(items, {
    selectedKeys: ["thomasmcfarlane/t3-infinity", "orgy/pinned-zero"],
    iconSources: [{ "ThomasMcFarlane/t3-infinity": "https://icons.example/t3.png" }],
  });

  assert.equal(catalog[0].canonicalKey, "thomasmcfarlane/t3-infinity");
  assert.equal(catalog[0].count, 3);
  assert.equal(catalog[0].promptsCount, 1);
  assert.equal(catalog[0].readyForTestCount, 1);
  assert.equal(catalog[0].approvalsCount, 1);
  assert.equal(catalog[0].selected, true);
  assert.equal(catalog[0].iconUrl, "https://icons.example/t3.png");

  const pinnedZero = catalog.find((c) => c.canonicalKey === "orgy/pinned-zero");
  assert.ok(pinnedZero, "selected project with 0 live items stays visible so user can uncheck it");
  assert.equal(pinnedZero.count, 0);
  assert.equal(pinnedZero.selected, true);
});

test("filterInboxProjectsByQuery searches displayKey, shortLabel, and projectName", () => {
  const catalog = buildInboxProjectCatalog([
    { projectKey: "ThomasMcFarlane/t3-infinity", projectName: "T3 Infinity", tab: "input" },
    { projectKey: "DynacomSolutions/Momento", projectName: "Momento Board", tab: "approval" },
  ]);
  assert.equal(filterInboxProjectsByQuery(catalog, "").length, 2);
  assert.deepEqual(
    filterInboxProjectsByQuery(catalog, "momento").map((c) => c.canonicalKey),
    ["dynacomsolutions/momento"],
  );
  assert.deepEqual(
    filterInboxProjectsByQuery(catalog, "board").map((c) => c.canonicalKey),
    ["dynacomsolutions/momento"],
  );
  assert.equal(filterInboxProjectsByQuery(catalog, "nonexistent").length, 0);
});

test("matchesSelectedProjects filters items cleanly without mutating source arrays", () => {
  const prompts = [
    { id: "p1", project: "ThomasMcFarlane/t3-infinity" },
    { id: "p2", project: "DynacomSolutions/Momento" },
    { id: "p3", project: null },
  ];
  assert.equal(prompts.filter((p) => matchesSelectedProjects(p.project, [])).length, 3);
  assert.deepEqual(
    prompts.filter((p) => matchesSelectedProjects(p.project, ["thomasmcfarlane/t3-infinity"])).map((p) => p.id),
    ["p1"],
  );
  assert.deepEqual(
    prompts
      .filter((p) => matchesSelectedProjects(p.project, ["thomasmcfarlane/t3-infinity", "DynacomSolutions/Momento"]))
      .map((p) => p.id),
    ["p1", "p2"],
  );
  assert.equal(prompts.length, 3, "source array remains unmutated");
});

test("toggleSelectedProjectKey and persistence helpers round-trip cleanly", () => {
  const storage = createMemoryStorage();
  assert.deepEqual(readPersistedInboxProjectFilter(storage), []);

  let keys = toggleSelectedProjectKey([], "ThomasMcFarlane/t3-infinity");
  keys = toggleSelectedProjectKey(keys, "DynacomSolutions/Momento");
  assert.deepEqual(keys, ["dynacomsolutions/momento", "thomasmcfarlane/t3-infinity"]);

  writePersistedInboxProjectFilter(storage, keys);
  assert.deepEqual(
    readPersistedInboxProjectFilter(storage, INBOX_PROJECT_FILTER_STORAGE_KEY),
    ["dynacomsolutions/momento", "thomasmcfarlane/t3-infinity"],
  );

  keys = toggleSelectedProjectKey(keys, "DynacomSolutions/Momento");
  assert.deepEqual(keys, ["thomasmcfarlane/t3-infinity"]);
  writePersistedInboxProjectFilter(storage, []);
  assert.equal(storage.getItem(INBOX_PROJECT_FILTER_STORAGE_KEY), null);
  assert.deepEqual(normalizeSelectedProjectKeys("{not-json"), []);
});

test("en-GB and th i18n strings and locale persistence work out of the box", () => {
  const storage = createMemoryStorage();
  assert.equal(resolveInboxFilterLocale("th-TH"), "th");
  assert.equal(resolveInboxFilterLocale("en_GB"), "en-GB");
  assert.equal(resolveInboxFilterLocale(null), "en-GB");

  const en = getInboxFilterStrings("en-GB");
  const th = getInboxFilterStrings("th");
  assert.equal(en.projectsButton, "Projects");
  assert.equal(en.projectsButtonCount(2), "Projects (2)");
  assert.equal(en.clearButtonCount(2), "Clear (2)");
  assert.equal(th.projectsButton, "โปรเจกต์");
  assert.equal(th.projectsButtonCount(2), "โปรเจกต์ (2)");
  assert.equal(th.clearButtonCount(2), "ล้าง (2)");
  assert.ok(INBOX_PROJECT_FILTER_STRINGS.th.searchPlaceholder.length > 0);

  writePersistedInboxFilterLocale(storage, "th-TH");
  assert.equal(storage.getItem(INBOX_PROJECT_FILTER_LOCALE_STORAGE_KEY), "th");
  assert.equal(readPersistedInboxFilterLocale(storage, "en-GB"), "th");
  assert.equal(buildProjectMonogram("ThomasMcFarlane/t3-infinity"), "TI");
});

test("Desktop NativeBottomPill gates Option A popover strictly on inbox scope and keeps unfiltered stores intact", () => {
  const pillSource = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
  const cssSource = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");

  assert.match(pillSource, /const isInboxPill = isInboxFilterScope\(scope\);/);
  assert.match(pillSource, /if \(!isInboxPill\) return null;/);
  assert.match(pillSource, /data-t3-pill-project-filter-toggle/);
  assert.match(pillSource, /data-t3-pill-project-filter-popover/);
  assert.match(pillSource, /data-t3-pill-project-filter-search/);
  assert.match(pillSource, /data-t3-pill-project-filter-clear/);
  assert.match(pillSource, /data-t3-pill-project-filter-checkbox/);
  assert.match(pillSource, /resolveStrictCanonicalProjectIconUrl/);
  assert.match(pillSource, /setInboxProjectPopoverOpen\(false\)/);
  assert.match(pillSource, /visibleRegularQuestions/);
  assert.match(pillSource, /visibleEnrichedHostApprovals/);
  assert.match(pillSource, /visibleMomentoApprovals/);
  // Unfiltered arrays remain passed to attention sync.
  assert.match(pillSource, /regularQuestions,\s*momentoApprovals,\s*hostApprovals: enrichedHostApprovals,/);
  // Thai wrapping & overflow guards exist in CSS.
  assert.match(cssSource, /\.t3-np-proj-label[\s\S]*?min-width:\s*0;[\s\S]*?overflow-x:\s*clip;[\s\S]*?overflow-wrap:\s*anywhere;/);
});
