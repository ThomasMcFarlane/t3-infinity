import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  RIGHT_PANELS_STORAGE_KEY,
  RightPanelSurfaceFrame,
  WIDGET_BOOTSTRAP_TIMEOUT_MS,
  WIDGET_PROTOCOL,
  buildRightPanelContextMessage,
  buildRightPanelThreadTitlesMap,
  createRightPanelSurfaceIcon,
  extractRightPanelsFromPayload,
  filterRightPanelsByScope,
  getRightPanelIconComponent,
  handleRightPanelMessage,
  isTrustedMomentoRightPanel,
  isWidgetProtocolRightPanel,
  loadRightPanelsFromGlobals,
  mergeRightPanelLists,
  openRightPanelDeepLink,
  registerRightPanelOpener,
  resolveRightPanelIconUrl,
  resolveRightPanelUrl,
  sanitizeLightboxFilename,
  sanitizeRightPanelLightboxPayload,
  validateRightPanelEntry,
} from "../src/right-panel-slot.mjs";
import {
  buildComposerResultMessage,
  claimComposerMessageEvent,
  expandWidgetUrlTemplate,
} from "../src/t3-composer-bridge.mjs";
import { HOST_THEME_CSS_VARS, buildEmbedUrl, createPinnedWidgetStore, createThemeStore, readHostThemeCssVars } from "../src/composer-widget-slot.mjs";

test("validateRightPanelEntry accepts valid descriptors and rejects unsafe inputs", () => {
  const valid = validateRightPanelEntry({
    id: "tasks",
    title: "Tasks",
    icon: "list",
    url: "https://widgets.example.com/embed/panel?scope={scope}&project={project}&thread={threadId}&theme={theme}&parentOrigin={origin}",
    scopes: ["inbox", "project", "thread", "invalid"],
  });
  assert.deepEqual(valid, {
    id: "tasks",
    title: "Tasks",
    icon: "list",
    url: "https://widgets.example.com/embed/panel?scope={scope}&project={project}&thread={threadId}&theme={theme}&parentOrigin={origin}",
    scopes: ["inbox", "project", "thread"],
  });

  assert.equal(validateRightPanelEntry({ id: "", url: "https://widgets.example.com/panel" }), null);
  assert.equal(validateRightPanelEntry({ id: "bad", url: "javascript:alert(1)" }), null);
  assert.equal(validateRightPanelEntry(null), null);
});

test("extractRightPanelsFromPayload and mergeRightPanelLists deduplicate by id", () => {
  const extracted = extractRightPanelsFromPayload({
    rightPanels: [
      { id: "a", title: "A1", url: "https://widgets.example.com/a1" },
    ],
    defaultRightPanels: [
      { id: "a", title: "A2", url: "https://widgets.example.com/a2" },
      { id: "b", title: "B", url: "https://widgets.example.com/b" },
    ],
  });
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0].title, "A2");
  assert.equal(extracted[1].id, "b");

  const merged = mergeRightPanelLists(extracted, [
    { id: "b", title: "B-override", url: "https://widgets.example.com/b2" },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(merged[1].title, "B-override");
});

test("loadRightPanelsFromGlobals merges window.__T3_INFINITY_CONFIG__ and localStorage", () => {
  const storage = new Map([
    [
      RIGHT_PANELS_STORAGE_KEY,
      JSON.stringify([
        { id: "local", title: "Local Panel", url: "https://widgets.example.com/local" },
      ]),
    ],
  ]);
  const panels = loadRightPanelsFromGlobals({
    windowImpl: {
      __T3_INFINITY_CONFIG__: {
        rightPanels: [
          { id: "global", title: "Global Panel", url: "https://widgets.example.com/global" },
        ],
      },
    },
    storageImpl: { getItem: (k) => storage.get(k) ?? null },
  });
  assert.deepEqual(panels.map((p) => p.id), ["global", "local"]);
});

test("expandWidgetUrlTemplate and resolveRightPanelUrl expand all panel placeholders", () => {
  const url = expandWidgetUrlTemplate(
    "https://widgets.example.com/embed/panel?scope={scope}&project={project}&thread={threadId}&theme={theme}&parentOrigin={origin}",
    {
      scope: "project",
      project: "org/repo",
      threadId: "thr-123",
      theme: "light",
      origin: "https://app.example.com",
    },
  );
  assert.equal(
    url,
    "https://widgets.example.com/embed/panel?scope=project&project=org%2Frepo&thread=thr-123&theme=light&parentOrigin=https%3A%2F%2Fapp.example.com",
  );

  const resolved = resolveRightPanelUrl(
    {
      id: "panel",
      title: "Panel",
      url: "https://widgets.example.com/embed/panel?scope={scope}&theme={theme}&parentOrigin={origin}",
    },
    { scope: "inbox", theme: "dark", origin: "https://app.example.com" },
  );
  assert.equal(resolved.origin, "https://widgets.example.com");
  assert.ok(resolved.url.includes("scope=inbox"));
  assert.ok(resolved.url.includes("theme=dark"));
});

test("filterRightPanelsByScope respects optional scopes array", () => {
  const panels = [
    { id: "all", title: "All", url: "https://widgets.example.com/all" },
    { id: "inbox-only", title: "Inbox", url: "https://widgets.example.com/in", scopes: ["inbox"] },
    { id: "thread-only", title: "Thread", url: "https://widgets.example.com/th", scopes: ["thread"] },
  ];
  assert.deepEqual(filterRightPanelsByScope(panels, "inbox").map((p) => p.id), ["all", "inbox-only"]);
  assert.deepEqual(filterRightPanelsByScope(panels, "thread").map((p) => p.id), ["all", "thread-only"]);
  assert.deepEqual(filterRightPanelsByScope(panels, "project").map((p) => p.id), ["all"]);
});

test("buildRightPanelContextMessage emits full t3.widget.v1 context payload", () => {
  const msg = buildRightPanelContextMessage({
    widgetId: "tasks",
    scope: "project",
    projectKey: "org/repo",
    threadId: "thr-1",
    theme: "light",
    cssVars: { "--card": "#fff" },
  });
  assert.deepEqual(msg, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_context",
    widgetId: "tasks",
    scope: "project",
    projectKey: "org/repo",
    project: "org/repo",
    threadId: "thr-1",
    theme: "light",
    expanded: true,
    cssVars: { "--card": "#fff" },
  });
});

test("handleRightPanelMessage verifies origin/source and handles ready, state, open_thread, composer_submit", async () => {
  const posted = [];
  const iframe = { contentWindow: { postMessage: (data, origin) => posted.push({ data, origin }) } };
  const ctx = buildRightPanelContextMessage({ widgetId: "tasks", scope: "thread", projectKey: "org/repo", threadId: "thr-1", theme: "dark" });

  // Wrong origin rejected
  const rejected = await handleRightPanelMessage(
    {
      origin: "https://evil.example.com",
      source: iframe.contentWindow,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_ready" },
    },
    { iframe, expectedOrigin: "https://widgets.example.com", widgetId: "tasks", getContext: () => ctx },
  );
  assert.equal(rejected, false);
  assert.equal(posted.length, 0);

  // Ready posts context
  const readyOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_ready" },
    },
    { iframe, expectedOrigin: "https://widgets.example.com", widgetId: "tasks", getContext: () => ctx },
  );
  assert.equal(readyOk, true);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].data.type, "t3:widget_context");

  // State callback invoked
  let seenState = null;
  const stateOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", title: "Tasks (3)" },
    },
    {
      iframe,
      expectedOrigin: "https://widgets.example.com",
      widgetId: "tasks",
      onState: (d) => { seenState = d; },
    },
  );
  assert.equal(stateOk, true);
  assert.equal(seenState.title, "Tasks (3)");

  // Composer submit delegates to deliverComposerMessage signature and posts t3:composer_result ack
  const submitted = [];
  const submitOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:composer_submit",
        requestId: "answer-moq-1",
        text: "Hello",
        mode: "append",
        threadId: "thr-target",
      },
    },
    {
      iframe,
      expectedOrigin: "https://widgets.example.com",
      widgetId: "tasks",
      chatKey: "hq0:thr-1",
      composerDeliver: async (payload) => {
        submitted.push(payload);
        return { ok: true, action: payload.action };
      },
    },
  );
  assert.equal(submitOk, true);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].action, "send");
  assert.equal(submitted[0].owningChatKey, "hq0:thr-1");
  assert.equal(submitted[0].data.text, "Hello");
  assert.equal(submitted[0].data.threadId, "thr-target");
  assert.deepEqual(posted.at(-1), {
    origin: "https://widgets.example.com",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:composer_result",
      requestId: "answer-moq-1",
      ok: true,
      action: "send",
    },
  });

  // t3:send_message and t3:draft_message also route and ack with protocol: t3.widget.v1
  const draftOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:draft_message",
        requestId: "draft-1",
        text: "Draft reply",
      },
    },
    {
      iframe,
      expectedOrigin: "https://widgets.example.com",
      widgetId: "tasks",
      chatKey: "hq0:thr-1",
      composerDeliver: async (payload) => ({ ok: true, action: payload.action }),
    },
  );
  assert.equal(draftOk, true);
  assert.deepEqual(posted.at(-1).data, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:composer_result",
    requestId: "draft-1",
    ok: true,
    action: "draft",
  });

  // t3:open_thread invokes handler with exact target and posts t3:open_thread_result
  const opened = [];
  const openOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:open_thread",
        requestId: "open-1",
        environmentId: "hq0",
        threadId: "thr-target",
      },
    },
    {
      iframe,
      expectedOrigin: "https://widgets.example.com",
      widgetId: "tasks",
      openThreadHandler: (target) => {
        opened.push(target);
        return { ok: true };
      },
    },
  );
  assert.equal(openOk, true);
  assert.deepEqual(opened, [{ environmentId: "hq0", threadId: "thr-target" }]);
  assert.deepEqual(posted.at(-1).data, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:open_thread_result",
    requestId: "open-1",
    ok: true,
  });

  // Fail-closed checks: missing iframe, wrong source, and missing expectedOrigin all reject.
  const otherWin = { postMessage() {} };
  const validEvent = {
    origin: "https://widgets.example.com",
    source: iframe.contentWindow,
    data: { protocol: WIDGET_PROTOCOL, type: "t3:composer_submit", requestId: "sec-1", text: "Hi" },
  };
  const postedBefore = posted.length;
  assert.equal(await handleRightPanelMessage(validEvent, { iframe: null, expectedOrigin: "https://widgets.example.com" }), false);
  assert.equal(await handleRightPanelMessage({ ...validEvent, source: otherWin }, { iframe, expectedOrigin: "https://widgets.example.com" }), false);
  assert.equal(await handleRightPanelMessage(validEvent, { iframe, expectedOrigin: null }), false);
  assert.equal(posted.length, postedBefore);

  // Bare threadId in t3:composer_submit resolves through resolveThreadId in real deliverComposerMessage.
  const resolvedCalls = [];
  const sentArgs = [];
  const realDeliveryOk = await handleRightPanelMessage(
    {
      origin: "https://widgets.example.com",
      source: iframe.contentWindow,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:composer_submit",
        requestId: "bare-thr-1",
        text: "Answer for bare thread",
        threadId: "thr-bare",
      },
    },
    {
      iframe,
      expectedOrigin: "https://widgets.example.com",
      widgetId: "tasks",
      chatKey: "hq0:thr-bare",
      resolveThreadId: (tid) => {
        resolvedCalls.push(tid);
        return `hq0:${tid}`;
      },
      composerBridge: {
        hasSeenSendId: () => false,
        send(args) {
          sentArgs.push(args);
          return { ok: true, action: "send" };
        },
        draft() { return { ok: true, action: "draft" }; },
      },
    },
  );
  assert.equal(realDeliveryOk, true);
  assert.deepEqual(resolvedCalls, ["thr-bare"]);
  assert.equal(sentArgs.length, 1);
  assert.equal(sentArgs[0].text, "Answer for bare thread");
  assert.equal(posted.at(-1).data.ok, true);
  assert.equal(posted.at(-1).data.protocol, WIDGET_PROTOCOL);
});

test("RightPanelSurfaceFrame mounts natively inside T3 right panel and skips global composer listener", async () => {
  const mod = await import("../src/right-panel-slot.mjs");
  const { RightPanelSurfaceFrame, createRightPanelSurfaceIcon } = mod;
  const { createComposerMessageListener } = await import("../src/t3-composer-bridge.mjs");

  // Floating RightPanelHost drawer/popover must be removed (mo-fwuy2f).
  assert.equal("RightPanelHost" in mod, false);

  const posted = [];
  const refs = [];
  const fakeReact = {
    useState(init) {
      const val = typeof init === "function" ? init() : init;
      return [val, () => {}];
    },
    useRef(init) {
      const ref = { current: init };
      refs.push(ref);
      return ref;
    },
    useCallback(fn) { return fn; },
    useMemo(fn) { return fn(); },
    useEffect() {},
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const jsxs = (type, props, key) => ({ type, props: props ?? {}, key });

  const tree = RightPanelSurfaceFrame({
    React: fakeReact,
    jsx,
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    visible: true,
    panels: [{ id: "momento", title: "Momento", url: "https://widgets.example.com/embed/panel?thread={threadId}" }],
    chatKey: "hq0:thr-1",
    threadId: "thr-1",
    environmentId: "hq0",
    projectKey: "Org/Repo",
    threadTitle: "Feature",
    theme: "dark",
  });

  assert.equal(tree.type, "div");
  assert.equal(tree.props.className, "t3-right-panel-surface");
  assert.equal(tree.props["data-t3-right-panel-surface"], "momento");

  const iframeNode = tree.props.children;
  assert.ok(iframeNode && iframeNode.type === "iframe", "Expected RightPanelSurfaceFrame to render an iframe");
  assert.equal(iframeNode.props["data-t3-composer-embed-origin"], "https://widgets.example.com");
  assert.equal(typeof iframeNode.props.onLoad, "function");

  // Invoking onLoad posts t3:widget_context to the iframe origin.
  refs[0].current = {
    contentWindow: {
      postMessage(data, origin) {
        posted.push({ data, origin });
      },
    },
  };
  iframeNode.props.onLoad();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].origin, "https://widgets.example.com");
  assert.equal(posted[0].data.type, "t3:widget_context");
  assert.equal(posted[0].data.widgetId, "momento");

  // Verify createRightPanelSurfaceIcon produces an accessible SVG element.
  const Icon = createRightPanelSurfaceIcon(jsxs, jsx);
  const svg = Icon({ className: "size-3 shrink-0" });
  assert.equal(svg.type, "svg");
  assert.equal(svg.props.className, "size-3 shrink-0");
  assert.equal(svg.props["aria-hidden"], true);

  // Missing panel renders loading placeholder instead of throwing.
  const missingTree = RightPanelSurfaceFrame({
    React: fakeReact,
    jsx,
    surface: { id: "custom-panel:missing", kind: "custom-panel", panelId: "missing", title: "Momento" },
    visible: true,
    panels: [],
  });
  assert.equal(missingTree.props.className, "t3-right-panel-surface t3-right-panel-empty");

  // Verify createComposerMessageListener skips protocol-tagged messages from this iframe.
  const panelWin = { postMessage() {} };
  const fakeFrame = {
    contentWindow: panelWin,
    dataset: { t3ComposerEmbedOrigin: iframeNode.props["data-t3-composer-embed-origin"] },
    getAttribute(name) {
      return name === "data-t3-composer-embed-origin" ? iframeNode.props["data-t3-composer-embed-origin"] : null;
    },
  };
  let listenerSent = 0;
  const listener = createComposerMessageListener({
    windowImpl: { location: { origin: "https://t3.example.com" } },
    documentImpl: { querySelectorAll: (sel) => (sel === "iframe" ? [fakeFrame] : []) },
    composerBridge: {
      hasSeenSendId: () => false,
      send() { listenerSent += 1; return { ok: true, action: "send" }; },
      draft() { return { ok: true, action: "draft" }; },
    },
  });
  listener.onMessage({
    origin: "https://widgets.example.com",
    source: panelWin,
    data: { protocol: WIDGET_PROTOCOL, type: "t3:composer_submit", requestId: "no-dup-1", text: "Hello" },
  });
  assert.equal(listenerSent, 0);
});

test("mo-2un1zv: composer ack hardening prevents double-handling, preserves result envelope, and appends parentOrigin", async () => {
  // 1. buildComposerResultMessage never lets result fields overwrite protocol/type/requestId/ok.
  const ack = buildComposerResultMessage({
    protocol: WIDGET_PROTOCOL,
    requestId: "answer-moq-99",
    result: {
      protocol: "wrong.proto",
      type: "t3:send_message_result",
      requestId: "wrong-id",
      ok: true,
      action: "send",
    },
  });
  assert.deepEqual(ack, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:composer_result",
    requestId: "answer-moq-99",
    ok: true,
    action: "send",
  });

  const nonBoolOk = buildComposerResultMessage({
    protocol: WIDGET_PROTOCOL,
    requestId: "answer-moq-100",
    result: { ok: "yes" },
  });
  assert.equal(nonBoolOk.ok, false);
  assert.equal(nonBoolOk.error, "Delivery failed");

  // 2. claimComposerMessageEvent guarantees a single MessageEvent is handled at most once.
  const posted = [];
  const iframe = {
    contentWindow: {
      postMessage(data, origin) {
        posted.push({ data, origin });
      },
    },
  };
  let deliveries = 0;
  const sharedEvent = {
    origin: "https://widgets.example.com",
    source: iframe.contentWindow,
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:composer_submit",
      requestId: "answer-moq-once",
      text: "Deliver once",
    },
  };
  assert.equal(claimComposerMessageEvent({}), true);
  await handleRightPanelMessage(sharedEvent, {
    iframe,
    expectedOrigin: "https://widgets.example.com",
    widgetId: "tasks",
    chatKey: "hq0:thr-1",
    composerDeliver: async () => {
      deliveries += 1;
      return { ok: true, action: "send", type: "should-not-win" };
    },
  });
  await handleRightPanelMessage(sharedEvent, {
    iframe,
    expectedOrigin: "https://widgets.example.com",
    widgetId: "tasks",
    chatKey: "hq0:thr-1",
    composerDeliver: async () => {
      deliveries += 1;
      return { ok: false, error: "duplicate_request" };
    },
  });
  assert.equal(deliveries, 1);
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].data, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:composer_result",
    requestId: "answer-moq-once",
    ok: true,
    action: "send",
  });

  // 3. resolveRightPanelUrl and buildEmbedUrl append parentOrigin without clobbering explicit values.
  const panelUrl = resolveRightPanelUrl(
    { id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel?scope={scope}" },
    { scope: "thread", origin: "http://100.69.199.83:5173" },
  );
  assert.equal(new URL(panelUrl.url).searchParams.get("parentOrigin"), "http://100.69.199.83:5173");

  const embedUrl = buildEmbedUrl("https://momento.dynacom.dev/embed/pinned-feed", {
    chatKey: "hq0:thr-1",
    threadId: "thr-1",
    parentOrigin: "http://100.69.199.83:5173",
  });
  assert.equal(new URL(embedUrl).searchParams.get("parentOrigin"), "http://100.69.199.83:5173");

  const explicitParentUrl = buildEmbedUrl("https://momento.dynacom.dev/embed/pinned-feed?parentOrigin=t3code%3A%2F%2Fapp", {
    chatKey: "hq0:thr-1",
    threadId: "thr-1",
    parentOrigin: "http://100.69.199.83:5173",
  });
  assert.equal(new URL(explicitParentUrl).searchParams.get("parentOrigin"), "t3code://app");
});

test("mo-fwuy2f: non-OK runtime config response retries cleanly, URL cache tracks URL changes, and missing panel shows unavailable after load", async () => {
  const {
    RightPanelSurfaceFrame,
    resetRightPanelsCacheForTests,
    useConfiguredRightPanels,
  } = await import("../src/right-panel-slot.mjs");

  // 1. A transient 503 must NOT cache an empty list; a subsequent mount retries and succeeds.
  resetRightPanelsCacheForTests();
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    if (fetchCount === 1) {
      return { ok: false, status: 503, json: async () => ({ rightPanels: [] }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        rightPanels: [{ id: "momento", title: "Momento", url: "https://momento.example.com/embed/panel" }],
      }),
    };
  };

  function runHookMount() {
    const states = [];
    const effects = [];
    let stateIdx = 0;
    const fakeReact = {
      useState(init) {
        const idx = stateIdx++;
        if (!(idx in states)) {
          states[idx] = typeof init === "function" ? init() : init;
        }
        return [states[idx], (v) => { states[idx] = typeof v === "function" ? v(states[idx]) : v; }];
      },
      useEffect(fn) {
        effects.push(fn);
      },
      useMemo(fn) {
        return fn();
      },
    };
    const initial = useConfiguredRightPanels({ React: fakeReact, threadTitle: "Feature" });
    for (const eff of effects) eff();
    return { states, initial };
  }

  try {
    const mount1 = runHookMount();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fetchCount, 1);
    assert.equal(mount1.states[0].length, 0);
    assert.equal(mount1.states[1], true);

    // Second mount retries against now-healthy server and receives Momento.
    const mount2 = runHookMount();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fetchCount, 2);
    assert.equal(mount2.states[0].length, 1);
    assert.equal(mount2.states[0][0].id, "momento");
    assert.equal(mount2.states[1], true);
  } finally {
    globalThis.fetch = originalFetch;
    resetRightPanelsCacheForTests();
  }

  // 2. URL cache keys by (panel.id, panel.url) so a changed origin updates iframe src.
  const sharedRefs = [];
  let refCursor = 0;
  const statefulReact = {
    useRef(init) {
      const idx = refCursor++;
      if (!sharedRefs[idx]) sharedRefs[idx] = { current: init };
      return sharedRefs[idx];
    },
    useMemo(fn) { return fn(); },
    useEffect() {},
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

  refCursor = 0;
  const treeA = RightPanelSurfaceFrame({
    React: statefulReact,
    jsx,
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    visible: true,
    panels: [{ id: "momento", title: "Momento", url: "https://old.example.com/embed/panel" }],
    panelsLoaded: true,
  });
  assert.equal(treeA.props.children.props.src, "https://old.example.com/embed/panel");
  assert.equal(treeA.props.children.props["data-t3-composer-embed-origin"], "https://old.example.com");

  refCursor = 0;
  const treeB = RightPanelSurfaceFrame({
    React: statefulReact,
    jsx,
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    visible: true,
    panels: [{ id: "momento", title: "Momento", url: "https://new.example.com/embed/panel" }],
    panelsLoaded: true,
  });
  assert.equal(treeB.props.children.props.src, "https://new.example.com/embed/panel");
  assert.equal(treeB.props.children.props["data-t3-composer-embed-origin"], "https://new.example.com");

  // 3. Missing panel shows unavailable once panelsLoaded is true instead of endless Loading...
  refCursor = 0;
  const unavailableTree = RightPanelSurfaceFrame({
    React: statefulReact,
    jsx,
    surface: { id: "custom-panel:removed", kind: "custom-panel", panelId: "removed", title: "Momento" },
    visible: true,
    panels: [],
    panelsLoaded: true,
  });
  assert.equal(unavailableTree.props.children, "Momento is unavailable");
});

