import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { NativeBottomPill, selectDefaultPillTab } from "../src/native-bottom-pill.mjs";
import {
  getInboxFilterStrings,
  INBOX_PROJECT_FILTER_STORAGE_KEY,
} from "../src/inbox-project-filter.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function makeMiniReact() {
  let state = [];
  let refs = [];
  let memos = [];
  let effects = [];
  let stateIdx = 0;
  let refIdx = 0;
  let memoIdx = 0;
  let effectIdx = 0;

  const depsEqual = (a, b) => {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  };

  const React = {
    Fragment: Symbol("Fragment"),
    useState(init) {
      const i = stateIdx++;
      if (!(i in state)) state[i] = typeof init === "function" ? init() : init;
      return [
        state[i],
        (next) => {
          state[i] = typeof next === "function" ? next(state[i]) : next;
        },
      ];
    },
    useRef(init) {
      const i = refIdx++;
      if (!(i in refs)) refs[i] = { current: init };
      return refs[i];
    },
    useMemo(fn, deps) {
      const i = memoIdx++;
      const prev = memos[i];
      if (prev && depsEqual(prev.deps, deps)) return prev.value;
      const value = fn();
      memos[i] = { value, deps };
      return value;
    },
    useCallback(fn) {
      return fn;
    },
    useEffect(fn, deps) {
      const i = effectIdx++;
      const prev = effects[i];
      if (!prev || !depsEqual(prev.deps, deps)) {
        effects[i] = { fn, deps, pending: true };
      }
    },
    useLayoutEffect(fn, deps) {
      React.useEffect(fn, deps);
    },
    useSyncExternalStore(_sub, getSnap) {
      return getSnap();
    },
  };

  return {
    React,
    reset() {
      stateIdx = 0;
      refIdx = 0;
      memoIdx = 0;
      effectIdx = 0;
    },
    flush() {
      for (const e of effects) {
        if (e?.pending) {
          e.pending = false;
          e.fn();
        }
      }
    },
  };
}

function miniJsx(type, props = {}, key) {
  return { type, props, key };
}

function walkTree(node, predicate, out = []) {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const child of node) walkTree(child, predicate, out);
    return out;
  }
  if (typeof node === "object") {
    if (predicate(node)) out.push(node);
    if (node.props?.children) walkTree(node.props.children, predicate, out);
  }
  return out;
}

function textOf(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node === "object" && node.props?.children) return textOf(node.props.children);
  return "";
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    dump: () => Object.fromEntries(map.entries()),
  };
}

function buildScenarioQuestions() {
  const out = [];
  // 12 RFT items in orgA/alpha + 26 RFT items in orgB/beta = 38 Ready for test globally
  for (let i = 1; i <= 12; i += 1) {
    out.push({
      id: `rft-alpha-${i}`,
      kind: "sign_off",
      title: `Alpha RFT ${i}`,
      status: "open",
      project_key: "orgA/alpha",
      prompts: [{ id: `pa-${i}`, prompt: `Verify alpha ${i}`, options: [{ id: "o1", label: "Approve" }] }],
    });
  }
  for (let i = 1; i <= 26; i += 1) {
    out.push({
      id: `rft-beta-${i}`,
      kind: "sign_off",
      title: `Beta RFT ${i}`,
      status: "open",
      project_key: "orgB/beta",
      prompts: [{ id: `pb-${i}`, prompt: `Verify beta ${i}`, options: [{ id: "o1", label: "Approve" }] }],
    });
  }
  // 19 regular non-sign_off questions in orgB/beta (0 in orgA/alpha)
  for (let i = 1; i <= 19; i += 1) {
    out.push({
      id: `q-beta-${i}`,
      kind: "question",
      title: `Beta Question ${i}`,
      status: "open",
      project_key: "orgB/beta",
      prompts: [{ id: `pq-${i}`, prompt: `Answer ${i}`, options: [{ id: "o1", label: "Yes" }] }],
    });
  }
  // 2 approvals in orgB/beta
  for (let i = 1; i <= 2; i += 1) {
    out.push({
      id: `ap-beta-${i}`,
      kind: "approval",
      title: `Beta Approval ${i}`,
      status: "open",
      project_key: "orgB/beta",
      approval: {
        action: "shell",
        title: `Beta Approval ${i}`,
      },
      prompts: [{ id: `pa-ap-${i}`, prompt: `Approve ${i}`, options: [{ id: "allow", label: "Allow" }] }],
    });
  }
  return out;
}

