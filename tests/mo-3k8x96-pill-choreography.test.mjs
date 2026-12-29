import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

test("mo-3k8x96: Desktop CSS defines snappy two-stage open/close choreography without clipping", () => {
  const css = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");

  // Stage 1 open: expand sideways outward from centre
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-shell\.is-opening-x\s*\{[^}]*animation:\s*ast-expand-x\s+120ms/s);
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-shell\.is-opening-x\s*>\s*\.ast-panel\s*\{[^}]*max-height:\s*0;/s);
  // Stage 2 open: expand upward from bottom center
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-shell\.is-opening-y\s*>\s*\.ast-panel\s*\{[^}]*animation:\s*ast-expand-y\s+120ms/s);
  // Stage 1 close: collapse downward first
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-shell\.is-collapsing\.is-closing-y\s*>\s*\.ast-panel\s*\{[^}]*animation:\s*ast-collapse-y\s+120ms/s);
  // Stage 2 close: collapse horizontally back into centre
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-shell\.is-collapsing\.is-closing-x\s*\{[^}]*animation:\s*ast-collapse-x\s+120ms/s);

  // Keyframes exist for all 4 stages
  for (const name of ["ast-expand-x", "ast-expand-y", "ast-collapse-y", "ast-collapse-x"]) {
    assert.match(css, new RegExp(`@keyframes\\s+${name}\\s*\\{`), `missing @keyframes ${name}`);
  }

  // Stacking isolation and horizontal clip safety
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-shell:not\(\.is-closed\)\s*\{[^}]*isolation:\s*isolate;/s);
  assert.match(css, /\.t3-native-bottom-pill\s+\.ast-tabs-wrap\s*\{[^}]*overflow-x:\s*clip;/s);

  // Reduced motion disables all two-stage animations and clip-path
  const reduced = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(reduced, /\.is-opening-x/);
  assert.match(reduced, /\.is-opening-y/);
  assert.match(reduced, /\.is-closing-y/);
  assert.match(reduced, /\.is-closing-x/);
  assert.match(reduced, /animation:\s*none;/);
  assert.match(reduced, /clip-path:\s*none;/);
});

test("mo-3k8x96: Desktop nextPillChoreographyStage enforces open (X->Y) and close (Y->X) order", async () => {
  const { nextPillChoreographyStage, PILL_STAGE_DURATION_MS } = await import(
    "../src/native-bottom-pill.mjs"
  );
  assert.ok(PILL_STAGE_DURATION_MS >= 100 && PILL_STAGE_DURATION_MS <= 150, "stage duration must be snappy (100-150ms)");

  // Open choreography: closed -> opening-x -> opening-y -> open
  assert.equal(nextPillChoreographyStage("closed", "open"), "opening-x");
  assert.equal(nextPillChoreographyStage("opening-x", "open"), "opening-y");
  assert.equal(nextPillChoreographyStage("opening-y", "open"), "open");

  // Close choreography: open -> closing-y -> closing-x -> closed
  assert.equal(nextPillChoreographyStage("open", "close"), "closing-y");
  assert.equal(nextPillChoreographyStage("closing-y", "close"), "closing-x");
  assert.equal(nextPillChoreographyStage("closing-x", "close"), "closed");

  // Mid-flight rapid toggles reverse cleanly
  assert.equal(nextPillChoreographyStage("opening-x", "close"), "closing-x");
  assert.equal(nextPillChoreographyStage("closing-y", "open"), "opening-x");
  assert.equal(nextPillChoreographyStage("closing-x", "open"), "opening-x");
});