test("mo-ntdih9: RightPanelSurfaceFrame, PinnedWidgetCard, theme store, and CSS enforce theme colorScheme and transparent iframe background", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const path = await import("node:path");
  const { RightPanelSurfaceFrame } = await import("../src/right-panel-slot.mjs");
  const {
    ComposerWidgetSlot,
    createThemeStore,
    detectDocumentTheme,
    injectDefaultColorSchemeMeta,
  } = await import("../src/composer-widget-slot.mjs");
  const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");

  const mockReact = {
    useRef: (init) => ({ current: init }),
    useMemo: (fn) => fn(),
    useEffect: () => {},
    useState: (init) => [typeof init === "function" ? init() : init, () => {}],
    useCallback: (fn) => fn,
    useSyncExternalStore: (_sub, getSnap) => getSnap(),
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const darkStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
  const lightStore = { subscribe: () => () => {}, getSnapshot: () => "light" };

  // Non-string theme (e.g. accidental function prop) falls back to themeStore ("dark").
  const darkTree = RightPanelSurfaceFrame({
    React: mockReact,
    jsx,
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    visible: true,
    theme: () => {},
    themeStore: darkStore,
    panels: [{ id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel" }],
    panelsLoaded: true,
  });
  assert.equal(darkTree.props.style.colorScheme, "dark");
  assert.equal(darkTree.props.children.props.style.colorScheme, "dark");
  assert.equal(darkTree.props.children.props.style.backgroundColor, "transparent");

  // Light theme store propagates "light" colorScheme and live switches cleanly.
  let activeTheme = "dark";
  const listeners = new Set();
  const mutableStore = {
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getSnapshot: () => activeTheme,
  };
  const switchedDark = RightPanelSurfaceFrame({
    React: mockReact,
    jsx,
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    visible: true,
    themeStore: mutableStore,
    panels: [{ id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel" }],
    panelsLoaded: true,
  });
  assert.equal(switchedDark.props.style.colorScheme, "dark");
  activeTheme = "light";
  const switchedLight = RightPanelSurfaceFrame({
    React: mockReact,
    jsx,
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    visible: true,
    themeStore: mutableStore,
    panels: [{ id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel" }],
    panelsLoaded: true,
  });
  assert.equal(switchedLight.props.style.colorScheme, "light");
  assert.equal(switchedLight.props.children.props.style.colorScheme, "light");
  assert.equal(switchedLight.props.children.props.style.backgroundColor, "transparent");

  // detectDocumentTheme respects root computed color-scheme for .dark-only hosts (light T3 + dark OS).
  let hasDarkClass = false;
  let rootColorScheme = "light";
  const fakeDoc = {
    documentElement: {
      getAttribute: () => null,
      classList: { contains: (cls) => cls === "dark" && hasDarkClass },
    },
  };
  const fakeWin = {
    getComputedStyle: () => ({ colorScheme: rootColorScheme, getPropertyValue: () => rootColorScheme }),
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
  };
  assert.equal(detectDocumentTheme(fakeDoc, fakeWin), "light");
  hasDarkClass = true;
  rootColorScheme = "dark";
  assert.equal(detectDocumentTheme(fakeDoc, fakeWin), "dark");

  // createThemeStore refreshes stale theme when re-attaching after a 0-subscriber gap.
  const store = createThemeStore({ documentImpl: fakeDoc, windowImpl: fakeWin });
  assert.equal(store.getSnapshot(), "dark");
  const unsub1 = store.subscribe(() => {});
  unsub1();
  // Theme changes while no subscribers are attached.
  hasDarkClass = false;
  rootColorScheme = "light";
  const unsub2 = store.subscribe(() => {});
  assert.equal(store.getSnapshot(), "light");
  unsub2();

  // injectDefaultColorSchemeMeta inserts <meta name="color-scheme" content="light dark"> cleanly.
  assert.equal(
    injectDefaultColorSchemeMeta("<!doctype html><html><head><title>x</title></head><body>hi</body></html>"),
    '<!doctype html><html><head><meta name="color-scheme" content="light dark"><title>x</title></head><body>hi</body></html>',
  );
  assert.equal(
    injectDefaultColorSchemeMeta("<!DOCTYPE html><div>hi</div>"),
    '<!DOCTYPE html><meta name="color-scheme" content="light dark"><div>hi</div>',
  );
  assert.equal(
    injectDefaultColorSchemeMeta("<div>hi</div>"),
    '<meta name="color-scheme" content="light dark"><div>hi</div>',
  );
  const existingMeta = '<meta name="color-scheme" content="dark"><div>hi</div>';
  assert.equal(injectDefaultColorSchemeMeta(existingMeta), existingMeta);

  // PinnedWidgetCard applies inline colorScheme/transparent bg and injects color-scheme meta into srcDoc.
  const pinnedSlot = ComposerWidgetSlot({
    React: mockReact,
    jsx,
    chatKey: "hq0:thr-1",
    themeStore: lightStore,
    pinnedStore: {
      subscribe: () => () => {},
      getForChat: () => [{
        widgetId: "html-1",
        kind: "html",
        title: "Card",
        html: "<!doctype html><div>Body</div>",
        height: 120,
        collapsed: false,
      }],
      toggleCollapsed: () => {},
      unpin: () => {},
    },
    runtimeConfigStore: { subscribe: () => () => {}, getSnapshot: () => [] },
  });
  const cardElement = pinnedSlot.props.children[0].props.children[0];
  const cardTree = cardElement.type(cardElement.props);
  const pinnedIframe = cardTree.props.children[1];
  assert.equal(pinnedIframe.props.style.colorScheme, "light");
  assert.equal(pinnedIframe.props.style.backgroundColor, "transparent");
  assert.match(pinnedIframe.props.srcDoc, /^<!doctype html><meta name="color-scheme" content="light dark">/i);

  // CSS sheets use color-scheme: inherit (matching .dark-only hosts) and transparent iframe backgrounds.
  const rightCss = readFileSync(path.join(srcDir, "right-panel-slot.css"), "utf8");
  assert.match(rightCss, /\.t3-right-panel-surface\s*\{[^}]*background:\s*var\(--background,\s*transparent\)/);
  assert.match(rightCss, /\.t3-right-panel-surface\s*\{[^}]*color-scheme:\s*inherit/);
  assert.match(rightCss, /\.t3-right-panel-frame\s*\{[^}]*color-scheme:\s*inherit/);
  assert.match(rightCss, /\.t3-right-panel-frame\s*\{[^}]*background:\s*transparent/);

  const composerCss = readFileSync(path.join(srcDir, "composer-widget-slot.css"), "utf8");
  assert.match(composerCss, /\.t3-composer-embed-frame\s*\{[^}]*color-scheme:\s*inherit/);
  assert.match(composerCss, /\.t3-composer-embed-frame\s*\{[^}]*background:\s*transparent/);
  assert.match(composerCss, /\.t3-composer-pinned-frame\s*\{[^}]*color-scheme:\s*inherit/);
  assert.match(composerCss, /\.t3-composer-pinned-frame\s*\{[^}]*background:\s*transparent/);
});

test("mo-qehps7: right-panel icon resolves explicit iconUrl, derives origin /favicon.svg, rejects unsafe URLs, and falls back to SVG on error", () => {
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const jsxs = (type, props) => ({ type, props: props ?? {} });

  // validateRightPanelEntry accepts safe iconUrl and rejects unsafe schemes.
  const withIconUrl = validateRightPanelEntry({
    id: "momento",
    title: "Momento",
    url: "https://momento.dynacom.dev/embed/panel",
    iconUrl: "https://momento.dynacom.dev/favicon.svg",
  });
  assert.equal(withIconUrl.iconUrl, "https://momento.dynacom.dev/favicon.svg");

  const withUnsafeIconUrl = validateRightPanelEntry({
    id: "momento",
    title: "Momento",
    url: "https://momento.dynacom.dev/embed/panel",
    iconUrl: "javascript:alert(1)",
  });
  assert.equal(withUnsafeIconUrl.iconUrl, undefined);

  // resolveRightPanelIconUrl derives <origin>/favicon.svg when iconUrl is omitted.
  assert.equal(
    resolveRightPanelIconUrl({ id: "momento", url: "https://momento.dynacom.dev/embed/panel?scope=inbox" }),
    "https://momento.dynacom.dev/favicon.svg",
  );
  // Persisted surface object resolves icon from configured panels by panelId.
  assert.equal(
    resolveRightPanelIconUrl(
      { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
      [{ id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel" }],
    ),
    "https://momento.dynacom.dev/favicon.svg",
  );

  // Component renders <img> with fallback <svg style={{display:"none"}}>, and onError swaps to SVG.
  const IconComp = getRightPanelIconComponent(jsxs, jsx, {
    id: "momento",
    title: "Momento",
    url: "https://momento.dynacom.dev/embed/panel",
  });
  assert.equal(
    getRightPanelIconComponent(jsxs, jsx, {
      id: "momento",
      title: "Momento",
      url: "https://momento.dynacom.dev/embed/panel",
    }),
    IconComp,
    "getRightPanelIconComponent must cache component identity per panel/iconUrl",
  );
  const tree = IconComp({ className: "size-3 shrink-0" });
  assert.equal(tree.type, "span");
  const [img, fallbackSvg] = tree.props.children;
  assert.equal(img.type, "img");
  assert.equal(img.props.src, "https://momento.dynacom.dev/favicon.svg");
  assert.equal(fallbackSvg.type, "svg");
  assert.deepEqual(fallbackSvg.props.style, { display: "none" });

  // Simulate image load failure -> hides img and reveals fallback svg.
  const fakeSvgNode = { style: { display: "none" } };
  const fakeImgNode = { style: { display: "" }, nextElementSibling: fakeSvgNode };
  img.props.onError({ currentTarget: fakeImgNode });
  assert.equal(fakeImgNode.style.display, "none");
  assert.equal(fakeSvgNode.style.display, "");

  // Without panel/url, createRightPanelSurfaceIcon renders the default SVG directly.
  const DefaultIcon = createRightPanelSurfaceIcon(jsxs, jsx);
  const defaultTree = DefaultIcon({ className: "size-3 shrink-0" });
  assert.equal(defaultTree.type, "svg");
});

test("mo-57zakb: HOST_THEME_CSS_VARS and readHostThemeCssVars forward --background, --popover, --muted, --secondary, and --sidebar", () => {
  for (const token of ["--background", "--popover", "--muted", "--secondary", "--sidebar", "--sidebar-border"]) {
    assert.ok(HOST_THEME_CSS_VARS.includes(token), `expected ${token} in HOST_THEME_CSS_VARS`);
  }
  const values = {
    "--background": "#000000",
    "--card": "#000000",
    "--popover": "#0a0a0a",
    "--muted": "#111111",
    "--secondary": "#141414",
    "--sidebar": "#000000",
    "--sidebar-border": "#1f1f1f",
    "--border": "#1f1f1f",
    "--foreground": "#ffffff",
    "--muted-foreground": "#a3a3a3",
  };
  const fakeDoc = { documentElement: {} };
  const fakeWin = {
    getComputedStyle: () => ({
      getPropertyValue: (name) => values[name] ?? "",
    }),
  };
  const cssVars = readHostThemeCssVars(fakeDoc, fakeWin);
  assert.equal(cssVars["--background"], "#000000");
  assert.equal(cssVars["--card"], "#000000");
  assert.equal(cssVars["--popover"], "#0a0a0a");
  assert.equal(cssVars["--muted"], "#111111");
  assert.equal(cssVars["--secondary"], "#141414");
  assert.equal(cssVars["--sidebar"], "#000000");
  assert.equal(cssVars["--sidebar-border"], "#1f1f1f");
});

test("mo-57zakb + mo-qehps7 R1 fixes: dark-to-true-black theme switch posts updated cssVars, configured icon takes precedence, long data URI preserved", () => {
  // 1. Long data URI in `icon` is not truncated when promoted to `iconUrl`
  const longDataUri = `data:image/svg+xml;base64,${"A".repeat(320)}`;
  const validated = validateRightPanelEntry({
    id: "momento",
    title: "Momento",
    url: "https://momento.dynacom.dev/embed/panel",
    icon: longDataUri,
  });
  assert.equal(validated.iconUrl, longDataUri);

  // 2. Configured panel iconUrl/url takes precedence over stale persisted tab url
  assert.equal(
    resolveRightPanelIconUrl(
      { id: "custom-panel:momento", panelId: "momento", url: "https://old.example/panel" },
      [{ id: "momento", url: "https://momento.dynacom.dev/embed/panel", iconUrl: "https://momento.dynacom.dev/brand.svg" }],
    ),
    "https://momento.dynacom.dev/brand.svg",
  );

  // 3. Switching dark (#161616) -> true-black (#000000) bumps themeStore revision and posts updated cssVars
  let activeThemeId = "default-dark";
  let activeBg = "#161616";
  let mutationCb = null;
  const fakeDoc = {
    documentElement: {
      className: "dark",
      classList: { contains: (c) => c === "dark" },
      getAttribute: (name) => (name === "data-theme-id" ? activeThemeId : name === "data-theme" ? "dark" : null),
    },
  };
  const fakeWin = {
    addEventListener() {},
    removeEventListener() {},
    MutationObserver: class {
      constructor(cb) { mutationCb = cb; }
      observe() {}
      disconnect() {}
    },
    getComputedStyle: () => ({
      colorScheme: "dark",
      getPropertyValue: (name) => (name === "--background" || name === "--card" ? activeBg : ""),
    }),
  };
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = fakeDoc;
  globalThis.window = fakeWin;
  try {
    const store = createThemeStore({ documentImpl: fakeDoc, windowImpl: fakeWin });
    let notifications = 0;
    const unsub = store.subscribe(() => { notifications += 1; });
    const rev0 = store.getRevision();
    assert.equal(store.getSnapshot(), "dark");

    const posted = [];
    const iframeWin = { closed: false, postMessage: (msg, origin) => posted.push({ msg, origin }) };
    const refs = [];
    const memos = [];
    const effects = [];
    let refIdx = 0;
    let memoIdx = 0;
    let effIdx = 0;
    const fakeReact = {
      useCallback(fn) { return fn; },
      useSyncExternalStore(_sub, getSnap) { return getSnap(); },
      useRef(init) {
        const i = refIdx++;
        if (i >= refs.length) refs.push({ current: init });
        return refs[i];
      },
      useMemo(fn, deps) {
        const i = memoIdx++;
        const prev = memos[i];
        const changed = !prev || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]));
        if (changed) memos[i] = { value: fn(), deps };
        return memos[i].value;
      },
      useEffect(fn, deps) {
        const i = effIdx++;
        const prev = effects[i];
        const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]));
        effects[i] = { fn, deps, cleanup: prev?.cleanup ?? null, dirty: changed };
      },
    };
    const jsx = (type, props, key) => ({ type, props, key });
    const render = () => {
      refIdx = 0;
      memoIdx = 0;
      effIdx = 0;
      RightPanelSurfaceFrame({
        React: fakeReact,
        jsx,
        surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento" },
        visible: true,
        chatKey: "hq0:t-1",
        threadId: "t-1",
        environmentId: "hq0",
        themeStore: store,
        panels: [{ id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel" }],
        panelsLoaded: true,
      });
      if (refs[0]) refs[0].current = { contentWindow: iframeWin };
      if (refs[1]) refs[1].current = iframeWin;
      for (const e of effects) {
        if (e.dirty) {
          e.cleanup?.();
          e.dirty = false;
          const c = e.fn();
          e.cleanup = typeof c === "function" ? c : null;
        }
      }
    };

    render();
    assert.equal(posted.length, 1);
    assert.equal(posted[0].msg.cssVars["--background"], "#161616");

    // Switch dark theme -> true-black theme (both are "dark"!).
    activeThemeId = "true-black";
    activeBg = "#000000";
    mutationCb?.();
    assert.equal(notifications, 1);
    assert.equal(store.getRevision(), rev0 + 1);
    assert.equal(store.getSnapshot(), "dark");

    render();
    assert.equal(posted.length, 2);
    assert.equal(posted[1].msg.cssVars["--background"], "#000000");
    unsub();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test("mo-d4u97z: clicked Momento links open right surface panel with ?deep_link= cold and t3:widget_navigate warm", async () => {
  const {
    RightPanelSurfaceFrame,
    buildWidgetNavigateMessage,
    handleRightPanelDocumentClick,
    matchRightPanelDeepLink,
    openRightPanelDeepLink,
    registerRightPanelOpener,
    resetRightPanelDeepLinksForTests,
  } = await import("../src/right-panel-slot.mjs");

  const panels = [
    { id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel?project={project}" },
  ];

  // Matching + security checks.
  const matched = matchRightPanelDeepLink("https://momento.dynacom.dev/p/Org%2FRepo/issues/mo-abc123?tab=1#top", panels);
  assert.ok(matched);
  assert.equal(matched.panel.id, "momento");
  assert.equal(matched.path, "/p/Org%2FRepo/issues/mo-abc123?tab=1#top");
  assert.equal(matched.origin, "https://momento.dynacom.dev");

  assert.equal(matchRightPanelDeepLink("https://momento.dynacom.dev/api/issues", panels), null);
  assert.equal(matchRightPanelDeepLink("https://momento.dynacom.dev/embed/panel", panels), null);
  assert.equal(matchRightPanelDeepLink("https://momento.dynacom.dev/login", panels), null);
  assert.equal(matchRightPanelDeepLink("https://momento.dynacom.dev.evil.test/p/Org/issues/mo-1", panels), null);
  assert.equal(matchRightPanelDeepLink("javascript:alert(1)", panels), null);

  resetRightPanelDeepLinksForTests();
  try {
    const opened = [];
    const docListeners = new Set();
    const fakeDoc = {
      addEventListener(type, fn) { if (type === "click") docListeners.add(fn); },
      removeEventListener(type, fn) { if (type === "click") docListeners.delete(fn); },
    };
    const disposeA = registerRightPanelOpener("hq0:t-1", (p) => opened.push({ pane: "A", id: p.id }), { documentImpl: fakeDoc });
    const disposeB = registerRightPanelOpener("hq0:t-2", (p) => opened.push({ pane: "B", id: p.id }), { documentImpl: fakeDoc });
    assert.equal(docListeners.size, 1);

    // Modified click (Cmd/Ctrl+click) must NOT be intercepted.
    let prevented = false;
    const makeClickEvent = ({ href, chatKey = "hq0:t-1", ctrlKey = false, inRightPanel = false } = {}) => {
      const anchor = {
        href,
        hasAttribute: () => false,
        closest(sel) {
          if (sel === "a[href]") return anchor;
          if (sel === ".t3-right-panel-surface") return inRightPanel ? {} : null;
          if (sel === "[data-t3-split-chat]") return chatKey ? { dataset: { t3SplitChat: chatKey } } : null;
          return null;
        },
      };
      return {
        button: 0,
        ctrlKey,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        defaultPrevented: false,
        target: anchor,
        preventDefault() { prevented = true; this.defaultPrevented = true; },
        stopPropagation() {},
      };
    };

    assert.equal(
      handleRightPanelDocumentClick(makeClickEvent({ href: "https://momento.dynacom.dev/questions/moq-1", ctrlKey: true }), { panels }),
      false,
    );
    assert.equal(prevented, false);

    // Click inside right panel itself must NOT be intercepted.
    assert.equal(
      handleRightPanelDocumentClick(makeClickEvent({ href: "https://momento.dynacom.dev/questions/moq-1", inRightPanel: true }), { panels }),
      false,
    );

    // Cold click in pane A opens pane A's panel and appends ?deep_link= to initial iframe src.
    assert.equal(
      handleRightPanelDocumentClick(makeClickEvent({ href: "https://momento.dynacom.dev/p/Org%2FRepo/issues/mo-cold", chatKey: "hq0:t-1" }), { panels }),
      true,
    );
    assert.equal(prevented, true);
    assert.deepEqual(opened, [{ pane: "A", id: "momento" }]);

    // Mount RightPanelSurfaceFrame for pane A and verify cold ?deep_link= src + warm t3:widget_navigate.
    const posted = [];
    const iframeWin = { closed: false, postMessage: (msg, origin) => posted.push({ msg, origin }) };
    const refs = [];
    const effects = [];
    const fakeReact = {
      useCallback: (fn) => fn,
      useMemo: (fn) => fn(),
      useRef(init) {
        const ref = { current: init };
        refs.push(ref);
        return ref;
      },
      useEffect(fn) {
        effects.push(fn);
      },
    };
    const jsx = (type, props, key) => ({ type, props, key });
    const tree = RightPanelSurfaceFrame({
      React: fakeReact,
      jsx,
      surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
      visible: true,
      chatKey: "hq0:t-1",
      threadId: "t-1",
      environmentId: "hq0",
      projectKey: "Org/Repo",
      panels,
      panelsLoaded: true,
    });
    const iframeEl = tree.props.children;
    const srcUrl = new URL(iframeEl.props.src);
    assert.equal(srcUrl.searchParams.get("deep_link"), "/p/Org%2FRepo/issues/mo-cold");

    // Run effects to register warm frame, set ref, and trigger onLoad.
    const cleanups = effects.map((fn) => fn()).filter((c) => typeof c === "function");
    iframeEl.props.ref({ contentWindow: iframeWin });
    iframeEl.props.onLoad();
    // Cold load already encoded deep_link in src, so onLoad posts context only (no duplicate navigate).
    assert.equal(posted.filter((p) => p.msg.type === "t3:widget_navigate").length, 0);

    // Warm click in pane A posts t3:widget_navigate directly to the live iframe!
    assert.equal(
      openRightPanelDeepLink({
        chatKey: "hq0:t-1",
        href: "https://momento.dynacom.dev/questions/moq-warm",
        panels,
      }),
      true,
    );
    const navMsg = posted.find((p) => p.msg.type === "t3:widget_navigate");
    assert.ok(navMsg, "Expected warm t3:widget_navigate postMessage");
    assert.equal(navMsg.origin, "https://momento.dynacom.dev");
    assert.equal(navMsg.msg.protocol, "t3.widget.v1");
    assert.equal(navMsg.msg.path, "/questions/moq-warm");
    assert.equal(navMsg.msg.url, "https://momento.dynacom.dev/questions/moq-warm");

    // Click in pane B opens pane B (not pane A).
    assert.equal(
      handleRightPanelDocumentClick(makeClickEvent({ href: "https://momento.dynacom.dev/p/Org%2FRepo", chatKey: "hq0:t-2" }), { panels }),
      true,
    );
    assert.equal(opened.at(-1).pane, "B");

    // F1/F3: Unsupported Momento routes (documents, memory files, activity items, settings, root, overview, api/auth/embed)
    // must NOT be intercepted so they open normally in the browser.
    for (const skippedHref of [
      "https://momento.dynacom.dev/",
      "https://momento.dynacom.dev/overview",
      "https://momento.dynacom.dev/settings/profile",
      "https://momento.dynacom.dev/p/Org%2FRepo/issues/mo-1/documents",
      "https://momento.dynacom.dev/p/Org%2FRepo/issues/mo-1/documents/doc-123",
      "https://momento.dynacom.dev/p/Org%2FRepo/memory/GLOBAL.md",
      "https://momento.dynacom.dev/p/Org%2FRepo/activity/mo-1",
      "https://momento.dynacom.dev/api",
      "https://momento.dynacom.dev/auth",
      "https://momento.dynacom.dev/embed",
    ]) {
      assert.equal(matchRightPanelDeepLink(skippedHref, panels), null, `Expected skip for ${skippedHref}`);
    }
    // Supported Momento routes (issues, questions, projects, known project views) match cleanly.
    for (const okHref of [
      "https://momento.dynacom.dev/issues/mo-1",
      "https://momento.dynacom.dev/questions/moq-1",
      "https://momento.dynacom.dev/p/Org%2FRepo",
      "https://momento.dynacom.dev/p/Org%2FRepo/board?issue=mo-1",
      "https://momento.dynacom.dev/p/Org%2FRepo/issues/mo-1?tab=docs#top",
      "https://momento.dynacom.dev/p/Org/Repo/questions/moq-1",
    ]) {
      assert.ok(matchRightPanelDeepLink(okHref, panels), `Expected match for ${okHref}`);
    }

    // F2: Protocol-relative //host and backslash paths are rejected everywhere.
    assert.equal(matchRightPanelDeepLink("https://momento.dynacom.dev//evil.com/issues/mo-1", panels), null);
    assert.equal(matchRightPanelDeepLink("https://momento.dynacom.dev/\\evil.com/issues/mo-1", panels), null);
    assert.equal(buildWidgetNavigateMessage({ path: "//evil.com/x" }), null);
    assert.equal(buildWidgetNavigateMessage({ path: "/\\evil.com/x" }), null);
    const unsafeDeepLinkUrl = resolveRightPanelUrl(panels[0], { deepLink: "//evil.com/x" });
    assert.equal(new URL(unsafeDeepLinkUrl.url).searchParams.get("deep_link"), null);

    // F4: If opener returns false (e.g. thread not ready), click is NOT cancelled and returns false.
    const disposeFalse = registerRightPanelOpener("hq0:t-3", () => false, { documentImpl: fakeDoc });
    const falseEv = makeClickEvent({ href: "https://momento.dynacom.dev/issues/mo-9", chatKey: "hq0:t-3" });
    assert.equal(handleRightPanelDocumentClick(falseEv, { panels }), false);
    assert.equal(falseEv.defaultPrevented, false);
    disposeFalse();

    for (const c of cleanups) c();
    disposeA();
    assert.equal(docListeners.size, 1);
    disposeB();
    assert.equal(docListeners.size, 0);
  } finally {
    resetRightPanelDeepLinksForTests();
  }
});

test("mo-9lgv8c: isChunkLoadError and RightPanelErrorBoundary isolate lazy panel failures with accurate actions and surface close", async () => {
  const { isChunkLoadError, RightPanelErrorBoundary } = await import("../src/right-panel-slot.mjs");

  assert.equal(isChunkLoadError(new Error("Failed to fetch dynamically imported module: https://t3.dynacom.dev/assets/DiffPanel-abc.js")), true);
  assert.equal(isChunkLoadError(new Error("Importing a module script failed.")), true);
  assert.equal(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'default')")), false);
  assert.equal(isChunkLoadError(new Error("Regular logic error")), false);
  assert.equal(isChunkLoadError(null), false);

  class FakeComponent {
    constructor(props) {
      this.props = props;
      this.state = null;
    }
    setState(updater) {
      const patch = typeof updater === "function" ? updater(this.state, this.props) : updater;
      this.state = { ...(this.state ?? {}), ...(patch ?? {}) };
    }
  }
  const FakeReact = { Component: FakeComponent };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const jsxs = (type, props, key) => ({ type, props: props ?? {}, key });
  const LazyPanel = function LazyPanel() {};
  const closedSurfaces = [];
  const surfaceObj = { id: "diff", kind: "diff", title: "Changes" };

  const wrapper = RightPanelErrorBoundary({
    React: FakeReact,
    jsx,
    jsxs,
    Component: LazyPanel,
    surface: surfaceObj,
    resetKey: "diff:1",
    onCloseSurface: (s) => {
      // Mimic upstream closeSurface(s) which reads s.kind immediately.
      if (!s || typeof s.kind !== "string") throw new TypeError("Cannot read properties of undefined (reading 'kind')");
      closedSurfaces.push(s);
    },
    extraProp: "ok",
  });
  const BoundaryClass = wrapper.type;
  assert.equal(typeof BoundaryClass, "function");
  assert.equal(typeof BoundaryClass.getDerivedStateFromError, "function");

  const inst = new BoundaryClass(wrapper.props);
  // Healthy render delegates to LazyPanel with forwarded props.
  const okTree = inst.render();
  assert.equal(okTree.type, LazyPanel);
  assert.equal(okTree.props.extraProp, "ok");

  // 1. Simulate lazy chunk failure caught by boundary: Retry is hidden (React permanently caches rejected lazy),
  //    showing Reload app + Close panel.
  const errState = BoundaryClass.getDerivedStateFromError(
    new Error("Failed to fetch dynamically imported module: DiffPanel-old.js"),
  );
  inst.state = { ...inst.state, ...errState };
  const chunkFallbackTree = inst.render();
  assert.equal(chunkFallbackTree.props["data-t3-right-panel-error"], "chunk");

  const chunkCard = chunkFallbackTree.props.children;
  const chunkActions = chunkCard.props.children.find((c) => c?.props?.className === "t3-right-panel-error-actions");
  assert.ok(chunkActions, "Expected error actions row");
  const chunkButtons = chunkActions.props.children.filter(Boolean);
  assert.equal(chunkButtons.length, 2, "Chunk error should show Reload app and Close panel (no ineffective Retry)");
  assert.equal(chunkButtons[0].props.children, "Reload app");
  assert.equal(chunkButtons[1].props.children, "Close panel");

  // Clicking Close invokes onCloseSurface(surface) with the exact surface object.
  chunkButtons[1].props.onClick();
  assert.equal(closedSurfaces.length, 1);
  assert.strictEqual(closedSurfaces[0], surfaceObj);

  // 2. Simulate ordinary runtime render error: Retry IS shown and clears error state.
  inst.state = { ...inst.state, error: new Error("Unexpected render state") };
  const runtimeFallbackTree = inst.render();
  assert.equal(runtimeFallbackTree.props["data-t3-right-panel-error"], "runtime");
  const runtimeActions = runtimeFallbackTree.props.children.props.children.find(
    (c) => c?.props?.className === "t3-right-panel-error-actions",
  );
  const runtimeButtons = runtimeActions.props.children.filter(Boolean);
  assert.equal(runtimeButtons.length, 3, "Runtime error should show Retry, Reload app, and Close panel");
  assert.equal(runtimeButtons[0].props.children, "Retry");
  runtimeButtons[0].props.onClick();
  assert.equal(inst.state.error, null);

  // Changing resetKey resets an active error state.
  inst.state = { ...inst.state, error: new Error("chunk failed") };
  inst.props = { ...inst.props, resetKey: "git:2" };
  inst.componentDidUpdate({ resetKey: "diff:1" });
  assert.equal(inst.state.error, null);
});

test("mo-1bru8n: right panel handles same-origin t3:pin_widget/t3:unpin_widget and echoes pinnedWidgetIds in t3:widget_context", async () => {
  const { createPinnedWidgetStore } = await import("../src/composer-widget-slot.mjs");
  const storageMap = new Map();
  const fakeStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => { storageMap.set(k, String(v)); },
    removeItem: (k) => { storageMap.delete(k); },
  };
  const pinnedStore = createPinnedWidgetStore({
    windowImpl: null,
    documentImpl: null,
    storage: fakeStorage,
  });
  const fakeWin = { postMessage() {} };
  const fakeIframe = { contentWindow: fakeWin };

  // 1. Same-origin t3:pin_widget from right panel pins momento-project-tree for chatKey.
  const pinOk = await handleRightPanelMessage(
    {
      source: fakeWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        id: "momento-project-tree",
        url: "https://momento.dynacom.dev/embed/project-tree",
        title: "Core Projects Tree",
        height: 320,
      },
    },
    {
      iframe: fakeIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore,
    },
  );
  assert.equal(pinOk, true);
  assert.deepEqual(
    pinnedStore.getForChat("hq0:inbox").map((w) => ({ id: w.widgetId, url: w.url, height: w.height })),
    [{ id: "momento-project-tree", url: "https://momento.dynacom.dev/embed/project-tree", height: 320 }],
  );
  // Isolated to hq0:inbox, not other chats.
  assert.equal(pinnedStore.getForChat("hq0:other").length, 0);

  // 2. Cross-origin URL pin from right panel is rejected.
  const crossOriginRejected = await handleRightPanelMessage(
    {
      source: fakeWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        id: "evil-widget",
        url: "https://evil.example/embed/phish",
        title: "Evil",
      },
    },
    {
      iframe: fakeIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore,
    },
  );
  assert.equal(crossOriginRejected, false);
  assert.equal(pinnedStore.getForChat("hq0:inbox").length, 1);

  // 3. Unpin without explicit id is rejected so a panel cannot wipe unrelated pinned widgets.
  const blankUnpin = await handleRightPanelMessage(
    {
      source: fakeWin,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:unpin_widget" },
    },
    {
      iframe: fakeIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore,
    },
  );
  assert.equal(blankUnpin, false);
  assert.equal(pinnedStore.getForChat("hq0:inbox").length, 1);

  // 4. buildRightPanelContextMessage includes pinnedWidgetIds.
  const ctx = buildRightPanelContextMessage({
    widgetId: "momento",
    scope: "inbox",
    projectKey: "Org/Repo",
    threadId: "inbox",
    theme: "dark",
    pinnedWidgetIds: ["momento-project-tree"],
  });
  assert.deepEqual(ctx.pinnedWidgetIds, ["momento-project-tree"]);

  // 5. Explicit id unpins cleanly.
  const unpinOk = await handleRightPanelMessage(
    {
      source: fakeWin,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:unpin_widget", id: "momento-project-tree" },
    },
    {
      iframe: fakeIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore,
    },
  );
  assert.equal(unpinOk, true);
  assert.equal(pinnedStore.getForChat("hq0:inbox").length, 0);
});

test("mo-1bru8n R1 security & stability: store listener skips embed-origin frames, right-panel blocks HTML/cross-origin-feed/foreign-unpin, null chatKey snapshot is stable", async () => {
  const storageMap = new Map();
  const storage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => { storageMap.set(k, String(v)); },
    removeItem: (k) => { storageMap.delete(k); },
  };
  const listeners = new Map();
  const fakeWindow = {
    location: { origin: "https://t3.dynacom.dev" },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      for (const fn of [...(listeners.get(evt.type) ?? [])]) fn(evt);
    },
  };
  const panelWin = { postMessage() {} };
  const panelIframe = {
    contentWindow: panelWin,
    dataset: { t3ComposerEmbedOrigin: "https://momento.dynacom.dev" },
    getAttribute(name) {
      return name === "data-t3-composer-embed-origin" ? "https://momento.dynacom.dev" : null;
    },
    closest(sel) {
      return sel === "[data-t3-split-chat]" ? { dataset: { t3SplitChat: "hq0:inbox" } } : null;
    },
  };
  const fakeDoc = {
    querySelectorAll(sel) {
      return sel === "iframe" ? [panelIframe] : [];
    },
  };

  // 1. pinnedStore.onMessage ignores real window messages from embed-origin frames (no bypass).
  const store = createPinnedWidgetStore({
    windowImpl: fakeWindow,
    documentImpl: fakeDoc,
    storage,
  });
  store.start();
  store.pin("hq0:inbox", {
    id: "other-origin-widget",
    url: "https://other.example/widget",
    title: "Other",
  });
  store.pin("hq0:inbox", {
    id: "inline-html-widget",
    html: "<div>Keep me</div>",
    title: "Inline",
  });
  fakeWindow.dispatchEvent({
    type: "message",
    source: panelWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:pin_widget",
      id: "bypass-evil",
      url: "https://evil.example/a",
    },
  });
  fakeWindow.dispatchEvent({
    type: "message",
    source: panelWin,
    origin: "https://momento.dynacom.dev",
    data: {
      protocol: WIDGET_PROTOCOL,
      type: "t3:unpin_widget",
    },
  });
  assert.deepEqual(
    store.getForChat("hq0:inbox").map((w) => w.widgetId),
    ["other-origin-widget", "inline-html-widget"],
    "pinnedStore.onMessage must ignore embed-origin frames so right-panel checks cannot be bypassed",
  );
  store.stop();

  // 2. Right-panel handler rejects HTML-only pins, cross-origin attentionFeed, and foreign-origin unpin.
  const htmlPin = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:pin_widget", id: "rp-html", html: "<div>no</div>" },
    },
    { iframe: panelIframe, expectedOrigin: "https://momento.dynacom.dev", widgetId: "momento", chatKey: "hq0:inbox", pinnedStore: store },
  );
  assert.equal(htmlPin, false, "right-panel must reject HTML-only pin payloads");

  const badFeedPin = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        id: "rp-bad-feed",
        url: "https://momento.dynacom.dev/embed/project-tree",
        attentionFeed: { id: "evil-feed", url: "https://evil.example/feed" },
      },
    },
    { iframe: panelIframe, expectedOrigin: "https://momento.dynacom.dev", widgetId: "momento", chatKey: "hq0:inbox", pinnedStore: store },
  );
  assert.equal(badFeedPin, false, "right-panel must reject cross-origin attentionFeed");

  const foreignUnpin = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:unpin_widget", id: "other-origin-widget" },
    },
    { iframe: panelIframe, expectedOrigin: "https://momento.dynacom.dev", widgetId: "momento", chatKey: "hq0:inbox", pinnedStore: store },
  );
  assert.equal(foreignUnpin, false, "right-panel must not unpin widgets from another origin");

  const htmlUnpin = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: { protocol: WIDGET_PROTOCOL, type: "t3:unpin_widget", id: "inline-html-widget" },
    },
    { iframe: panelIframe, expectedOrigin: "https://momento.dynacom.dev", widgetId: "momento", chatKey: "hq0:inbox", pinnedStore: store },
  );
  assert.equal(htmlUnpin, false, "right-panel must not unpin inline HTML widgets");

  // 2b. Right-panel pin must not overwrite a foreign URL widget, an inline HTML widget,
  // a default widget belonging to another origin, or accept string attentionFeed.
  const fakeRuntimeConfigStore = {
    getSnapshot: () => [
      { widgetId: "momento-questions", url: "https://momento.dynacom.dev/embed/pinned-feed" },
      { widgetId: "foreign-default-pill", url: "https://other.example/embed/pill" },
    ],
  };

  const overwriteForeignPin = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        id: "other-origin-widget",
        url: "https://momento.dynacom.dev/embed/project-tree",
      },
    },
    {
      iframe: panelIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore: store,
      runtimeConfigStore: fakeRuntimeConfigStore,
    },
  );
  assert.equal(overwriteForeignPin, false, "right-panel must not pin over a foreign-origin URL widget");
  assert.equal(
    store.getForChat("hq0:inbox").find((w) => w.widgetId === "other-origin-widget")?.origin,
    "https://other.example",
  );

  const overwriteHtmlPin = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        id: "inline-html-widget",
        url: "https://momento.dynacom.dev/embed/project-tree",
      },
    },
    {
      iframe: panelIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore: store,
      runtimeConfigStore: fakeRuntimeConfigStore,
    },
  );
  assert.equal(overwriteHtmlPin, false, "right-panel must not pin over an inline HTML widget");
  assert.equal(
    store.getForChat("hq0:inbox").find((w) => w.widgetId === "inline-html-widget")?.kind,
    "html",
  );

  const overwriteForeignDefault = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        id: "foreign-default-pill",
        url: "https://momento.dynacom.dev/embed/project-tree",
      },
    },
    {
      iframe: panelIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore: store,
      runtimeConfigStore: fakeRuntimeConfigStore,
    },
  );
  assert.equal(overwriteForeignDefault, false, "right-panel must not pin over a default widget from another origin");

  // Also test implicit default ID ("pinned-widget") when an HTML widget already holds it.
  store.pin("hq0:inbox", { id: "pinned-widget", html: "<div>default-id-html</div>" });
  const overwriteImplicitDefaultId = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        url: "https://momento.dynacom.dev/embed/project-tree",
      },
    },
    {
      iframe: panelIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore: store,
      runtimeConfigStore: fakeRuntimeConfigStore,
    },
  );
  assert.equal(overwriteImplicitDefaultId, false, "right-panel must check implicit pinned-widget ID ownership");

  const stringFeedPin = await handleRightPanelMessage(
    {
      source: panelWin,
      origin: "https://momento.dynacom.dev",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:pin_widget",
        id: "rp-string-feed",
        url: "https://momento.dynacom.dev/embed/project-tree",
        attentionFeed: "https://momento.dynacom.dev/embed/attention-feed",
      },
    },
    {
      iframe: panelIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      widgetId: "momento",
      chatKey: "hq0:inbox",
      pinnedStore: store,
      runtimeConfigStore: fakeRuntimeConfigStore,
    },
  );
  assert.equal(stringFeedPin, false, "right-panel must reject non-object string attentionFeed");

  // 3. RightPanelSurfaceFrame returns a referentially stable snapshot when chatKey is null.
  let pinnedSnap1 = null;
  let pinnedSnap2 = null;
  let snapCalls = 0;
  const mockReact = {
    useRef: (init) => ({ current: init }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useEffect: () => {},
    useSyncExternalStore: (_sub, getSnap) => {
      const a = getSnap();
      const b = getSnap();
      snapCalls += 1;
      if (snapCalls === 2) {
        pinnedSnap1 = a;
        pinnedSnap2 = b;
      }
      return a;
    },
  };
  RightPanelSurfaceFrame({
    React: mockReact,
    jsx: (type, props) => ({ type, props }),
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    panels: [{ id: "momento", title: "Momento", url: "https://momento.dynacom.dev/embed/panel" }],
    panelsLoaded: true,
    chatKey: null,
    pinnedStore: store,
  });
  assert.strictEqual(pinnedSnap1, pinnedSnap2, "getPinnedSnapshot must return a stable reference when chatKey is null");
});

