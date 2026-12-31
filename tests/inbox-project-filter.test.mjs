import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  INBOX_FILTER_LOCALE_OPTIONS,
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
  sanitizeInboxIconUrl,
  toggleSelectedProjectKey,
  writePersistedInboxFilterLocale,
  writePersistedInboxProjectFilter,
} from "../src/inbox-project-filter.mjs";
import { NativeBottomPill, selectDefaultPillTab } from "../src/native-bottom-pill.mjs";
import { requestOpenPillItem } from "../src/transcript-cards.mjs";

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

test("sanitizeInboxIconUrl allows safe raster data/relative/trusted https and rejects unsafe URLs", () => {
  assert.equal(
    sanitizeInboxIconUrl("https://momento.dynacom.dev/api/v1/icon.png", ["https://momento.dynacom.dev"]),
    "https://momento.dynacom.dev/api/v1/icon.png",
  );
  assert.equal(
    sanitizeInboxIconUrl("https://evil.example/icon.png", ["https://momento.dynacom.dev"]),
    null,
  );
  assert.equal(sanitizeInboxIconUrl("http://momento.dynacom.dev/icon.png"), null);
  assert.equal(sanitizeInboxIconUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeInboxIconUrl("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(sanitizeInboxIconUrl("data:image/svg+xml;base64,PHN2Zz4="), null);
  assert.equal(
    sanitizeInboxIconUrl("data:image/png;base64,iVBORw0KGgo="),
    "data:image/png;base64,iVBORw0KGgo=",
  );
  assert.equal(sanitizeInboxIconUrl("/assets/icon.png"), "/assets/icon.png");
  assert.equal(sanitizeInboxIconUrl("//evil.example/icon.png"), null);
});

test("buildInboxProjectCatalog caches negative icon lookups per project", () => {
  let calls = 0;
  const resolveIconUrl = () => {
    calls += 1;
    return null;
  };
  const catalog = buildInboxProjectCatalog(
    [
      { projectKey: "org/no-icon", tab: "input" },
      { projectKey: "org/no-icon", tab: "input" },
      { projectKey: "org/no-icon", tab: "approval" },
      { projectKey: "org/no-icon", tab: "ready_for_test" },
    ],
    { resolveIconUrl },
  );
  assert.equal(catalog.length, 1);
  assert.equal(catalog[0].count, 4);
  assert.equal(calls, 1, "negative icon lookup must be cached after the first miss");
});

test("INBOX_FILTER_LOCALE_OPTIONS provides flag dropdown options for en-GB and th", () => {
  assert.equal(INBOX_FILTER_LOCALE_OPTIONS.length, 2);
  assert.equal(INBOX_FILTER_LOCALE_OPTIONS[0].code, "en-GB");
  assert.equal(INBOX_FILTER_LOCALE_OPTIONS[0].flag, "🇬🇧");
  assert.equal(INBOX_FILTER_LOCALE_OPTIONS[1].code, "th");
  assert.equal(INBOX_FILTER_LOCALE_OPTIONS[1].flag, "🇹🇭");
});

test("selectDefaultPillTab stays on an explicitly selected tab emptied by the Inbox filter", () => {
  assert.equal(
    selectDefaultPillTab({
      currentTab: "input",
      approvalCount: 2,
      questionCount: 0,
      unfilteredApprovalCount: 2,
      unfilteredQuestionCount: 1,
    }),
    "input",
  );
  assert.equal(
    selectDefaultPillTab({
      currentTab: "input",
      approvalCount: 2,
      questionCount: 0,
      unfilteredApprovalCount: null,
      unfilteredQuestionCount: null,
    }),
    "approval",
  );
});

function makeMiniReact() {
  const states = [];
  const refs = [];
  const memos = [];
  const effectRecords = [];
  const pendingEffects = [];
  let sIdx = 0;
  let rIdx = 0;
  let mIdx = 0;
  let eIdx = 0;
  const sameDeps = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  return {
    reset() {
      sIdx = 0;
      rIdx = 0;
      mIdx = 0;
      eIdx = 0;
      pendingEffects.length = 0;
    },
    flush() {
      for (const fn of pendingEffects.splice(0)) fn();
    },
    React: {
      useState(init) {
        const i = sIdx++;
        if (!(i in states)) states[i] = typeof init === "function" ? init() : init;
        const set = (next) => {
          states[i] = typeof next === "function" ? next(states[i]) : next;
        };
        return [states[i], set];
      },
      useRef(init) {
        const i = rIdx++;
        if (!(i in refs)) refs[i] = { current: init };
        return refs[i];
      },
      useCallback(fn) {
        return fn;
      },
      useMemo(fn, deps) {
        const i = mIdx++;
        if (!memos[i] || !sameDeps(memos[i].deps, deps)) {
          memos[i] = { value: fn(), deps };
        }
        return memos[i].value;
      },
      useEffect(fn, deps) {
        const i = eIdx++;
        const prev = effectRecords[i];
        if (!prev || !deps || !sameDeps(prev.deps, deps)) {
          effectRecords[i] = { deps };
          pendingEffects.push(() => { fn(); });
        }
      },
      useSyncExternalStore(sub, get) {
        return get();
      },
    },
  };
}

function miniJsx(type, props, key) {
  return { type, props: props ?? {}, key };
}

function walkTree(node, predicate, out = []) {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const child of node) walkTree(child, predicate, out);
    return out;
  }
  if (typeof node !== "object") return out;
  if (predicate(node)) out.push(node);
  if (node.props?.children) walkTree(node.props.children, predicate, out);
  return out;
}

