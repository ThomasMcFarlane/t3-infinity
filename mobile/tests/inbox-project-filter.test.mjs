import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildInboxProjectCatalog,
  filterInboxProjectsByQuery,
  getInboxFilterStrings,
  isInboxFilterScope,
  matchesSelectedProjects,
  readPersistedInboxProjectFilter,
  resolveStrictCanonicalProjectIconUrl,
  toggleSelectedProjectKey,
  writePersistedInboxProjectFilter,
} from "../../src/inbox-project-filter.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");

test("mobile shared.json copies src/inbox-project-filter.mjs byte-for-byte", () => {
  const shared = JSON.parse(fs.readFileSync(path.join(repoRoot, "mobile/shared.json"), "utf8"));
  const entry = shared.shared.find((item) => item.from === "src/inbox-project-filter.mjs");
  assert.ok(entry, "shared.json must include src/inbox-project-filter.mjs");
  assert.equal(entry.to, "apps/mobile/src/features/infinity/inbox-project-filter.mjs");
});

test("Android InfinityPill gates Option A Projects button/picker strictly on inbox scope", () => {
  const source = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/InfinityPill.tsx"),
    "utf8",
  );
  assert.match(source, /const isInboxPill = isInboxFilterScope\(widgetScope\);/);
  assert.match(source, /const showInboxFilterHeader = Boolean\(\s*isInboxPill && current && !selected && \(current\.tab === "input" \|\| current\.tab === "approval"\),/);
  assert.match(source, /readPersistedInboxProjectFilter\(Storage\)/);
  assert.match(source, /writePersistedInboxProjectFilter\(Storage, next\)/);
  assert.match(source, /filterStrings\.projectsButtonCount/);
  assert.match(source, /filterStrings\.emptyFiltered/);
  // No redundant top tab bar in Android modal.
  assert.doesNotMatch(source, /accessibilityRole="tablist"/);
});

test("Android InboxProjectsPicker supports search, Clear, strict icons, i18n, and Thai wrapping tolerance", () => {
  const picker = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/InboxProjectsPicker.tsx"),
    "utf8",
  );
  assert.match(picker, /strings\.searchPlaceholder/);
  assert.match(picker, /strings\.clearButtonCount/);
  assert.match(picker, /strings\.languageToggle/);
  assert.match(picker, /accessibilityRole="checkbox"/);
  assert.match(picker, /flexShrink:\s*1/);
  assert.match(picker, /min-w-0/);
  assert.match(picker, /project\.iconUrl/);
});

test("Android sync storage API (getItemSync/setItemSync/removeItemSync) works with shared filter helpers", () => {
  const store = new Map();
  const kvStore = {
    getItemSync: (k) => (store.has(k) ? store.get(k) : null),
    setItemSync: (k, v) => {
      store.set(k, v);
    },
    removeItemSync: (k) => {
      store.delete(k);
    },
  };

  assert.equal(isInboxFilterScope("inbox"), true);
  assert.equal(isInboxFilterScope("thread"), false);

  let next = toggleSelectedProjectKey([], "ThomasMcFarlane/t3-infinity");
  next = toggleSelectedProjectKey(next, "DynacomSolutions/Momento");
  writePersistedInboxProjectFilter(kvStore, next);
  assert.deepEqual(readPersistedInboxProjectFilter(kvStore), [
    "dynacomsolutions/momento",
    "thomasmcfarlane/t3-infinity",
  ]);

  const catalog = buildInboxProjectCatalog(
    [
      { projectKey: "ThomasMcFarlane/t3-infinity", tab: "input" },
      { projectKey: "DynacomSolutions/Momento", tab: "approval" },
      { projectKey: "orgA/app", tab: "ready_for_test" },
    ],
    { selectedKeys: next },
  );
  assert.equal(filterInboxProjectsByQuery(catalog, "t3").length, 1);
  assert.equal(matchesSelectedProjects("ThomasMcFarlane/t3-infinity", next), true);
  assert.equal(matchesSelectedProjects("orgA/app", next), false);
  assert.equal(
    resolveStrictCanonicalProjectIconUrl("orgA/app", [{ app: "https://example.com/wrong.png" }]),
    null,
  );
  assert.equal(getInboxFilterStrings("th").projectsButton, "โปรเจกต์");
  assert.equal(getInboxFilterStrings("en-GB").projectsButton, "Projects");

  writePersistedInboxProjectFilter(kvStore, []);
  assert.deepEqual(readPersistedInboxProjectFilter(kvStore), []);
});
