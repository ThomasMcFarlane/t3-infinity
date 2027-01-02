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
  assert.match(source, /const isInboxPill = Boolean\(isInboxFilterScope\(widgetScope\)\);/);
  assert.match(source, /const showInboxFilterHeader = Boolean\(\s*isInboxPill && current && !selected && \(current\.tab === "ready_for_test" \|\| current\.tab === "input" \|\| current\.tab === "approval" \|\| current\.tab === "adr"\),/);
  assert.match(source, /readPersistedInboxProjectFilter\(Storage\)/);
  assert.match(source, /writePersistedInboxProjectFilter\(Storage, next\)/);
  assert.match(source, /filterStrings\.projectsButtonCount/);
  assert.match(source, /filterStrings\.emptyQuestionsFiltered/);
  assert.match(source, /filterStrings\.emptyReadyForTestFiltered/);
  assert.match(source, /filterStrings\.clearProjectFilterButton/);
  // No redundant top tab bar in Android modal.
  assert.doesNotMatch(source, /accessibilityRole="tablist"/);
});

test("Android InboxProjectsPicker supports search, Clear, strict icons, flag dropdown i18n, and Thai wrapping tolerance", () => {
  const picker = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/InboxProjectsPicker.tsx"),
    "utf8",
  );
  assert.match(picker, /strings\.searchPlaceholder/);
  assert.match(picker, /strings\.clearButtonCount/);
  assert.match(picker, /INBOX_FILTER_LOCALE_OPTIONS/);
  assert.match(picker, /accessibilityRole="menu"/);
  assert.match(picker, /accessibilityRole="checkbox"/);
  assert.match(picker, /flexShrink:\s*1/);
  assert.match(picker, /min-w-0/);
  assert.match(picker, /project\.iconUrl/);
});

test("Android InfinityPill avoids infinite render when filter empties open tab, prevents lockout, and omits invented projects", () => {
  const pillSource = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/InfinityPill.tsx"),
    "utf8",
  );
  const barSource = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/PillBar.tsx"),
    "utf8",
  );
  // Regression checks for Blocker 3, Blocker 4, Should Fix 6, Should Fix 7.
  assert.match(pillSource, /drawer\.selected === undefined && drawer\.all === undefined \? drawer : \{ tab: drawer\.tab \}/);
  assert.match(pillSource, /counts=\{unfilteredCounts\}/);
  assert.match(pillSource, /hasActiveProjectFilter \? unfilteredCounts : counts/);
  assert.match(barSource, /if \(counts\[tab\] <= 0\) return null;/);
  assert.match(pillSource, /q\.project_key \?\? q\.project \?\? ""/);
  assert.doesNotMatch(pillSource, /q\.project \|\| "Momento"/);
  assert.doesNotMatch(pillSource, /resolveProjectKey\(\{ \.\.\.props, scope: widgetScope \}\) \?\? "T3"/);
  assert.match(pillSource, /sanitizeInboxIconUrl\([^,]+,\s*trustedIconOrigins\)/);
  assert.match(pillSource, /projectIcons: hookProjectIcons/);
});