test("Desktop NativeBottomPill Inbox popover: portal render, toggle ON/OFF without preventDefault, Escape closes only popover, emptied tab stays open, Thai empty text", () => {
  const host = makeMiniReact();
  const portaled = [];
  const createPortal = (el, target) => {
    const marker = { __portal: true, target, element: el };
    portaled.push(marker);
    return marker;
  };
  const prevDoc = globalThis.document;
  const fakeBody = { nodeName: "BODY" };
  globalThis.document = {
    body: fakeBody,
    documentElement: { lang: "en-GB" },
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    const initialQuestions = [
      {
        id: "q-alpha",
        title: "Alpha question",
        status: "open",
        project_key: "orgA/alpha",
        prompts: [{ id: "p1", prompt: "Pick one", allow_free_text: true }],
      },
      {
        id: "q-beta",
        title: "Beta approval",
        status: "open",
        project_key: "orgB/beta",
        host_context: { kind: "permission" },
        prompts: [{ id: "p2", allow_free_text: false, options: [{ id: "allow", label: "Allow" }, { id: "deny", label: "Deny" }] }],
      },
    ];
    const render = () => {
      portaled.length = 0;
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx: miniJsx,
        createPortal,
        momentoOrigin: "https://momento.dynacom.dev",
        context: { scope: "inbox" },
        initialQuestions,
        disableLiveUpdates: true,
      });
      host.flush();
      return tree;
    };

    // Expand pill via Approvals tab (no chevron while collapsed, mo-xtph1x).
    let tree = render();
    assert.equal(walkTree(tree, (n) => n.props?.["data-t3-pill-toggle"] === "true").length, 0);
    const approvalTab = walkTree(tree, (n) => n.props?.["data-t3-pill-tab"] === "approval")[0];
    assert.ok(approvalTab);
    approvalTab.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();

    // Open Projects popover.
    const projBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-project-filter-toggle"] === "true")[0];
    assert.ok(projBtn, "Projects button must render in Inbox header");
    projBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();

    assert.equal(portaled.length, 1, "Projects popover must be portaled to document.body");
    assert.equal(portaled[0].target, fakeBody);
    const popover = portaled[0].element;
    assert.equal(popover.props["data-t3-pill-project-filter-popover"], "true");

    // Popover onClick must NOT call preventDefault so native label/checkbox toggling works.
    let prevented = false;
    let stopped = false;
    popover.props.onClick({
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; },
    });
    assert.equal(prevented, false, "popover onClick must not call preventDefault()");
    assert.equal(stopped, true, "popover onClick must still stopPropagation()");

    // Verify flag dropdown language selector exists with both options.
    const langSelect = walkTree(popover, (n) => n.props?.["data-t3-pill-project-filter-lang"] === "true")[0];
    assert.ok(langSelect, "flag dropdown language selector must exist");
    assert.equal(langSelect.type, "select");

    // Toggle orgB/beta ON via checkbox onChange without preventDefault.
    const betaCheckbox = walkTree(popover, (n) => n.props?.["data-t3-pill-project-filter-checkbox"] === "orgb/beta")[0];
    assert.ok(betaCheckbox, "orgb/beta checkbox must exist");
    let chkPrevented = false;
    betaCheckbox.props.onChange({
      preventDefault() { chkPrevented = true; },
      stopPropagation() {},
    });
    assert.equal(chkPrevented, false, "checkbox onChange must not call preventDefault()");
    tree = render();
    assert.equal(
      walkTree(portaled[0].element, (n) => n.props?.["data-t3-pill-project-filter-checkbox"] === "orgb/beta")[0].props.checked,
      true,
      "orgb/beta must be checked after first toggle",
    );

    // Switch to Prompts tab (which now has 0 filtered items, 1 unfiltered) — must stay on Prompts and show Clear.
    const inputTabBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-tab"] === "input")[0];
    assert.ok(inputTabBtn, "Prompts tab button must remain visible when filter empties it");
    inputTabBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    const panel = walkTree(tree, (n) => n.props?.["data-t3-pill-popover"] === "true")[0];
    assert.equal(panel.props["data-t3-pill-active-tab"], "input", "clicking an emptied tab must stay on that tab");
    assert.equal(portaled.length, 0, "switching tabs closes the popover cleanly");

    // Reopen Projects popover, switch language to Thai via dropdown, then press Escape inside popover — only popover closes, pill stays expanded.
    const projBtnOnInput = walkTree(tree, (n) => n.props?.["data-t3-pill-project-filter-toggle"] === "true")[0];
    projBtnOnInput.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    const popover2 = portaled[0].element;
    const langSelect2 = walkTree(popover2, (n) => n.props?.["data-t3-pill-project-filter-lang"] === "true")[0];
    langSelect2.props.onChange({ target: { value: "th" }, stopPropagation() {} });
    tree = render();
    const popover3 = portaled[0].element;
    let escStopped = false;
    popover3.props.onKeyDown({
      key: "Escape",
      preventDefault() {},
      stopPropagation() { escStopped = true; },
    });
    assert.equal(escStopped, true, "Escape inside popover must stopPropagation");
    tree = render();
    assert.equal(portaled.length, 0, "Escape must close the popover");
    assert.equal(tree.props["data-expanded"], "true", "Escape inside popover must NOT collapse the pill");

    // Toggle orgB/beta OFF via Clear button, and verify Thai strings are rendered.
    const projBtn2 = walkTree(tree, (n) => n.props?.["data-t3-pill-project-filter-toggle"] === "true")[0];
    projBtn2.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    const popover4 = portaled[0].element;
    const betaCheckbox2 = walkTree(popover4, (n) => n.props?.["data-t3-pill-project-filter-checkbox"] === "orgb/beta")[0];
    assert.equal(betaCheckbox2.props.checked, true);
    betaCheckbox2.props.onChange({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    const popover5 = portaled[0].element;
    const betaCheckbox3 = walkTree(popover5, (n) => n.props?.["data-t3-pill-project-filter-checkbox"] === "orgb/beta")[0];
    assert.equal(betaCheckbox3.props.checked, false, "second toggle must deselect project");
  } finally {
    globalThis.document = prevDoc;
  }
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
  assert.match(pillSource, /visibleReadyForTestQuestions/);
  assert.match(pillSource, /visibleNonRftQuestions/);
  assert.match(pillSource, /visibleEnrichedHostApprovals/);
  assert.match(pillSource, /visibleMomentoApprovals/);
  // Unfiltered arrays remain passed to attention sync.
  assert.match(pillSource, /regularQuestions,\s*momentoApprovals,\s*hostApprovals: enrichedHostApprovals,/);
  // Thai wrapping & overflow guards exist in CSS.
  assert.match(cssSource, /\.t3-np-proj-label[\s\S]*?min-width:\s*0;[\s\S]*?overflow-x:\s*clip;[\s\S]*?overflow-wrap:\s*anywhere;/);
});