test("mo-3k8x96: Desktop locks measured height on close so open question never jumps to max viewport height", () => {
  const css = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");
  const mjs = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");

  // ast-collapse-y must start from --ast-collapse-height instead of 72vh/100dvh
  const collapseKf = css.match(/@keyframes\s+ast-collapse-y\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(collapseKf, /max-height:\s*var\(--ast-collapse-height,/);
  assert.doesNotMatch(collapseKf, /72vh|100dvh/);

  // is-closing-y must disable competing CSS transition and lock max-height to measured height
  assert.match(
    css,
    /\.ast-shell\.is-collapsing\.is-closing-y\s*>\s*\.ast-panel\s*\{[^}]*max-height:\s*var\(--ast-collapse-height,[^}]*transition:\s*none;/s,
  );

  // JS locks measured height via --ast-collapse-height before setting closing-y
  assert.match(mjs, /lockPreCloseHeight/);
  assert.match(
    mjs,
    /setProperty\?\.\("--ast-collapse-height",\s*`\$\{(?:height|measuredHeight)\}px`\)/,
  );
  // Clears --ast-collapse-height when returning to closed / opening
  assert.match(mjs, /removeProperty\?\.\("--ast-collapse-height"\)/);
});

test("mo-3k8x96: Desktop eliminates opacity-0 flash on open", () => {
  const css = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");
  assert.match(
    css,
    /\.ast-shell\[data-pill-stage="open"\]\s*>\s*\.ast-panel\.is-fade[\s\S]*?animation:\s*none;\s*opacity:\s*1;/,
  );
});

test("mo-3k8x96: Desktop enforces Working list 208px height cap during opening-y and open", () => {
  const css = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");

  // Working list and fixed-h set --ast-expand-max-height: 208px
  assert.match(css, /\.ast-shell\.is-working-list\s*\{[^}]*--ast-expand-max-height:\s*208px;/s);
  assert.match(css, /\.ast-panel\.is-fixed-h\s*\{[^}]*--ast-expand-max-height:\s*208px;/s);

  // ast-expand-y uses --ast-expand-max-height rather than hardcoded 72vh
  const expandKf = css.match(/@keyframes\s+ast-expand-y\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(expandKf, /max-height:\s*var\(--ast-expand-max-height,/);
});

test("mo-3k8x96: Desktop thread switch resets choreography cleanly without leaving skipNextTransitionRef stale", () => {
  const mjs = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
  assert.match(mjs, /const\s+prevChatKeyForMotionRef\s*=\s*useRef\(chatKey\)/);
  assert.match(mjs, /const\s+threadChanged\s*=\s*prevChatKeyForMotionRef\.current\s*!==\s*chatKey/);
  // Thread switch effect must not arm skipNextTransitionRef = true
  const threadSwitchBlock = mjs.match(
    /if\s*\(prevChatKeyRef\.current\s*!==\s*chatKey\)\s*\{([\s\S]*?)setFeedState\(EMPTY_FEED_STATE\);/,
  )?.[1] ?? "";
  assert.match(threadSwitchBlock, /skipNextTransitionRef\.current\s*=\s*false;/);
  assert.match(threadSwitchBlock, /prevExpandedRef\.current\s*=\s*false;/);
  assert.doesNotMatch(threadSwitchBlock, /skipNextTransitionRef\.current\s*=\s*true;/);
});

// ---- Real rendered React/DOM choreography tests (mo-3k8x96) ----

function makeChoreographyReact() {
  const slots = [];
  const layoutEffects = [];
  const passiveEffects = [];
  let idx = 0;
  let layoutIdx = 0;
  let passiveIdx = 0;

  const scheduleEffect = (list, i, fn, deps) => {
    const prev = list[i];
    const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
      || deps.some((d, j) => !Object.is(d, prev.deps[j]));
    if (changed) {
      list[i] = { fn, deps, cleanup: prev?.cleanup ?? null, dirty: true };
    }
  };

  const React = {
    useState(init) {
      const i = idx++;
      if (!(i in slots)) {
        slots[i] = typeof init === "function" ? init() : init;
      }
      const setter = (next) => {
        slots[i] = typeof next === "function" ? next(slots[i]) : next;
      };
      return [slots[i], setter];
    },
    useRef(init) {
      const i = idx++;
      if (!(i in slots)) {
        slots[i] = { current: init };
      }
      return slots[i];
    },
    useCallback(fn) {
      return fn;
    },
    useMemo(fn) {
      return fn();
    },
    useLayoutEffect(fn, deps) {
      scheduleEffect(layoutEffects, layoutIdx++, fn, deps);
    },
    useEffect(fn, deps) {
      scheduleEffect(passiveEffects, passiveIdx++, fn, deps);
    },
    useSyncExternalStore(_sub, getSnap) {
      return getSnap();
    },
  };

  return {
    React,
    reset() {
      idx = 0;
      layoutIdx = 0;
      passiveIdx = 0;
    },
    flushLayout() {
      for (const e of layoutEffects) {
        if (e && e.dirty) {
          e.cleanup?.();
          e.dirty = false;
          const cleanup = e.fn();
          e.cleanup = typeof cleanup === "function" ? cleanup : null;
        }
      }
    },
    flushPassive() {
      for (const e of passiveEffects) {
        if (e && e.dirty) {
          e.cleanup?.();
          e.dirty = false;
          const cleanup = e.fn();
          e.cleanup = typeof cleanup === "function" ? cleanup : null;
        }
      }
    },
    cleanup() {
      for (const e of [...layoutEffects, ...passiveEffects]) {
        e?.cleanup?.();
      }
    },
  };
}

const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

function findNode(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findNode(child, predicate);
      if (found) return found;
    }
    return null;
  }
  if (predicate(node)) return node;
  return findNode(node.props?.children, predicate);
}

function makeMockShell(getPanelHeight) {
  const styleMap = new Map();
  let lastClassName = "";
  const panel = {
    getBoundingClientRect() {
      return { height: getPanelHeight(lastClassName, styleMap) };
    },
    get offsetHeight() {
      return getPanelHeight(lastClassName, styleMap);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const shell = {
    style: {
      setProperty(k, v) { styleMap.set(k, String(v)); },
      getPropertyValue(k) { return styleMap.get(k) ?? ""; },
      removeProperty(k) { styleMap.delete(k); },
    },
    querySelector(sel) {
      if (sel === ".ast-panel") return panel;
      return null;
    },
    querySelectorAll() { return []; },
    get className() { return lastClassName; },
    syncFromVNode(shellNode) {
      lastClassName = shellNode?.props?.className ?? "";
      if (typeof shellNode?.props?.ref === "function") {
        shellNode.props.ref(shell);
      } else if (shellNode?.props?.ref && typeof shellNode.props.ref === "object") {
        shellNode.props.ref.current = shell;
      }
    },
    getCollapseHeight() {
      return styleMap.get("--ast-collapse-height") ?? "";
    },
  };
  return shell;
}

function makeQuestion(id, index, threadKey = "hq0:thread-a") {
  return {
    id,
    title: `Question ${index}`,
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: threadKey,
    prompts: [{ id: `p-${index}`, prompt: `Choose option for ${index}`, options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }],
    created_at: "2026-12-29T12:00:00Z",
  };
}

test("mo-3k8x96: Rendered question detail (30 backing questions) locks 333px pre-close height and stays mounted until close finishes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { NativeBottomPill, PILL_STAGE_DURATION_MS } = await import("../src/native-bottom-pill.mjs");
  const { React, reset, flushLayout, flushPassive, cleanup } = makeChoreographyReact();

  const questions = Array.from({ length: 30 }, (_, i) => makeQuestion(`q-${i + 1}`, i + 1, "hq0:thread-a"));
  const shell = makeMockShell((className, styleMap) => {
    // Simulate real Firefox: once .is-collapsing applies without --ast-collapse-height,
    // measuring the panel directly returns a snapped height (52px), NOT 333px.
    if (className.includes("is-collapsing") && !styleMap.get("--ast-collapse-height")) {
      return 52;
    }
    if (className.includes("is-wide")) return 333;
    return 470;
  });

  const baseProps = {
    React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    context: {
      chatKey: "hq0:thread-a",
      threadId: "thread-a",
      environmentId: "hq0",
      scope: "thread",
      projectKey: "ThomasMcFarlane/t3-infinity",
    },
    disableLiveUpdates: true,
    initialQuestions: questions,
    initialIssues: [],
  };

  let tree = null;
  const render = (overrides = {}) => {
    reset();
    tree = NativeBottomPill({ ...baseProps, ...overrides });
    const shellNode = findNode(tree, (n) => n.props?.className?.includes?.("ast-shell"));
    if (shellNode) shell.syncFromVNode(shellNode);
    return shellNode;
  };
  const commit = (overrides = {}) => {
    const shellNode = render(overrides);
    flushLayout();
    flushPassive();
    return shellNode;
  };

  try {
    // Initial mount (closed)
    commit();
    // Open Needs you (input) tab -> list-first view with 30 questions
    const inputTab = findNode(tree, (n) => n.props?.["data-t3-pill-tab"] === "input");
    assert.ok(inputTab, "input tab must render");
    inputTab.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
    commit();
    t.mock.timers.tick(PILL_STAGE_DURATION_MS);
    commit();
    t.mock.timers.tick(PILL_STAGE_DURATION_MS);
    commit();
    assert.ok(findNode(tree, (n) => n.props?.["data-t3-pill-questions-list"] === "true"), "opening input tab must show list first");

    // Select question q-1 to open detail (333px tall)
    const q1Row = findNode(tree, (n) => n.props?.["data-t3-pill-question-row"] === "q-1");
    assert.ok(q1Row, "q-1 row must render");
    q1Row.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
    const openShell = commit();
    assert.equal(openShell.props["data-pill-stage"], "open");
    assert.ok(findNode(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true"), "question detail must be open");

    // Toggle close by clicking active input tab
    const activeInputTab = findNode(tree, (n) => n.props?.["data-t3-pill-tab"] === "input");
    activeInputTab.props.onClick?.({ stopPropagation() {}, preventDefault() {} });

    // Pre-close height MUST be locked synchronously before .is-collapsing commits
    assert.equal(shell.getCollapseHeight(), "333px", "must lock exact 333px pre-close height synchronously");

    // Commit the closing frame (layout runs, then passive runs with SAME commit's closures!)
    render();
    flushLayout();
    flushPassive();
    const closingYShell = render();
    assert.equal(closingYShell.props["data-pill-stage"], "closing-y");
    assert.equal(shell.getCollapseHeight(), "333px", "must keep 333px --ast-collapse-height during closing-y");
    assert.ok(closingYShell.props.className.includes("is-collapsing"));
    assert.ok(closingYShell.props.className.includes("is-closing-y"));
    assert.ok(
      findNode(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true"),
      "question detail MUST remain mounted during closing-y",
    );
    assert.equal(
      findNode(tree, (n) => n.props?.["data-t3-pill-questions-list"] === "true"),
      null,
      "30-question list MUST NOT replace open detail during closing-y",
    );

    // Advance to closing-x
    t.mock.timers.tick(PILL_STAGE_DURATION_MS);
    const closingXShell = commit();
    assert.equal(closingXShell.props["data-pill-stage"], "closing-x");
    assert.ok(
      findNode(tree, (n) => n.props?.["data-t3-pill-question-detail"] === "true"),
      "question detail MUST remain mounted during closing-x",
    );
    assert.equal(
      findNode(tree, (n) => n.props?.["data-t3-pill-questions-list"] === "true"),
      null,
      "30-question list MUST NOT replace open detail during closing-x",
    );

    // Advance to closed
    t.mock.timers.tick(PILL_STAGE_DURATION_MS);
    const closedShell = commit();
    assert.equal(closedShell.props["data-pill-stage"], "closed");
    assert.equal(shell.getCollapseHeight(), "", "--ast-collapse-height must clear when closed");
    assert.equal(findNode(tree, (n) => n.props?.["data-t3-pill-popover"] === "true"), null);

    // Re-open input tab -> detail was cleared after close completed, so list renders first!
    const reopenTab = findNode(tree, (n) => n.props?.["data-t3-pill-tab"] === "input");
    reopenTab.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
    commit();
    assert.ok(
      findNode(tree, (n) => n.props?.["data-t3-pill-questions-list"] === "true"),
      "reopening input tab after close completed must show list first",
    );
  } finally {
    cleanup();
  }
});

test("mo-3k8x96: Rendered Working list locks exact 208px pre-close height without snapping to 20px", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { NativeBottomPill, PILL_STAGE_DURATION_MS } = await import("../src/native-bottom-pill.mjs");
  const { React, reset, flushLayout, flushPassive, cleanup } = makeChoreographyReact();

  const shell = makeMockShell((className, styleMap) => {
    // Simulate real Firefox: once .is-collapsing applies without --ast-collapse-height,
    // measuring the panel directly returns a snapped 20px instead of 208px.
    if (className.includes("is-collapsing") && !styleMap.get("--ast-collapse-height")) {
      return 20;
    }
    return 208;
  });

  const baseProps = {
    React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    context: {
      chatKey: "hq0:thread-working",
      threadId: "thread-working",
      environmentId: "hq0",
      scope: "thread",
      projectKey: "ThomasMcFarlane/t3-infinity",
      isRunning: true,
    },
    disableLiveUpdates: true,
    initialQuestions: [],
    initialIssues: [
      {
        id: "mo-work-1",
        title: "Working task",
        status: "in_progress",
        project_key: "ThomasMcFarlane/t3-infinity",
        thread_key: "hq0:thread-working",
      },
    ],
  };

  let tree = null;
  const render = (overrides = {}) => {
    reset();
    tree = NativeBottomPill({ ...baseProps, ...overrides });
    const shellNode = findNode(tree, (n) => n.props?.className?.includes?.("ast-shell"));
    if (shellNode) shell.syncFromVNode(shellNode);
    return shellNode;
  };
  const commit = (overrides = {}) => {
    const shellNode = render(overrides);
    flushLayout();
    flushPassive();
    return shellNode;
  };

  try {
    commit();
    const ownTab = findNode(tree, (n) => n.props?.["data-t3-pill-tab"] === "own");
    assert.ok(ownTab, "own (Working) tab must render");
    ownTab.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
    commit();
    t.mock.timers.tick(PILL_STAGE_DURATION_MS);
    commit();
    t.mock.timers.tick(PILL_STAGE_DURATION_MS);
    const openShell = commit();
    assert.equal(openShell.props["data-pill-stage"], "open");
    assert.ok(openShell.props.className.includes("is-working-list"));

    // Toggle close on active Working tab
    const activeOwnTab = findNode(tree, (n) => n.props?.["data-t3-pill-tab"] === "own");
    activeOwnTab.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
    assert.equal(shell.getCollapseHeight(), "208px", "must lock exact 208px Working list height before .is-collapsing");

    render();
    flushLayout();
    flushPassive();
    const closingYShell = render();
    assert.equal(closingYShell.props["data-pill-stage"], "closing-y");
    assert.equal(shell.getCollapseHeight(), "208px", "must keep 208px --ast-collapse-height during closing-y");

    t.mock.timers.tick(PILL_STAGE_DURATION_MS);
    const closingXShell = commit();
    assert.equal(closingXShell.props["data-pill-stage"], "closing-x");

    t.mock.timers.tick(PILL_STAGE_DURATION_MS);
    const closedShell = commit();
    assert.equal(closedShell.props["data-pill-stage"], "closed");
    assert.equal(shell.getCollapseHeight(), "", "--ast-collapse-height must clear on close complete");
  } finally {
    cleanup();
  }
});

test("mo-3k8x96: Thread switch clears in-flight close animation and locked height with global pill store", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { NativeBottomPill, PILL_STAGE_DURATION_MS } = await import("../src/native-bottom-pill.mjs");
  const { React, reset, flushLayout, flushPassive, cleanup } = makeChoreographyReact();

  const shell = makeMockShell((className) => (className.includes("is-wide") ? 333 : 208));
  let tree = null;
  const commit = (chatKey, questions) => {
    reset();
    tree = NativeBottomPill({
      React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      context: {
        chatKey,
        threadId: chatKey.split(":").pop(),
        environmentId: "hq0",
        scope: "thread",
        projectKey: "ThomasMcFarlane/t3-infinity",
      },
      disableLiveUpdates: true,
      initialQuestions: questions,
      initialIssues: [],
    });
    const shellNode = findNode(tree, (n) => n.props?.className?.includes?.("ast-shell"));
    if (shellNode) shell.syncFromVNode(shellNode);
    flushLayout();
    flushPassive();
    return shellNode;
  };

  try {
    const qA = [makeQuestion("qa-1", 1, "hq0:thread-switch-a")];
    const qB = [makeQuestion("qb-1", 2, "hq0:thread-switch-b")];
    commit("hq0:thread-switch-a", qA);
    const tabA = findNode(tree, (n) => n.props?.["data-t3-pill-tab"] === "input");
    assert.ok(tabA, "input tab must render on thread A");
    tabA.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
    commit("hq0:thread-switch-a", qA);
    t.mock.timers.tick(PILL_STAGE_DURATION_MS);
    commit("hq0:thread-switch-a", qA);
    t.mock.timers.tick(PILL_STAGE_DURATION_MS);
    commit("hq0:thread-switch-a", qA);

    // Start closing on thread A
    const closeTabA = findNode(tree, (n) => n.props?.["data-t3-pill-tab"] === "input");
    closeTabA.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
    assert.equal(shell.getCollapseHeight(), "208px");
    commit("hq0:thread-switch-a", qA);

    // Switch to thread B mid-close (voiceDockActive keeps the pill shell mounted across the switch)
    const renderB = () => {
      reset();
      tree = NativeBottomPill({
        React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        voiceDockActive: true,
        context: {
          chatKey: "hq0:thread-switch-b",
          threadId: "thread-switch-b",
          environmentId: "hq0",
          scope: "thread",
          projectKey: "ThomasMcFarlane/t3-infinity",
        },
        disableLiveUpdates: true,
        initialQuestions: qB,
        initialIssues: [],
      });
      const node = findNode(tree, (n) => n.props?.className?.includes?.("ast-shell"));
      if (node) shell.syncFromVNode(node);
      return node;
    };
    renderB();
    flushLayout();
    flushPassive();
    const switched = renderB();
    assert.ok(switched, "thread B shell should remain mounted");
    assert.equal(switched.props["data-pill-stage"], "closed");
    assert.equal(shell.getCollapseHeight(), "");
    assert.equal(switched.props.className.includes("is-collapsing"), false);
  } finally {
    cleanup();
  }
});

test("mo-3k8x96: Thread switch while pill is fully open stays closed without running closing-y or .is-collapsing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { NativeBottomPill, PILL_STAGE_DURATION_MS } = await import("../src/native-bottom-pill.mjs");
  const { React, reset, flushLayout, flushPassive, cleanup } = makeChoreographyReact();

  const shell = makeMockShell((className) => (className.includes("is-wide") ? 333 : 208));
  let tree = null;
  const renderThread = (chatKey, questions, overrides = {}) => {
    reset();
    tree = NativeBottomPill({
      React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      context: {
        chatKey,
        threadId: chatKey.split(":").pop(),
        environmentId: "hq0",
        scope: "thread",
        projectKey: "ThomasMcFarlane/t3-infinity",
      },
      disableLiveUpdates: true,
      initialQuestions: questions,
      initialIssues: [],
      ...overrides,
    });
    const node = findNode(tree, (n) => n.props?.className?.includes?.("ast-shell"));
    if (node) shell.syncFromVNode(node);
    return node;
  };
  const commitThread = (chatKey, questions, overrides = {}) => {
    const node = renderThread(chatKey, questions, overrides);
    flushLayout();
    flushPassive();
    return node;
  };

  try {
    const qA = [makeQuestion("qa-open-1", 1, "hq0:thread-open-a")];
    const qB = [makeQuestion("qb-open-1", 2, "hq0:thread-open-b")];

    commitThread("hq0:thread-open-a", qA);
    const tabA = findNode(tree, (n) => n.props?.["data-t3-pill-tab"] === "input");
    assert.ok(tabA, "input tab must render on thread A");
    tabA.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
    commitThread("hq0:thread-open-a", qA);
    t.mock.timers.tick(PILL_STAGE_DURATION_MS);
    commitThread("hq0:thread-open-a", qA);
    t.mock.timers.tick(PILL_STAGE_DURATION_MS);
    const openShellA = commitThread("hq0:thread-open-a", qA);
    assert.equal(openShellA.props["data-pill-stage"], "open", "pill must be fully open before thread switch");

    // Switch to thread B while fully open (voiceDockActive keeps shell mounted across switch).
    renderThread("hq0:thread-open-b", qB, { voiceDockActive: true });
    flushLayout();
    flushPassive();

    // Subsequent render + layout/passive flush after the reset effect ran must stay closed.
    const afterReset = renderThread("hq0:thread-open-b", qB, { voiceDockActive: true });
    assert.ok(afterReset, "thread B shell should remain mounted");
    assert.equal(afterReset.props["data-pill-stage"], "closed");
    assert.equal(afterReset.props.className.includes("is-collapsing"), false);
    assert.equal(afterReset.props.className.includes("is-closing-y"), false);
    assert.equal(shell.getCollapseHeight(), "");

    flushLayout();
    flushPassive();
    const settled = renderThread("hq0:thread-open-b", qB, { voiceDockActive: true });
    assert.equal(settled.props["data-pill-stage"], "closed");
    assert.equal(settled.props.className.includes("is-collapsing"), false);
    assert.equal(settled.props.className.includes("is-closing-y"), false);
    assert.equal(shell.getCollapseHeight(), "");
    assert.equal(findNode(tree, (n) => n.props?.["data-t3-pill-popover"] === "true"), null);
  } finally {
    cleanup();
  }
});

test("mo-3k8x96: Double-toggle close during opening-x skips closing-y and never sets --ast-collapse-height", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { NativeBottomPill, PILL_STAGE_DURATION_MS } = await import("../src/native-bottom-pill.mjs");
  const { React, reset, flushLayout, flushPassive, cleanup } = makeChoreographyReact();

  const shell = makeMockShell((className) => (className.includes("is-wide") ? 333 : 208));
  const baseProps = {
    React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    context: {
      chatKey: "hq0:thread-rapid-toggle",
      threadId: "thread-rapid-toggle",
      environmentId: "hq0",
      scope: "thread",
      projectKey: "ThomasMcFarlane/t3-infinity",
    },
    disableLiveUpdates: true,
    initialQuestions: [makeQuestion("q-rapid-1", 1, "hq0:thread-rapid-toggle")],
    initialIssues: [],
  };

  let tree = null;
  const render = () => {
    reset();
    tree = NativeBottomPill(baseProps);
    const node = findNode(tree, (n) => n.props?.className?.includes?.("ast-shell"));
    if (node) shell.syncFromVNode(node);
    return node;
  };
  const commit = () => {
    const node = render();
    flushLayout();
    flushPassive();
    return node;
  };

  try {
    commit();
    const openTab = findNode(tree, (n) => n.props?.["data-t3-pill-tab"] === "input");
    assert.ok(openTab, "input tab must render");
    openTab.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
    commit();
    const openingXShell = render();
    assert.equal(openingXShell.props["data-pill-stage"], "opening-x");

    // Advance 40ms (still within opening-x before the 120ms vertical expand starts).
    t.mock.timers.tick(40);
    const closeTab = findNode(tree, (n) => n.props?.["data-t3-pill-tab"] === "input");
    closeTab.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
    assert.equal(shell.getCollapseHeight(), "", "must NOT lock --ast-collapse-height when closing during opening-x");

    render();
    flushLayout();
    flushPassive();
    const closingShell = render();
    assert.equal(closingShell.props["data-pill-stage"], "closing-x", "must skip closing-y and enter closing-x directly");
    assert.equal(closingShell.props.className.includes("is-closing-x"), true);
    assert.equal(closingShell.props.className.includes("is-closing-y"), false);
    assert.equal(shell.getCollapseHeight(), "", "--ast-collapse-height must remain unset during closing-x");

    t.mock.timers.tick(PILL_STAGE_DURATION_MS);
    const closedShell = commit();
    assert.equal(closedShell.props["data-pill-stage"], "closed");
    assert.equal(shell.getCollapseHeight(), "");
  } finally {
    cleanup();
  }
});