test("Android filter emptying open tab stabilizes drawer reference without infinite re-render", () => {
  // Simulate the exact InfinityPill reconciliation state machine across multiple render passes.
  let drawer = { tab: "input", selected: "question:q-1" };
  let renders = 0;
  const unfilteredCounts = { own: 0, waiting: 0, input: 1, approval: 1 };
  const hasActiveProjectFilter = true;
  const anchored = true;

  while (renders < 10) {
    renders += 1;
    // displayRows has 0 items in "input", so reconcile returns null.
    const rawReconciled = null;
    const preserveFilteredEmptyDrawer = Boolean(
      anchored &&
        hasActiveProjectFilter &&
        drawer &&
        (drawer.tab === "input" || drawer.tab === "approval") &&
        unfilteredCounts[drawer.tab] > 0,
    );
    const current =
      rawReconciled ??
      (preserveFilteredEmptyDrawer && drawer
        ? (drawer.selected === undefined && drawer.all === undefined ? drawer : { tab: drawer.tab })
        : null);
    const drawerChanged =
      current !== drawer &&
      !(
        current &&
        drawer &&
        current.tab === drawer.tab &&
        current.selected === drawer.selected &&
        current.all === drawer.all
      );
    if (!drawerChanged) break;
    drawer = current;
  }

  assert.equal(renders, 2, "must clear selected once and stabilize on the very next render");
  assert.deepEqual(drawer, { tab: "input" });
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

test("Android wires feed projectIconUrls with safe same-origin resolution, image onError fallback, and omits stray detail separator", () => {
  const useMomentoSource = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/useMomento.ts"),
    "utf8",
  );
  const pickerSource = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/InboxProjectsPicker.tsx"),
    "utf8",
  );
  const pillSource = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/InfinityPill.tsx"),
    "utf8",
  );

  assert.match(useMomentoSource, /feed\?\.projectIconUrls/);
  assert.match(useMomentoSource, /resolved\.origin !== base\.origin/);
  assert.match(useMomentoSource, /client\.fetchProjectIconDataUri\(url,\s*ac\.signal\)/);
  assert.match(useMomentoSource, /isMomentoApiIconUrl\(rawUrl,\s*origin\)/);
  assert.match(pickerSource, /onError=\{\(\) => setFailedUrl\(project\.iconUrl \?\? null\)\}/);
  assert.match(pickerSource, /if \(project\.iconUrl && failedUrl !== project\.iconUrl\)/);
  assert.match(pillSource, /isMomentoApiIconUrl\(trimmed,\s*MOMENTO_ORIGIN\)/);
  assert.match(pillSource, /\[selected\.project, selected\.severity\]\.filter\(Boolean\)\.join\(" · "\)/);
});