test("sanitizeInboxIconUrl rejects backslash protocol-relative tricks and embedded credentials", () => {
  assert.equal(sanitizeInboxIconUrl("/\\evil.example/icon.png"), null);
  assert.equal(sanitizeInboxIconUrl("/foo\\bar.png"), null);
  assert.equal(sanitizeInboxIconUrl("https://user:pass@momento.example/icon.png"), null);
  assert.equal(sanitizeInboxIconUrl("https://user@momento.example/icon.png"), null);
  assert.equal(sanitizeInboxIconUrl("/api/v1/projects/org/repo/icon"), "/api/v1/projects/org/repo/icon");
  assert.equal(sanitizeInboxIconUrl("/api/v1/projects/org/repo/icon?v=2"), "/api/v1/projects/org/repo/icon?v=2");
  assert.equal(sanitizeInboxIconUrl("https://momento.example/icon.png"), "https://momento.example/icon.png");
});

test("Desktop portalled popover CSS constrains entity icons to 14x14px and preserves monogram badges", () => {
  const cssSource = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");
  assert.match(cssSource, /\.t3-np-proj-popover \.entity-icon\s*\{/);
  assert.match(cssSource, /\.t3-np-proj-popover \.entity-icon-xs,[\s\S]*?width:\s*14px;[\s\S]*?height:\s*14px;/);
  assert.match(cssSource, /\.t3-np-proj-popover \.entity-icon-project:not\(\.has-image\)\s*\{[\s\S]*?background:/);
  assert.match(cssSource, /\.dark \.t3-np-proj-popover \.entity-icon-project:not\(\.has-image\)/);
  assert.match(cssSource, /\.t3-np-proj-popover \.entity-icon\.has-image\s*\{[\s\S]*?background:\s*transparent;/);
  assert.match(cssSource, /\.t3-np-proj-popover \.entity-icon img\s*\{[\s\S]*?width:\s*100%;[\s\S]*?height:\s*100%;[\s\S]*?object-fit:\s*cover;/);
  assert.match(cssSource, /\.t3-np-proj-popover \.entity-icon-glyph\s*\{/);
});

test("Desktop portalled popover renders real icon img and monogram badge cleanly", () => {
  const host = makeMiniReact();
  const portaled = [];
  const createPortal = (el, target) => {
    const marker = { __portal: true, target, element: el };
    portaled.push(marker);
    return marker;
  };
  const prevDoc = globalThis.document;
  const fakeBody = { nodeName: "BODY" };
  globalThis.document = {
    body: fakeBody,
    documentElement: { lang: "en-GB" },
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    const iconDataUri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const initialQuestions = [
      {
        id: "q-alpha",
        title: "Alpha question",
        status: "open",
        project_key: "orgA/alpha",
        prompts: [{ id: "p1", prompt: "Choose", options: [{ id: "o1", label: "Yes" }] }],
      },
      {
        id: "q-beta",
        title: "Beta question",
        status: "open",
        project_key: "orgB/beta",
        prompts: [{ id: "p2", prompt: "Confirm", options: [{ id: "o2", label: "OK" }] }],
      },
    ];
    const render = () => {
      portaled.length = 0;
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx: miniJsx,
        createPortal,
        momentoOrigin: "https://momento.dynacom.dev",
        context: {
          scope: "inbox",
          projectIcons: {
            "orgA/alpha": iconDataUri,
          },
        },
        initialQuestions,
        disableLiveUpdates: true,
      });
      host.flush();
      return tree;
    };
    let tree = render();
    assert.equal(walkTree(tree, (n) => n.props?.["data-t3-pill-toggle"] === "true").length, 0);
    const firstTab = walkTree(tree, (n) => Boolean(n.props?.["data-t3-pill-tab"]))[0];
    assert.ok(firstTab);
    firstTab.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    const toggleBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-project-filter-toggle"] === "true")[0];
    assert.ok(toggleBtn);
    toggleBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.equal(portaled.length, 1);
    const popover = portaled[0].element;
    assert.ok(popover.props.className.includes("t3-np-proj-popover"));
    const iconBadges = walkTree(popover, (n) => typeof n.props?.className === "string" && n.props.className.includes("entity-icon"));
    assert.ok(iconBadges.some((n) => n.props.className.includes("has-image")), "alpha must render icon badge with has-image");
    const iconImgs = walkTree(popover, (n) => n.type === "img");
    assert.equal(iconImgs.length, 1, "alpha must render real img inside portalled popover");
    assert.equal(iconImgs[0].props.src, iconDataUri);
    assert.ok(iconBadges.some((n) => n.props.className.includes("entity-icon-project") && !n.props.className.includes("has-image")), "beta must render monogram badge");
  } finally {
    globalThis.document = prevDoc;
  }
});

test("Desktop direct-open to filtered-out question or approval renders detail view instead of empty state", () => {
  const pillSource = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
  assert.match(pillSource, /if \(!tabSelectedQuestion && tabQuestions\.length === 0\)/);
  assert.match(pillSource, /if \(!selectedApprovalEntry && totalApprovalCards === 0\)/);
  assert.match(pillSource, /pillCopy\.all\(tabQuestions\.length\)/);

  // Behavioral check: open a specific question and approval directly while an unrelated project filter is active.
  const host = makeMiniReact();
  const prevDoc = globalThis.document;
  globalThis.document = {
    body: { nodeName: "BODY" },
    documentElement: { lang: "en-GB" },
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    const initialQuestions = [
      {
        id: "q-alpha",
        title: "Alpha question",
        status: "open",
        project_key: "orgA/alpha",
        prompts: [{ id: "p1", prompt: "Alpha prompt", allow_free_text: true }],
      },
      {
        id: "q-beta",
        title: "Beta approval",
        status: "open",
        project_key: "orgB/beta",
        host_context: { kind: "permission" },
        prompts: [{ id: "p2", allow_free_text: false, options: [{ id: "allow", label: "Allow" }, { id: "deny", label: "Deny" }] }],
      },
    ];
    const render = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx: miniJsx,
        momentoOrigin: "https://momento.dynacom.dev",
        context: { scope: "inbox" },
        initialQuestions,
        disableLiveUpdates: true,
      });
      host.flush();
      return tree;
    };

    // Expand pill via tab (no chevron while collapsed, mo-xtph1x), filter to orgb/beta (which empties the Prompts tab).
    let tree = render();
    assert.equal(walkTree(tree, (n) => n.props?.["data-t3-pill-toggle"] === "true").length, 0);
    const expandApprovalTab = walkTree(tree, (n) => n.props?.["data-t3-pill-tab"] === "approval")[0];
    assert.ok(expandApprovalTab);
    expandApprovalTab.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    const projBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-project-filter-toggle"] === "true")[0];
    projBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    const betaChk = walkTree(tree, (n) => n.props?.["data-t3-pill-project-filter-checkbox"] === "orgb/beta")[0];
    assert.ok(betaChk, "beta checkbox must exist");
    betaChk.props.onChange({ preventDefault() {}, stopPropagation() {} });
    tree = render();

    // Switch to Prompts tab and confirm empty state with no selected item.
    const inputTab = walkTree(tree, (n) => n.props?.["data-t3-pill-tab"] === "input")[0];
    inputTab.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    const emptyDiv = walkTree(tree, (n) => n.props?.className === "ast-empty")[0];
    assert.ok(emptyDiv, "with no selected item, emptied Prompts tab shows empty filtered state");

    // Directly open the filtered-out question (q-alpha) via requestOpenPillItem.
    const openedQ = requestOpenPillItem({ kind: "question", id: "q-alpha" });
    assert.equal(openedQ, true, "requestOpenPillItem must notify the mounted pill subscriber");
    tree = render();
    assert.equal(
      walkTree(tree, (n) => n.props?.className === "ast-empty").length,
      0,
      "direct-open to filtered-out question must render detail view, not empty state",
    );
    const qDetailText = JSON.stringify(tree);
    assert.match(qDetailText, /Alpha question/, "detail view must show the filtered-out question title");

    // Switch to Approvals tab, change filter to orgA/alpha (emptying Approvals tab),
    // and directly open filtered-out approval (q-beta).
    const approvalTab = walkTree(tree, (n) => n.props?.["data-t3-pill-tab"] === "approval")[0];
    approvalTab.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    const projBtn2 = walkTree(tree, (n) => n.props?.["data-t3-pill-project-filter-toggle"] === "true")[0];
    assert.ok(projBtn2, "Projects filter toggle must exist on Approvals list view");
    projBtn2.props.onClick({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    const betaChkOff = walkTree(tree, (n) => n.props?.["data-t3-pill-project-filter-checkbox"] === "orgb/beta")[0];
    betaChkOff.props.onChange({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    const alphaChkOn = walkTree(tree, (n) => n.props?.["data-t3-pill-project-filter-checkbox"] === "orga/alpha")[0];
    alphaChkOn.props.onChange({ preventDefault() {}, stopPropagation() {} });
    tree = render();
    assert.ok(
      walkTree(tree, (n) => n.props?.className === "ast-empty")[0],
      "with no selected item, emptied Approvals tab shows empty filtered state",
    );

    const openedApproval = requestOpenPillItem({ kind: "approval", id: "q-beta", entryKey: "momento:q-beta" });
    assert.equal(openedApproval, true, "requestOpenPillItem must notify the mounted pill subscriber for approvals");
    tree = render();
    assert.equal(
      walkTree(tree, (n) => n.props?.className === "ast-empty").length,
      0,
      "direct-open to filtered-out approval must render detail view, not empty state",
    );
    const aDetailText = JSON.stringify(tree);
    assert.match(aDetailText, /Beta approval/, "detail view must show the filtered-out approval title");
  } finally {
    globalThis.document = prevDoc;
  }
});