test("mo-41xl1c: navigationMode 'direct' validates, matches safe paths, and navigates iframe directly", async () => {
  const {
    handleRightPanelDocumentClick,
    matchRightPanelDeepLink,
    openRightPanelDeepLink,
    registerRightPanelOpener,
    resetRightPanelDeepLinksForTests,
  } = await import("../src/right-panel-slot.mjs");

  const validDirect = validateRightPanelEntry({
    id: "artifacts-panel",
    title: "Artifacts",
    url: "https://artifacts.example.com/",
    navigationMode: "direct",
    scopes: ["inbox", "project", "thread"],
  });
  assert.deepEqual(validDirect, {
    id: "artifacts-panel",
    title: "Artifacts",
    url: "https://artifacts.example.com/",
    navigationMode: "direct",
    scopes: ["inbox", "project", "thread"],
  });
  assert.equal(
    validateRightPanelEntry({
      id: "bad-mode",
      title: "Bad",
      url: "https://artifacts.example.com/",
      navigationMode: "unknown",
    }),
    null,
  );

  const panels = [
    {
      id: "momento-panel",
      title: "Momento",
      url: "https://tasks.example.com/embed/panel?scope={scope}",
    },
    validDirect,
  ];

  // mo-n9qezf: direct-mode panel links are NOT intercepted into the right panel.
  assert.equal(matchRightPanelDeepLink("https://artifacts.example.com/", panels), null);
  assert.equal(matchRightPanelDeepLink("https://artifacts.example.com/reports/demo-audit/?tab=1#summary", panels), null);
  assert.equal(matchRightPanelDeepLink("https://artifacts.dynacom.dev/reports/demo-audit/", [
    { id: "artifacts-panel", title: "Artifacts", url: "https://artifacts.dynacom.dev/", navigationMode: "direct" },
  ]), null);

  // Traversal, protocol-relative, backslash, wrong origin, non-canonical traversal, credentials, and javascript: are rejected
  assert.equal(matchRightPanelDeepLink("https://artifacts.example.com/../secret", panels), null);
  assert.equal(matchRightPanelDeepLink("https://artifacts.example.com/%2e%2e/secret", panels), null);
  assert.equal(matchRightPanelDeepLink("HTTPS://artifacts.example.com/%2e%2e/secret", panels), null);
  assert.equal(matchRightPanelDeepLink("https://user:pw@artifacts.example.com/reports/a", panels), null);
  assert.equal(matchRightPanelDeepLink("https://artifacts.example.com//evil.example/x", panels), null);
  assert.equal(matchRightPanelDeepLink("https://artifacts.example.com/\\evil.example/x", panels), null);
  assert.equal(matchRightPanelDeepLink("https://artifacts.example.com.evil.test/reports/a", panels), null);
  assert.equal(matchRightPanelDeepLink("javascript:alert(1)", panels), null);

  // Widget-mode panel still rejects arbitrary paths
  assert.equal(matchRightPanelDeepLink("https://tasks.example.com/reports/demo", panels), null);
  assert.equal(matchRightPanelDeepLink("https://tasks.example.com/issues/mo-123", panels)?.panel?.id, "momento-panel");

  // resolveRightPanelUrl in direct mode does NOT append parentOrigin or deep_link,
  // and swaps to directUrl only when same-origin
  const resolvedBase = resolveRightPanelUrl(validDirect, { origin: "https://app.example.com" });
  assert.equal(resolvedBase?.url, "https://artifacts.example.com/");
  const resolvedDirect = resolveRightPanelUrl(validDirect, {
    origin: "https://app.example.com",
    directUrl: "https://artifacts.example.com/reports/demo-audit/",
  });
  assert.equal(resolvedDirect?.url, "https://artifacts.example.com/reports/demo-audit/");
  const resolvedCrossOrigin = resolveRightPanelUrl(validDirect, {
    origin: "https://app.example.com",
    directUrl: "https://evil.example.com/reports/demo-audit/",
  });
  assert.equal(resolvedCrossOrigin?.url, "https://artifacts.example.com/");

  // mo-n9qezf: clicking an artifacts/direct-mode link is NOT intercepted (defaultPrevented === false, right panel stays closed)
  resetRightPanelDeepLinksForTests();
  try {
    const openedPanels = [];
    registerRightPanelOpener("chat-1", (panel) => {
      openedPanels.push(panel.id);
      return true;
    }, { documentImpl: null });

    let prevented = false;
    let stopped = false;
    const anchor = {
      href: "https://artifacts.example.com/reports/demo-audit/",
      hasAttribute: () => false,
      closest: (sel) => {
        if (sel === "a[href]") return anchor;
        if (sel === "[data-t3-split-chat]") return { dataset: { t3SplitChat: "chat-1" } };
        return null;
      },
    };
    const clickEv = {
      defaultPrevented: false,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      target: anchor,
      preventDefault: () => { prevented = true; clickEv.defaultPrevented = true; },
      stopPropagation: () => { stopped = true; },
    };
    const handled = handleRightPanelDocumentClick(clickEv, { panels });
    assert.equal(handled, false);
    assert.equal(prevented, false);
    assert.equal(clickEv.defaultPrevented, false);
    assert.equal(stopped, false);
    assert.deepEqual(openedPanels, []);

    // Mounting RightPanelSurfaceFrame directly (e.g. opened from panel menu) still works with directUrl
    const stateSlots = [];
    const refSlots = [];
    let stateIdx = 0;
    let refIdx = 0;
    const effects = [];
    const mockReact = {
      useRef: (init) => {
        const idx = refIdx++;
        if (!(idx in refSlots)) refSlots[idx] = { current: init };
        return refSlots[idx];
      },
      useCallback: (fn) => fn,
      useMemo: (fn) => fn(),
      useState: (init) => {
        const idx = stateIdx++;
        if (!(idx in stateSlots)) stateSlots[idx] = typeof init === "function" ? init() : init;
        return [
          stateSlots[idx],
          (next) => {
            stateSlots[idx] = typeof next === "function" ? next(stateSlots[idx]) : next;
          },
        ];
      },
      useEffect: (fn) => { effects.push(fn); },
      useSyncExternalStore: (_sub, getSnap) => getSnap(),
    };
    const renderTree = () => {
      stateIdx = 0;
      refIdx = 0;
      effects.length = 0;
      return RightPanelSurfaceFrame({
        React: mockReact,
        jsx: (type, props) => ({ type, props }),
        surface: { id: "custom-panel:artifacts-panel", kind: "custom-panel", panelId: "artifacts-panel", title: "Artifacts" },
        panels,
        panelsLoaded: true,
        chatKey: "chat-1",
      });
    };

    const tree1 = renderTree();
    assert.equal(tree1.props["data-t3-right-panel-mode"], "direct");
    const iframe1 = tree1.props.children[1];
    assert.equal(iframe1.type, "iframe");
    assert.equal(iframe1.props.src, "https://artifacts.example.com/");
    // High security regression (R1): direct-mode iframe must NEVER carry data-t3-composer-embed-origin
    assert.equal(iframe1.props["data-t3-composer-embed-origin"], undefined);

    // Running effects registers the warm frame's navigate() callback
    for (const eff of effects) eff();

    // Clicking Home button stays enabled and keeps base URL
    const barChildren = tree1.props.children[0].props.children;
    const homeBtn = barChildren[0];
    assert.equal(homeBtn.props.disabled, undefined);
    homeBtn.props.onClick();
    const treeHome = renderTree();
    assert.equal(treeHome.props.children[1].props.src, "https://artifacts.example.com/");
    // Deep link open for direct-mode panel returns false (mo-n9qezf)
    assert.equal(
      openRightPanelDeepLink({
        chatKey: "chat-1",
        href: "https://artifacts.example.com/audits/second-report/",
        panels,
      }),
      false,
    );
  } finally {
    resetRightPanelDeepLinksForTests();
  }
});