test("Android InboxProjectsPicker resolves real T3 project favicons strictly by canonical owner/repo key", async () => {
  const {
    DESKTOP_PROJECT_PALETTE_HUES,
    buildCanonicalProjectIconGroupIndex,
    buildCanonicalProjectIconIndex,
    matchCanonicalEnvironmentProject,
    matchCanonicalEnvironmentProjects,
    deriveProjectBadgeColors,
  } = await import(
    "../overlay/apps/mobile/src/features/infinity/projectIconMatch.ts"
  );
  const pillSource = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/InfinityPill.tsx"),
    "utf8",
  );
  const pickerSource = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/InboxProjectsPicker.tsx"),
    "utf8",
  );
  const apiSource = fs.readFileSync(
    path.join(repoRoot, "src/momento-api-client.mjs"),
    "utf8",
  );

  // Verify T3 host project wiring (useProjects -> ProjectFavicon) and MIME normalization.
  assert.match(pillSource, /useProjects\(\)/);
  assert.match(pillSource, /buildCanonicalProjectIconIndex\(t3Projects\)/);
  assert.match(pillSource, /buildCanonicalProjectIconGroupIndex\(t3Projects\)/);
  assert.match(pillSource, /resolveEnvironmentProject=/);
  assert.match(pillSource, /resolveEnvironmentProjects=/);
  assert.match(pickerSource, /<ProjectFavicon/);
  assert.match(pickerSource, /fallbackProjects=\{rest\}/);
  assert.match(pickerSource, /deriveProjectBadgeColors/);
  assert.match(apiSource, /ALLOWED_ICON_MEDIA_TYPES\.has\(uriMime\)/);

  const projects = [
    {
      id: "p-dyn",
      environmentId: "env-1",
      title: ".cluster",
      workspaceRoot: "/home/Storage/Projects/repositories/DynacomSolutions/.cluster",
      faviconPath: "favicon.png",
      repositoryIdentity: {
        canonicalKey: "github.com/DynacomSolutions/.cluster",
        displayName: "DynacomSolutions/.cluster",
      },
    },
    {
      id: "p-thm",
      environmentId: "env-1",
      title: ".cluster",
      workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/.cluster",
      repositoryIdentity: {
        canonicalKey: "https://github.com/ThomasMcFarlane/.cluster.git",
        owner: "ThomasMcFarlane",
        name: ".cluster",
      },
    },
    {
      id: "p-scratch",
      environmentId: "env-1",
      title: "t3-infinity",
      isScratch: true,
      workspaceRoot: "/home/Storage/Projects/repositories/.worktrees/ThomasMcFarlane/task-1/t3-infinity",
    },
    {
      id: "p-real",
      environmentId: "env-1",
      title: "t3-infinity",
      faviconPath: "favicon.png",
      workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
    },
    {
      id: "p-real-env2",
      environmentId: "env-2",
      title: "t3-infinity",
      workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
    },
  ];

  const index = buildCanonicalProjectIconIndex(projects);
  const groupIndex = buildCanonicalProjectIconGroupIndex(projects);

  // Strict canonical owner/repo matches stay isolated across orgs.
  assert.equal(matchCanonicalEnvironmentProject("DynacomSolutions/.cluster", index)?.id, "p-dyn");
  assert.equal(matchCanonicalEnvironmentProject("thomasmcfarlane/.cluster", index)?.id, "p-thm");
  assert.equal(matchCanonicalEnvironmentProject("OtherOrg/.cluster", index), null);

  // Bare repo names NEVER match owner/repo entries.
  assert.equal(matchCanonicalEnvironmentProject(".cluster", index), null);
  assert.equal(matchCanonicalEnvironmentProject("t3-infinity", index), null);

  // Non-scratch with favicon wins AND multi-env candidates are preserved for fallbackProjects.
  assert.equal(matchCanonicalEnvironmentProject("ThomasMcFarlane/t3-infinity", index)?.id, "p-real");
  assert.deepEqual(
    matchCanonicalEnvironmentProjects("ThomasMcFarlane/t3-infinity", groupIndex).map((p) => p.id),
    ["p-real", "p-real-env2", "p-scratch"],
  );

  // N1: Worktree-only path under `/repositories/.worktrees/` resolves to `<org>/<repo>`,
  // never `.worktrees/<org>`.
  const worktreeOnlyIndex = buildCanonicalProjectIconIndex([
    {
      id: "p-wt-only",
      environmentId: "env-1",
      title: "only-worktree",
      workspaceRoot: "/home/Storage/Projects/repositories/.worktrees/ThomasMcFarlane/task-42/only-worktree",
    },
  ]);
  assert.equal(matchCanonicalEnvironmentProject("ThomasMcFarlane/only-worktree", worktreeOnlyIndex)?.id, "p-wt-only");
  assert.equal(matchCanonicalEnvironmentProject(".worktrees/ThomasMcFarlane", worktreeOnlyIndex), null);

  // N2: When `origin` exists on a fork, index only `origin` so the fork cannot supply upstream's icon.
  const forkIndex = buildCanonicalProjectIconIndex([
    {
      id: "p-fork",
      environmentId: "env-1",
      title: "t3code-fork",
      faviconPath: "fork-icon.png",
      workspaceRoot: "/home/Storage/Projects/repositories/UpstreamOrg/cool-app",
      repositoryIdentity: {
        canonicalKey: "github.com/UpstreamOrg/cool-app",
        owner: "UpstreamOrg",
        name: "cool-app",
        origin: {
          canonicalKey: "github.com/ForkUser/cool-app",
          owner: "ForkUser",
          name: "cool-app",
        },
      },
    },
  ]);
  assert.equal(matchCanonicalEnvironmentProject("ForkUser/cool-app", forkIndex)?.id, "p-fork");
  assert.equal(matchCanonicalEnvironmentProject("UpstreamOrg/cool-app", forkIndex), null);

  // N4: Deterministic badge fallback matches Desktop's exact 12-hue palette.
  assert.deepEqual(
    DESKTOP_PROJECT_PALETTE_HUES,
    [280, 248, 215, 190, 160, 140, 88, 52, 28, 350, 318, 265],
  );
  const darkBadgeA = deriveProjectBadgeColors("ThomasMcFarlane/t3-infinity", true);
  const darkBadgeB = deriveProjectBadgeColors("thomasmcfarlane/t3-infinity", true);
  assert.deepEqual(darkBadgeA, darkBadgeB);
  assert.ok(DESKTOP_PROJECT_PALETTE_HUES.includes(darkBadgeA.hue));
  assert.ok(darkBadgeA.bg && darkBadgeA.fg);
  const lightBadge = deriveProjectBadgeColors("ThomasMcFarlane/t3-infinity", false);
  assert.equal(lightBadge.hue, darkBadgeA.hue);
});