test("selectDefaultPillTab treats ready_for_test, input, and approval as separate tabs", () => {
  assert.equal(selectDefaultPillTab({ readyForTestCount: 38, questionCount: 19, approvalCount: 2 }), "approval");
  assert.equal(selectDefaultPillTab({ readyForTestCount: 38, questionCount: 19, approvalCount: 0 }), "input");
  assert.equal(selectDefaultPillTab({ readyForTestCount: 38, questionCount: 0, approvalCount: 0 }), "ready_for_test");
  assert.equal(selectDefaultPillTab({ readyForTestCount: 0, questionCount: 19, approvalCount: 0 }), "input");
  // Preserves current tab when project filter empties it if unfiltered count > 0.
  assert.equal(
    selectDefaultPillTab({
      currentTab: "input",
      readyForTestCount: 12,
      questionCount: 0,
      approvalCount: 0,
      unfilteredReadyForTestCount: 38,
      unfilteredQuestionCount: 19,
      unfilteredApprovalCount: 2,
    }),
    "input",
  );
  assert.equal(
    selectDefaultPillTab({
      currentTab: "ready_for_test",
      readyForTestCount: 0,
      questionCount: 0,
      approvalCount: 0,
      unfilteredReadyForTestCount: 38,
      unfilteredQuestionCount: 19,
    }),
    "ready_for_test",
  );
});