test("RightPanelSurfaceFrame sets allow=\"fullscreen\" and allowFullScreen on iframe (mo-uecpqq)", () => {
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const fakeReact = {
    useState: (init) => [typeof init === "function" ? init() : init, () => {}],
    useRef: (init) => ({ current: init }),
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useEffect: () => {},
    useSyncExternalStore: (_sub, getSnap) => getSnap(),
  };
  const tree = RightPanelSurfaceFrame({
    React: fakeReact,
    jsx,
    surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
    panels: [{ id: "momento", title: "Momento", url: "https://momento.example/embed/panel", scopes: ["thread"] }],
    panelsLoaded: true,
    theme: "dark",
    context: { scope: "thread", threadId: "t-1", chatKey: "hq0:t-1" },
  });
  const findIframe = (node) => {
    if (!node || typeof node !== "object") return null;
    if (node.type === "iframe") return node;
    const ch = node.props?.children;
    if (Array.isArray(ch)) {
      for (const c of ch) {
        const found = findIframe(c);
        if (found) return found;
      }
      return null;
    }
    return findIframe(ch);
  };
  const iframe = findIframe(tree);
  assert.ok(iframe, "iframe should render");
  assert.equal(iframe.props.allow, "fullscreen");
  assert.equal(iframe.props.allowFullScreen, true);
  assert.equal(iframe.props.sandbox, "allow-scripts allow-same-origin allow-forms allow-popups");
});

test("mo-o34vkp: direct-mode sandbox escapes popups, Reload preserves deep link, and Sign in / Open arms one-shot return reload", async () => {
  const { resetRightPanelDeepLinksForTests, openRightPanelDeepLink, registerRightPanelOpener } = await import("../src/right-panel-slot.mjs");
  const validDirect = validateRightPanelEntry({
    id: "artifacts-panel",
    title: "Artifacts",
    url: "https://artifacts.example.com/reports/auth-audit/",
    navigationMode: "direct",
    scopes: ["inbox", "project", "thread"],
  });
  const panels = [validDirect];

  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const winListeners = new Map();
  const docListeners = new Map();
  const fakeWindow = {
    location: { origin: "https://t3.example.com" },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of [...(winListeners.get(type) ?? [])]) fn();
    },
  };
  const fakeDocument = {
    visibilityState: "visible",
    activeElement: null,
    _hasFocus: true,
    hasFocus() {
      return this._hasFocus;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of [...(docListeners.get(type) ?? [])]) fn();
    },
  };

  globalThis.window = fakeWindow;
  globalThis.document = fakeDocument;
  resetRightPanelDeepLinksForTests();

  try {
    registerRightPanelOpener("chat-auth", () => true, { documentImpl: null });
    // mo-n9qezf: direct-mode deep links are no longer intercepted into the right panel.
    assert.equal(
      openRightPanelDeepLink({
        chatKey: "chat-auth",
        href: "https://artifacts.example.com/reports/auth-audit/",
        panels,
      }),
      false,
    );

    const stateSlots = [];
    const refSlots = [];
    let stateIdx = 0;
    let refIdx = 0;
    const cleanups = [];
    const mockReact = {
      useRef: (init) => {
        const idx = refIdx++;
        if (!(idx in refSlots)) refSlots[idx] = { current: init };
        return refSlots[idx];
      },
      useCallback: (fn) => fn,
      useMemo: (fn) => fn(),
      useState: (init) => {
        const idx = stateIdx++;
        if (!(idx in stateSlots)) stateSlots[idx] = typeof init === "function" ? init() : init;
        return [
          stateSlots[idx],
          (next) => {
            stateSlots[idx] = typeof next === "function" ? next(stateSlots[idx]) : next;
          },
        ];
      },
      useEffect: (fn) => {
        const cleanup = fn();
        if (typeof cleanup === "function") cleanups.push(cleanup);
      },
      useSyncExternalStore: (_sub, getSnap) => getSnap(),
    };

    const render = () => {
      stateIdx = 0;
      refIdx = 0;
      cleanups.length = 0;
      return RightPanelSurfaceFrame({
        React: mockReact,
        jsx: (type, props, key) => ({ type, props: props ?? {}, key }),
        surface: { id: "custom-panel:artifacts-panel", kind: "custom-panel", panelId: "artifacts-panel", title: "Artifacts" },
        panels,
        panelsLoaded: true,
        chatKey: "chat-auth",
      });
    };

    const tree1 = render();
    const bar1 = tree1.props.children[0].props.children;
    const iframe1 = tree1.props.children[1];

    // 1. Direct-mode sandbox includes allow-popups-to-escape-sandbox
    assert.equal(
      iframe1.props.sandbox,
      "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox",
    );

    // 2. Toolbar has Home, path, Reload, and Sign in / Open
    assert.equal(bar1.length, 4);
    const reloadBtn = bar1[2];
    const openLink = bar1[3];
    assert.equal(reloadBtn.props.children, "Reload");
    assert.equal(openLink.props.children, "Sign in / Open");
    assert.equal(openLink.props.target, "_blank");
    assert.equal(openLink.props.rel, "noopener noreferrer");
    assert.equal(openLink.props.title, "Open in new tab (or sign in, then return to reload)");
    assert.equal(openLink.props["aria-label"], "Open in new tab (or sign in, then return to reload)");

    // Same-origin Reload calls contentWindow.location.reload() in place without remounting
    let sameOriginReloadCalls = 0;
    const sameOriginIframeEl = {
      contentWindow: {
        location: {
          reload() {
            sameOriginReloadCalls += 1;
          },
        },
      },
    };
    iframe1.props.ref(sameOriginIframeEl);
    iframe1.props.onLoad();
    iframe1.props.onLoad(); // simulate in-frame navigation
    const treeInFrameNav = render();
    const keyBeforeSameOriginReload = treeInFrameNav.props.children[1].props.key;
    assert.equal(treeInFrameNav.props.children[0].props.children[1].props.children, "Opened: /reports/auth-audit/");
    treeInFrameNav.props.children[0].props.children[2].props.onClick();
    assert.equal(sameOriginReloadCalls, 1);
    const treeAfterSameOriginReload = render();
    assert.equal(treeAfterSameOriginReload.props.children[1].props.key, keyBeforeSameOriginReload);
    assert.equal(treeAfterSameOriginReload.props.children[1].props.src, "https://artifacts.example.com/reports/auth-audit/");
    // In-place reload onLoad must not flip directInFrameNavigated spuriously or reset it
    treeAfterSameOriginReload.props.children[1].props.onLoad();
    assert.equal(render().props.children[0].props.children[1].props.children, "Opened: /reports/auth-audit/");

    // Cross-origin Reload (SecurityError) falls back to remounting effectiveUrl (never baseUrl)
    const crossOriginIframeEl = {
      contentWindow: {
        get location() {
          const err = new Error("Blocked a frame with origin");
          err.name = "SecurityError";
          throw err;
        },
      },
    };
    treeAfterSameOriginReload.props.children[1].props.ref(crossOriginIframeEl);
    const keyBeforeReload = treeAfterSameOriginReload.props.children[1].props.key;
    treeAfterSameOriginReload.props.children[0].props.children[2].props.onClick();
    const treeReloaded = render();
    const iframeReloaded = treeReloaded.props.children[1];
    assert.notEqual(iframeReloaded.props.key, keyBeforeReload);
    assert.equal(iframeReloaded.props.src, "https://artifacts.example.com/reports/auth-audit/");

    // 3. Clicking Sign in / Open arms a one-shot return-to-tab reload
    const keyBeforeAuth = iframeReloaded.props.key;
    treeReloaded.props.children[0].props.children[3].props.onClick();
    assert.equal(winListeners.get("blur")?.size ?? 0, 1);
    assert.equal(winListeners.get("focus")?.size ?? 0, 1);
    assert.equal(docListeners.get("visibilitychange")?.size ?? 0, 1);

    // (a) Immediate focus or timer-only delay without departure must NOT reload or disarm
    const origDateNow = Date.now;
    try {
      let fakeNow = origDateNow();
      Date.now = () => fakeNow;
      fakeWindow.dispatch("focus");
      assert.equal(render().props.children[1].props.key, keyBeforeAuth);
      fakeNow += 5000;
      fakeWindow.dispatch("focus");
      assert.equal(render().props.children[1].props.key, keyBeforeAuth);
      assert.equal(winListeners.get("focus")?.size ?? 0, 1);
    } finally {
      Date.now = origDateNow;
    }

    // (a2) Ctrl-click + iframe-to-toolbar focus move (blur while hasFocus() true or activeElement is iframe) must NOT arm/consume reload
    const flushTimers = () => new Promise((resolve) => setTimeout(resolve, 10));

    fakeDocument.activeElement = crossOriginIframeEl;
    fakeDocument._hasFocus = false;
    fakeWindow.dispatch("blur");
    await flushTimers();
    fakeDocument.activeElement = null;
    fakeDocument._hasFocus = true;
    fakeWindow.dispatch("focus");
    assert.equal(render().props.children[1].props.key, keyBeforeAuth);
    assert.equal(winListeners.get("focus")?.size ?? 0, 1);

    fakeDocument.activeElement = null;
    fakeDocument._hasFocus = true;
    fakeWindow.dispatch("blur");
    await flushTimers();
    fakeWindow.dispatch("focus");
    assert.equal(render().props.children[1].props.key, keyBeforeAuth);
    assert.equal(winListeners.get("focus")?.size ?? 0, 1);

    // (a3) Firefox transient blur: activeElement is BODY and hasFocus() is false during blur,
    // then settles onto an IFRAME (or toolbar) before returning -> must NOT arm/consume reload
    fakeDocument.activeElement = { tagName: "BODY" };
    fakeDocument._hasFocus = false;
    fakeWindow.dispatch("blur");
    fakeDocument.activeElement = { tagName: "IFRAME" };
    await flushTimers();
    fakeDocument.activeElement = { tagName: "BODY" };
    fakeDocument._hasFocus = true;
    fakeWindow.dispatch("focus");
    assert.equal(render().props.children[1].props.key, keyBeforeAuth);
    assert.equal(winListeners.get("focus")?.size ?? 0, 1);

    // (a4) Firefox transient blur where window focus fires before the deferred check runs -> cancelled cleanly
    fakeDocument.activeElement = { tagName: "BODY" };
    fakeDocument._hasFocus = false;
    fakeWindow.dispatch("blur");
    fakeDocument._hasFocus = true;
    fakeWindow.dispatch("focus");
    await flushTimers();
    assert.equal(render().props.children[1].props.key, keyBeforeAuth);
    assert.equal(winListeners.get("focus")?.size ?? 0, 1);

    // (b) Genuine top-level window blur (hasFocus() === false, activeElement !== iframe after settling) -> focus triggers ONCE and disarms
    fakeDocument.activeElement = null;
    fakeDocument._hasFocus = false;
    fakeWindow.dispatch("blur");
    await flushTimers();
    fakeDocument._hasFocus = true;
    fakeWindow.dispatch("focus");
    const treeAfterReturn = render();
    const keyAfterReturn = treeAfterReturn.props.children[1].props.key;
    assert.notEqual(keyAfterReturn, keyBeforeAuth);
    assert.equal(treeAfterReturn.props.children[1].props.src, "https://artifacts.example.com/reports/auth-audit/");
    assert.equal(winListeners.get("blur")?.size ?? 0, 0);
    assert.equal(winListeners.get("focus")?.size ?? 0, 0);
    assert.equal(docListeners.get("visibilitychange")?.size ?? 0, 0);

    // Subsequent focus events do NOT reload again
    fakeWindow.dispatch("focus");
    const treeAfterSecondFocus = render();
    assert.equal(treeAfterSecondFocus.props.children[1].props.key, keyAfterReturn);

    // (c) Re-arming and testing visibilitychange (hidden -> visible) triggers ONCE too
    treeAfterSecondFocus.props.children[0].props.children[3].props.onClick();
    fakeDocument.visibilityState = "hidden";
    fakeDocument.dispatch("visibilitychange");
    fakeDocument.visibilityState = "visible";
    fakeDocument.dispatch("visibilitychange");
    const treeAfterVis = render();
    assert.notEqual(treeAfterVis.props.children[1].props.key, keyAfterReturn);
    assert.equal(winListeners.get("blur")?.size ?? 0, 0);
    assert.equal(winListeners.get("focus")?.size ?? 0, 0);
    assert.equal(docListeners.get("visibilitychange")?.size ?? 0, 0);

    // Re-arming and unmounting cleans up listeners and pending blur timer without firing reload
    const keyBeforeUnmount = treeAfterVis.props.children[1].props.key;
    treeAfterVis.props.children[0].props.children[3].props.onClick();
    assert.equal(winListeners.get("focus")?.size ?? 0, 1);
    fakeDocument.activeElement = { tagName: "BODY" };
    fakeDocument._hasFocus = false;
    fakeWindow.dispatch("blur");
    for (const cleanup of cleanups) cleanup();
    await flushTimers();
    assert.equal(winListeners.get("blur")?.size ?? 0, 0);
    assert.equal(winListeners.get("focus")?.size ?? 0, 0);
    assert.equal(docListeners.get("visibilitychange")?.size ?? 0, 0);
    fakeDocument._hasFocus = false;
    fakeWindow.dispatch("blur");
    await flushTimers();
    fakeDocument._hasFocus = true;
    fakeWindow.dispatch("focus");
    const treeAfterUnmount = render();
    assert.equal(treeAfterUnmount.props.children[1].props.key, keyBeforeUnmount);
  } finally {
    globalThis.window = origWindow;
    globalThis.document = origDocument;
    resetRightPanelDeepLinksForTests();
  }
});

test("mo-xhe8u7: buildRightPanelContextMessage forwards sanitized threadTitles and threadTitle", () => {
  const msg = buildRightPanelContextMessage({
    widgetId: "momento",
    scope: "thread",
    projectKey: "ThomasMcFarlane/t3-infinity",
    threadId: "t-1",
    threadTitle: "Approval card labels",
    threadTitles: {
      "t-1": "Approval card labels",
      "hq0:t-2": "Parent Orchestrator",
      "__proto__": "evil",
      "same-id": "same-id",
    },
  });
  assert.equal(msg.threadTitle, "Approval card labels");
  assert.deepEqual(msg.threadTitles, {
    "t-1": "Approval card labels",
    "hq0:t-2": "Parent Orchestrator",
  });
});

test("mo-xhe8u7 R1: isTrustedMomentoRightPanel allows Momento origin and denies external/direct panels", () => {
  assert.equal(
    isTrustedMomentoRightPanel({
      id: "momento",
      url: "https://momento.dynacom.dev/embed/tasks",
    }),
    true,
  );
  assert.equal(
    isTrustedMomentoRightPanel({
      id: "momento",
      url: "https://momento.dynacom.dev/embed/tasks",
      navigationMode: "direct",
    }),
    false,
    "direct-mode panels must not receive threadTitles",
  );
  assert.equal(
    isTrustedMomentoRightPanel({
      id: "momento",
      url: "https://evil.example/embed",
    }),
    false,
    "spoofed panel id on external origin must not receive threadTitles",
  );
  assert.equal(
    isTrustedMomentoRightPanel({
      id: "grafana",
      url: "https://grafana.dynacom.dev/d/1",
    }),
    false,
  );
  assert.equal(
    isTrustedMomentoRightPanel(
      { id: "momento-dev", url: "https://momento-staging.local/embed" },
      { windowImpl: { __T3_INFINITY_CONFIG__: { momentoUrl: "https://momento-staging.local" } } },
    ),
    true,
  );
});

test("mo-xhe8u7 R1: scoped/opaque thread IDs as titles never survive under bare or scoped keys", () => {
  const mapped = buildRightPanelThreadTitlesMap([
    {
      id: "mcp:launch:11111111222222223333333344444444",
      environmentId: "hq0",
      title: "hq0:mcp:launch:11111111222222223333333344444444",
    },
    {
      id: "thread:delegated-task:abc123",
      environmentId: "hq1",
      title: "hq1:thread:delegated-task:abc123",
    },
    {
      id: "t-real",
      environmentId: "hq0",
      title: "Clickway Orchestrator",
    },
  ]);
  assert.deepEqual(mapped, {
    "hq0:t-real": "Clickway Orchestrator",
    "t-real": "Clickway Orchestrator",
  });

  const msg = buildRightPanelContextMessage({
    widgetId: "momento",
    threadTitles: {
      "mcp:launch:11111111222222223333333344444444": "hq0:mcp:launch:11111111222222223333333344444444",
      "hq0:t-opaque": "hq0:mcp:launch:abcdef0123456789abcdef0123456789",
      "t-custom": "hq0:t-custom",
      "t-ok": "Real Title",
    },
  });
  assert.deepEqual(msg.threadTitles, {
    "t-ok": "Real Title",
  });
});

test("mo-xhe8u7 R5-4: non-Momento right panel does not receive active threadTitle in widget context", () => {
  const posted = [];
  const makeReactHarness = () => {
    const slots = [];
    let cursor = 0;
    const refs = [];
    let refCursor = 0;
    const effects = [];
    const fakeIframe = {
      contentWindow: {
        postMessage(payload, origin) {
          posted.push({ payload, origin });
        },
      },
    };
    const React = {
      useState(init) {
        const idx = cursor++;
        if (!(idx in slots)) {
          slots[idx] = typeof init === "function" ? init() : init;
        }
        const setState = (next) => {
          slots[idx] = typeof next === "function" ? next(slots[idx]) : next;
        };
        return [slots[idx], setState];
      },
      useMemo(fn) { return fn(); },
      useCallback(fn) { return fn; },
      useRef(init) {
        const idx = refCursor++;
        if (!(idx in refs)) {
          refs[idx] = { current: init };
        }
        return refs[idx];
      },
      useEffect(fn) {
        effects.push(fn);
      },
      flush() {
        while (effects.length > 0) {
          const fn = effects.shift();
          fn();
        }
      },
      reset() {
        cursor = 0;
        refCursor = 0;
      },
      refs,
    };
    return { React, fakeIframe, refs };
  };

  const renderAndReadContext = (panel) => {
    posted.length = 0;
    const { React, fakeIframe, refs } = makeReactHarness();
    let capturedIframe = null;
    const jsx = (type, props) => {
      const node = { type, props: props ?? {} };
      if (type === "iframe") {
        capturedIframe = node;
      }
      return node;
    };
    const tree = RightPanelSurfaceFrame({
      React,
      jsx,
      surface: { id: `custom-panel:${panel.id}`, kind: "custom-panel", panelId: panel.id, title: panel.title },
      visible: true,
      panels: [panel],
      chatKey: "hq0:t-secret",
      threadId: "t-secret",
      environmentId: "hq0",
      threadTitle: "Private Secret Thread Title",
      threadTitles: { "hq0:t-secret": "Private Secret Thread Title" },
      projectKey: "ThomasMcFarlane/t3-infinity",
      theme: "dark",
    });
    const iframeNode = capturedIframe ?? (tree?.props?.children?.type === "iframe" ? tree.props.children : null);
    assert.ok(iframeNode && typeof iframeNode.props?.onLoad === "function", `expected iframe onLoad for panel ${panel.id}`);
    refs[0].current = fakeIframe;
    iframeNode.props.onLoad();
    React.flush();
    const ctxMsg = posted.find((m) => m.payload?.type === "t3:widget_context");
    assert.ok(ctxMsg, `expected t3:widget_context postMessage for panel ${panel.id}`);
    return ctxMsg.payload;
  };

  const externalPayload = renderAndReadContext({
    id: "grafana",
    title: "Grafana",
    url: "https://grafana.dynacom.dev/d/1",
  });
  assert.equal("threadTitle" in externalPayload, false, "non-Momento panel must not receive threadTitle");
  assert.equal("threadTitles" in externalPayload, false, "non-Momento panel must not receive threadTitles");

  const momentoPayload = renderAndReadContext({
    id: "momento",
    title: "Momento",
    url: "https://momento.dynacom.dev/embed/tasks",
  });
  assert.equal(momentoPayload.threadTitle, "Private Secret Thread Title", "trusted Momento panel must still receive threadTitle");
  assert.deepEqual(momentoPayload.threadTitles, {
    "hq0:t-secret": "Private Secret Thread Title",
    "t-secret": "Private Secret Thread Title",
  });
});