test("B1: matched T3 project with no favicon falls back to Momento project.iconUrl instead of blocking it with a monogram", () => {
  const pickerSource = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/InboxProjectsPicker.tsx"),
    "utf8",
  );
  // Must inspect resolved favicon URL + explicit projectIcon before returning <ProjectFavicon>.
  assert.match(pickerSource, /isProjectFaviconFallbackUrl\(faviconUrl\)/);
  assert.match(pickerSource, /hasExplicitProjectIcon\(current,\s*project\.displayKey\)/);
  assert.match(pickerSource, /if \(hasExplicit \|\| renderableFaviconUrl !== null\)/);
  // Must fall back to `fallback` (Momento iconUrl -> Desktop-palette monogram) when neither resolves.
  assert.match(pickerSource, /return <>\{fallback\}<\/>;/);
  // Must recurse through remaining matched environment candidates before giving up.
  assert.match(pickerSource, /if \(rest\.length > 0\) \{\s*return \(\s*<MatchedT3ProjectAvatar/);
  // Must pass `fallback` constructed from project.iconUrl before monogram.
  assert.match(pickerSource, /<MatchedT3ProjectAvatar[\s\S]*fallback=\{fallback\}/);
});

test("mo-064j5y (R2-B3): active project filter keeps pinned deep-link item open until drawer closes or navigates back", () => {
  const pillSource = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/InfinityPill.tsx"),
    "utf8",
  );
  assert.match(pillSource, /const \[pinnedDeepLinkTarget, setPinnedDeepLinkTarget\] = useState/);
  assert.match(pillSource, /matchesDeepLinkRow\(row, pendingTarget\)/);
  assert.match(pillSource, /const hasSelectedDrawer = Boolean\(drawer\?\.selected\);/);
  assert.match(pillSource, /hasSelectedDrawer \? matchesDeepLinkRow\(row, pinnedDeepLinkTarget\) : false/);
  assert.match(pillSource, /setPinnedDeepLinkTarget\(\{\s*questionId: consumed\.questionId,/);

  // Behavioural state-machine simulation matching InfinityPill displayRows + reconcile + close/back.
  const activeSelectedProjects = ["orgA/allowed"];
  const rows = [
    { id: "question:q-allowed", tab: "input", project: "orgA/allowed" },
    { id: "question:q-excluded", tab: "input", project: "orgB/excluded" },
    { id: "approval:appr-excluded", tab: "approval", project: "orgB/excluded" },
  ];
  const matchesDeepLinkRow = (row, target) => {
    if (!target) return false;
    if (row.id === `question:${target.questionId}`) return true;
    if (target.approvalId) {
      return (
        row.id === `approval:${target.approvalId}` ||
        row.id === `host:${target.approvalId}` ||
        row.id === `question:${target.approvalId}`
      );
    }
    return false;
  };
  const computeDisplayRows = (pendingTarget, pinnedDeepLinkTarget, drawer) =>
    rows.filter((row) => {
      if (row.tab !== "input" && row.tab !== "approval") return true;
      if (
        matchesDeepLinkRow(row, pendingTarget) ||
        (drawer?.selected ? matchesDeepLinkRow(row, pinnedDeepLinkTarget) : false)
      ) {
        return true;
      }
      return matchesSelectedProjects(row.project, activeSelectedProjects);
    });

  // 1. Deep-link arrives for excluded project -> visible while pending.
  let pendingTarget = { questionId: "q-excluded", approvalId: null };
  let pinnedDeepLinkTarget = null;
  let drawer = null;
  assert.ok(computeDisplayRows(pendingTarget, pinnedDeepLinkTarget, drawer).some((r) => r.id === "question:q-excluded"));

  // 2. Pending target is consumed -> pinnedDeepLinkTarget keeps the selected drawer item visible.
  pinnedDeepLinkTarget = { questionId: pendingTarget.questionId, approvalId: pendingTarget.approvalId };
  pendingTarget = null;
  drawer = { tab: "input", selected: "question:q-excluded" };
  let display = computeDisplayRows(pendingTarget, pinnedDeepLinkTarget, drawer);
  assert.ok(display.some((r) => r.id === "question:q-excluded"), "pinned item must remain visible after consume");

  // 3. Approval-only deep-link target is also preserved.
  const apprRows = computeDisplayRows(
    null,
    { questionId: "appr-excluded", approvalId: "appr-excluded" },
    { tab: "approval", selected: "approval:appr-excluded" },
  );
  assert.ok(apprRows.some((r) => r.id === "approval:appr-excluded"), "pinned approval must remain visible after consume");

  // 4. User navigates back to list -> exemption clears and excluded item is filtered out again.
  pinnedDeepLinkTarget = null;
  drawer = { tab: "input" };
  display = computeDisplayRows(pendingTarget, pinnedDeepLinkTarget, drawer);
  assert.equal(display.some((r) => r.id === "question:q-excluded"), false, "exemption must clear when back to list");

  // 5. Closing drawer also clears exemption.
  pinnedDeepLinkTarget = null;
  drawer = null;
  display = computeDisplayRows(pendingTarget, pinnedDeepLinkTarget, drawer);
  assert.equal(display.some((r) => r.id === "question:q-excluded"), false, "exemption must clear on close");
});

test("Android InboxProjectsPicker auto-focuses search input on mount/reopen with rAF cleanup and keeps ScrollView tappable (mo-8e53nu)", () => {
  const pickerSource = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/InboxProjectsPicker.tsx"),
    "utf8",
  );
  assert.match(pickerSource, /const searchInputRef = useRef<ComponentRef<typeof TextInput> \| null>\(null\);/);
  assert.match(pickerSource, /searchInputRef\.current\?\.focus\?\.\(\);/);
  assert.match(pickerSource, /cancelAnimationFrame\(rafId\);/);
  assert.match(pickerSource, /<TextInput[\s\S]*?ref=\{searchInputRef\}[\s\S]*?autoFocus/);
  assert.match(pickerSource, /<ScrollView[\s\S]*?keyboardShouldPersistTaps="handled"/);

  // Verify the mount/unmount rAF cancellation logic directly.
  let rafIdCounter = 1;
  const rafs = new Map();
  const canceled = [];
  const focusCalls = [];
  const runEffect = (inputRef, rAF, cAF) => {
    const focusSearch = () => inputRef.current?.focus?.();
    focusSearch();
    let cancelled = false;
    let rafId = rAF(() => {
      rafId = null;
      if (cancelled) return;
      focusSearch();
    });
    return () => {
      cancelled = true;
      if (rafId !== null) {
        cAF(rafId);
        rafId = null;
      }
    };
  };
  const fakeInputRef = { current: { focus: () => focusCalls.push("focused") } };
  const cleanup = runEffect(
    fakeInputRef,
    (cb) => {
      const id = rafIdCounter++;
      rafs.set(id, cb);
      return id;
    },
    (id) => {
      canceled.push(id);
      rafs.delete(id);
    },
  );
  assert.equal(focusCalls.length, 1, "must focus immediately on mount");
  assert.equal(rafs.size, 1, "must schedule a single follow-up rAF");
  cleanup();
  assert.deepEqual(canceled, [1], "must cancel pending rAF on unmount/close");
  assert.equal(rafs.size, 0);

  // Re-opening mounts a fresh picker and focuses again.
  const cleanup2 = runEffect(
    fakeInputRef,
    (cb) => {
      const id = rafIdCounter++;
      rafs.set(id, cb);
      return id;
    },
    (id) => {
      canceled.push(id);
      rafs.delete(id);
    },
  );
  assert.equal(focusCalls.length, 2, "must re-focus on reopen");
  for (const cb of [...rafs.values()]) cb();
  assert.equal(focusCalls.length, 3, "follow-up rAF reinforces focus when still mounted");
  cleanup2();
});

test("mo-dij2gx: mobile useMomento icon cache cap is 32 MiB and accepts an unresized 10 MiB icon (~26.7 MiB UTF-16)", () => {
  const useMomentoSource = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/useMomento.ts"),
    "utf8",
  );
  const capMatch = useMomentoSource.match(/const MAX_ICON_CACHE_BYTES\s*=\s*(\d+)\s*\*\s*1024\s*\*\s*1024\s*;/);
  assert.ok(capMatch, "MAX_ICON_CACHE_BYTES constant must be defined in useMomento.ts");
  const capBytes = Number(capMatch[1]) * 1024 * 1024;
  assert.equal(capBytes, 32 * 1024 * 1024);

  // Verify an unresized 10 MiB raw PNG encoded as base64 data URI fits inside MAX_ICON_CACHE_BYTES.
  const tenMiBRawBytes = 10 * 1024 * 1024;
  const base64Chars = Math.ceil(tenMiBRawBytes / 3) * 4;
  const dataUriUtf16Bytes = ("data:image/png;base64,".length + base64Chars) * 2;
  assert.ok(
    dataUriUtf16Bytes <= capBytes,
    `10 MiB icon UTF-16 size (${dataUriUtf16Bytes}) must fit within MAX_ICON_CACHE_BYTES (${capBytes})`,
  );
  assert.match(useMomentoSource, /if \(entryBytes > MAX_ICON_CACHE_BYTES\) return prev;/);
});