test("Desktop bottom pill renders 3 separate tabs (Ready for test 38, Questions 19, Approvals 2) and project filter never mutates the pill", () => {
  const prevDoc = globalThis.document;
  const prevLocalStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;
  const storage = makeMemoryStorage({
    [INBOX_PROJECT_FILTER_STORAGE_KEY]: JSON.stringify(["orgA/alpha"]),
  });
  globalThis.localStorage = storage;
  globalThis.window = {
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = {
    body: { nodeName: "BODY" },
    documentElement: { lang: "en-GB" },
    addEventListener() {},
    removeEventListener() {},
  };

  try {
    const host = makeMiniReact();
    const initialQuestions = buildScenarioQuestions();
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

    const getTabBtn = (tree, tab) => walkTree(tree, (n) => n.props?.["data-t3-pill-tab"] === tab)[0];
    const getHeaderTitle = (tree) => textOf(walkTree(tree, (n) => n.props?.className?.includes?.("t3-np-inbox-filter-title"))[0]);
    const getQuestionRows = (tree) => walkTree(tree, (n) => Boolean(n.props?.["data-t3-pill-question-row"]));
    const click = (node) => node.props.onClick({ preventDefault() {}, stopPropagation() {} });

    let tree = render();

    // Global/unfiltered counts MUST stay on the bottom pill even though orgA/alpha filter is active!
    const rftBtn = getTabBtn(tree, "ready_for_test");
    const qBtn = getTabBtn(tree, "input");
    const apBtn = getTabBtn(tree, "approval");
    assert.ok(rftBtn, "Ready for test segment must be rendered separately");
    assert.ok(qBtn, "Questions segment must be rendered separately even with 0 filtered matches");
    assert.ok(apBtn, "Approvals segment must be rendered separately even with 0 filtered matches");
    assert.equal(textOf(rftBtn), "38", "Ready for test pill badge must show unfiltered count 38");
    assert.equal(textOf(qBtn), "19", "Questions pill badge must show unfiltered count 19");
    assert.equal(textOf(apBtn), "2", "Approvals pill badge must show unfiltered count 2");

    // 1. Open Ready for test tab -> ONLY 12 orgA/alpha sign_off items inside popup.
    click(rftBtn);
    tree = render();
    assert.equal(getTabBtn(tree, "ready_for_test").props["aria-selected"], "true");
    assert.equal(getTabBtn(tree, "input").props["aria-selected"], "false");
    assert.equal(getTabBtn(tree, "approval").props["aria-selected"], "false");
    assert.equal(getHeaderTitle(tree), "Ready for test (12)");
    const rftRows = getQuestionRows(tree);
    assert.equal(rftRows.length, 12);
    assert.ok(rftRows.every((r) => r.props["data-t3-pill-question-id"].startsWith("rft-alpha-")));

    // Open one RFT detail and click Back -> returns to Ready for test (12) list cleanly.
    click(rftRows[0]);
    tree = render();
    const backBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-back-list"] === "true")[0];
    assert.ok(backBtn, "Detail view must have back button");
    assert.equal(textOf(backBtn), "All (12)");
    click(backBtn);
    tree = render();
    assert.equal(getHeaderTitle(tree), "Ready for test (12)");

    // 2. Switch directly to Questions tab WITHOUT collapsing -> shows 0 filtered empty state + Clear button.
    click(getTabBtn(tree, "input"));
    tree = render();
    assert.equal(getTabBtn(tree, "ready_for_test").props["aria-selected"], "false");
    assert.equal(getTabBtn(tree, "input").props["aria-selected"], "true");
    assert.equal(getTabBtn(tree, "approval").props["aria-selected"], "false");
    assert.equal(getHeaderTitle(tree), "Questions (0)");
    const qEmpty = walkTree(tree, (n) => n.props?.["data-t3-pill-empty-state"] === "input")[0];
    assert.ok(qEmpty, "Questions tab must render filtered empty state");
    assert.match(textOf(qEmpty), /No questions for the selected project\(s\)\./);
    const clearBtn = walkTree(tree, (n) => n.props?.["data-t3-pill-clear-project-filter"] === "true")[0];
    assert.ok(clearBtn, "Questions empty state must offer Clear project filter button");

    // Pill itself still shows 38 / 19 / 2!
    assert.equal(textOf(getTabBtn(tree, "ready_for_test")), "38");
    assert.equal(textOf(getTabBtn(tree, "input")), "19");
    assert.equal(textOf(getTabBtn(tree, "approval")), "2");

    // 3. Switch directly to Approvals tab -> shows 0 filtered empty state + Clear button.
    click(getTabBtn(tree, "approval"));
    tree = render();
    assert.equal(getTabBtn(tree, "approval").props["aria-selected"], "true");
    assert.equal(getHeaderTitle(tree), "Approvals (0)");
    const aEmpty = walkTree(tree, (n) => n.props?.["data-t3-pill-empty-state"] === "approval")[0];
    assert.ok(aEmpty, "Approvals tab must render filtered empty state");
    assert.match(textOf(aEmpty), /No pending approvals for the selected project\(s\)\./);

    // 4. Clear filter -> Questions tab shows ONLY the 19 non-sign_off questions (0 RFT mixed in!).
    click(getTabBtn(tree, "input"));
    tree = render();
    click(walkTree(tree, (n) => n.props?.["data-t3-pill-clear-project-filter"] === "true")[0]);
    tree = render();
    assert.equal(getHeaderTitle(tree), "Questions (19)");
    const qRows = getQuestionRows(tree);
    assert.equal(qRows.length, 19);
    assert.ok(qRows.every((r) => r.props["data-t3-pill-question-id"].startsWith("q-beta-")));

    // 5. Switch to Ready for test tab -> shows ALL 38 sign_off items (0 regular questions mixed in!).
    click(getTabBtn(tree, "ready_for_test"));
    tree = render();
    assert.equal(getHeaderTitle(tree), "Ready for test (38)");
    const allRftRows = getQuestionRows(tree);
    assert.equal(allRftRows.length, 38);
    assert.ok(allRftRows.every((r) => r.props["data-t3-pill-question-id"].startsWith("rft-")));

    // 6. Clicking already-active segment collapses the popup.
    click(getTabBtn(tree, "ready_for_test"));
    tree = render();
    assert.equal(
      walkTree(tree, (n) => Boolean(n.props?.["data-t3-pill-active-tab"])).length,
      0,
      "Clicking active tab must collapse the popup",
    );
  } finally {
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLocalStorage;
    globalThis.window = prevWindow;
  }
});

test("en-GB and th locales provide complete strings for separate tab empty states and clear filter action", () => {
  const en = getInboxFilterStrings("en-GB");
  const th = getInboxFilterStrings("th");
  for (const key of [
    "emptyReadyForTest",
    "emptyQuestionsFiltered",
    "emptyReadyForTestFiltered",
    "emptyApprovalsFiltered",
    "clearProjectFilterButton",
  ]) {
    assert.ok(en[key] && en[key].length > 0, `en-GB missing ${key}`);
    assert.ok(th[key] && th[key].length > 0, `th missing ${key}`);
    assert.notEqual(en[key], th[key], `th must be localised for ${key}`);
  }
  assert.doesNotMatch(th.emptyQuestionsFiltered, /[A-Za-z]/);
  assert.doesNotMatch(th.emptyReadyForTestFiltered, /[A-Za-z]/);
  assert.doesNotMatch(th.emptyApprovalsFiltered, /[A-Za-z]/);
  assert.doesNotMatch(th.clearProjectFilterButton, /[A-Za-z]/);
});

test("Desktop CSS includes clear-filter button styling with overflow protection", () => {
  const css = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");
  assert.match(css, /\.t3-native-bottom-pill \.t3-np-clear-filter-btn/);
  assert.match(css, /\.t3-native-bottom-pill \.ast-empty\s*\{[^}]*overflow-x:\s*clip;/s);
  assert.match(css, /\.t3-native-bottom-pill \.ast-empty\s*\{[^}]*min-width:\s*0;/s);
});