test("mo-ra0rim: openRightPanelDeepLink seeds pending deep link before synchronous opener and RightPanelSurfaceFrame shields frame-0 unavailable flash", async () => {
  const {
    openRightPanelDeepLink,
    registerRightPanelOpener,
    resetRightPanelDeepLinksForTests,
  } = await import("../src/right-panel-slot.mjs");
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const darkStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
  const momentPanel = {
    id: "momento",
    title: "Momento",
    url: "https://momento.example.com/embed/panel?scope={scope}&theme={theme}&parentOrigin={origin}",
  };

  resetRightPanelDeepLinksForTests();
  const origWindow = globalThis.window;
  const winListeners = new Map();
  const fakeWindow = {
    location: { origin: "https://t3.example.com" },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchMessage(event) {
      for (const fn of [...(winListeners.get("message") ?? [])]) fn(event);
    },
  };
  globalThis.window = fakeWindow;

  try {
    // 1. Synchronous opener mounting RightPanelSurfaceFrame sees ?deep_link=... on frame 0
    const slots = [];
    const effects = [];
    let idx = 0;
    const statefulReact = {
      useState(init) {
        const i = idx++;
        if (!(i in slots)) slots[i] = typeof init === "function" ? init() : init;
        return [slots[i], (next) => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
      },
      useRef(init) {
        const i = idx++;
        if (!(i in slots)) slots[i] = { current: init };
        return slots[i];
      },
      useMemo(fn) { return fn(); },
      useCallback(fn) { return fn; },
      useSyncExternalStore(_sub, getSnap) { return getSnap(); },
      useEffect(fn, deps) {
        const i = idx++;
        const prev = effects[i];
        const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]));
        if (changed) {
          if (prev?.cleanup) prev.cleanup();
          const cleanup = fn();
          effects[i] = { deps, cleanup: typeof cleanup === "function" ? cleanup : null };
        }
      },
    };
    const renderFrame = (overrides = {}) => {
      idx = 0;
      return RightPanelSurfaceFrame({
        React: statefulReact,
        jsx,
        surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento", url: momentPanel.url },
        visible: true,
        chatKey: "hq0:t-rp",
        themeStore: darkStore,
        panels: [momentPanel],
        panelsLoaded: true,
        ...overrides,
      });
    };

    let syncMountTree = null;
    const disposeOpener = registerRightPanelOpener("hq0:t-rp", () => {
      // Simulate synchronous React mount during opener callback
      syncMountTree = renderFrame();
      return true;
    }, { documentImpl: null });

    const opened = openRightPanelDeepLink({
      href: "https://momento.example.com/questions/moq-9anlj4ty",
      chatKey: "hq0:t-rp",
      panels: [momentPanel],
    });
    assert.equal(opened, true);
    assert.ok(syncMountTree, "synchronous opener must have rendered frame");
    assert.equal(syncMountTree.props.className, "t3-right-panel-surface");
    assert.equal(syncMountTree.props["data-t3-right-panel-loading"], "true", "cold mount must enable loading shield");
    assert.match(syncMountTree.props.children.props.className, /\bis-loading\b/, "iframe starts hidden under loading shield");
    assert.match(
      syncMountTree.props.children.props.src,
      /deep_link=%2Fquestions%2Fmoq-9anlj4ty/,
      "synchronous frame-0 mount must already include deep_link query param",
    );

    // Attach fake iframe ref and fire onLoad so warm navigation & postMessage work
    const posted = [];
    const fakeIframeWin = { postMessage(msg, target) { posted.push({ msg, target }); } };
    syncMountTree.props.children.props.ref({ contentWindow: fakeIframeWin });
    syncMountTree.props.children.props.onLoad();

    // t3:widget_state from the iframe clears the loading shield immediately
    fakeWindow.dispatchMessage({
      origin: "https://momento.example.com",
      source: fakeIframeWin,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", widgetId: "momento", visible: true },
    });
    const settledTree = renderFrame();
    assert.equal(settledTree.props["data-t3-right-panel-loading"], undefined, "t3:widget_state must reveal iframe");
    assert.equal(settledTree.props.children.props.className, "t3-right-panel-frame");

    // Warm navigation re-engages loading shield and posts t3:widget_navigate
    const warmOpened = openRightPanelDeepLink({
      href: "https://momento.example.com/questions/moq-second",
      chatKey: "hq0:t-rp",
      panels: [momentPanel],
    });
    assert.equal(warmOpened, true);
    assert.ok(posted.some((p) => p.msg?.type === "t3:widget_navigate" && p.msg?.path === "/questions/moq-second"));
    const warmLoadingTree = renderFrame();
    assert.equal(warmLoadingTree.props["data-t3-right-panel-loading"], "true", "warm navigate must shield frame-0 flash");

    // t3:widget_state clears warm loading shield cleanly
    fakeWindow.dispatchMessage({
      origin: "https://momento.example.com",
      source: fakeIframeWin,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", widgetId: "momento", visible: true },
    });
    const warmSettledTree = renderFrame();
    assert.equal(warmSettledTree.props["data-t3-right-panel-loading"], undefined);

    disposeOpener();
    for (const e of effects) e?.cleanup?.();

    // 2. Fallback to surface.url when panelList does not yet include panelId -> never flashes unavailable
    const statelessReact = {
      useRef: (init) => ({ current: init }),
      useMemo: (fn) => fn(),
      useEffect: () => {},
      useState: (init) => [typeof init === "function" ? init() : init, () => {}],
      useCallback: (fn) => fn,
      useSyncExternalStore: (_sub, getSnap) => getSnap(),
    };
    const fallbackUrlTree = RightPanelSurfaceFrame({
      React: statelessReact,
      jsx,
      surface: {
        id: "custom-panel:momento",
        kind: "custom-panel",
        panelId: "momento",
        title: "Momento",
        url: "https://momento.example.com/embed/panel",
      },
      visible: true,
      chatKey: "hq0:t-fb",
      themeStore: darkStore,
      panels: [],
      panelsLoaded: true,
    });
    const fallbackChildren = Array.isArray(fallbackUrlTree.props.children)
      ? fallbackUrlTree.props.children
      : [fallbackUrlTree.props.children];
    const fallbackIframe = fallbackChildren.find((child) => child?.type === "iframe");
    assert.ok(fallbackIframe, "valid surface.url must render iframe even when panels list lacks panelId");
    assert.equal(fallbackIframe.props["data-t3-composer-embed-origin"], undefined, "unconfigured fallback surface must stay in direct mode without embed origin");

    // 3. While !panelsLoaded and no title/url, renders "Loading panel…" (never "Panel unavailable")
    const loadingNoTitleTree = RightPanelSurfaceFrame({
      React: statelessReact,
      jsx,
      surface: { id: "custom-panel:unknown", kind: "custom-panel", panelId: "unknown" },
      visible: true,
      chatKey: "hq0:t-load",
      themeStore: darkStore,
      panels: [],
      panelsLoaded: false,
    });
    assert.equal(loadingNoTitleTree.props.children, "Loading panel…");

    // 4. Opener returning false cleans up pending deep link cleanly
    const disposeReject = registerRightPanelOpener("hq0:t-reject", () => false, { documentImpl: null });
    assert.equal(
      openRightPanelDeepLink({
        href: "https://momento.example.com/questions/moq-rejected",
        chatKey: "hq0:t-reject",
        panels: [momentPanel],
      }),
      false,
    );
    disposeReject();
  } finally {
    globalThis.window = origWindow;
    resetRightPanelDeepLinksForTests();
  }
});

test("isWidgetProtocolRightPanel distinguishes widget-protocol panels from external/direct URLs", () => {
  assert.equal(isWidgetProtocolRightPanel({ id: "momento", url: "https://momento.dynacom.dev/embed/panel" }), true);
  assert.equal(isWidgetProtocolRightPanel({ id: "momento-questions", url: "https://example.com/custom" }), true);
  assert.equal(isWidgetProtocolRightPanel({ id: "tasks", url: "http://127.0.0.1:8787/embed/panel" }), true);
  assert.equal(isWidgetProtocolRightPanel({ id: "board", url: "https://momento.example.com/board" }), true);
  assert.equal(
    isWidgetProtocolRightPanel({ id: "custom-widget", url: "https://widgets.example.com/embed/panel", widgetProtocol: true }),
    true,
  );
  assert.equal(
    isWidgetProtocolRightPanel({ id: "slides", url: "https://reports.example/embed/slides" }),
    false,
  );
  assert.equal(
    isWidgetProtocolRightPanel({ id: "tasks", url: "https://widgets.example.com/embed/panel" }),
    false,
  );
  assert.equal(
    isWidgetProtocolRightPanel({ id: "momento", url: "https://momento.dynacom.dev/embed/panel", navigationMode: "direct" }),
    false,
  );
  assert.equal(
    isWidgetProtocolRightPanel({ id: "artifacts", url: "https://artifacts.dynacom.dev/", navigationMode: "direct" }),
    false,
  );
  assert.equal(
    isWidgetProtocolRightPanel({ id: "artifacts", url: "https://artifacts.dynacom.dev/reports/demo.html" }),
    false,
  );
  assert.equal(
    isWidgetProtocolRightPanel({ id: "docs", url: "https://docs.example.com/guide" }),
    false,
  );
});

function createFakeTimerScheduler() {
  let now = 0;
  let nextId = 1;
  const tasks = new Map();
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  return {
    install() {
      globalThis.setTimeout = (fn, delay = 0) => {
        const id = nextId++;
        tasks.set(id, { id, fn, at: now + Math.max(0, Number(delay) || 0) });
        return id;
      };
      globalThis.clearTimeout = (id) => {
        tasks.delete(id);
      };
    },
    restore() {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
      tasks.clear();
    },
    advanceBy(ms) {
      const target = now + ms;
      while (true) {
        let earliest = null;
        for (const task of tasks.values()) {
          if (task.at <= target && (!earliest || task.at < earliest.at || (task.at === earliest.at && task.id < earliest.id))) {
            earliest = task;
          }
        }
        if (!earliest) break;
        tasks.delete(earliest.id);
        now = earliest.at;
        earliest.fn();
      }
      now = target;
    },
  };
}

function createStatefulFrameHarness(panel, { chatKey = "hq0:t-r1" } = {}) {
  const listeners = new Set();
  const fakeWindow = {
    location: { origin: "https://app.example.com" },
    addEventListener(type, fn) { if (type === "message") listeners.add(fn); },
    removeEventListener(type, fn) { if (type === "message") listeners.delete(fn); },
    dispatchMessage(evt) { for (const fn of [...listeners]) fn(evt); },
  };
  const jsx = (type, props) => ({ type, props });
  const darkStore = createThemeStore("dark");
  const states = [];
  const refs = [];
  const callbacks = [];
  const effects = [];
  let stateIdx = 0;
  let refIdx = 0;
  let callbackIdx = 0;
  let effectIdx = 0;
  const React = {
    useState(init) {
      const i = stateIdx++;
      if (!(i in states)) states[i] = typeof init === "function" ? init() : init;
      return [states[i], (next) => { states[i] = typeof next === "function" ? next(states[i]) : next; }];
    },
    useRef(init) {
      const i = refIdx++;
      if (!(i in refs)) refs[i] = { current: init };
      return refs[i];
    },
    useMemo(fn) { return fn(); },
    useCallback(fn, deps) {
      const i = callbackIdx++;
      const prev = callbacks[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) {
        callbacks[i] = { fn, deps };
      }
      return callbacks[i].fn;
    },
    useSyncExternalStore(_sub, getSnap) { return getSnap(); },
    useEffect(fn, deps) {
      const i = effectIdx++;
      const prev = effects[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) {
        if (prev?.cleanup) prev.cleanup();
        const cleanup = fn();
        effects[i] = { deps, cleanup: typeof cleanup === "function" ? cleanup : null };
      }
    },
  };
  const render = () => {
    stateIdx = 0;
    refIdx = 0;
    callbackIdx = 0;
    effectIdx = 0;
    return RightPanelSurfaceFrame({
      React,
      jsx,
      surface: {
        id: `custom-panel:${panel.id}`,
        kind: "custom-panel",
        panelId: panel.id,
        title: panel.title,
        url: panel.url,
        navigationMode: panel.navigationMode,
      },
      visible: true,
      chatKey,
      themeStore: darkStore,
      panels: [panel],
      panelsLoaded: true,
    });
  };
  const cleanup = () => {
    for (const e of effects) e?.cleanup?.();
  };
  return { fakeWindow, render, cleanup };
}

test("mo-ra0rim R1-1: Momento panel stays masked through 2.5s+ delayed boot until widget message arrives", () => {
  const timers = createFakeTimerScheduler();
  const origWindow = globalThis.window;
  const momentPanel = {
    id: "momento",
    title: "Momento",
    url: "https://momento.example.com/embed/panel",
  };
  const harness = createStatefulFrameHarness(momentPanel);
  try {
    globalThis.window = harness.fakeWindow;
    timers.install();

    const tree0 = harness.render();
    assert.equal(tree0.props["data-t3-right-panel-loading"], "true", "cold mount must stay masked");
    assert.match(tree0.props.children.props.className, /\bis-loading\b/);

    const fakeIframeWin = { postMessage() {} };
    tree0.props.children.props.ref({ contentWindow: fakeIframeWin });
    tree0.props.children.props.onLoad();

    // Advance past legacy 350ms onLoad reveal, legacy 1500ms hard timer, and 2500ms slow JS boot.
    timers.advanceBy(350);
    let tree = harness.render();
    assert.equal(tree.props["data-t3-right-panel-loading"], "true", "must not reveal 350ms after onLoad");
    assert.match(tree.props.children.props.className, /\bis-loading\b/);

    timers.advanceBy(1150);
    tree = harness.render();
    assert.equal(tree.props["data-t3-right-panel-loading"], "true", "must not reveal at 1.5s");
    assert.match(tree.props.children.props.className, /\bis-loading\b/);

    timers.advanceBy(1000);
    tree = harness.render();
    assert.equal(tree.props["data-t3-right-panel-loading"], "true", "must stay masked at 2.5s slow boot");
    assert.equal(tree.props["data-t3-right-panel-timeout"], undefined, "must not show timeout fallback yet at 2.5s");
    assert.match(tree.props.children.props.className, /\bis-loading\b/);

    // Once t3:widget_state arrives, reveal immediately.
    harness.fakeWindow.dispatchMessage({
      origin: "https://momento.example.com",
      source: fakeIframeWin,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", widgetId: "momento", visible: true },
    });
    tree = harness.render();
    assert.equal(tree.props["data-t3-right-panel-loading"], undefined, "t3:widget_state must reveal immediately");
    assert.equal(tree.props.children.props.className, "t3-right-panel-frame");

    harness.cleanup();
  } finally {
    timers.restore();
    globalThis.window = origWindow;
  }
});

test("mo-ra0rim R1-1: Momento panel reveals on t3:widget_ready settle window and on t3:widget_error", () => {
  const timers = createFakeTimerScheduler();
  const origWindow = globalThis.window;
  const momentPanel = {
    id: "momento",
    title: "Momento",
    url: "https://momento.example.com/embed/panel",
  };

  // Case A: t3:widget_ready after 2.6s reveals after 120ms settle window
  const readyHarness = createStatefulFrameHarness(momentPanel, { chatKey: "hq0:t-r1-ready" });
  try {
    globalThis.window = readyHarness.fakeWindow;
    timers.install();
    const t0 = readyHarness.render();
    const winA = { postMessage() {} };
    t0.props.children.props.ref({ contentWindow: winA });
    t0.props.children.props.onLoad();

    timers.advanceBy(2600);
    assert.equal(readyHarness.render().props["data-t3-right-panel-loading"], "true");

    readyHarness.fakeWindow.dispatchMessage({
      origin: "https://momento.example.com",
      source: winA,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_ready" },
    });
    assert.equal(readyHarness.render().props["data-t3-right-panel-loading"], "true", "settle window keeps mask briefly");
    timers.advanceBy(120);
    const revealed = readyHarness.render();
    assert.equal(revealed.props["data-t3-right-panel-loading"], undefined);
    assert.equal(revealed.props.children.props.className, "t3-right-panel-frame");
    readyHarness.cleanup();
  } finally {
    timers.restore();
    globalThis.window = origWindow;
  }

  // Case B: explicit t3:widget_error clears mask immediately
  const errorHarness = createStatefulFrameHarness(momentPanel, { chatKey: "hq0:t-r1-err" });
  try {
    globalThis.window = errorHarness.fakeWindow;
    timers.install();
    const t0 = errorHarness.render();
    const winB = { postMessage() {} };
    t0.props.children.props.ref({ contentWindow: winB });
    t0.props.children.props.onLoad();

    timers.advanceBy(2200);
    assert.equal(errorHarness.render().props["data-t3-right-panel-loading"], "true");

    errorHarness.fakeWindow.dispatchMessage({
      origin: "https://momento.example.com",
      source: winB,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_error", message: "boom" },
    });
    const revealedErr = errorHarness.render();
    assert.equal(revealedErr.props["data-t3-right-panel-loading"], undefined);
    assert.equal(revealedErr.props["data-t3-right-panel-timeout"], undefined);
    assert.equal(revealedErr.props.children.props.className, "t3-right-panel-frame");
    errorHarness.cleanup();
  } finally {
    timers.restore();
    globalThis.window = origWindow;
  }
});

test("mo-ra0rim R1-1: external/Artifacts iframe still reveals cleanly on onLoad without widget messages", () => {
  const timers = createFakeTimerScheduler();
  const origWindow = globalThis.window;

  // Non-direct external URL (e.g. Artifacts without explicit navigationMode: "direct")
  const externalPanel = {
    id: "artifacts",
    title: "Artifacts",
    url: "https://artifacts.dynacom.dev/reports/sample.html",
  };
  const extHarness = createStatefulFrameHarness(externalPanel, { chatKey: "hq0:t-r1-ext" });
  try {
    globalThis.window = extHarness.fakeWindow;
    timers.install();
    const t0 = extHarness.render();
    assert.equal(t0.props["data-t3-right-panel-loading"], "true");
    t0.props.children.props.ref({ contentWindow: { postMessage() {} } });
    t0.props.children.props.onLoad();

    timers.advanceBy(350);
    const revealed = extHarness.render();
    assert.equal(revealed.props["data-t3-right-panel-loading"], undefined, "external URL must reveal after onLoad");
    assert.equal(revealed.props["data-t3-right-panel-timeout"], undefined);
    assert.equal(revealed.props.children.props.className, "t3-right-panel-frame");
    extHarness.cleanup();
  } finally {
    timers.restore();
    globalThis.window = origWindow;
  }

  // Direct mode Artifacts panel renders immediately without a loading mask
  const directPanel = {
    id: "artifacts-direct",
    title: "Artifacts",
    url: "https://artifacts.dynacom.dev/",
    navigationMode: "direct",
  };
  const directHarness = createStatefulFrameHarness(directPanel, { chatKey: "hq0:t-r1-direct" });
  try {
    globalThis.window = directHarness.fakeWindow;
    timers.install();
    const t0 = directHarness.render();
    assert.equal(t0.props["data-t3-right-panel-mode"], "direct");
    assert.equal(t0.props["data-t3-right-panel-loading"], undefined);
    directHarness.cleanup();
  } finally {
    timers.restore();
    globalThis.window = origWindow;
  }
});

test("mo-ra0rim R1-1: 15s stall timeout and iframe onError show dedicated Retry fallback while keeping iframe masked", () => {
  const timers = createFakeTimerScheduler();
  const origWindow = globalThis.window;
  const momentPanel = {
    id: "momento",
    title: "Momento",
    url: "https://momento.example.com/embed/panel",
  };
  const harness = createStatefulFrameHarness(momentPanel, { chatKey: "hq0:t-r1-timeout" });
  try {
    globalThis.window = harness.fakeWindow;
    timers.install();

    const t0 = harness.render();
    const fakeIframeWin = { postMessage() {} };
    t0.props.children.props.ref({ contentWindow: fakeIframeWin });
    t0.props.children.props.onLoad();

    timers.advanceBy(WIDGET_BOOTSTRAP_TIMEOUT_MS - 1);
    const almostTree = harness.render();
    assert.equal(almostTree.props["data-t3-right-panel-loading"], "true");
    assert.equal(almostTree.props["data-t3-right-panel-timeout"], undefined);

    timers.advanceBy(1);
    const timeoutTree = harness.render();
    assert.equal(timeoutTree.props["data-t3-right-panel-timeout"], "timeout");
    assert.equal(timeoutTree.props["data-t3-right-panel-loading"], undefined);
    assert.ok(Array.isArray(timeoutTree.props.children), "timeout fallback renders overlay alongside hidden iframe");
    const [iframeNode, overlayNode] = timeoutTree.props.children;
    assert.match(iframeNode.props.className, /\bis-loading\b/, "unhydrated iframe must remain hidden during timeout fallback");
    assert.equal(overlayNode.props.className, "t3-right-panel-timeout-overlay");
    const cardChildren = overlayNode.props.children.props.children;
    assert.equal(cardChildren[0].props.children, "Taking longer than expected");
    const retryBtn = cardChildren[2].props.children;
    assert.equal(retryBtn.props.children, "Retry");

    // Clicking Retry clears timeout overlay, keeps iframe masked, and changes iframe key to remount.
    const initialKey = iframeNode.props.key;
    retryBtn.props.onClick();
    const retryingTree = harness.render();
    assert.equal(retryingTree.props["data-t3-right-panel-timeout"], undefined);
    assert.equal(retryingTree.props["data-t3-right-panel-loading"], "true");
    assert.notEqual(retryingTree.props.children.props.key, initialKey, "Retry must remount iframe with new key");

    // Iframe onError surfaces dedicated error fallback with Retry while keeping iframe hidden.
    retryingTree.props.children.props.onError();
    const errorTree = harness.render();
    assert.equal(errorTree.props["data-t3-right-panel-timeout"], "error");
    assert.match(errorTree.props.children[0].props.className, /\bis-loading\b/);
    assert.equal(errorTree.props.children[1].props.children.props.children[0].props.children, "Could not load Momento");

    // If a late t3:widget_state arrives, it clears the fallback overlay and reveals cleanly.
    harness.fakeWindow.dispatchMessage({
      origin: "https://momento.example.com",
      source: fakeIframeWin,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_state", widgetId: "momento", visible: true },
    });
    const recoveredTree = harness.render();
    assert.equal(recoveredTree.props["data-t3-right-panel-timeout"], undefined);
    assert.equal(recoveredTree.props["data-t3-right-panel-loading"], undefined);
    assert.equal(recoveredTree.props.children.props.className, "t3-right-panel-frame");

    harness.cleanup();
  } finally {
    timers.restore();
    globalThis.window = origWindow;
  }
});

test("validateRightPanelEntry preserves widgetProtocol boolean and rejects non-booleans (mo-ra0rim)", () => {
  const withTrue = validateRightPanelEntry({
    id: "custom-widget",
    title: "Custom Widget",
    url: "https://widgets.example.com/embed/panel",
    widgetProtocol: true,
  });
  assert.equal(withTrue?.widgetProtocol, true);

  const withFalse = validateRightPanelEntry({
    id: "custom-ext",
    title: "Custom External",
    url: "https://widgets.example.com/embed/panel",
    widgetProtocol: false,
  });
  assert.equal(withFalse?.widgetProtocol, false);

  const omitted = validateRightPanelEntry({
    id: "custom-default",
    title: "Custom Default",
    url: "https://widgets.example.com/embed/panel",
  });
  assert.equal("widgetProtocol" in omitted, false);

  assert.equal(
    validateRightPanelEntry({
      id: "custom-bad",
      title: "Bad",
      url: "https://widgets.example.com/embed/panel",
      widgetProtocol: "true",
    }),
    null,
  );
});

test("configured widgetProtocol: true panel loaded from globals stays masked until t3:widget_ready (mo-ra0rim)", () => {
  const timers = createFakeTimerScheduler();
  const origWindow = globalThis.window;
  const loadedPanels = loadRightPanelsFromGlobals({
    windowImpl: {
      __T3_INFINITY_CONFIG__: {
        rightPanels: [
          {
            id: "custom-widget",
            title: "Custom Widget",
            url: "https://widgets.example.com/embed/panel",
            widgetProtocol: true,
          },
        ],
      },
    },
    storageImpl: null,
  });
  assert.equal(loadedPanels.length, 1);
  assert.equal(loadedPanels[0].widgetProtocol, true);

  const harness = createStatefulFrameHarness(loadedPanels[0], { chatKey: "hq0:t-r3-widget-proto" });
  try {
    globalThis.window = harness.fakeWindow;
    timers.install();

    const t0 = harness.render();
    assert.equal(t0.props["data-t3-right-panel-loading"], "true");
    assert.match(t0.props.children.props.className, /\bis-loading\b/);

    const posted = [];
    const fakeIframeWin = { postMessage(msg, target) { posted.push({ msg, target }); } };
    t0.props.children.props.ref({ contentWindow: fakeIframeWin });
    t0.props.children.props.onLoad();

    // Must remain masked well past the non-widget external reveal delay (350ms).
    timers.advanceBy(2000);
    const stillMasked = harness.render();
    assert.equal(stillMasked.props["data-t3-right-panel-loading"], "true");
    assert.match(stillMasked.props.children.props.className, /\bis-loading\b/);

    // Revealing occurs after t3:widget_ready + settle window.
    harness.fakeWindow.dispatchMessage({
      origin: "https://widgets.example.com",
      source: fakeIframeWin,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_ready", widgetId: "custom-widget" },
    });
    timers.advanceBy(120);
    const revealed = harness.render();
    assert.equal(revealed.props["data-t3-right-panel-loading"], undefined);
    assert.equal(revealed.props.children.props.className, "t3-right-panel-frame");

    harness.cleanup();
  } finally {
    timers.restore();
    globalThis.window = origWindow;
  }
});

test("warm deep-link navigation distinguishes cold vs ready widgetProtocol: true panels (mo-ra0rim)", () => {
  const timers = createFakeTimerScheduler();
  const origWindow = globalThis.window;
  const panel = {
    id: "custom-widget",
    title: "Custom Widget",
    url: "https://widgets.example.com/embed/panel",
    widgetProtocol: true,
    deepLinkOrigins: ["https://widgets.example.com"],
  };
  const chatKey = "hq0:t-r5-warm-nav";
  const harness = createStatefulFrameHarness(panel, { chatKey });
  let unregister = () => {};
  try {
    globalThis.window = harness.fakeWindow;
    timers.install();
    unregister = registerRightPanelOpener(chatKey, () => true);

    // 1. Cold widget + warm deep-link before first t3:widget_ready stays masked until t3:widget_ready.
    const t0 = harness.render();
    const posted = [];
    const fakeIframeWin = { postMessage(msg, target) { posted.push({ msg, target }); } };
    t0.props.children.props.ref({ contentWindow: fakeIframeWin });
    t0.props.children.props.onLoad();

    assert.equal(
      openRightPanelDeepLink({
        chatKey,
        href: "https://widgets.example.com/questions/mo-ra0rim-cold",
        panels: [panel],
      }),
      true,
    );
    assert.ok(posted.some((item) => item.msg?.type === "t3:widget_navigate"));

    const maskedAt180Cold = harness.render();
    timers.advanceBy(180);
    const coldAfter180 = harness.render();
    assert.equal(maskedAt180Cold.props["data-t3-right-panel-loading"], "true");
    assert.equal(coldAfter180.props["data-t3-right-panel-loading"], "true");
    assert.match(coldAfter180.props.children.props.className, /\bis-loading\b/);
    assert.equal(coldAfter180.props["data-t3-right-panel-timeout"], undefined);

    timers.advanceBy(2000);
    const coldAfter2180 = harness.render();
    assert.equal(coldAfter2180.props["data-t3-right-panel-loading"], "true");
    assert.match(coldAfter2180.props.children.props.className, /\bis-loading\b/);
    assert.equal(coldAfter2180.props["data-t3-right-panel-timeout"], undefined);

    // Once the first t3:widget_ready arrives, the widget reveals cleanly after the 120ms settle window.
    harness.fakeWindow.dispatchMessage({
      origin: "https://widgets.example.com",
      source: fakeIframeWin,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:widget_ready", widgetId: "custom-widget" },
    });
    timers.advanceBy(120);
    const revealed = harness.render();
    assert.equal(revealed.props["data-t3-right-panel-loading"], undefined);
    assert.equal(revealed.props.children.props.className, "t3-right-panel-frame");

    // 2. Already-ready widget + warm deep-link (no second t3:widget_ready) unmasks promptly at 180ms.
    assert.equal(
      openRightPanelDeepLink({
        chatKey,
        href: "https://widgets.example.com/questions/mo-ra0rim-warm",
        panels: [panel],
      }),
      true,
    );
    const maskedImmediatelyWarm = harness.render();
    assert.equal(maskedImmediatelyWarm.props["data-t3-right-panel-loading"], "true");
    assert.match(maskedImmediatelyWarm.props.children.props.className, /\bis-loading\b/);

    timers.advanceBy(180);
    const revealedWarm = harness.render();
    assert.equal(revealedWarm.props["data-t3-right-panel-loading"], undefined);
    assert.equal(revealedWarm.props["data-t3-right-panel-timeout"], undefined);
    assert.equal(revealedWarm.props.children.props.className, "t3-right-panel-frame");
  } finally {
    unregister();
    harness.cleanup();
    timers.restore();
    globalThis.window = origWindow;
  }
});

test("retry after timeout on a second deep-link reloads the second question URL (mo-ra0rim)", () => {
  const timers = createFakeTimerScheduler();
  const origWindow = globalThis.window;
  const panel = {
    id: "custom-widget",
    title: "Custom Widget",
    url: "https://widgets.example.com/embed/panel",
    widgetProtocol: true,
    deepLinkOrigins: ["https://widgets.example.com"],
  };
  const chatKey = "hq0:t-r5-retry-url";
  const harness = createStatefulFrameHarness(panel, { chatKey });
  let unregister = () => {};
  try {
    globalThis.window = harness.fakeWindow;
    timers.install();
    unregister = registerRightPanelOpener(chatKey, () => true);

    // Mount with initial deep-link for question 1.
    assert.equal(
      openRightPanelDeepLink({
        chatKey,
        href: "https://widgets.example.com/questions/mo-ra0rim-1",
        panels: [panel],
      }),
      true,
    );
    const t0 = harness.render();
    const initialSrc = t0.props.children.props.src;
    assert.equal(
      new URL(initialSrc).searchParams.get("deep_link"),
      "/questions/mo-ra0rim-1",
    );

    const posted = [];
    const fakeIframeWin = { postMessage(msg, target) { posted.push({ msg, target }); } };
    t0.props.children.props.ref({ contentWindow: fakeIframeWin });
    t0.props.children.props.onLoad();

    // Before t3:widget_ready, a warm deep-link arrives for question 2.
    assert.equal(
      openRightPanelDeepLink({
        chatKey,
        href: "https://widgets.example.com/questions/mo-ra0rim-2",
        panels: [panel],
      }),
      true,
    );
    assert.ok(
      posted.some((item) => item.msg?.type === "t3:widget_navigate" && item.msg?.path === "/questions/mo-ra0rim-2"),
      "expected warm t3:widget_navigate for question 2",
    );

    // Cold widget never emits t3:widget_ready and times out.
    timers.advanceBy(WIDGET_BOOTSTRAP_TIMEOUT_MS);
    const timedOut = harness.render();
    assert.equal(timedOut.props["data-t3-right-panel-timeout"], "timeout");
    assert.match(timedOut.props.children[0].props.className, /\bis-loading\b/);

    // Click Retry: iframe must remount with question 2's deep_link, not question 1's.
    const overlay = timedOut.props.children[1];
    const actionsNode = overlay.props.children.props.children[2];
    const retryBtn = actionsNode?.props?.children;
    assert.ok(retryBtn?.type === "button" && typeof retryBtn.props.onClick === "function", "expected Retry button");
    retryBtn.props.onClick();

    const retried = harness.render();
    const retriedIframe = Array.isArray(retried.props.children) ? retried.props.children[0] : retried.props.children;
    assert.equal(retried.props["data-t3-right-panel-timeout"], undefined);
    assert.equal(retried.props["data-t3-right-panel-loading"], "true");
    assert.equal(
      new URL(retriedIframe.props.src).searchParams.get("deep_link"),
      "/questions/mo-ra0rim-2",
    );
    assert.notEqual(retriedIframe.props.key, t0.props.children.props.key);
  } finally {
    unregister();
    harness.cleanup();
    timers.restore();
    globalThis.window = origWindow;
  }
});

test("Retry prefers pending deep link when second navigation arrives before initial iframe load (mo-ra0rim R6)", () => {
  const timers = createFakeTimerScheduler();
  const origWindow = globalThis.window;
  const panel = {
    id: "custom-widget-r6",
    title: "Custom Widget R6",
    url: "https://widgets.example.com/embed/panel",
    widgetProtocol: true,
    deepLinkOrigins: ["https://widgets.example.com"],
  };
  const chatKey = "hq0:t-r6-retry-before-load";
  const harness = createStatefulFrameHarness(panel, { chatKey });
  let unregister = () => {};
  try {
    globalThis.window = harness.fakeWindow;
    timers.install();
    unregister = registerRightPanelOpener(chatKey, () => true);

    // Cold deep-link 1 opens panel.
    assert.equal(
      openRightPanelDeepLink({
        chatKey,
        href: "https://widgets.example.com/questions/mo-ra0rim-1",
        panels: [panel],
      }),
      true,
    );
    const t0 = harness.render();
    assert.equal(
      new URL(t0.props.children.props.src).searchParams.get("deep_link"),
      "/questions/mo-ra0rim-1",
    );

    const posted = [];
    const fakeIframeWin = { postMessage(msg, target) { posted.push({ msg, target }); } };
    t0.props.children.props.ref({ contentWindow: fakeIframeWin });
    // Intentionally withhold initial iframe onLoad() event!

    // Second deep-link arrives before initial iframe load completes.
    assert.equal(
      openRightPanelDeepLink({
        chatKey,
        href: "https://widgets.example.com/questions/mo-ra0rim-2",
        panels: [panel],
      }),
      true,
    );
    assert.equal(posted.length, 0, "expected link to queue as pending before iframe load");

    // Cold widget never loads or emits t3:widget_ready and times out.
    timers.advanceBy(WIDGET_BOOTSTRAP_TIMEOUT_MS);
    const timedOut = harness.render();
    assert.equal(timedOut.props["data-t3-right-panel-timeout"], "timeout");

    // Click Retry: iframe must remount with question 2's deep_link, not question 1's.
    const overlay = timedOut.props.children[1];
    const actionsNode = overlay.props.children.props.children[2];
    const retryBtn = actionsNode?.props?.children;
    assert.ok(retryBtn?.type === "button" && typeof retryBtn.props.onClick === "function", "expected Retry button");
    retryBtn.props.onClick();

    const retried = harness.render();
    const retriedIframe = Array.isArray(retried.props.children) ? retried.props.children[0] : retried.props.children;
    assert.equal(retried.props["data-t3-right-panel-timeout"], undefined);
    assert.equal(retried.props["data-t3-right-panel-loading"], "true");
    assert.equal(
      new URL(retriedIframe.props.src).searchParams.get("deep_link"),
      "/questions/mo-ra0rim-2",
    );
    assert.notEqual(retriedIframe.props.key, t0.props.children.props.key);
  } finally {
    unregister();
    harness.cleanup();
    timers.restore();
    globalThis.window = origWindow;
  }
});

test("restored/unconfigured fallback surface never gets embed origin or widget-protocol privileges (mo-ra0rim)", () => {
  const origWindow = globalThis.window;
  const listeners = new Map();
  const fakeWindow = {
    location: { origin: "https://t3.dynacom.dev" },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchMessage(event) {
      for (const fn of [...(listeners.get("message") ?? [])]) fn(event);
    },
  };
  const posted = [];
  const fakeIframeWin = { postMessage(msg, target) { posted.push({ msg, target }); } };

  try {
    globalThis.window = fakeWindow;
    const renderFallback = (surface) => {
      const refs = [];
      let refIdx = 0;
      const effects = [];
      const mockReact = {
        useRef(init) {
          const i = refIdx++;
          if (!refs[i]) refs[i] = { current: init };
          return refs[i];
        },
        useState(init) {
          return [typeof init === "function" ? init() : init, () => {}];
        },
        useCallback(fn) { return fn; },
        useMemo(fn) { return fn(); },
        useSyncExternalStore(_sub, getSnap) { return getSnap(); },
        useEffect(fn) { effects.push(fn); },
      };
      const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
      const tree = RightPanelSurfaceFrame({
        React: mockReact,
        jsx,
        surface,
        visible: true,
        chatKey: "hq0:t-r3-fallback",
        panels: [],
        panelsLoaded: true,
      });
      const cleanups = effects.map((fn) => fn()).filter((c) => typeof c === "function");
      return { tree, cleanups };
    };

    // Case A: restored direct panel with navigationMode: "direct"
    const directRes = renderFallback({
      id: "custom-panel:artifacts",
      kind: "custom-panel",
      panelId: "artifacts",
      title: "Artifacts",
      url: "https://artifacts.dynacom.dev/reports/demo.html",
      navigationMode: "direct",
    });
    const findIframe = (tree) => {
      const children = Array.isArray(tree.props.children) ? tree.props.children : [tree.props.children];
      return children.find((child) => child?.type === "iframe");
    };
    const directIframe = findIframe(directRes.tree);
    assert.ok(directIframe, "expected iframe for restored direct surface");
    assert.equal(directRes.tree.props["data-t3-right-panel-mode"], "direct");
    assert.equal(directIframe.props["data-t3-composer-embed-origin"], undefined);
    directIframe.props.ref({ contentWindow: fakeIframeWin });
    directIframe.props.onLoad();
    assert.equal(posted.length, 0, "restored direct surface must not receive t3:context");
    directRes.cleanups.forEach((c) => c());

    // Case B: unconfigured/removed surface omitting navigationMode, even on a momento URL
    const legacyRes = renderFallback({
      id: "custom-panel:momento",
      kind: "custom-panel",
      panelId: "momento",
      title: "Momento",
      url: "https://momento.dynacom.dev/embed/panel",
    });
    const legacyIframe = findIframe(legacyRes.tree);
    assert.ok(legacyIframe, "expected iframe for unconfigured fallback surface");
    assert.equal(legacyRes.tree.props["data-t3-right-panel-mode"], "direct");
    assert.equal(legacyIframe.props["data-t3-composer-embed-origin"], undefined);
    legacyIframe.props.ref({ contentWindow: fakeIframeWin });
    legacyIframe.props.onLoad();
    assert.equal(posted.length, 0, "unconfigured fallback surface must not receive widget context");
    legacyRes.cleanups.forEach((c) => c());
  } finally {
    globalThis.window = origWindow;
  }
});

test("loading right-panel iframe disables pointer events and visibility (mo-ra0rim)", () => {
  const css = fs.readFileSync(new URL("../src/right-panel-slot.css", import.meta.url), "utf8");
  const match = css.match(/\.t3-right-panel-frame\.is-loading\s*\{([^}]*)\}/);
  assert.ok(match, "expected .t3-right-panel-frame.is-loading rule in src/right-panel-slot.css");
  const block = match[1];
  assert.match(block, /\bopacity\s*:\s*0\b/);
  assert.match(block, /\bpointer-events\s*:\s*none\b/);
  assert.match(block, /\bvisibility\s*:\s*hidden\b/);
});

test("mo-iljuv3: sanitizeRightPanelLightboxPayload validates URLs, HTML, and aspect ratio", () => {
  const origin = "https://momento.dynacom.dev";
  assert.deepEqual(
    sanitizeRightPanelLightboxPayload(
      { src: "https://momento.dynacom.dev/assets/shot.png", alt: "Screenshot", caption: "After fix" },
      { expectedOrigin: origin },
    ),
    {
      kind: "image",
      src: "https://momento.dynacom.dev/assets/shot.png",
      filename: "attachment.png",
      alt: "Screenshot",
      label: "",
      caption: "After fix",
    },
  );
  assert.equal(
    sanitizeRightPanelLightboxPayload({ src: "/api/v1/attachments/abc.png" }, { expectedOrigin: origin })?.src,
    "https://momento.dynacom.dev/api/v1/attachments/abc.png",
  );
  // Relative Momento project & question attachment paths MUST resolve against expectedOrigin.
  assert.equal(
    sanitizeRightPanelLightboxPayload({ src: "/api/v1/projects/org/repo/attachments/a.png" }, { expectedOrigin: origin })?.src,
    "https://momento.dynacom.dev/api/v1/projects/org/repo/attachments/a.png",
  );
  assert.equal(
    sanitizeRightPanelLightboxPayload({ src: "/api/v1/questions/q-1/attachments/b.png" }, { expectedOrigin: origin })?.src,
    "https://momento.dynacom.dev/api/v1/questions/q-1/attachments/b.png",
  );
  // Without expectedOrigin, relative paths must be rejected (never hit T3 host).
  assert.equal(
    sanitizeRightPanelLightboxPayload({ src: "/api/v1/projects/org/repo/attachments/a.png" }, { expectedOrigin: null }),
    null,
  );
  assert.equal(
    sanitizeRightPanelLightboxPayload({ src: "data:image/png;base64,iVBORw0KGgo=" }, { expectedOrigin: origin })?.kind,
    "image",
  );
  // Raster data URI > 256 KiB and <= 16 MiB is allowed for lightbox; > 16 MiB is rejected.
  const mediumBase64 = "A".repeat(400_000);
  assert.equal(
    sanitizeRightPanelLightboxPayload({ src: `data:image/png;base64,${mediumBase64}` }, { expectedOrigin: origin })?.kind,
    "image",
  );
  const oversizedBase64 = "A".repeat(23_000_000);
  assert.equal(
    sanitizeRightPanelLightboxPayload({ src: `data:image/png;base64,${oversizedBase64}` }, { expectedOrigin: origin }),
    null,
  );
  // Oversized https URL rejected.
  assert.equal(
    sanitizeRightPanelLightboxPayload({ src: `https://momento.dynacom.dev/${"a".repeat(70_000)}.png` }, { expectedOrigin: origin }),
    null,
  );
  assert.equal(sanitizeRightPanelLightboxPayload({ src: "javascript:alert(1)" }, { expectedOrigin: origin }), null);
  assert.equal(sanitizeRightPanelLightboxPayload({ src: "vbscript:msgbox(1)" }, { expectedOrigin: origin }), null);
  assert.equal(sanitizeRightPanelLightboxPayload({ src: "data:text/html,<script>alert(1)</script>" }, { expectedOrigin: origin }), null);
  assert.equal(sanitizeRightPanelLightboxPayload({ src: "data:image/svg+xml;base64,PHN2Zz4=" }, { expectedOrigin: origin }), null);
  assert.equal(sanitizeRightPanelLightboxPayload({ src: "blob:https://evil.example/123" }, { expectedOrigin: origin }), null);
  // Video URL with explicit kind
  assert.deepEqual(
    sanitizeRightPanelLightboxPayload(
      { kind: "video", src: "https://momento.dynacom.dev/media/demo.mp4", filename: "demo.mp4" },
      { expectedOrigin: origin },
    ),
    {
      kind: "video",
      src: "https://momento.dynacom.dev/media/demo.mp4",
      filename: "demo.mp4",
      alt: "",
      label: "",
      caption: "",
    },
  );
  // Data URI rejected for video kind
  assert.equal(
    sanitizeRightPanelLightboxPayload({ kind: "video", src: "data:image/png;base64,iVBORw0KGgo=" }, { expectedOrigin: origin }),
    null,
  );

  const htmlPayload = sanitizeRightPanelLightboxPayload(
    { kind: "html", html: "<div>Mock</div>", aspectRatio: "16/9", label: "Card" },
    { expectedOrigin: origin },
  );
  assert.deepEqual(htmlPayload, {
    kind: "html",
    html: "<div>Mock</div>",
    aspectRatio: "16 / 9",
    alt: "",
    label: "Card",
    caption: "",
  });
  assert.equal(
    sanitizeRightPanelLightboxPayload({ kind: "html", html: "x".repeat(300_000) }, { expectedOrigin: origin }),
    null,
  );
});

test("mo-iljuv3: sanitizeRightPanelLightboxPayload validates Blob attachments and filenames", () => {
  const origin = "https://momento.dynacom.dev";
  const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
  const parsedImg = sanitizeRightPanelLightboxPayload(
    { blob: pngBlob, filename: "../../secret/shot.png", alt: "Auth shot" },
    { expectedOrigin: origin },
  );
  assert.equal(parsedImg?.kind, "image");
  assert.equal(parsedImg?.blob, pngBlob);
  assert.equal(parsedImg?.mimeType, "image/png");
  assert.equal(parsedImg?.filename, "shot.png");

  const videoBlob = new Blob([new Uint8Array([0, 0, 0, 24])], { type: "video/mp4; codecs=avc1" });
  const parsedVid = sanitizeRightPanelLightboxPayload({ blob: videoBlob }, { expectedOrigin: origin });
  assert.equal(parsedVid?.kind, "video");
  assert.equal(parsedVid?.mimeType, "video/mp4");
  assert.equal(parsedVid?.filename, "attachment.mp4");

  // Cross-realm duck-typed Blob
  const duckBlob = { size: 128, type: "image/webp", async arrayBuffer() { return new ArrayBuffer(128); } };
  assert.equal(sanitizeRightPanelLightboxPayload({ blob: duckBlob }, { expectedOrigin: origin })?.kind, "image");

  // Rejected unsafe/invalid blobs
  assert.equal(sanitizeRightPanelLightboxPayload({ blob: new Blob(["<svg/>"], { type: "image/svg+xml" }) }, { expectedOrigin: origin }), null);
  assert.equal(sanitizeRightPanelLightboxPayload({ blob: new Blob(["<html/>"], { type: "text/html" }) }, { expectedOrigin: origin }), null);
  assert.equal(sanitizeRightPanelLightboxPayload({ blob: new Blob([], { type: "image/png" }) }, { expectedOrigin: origin }), null);
  assert.equal(sanitizeRightPanelLightboxPayload({ blob: { size: 100 * 1024 * 1024 + 1, type: "image/png", async arrayBuffer() { return new ArrayBuffer(0); } } }, { expectedOrigin: origin }), null);
  assert.equal(sanitizeRightPanelLightboxPayload({ blob: pngBlob, kind: "video" }, { expectedOrigin: origin }), null);

  // Filename sanitization
  assert.equal(sanitizeLightboxFilename("..\\..\\etc\\passwd"), "passwd");
  assert.equal(sanitizeLightboxFilename("...hidden\u0000name?.png"), "hiddenname.png");
  assert.equal(sanitizeLightboxFilename("photo\u0085.png"), "photo.png");
  assert.equal(sanitizeLightboxFilename("photo\u202Egnp.exe", { kind: "image", mimeType: "image/png" }), "photognp.png");
  assert.equal(sanitizeLightboxFilename("run.exe", { kind: "image", mimeType: "image/png" }), "run.png");
  assert.equal(sanitizeLightboxFilename("evil.html", { kind: "image", mimeType: "image/png" }), "evil.png");
  assert.equal(sanitizeLightboxFilename("photo", { kind: "image", mimeType: "image/png" }), "photo.png");
  assert.equal(sanitizeLightboxFilename("photo.jpeg", { kind: "image", mimeType: "image/jpeg" }), "photo.jpg");
  assert.equal(sanitizeLightboxFilename("clip.exe", { kind: "video", mimeType: "video/ogg" }), "clip.ogv");
  assert.equal(sanitizeLightboxFilename("evil.html", { kind: "image", src: "data:image/png;base64,AAAA" }), "evil.png");
  assert.equal(sanitizeLightboxFilename("   ...   ", { kind: "image", mimeType: "image/webp" }), "attachment.webp");
  assert.equal(sanitizeLightboxFilename("", { kind: "video", mimeType: "video/quicktime" }), "attachment.mov");
  const longName = `${"x".repeat(200)}.png`;
  const capped = sanitizeLightboxFilename(longName);
  assert.ok(capped.length <= 128 && capped.endsWith(".png"));
  const longBadExt = `${"x".repeat(200)}.exe`;
  const cappedBadExt = sanitizeLightboxFilename(longBadExt, { kind: "image", mimeType: "image/png" });
  assert.ok(cappedBadExt.length <= 128 && cappedBadExt.endsWith(".png"));
  const dataPayload = sanitizeRightPanelLightboxPayload({
    src: "data:image/png;base64,AAAA",
    filename: "evil.html",
  }, { expectedOrigin: origin });
  assert.equal(dataPayload?.filename, "evil.png");
});

test("mo-iljuv3: handleRightPanelMessage bridges t3:open_lightbox and t3:close_lightbox with origin verification", async () => {
  const posted = [];
  const fakeWin = { postMessage(msg, origin) { posted.push({ msg, origin }); } };
  const fakeIframe = { contentWindow: fakeWin };
  let opened = null;
  let closed = 0;

  // Reject wrong origin
  const badOrigin = await handleRightPanelMessage(
    {
      origin: "https://evil.example",
      source: fakeWin,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:open_lightbox", src: "https://momento.dynacom.dev/a.png" },
    },
    {
      iframe: fakeIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      onOpenLightbox: (p) => { opened = p; },
      onCloseLightbox: () => { closed += 1; },
    },
  );
  assert.equal(badOrigin, false);
  assert.equal(opened, null);

  // Reject wrong source window
  const badSource = await handleRightPanelMessage(
    {
      origin: "https://momento.dynacom.dev",
      source: {},
      data: { protocol: WIDGET_PROTOCOL, type: "t3:open_lightbox", src: "https://momento.dynacom.dev/a.png" },
    },
    {
      iframe: fakeIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      onOpenLightbox: (p) => { opened = p; },
      onCloseLightbox: () => { closed += 1; },
    },
  );
  assert.equal(badSource, false);
  assert.equal(opened, null);

  // Reject unsafe URL and report open: false
  const badUrl = await handleRightPanelMessage(
    {
      origin: "https://momento.dynacom.dev",
      source: fakeWin,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:open_lightbox", src: "javascript:alert(1)" },
    },
    {
      iframe: fakeIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      onOpenLightbox: (p) => { opened = p; },
      onCloseLightbox: () => { closed += 1; },
    },
  );
  assert.equal(badUrl, false);
  assert.equal(opened, null);
  assert.equal(posted.at(-1)?.msg?.type, "t3:lightbox_state");
  assert.equal(posted.at(-1)?.msg?.open, false);

  // Accept valid verified message
  const okOpen = await handleRightPanelMessage(
    {
      origin: "https://momento.dynacom.dev",
      source: fakeWin,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:open_lightbox",
        src: "https://momento.dynacom.dev/a.png",
        alt: "Preview",
      },
    },
    {
      iframe: fakeIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      onOpenLightbox: (p) => { opened = p; },
      onCloseLightbox: () => { closed += 1; },
    },
  );
  assert.equal(okOpen, true);
  assert.equal(opened?.src, "https://momento.dynacom.dev/a.png");
  assert.equal(posted.at(-1)?.msg?.open, true);

  // Reject hidden panel and reply open: false
  opened = null;
  const hiddenOpen = await handleRightPanelMessage(
    {
      origin: "https://momento.dynacom.dev",
      source: fakeWin,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:open_lightbox",
        src: "https://momento.dynacom.dev/a.png",
      },
    },
    {
      iframe: fakeIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      visible: false,
      onOpenLightbox: (p) => { opened = p; },
      onCloseLightbox: () => { closed += 1; },
    },
  );
  assert.equal(hiddenOpen, false);
  assert.equal(opened, null);
  assert.equal(posted.at(-1)?.msg?.type, "t3:lightbox_state");
  assert.equal(posted.at(-1)?.msg?.open, false);

  // Accept close
  const okClose = await handleRightPanelMessage(
    {
      origin: "https://momento.dynacom.dev",
      source: fakeWin,
      data: { protocol: WIDGET_PROTOCOL, type: "t3:close_lightbox" },
    },
    {
      iframe: fakeIframe,
      expectedOrigin: "https://momento.dynacom.dev",
      onOpenLightbox: (p) => { opened = p; },
      onCloseLightbox: () => { closed += 1; },
    },
  );
  assert.equal(okClose, true);
  assert.equal(closed, 1);
  assert.equal(posted.at(-1)?.msg?.open, false);
});

test("mo-iljuv3: RightPanelSurfaceFrame portals lightbox to document.body and dismisses on backdrop/Escape", async () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const fakeBody = { nodeName: "BODY", nodeType: 1 };
  const windowListeners = new Map();
  const fakeIframeWin = { postMessage() {} };
  const portalCalls = [];

  globalThis.document = { body: fakeBody, activeElement: null };
  globalThis.window = {
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    __T3_INFINITY_CONFIG__: { momentoUrl: "https://momento.dynacom.dev" },
  };

  try {
    const states = [];
    const refs = [];
    const effects = [];
    const createReact = () => {
      let stateIdx = 0;
      let refIdx = 0;
      let effectIdx = 0;
      return {
        reset() {
          stateIdx = 0;
          refIdx = 0;
          effectIdx = 0;
        },
        React: {
          useState(init) {
            const idx = stateIdx++;
            if (!(idx in states)) states[idx] = typeof init === "function" ? init() : init;
            return [states[idx], (next) => { states[idx] = typeof next === "function" ? next(states[idx]) : next; }];
          },
          useRef(init) {
            const idx = refIdx++;
            if (!(idx in refs)) refs[idx] = { current: init };
            return refs[idx];
          },
          useCallback(fn) { return fn; },
          useMemo(fn) { return fn(); },
          useSyncExternalStore(sub, get) { return get(); },
          useEffect(fn, deps) {
            const idx = effectIdx++;
            const prev = effects[idx];
            const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
              || deps.some((d, i) => !Object.is(d, prev.deps[i]));
            if (changed) {
              prev?.cleanup?.();
              const cleanup = fn();
              effects[idx] = { deps, cleanup: typeof cleanup === "function" ? cleanup : null };
            }
          },
        },
        cleanupAll() {
          for (const e of effects) e?.cleanup?.();
        },
      };
    };

    const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
    const createPortal = (node, container) => {
      portalCalls.push({ node, container });
      return { type: "__PORTAL__", props: { node, container } };
    };
    const panel = {
      id: "momento",
      title: "Momento",
      url: "https://momento.dynacom.dev/embed/panel",
      widgetProtocol: true,
    };
    const hooks = createReact();
    const render = () => {
      hooks.reset();
      return RightPanelSurfaceFrame({
      React: hooks.React,
      jsx,
      createPortal,
      surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
      visible: true,
      chatKey: "hq0:thr-1",
      environmentId: "hq0",
      threadId: "thr-1",
      panels: [panel],
      panelsLoaded: true,
      theme: "dark",
    });
    };

    let tree = render();
    const children = Array.isArray(tree.props.children) ? tree.props.children : [tree.props.children];
    const iframe = children.find((c) => c?.type === "iframe");
    assert.ok(iframe, "expected right panel iframe");
    iframe.props.ref({ contentWindow: fakeIframeWin });

    // Deliver verified t3:open_lightbox message
    for (const listener of windowListeners.get("message") ?? []) {
      listener({
        origin: "https://momento.dynacom.dev",
        source: fakeIframeWin,
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_lightbox",
          src: "https://momento.dynacom.dev/img/zoom.png",
          alt: "Zoomed image",
        },
      });
    }
    await Promise.resolve();
    tree = render();

    assert.equal(portalCalls.length, 1, "right panel lightbox must portal to document.body");
    assert.equal(portalCalls[0].container, fakeBody, "portal target must be document.body");
    const dlg = portalCalls[0].node;
    assert.equal(dlg.props["data-t3-right-panel-lightbox"], "true");
    assert.equal(dlg.props["data-t3-pill-lightbox"], "true");

    // Backdrop click closes lightbox
    dlg.props.onClick({ stopPropagation() {} });
    tree = render();
    assert.equal(portalCalls.length, 1, "no new portal after backdrop close");

    // Reopen and close via Escape
    for (const listener of windowListeners.get("message") ?? []) {
      listener({
        origin: "https://momento.dynacom.dev",
        source: fakeIframeWin,
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_lightbox",
          src: "https://momento.dynacom.dev/img/zoom2.png",
        },
      });
    }
    await Promise.resolve();
    tree = render();
    assert.equal(portalCalls.length, 2, "lightbox reopened via postMessage");

    for (const listener of [...(windowListeners.get("keydown") ?? [])]) {
      listener({ key: "Escape", preventDefault() {}, stopPropagation() {} });
    }
    tree = render();
    assert.equal(portalCalls.length, 2, "Escape closed lightbox");

    hooks.cleanupAll();
  } finally {
    globalThis.window = origWindow;
    globalThis.document = origDocument;
  }
});

test("mo-iljuv3: RightPanelSurfaceFrame keeps strict React hook order across loading/direct/removed transitions, closes on chatKey switch, and manages blob object URLs", async () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origCreateObjectURL = globalThis.URL.createObjectURL;
  const origRevokeObjectURL = globalThis.URL.revokeObjectURL;

  const fakeBody = { nodeName: "BODY", nodeType: 1 };
  const windowListeners = new Map();
  const fakeIframeWin = { postMessage() {} };
  const createdUrls = [];
  const revokedUrls = [];
  let urlSeq = 0;

  globalThis.URL.createObjectURL = (blob) => {
    const u = `blob:host/${++urlSeq}`;
    createdUrls.push({ url: u, blob });
    return u;
  };
  globalThis.URL.revokeObjectURL = (u) => {
    revokedUrls.push(u);
  };
  globalThis.document = { body: fakeBody, activeElement: null };
  globalThis.window = {
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    __T3_INFINITY_CONFIG__: { momentoUrl: "https://momento.dynacom.dev" },
  };

  try {
    const states = [];
    const refs = [];
    const effects = [];
    let expectedHookSequence = null;
    const createStrictReact = () => {
      let hookLog = [];
      let stateIdx = 0;
      let refIdx = 0;
      let effectIdx = 0;
      const record = (name) => {
        hookLog.push(name);
      };
      return {
        beginRender() {
          hookLog = [];
          stateIdx = 0;
          refIdx = 0;
          effectIdx = 0;
        },
        endRender(label) {
          if (!expectedHookSequence) {
            expectedHookSequence = [...hookLog];
          } else {
            assert.deepEqual(
              hookLog,
              expectedHookSequence,
              `React hook order/count changed on transition "${label}"`,
            );
          }
        },
        React: {
          useState(init) {
            record("useState");
            const idx = stateIdx++;
            if (!(idx in states)) states[idx] = typeof init === "function" ? init() : init;
            return [states[idx], (next) => { states[idx] = typeof next === "function" ? next(states[idx]) : next; }];
          },
          useRef(init) {
            record("useRef");
            const idx = refIdx++;
            if (!(idx in refs)) refs[idx] = { current: init };
            return refs[idx];
          },
          useCallback(fn) {
            record("useCallback");
            return fn;
          },
          useMemo(fn) {
            record("useMemo");
            return fn();
          },
          useSyncExternalStore(sub, get) {
            record("useSyncExternalStore");
            return get();
          },
          useEffect(fn, deps) {
            record("useEffect");
            const idx = effectIdx++;
            const prev = effects[idx];
            const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
              || deps.some((d, i) => !Object.is(d, prev.deps[i]));
            if (changed) {
              prev?.cleanup?.();
              const cleanup = fn();
              effects[idx] = { deps, cleanup: typeof cleanup === "function" ? cleanup : null };
            }
          },
        },
        cleanupAll() {
          for (const e of effects) e?.cleanup?.();
        },
      };
    };

    const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
    const portalNodes = [];
    const createPortal = (node, container) => {
      portalNodes.push({ node, container });
      return { type: "__PORTAL__", props: { node, container } };
    };
    const widgetPanel = {
      id: "momento",
      title: "Momento",
      url: "https://momento.dynacom.dev/embed/panel",
      widgetProtocol: true,
    };
    const directPanel = {
      id: "momento",
      title: "Momento",
      url: "https://momento.dynacom.dev/direct",
      mode: "direct",
    };

    const hooks = createStrictReact();
    const render = (label, overrides = {}) => {
      hooks.beginRender();
      const tree = RightPanelSurfaceFrame({
        React: hooks.React,
        jsx,
        createPortal,
        surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
        visible: true,
        chatKey: "hq0:thr-1",
        environmentId: "hq0",
        threadId: "thr-1",
        panels: [widgetPanel],
        panelsLoaded: true,
        theme: "dark",
        ...overrides,
      });
      hooks.endRender(label);
      return tree;
    };

    // 1. loading -> config arrives (widget panel)
    render("loading", { panels: [], panelsLoaded: false });
    let tree = render("config arrives", { panels: [widgetPanel], panelsLoaded: true });

    // 2. restored url (direct mode) -> config arrives (widget panel)
    render("restored direct url", { panels: [directPanel], panelsLoaded: true });
    tree = render("widget config arrives", { panels: [widgetPanel], panelsLoaded: true });

    const children = Array.isArray(tree.props.children) ? tree.props.children : [tree.props.children];
    const iframe = children.find((c) => c?.type === "iframe");
    assert.ok(iframe, "expected iframe");
    iframe.props.ref({ contentWindow: fakeIframeWin });

    // Open an image URL lightbox: verify referrerPolicy + cross-origin Open original vs same-origin Download
    globalThis.window.location = { origin: "https://t3.dynacom.dev" };
    for (const listener of windowListeners.get("message") ?? []) {
      listener({
        origin: "https://momento.dynacom.dev",
        source: fakeIframeWin,
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_lightbox",
          src: "/api/v1/projects/org/repo/attachments/a.png",
          filename: "shot.png",
          caption: "Check",
        },
      });
    }
    await Promise.resolve();
    portalNodes.length = 0;
    render("open cross-origin image lightbox");
    const imgDlg = portalNodes.at(-1)?.node;
    assert.ok(imgDlg, "expected portaled dialog");
    const imgCardKids = imgDlg.props.children.props.children;
    const imgStageKids = imgCardKids.find((c) => c?.props?.className === "mo-preview-lightbox-stage")?.props?.children ?? imgCardKids;
    const viewportEl = imgStageKids.find((c) => c?.props?.className?.includes?.("mo-preview-lightbox-viewport"));
    const imgEl = viewportEl?.props?.children ?? imgStageKids.find((c) => c?.type === "img");
    assert.equal(imgEl?.props?.src, "https://momento.dynacom.dev/api/v1/projects/org/repo/attachments/a.png");
    assert.equal(imgEl?.props?.referrerPolicy, "no-referrer");
    const footerEl = imgCardKids.find((c) => c?.props?.className === "mo-preview-lightbox-footer");
    const crossOriginLink = footerEl?.props?.children?.find((c) => c?.type === "a");
    assert.equal(crossOriginLink?.props?.children, "Open original");
    assert.equal(crossOriginLink?.props?.target, "_blank");
    assert.equal(crossOriginLink?.props?.rel, "noopener noreferrer");
    assert.equal(crossOriginLink?.props?.download, undefined);
    assert.equal(crossOriginLink?.props?.href, "https://momento.dynacom.dev/api/v1/projects/org/repo/attachments/a.png");

    // Same-origin URL renders Download link with download attribute
    globalThis.window.location = { origin: "https://momento.dynacom.dev" };
    portalNodes.length = 0;
    render("same-origin image lightbox");
    const sameOriginFooter = portalNodes.at(-1)?.node?.props?.children?.props?.children?.find(
      (c) => c?.props?.className === "mo-preview-lightbox-footer",
    );
    const dlLink = sameOriginFooter?.props?.children?.find((c) => c?.type === "a");
    assert.equal(dlLink?.props?.children, "Download");
    assert.equal(dlLink?.props?.download, "shot.png");
    assert.equal(dlLink?.props?.target, undefined);
    assert.equal(dlLink?.props?.href, "https://momento.dynacom.dev/api/v1/projects/org/repo/attachments/a.png");
    globalThis.window.location = { origin: "https://t3.dynacom.dev" };

    // Switching chatKey closes lightbox (effect schedules setLightbox(null) on commit, applied on next render)
    render("switch chatKey", { chatKey: "hq0:thr-2", threadId: "thr-2" });
    portalNodes.length = 0;
    render("post switch chatKey", { chatKey: "hq0:thr-2", threadId: "thr-2" });
    assert.equal(portalNodes.length, 0, "lightbox must close on chatKey switch");

    // Open a video Blob lightbox -> verify object URL create, <video>, and Download
    const videoBlob1 = new Blob([new Uint8Array([1, 2, 3])], { type: "video/mp4" });
    for (const listener of windowListeners.get("message") ?? []) {
      listener({
        origin: "https://momento.dynacom.dev",
        source: fakeIframeWin,
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_lightbox",
          blob: videoBlob1,
          filename: "clip1.mp4",
        },
      });
    }
    await Promise.resolve();
    render("open blob video 1", { chatKey: "hq0:thr-2", threadId: "thr-2" });
    portalNodes.length = 0;
    render("blob video 1 ready", { chatKey: "hq0:thr-2", threadId: "thr-2" });
    assert.equal(createdUrls.length, 1);
    const vidCardKids = portalNodes.at(-1)?.node?.props?.children?.props?.children ?? [];
    const vidStageKids = vidCardKids.find((c) => c?.props?.className === "mo-preview-lightbox-stage")?.props?.children ?? vidCardKids;
    const vidEl = vidStageKids.find((c) => c?.type === "video");
    assert.equal(vidEl?.props?.controls, true);
    assert.equal(vidEl?.props?.playsInline, true);
    assert.equal(vidEl?.props?.className, "mo-preview-lightbox-video");
    assert.equal(vidEl?.props?.src, "blob:host/1");
    const vidFooter = portalNodes.at(-1)?.node?.props?.children?.props?.children?.find(
      (c) => c?.props?.className === "mo-preview-lightbox-footer",
    );
    const blobDlLink = vidFooter?.props?.children?.find((c) => c?.type === "a");
    assert.equal(blobDlLink?.props?.children, "Download", "blob URL must render Download link even on different window origin");
    assert.equal(blobDlLink?.props?.download, "clip1.mp4");
    assert.equal(blobDlLink?.props?.href, "blob:host/1");

    // Replace with second blob -> first object URL revoked
    const imgBlob2 = new Blob([new Uint8Array([4, 5, 6])], { type: "image/png" });
    for (const listener of windowListeners.get("message") ?? []) {
      listener({
        origin: "https://momento.dynacom.dev",
        source: fakeIframeWin,
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_lightbox",
          blob: imgBlob2,
        },
      });
    }
    await Promise.resolve();
    render("replace blob 2", { chatKey: "hq0:thr-2", threadId: "thr-2" });
    assert.ok(revokedUrls.includes("blob:host/1"), "first blob URL must be revoked on replacement");
    assert.equal(createdUrls.length, 2);

    // 3. available -> removed (and verifies second blob URL is revoked)
    render("available -> removed", { panels: [], panelsLoaded: true, chatKey: "hq0:thr-2", threadId: "thr-2" });
    render("after removed", { panels: [], panelsLoaded: true, chatKey: "hq0:thr-2", threadId: "thr-2" });
    assert.ok(revokedUrls.includes("blob:host/2"), "second blob URL must be revoked when panel removed");

    // HTML lightbox must not show Download button
    render("restore panel", { panels: [widgetPanel], panelsLoaded: true, chatKey: "hq0:thr-2", threadId: "thr-2" });
    for (const listener of windowListeners.get("message") ?? []) {
      listener({
        origin: "https://momento.dynacom.dev",
        source: fakeIframeWin,
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_lightbox",
          kind: "html",
          html: "<div>Preview</div>",
        },
      });
    }
    await Promise.resolve();
    portalNodes.length = 0;
    render("open html lightbox", { panels: [widgetPanel], panelsLoaded: true, chatKey: "hq0:thr-2", threadId: "thr-2" });
    const htmlFooter = portalNodes.at(-1)?.node?.props?.children?.props?.children?.find(
      (c) => c?.props?.className === "mo-preview-lightbox-footer",
    );
    assert.equal(htmlFooter, undefined, "html lightbox must not render Download button");

    hooks.cleanupAll();

    // Verify CSS video styling exists
    const css = fs.readFileSync(new URL("../src/native-bottom-pill.css", import.meta.url), "utf8");
    assert.match(css, /\.mo-preview-lightbox-video[\s\S]*?max-width\s*:\s*100%/);
    assert.match(css, /\.mo-preview-lightbox-video[\s\S]*?max-height\s*:/);
  } finally {
    globalThis.URL.createObjectURL = origCreateObjectURL;
    globalThis.URL.revokeObjectURL = origRevokeObjectURL;
    globalThis.window = origWindow;
    globalThis.document = origDocument;
  }
});

test("mo-iljuv3: lightbox keyboard navigation cycles Tab/Shift+Tab through Close, Video, and Download and allows Enter/Space on controls", async () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origCreateObjectURL = globalThis.URL.createObjectURL;
  const origRevokeObjectURL = globalThis.URL.revokeObjectURL;

  const fakeBody = { nodeName: "BODY", nodeType: 1 };
  const windowListeners = new Map();
  const fakeIframeWin = { postMessage() {} };
  const portalNodes = [];

  const makeEl = (tagName, attrs = {}) => {
    const el = {
      tagName: tagName.toUpperCase(),
      disabled: Boolean(attrs.disabled),
      tabIndex: attrs.tabIndex ?? 0,
      href: attrs.href ?? "",
      hasAttribute(name) {
        return name in attrs && attrs[name] !== false && attrs[name] !== undefined && attrs[name] !== null;
      },
      focus() {
        globalThis.document.activeElement = el;
      },
    };
    return el;
  };
  const closeEl = makeEl("button");
  const videoEl = makeEl("video", { controls: true });
  const downloadEl = makeEl("a", { href: "blob:host/video-1" });
  const backdropEl = makeEl("div");
  const focusableList = [closeEl, videoEl, downloadEl];
  const fakeDialog = {
    open: false,
    showModal() { this.open = true; },
    close() { this.open = false; },
    querySelectorAll() { return focusableList; },
    contains(target) { return focusableList.includes(target); },
  };

  globalThis.document = { body: fakeBody, activeElement: closeEl };
  globalThis.URL.createObjectURL = () => "blob:host/video-1";
  globalThis.URL.revokeObjectURL = () => {};
  globalThis.window = {
    location: { origin: "https://t3.dynacom.dev" },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    __T3_INFINITY_CONFIG__: { momentoUrl: "https://momento.dynacom.dev" },
  };

  try {
    const states = [];
    const refs = [];
    const effects = [];
    let stateIdx = 0;
    let refIdx = 0;
    let effectIdx = 0;
    const React = {
      useState(init) {
        const idx = stateIdx++;
        if (!(idx in states)) states[idx] = typeof init === "function" ? init() : init;
        return [states[idx], (next) => { states[idx] = typeof next === "function" ? next(states[idx]) : next; }];
      },
      useRef(init) {
        const idx = refIdx++;
        if (!(idx in refs)) refs[idx] = { current: init };
        return refs[idx];
      },
      useCallback(fn) { return fn; },
      useMemo(fn) { return fn(); },
      useSyncExternalStore(sub, get) { return get(); },
      useEffect(fn, deps) {
        const idx = effectIdx++;
        const prev = effects[idx];
        const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
          || deps.some((d, i) => !Object.is(d, prev.deps[i]));
        if (changed) {
          prev?.cleanup?.();
          const cleanup = fn();
          effects[idx] = { deps, cleanup: typeof cleanup === "function" ? cleanup : null };
        }
      },
    };
    const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
    const createPortal = (node, container) => {
      portalNodes.push({ node, container });
      return { type: "__PORTAL__", props: { node, container } };
    };
    const panel = {
      id: "momento",
      title: "Momento",
      url: "https://momento.dynacom.dev/embed/panel",
      widgetProtocol: true,
    };
    const render = () => {
      stateIdx = 0;
      refIdx = 0;
      effectIdx = 0;
      return RightPanelSurfaceFrame({
        React,
        jsx,
        createPortal,
        surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
        visible: true,
        chatKey: "hq0:thr-kbd",
        environmentId: "hq0",
        threadId: "thr-kbd",
        panels: [panel],
        panelsLoaded: true,
        theme: "dark",
      });
    };

    const tree = render();
    const children = Array.isArray(tree.props.children) ? tree.props.children : [tree.props.children];
    const iframe = children.find((c) => c?.type === "iframe");
    iframe.props.ref({ contentWindow: fakeIframeWin });

    for (const listener of windowListeners.get("message") ?? []) {
      listener({
        origin: "https://momento.dynacom.dev",
        source: fakeIframeWin,
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_lightbox",
          blob: new Blob([new Uint8Array([1, 2, 3])], { type: "video/mp4" }),
          filename: "clip.mp4",
        },
      });
    }
    await Promise.resolve();
    render();
    const dlgNode = portalNodes.at(-1)?.node;
    assert.ok(dlgNode, "expected dialog node");
    dlgNode.props.ref.current = fakeDialog;
    const cardKids = dlgNode.props.children.props.children;
    const topbarEl = cardKids.find((c) => c?.props?.className === "mo-preview-lightbox-topbar");
    const closeBtnNode = (topbarEl?.props?.children ?? cardKids).find((c) => c?.type === "button");
    closeBtnNode.props.ref.current = closeEl;
    render();

    const dispatchKey = (key, target, opts = {}) => {
      let prevented = false;
      let stopped = false;
      for (const listener of [...(windowListeners.get("keydown") ?? [])]) {
        listener({
          key,
          target,
          shiftKey: Boolean(opts.shiftKey),
          preventDefault() { prevented = true; },
          stopPropagation() { stopped = true; },
        });
      }
      return { prevented, stopped };
    };

    // (a) Tab cycles Close -> Video -> Download -> Close
    globalThis.document.activeElement = closeEl;
    assert.equal(dispatchKey("Tab", closeEl).prevented, true);
    assert.equal(globalThis.document.activeElement, videoEl);
    assert.equal(dispatchKey("Tab", videoEl).prevented, true);
    assert.equal(globalThis.document.activeElement, downloadEl);
    assert.equal(dispatchKey("Tab", downloadEl).prevented, true);
    assert.equal(globalThis.document.activeElement, closeEl);

    // Shift+Tab cycles backward: Close -> Download -> Video -> Close
    assert.equal(dispatchKey("Tab", closeEl, { shiftKey: true }).prevented, true);
    assert.equal(globalThis.document.activeElement, downloadEl);
    assert.equal(dispatchKey("Tab", downloadEl, { shiftKey: true }).prevented, true);
    assert.equal(globalThis.document.activeElement, videoEl);
    assert.equal(dispatchKey("Tab", videoEl, { shiftKey: true }).prevented, true);
    assert.equal(globalThis.document.activeElement, closeEl);

    // (b) Enter on Download link is not cancelled
    const enterDownload = dispatchKey("Enter", downloadEl);
    assert.equal(enterDownload.prevented, false, "Enter on Download link must not be cancelled");
    assert.equal(enterDownload.stopped, false);

    // (c) Space on <video> is not cancelled
    const spaceVideo = dispatchKey(" ", videoEl);
    assert.equal(spaceVideo.prevented, false, "Space on <video> must not be cancelled");
    assert.equal(spaceVideo.stopped, false);

    // Space/Enter on non-focusable backdrop is still cancelled
    const spaceBackdrop = dispatchKey(" ", backdropEl);
    assert.equal(spaceBackdrop.prevented, true, "Space on backdrop must be cancelled");

    for (const e of effects) e?.cleanup?.();
  } finally {
    globalThis.URL.createObjectURL = origCreateObjectURL;
    globalThis.URL.revokeObjectURL = origRevokeObjectURL;
    globalThis.window = origWindow;
    globalThis.document = origDocument;
  }
});

test("mo-vwbcks: RightPanelSurfaceFrame image lightbox clamps pan using untransformed dimensions, attaches non-passive wheel listener, guards modifier zoom keys, and clears backdrop-suppress flag", () => {
  const windowListeners = new Map();
  const fakeIframeWin = { postMessage() {} };
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origCreateObjectURL = globalThis.URL.createObjectURL;
  const origRevokeObjectURL = globalThis.URL.revokeObjectURL;

  const docBody = { nodeType: 1 };
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
  };
  globalThis.document = {
    body: docBody,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
  };

  function findNode(node, predicate) {
    if (!node || typeof node !== "object") return null;
    if (predicate(node)) return node;
    const ch = node.props?.children;
    if (Array.isArray(ch)) {
      for (const item of ch) {
        const found = findNode(item, predicate);
        if (found) return found;
      }
    } else if (ch) {
      return findNode(ch, predicate);
    }
    return null;
  }

  try {
    const portalNodes = [];
    const states = [];
    const refs = [];
    const effects = [];
    let stateIdx = 0;
    let refIdx = 0;
    let effectIdx = 0;
    const React = {
      useState(init) {
        const idx = stateIdx++;
        if (!(idx in states)) states[idx] = typeof init === "function" ? init() : init;
        return [states[idx], (next) => { states[idx] = typeof next === "function" ? next(states[idx]) : next; }];
      },
      useRef(init) {
        const idx = refIdx++;
        if (!(idx in refs)) refs[idx] = { current: init };
        return refs[idx];
      },
      useCallback(fn) { return fn; },
      useMemo(fn) { return fn(); },
      useSyncExternalStore(_sub, get) { return get(); },
      useEffect(fn, deps) {
        const idx = effectIdx++;
        const prev = effects[idx];
        const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
          || deps.some((d, i) => !Object.is(d, prev.deps[i]));
        if (changed) {
          prev?.cleanup?.();
          const cleanup = fn();
          effects[idx] = { deps, cleanup: typeof cleanup === "function" ? cleanup : null };
        }
      },
    };
    const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
    const createPortal = (node, container) => {
      portalNodes.push({ node, container });
      return { type: "__PORTAL__", props: { node, container } };
    };
    const panel = {
      id: "momento",
      title: "Momento",
      url: "https://momento.dynacom.dev/embed/panel",
      widgetProtocol: true,
    };
    const render = () => {
      portalNodes.length = 0;
      stateIdx = 0;
      refIdx = 0;
      effectIdx = 0;
      return RightPanelSurfaceFrame({
        React,
        jsx,
        createPortal,
        surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
        visible: true,
        chatKey: "hq0:thr-zoom",
        environmentId: "hq0",
        threadId: "thr-zoom",
        panels: [panel],
        panelsLoaded: true,
        theme: "dark",
      });
    };

    const tree = render();
    const children = Array.isArray(tree.props.children) ? tree.props.children : [tree.props.children];
    const iframe = children.find((c) => c?.type === "iframe");
    iframe.props.ref({ contentWindow: fakeIframeWin });

    for (const listener of windowListeners.get("message") ?? []) {
      listener({
        origin: "https://momento.dynacom.dev",
        source: fakeIframeWin,
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_lightbox",
          src: "https://momento.dynacom.dev/api/attachment/shot.png",
          kind: "image",
          alt: "Screenshot",
        },
      });
    }

    // Open the lightbox via postMessage, then render with refs populated before effects flush (matching React commit order).
    const deferredEffects = [];
    React.useEffect = (fn, deps) => {
      const idx = effectIdx++;
      const prev = effects[idx];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) {
        deferredEffects.push(() => {
          prev?.cleanup?.();
          const cleanup = fn();
          effects[idx] = { deps, cleanup: typeof cleanup === "function" ? cleanup : null };
        });
      }
    };
    const flushEffects = () => {
      while (deferredEffects.length > 0) {
        const job = deferredEffects.shift();
        job();
      }
    };

    render();
    let dialogEl = portalNodes.map((p) => p.node).find((n) => n?.type === "dialog");
    assert.ok(dialogEl, "image lightbox dialog should render");

    let viewportNode = findNode(dialogEl, (n) => n.props?.className?.includes("mo-preview-lightbox-viewport"));
    let imgNode = findNode(dialogEl, (n) => n.type === "img");
    assert.ok(viewportNode, "viewport node must exist");
    assert.ok(imgNode, "image node must exist");
    assert.equal(viewportNode.props.onWheel, undefined, "viewport must not use passive React onWheel");

    // Mock untransformed viewport/image (400x300) and a scaled image rect (1000x750 at 2.5x).
    const vpWheelHandlers = [];
    const vpWheelOptions = [];
    const fakeViewportEl = {
      clientWidth: 400,
      clientHeight: 300,
      getBoundingClientRect: () => ({ left: 100, top: 50, width: 400, height: 300 }),
      addEventListener(type, fn, opts) {
        if (type === "wheel") {
          vpWheelHandlers.push(fn);
          vpWheelOptions.push(opts);
        }
      },
      removeEventListener(type, fn) {
        if (type === "wheel") {
          const idx = vpWheelHandlers.indexOf(fn);
          if (idx >= 0) vpWheelHandlers.splice(idx, 1);
        }
      },
    };
    const fakeImgEl = {
      offsetWidth: 400,
      offsetHeight: 300,
      getBoundingClientRect: () => ({ left: -200, top: -175, width: 1000, height: 750 }),
      setPointerCapture() {},
      releasePointerCapture() {},
    };
    viewportNode.props.ref.current = fakeViewportEl;
    imgNode.props.ref.current = fakeImgEl;

    flushEffects();
    assert.equal(vpWheelHandlers.length, 1, "native wheel listener should attach to viewport ref");
    assert.equal(vpWheelOptions[0]?.passive, false, "wheel listener must be non-passive");

    // Ctrl+ / Meta- / Alt+0 must be ignored so browser zoom shortcuts still work.
    const dispatchKey = (key, mods = {}) => {
      let prevented = false;
      const ev = {
        key,
        ...mods,
        preventDefault() { prevented = true; },
        stopPropagation() {},
      };
      for (const listener of windowListeners.get("keydown") ?? []) listener(ev);
      return prevented;
    };
    assert.equal(dispatchKey("+", { ctrlKey: true }), false);
    assert.equal(dispatchKey("-", { metaKey: true }), false);
    assert.equal(dispatchKey("0", { altKey: true }), false);

    // Double-click zooms to 2.5x.
    imgNode.props.onDoubleClick({
      clientX: 300,
      clientY: 200,
      currentTarget: fakeImgEl,
      preventDefault() {},
      stopPropagation() {},
    });
    render();
    dialogEl = portalNodes.map((p) => p.node).find((n) => n?.type === "dialog");
    imgNode = findNode(dialogEl, (n) => n.type === "img");
    assert.equal(dialogEl.props["data-t3-pill-lightbox-zoom"], "250%");

    // Drag far beyond bounds: maxOffsetX = (2.5 - 1) * 400 / 2 = 300, maxOffsetY = (2.5 - 1) * 300 / 2 = 225.
    imgNode.props.onPointerDown({
      pointerId: 1,
      button: 0,
      clientX: 300,
      clientY: 200,
      currentTarget: fakeImgEl,
      preventDefault() {},
      stopPropagation() {},
    });
    imgNode.props.onPointerMove({
      pointerId: 1,
      clientX: 2000,
      clientY: -2000,
      currentTarget: fakeImgEl,
    });
    render();
    dialogEl = portalNodes.map((p) => p.node).find((n) => n?.type === "dialog");
    imgNode = findNode(dialogEl, (n) => n.type === "img");
    assert.equal(
      imgNode.props.style.transform,
      "translate3d(300.00px, -225.00px, 0px) scale(2.5000)",
      "pan limits must use untransformed 400x300 dimensions, not scaled 1000x750 rect",
    );

    // Finish drag (sets suppress flag), then start another pointerDown (must clear suppress flag).
    imgNode.props.onPointerUp({ pointerId: 1, currentTarget: fakeImgEl });
    imgNode.props.onPointerDown({
      pointerId: 2,
      button: 0,
      clientX: 300,
      clientY: 200,
      currentTarget: fakeImgEl,
      preventDefault() {},
      stopPropagation() {},
    });
    imgNode.props.onPointerUp({ pointerId: 2, currentTarget: fakeImgEl });
    dialogEl.props.onClick({ stopPropagation() {} });
    render();
    dialogEl = portalNodes.map((p) => p.node).find((n) => n?.type === "dialog");
    assert.equal(dialogEl, undefined, "next backdrop click must close lightbox after suppress flag is cleared");

    // Cleanup removes wheel listener.
    for (const e of effects) e?.cleanup?.();
    assert.equal(vpWheelHandlers.length, 0, "wheel listener must be removed on cleanup");
  } finally {
    globalThis.URL.createObjectURL = origCreateObjectURL;
    globalThis.URL.revokeObjectURL = origRevokeObjectURL;
    globalThis.window = origWindow;
    globalThis.document = origDocument;
  }
});

test("right-panel lightbox attaches non-passive wheel listener for blob images and clears pan suppress on card click", () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origCreateObjectURL = globalThis.URL.createObjectURL;
  const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
  const windowListeners = new Map();
  const fakeIframeWin = { postMessage() {} };
  const fakeBody = { nodeType: 1 };
  globalThis.URL.createObjectURL = () => "blob:https://t3.local/r2-shot";
  globalThis.URL.revokeObjectURL = () => {};
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
  };
  globalThis.document = {
    body: fakeBody,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
  };

  const findNode = (node, predicate) => {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) {
      for (const child of node) {
        const match = findNode(child, predicate);
        if (match) return match;
      }
      return null;
    }
    if (predicate(node)) return node;
    return findNode(node.props?.children, predicate);
  };

  try {
    const states = [];
    const refs = [];
    const effects = [];
    const callbacks = [];
    let stateIdx = 0;
    let refIdx = 0;
    let effectIdx = 0;
    let cbIdx = 0;
    let dirty = false;
    let jobs = [];
    const portalNodes = [];
    const sameDeps = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
    const vpWheelHandlers = [];
    const vpWheelOptions = [];
    const fakeViewportEl = {
      clientWidth: 400,
      clientHeight: 300,
      getBoundingClientRect: () => ({ left: 100, top: 50, width: 400, height: 300 }),
      addEventListener(type, fn, opts) {
        if (type === "wheel") {
          vpWheelHandlers.push(fn);
          vpWheelOptions.push(opts);
        }
      },
      removeEventListener(type, fn) {
        if (type === "wheel") {
          const idx = vpWheelHandlers.indexOf(fn);
          if (idx >= 0) {
            vpWheelHandlers.splice(idx, 1);
            vpWheelOptions.splice(idx, 1);
          }
        }
      },
    };
    const fakeImgEl = {
      offsetWidth: 400,
      offsetHeight: 300,
      getBoundingClientRect: () => ({ left: 100, top: 50, width: 400, height: 300 }),
      setPointerCapture() {},
      releasePointerCapture() {},
    };
    let lastVpRef = null;

    const React = {
      useState(init) {
        const idx = stateIdx++;
        if (!(idx in states)) states[idx] = typeof init === "function" ? init() : init;
        return [
          states[idx],
          (next) => {
            const val = typeof next === "function" ? next(states[idx]) : next;
            if (!Object.is(val, states[idx])) {
              states[idx] = val;
              dirty = true;
            }
          },
        ];
      },
      useRef(init) {
        const idx = refIdx++;
        if (!(idx in refs)) refs[idx] = { current: init };
        return refs[idx];
      },
      useCallback(fn, deps) {
        const idx = cbIdx++;
        if (!callbacks[idx] || !sameDeps(deps, callbacks[idx].deps)) {
          callbacks[idx] = { fn, deps };
        }
        return callbacks[idx].fn;
      },
      useMemo(fn) { return fn(); },
      useSyncExternalStore(_sub, get) { return get(); },
      useEffect(fn, deps) {
        const idx = effectIdx++;
        const prev = effects[idx];
        const changed = !prev || !deps || !prev.deps || !sameDeps(deps, prev.deps);
        if (changed) {
          jobs.push(() => {
            prev?.cleanup?.();
            const cleanup = fn();
            effects[idx] = { deps, cleanup: typeof cleanup === "function" ? cleanup : null };
          });
        }
      },
    };
    const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
    const createPortal = (node, container) => {
      portalNodes.push({ node, container });
      return { type: "__PORTAL__", props: { node, container } };
    };
    const panel = {
      id: "momento",
      title: "Momento",
      url: "https://momento.dynacom.dev/embed/panel",
      widgetProtocol: true,
    };

    const renderOnce = () => {
      portalNodes.length = 0;
      stateIdx = 0;
      refIdx = 0;
      effectIdx = 0;
      cbIdx = 0;
      jobs = [];
      dirty = false;
      const tree = RightPanelSurfaceFrame({
        React,
        jsx,
        createPortal,
        surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
        visible: true,
        chatKey: "hq0:thr-r2",
        environmentId: "hq0",
        threadId: "thr-r2",
        panels: [panel],
        panelsLoaded: true,
        theme: "dark",
      });
      const dialogEl = portalNodes.map((p) => p.node).find((n) => n?.type === "dialog");
      const vpNode = dialogEl && findNode(dialogEl, (n) => String(n.props?.className ?? "").includes("mo-preview-lightbox-viewport"));
      const imgNode = dialogEl && findNode(dialogEl, (n) => n.type === "img");
      if (vpNode) {
        lastVpRef = vpNode.props.ref;
        lastVpRef.current = fakeViewportEl;
        if (imgNode?.props?.ref) imgNode.props.ref.current = fakeImgEl;
      } else if (lastVpRef) {
        lastVpRef.current = null;
      }
      for (const job of jobs) job();
      return tree;
    };

    const settle = () => {
      let tree;
      let i = 0;
      do {
        tree = renderOnce();
      } while (dirty && ++i < 20);
      return tree;
    };

    const tree = settle();
    const iframe = findNode(tree, (n) => n.type === "iframe");
    iframe.props.ref({ contentWindow: fakeIframeWin });

    for (const listener of windowListeners.get("message") ?? []) {
      listener({
        origin: "https://momento.dynacom.dev",
        source: fakeIframeWin,
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_lightbox",
          kind: "image",
          alt: "Blob screenshot",
          blob: new Blob([new Uint8Array(8)], { type: "image/png" }),
          filename: "shot.png",
        },
      });
    }
    settle();

    let dialogEl = portalNodes.map((p) => p.node).find((n) => n?.type === "dialog");
    let imgNode = findNode(dialogEl, (n) => n.type === "img");
    assert.equal(imgNode.props.src, "blob:https://t3.local/r2-shot", "blob object URL should resolve");
    assert.equal(vpWheelHandlers.length, 1, "non-passive wheel listener must attach once blob object URL resolves");
    assert.equal(vpWheelOptions[0]?.passive, false, "blob wheel listener must be non-passive");

    // Wheel zoom in should update lightbox zoom state.
    let wheelPrevented = false;
    vpWheelHandlers[0]({
      deltaY: -100,
      clientX: 300,
      clientY: 200,
      preventDefault() { wheelPrevented = true; },
      stopPropagation() {},
    });
    settle();
    dialogEl = portalNodes.map((p) => p.node).find((n) => n?.type === "dialog");
    assert.equal(wheelPrevented, true, "wheel zoom should preventDefault");
    assert.notEqual(dialogEl.props["data-t3-pill-lightbox-zoom"], "100%", "wheel zoom should increase zoom scale above 100%");

    // S4: pan, release over image, click bubbles to card (stopPropagation), then backdrop click closes on FIRST click.
    imgNode = findNode(dialogEl, (n) => n.type === "img");
    const ev = (extra) => ({
      pointerId: 1,
      button: 0,
      clientX: 300,
      clientY: 200,
      currentTarget: fakeImgEl,
      preventDefault() {},
      stopPropagation() {},
      ...extra,
    });
    imgNode.props.onPointerDown(ev());
    imgNode.props.onPointerMove(ev({ clientX: 350 }));
    imgNode.props.onPointerUp(ev({ clientX: 350 }));

    let cardStopped = false;
    const cardEl = dialogEl.props.children;
    cardEl.props.onClick({ stopPropagation() { cardStopped = true; } });
    settle();
    assert.equal(cardStopped, true, "card click should stop propagation");

    dialogEl = portalNodes.map((p) => p.node).find((n) => n?.type === "dialog");
    assert.ok(dialogEl, "card click itself must not close lightbox");
    dialogEl.props.onClick({ stopPropagation() {} });
    settle();
    dialogEl = portalNodes.map((p) => p.node).find((n) => n?.type === "dialog");
    assert.equal(dialogEl, undefined, "first backdrop click after pan+card click must close lightbox");

    for (const e of effects) e?.cleanup?.();
    assert.equal(vpWheelHandlers.length, 0, "wheel listener must be removed on cleanup");
  } finally {
    globalThis.URL.createObjectURL = origCreateObjectURL;
    globalThis.URL.revokeObjectURL = origRevokeObjectURL;
    globalThis.window = origWindow;
    globalThis.document = origDocument;
  }
});
