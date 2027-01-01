import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  DEFAULT_BYPASS_BEFORE_UNLOAD_MS,
  DEFAULT_CHUNK_RELOAD_COOLDOWN_MS,
  DEFAULT_DOUBLE_UNLOAD_WINDOW_MS,
  DEFAULT_EXECUTE_RELOAD_BYPASS_MS,
  DEFAULT_VERSION_FETCH_TIMEOUT_MS,
  FLOATING_EDGE_INSET_PX,
  FLOATING_TOP_OFFSET_PX,
  FLOATING_TOP_RIGHT_OFFSET_PX,
  RELOAD_BANNER_ID,
  SIDEBAR_ANCHOR_INSET_PX,
  allowChunkReload,
  collectComposerEditors,
  computeFloatingPlacement,
  createInfinityLogoElement,
  createReloadGuard,
  findLeftSidebarAnchor,
  hasActiveVoiceDomIndicator,
  hasUnsentChatComposerText,
  hasUnsentComposerText,
  isChatComposerElement,
  isDesktopApp,
  isExplicitReloadOrCloseShortcut,
  readEditorText,
  readEmbeddedBuildVersion,
  retryTransientImport,
} from "../src/reload-guard.mjs";
import {
  acquireVoiceSession,
  hasActiveVoiceSession,
  resetTrackedVoiceSessionsForTests,
} from "../src/voice-reconnect.mjs";

function makeFakeElement({
  tagName = "DIV",
  value = "",
  textContent = "",
  className = "",
  attrs = {},
  isContentEditable = false,
  hidden = false,
  inert = false,
  disabled = false,
  readOnly = false,
  closestMatches = {},
} = {}) {
  const listeners = new Map();
  const children = [];
  const el = {
    tagName,
    value,
    textContent,
    className,
    isContentEditable,
    hidden,
    inert,
    disabled,
    readOnly,
    children,
    parentNode: null,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    setAttribute(name, val) {
      attrs[name] = String(val);
    },
    closest(selector) {
      for (const [key, match] of Object.entries(closestMatches)) {
        if (selector.includes(key)) return match;
      }
      return null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    click() {
      for (const fn of listeners.get("click") ?? []) fn({ target: el });
    },
    appendChild(child) {
      child.parentNode = el;
      children.push(child);
      return child;
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
    },
  };
  return el;
}

function makeFakeDom({ editors = [], voiceIndicators = [], activeElement = null } = {}) {
  const docListeners = new Map();
  const winListeners = new Map();
  const body = makeFakeElement({ tagName: "BODY" });

  const documentImpl = {
    body,
    activeElement,
    createElement(tag) {
      return makeFakeElement({ tagName: tag.toUpperCase() });
    },
    querySelectorAll(selector) {
      if (selector.includes("speech") || selector.includes("aria-pressed")) {
        return voiceIndicators;
      }
      if (selector.includes("composer") || selector.includes("textbox") || selector.includes("textarea") || selector.includes("lexical") || selector.includes("split-chat")) {
        return editors;
      }
      return [];
    },
    querySelector(selector) {
      if (selector.includes("speech") || selector.includes("aria-pressed")) {
        return voiceIndicators[0] ?? null;
      }
      return null;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type, event) {
      for (const fn of docListeners.get(type) ?? []) fn(event);
    },
  };

  let reloadCount = 0;
  const windowImpl = {
    location: {
      reload() {
        reloadCount += 1;
      },
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatch(type, event) {
      for (const fn of winListeners.get(type) ?? []) fn(event);
    },
    get reloadCount() {
      return reloadCount;
    },
  };

  return { documentImpl, windowImpl, body };
}

function makeFakeClock(initialNow = 1000) {
  let currentNow = initialNow;
  let nextId = 1;
  const timeouts = new Map();
  const intervals = new Map();

  return {
    now: () => currentNow,
    setTimeoutImpl(fn, ms) {
      const id = nextId++;
      timeouts.set(id, { fn, at: currentNow + ms });
      return id;
    },
    clearTimeoutImpl(id) {
      timeouts.delete(id);
    },
    setIntervalImpl(fn, ms) {
      const id = nextId++;
      intervals.set(id, { fn, every: ms, nextAt: currentNow + ms });
      return id;
    },
    clearIntervalImpl(id) {
      intervals.delete(id);
    },
    advance(ms) {
      const target = currentNow + ms;
      while (true) {
        let nextTime = Infinity;
        let nextKind = null;
        let nextKey = null;
        for (const [id, item] of timeouts) {
          if (item.at <= target && item.at < nextTime) {
            nextTime = item.at;
            nextKind = "timeout";
            nextKey = id;
          }
        }
        for (const [id, item] of intervals) {
          if (item.nextAt <= target && item.nextAt < nextTime) {
            nextTime = item.nextAt;
            nextKind = "interval";
            nextKey = id;
          }
        }
        if (nextKind === null) break;
        currentNow = nextTime;
        if (nextKind === "timeout") {
          const item = timeouts.get(nextKey);
          timeouts.delete(nextKey);
          item.fn();
        } else {
          const item = intervals.get(nextKey);
          item.nextAt = currentNow + item.every;
          item.fn();
        }
      }
      currentNow = target;
    },
  };
}

test("voice-reconnect tracks active and retryable voice sessions globally", () => {
  resetTrackedVoiceSessionsForTests();
  const sessions = new Map();
  const listeners = new Set();
  const subs = new Set();
  const session = {
    key: { prepared: { id: 1 }, grantId: "g1", cloudProvider: "openai", cloudModel: "whisper", onDevice: false },
    state: { phase: "recording" },
    disposed: false,
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    dispose() {
      this.disposed = true;
    },
  };

  assert.equal(hasActiveVoiceSession(), false);
  const release = acquireVoiceSession(sessions, listeners, session.key, () => session);
  assert.equal(hasActiveVoiceSession(), true);

  session.state = { phase: "transcribing" };
  assert.equal(hasActiveVoiceSession(), true);

  session.state = { phase: "error", errorCode: "transcription-failed" };
  assert.equal(hasActiveVoiceSession(), true);

  session.state = { phase: "idle" };
  assert.equal(hasActiveVoiceSession(), false);

  release();
  assert.equal(hasActiveVoiceSession(), false);
  resetTrackedVoiceSessionsForTests();
});

test("reload guard never auto-reloads by default even when idle and shows popup", () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const clock = makeFakeClock();
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    idleReloadDelayMs: 2000,
    pollIntervalMs: 500,
    ...clock,
  });
  guard.install();

  let ran = 0;
  const res = guard.requestReload(() => {
    ran += 1;
    return true;
  });
  assert.equal(res.reloaded, false);
  assert.equal(res.deferred, true);
  assert.equal(res.blockReason, null);
  assert.equal(ran, 0);
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].id, RELOAD_BANNER_ID);
  assert.equal(body.children[0].children[0].children[0].textContent, "New version available");
  assert.equal(body.children[0].children[1].children[0].textContent, "Reload");

  // Even after a long idle period, no automatic reload occurs.
  clock.advance(60_000);
  assert.equal(ran, 0);
  assert.equal(body.children.length, 1);
  guard.uninstall();
});

test("mo-vavexl: reload guard ignores autoReload: true and only reloads on explicit Reload click", () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const clock = makeFakeClock();
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    idleReloadDelayMs: 1000,
    pollIntervalMs: 500,
    ...clock,
  });
  guard.install();

  let ran = 0;
  const res = guard.requestReload(() => {
    ran += 1;
    return true;
  }, { autoReload: true });
  assert.equal(res.reloaded, false);
  assert.equal(res.deferred, true);
  assert.equal(res.blockReason, null);
  assert.equal(ran, 0);
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].id, RELOAD_BANNER_ID);
  assert.equal(body.children[0].children[0].children[0].textContent, "New version available");
  assert.equal(body.children[0].children[1].children[0].textContent, "Reload");

  clock.advance(60_000);
  assert.equal(ran, 0);
  assert.equal(body.children.length, 1);

  // Explicit user click on Reload runs immediately.
  body.children[0].children[1].children[0].click();
  assert.equal(ran, 1);
  assert.equal(body.children.length, 0);
  guard.uninstall();
});

test("mo-vavexl: reload guard stays deferred after voice input ends even when autoReload: true is passed", () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const clock = makeFakeClock();
  let voiceActive = true;
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => voiceActive,
    idleReloadDelayMs: 2000,
    pollIntervalMs: 500,
    ...clock,
  });
  guard.install();

  let ran = 0;
  const res = guard.requestReload(() => {
    ran += 1;
    return true;
  }, { autoReload: true });
  assert.equal(res.reloaded, false);
  assert.equal(res.deferred, true);
  assert.equal(res.blockReason, "voice");
  assert.equal(ran, 0);
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].id, RELOAD_BANNER_ID);

  // Stays blocked while voice remains active.
  clock.advance(5000);
  assert.equal(ran, 0);

  // Voice ends -> banner updates to idle copy, still NEVER auto-reloads.
  voiceActive = false;
  clock.advance(60_000);
  assert.equal(ran, 0);
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].children[0].children[1].textContent, "Reload to load the latest version.");

  // Explicit click reloads.
  body.children[0].children[1].children[0].click();
  assert.equal(ran, 1);
  assert.equal(body.children.length, 0);
  guard.uninstall();
});

test("mo-vavexl: reload guard tracks composer draft/typing and never auto-reloads even when autoReload: true is passed", () => {
  const composer = makeFakeElement({
    tagName: "DIV",
    isContentEditable: true,
    textContent: "Draft prompt in progress",
    attrs: { contenteditable: "true", role: "textbox" },
    closestMatches: { composer: true },
  });
  const { documentImpl, windowImpl, body } = makeFakeDom({
    editors: [composer],
    activeElement: composer,
  });
  const clock = makeFakeClock();
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    typingGraceMs: 10_000,
    idleReloadDelayMs: 2_000,
    pollIntervalMs: 500,
    ...clock,
  });
  guard.install();

  let ran = 0;
  const res = guard.requestReload(() => {
    ran += 1;
    return true;
  }, { autoReload: true });
  assert.equal(res.deferred, true);
  assert.equal(res.blockReason, "draft");
  assert.equal(ran, 0);

  // User clears composer and resumes typing -> blockReason tracks typing.
  composer.textContent = "";
  clock.advance(1000);
  assert.equal(ran, 0);
  documentImpl.dispatch("keydown", { target: composer, key: "a" });
  clock.advance(2500);
  assert.equal(ran, 0);
  assert.equal(guard.getBlockReason(), "typing");

  // Even after typing grace expires, NO auto-reload occurs.
  clock.advance(60_000);
  assert.equal(ran, 0);
  assert.equal(guard.getBlockReason(), null);
  assert.equal(body.children.length, 1);

  // Only manual Reload click runs it.
  body.children[0].children[1].children[0].click();
  assert.equal(ran, 1);
  assert.equal(body.children.length, 0);
  guard.uninstall();
});

test("reload guard supports manual Reload now and Dismiss banner buttons", () => {
  const composer = makeFakeElement({
    tagName: "TEXTAREA",
    value: "Unsent text",
  });
  const { documentImpl, windowImpl, body } = makeFakeDom({ editors: [composer] });
  const clock = makeFakeClock();
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    ...clock,
  });
  guard.install();

  let ran = 0;
  guard.requestReload(() => {
    ran += 1;
    return true;
  });
  const banner = body.children[0];
  const actions = banner.children[1];
  const reloadBtn = actions.children[0];
  const dismissBtn = actions.children[1];

  // Dismiss hides banner and cancels automatic reload even when composer becomes empty.
  dismissBtn.click();
  assert.equal(body.children.length, 0);
  composer.value = "";
  clock.advance(5000);
  assert.equal(ran, 0);

  // A new reload request shows the banner again; clicking Reload now runs immediately.
  composer.value = "Another draft";
  guard.requestReload(() => {
    ran += 1;
    return true;
  });
  const banner2 = body.children[0];
  banner2.children[1].children[0].click();
  assert.equal(ran, 1);
  assert.equal(body.children.length, 0);
  guard.uninstall();
});

test("beforeunload guard prompts only while voice or draft is active, not when idle or reloading manually", () => {
  const composer = makeFakeElement({ tagName: "TEXTAREA", value: "" });
  const { documentImpl, windowImpl } = makeFakeDom({ editors: [composer] });
  let voiceActive = false;
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => voiceActive,
  });
  guard.install();

  // Idle -> does not prevent unload.
  const idleEvent = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  windowImpl.dispatch("beforeunload", idleEvent);
  assert.equal(idleEvent.defaultPrevented, false);

  // Voice active -> prevents unload.
  voiceActive = true;
  const voiceEvent = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  windowImpl.dispatch("beforeunload", voiceEvent);
  assert.equal(voiceEvent.defaultPrevented, true);
  assert.equal(voiceEvent.returnValue, "");

  // Unsent draft -> prevents unload.
  voiceActive = false;
  composer.value = "unsent";
  const draftEvent = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  windowImpl.dispatch("beforeunload", draftEvent);
  assert.equal(draftEvent.defaultPrevented, true);

  // Deliberate manual "Reload now" bypasses beforeunload so it does not double-prompt.
  guard.requestReload(() => {
    const manualEvent = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    windowImpl.dispatch("beforeunload", manualEvent);
    assert.equal(manualEvent.defaultPrevented, false);
    return true;
  });
  guard.triggerPendingReloadNow();
  guard.uninstall();
});

test("editor and voice DOM helpers ignore zero-width spaces, hidden editors, and xterm helper textareas", () => {
  const zwspEditor = makeFakeElement({
    tagName: "DIV",
    isContentEditable: true,
    textContent: "\u200B  \n ",
    attrs: { contenteditable: "true" },
  });
  const xtermTextarea = makeFakeElement({
    tagName: "TEXTAREA",
    value: "terminal buffer",
    className: "xterm-helper-textarea",
  });
  const hiddenComposer = makeFakeElement({
    tagName: "TEXTAREA",
    value: "hidden pane",
    hidden: true,
  });
  const { documentImpl } = makeFakeDom({
    editors: [zwspEditor, xtermTextarea, hiddenComposer],
    voiceIndicators: [makeFakeElement({ tagName: "BUTTON", attrs: { "aria-pressed": "true" } })],
  });

  assert.equal(readEditorText(zwspEditor), "");
  assert.equal(hasUnsentComposerText(documentImpl), false);
  assert.equal(hasActiveVoiceDomIndicator(documentImpl), true);
});

test("reload-guard.css constrains banner width and wrapping for desktop and 360px mobile", () => {
  const css = readFileSync(new URL("../src/reload-guard.css", import.meta.url), "utf8");
  assert.match(css, /left:\s*12px/);
  assert.match(css, /bottom:\s*12px/);
  assert.match(css, /max-width:\s*calc\(100vw - 24px\)/);
  assert.match(css, /min-width:\s*0/);
  assert.match(css, /overflow-x:\s*clip/);
  assert.match(css, /overflow-wrap:\s*anywhere/);
  assert.match(css, /@media\s*\(max-width:\s*768px\)/);
  assert.match(css, /@media\s*\(max-width:\s*480px\)/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});

test("xterm helper textarea and non-composer controls inside split panes never trip typing guard", () => {
  const xtermTextarea = makeFakeElement({
    tagName: "TEXTAREA",
    value: "",
    className: "xterm-helper-textarea",
    closestMatches: { "data-t3-split-chat": true },
  });
  const splitButton = makeFakeElement({
    tagName: "BUTTON",
    closestMatches: { "data-t3-split-chat": true },
  });
  const { documentImpl, windowImpl } = makeFakeDom({
    editors: [xtermTextarea],
    activeElement: xtermTextarea,
  });
  const clock = makeFakeClock();
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    ...clock,
  });
  guard.install();

  documentImpl.dispatch("keydown", { target: xtermTextarea, key: "x" });
  documentImpl.dispatch("input", { target: xtermTextarea });
  assert.equal(guard.getBlockReason(), null);

  documentImpl.activeElement = splitButton;
  documentImpl.dispatch("keydown", { target: splitButton, key: "Enter" });
  assert.equal(guard.getBlockReason(), null);

  let ran = 0;
  const res = guard.requestReload(() => {
    ran += 1;
    return true;
  }, { autoReload: true });
  assert.equal(res.reloaded, false);
  assert.equal(res.deferred, true);
  assert.equal(res.blockReason, null);
  assert.equal(ran, 0);
  guard.uninstall();
});

test("hasActiveVoiceDomIndicator checks all matches so a hidden split pane cannot mask a visible active indicator", () => {
  const hiddenIndicator = makeFakeElement({
    tagName: "BUTTON",
    hidden: true,
    attrs: { "data-speech-state": "recording" },
  });
  const visibleIndicator = makeFakeElement({
    tagName: "BUTTON",
    hidden: false,
    attrs: { "data-speech-state": "recording" },
  });
  const { documentImpl } = makeFakeDom({
    voiceIndicators: [hiddenIndicator, visibleIndicator],
  });

  // Even though querySelector would return the hidden first match, querySelectorAll finds the visible one.
  assert.equal(hasActiveVoiceDomIndicator(documentImpl), true);
});

test("manual Reload now falls back to window.location.reload when deferred run() returns false", () => {
  const composer = makeFakeElement({ tagName: "TEXTAREA", value: "Unsent text" });
  const { documentImpl, windowImpl, body } = makeFakeDom({ editors: [composer] });
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
  });
  guard.install();

  let runCalls = 0;
  guard.requestReload(() => {
    runCalls += 1;
    // Simulate sessionStorage["t3code:chunk-load-reloaded"] already set from a prior deploy.
    return false;
  });

  assert.equal(body.children.length, 1);
  const reloadBtn = body.children[0].children[1].children[0];
  reloadBtn.click();

  assert.equal(runCalls, 1);
  assert.equal(windowImpl.reloadCount, 1);
  assert.equal(body.children.length, 0);
  guard.uninstall();
});

test("mo-9lgv8c: allowChunkReload enforces cooldown, deduplicates same failing chunk key, and ignores legacy static version strings", () => {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  let reloads = 0;
  let clock = 100_000;

  // Legacy static version string from upstream 0.1.17 must NOT permanently block future rollouts.
  storage.setItem("t3code:chunk-load-reloaded", "0.1.17-static");
  assert.equal(
    allowChunkReload(() => storage, () => { reloads += 1; }, "t3code:chunk-load-reloaded", {
      cooldownMs: DEFAULT_CHUNK_RELOAD_COOLDOWN_MS,
      now: () => clock,
      chunkKey: new Error("Failed to fetch dynamically imported module: https://t3.dynacom.dev/assets/DiffPanel-v1.js"),
    }),
    true,
  );
  assert.equal(reloads, 1);

  // Within cooldown window -> suppressed even for a different chunk.
  clock += 5_000;
  assert.equal(
    allowChunkReload(() => storage, () => { reloads += 1; }, "t3code:chunk-load-reloaded", {
      cooldownMs: DEFAULT_CHUNK_RELOAD_COOLDOWN_MS,
      now: () => clock,
      chunkKey: new Error("Failed to fetch dynamically imported module: https://t3.dynacom.dev/assets/FilesPanel-v1.js"),
    }),
    false,
  );
  assert.equal(reloads, 1);

  // After cooldown expires -> the SAME failing chunk must NOT trigger a reload loop!
  clock += DEFAULT_CHUNK_RELOAD_COOLDOWN_MS;
  assert.equal(
    allowChunkReload(() => storage, () => { reloads += 1; }, "t3code:chunk-load-reloaded", {
      cooldownMs: DEFAULT_CHUNK_RELOAD_COOLDOWN_MS,
      now: () => clock,
      chunkKey: new Error("Failed to fetch dynamically imported module: https://t3.dynacom.dev/assets/DiffPanel-v1.js"),
    }),
    false,
  );
  assert.equal(reloads, 1);

  // After cooldown expires -> a DIFFERENT failing chunk (e.g. next deploy hash) DOES trigger recovery.
  assert.equal(
    allowChunkReload(() => storage, () => { reloads += 1; }, "t3code:chunk-load-reloaded", {
      cooldownMs: DEFAULT_CHUNK_RELOAD_COOLDOWN_MS,
      now: () => clock,
      chunkKey: new Error("Failed to fetch dynamically imported module: https://t3.dynacom.dev/assets/DiffPanel-v2.js"),
    }),
    true,
  );
  assert.equal(reloads, 2);

  // Storage error fails closed without throwing.
  assert.equal(
    allowChunkReload(() => { throw new Error("quota"); }, () => { reloads += 1; }),
    false,
  );
  assert.equal(reloads, 2);
});

test("mo-nfr1m4: version check shows popup once per new deploy, respects dismiss until newer version, and never auto-reloads", async () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const clock = makeFakeClock(10_000);
  let remoteVersion = "v1";
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return { version: remoteVersion };
      },
    }),
    ...clock,
  });
  guard.install();

  // First check records baseline without showing popup.
  const first = await guard.checkForNewVersion({ force: true });
  assert.equal(first.changed, false);
  assert.equal(body.children.length, 0);

  // Same version does not show popup.
  clock.advance(60_000);
  const same = await guard.checkForNewVersion();
  assert.equal(same.changed, false);
  assert.equal(body.children.length, 0);

  // New deploy v2 shows popup without reloading.
  remoteVersion = "v2";
  clock.advance(60_000);
  const v2 = await guard.checkForNewVersion();
  assert.equal(v2.changed, true);
  assert.equal(body.children.length, 1);
  assert.equal(windowImpl.reloadCount, 0);

  // Advance clock -> still no auto-reload.
  clock.advance(120_000);
  assert.equal(windowImpl.reloadCount, 0);

  // Dismiss v2 -> popup hides and stays hidden while v2 is active.
  const dismissBtn = body.children[0].children[1].children[1];
  dismissBtn.click();
  assert.equal(body.children.length, 0);
  const v2Again = await guard.checkForNewVersion({ force: true });
  assert.equal(v2Again.dismissed, true);
  assert.equal(body.children.length, 0);

  // Newer deploy v3 shows popup again; clicking Reload triggers location.reload.
  remoteVersion = "v3";
  clock.advance(60_000);
  const v3 = await guard.checkForNewVersion();
  assert.equal(v3.changed, true);
  assert.equal(body.children.length, 1);
  const reloadBtn = body.children[0].children[1].children[0];
  reloadBtn.click();
  assert.equal(windowImpl.reloadCount, 1);
  assert.equal(body.children.length, 0);
  guard.uninstall();
});

test("mo-nfr1m4 F2: getSharedReloadGuard enables version polling", () => {
  const src = readFileSync(new URL("../src/reload-guard.mjs", import.meta.url), "utf8");
  assert.match(
    src,
    /export function getSharedReloadGuard\(\)\s*\{\s*if \(!sharedGuard\)\s*\{\s*sharedGuard = createReloadGuard\(\{ enableVersionCheck: true \}\);/,
  );
});

test("mo-nfr1m4 F2: visibilitychange triggers version check when visible and uninstall stops polling", async () => {
  const { documentImpl, windowImpl } = makeFakeDom();
  documentImpl.visibilityState = "hidden";
  const clock = makeFakeClock(10_000);
  let fetchCalls = 0;
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    enableVersionCheck: true,
    versionPollIntervalMs: 60_000,
    fetchImpl: async () => {
      fetchCalls += 1;
      return {
        ok: true,
        async json() {
          return { version: "v1" };
        },
      };
    },
    ...clock,
  });
  guard.install();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fetchCalls, 1);

  // Hidden visibilitychange must NOT trigger a fetch.
  clock.advance(10_000);
  documentImpl.dispatch("visibilitychange", {});
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fetchCalls, 1);

  // Becoming visible triggers a version check.
  documentImpl.visibilityState = "visible";
  documentImpl.dispatch("visibilitychange", {});
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fetchCalls, 2);

  // uninstall() stops the version polling interval.
  guard.uninstall();
  clock.advance(180_000);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fetchCalls, 2);
});

test("mo-nfr1m4 F3: embedded build version detects mismatch on the very first poll", async () => {
  const metaEl = makeFakeElement({
    tagName: "META",
    attrs: { name: "t3-infinity-build-version", content: "build-v1" },
  });
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const baseQuerySelector = documentImpl.querySelector.bind(documentImpl);
  documentImpl.querySelector = (selector) => {
    if (selector.includes("t3-infinity-build-version")) return metaEl;
    return baseQuerySelector(selector);
  };
  assert.equal(readEmbeddedBuildVersion(documentImpl), "build-v1");

  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return { version: "build-v2" };
      },
    }),
  });
  guard.install();

  const first = await guard.checkForNewVersion({ force: true });
  assert.equal(first.changed, true);
  assert.equal(first.version, "build-v2");
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].children[0].children[1].textContent, "A newer version is ready. Reload when convenient.");
  guard.uninstall();
});

test("mo-nfr1m4 F4: hung version fetch times out and allows subsequent polls", async () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const clock = makeFakeClock(10_000);
  let call = 0;
  let sawAbort = false;
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    versionFetchTimeoutMs: DEFAULT_VERSION_FETCH_TIMEOUT_MS,
    fetchImpl: (_url, options) => {
      call += 1;
      if (call === 1) {
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener?.("abort", () => {
            sawAbort = true;
            reject(new Error("aborted"));
          });
        });
      }
      return Promise.resolve({
        ok: true,
        async json() {
          return { version: call === 2 ? "v1" : "v2" };
        },
      });
    },
    ...clock,
  });
  guard.install();

  const firstPromise = guard.checkForNewVersion({ force: true });
  clock.advance(DEFAULT_VERSION_FETCH_TIMEOUT_MS);
  const first = await firstPromise;
  assert.equal(first.changed, false);
  assert.equal(sawAbort, true);

  // Subsequent poll succeeds and is not blocked by versionCheckInFlight.
  clock.advance(60_000);
  const second = await guard.checkForNewVersion();
  assert.equal(second.changed, false);
  assert.equal(second.version, "v1");

  clock.advance(60_000);
  const third = await guard.checkForNewVersion();
  assert.equal(third.changed, true);
  assert.equal(third.version, "v2");
  assert.equal(body.children.length, 1);
  guard.uninstall();
});

test("mo-nfr1m4 F5: chunk error preserves pendingReload.version and dismissal holds across re-renders", async () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const clock = makeFakeClock(10_000);
  let remoteVersion = "v1";
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return { version: remoteVersion };
      },
    }),
    ...clock,
  });
  guard.install();

  await guard.checkForNewVersion({ force: true });
  remoteVersion = "v2";
  clock.advance(60_000);
  await guard.checkForNewVersion();
  assert.equal(body.children.length, 1);

  // Chunk error arrives while v2 popup is pending — must not clobber pendingReload.version.
  guard.requestReload(() => true, { reason: "vite:preloadError", autoReload: false });
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].children[0].children[1].textContent, "Reload to load the latest version.");

  // User dismisses popup -> v2 stays dismissed on next poll AND chunk error does not re-show on re-render.
  body.children[0].children[1].children[1].click();
  assert.equal(body.children.length, 0);

  const pollV2 = await guard.checkForNewVersion({ force: true });
  assert.equal(pollV2.dismissed, true);
  assert.equal(body.children.length, 0);

  const chunkAgain = guard.requestReload(() => true, { reason: "vite:preloadError", autoReload: false });
  assert.equal(chunkAgain.dismissed, true);
  assert.equal(body.children.length, 0);
  guard.uninstall();
});

test("mo-nfr1m4 F5: tanstack-router-reload dismissal holds across React re-renders", () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
  });
  guard.install();

  const firstRouter = guard.requestReload(() => true, { reason: "tanstack-router-reload", autoReload: false });
  assert.equal(firstRouter.dismissed, undefined);
  assert.equal(body.children.length, 1);

  body.children[0].children[1].children[1].click();
  assert.equal(body.children.length, 0);

  const secondRouter = guard.requestReload(() => true, { reason: "tanstack-router-reload", autoReload: false });
  assert.equal(secondRouter.dismissed, true);
  assert.equal(body.children.length, 0);
  guard.uninstall();
});

test("mo-nfr1m4 F6: rollback to baseline version clears pending version popup", async () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const clock = makeFakeClock(10_000);
  let remoteVersion = "v1";
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return { version: remoteVersion };
      },
    }),
    ...clock,
  });
  guard.install();

  await guard.checkForNewVersion({ force: true });
  remoteVersion = "v2";
  clock.advance(60_000);
  await guard.checkForNewVersion();
  assert.equal(body.children.length, 1);
  assert.equal(guard.hasPendingReload(), true);

  // Server rolls back to v1 -> popup clears automatically.
  remoteVersion = "v1";
  clock.advance(60_000);
  const rolledBack = await guard.checkForNewVersion();
  assert.equal(rolledBack.changed, false);
  assert.equal(rolledBack.cleared, true);
  assert.equal(guard.hasPendingReload(), false);
  assert.equal(body.children.length, 0);
  guard.uninstall();
});

function makeBeforeUnloadEvent() {
  return {
    defaultPrevented: false,
    returnValue: undefined,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
}

test("mo-nfr1m4 desktop: isDesktopApp detects desktopBridge and t3code: protocol, not https:", () => {
  assert.equal(isDesktopApp(null), false);
  assert.equal(isDesktopApp({ location: { protocol: "https:" } }), false);
  assert.equal(isDesktopApp({ location: { protocol: "http:" } }), false);
  assert.equal(isDesktopApp({ location: { protocol: "t3code:" } }), true);
  assert.equal(isDesktopApp({ location: { protocol: "https:" }, desktopBridge: {} }), true);
});

test("mo-nfr1m4 desktop: idle beforeunload is blocked and shows New version available popup on T3 Desktop", async () => {
  for (const variant of [
    { name: "desktopBridge", patch: (w) => { w.location.protocol = "http:"; w.desktopBridge = {}; } },
    { name: "t3code protocol", patch: (w) => { w.location.protocol = "t3code:"; } },
  ]) {
    const { documentImpl, windowImpl, body } = makeFakeDom();
    variant.patch(windowImpl);
    const guard = createReloadGuard({
      windowImpl,
      documentImpl,
      isVoiceActive: () => false,
    });
    guard.install();

    const ev = makeBeforeUnloadEvent();
    windowImpl.dispatch("beforeunload", ev);
    assert.equal(ev.defaultPrevented, true, `${variant.name} should prevent idle beforeunload`);
    assert.equal(ev.returnValue, "", `${variant.name} should set returnValue`);
    assert.equal(body.children.length, 1, `${variant.name} should render popup`);
    assert.equal(body.children[0].id, RELOAD_BANNER_ID);
    assert.equal(body.children[0].children[0].children[0].textContent, "New version available");
    assert.equal(
      body.children[0].children[0].children[1].textContent,
      "A newer version is ready. Reload when convenient.",
    );

    // Clicking Reload bypasses beforeunload and triggers location.reload().
    body.children[0].children[1].children[0].click();
    assert.equal(windowImpl.reloadCount, 1);
    const afterReloadClick = makeBeforeUnloadEvent();
    windowImpl.dispatch("beforeunload", afterReloadClick);
    assert.equal(afterReloadClick.defaultPrevented, false);

    guard.uninstall();
  }
});

test("mo-nfr1m4 desktop: dismissed popup stays hidden across repeated blocked idle beforeunload events until newer version", async () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  windowImpl.location.protocol = "t3code:";
  let remoteVersion = "v1";
  const clock = makeFakeClock(10_000);
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return { version: remoteVersion };
      },
    }),
    ...clock,
  });
  guard.install();

  await guard.checkForNewVersion({ force: true });

  // An offline check cannot identify the deploy before the user dismisses it.
  remoteVersion = null;
  // First blocked desktop reload shows popup.
  const first = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", first);
  assert.equal(first.defaultPrevented, true);
  assert.equal(body.children.length, 1);

  // Dismiss popup -> repeated blocked idle reload (outside double-unload window) still prevents unload, but does not re-pop.
  body.children[0].children[1].children[1].click();
  assert.equal(body.children.length, 0);

  clock.advance(DEFAULT_DOUBLE_UNLOAD_WINDOW_MS + 1);
  const second = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", second);
  assert.equal(second.defaultPrevented, true);
  assert.equal(body.children.length, 0);

  await new Promise(setImmediate);
  // Version poll detects v2 -> dismiss of the versionless popup swallows v2 so the same deploy does not pop twice.
  remoteVersion = "v2";
  clock.advance(60_000);
  const v2Res = await guard.checkForNewVersion();
  assert.equal(v2Res.dismissed, true);
  assert.equal(body.children.length, 0);

  // Newer deploy v3 -> shows popup again.
  remoteVersion = "v3";
  clock.advance(60_000);
  await guard.checkForNewVersion();
  assert.equal(body.children.length, 1);

  // Dismiss v3 -> blocked idle reload does not re-pop v3.
  body.children[0].children[1].children[1].click();
  assert.equal(body.children.length, 0);
  const third = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", third);
  assert.equal(third.defaultPrevented, true);
  assert.equal(body.children.length, 0);

  guard.uninstall();
});

test("mo-nfr1m4 desktop: normal https web idle beforeunload is NOT blocked", () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  windowImpl.location.protocol = "https:";
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
  });
  guard.install();

  const ev = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", ev);
  assert.equal(ev.defaultPrevented, false);
  assert.equal(ev.returnValue, undefined);
  assert.equal(body.children.length, 0);
  guard.uninstall();
});

test("mo-k52epx: online and visible recheck a pending prompt immediately, even during a stale poll", async () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const clock = makeFakeClock(10_000);
  let requests = 0;
  let finishStaleRequest;
  const response = (version) => ({ ok: true, json: async () => ({ version }) });
  const guard = createReloadGuard({
    windowImpl, documentImpl, ...clock,
    isDesktop: true,
    initialVersion: "v1",
    enableVersionCheck: true,
    fetchImpl: async () => {
      requests += 1;
      if (requests === 1) return new Promise(resolve => { finishStaleRequest = resolve; });
      if (requests === 2) throw new Error("offline");
      if (requests === 4) return response("v2");
      return response("v1");
    },
  });
  guard.install();
  const unload = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", unload);
  await new Promise(setImmediate);
  assert.equal(unload.defaultPrevented, true);
  assert.equal(requests, 2);
  assert.equal(body.children.length, 1);

  windowImpl.dispatch("online", {});
  assert.equal(requests, 3, "no poll or throttle delay");
  await new Promise(setImmediate);
  assert.equal(body.children.length, 0);
  finishStaleRequest(response("v2"));
  await new Promise(setImmediate);
  assert.equal(body.children.length, 0, "stale poll cannot restore the prompt");

  windowImpl.dispatch("beforeunload", makeBeforeUnloadEvent());
  await new Promise(setImmediate);
  assert.equal(body.children.length, 1, "keep a confirmed update visible");
  documentImpl.visibilityState = "visible";
  documentImpl.dispatch("visibilitychange", {});
  assert.equal(requests, 5);
  await new Promise(setImmediate);
  assert.equal(body.children.length, 0);
  assert.equal(windowImpl.reloadCount, 0);
  windowImpl.dispatch("online", {});
  assert.equal(requests, 5, "idle checks still respect the throttle");
  guard.uninstall();
  clock.advance(60_000);
  windowImpl.dispatch("online", {});
  assert.equal(requests, 5, "uninstall removed the online listener");
});

test("mo-nfr1m4 desktop: reload/quit shortcuts bypass beforeunload briefly then re-arm (R2-3: Cmd+W/Ctrl+W excluded)", () => {
  const shortcuts = [
    { name: "Cmd+R", event: { metaKey: true, key: "r" } },
    { name: "Ctrl+R", event: { ctrlKey: true, key: "r" } },
    { name: "Cmd+Shift+R", event: { metaKey: true, shiftKey: true, key: "R" } },
    { name: "Ctrl+Shift+R", event: { ctrlKey: true, shiftKey: true, key: "R" } },
    { name: "F5", event: { key: "F5" } },
    { name: "Cmd+Q", event: { metaKey: true, key: "q" } },
  ];

  // Unrelated shortcuts and tab-close shortcuts (Cmd+W / Ctrl+W) must not trigger bypass.
  assert.equal(isExplicitReloadOrCloseShortcut({ metaKey: true, key: "k" }), false);
  assert.equal(isExplicitReloadOrCloseShortcut({ altKey: true, metaKey: true, key: "r" }), false);
  assert.equal(isExplicitReloadOrCloseShortcut({ ctrlKey: true, key: "q" }), false);
  assert.equal(isExplicitReloadOrCloseShortcut({ key: "r" }), false);
  assert.equal(isExplicitReloadOrCloseShortcut({ metaKey: true, key: "w" }), false);
  assert.equal(isExplicitReloadOrCloseShortcut({ ctrlKey: true, key: "w" }), false);

  for (const { name, event } of shortcuts) {
    assert.equal(isExplicitReloadOrCloseShortcut(event), true, `${name} should match`);
    const { documentImpl, windowImpl } = makeFakeDom();
    windowImpl.location.protocol = "t3code:";
    const clock = makeFakeClock(50_000);
    const guard = createReloadGuard({
      windowImpl,
      documentImpl,
      isVoiceActive: () => false,
      ...clock,
    });
    guard.install();

    // Before shortcut -> blocked.
    const before = makeBeforeUnloadEvent();
    windowImpl.dispatch("beforeunload", before);
    assert.equal(before.defaultPrevented, true, `${name}: should block before shortcut`);

    // Shortcut grants brief bypass window.
    windowImpl.dispatch("keydown", event);
    const during = makeBeforeUnloadEvent();
    windowImpl.dispatch("beforeunload", during);
    assert.equal(during.defaultPrevented, false, `${name}: should bypass during window`);

    // Still bypassed just before expiry.
    clock.advance(DEFAULT_BYPASS_BEFORE_UNLOAD_MS - 1);
    const almostExpired = makeBeforeUnloadEvent();
    windowImpl.dispatch("beforeunload", almostExpired);
    assert.equal(almostExpired.defaultPrevented, false, `${name}: should still bypass before expiry`);

    // After window expires -> blocked again.
    clock.advance(1);
    const after = makeBeforeUnloadEvent();
    windowImpl.dispatch("beforeunload", after);
    assert.equal(after.defaultPrevented, true, `${name}: should re-arm after expiry`);

    guard.uninstall();
  }
});

test("mo-nfr1m4 desktop: uninstall removes capture keydown listener and clears bypass timer", () => {
  const { documentImpl, windowImpl } = makeFakeDom();
  windowImpl.location.protocol = "t3code:";
  const added = [];
  const removed = [];
  const origAdd = windowImpl.addEventListener.bind(windowImpl);
  const origRemove = windowImpl.removeEventListener.bind(windowImpl);
  windowImpl.addEventListener = (type, fn, capture) => {
    added.push({ type, fn, capture });
    origAdd(type, fn, capture);
  };
  windowImpl.removeEventListener = (type, fn, capture) => {
    removed.push({ type, fn, capture });
    origRemove(type, fn, capture);
  };

  let clearedCount = 0;
  const clock = makeFakeClock(10_000);
  const origClearTimeout = clock.clearTimeoutImpl.bind(clock);
  clock.clearTimeoutImpl = (id) => {
    clearedCount += 1;
    origClearTimeout(id);
  };

  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    ...clock,
  });
  guard.install();

  const keydownEntry = added.find((e) => e.type === "keydown");
  assert.ok(keydownEntry, "expected window keydown listener");
  assert.equal(keydownEntry.capture, true, "window keydown listener must use capture phase");

  // Trigger a bypass timer so uninstall must clear it.
  windowImpl.dispatch("keydown", { metaKey: true, key: "r" });
  const beforeCleared = clearedCount;

  guard.uninstall();

  const removedKeydown = removed.find((e) => e.type === "keydown");
  assert.ok(removedKeydown, "expected window keydown listener to be removed on uninstall");
  assert.equal(removedKeydown.capture, true, "removed keydown listener must pass capture=true");
  assert.equal(removedKeydown.fn, keydownEntry.fn);
  assert.ok(clearedCount > beforeCleared, "expected bypass timer to be cleared on uninstall");
});

test("mo-k52epx: repeated idle Desktop unloads stay blocked until explicit user reload", async () => {
  const composer = makeFakeElement({ tagName: "TEXTAREA", value: "" });
  const { documentImpl, windowImpl, body } = makeFakeDom({ editors: [composer] });
  windowImpl.location.protocol = "t3code:";
  let voiceActive = false;
  let remoteVersion = "v1";
  const clock = makeFakeClock(10_000);
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => voiceActive,
    initialVersion: "v1",
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return { version: remoteVersion };
      },
    }),
    ...clock,
  });
  guard.install();

  // First idle beforeunload is blocked and shows the popup.
  const first = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", first);
  assert.equal(first.defaultPrevented, true);
  assert.equal(body.children.length, 1);

  // Version check returning baselineVersion (v1) clears the versionless desktop-reload-blocked popup.
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(body.children.length, 0);
  assert.equal(guard.hasPendingReload(), false);

  // A second idle unload is still blocked. This closes the forceReload gap.
  clock.advance(1_500);
  const second = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", second);
  assert.equal(second.defaultPrevented, true);

  // Repeated programmatic unloads remain blocked.
  const third = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", third);
  assert.equal(third.defaultPrevented, true);

  // After >3000ms, the next idle beforeunload is blocked again (window expired).
  clock.advance(DEFAULT_DOUBLE_UNLOAD_WINDOW_MS + 1);
  const afterExpiry = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", afterExpiry);
  assert.equal(afterExpiry.defaultPrevented, true);

  // Active voice still blocks even on a second beforeunload within 3000ms.
  voiceActive = true;
  clock.advance(500);
  const voiceSecond = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", voiceSecond);
  assert.equal(voiceSecond.defaultPrevented, true);

  // Unsent draft still blocks even on a second beforeunload within 3000ms.
  voiceActive = false;
  composer.value = "unsent draft";
  clock.advance(500);
  const draftSecond = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", draftSecond);
  assert.equal(draftSecond.defaultPrevented, true);

  guard.uninstall();
});

test("mo-k52epx: lazy imports retry in place before a manual prompt", async () => {
  const suffixes = [];
  const error = new TypeError("Failed to fetch dynamically imported module: settings.js");
  const options = { isChunkError: e => e === error, delaysMs: [0, 0] };
  const result = await retryTransientImport(async suffix => {
    suffixes.push(suffix);
    if (suffixes.length < 3) throw error;
    return { component: true };
  }, options);
  assert.deepEqual(result, { component: true });
  assert.equal(suffixes[0], "");
  assert.equal(new Set(suffixes).size, 3);

  let attempts = 0;
  const fail = () => { attempts += 1; throw error; };
  await assert.rejects(retryTransientImport(() => retryTransientImport(fail, options), options),
    e => e === error);
  assert.equal(attempts, 3, "no duplicate retries after Vite propagates the terminal error");

  const bug = new Error("module evaluation failed");
  await assert.rejects(retryTransientImport(() => { attempts += 1; throw bug; }, options), e => e === bug);
  assert.equal(attempts, 4, "do not retry application errors");
});

for (const trigger of ["online", "visibilitychange", "version poll"]) {
  test(`mo-k52epx: ${trigger} resumes a versionless Vite import after four 503s`, async (t) => {
    const { documentImpl, windowImpl, body } = makeFakeDom();
    const clock = makeFakeClock();
    const guard = createReloadGuard({
      windowImpl, documentImpl, ...clock, initialVersion: "v1", enableVersionCheck: true,
      fetchImpl: async () => ({ ok: true, json: async () => ({ version: "v1" }) }),
    });
    guard.install();
    t.after(() => guard.uninstall());
    const urls = [];
    const module = { component: "chat" };
    const pending = retryTransientImport(async suffix => {
      urls.push("chat.js" + suffix);
      if (urls.length <= 4) throw new TypeError("HTTP 503");
      return module;
    }, { isChunkError: e => e instanceof TypeError, sleep: async () => {}, retryOnRecovery: true })
      .catch(error => {
        guard.requestReload(undefined, { reason: "vite:preloadError" });
        return guard.createDeferredErrorPromise(error);
      });
    await new Promise(setImmediate);
    assert.equal(urls.length, 4);
    assert.equal(body.children.length, 1);
    if (trigger === "online") windowImpl.dispatch(trigger);
    else if (trigger === "visibilitychange") {
      documentImpl.visibilityState = "visible";
      documentImpl.dispatch(trigger);
    } else clock.advance(60_000);
    await new Promise(setImmediate);
    assert.equal(urls.length, 5);
    assert.equal(new Set(urls).size, 5);
    assert.equal(body.children.length, 0);
    assert.equal(guard.hasPendingReload(), false);
    assert.equal(await pending, module);
    assert.equal(windowImpl.reloadCount, 0);
  });
}

test("mo-k52epx: a healthy version endpoint cannot dismiss a still-failing import or a real update", async () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  let version = "v1";
  const guard = createReloadGuard({
    windowImpl, documentImpl, initialVersion: version,
    fetchImpl: async () => ({ ok: true, json: async () => ({ version }) }),
  });
  const error = new TypeError("HTTP 503");
  let attempts = 0;
  const pending = retryTransientImport(() => {
    attempts++;
    throw error;
  }, { isChunkError: () => true, delaysMs: [], retryOnRecovery: true }).catch(cause => {
    guard.requestReload(undefined, { reason: "vite:preloadError" });
    return guard.createDeferredErrorPromise(cause);
  });
  await new Promise(setImmediate);
  const banner = body.children[0];
  await guard.checkForNewVersion({ force: true });
  assert.equal(attempts, 2);
  assert.equal(body.children[0], banner);
  version = "v2";
  await guard.checkForNewVersion({ force: true });
  assert.equal(attempts, 2);
  assert.equal(guard.hasPendingReload(), true);
  guard.dismissPendingReload();
  await assert.rejects(pending, e => e === error);
  assert.equal(guard.consumeRollbackClearedError(error), false);
  guard.uninstall();
});

test("mo-nfr1m4 R2-2: https web with active voice or draft still blocks beforeunload after Ctrl+R / Ctrl+W", () => {
  const composer = makeFakeElement({ tagName: "TEXTAREA", value: "" });
  const { documentImpl, windowImpl } = makeFakeDom({ editors: [composer] });
  windowImpl.location.protocol = "https:";
  let voiceActive = true;
  const clock = makeFakeClock(20_000);
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => voiceActive,
    ...clock,
  });
  guard.install();

  // Voice active on https: -> Ctrl+R and Ctrl+W must NOT bypass beforeunload.
  windowImpl.dispatch("keydown", { ctrlKey: true, key: "r" });
  const voiceAfterCtrlR = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", voiceAfterCtrlR);
  assert.equal(voiceAfterCtrlR.defaultPrevented, true);

  windowImpl.dispatch("keydown", { ctrlKey: true, key: "w" });
  const voiceAfterCtrlW = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", voiceAfterCtrlW);
  assert.equal(voiceAfterCtrlW.defaultPrevented, true);

  // Unsent draft on https: -> Ctrl+R and Ctrl+W must NOT bypass beforeunload.
  voiceActive = false;
  composer.value = "keep my draft";
  windowImpl.dispatch("keydown", { ctrlKey: true, key: "r" });
  const draftAfterCtrlR = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", draftAfterCtrlR);
  assert.equal(draftAfterCtrlR.defaultPrevented, true);

  windowImpl.dispatch("keydown", { ctrlKey: true, key: "w" });
  const draftAfterCtrlW = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", draftAfterCtrlW);
  assert.equal(draftAfterCtrlW.defaultPrevented, true);

  guard.uninstall();
});

test("mo-nfr1m4 R2-3: Cmd+W and Ctrl+W do not grant bypass on Desktop", () => {
  const { documentImpl, windowImpl } = makeFakeDom();
  windowImpl.location.protocol = "t3code:";
  const clock = makeFakeClock(30_000);
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    ...clock,
  });
  guard.install();

  windowImpl.dispatch("keydown", { metaKey: true, key: "w" });
  const afterCmdW = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", afterCmdW);
  assert.equal(afterCmdW.defaultPrevented, true);

  clock.advance(DEFAULT_DOUBLE_UNLOAD_WINDOW_MS + 1);
  windowImpl.dispatch("keydown", { ctrlKey: true, key: "w" });
  const afterCtrlW = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", afterCtrlW);
  assert.equal(afterCtrlW.defaultPrevented, true);

  guard.uninstall();
});

test("mo-nfr1m4 R2-4: dismissing versionless desktop-reload-blocked popup suppresses v2 and shows v3 on next deploy", async () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  windowImpl.location.protocol = "t3code:";
  let remoteVersion = "v2";
  const clock = makeFakeClock(10_000);
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    initialVersion: "v1",
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return { version: remoteVersion };
      },
    }),
    ...clock,
  });
  guard.install();

  // Blocked desktop reload triggers non-blocking fetch for v2; user dismisses versionless popup immediately.
  const ev = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", ev);
  assert.equal(ev.defaultPrevented, true);
  assert.equal(body.children.length, 1);
  body.children[0].children[1].children[1].click();
  assert.equal(body.children.length, 0);

  // Wait for the triggered v2 version check to settle -> must NOT pop up a second time.
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(body.children.length, 0);

  // Next deploy v3 -> DOES show popup.
  remoteVersion = "v3";
  clock.advance(60_000);
  const v3 = await guard.checkForNewVersion();
  assert.equal(v3.changed, true);
  assert.equal(v3.version, "v3");
  assert.equal(body.children.length, 1);
  guard.uninstall();
});

test("mo-nfr1m4 nit: executeReload bypass is finite and re-arms after timeout", () => {
  const { documentImpl, windowImpl } = makeFakeDom();
  windowImpl.location.protocol = "t3code:";
  const clock = makeFakeClock(10_000);
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    ...clock,
  });
  guard.install();

  guard.requestReload(() => true);
  guard.triggerPendingReloadNow();

  // Immediately after clicking Reload, beforeunload is bypassed.
  const during = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", during);
  assert.equal(during.defaultPrevented, false);

  // Just before executeReloadBypassMs expires, still bypassed.
  clock.advance(DEFAULT_EXECUTE_RELOAD_BYPASS_MS - 1);
  const almostExpired = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", almostExpired);
  assert.equal(almostExpired.defaultPrevented, false);

  // After executeReloadBypassMs expires, guard re-arms automatically.
  clock.advance(1);
  const after = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", after);
  assert.equal(after.defaultPrevented, true);
  guard.uninstall();
});

function makeSidebarFakeElement({
  tagName = "DIV",
  attrs = {},
  rect = { left: 0, top: 0, width: 260, height: 800, right: 260, bottom: 800 },
  selectors = {},
} = {}) {
  const el = makeFakeElement({ tagName, attrs });
  el.style = {
    props: {},
    setProperty(k, v) {
      this.props[k] = String(v);
    },
    removeProperty(k) {
      delete this.props[k];
    },
  };
  el.getBoundingClientRect = () => ({ ...rect });
  el.querySelector = (selector) => {
    for (const [key, match] of Object.entries(selectors)) {
      if (selector.includes(key)) return match;
    }
    return null;
  };
  return el;
}

test("mo-59dmk5: anchors popup above left sidebar footer on desktop and falls back when collapsed/missing/mobile", () => {
  const footer = makeSidebarFakeElement({
    tagName: "DIV",
    attrs: { "data-slot": "sidebar-footer" },
    rect: { left: 0, top: 744, width: 260, height: 56, right: 260, bottom: 800 },
  });
  const container = makeSidebarFakeElement({
    tagName: "DIV",
    attrs: { "data-slot": "sidebar-container" },
    rect: { left: 0, top: 0, width: 260, height: 800, right: 260, bottom: 800 },
  });
  const sidebar = makeSidebarFakeElement({
    tagName: "DIV",
    attrs: { "data-slot": "sidebar", "data-side": "left", "data-state": "expanded" },
    rect: { left: 0, top: 0, width: 260, height: 800, right: 260, bottom: 800 },
    selectors: { "sidebar-container": container, "sidebar-footer": footer },
  });

  const { documentImpl, windowImpl, body } = makeFakeDom();
  const baseQueryAll = documentImpl.querySelectorAll.bind(documentImpl);
  documentImpl.querySelectorAll = (selector) => {
    if (selector.includes('data-mobile="true"')) return [];
    if (selector.includes('data-slot="sidebar"')) return [sidebar];
    return baseQueryAll(selector);
  };
  windowImpl.innerWidth = 1280;
  windowImpl.innerHeight = 800;

  // Replace createElement so bannerEl gets a style mock supporting setProperty/removeProperty.
  documentImpl.createElement = (tag) => makeSidebarFakeElement({ tagName: tag.toUpperCase() });

  const guard = createReloadGuard({ windowImpl, documentImpl, isVoiceActive: () => false });
  guard.install();
  guard.requestReload(() => true);

  const banner = body.children[0];
  assert.equal(banner.id, RELOAD_BANNER_ID);
  assert.equal(banner.getAttribute("data-placement"), "sidebar");
  assert.equal(banner.style.props.left, `${SIDEBAR_ANCHOR_INSET_PX}px`);
  assert.equal(banner.style.props.width, `${260 - SIDEBAR_ANCHOR_INSET_PX * 2}px`);
  assert.equal(banner.style.props.bottom, `${800 - 744 + SIDEBAR_ANCHOR_INSET_PX}px`);
  assert.equal(banner.style.props.right, "auto");
  assert.equal(banner.style.props.top, "auto");

  // Collapsing sidebar falls back cleanly to bottom-left floating card.
  sidebar.setAttribute("data-state", "collapsed");
  guard.updateBannerPosition();
  assert.equal(banner.getAttribute("data-placement"), "floating");
  assert.equal(banner.style.props.left, undefined);
  assert.equal(banner.style.props.bottom, undefined);
  assert.equal(banner.style.props.width, undefined);

  // Expanding again re-docks; shrinking viewport to mobile (360px) forces floating fallback.
  sidebar.setAttribute("data-state", "expanded");
  windowImpl.innerWidth = 360;
  assert.equal(findLeftSidebarAnchor(documentImpl, windowImpl), null);
  guard.updateBannerPosition();
  assert.equal(banner.getAttribute("data-placement"), "floating");

  guard.uninstall();
});

test("mo-59dmk5: renders inline SVG T3 Infinity logo safely via createElementNS without innerHTML", () => {
  const src = readFileSync(new URL("../src/reload-guard.mjs", import.meta.url), "utf8");
  assert.equal(src.includes("innerHTML"), false, "reload-guard.mjs must never use innerHTML");

  const nsCalls = [];
  const doc = {
    createElement(tag) {
      return makeFakeElement({ tagName: tag.toUpperCase() });
    },
    createElementNS(ns, tag) {
      nsCalls.push({ ns, tag });
      return makeFakeElement({ tagName: tag.toUpperCase() });
    },
  };

  const logo = createInfinityLogoElement(doc);
  assert.ok(logo);
  assert.equal(logo.className, "t3-reload-guard-logo");
  assert.equal(logo.getAttribute("aria-hidden"), "true");
  assert.ok(nsCalls.length > 0);
  assert.ok(nsCalls.every((c) => c.ns === "http://www.w3.org/2000/svg"));
  assert.equal(logo.children[0].tagName, "SVG");
  assert.equal(logo.children[0].getAttribute("viewBox"), "0 0 32 32");
});

test("mo-59dmk5: disconnects ResizeObserver, MutationObserver, and resize listener on hideBanner and uninstall", () => {
  const events = {
    resizeAdded: 0,
    resizeRemoved: 0,
    roObserved: 0,
    roDisconnected: 0,
    moObserved: 0,
    moDisconnected: 0,
  };
  const footer = makeSidebarFakeElement({
    tagName: "DIV",
    attrs: { "data-slot": "sidebar-footer" },
    rect: { left: 0, top: 744, width: 260, height: 56, right: 260, bottom: 800 },
  });
  const container = makeSidebarFakeElement({
    tagName: "DIV",
    attrs: { "data-slot": "sidebar-container" },
    rect: { left: 0, top: 0, width: 260, height: 800, right: 260, bottom: 800 },
  });
  const sidebar = makeSidebarFakeElement({
    tagName: "DIV",
    attrs: { "data-slot": "sidebar", "data-side": "left", "data-state": "expanded" },
    rect: { left: 0, top: 0, width: 260, height: 800, right: 260, bottom: 800 },
    selectors: { "sidebar-container": container, "sidebar-footer": footer },
  });

  const { documentImpl, windowImpl, body } = makeFakeDom();
  const baseQueryAll = documentImpl.querySelectorAll.bind(documentImpl);
  documentImpl.querySelectorAll = (selector) => {
    if (selector.includes('data-mobile="true"')) return [];
    if (selector.includes('data-slot="sidebar"')) return [sidebar];
    return baseQueryAll(selector);
  };
  documentImpl.createElement = (tag) => makeSidebarFakeElement({ tagName: tag.toUpperCase() });
  windowImpl.innerWidth = 1280;
  windowImpl.innerHeight = 800;
  const origAdd = windowImpl.addEventListener.bind(windowImpl);
  const origRemove = windowImpl.removeEventListener.bind(windowImpl);
  windowImpl.addEventListener = (type, fn, opts) => {
    if (type === "resize") events.resizeAdded += 1;
    origAdd(type, fn, opts);
  };
  windowImpl.removeEventListener = (type, fn, opts) => {
    if (type === "resize") events.resizeRemoved += 1;
    origRemove(type, fn, opts);
  };
  windowImpl.ResizeObserver = class {
    observe() {
      events.roObserved += 1;
    }
    unobserve() {}
    disconnect() {
      events.roDisconnected += 1;
    }
  };
  windowImpl.MutationObserver = class {
    observe() {
      events.moObserved += 1;
    }
    disconnect() {
      events.moDisconnected += 1;
    }
  };

  const guard = createReloadGuard({ windowImpl, documentImpl, isVoiceActive: () => false });
  guard.install();
  guard.requestReload(() => true);

  assert.equal(body.children.length, 1);
  assert.equal(events.resizeAdded, 1);
  assert.ok(events.roObserved >= 1);
  assert.equal(events.moObserved, 1);

  guard.hideBanner();
  assert.equal(body.children.length, 0);
  assert.equal(events.resizeRemoved, 1);
  assert.equal(events.roDisconnected, 1);
  assert.equal(events.moDisconnected, 1);

  // Re-show and verify uninstall() also cleans up.
  guard.requestReload(() => true);
  assert.equal(events.resizeAdded, 2);
  assert.equal(events.moObserved, 2);

  guard.uninstall();
  assert.equal(events.resizeRemoved, 2);
  assert.equal(events.roDisconnected, 2);
  assert.equal(events.moDisconnected, 2);
});

test("mo-59dmk5 B1: docks above footer when mobile sidebar sheet is open at <= 768px", () => {
  const sheetFooterRect = { left: 0, top: 700, width: 288, height: 100, right: 288, bottom: 800 };
  const sheetFooter = makeSidebarFakeElement({
    tagName: "DIV",
    attrs: { "data-slot": "sidebar-footer" },
    rect: sheetFooterRect,
  });
  const sheetContainer = makeSidebarFakeElement({
    tagName: "DIV",
    attrs: { "data-slot": "sidebar-container" },
    rect: { left: 0, top: 0, width: 288, height: 800, right: 288, bottom: 800 },
  });
  const mobileSheet = makeSidebarFakeElement({
    tagName: "DIV",
    attrs: { "data-slot": "sidebar", "data-mobile": "true", "data-state": "expanded" },
    rect: { left: 0, top: 0, width: 288, height: 800, right: 288, bottom: 800 },
    selectors: { "sidebar-container": sheetContainer, "sidebar-footer": sheetFooter },
  });

  const { documentImpl, windowImpl, body } = makeFakeDom();
  const baseQueryAll = documentImpl.querySelectorAll.bind(documentImpl);
  documentImpl.querySelectorAll = (selector) => {
    if (selector === '[data-slot="sidebar"][data-mobile="true"]') return [mobileSheet];
    return baseQueryAll(selector);
  };
  documentImpl.createElement = (tag) => makeSidebarFakeElement({ tagName: tag.toUpperCase() });
  windowImpl.innerWidth = 360;
  windowImpl.innerHeight = 800;

  const anchor = findLeftSidebarAnchor(documentImpl, windowImpl);
  assert.ok(anchor, "expected anchor for open mobile sidebar sheet at 360px");
  assert.equal(anchor.docked, true);
  assert.equal(anchor.mobile, true);
  assert.equal(anchor.left, SIDEBAR_ANCHOR_INSET_PX);
  assert.equal(anchor.width, 288 - SIDEBAR_ANCHOR_INSET_PX * 2);
  assert.equal(anchor.bottom, 800 - sheetFooterRect.top + SIDEBAR_ANCHOR_INSET_PX);

  const guard = createReloadGuard({ windowImpl, documentImpl, isVoiceActive: () => false });
  guard.install();
  guard.requestReload(() => true);

  const banner = body.children[0];
  assert.equal(banner.getAttribute("data-placement"), "sidebar");
  const bannerBottomEdge = windowImpl.innerHeight - Number.parseFloat(banner.style.props.bottom);
  assert.ok(
    bannerBottomEdge <= sheetFooterRect.top,
    `banner bottom (${bannerBottomEdge}) must sit above sheet footer top (${sheetFooterRect.top})`,
  );
  guard.uninstall();
});

test("mo-59dmk5 B2: floating fallback switches to floating-top to avoid covering composer or Momento pill", () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  let composerRect = { left: 12, top: 680, width: 336, height: 100, right: 348, bottom: 780 };
  const composerEl = makeSidebarFakeElement({
    tagName: "DIV",
    attrs: { "data-chat-composer-main-surface": "" },
    rect: composerRect,
  });
  composerEl.getBoundingClientRect = () => ({ ...composerRect });

  const baseQueryAll = documentImpl.querySelectorAll.bind(documentImpl);
  documentImpl.querySelectorAll = (selector) => {
    if (selector === "[data-chat-composer-main-surface]") return [composerEl];
    return baseQueryAll(selector);
  };
  documentImpl.createElement = (tag) => makeSidebarFakeElement({
    tagName: tag.toUpperCase(),
    rect: { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 },
  });

  const guard = createReloadGuard({ windowImpl, documentImpl, isVoiceActive: () => false });
  guard.install();
  guard.requestReload(() => true);
  const banner = body.children[0];

  // Mobile 360x800 with sheet closed: bottom-left would overlap composer -> floating-top.
  windowImpl.innerWidth = 360;
  windowImpl.innerHeight = 800;
  composerRect = { left: 12, top: 680, width: 336, height: 100, right: 348, bottom: 780 };
  assert.equal(computeFloatingPlacement(documentImpl, windowImpl, banner).placement, "floating-top");
  guard.updateBannerPosition();
  assert.equal(banner.getAttribute("data-placement"), "floating-top");
  assert.equal(banner.style.props.top, `${FLOATING_TOP_OFFSET_PX}px`);
  assert.equal(banner.style.props.bottom, "auto");
  assert.equal(banner.style.props.left, `${FLOATING_EDGE_INSET_PX}px`);
  assert.ok(FLOATING_TOP_OFFSET_PX + 104 <= composerRect.top, "floating-top must not intersect mobile composer");

  // Collapsed desktop 1280x800: centered wide composer overlaps bottom-left -> floating-top.
  windowImpl.innerWidth = 1280;
  windowImpl.innerHeight = 800;
  composerRect = { left: 260, top: 676, width: 760, height: 104, right: 1020, bottom: 780 };
  guard.updateBannerPosition();
  assert.equal(banner.getAttribute("data-placement"), "floating-top");
  assert.ok(FLOATING_TOP_OFFSET_PX + 104 <= composerRect.top, "floating-top must not intersect 1280px composer");

  // Wide desktop 1920x1080: centered composer leaves generous left margin -> stays bottom-left floating.
  windowImpl.innerWidth = 1920;
  windowImpl.innerHeight = 1080;
  composerRect = { left: 560, top: 940, width: 800, height: 112, right: 1360, bottom: 1052 };
  guard.updateBannerPosition();
  assert.equal(banner.getAttribute("data-placement"), "floating");
  assert.equal(banner.style.props.top, undefined);
  assert.equal(banner.style.props.bottom, undefined);

  guard.uninstall();
});

test("mo-59dmk5 S1: light theme CSS uses :root:not(.dark) without prefers-color-scheme: light", () => {
  const css = readFileSync(new URL("../src/reload-guard.css", import.meta.url), "utf8");
  assert.match(css, /:root:not\(\.dark\)\s+\.t3-reload-guard-banner/);
  assert.equal(css.includes("@media (prefers-color-scheme: light)"), false);
  assert.equal(css.includes(":root.light"), false);
  assert.equal(css.includes('[data-theme="light"]'), false);
});

test("mo-59dmk5 S2: hideBanner keeps popup hidden even after poll ticks advance", () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const clock = makeFakeClock(10_000);
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    pollIntervalMs: 500,
    ...clock,
  });
  guard.install();
  guard.requestReload(() => true);
  assert.equal(body.children.length, 1);

  guard.hideBanner();
  assert.equal(body.children.length, 0);
  assert.equal(guard.hasPendingReload(), false);

  clock.advance(10_000);
  assert.equal(body.children.length, 0);
  guard.uninstall();
});

test("mo-59dmk5 S3: typing activity coalesces position updates via requestAnimationFrame instead of sync layout reads", () => {
  const composer = makeFakeElement({
    tagName: "TEXTAREA",
    value: "draft",
  });
  const { documentImpl, windowImpl, body } = makeFakeDom({ editors: [composer] });
  const rafQueue = [];
  windowImpl.requestAnimationFrame = (cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  windowImpl.cancelAnimationFrame = () => {};

  let rectReads = 0;
  const sidebar = makeSidebarFakeElement({
    tagName: "DIV",
    attrs: { "data-slot": "sidebar", "data-side": "left", "data-state": "expanded" },
    rect: { left: 0, top: 0, width: 260, height: 800, right: 260, bottom: 800 },
  });
  sidebar.getBoundingClientRect = () => {
    rectReads += 1;
    return { left: 0, top: 0, width: 260, height: 800, right: 260, bottom: 800 };
  };
  const baseQueryAll = documentImpl.querySelectorAll.bind(documentImpl);
  documentImpl.querySelectorAll = (selector) => {
    if (selector.includes('data-mobile="true"')) return [];
    if (selector.includes('data-slot="sidebar"')) return [sidebar];
    return baseQueryAll(selector);
  };
  documentImpl.createElement = (tag) => makeSidebarFakeElement({ tagName: tag.toUpperCase() });
  windowImpl.innerWidth = 1280;
  windowImpl.innerHeight = 800;

  const guard = createReloadGuard({ windowImpl, documentImpl, isVoiceActive: () => false });
  guard.install();
  guard.requestReload(() => true);
  assert.equal(body.children.length, 1);

  const readsAfterInitialRender = rectReads;
  documentImpl.dispatch("keydown", { target: composer, key: "a" });
  documentImpl.dispatch("keydown", { target: composer, key: "b" });
  documentImpl.dispatch("keydown", { target: composer, key: "c" });

  assert.equal(rectReads, readsAfterInitialRender, "keystrokes must not synchronously read layout");
  assert.equal(rafQueue.length, 1, "multiple keystrokes should coalesce into one rAF update");

  const cb = rafQueue.shift();
  cb();
  assert.ok(rectReads > readsAfterInitialRender, "rAF callback should perform the coalesced position update");
  guard.uninstall();
});

test("mo-59dmk5 N3: findLeftSidebarAnchor ignores unrelated <aside> panels", () => {
  const aside = makeSidebarFakeElement({
    tagName: "ASIDE",
    rect: { left: 0, top: 0, width: 260, height: 800, right: 260, bottom: 800 },
  });
  const { documentImpl, windowImpl } = makeFakeDom();
  const baseQueryAll = documentImpl.querySelectorAll.bind(documentImpl);
  documentImpl.querySelectorAll = (selector) => {
    if (selector === "aside") return [aside];
    return baseQueryAll(selector);
  };
  windowImpl.innerWidth = 1280;
  windowImpl.innerHeight = 800;

  assert.equal(findLeftSidebarAnchor(documentImpl, windowImpl), null);
});

test("mo-59dmk5 R2: uses real Momento pill and widget slot selectors without dead selectors", () => {
  const src = readFileSync(new URL("../src/reload-guard.mjs", import.meta.url), "utf8");
  assert.match(src, /"\.t3-native-bottom-pill"/);
  assert.match(src, /"\.t3-composer-widget-slot"/);
  assert.match(src, /"\[data-chat-composer-main-surface\]"/);
  assert.equal(src.includes(".t3-np-host"), false);
  assert.equal(src.includes(".t3-np-pill"), false);
  assert.equal(src.includes('"[data-chat-composer]"'), false);
});

test("mo-59dmk5 R2: floating fallback checks floating -> floating-top -> floating-top-right -> yielded against .t3-native-bottom-pill and .t3-composer-widget-slot", () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  let pillRect = null;
  let widgetRect = null;

  const pillEl = makeSidebarFakeElement({ tagName: "DIV", attrs: { class: "t3-native-bottom-pill" } });
  pillEl.getBoundingClientRect = () => (pillRect ? { ...pillRect } : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 });
  const widgetEl = makeSidebarFakeElement({ tagName: "DIV", attrs: { class: "t3-composer-widget-slot" } });
  widgetEl.getBoundingClientRect = () => (widgetRect ? { ...widgetRect } : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 });

  const baseQueryAll = documentImpl.querySelectorAll.bind(documentImpl);
  documentImpl.querySelectorAll = (selector) => {
    if (selector === ".t3-native-bottom-pill") return pillRect ? [pillEl] : [];
    if (selector === ".t3-composer-widget-slot") return widgetRect ? [widgetEl] : [];
    return baseQueryAll(selector);
  };
  documentImpl.createElement = (tag) => {
    const el = makeSidebarFakeElement({
      tagName: tag.toUpperCase(),
      rect: { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 },
    });
    const attrs = {};
    el.setAttribute = (k, v) => { attrs[k] = String(v); };
    el.getAttribute = (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null);
    el.removeAttribute = (k) => { delete attrs[k]; };
    return el;
  };

  const guard = createReloadGuard({ windowImpl, documentImpl, isVoiceActive: () => false });
  guard.install();
  guard.requestReload(() => true, { reason: "new-version", version: "v2" });
  const banner = body.children[0];

  // 1. Collapsed pill at bottom-right/center leaving bottom-left clear -> floating.
  windowImpl.innerWidth = 1280;
  windowImpl.innerHeight = 720;
  pillRect = { left: 400, top: 650, width: 480, height: 50, right: 880, bottom: 700 };
  widgetRect = null;
  guard.updateBannerPosition();
  assert.equal(banner.getAttribute("data-placement"), "floating");
  assert.equal(banner.getAttribute("aria-hidden"), null);

  // 2. Pill blocks bottom-left, top-left is clear -> floating-top.
  windowImpl.innerWidth = 1024;
  windowImpl.innerHeight = 768;
  pillRect = { left: 100, top: 300, width: 824, height: 440, right: 924, bottom: 740 };
  guard.updateBannerPosition();
  assert.equal(banner.getAttribute("data-placement"), "floating-top");
  assert.equal(banner.style.props.top, `${FLOATING_TOP_OFFSET_PX}px`);
  assert.equal(banner.style.props.left, `${FLOATING_EDGE_INSET_PX}px`);

  // 3. Expanded Momento pill blocks bottom-left AND top-left (y=80..740, left=100..620),
  //    but top-right (left=712..1012, top=12..116) is clear -> floating-top-right.
  windowImpl.innerWidth = 1024;
  windowImpl.innerHeight = 768;
  pillRect = { left: 100, top: 80, width: 520, height: 660, right: 620, bottom: 740 };
  guard.updateBannerPosition();
  assert.equal(banner.getAttribute("data-placement"), "floating-top-right");
  assert.equal(banner.style.props.top, `${FLOATING_TOP_RIGHT_OFFSET_PX}px`);
  assert.equal(banner.style.props.right, `${FLOATING_EDGE_INSET_PX}px`);
  assert.equal(banner.style.props.left, "auto");
  assert.equal(banner.getAttribute("aria-hidden"), null);

  // 4. Narrow 360x800 with tall expanded pill reaching near top blocks ALL positions -> yields cleanly without dismissing.
  windowImpl.innerWidth = 360;
  windowImpl.innerHeight = 800;
  pillRect = { left: 8, top: 10, width: 344, height: 770, right: 352, bottom: 780 };
  assert.equal(computeFloatingPlacement(documentImpl, windowImpl, banner).placement, "yielded");
  guard.updateBannerPosition();
  assert.equal(banner.getAttribute("data-placement"), "yielded");
  assert.equal(banner.getAttribute("aria-hidden"), "true");
  assert.equal(banner.style.props.visibility, "hidden");
  assert.equal(banner.style.props["pointer-events"], "none");
  assert.equal(guard.hasPendingReload(), true, "yielding must NOT mark pending reload dismissed");

  // 5. Pill collapses -> popup automatically re-appears at floating-top (or floating) without re-requesting reload.
  pillRect = { left: 8, top: 690, width: 344, height: 50, right: 352, bottom: 740 };
  widgetRect = { left: 8, top: 640, width: 344, height: 42, right: 352, bottom: 682 };
  guard.updateBannerPosition();
  assert.equal(banner.getAttribute("data-placement"), "floating-top");
  assert.equal(banner.getAttribute("aria-hidden"), null);
  assert.equal(banner.style.props.visibility, undefined);
  assert.equal(banner.style.props["pointer-events"], undefined);

  guard.uninstall();
});

test("mo-59dmk5 R3: repeated updateBannerPosition while yielded writes aria-hidden once to avoid MutationObserver loop", () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const pillRect = { left: 8, top: 10, width: 344, height: 770, right: 352, bottom: 780 };
  const pillEl = makeSidebarFakeElement({ tagName: "DIV", attrs: { class: "t3-native-bottom-pill" } });
  pillEl.getBoundingClientRect = () => ({ ...pillRect });

  const baseQueryAll = documentImpl.querySelectorAll.bind(documentImpl);
  documentImpl.querySelectorAll = (selector) => {
    if (selector === ".t3-native-bottom-pill") return [pillEl];
    return baseQueryAll(selector);
  };

  let banner = null;
  let ariaHiddenWrites = 0;
  let ariaHiddenRemovals = 0;
  documentImpl.createElement = (tag) => {
    const el = makeSidebarFakeElement({
      tagName: tag.toUpperCase(),
      rect: { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 },
    });
    const attrs = {};
    el.setAttribute = (k, v) => {
      if (k === "aria-hidden" && el === banner) ariaHiddenWrites += 1;
      attrs[k] = String(v);
    };
    el.getAttribute = (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null);
    el.removeAttribute = (k) => {
      if (k === "aria-hidden" && el === banner) ariaHiddenRemovals += 1;
      delete attrs[k];
    };
    if (!banner) banner = el;
    return el;
  };

  windowImpl.innerWidth = 360;
  windowImpl.innerHeight = 800;

  const guard = createReloadGuard({ windowImpl, documentImpl, isVoiceActive: () => false });
  guard.install();
  guard.requestReload(() => true, { reason: "new-version", version: "v2" });
  assert.equal(body.children[0], banner);

  assert.equal(banner.getAttribute("data-placement"), "yielded");
  assert.equal(banner.getAttribute("aria-hidden"), "true");
  assert.equal(ariaHiddenWrites, 1);

  // Calling updateBannerPosition again while still yielded must NOT re-write aria-hidden.
  guard.updateBannerPosition();
  guard.updateBannerPosition();
  assert.equal(ariaHiddenWrites, 1, "aria-hidden must be written only once while yielded");
  assert.equal(ariaHiddenRemovals, 0);

  guard.uninstall();
});

test("mo-vavexl: native bottom pill inputs, textareas, and contenteditable trigger beforeunload protection while buttons/checkboxes do not", () => {
  const pillInput = makeFakeElement({
    tagName: "INPUT",
    value: "",
    attrs: { type: "text" },
    closestMatches: { "t3-native-bottom-pill": true },
  });
  const pillTextarea = makeFakeElement({
    tagName: "TEXTAREA",
    value: "",
    closestMatches: { "t3-native-bottom-pill": true },
  });
  const pillEditable = makeFakeElement({
    tagName: "DIV",
    isContentEditable: true,
    textContent: "",
    attrs: { contenteditable: "true" },
    closestMatches: { "t3-native-bottom-pill": true },
  });
  const pillCheckbox = makeFakeElement({
    tagName: "INPUT",
    value: "on",
    attrs: { type: "checkbox" },
    closestMatches: { "t3-native-bottom-pill": true },
  });
  const pillButton = makeFakeElement({
    tagName: "BUTTON",
    closestMatches: { "t3-native-bottom-pill": true },
  });
  const { documentImpl, windowImpl } = makeFakeDom({
    editors: [pillInput, pillTextarea, pillEditable, pillCheckbox],
    activeElement: null,
  });
  const clock = makeFakeClock(10_000);
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    typingGraceMs: 10_000,
    ...clock,
  });
  guard.install();

  // Checkbox/button inside pill must NOT trigger typing/draft protection.
  documentImpl.activeElement = pillCheckbox;
  documentImpl.dispatch("keydown", { target: pillCheckbox, key: " " });
  assert.equal(guard.getBlockReason(), null);
  const checkboxEvent = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", checkboxEvent);
  assert.equal(checkboxEvent.defaultPrevented, false);

  documentImpl.activeElement = pillButton;
  documentImpl.dispatch("keydown", { target: pillButton, key: "Enter" });
  assert.equal(guard.getBlockReason(), null);

  // Typing in pill text input triggers typing protection and blocks beforeunload.
  documentImpl.activeElement = pillInput;
  documentImpl.dispatch("keydown", { target: pillInput, key: "h" });
  assert.equal(guard.getBlockReason(), "typing");
  const typingEvent = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", typingEvent);
  assert.equal(typingEvent.defaultPrevented, true);
  assert.equal(typingEvent.returnValue, "");

  // Typing grace expires -> idle again.
  clock.advance(10_001);
  assert.equal(guard.getBlockReason(), null);

  // Draft text in pill textarea blocks beforeunload even when unfocused.
  documentImpl.activeElement = null;
  pillTextarea.value = "Approval note";
  assert.equal(guard.getBlockReason(), "draft");
  const textareaEvent = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", textareaEvent);
  assert.equal(textareaEvent.defaultPrevented, true);

  // Draft text in pill contenteditable blocks beforeunload.
  pillTextarea.value = "";
  pillEditable.textContent = "Markdown review note";
  assert.equal(guard.getBlockReason(), "draft");
  const editableEvent = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", editableEvent);
  assert.equal(editableEvent.defaultPrevented, true);

  guard.uninstall();
});

test("mo-vavexl: active update popup blocks second beforeunload within doubleUnloadWindowMs, idle timer, and preloadError until Reload click", () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  windowImpl.location.protocol = "t3code:";
  const clock = makeFakeClock(50_000);
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    idleReloadDelayMs: 500,
    pollIntervalMs: 250,
    ...clock,
  });
  guard.install();

  // First desktop beforeunload shows the "New version available" popup.
  const first = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", first);
  assert.equal(first.defaultPrevented, true);
  assert.equal(body.children.length, 1);
  assert.equal(guard.hasPendingReload(), true);
  assert.equal(windowImpl.reloadCount, 0);

  // Second beforeunload immediately within doubleUnloadWindowMs MUST stay blocked
  // while the update popup is visible (never silently restart after showing popup).
  clock.advance(500);
  const second = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", second);
  assert.equal(second.defaultPrevented, true);
  assert.equal(second.returnValue, "");
  assert.equal(body.children.length, 1);
  assert.equal(windowImpl.reloadCount, 0);

  // A subsequent vite:preloadError request (even with autoReload: true) stays deferred.
  let preloadRan = 0;
  const preloadRes = guard.requestReload(() => {
    preloadRan += 1;
    return true;
  }, { reason: "vite:preloadError", autoReload: true });
  assert.equal(preloadRes.reloaded, false);
  assert.equal(preloadRes.deferred, true);
  assert.equal(preloadRan, 0);

  // Advancing idle/poll timers long past idleReloadDelayMs never reloads.
  clock.advance(60_000);
  assert.equal(preloadRan, 0);
  assert.equal(windowImpl.reloadCount, 0);
  assert.equal(body.children.length, 1);

  // Another beforeunload within doubleUnloadWindowMs is STILL blocked.
  const third = makeBeforeUnloadEvent();
  windowImpl.dispatch("beforeunload", third);
  assert.equal(third.defaultPrevented, true);
  assert.equal(windowImpl.reloadCount, 0);

  // Only explicit user click on Reload executes the reload.
  body.children[0].children[1].children[0].click();
  assert.equal(preloadRan, 1);
  assert.equal(body.children.length, 0);
  guard.uninstall();
});

test("mo-vavexl: typing in sidebar Search does not claim draft is saved in composer", () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const sidebarSearch = makeFakeElement({
    tagName: "INPUT",
    value: "my search query",
    attrs: {
      type: "search",
      placeholder: "Search threads...",
    },
    closest: (selector) => (selector.includes("sidebar") ? {} : null),
  });
  documentImpl.activeElement = sidebarSearch;
  const baseQueryAll = documentImpl.querySelectorAll.bind(documentImpl);
  documentImpl.querySelectorAll = (selector) => {
    if (selector.includes("textarea") || selector.includes("input")) return [sidebarSearch];
    return baseQueryAll(selector);
  };

  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
  });
  guard.install();
  documentImpl.dispatch("keydown", { target: sidebarSearch, key: "y" });
  guard.requestReload(() => true, { reason: "new-version" });

  assert.equal(body.children.length, 1);
  const msg = body.children[0].children[0].children[1].textContent;
  assert.equal(msg.includes("Draft saved in composer"), false, `unexpected misleading message: ${msg}`);
  assert.equal(msg, "Finish what you're typing, then reload when ready.");
  guard.uninstall();
});

test("mo-vavexl: non-composer textarea (e.g. Settings Theme JSON editor) does not claim draft saved in composer, while real chat composer does", () => {
  const themeJsonTextarea = makeFakeElement({
    tagName: "TEXTAREA",
    value: '{"primary":"#3b82f6"}',
    attrs: {
      "aria-label": "Theme JSON",
      placeholder: "Paste theme JSON...",
    },
  });
  const { documentImpl: settingsDoc, windowImpl: settingsWin, body: settingsBody } = makeFakeDom({
    editors: [themeJsonTextarea],
    activeElement: themeJsonTextarea,
  });
  const settingsGuard = createReloadGuard({
    windowImpl: settingsWin,
    documentImpl: settingsDoc,
    isVoiceActive: () => false,
  });
  settingsGuard.install();
  settingsDoc.dispatch("keydown", { target: themeJsonTextarea, key: "}" });
  settingsGuard.requestReload(() => true, { reason: "new-version" });

  assert.equal(settingsBody.children.length, 1);
  const settingsMsg = settingsBody.children[0].children[0].children[1].textContent;
  assert.equal(settingsMsg.includes("Draft saved in composer"), false, `unexpected misleading message for Settings textarea: ${settingsMsg}`);
  assert.equal(settingsMsg, "Finish what you're typing, then reload when ready.");
  settingsGuard.uninstall();

  // Real chat composer inside [data-chat-composer-stack="true"] DOES claim "Draft saved in composer."
  const chatComposerTextarea = makeFakeElement({
    tagName: "TEXTAREA",
    value: "Hello from real chat composer",
    closestMatches: { "data-chat-composer-stack": {} },
  });
  const { documentImpl: chatDoc, windowImpl: chatWin, body: chatBody } = makeFakeDom({
    editors: [chatComposerTextarea],
    activeElement: chatComposerTextarea,
  });
  const chatGuard = createReloadGuard({
    windowImpl: chatWin,
    documentImpl: chatDoc,
    isVoiceActive: () => false,
  });
  chatGuard.install();
  chatGuard.requestReload(() => true, { reason: "new-version" });

  assert.equal(chatBody.children.length, 1);
  const chatMsg = chatBody.children[0].children[0].children[1].textContent;
  assert.equal(chatMsg, "Draft saved in composer. Reload when ready.");
  chatGuard.uninstall();
});

test("mo-vavexl: dismissing update banner rejects deferred preload promises and resolves Suspense dismiss waiters for error-boundary recovery", async () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const dispatchedEvents = [];
  windowImpl.dispatchEvent = (ev) => {
    dispatchedEvents.push(ev);
    return true;
  };
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
  });
  guard.install();

  const dismissCallbacks = [];
  guard.onBannerDismiss((detail) => dismissCallbacks.push(detail));

  guard.requestReload(() => true, { reason: "vite:preloadError", autoReload: false });
  assert.equal(body.children.length, 1);
  assert.equal(guard.isDismissed("vite:preloadError"), false);

  const startupErr = new Error("Failed to fetch dynamically imported module: startup.js");
  const deferredPromise = guard.createDeferredErrorPromise(startupErr, "vite:preloadError");
  const suspenseWaiter = guard.waitForBannerDismiss("vite:preloadError");

  let settled = false;
  let caughtErr = null;
  let suspenseResolved = false;
  const checkDeferred = deferredPromise.catch((err) => {
    settled = true;
    caughtErr = err;
  });
  const checkSuspense = suspenseWaiter.then(() => {
    suspenseResolved = true;
  });

  // While banner is visible, promises stay pending so no unhandled rejection or premature crash occurs.
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(suspenseResolved, false);

  // Clicking dismiss (x) rejects deferred preload promise with the exact original error
  // and resolves the Suspense waiter so error boundaries can render Reload recovery UI.
  const dismissBtn = body.children[0].children[1].children[1];
  dismissBtn.click();
  await Promise.all([checkDeferred, checkSuspense]);

  assert.equal(guard.isDismissed("vite:preloadError"), true);
  assert.equal(settled, true);
  assert.equal(caughtErr, startupErr);
  assert.equal(suspenseResolved, true);
  assert.equal(dismissCallbacks.length, 1);
  assert.equal(dismissCallbacks[0].reason, "vite:preloadError");
  assert.ok(dispatchedEvents.some((ev) => ev?.type === "t3-reload-guard:dismissed"));

  // Subsequent deferred promises while already dismissed reject immediately.
  const secondErr = new Error("Failed to fetch dynamically imported module: settings.js");
  await assert.rejects(
    guard.createDeferredErrorPromise(secondErr, "vite:preloadError"),
    (err) => err === secondErr,
  );
  // Subsequent waitForBannerDismiss while already dismissed resolves immediately.
  await guard.waitForBannerDismiss("vite:preloadError");

  guard.uninstall();
});

test("mo-vavexl R3: Appearance Prompt font preview with data-testid=composer-editor is not treated as a chat composer draft", () => {
  const fontPreview = makeFakeElement({
    tagName: "DIV",
    isContentEditable: true,
    textContent: "The quick brown fox jumps over the lazy dog",
    attrs: {
      "data-testid": "composer-editor",
      "aria-label": "Prompt font preview",
      contenteditable: "true",
    },
    closestMatches: { "data-testid": {} },
  });
  const themeJsonTextarea = makeFakeElement({
    tagName: "TEXTAREA",
    value: '{"primary":"#3b82f6"}',
    attrs: {
      "aria-label": "Theme JSON",
    },
  });
  const { documentImpl, windowImpl, body } = makeFakeDom({
    editors: [fontPreview, themeJsonTextarea],
    activeElement: themeJsonTextarea,
  });
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
  });
  guard.install();
  documentImpl.dispatch("keydown", { target: themeJsonTextarea, key: "}" });
  guard.requestReload(() => true, { reason: "new-version", version: "v2" });

  assert.equal(body.children.length, 1);
  const msg = body.children[0].children[0].children[1].textContent;
  assert.equal(msg, "Finish what you're typing, then reload when ready.");
  guard.uninstall();
});

test("mo-vavexl R3: version rollback in checkForNewVersion settles pending deferred preload errors and Suspense waiters", async () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  let serverVersion = "v2";
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
    initialVersion: "v1",
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ version: serverVersion }),
    }),
  });
  guard.install();

  // First poll sees v2 -> shows banner with version "v2".
  const firstPoll = await guard.checkForNewVersion({ force: true });
  assert.equal(firstPoll.changed, true);
  assert.equal(body.children.length, 1);

  // While v2 banner is active, a deferred preload error and Suspense waiter are registered.
  const err = new Error("Failed to fetch dynamically imported module: chunk.js");
  const deferredPromise = guard.createDeferredErrorPromise(err, "vite:preloadError");
  const suspenseWaiter = guard.waitForBannerDismiss("tanstack-router-reload");

  let caughtErr = null;
  let suspenseResolved = false;
  const checkDeferred = deferredPromise.catch((e) => {
    caughtErr = e;
  });
  const checkSuspense = suspenseWaiter.then(() => {
    suspenseResolved = true;
  });

  // Server rolls back to baseline "v1" -> banner is cleared AND deferred waiters settle immediately.
  serverVersion = "v1";
  const rollbackPoll = await guard.checkForNewVersion({ force: true });
  assert.equal(rollbackPoll.cleared, true);
  assert.equal(body.children.length, 0);

  await Promise.all([checkDeferred, checkSuspense]);
  assert.equal(caughtErr, err);
  assert.equal(suspenseResolved, true);
  guard.uninstall();
});

test("mo-vavexl R4: discarded deferred preload promises (CSS dependency loop) do not emit unhandledRejection while awaiting callers still receive the error", async () => {
  const { documentImpl, windowImpl } = makeFakeDom();
  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
  });
  guard.install();
  guard.requestReload(() => true, { reason: "vite:preloadError", autoReload: false });

  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const cssErr = new Error("Unable to preload CSS for settings.css");
    // Fire-and-forget CSS error call (return value discarded).
    guard.createDeferredErrorPromise(cssErr, "vite:preloadError");

    const jsErr = new Error("Failed to fetch dynamically imported module: settings.js");
    const awaitedPromise = guard.createDeferredErrorPromise(jsErr, "vite:preloadError");
    let caught = null;
    const settled = awaitedPromise.catch((e) => {
      caught = e;
    });

    guard.dismissPendingReload();
    await settled;
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(caught, jsErr);
    assert.equal(unhandled.length, 0, "discarded deferred CSS promise must not emit unhandledRejection");
  } finally {
    process.off("unhandledRejection", onUnhandled);
    guard.uninstall();
  }
});

test("mo-vavexl R4: thread titled 'Preview build' keeps composer protected while untouched Appearance sample text does not activate draft protection", () => {
  // 1. Thread titled "Preview build" wraps a genuine chat composer.
  const genuineComposer = makeFakeElement({
    tagName: "DIV",
    isContentEditable: true,
    textContent: "Hello from Preview build thread",
    attrs: {
      "data-testid": "composer-editor",
      "aria-label": "Message input",
      contenteditable: "true",
    },
    closestMatches: {
      "data-testid": {},
      'aria-label*="preview"': {},
    },
  });
  assert.equal(isChatComposerElement(genuineComposer), true);
  const threadDom = makeFakeDom({ editors: [genuineComposer] });
  assert.equal(hasUnsentChatComposerText(threadDom.documentImpl), true);
  assert.equal(hasUnsentComposerText(threadDom.documentImpl), true);

  // 2. Untouched Appearance Prompt font preview sample text must NOT activate draft protection.
  const untouchedPreview = makeFakeElement({
    tagName: "DIV",
    isContentEditable: true,
    textContent: "The quick brown fox jumps over the lazy dog",
    attrs: {
      "data-testid": "composer-editor",
      "aria-label": "Prompt font preview",
      contenteditable: "true",
    },
    closestMatches: { "data-testid": {} },
  });
  assert.equal(isChatComposerElement(untouchedPreview), false);
  const appearanceDom = makeFakeDom({ editors: [untouchedPreview] });
  assert.equal(hasUnsentChatComposerText(appearanceDom.documentImpl), false);
  assert.equal(hasUnsentComposerText(appearanceDom.documentImpl), false);
});

test("mo-vavexl R5: version rollback marks deferred preload errors for silent router retry while manual dismiss does not", async () => {
  const { documentImpl, windowImpl } = makeFakeDom();
  let serverVersion = "v1-baseline";
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ version: serverVersion }),
  });

  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    fetchImpl,
    enableVersionCheck: true,
    isVoiceActive: () => false,
  });
  guard.install();
  try {
    // Establish baseline v1, then observe v2 rollout.
    await guard.checkForNewVersion({ force: true });
    serverVersion = "v2-rollout";
    await guard.checkForNewVersion({ force: true });

    // Trigger vite:preloadError while v2 is active.
    guard.requestReload(() => true, { reason: "vite:preloadError", autoReload: false });
    const rollbackErr = new TypeError("error loading dynamically imported module: _chat.settings.js");
    const deferred = guard.createDeferredErrorPromise(rollbackErr, "vite:preloadError");
    let caught = null;
    const settled = deferred.catch((err) => {
      caught = err;
    });

    // Server rolls back to v1-baseline -> banner clears and error is marked rollback-cleared.
    serverVersion = "v1-baseline";
    const res = await guard.checkForNewVersion({ force: true });
    assert.equal(res.cleared, true);
    await settled;
    assert.equal(caught, rollbackErr);
    assert.equal(guard.consumeRollbackClearedError(rollbackErr), true, "rollback-cleared error must be consumable once");
    assert.equal(guard.consumeRollbackClearedError(rollbackErr), false, "second consume must return false to prevent loops");

    // Manual dismiss must NOT mark the error as rollback-cleared.
    guard.requestReload(() => true, { reason: "vite:preloadError", autoReload: false });
    const manualErr = new TypeError("error loading dynamically imported module: _chat.other.js");
    const manualDeferred = guard.createDeferredErrorPromise(manualErr, "vite:preloadError");
    let manualCaught = null;
    const manualSettled = manualDeferred.catch((err) => {
      manualCaught = err;
    });
    guard.dismissPendingReload();
    await manualSettled;
    assert.equal(manualCaught, manualErr);
    assert.equal(guard.consumeRollbackClearedError(manualErr), false, "manual dismiss must not mark error as rollback-cleared");
  } finally {
    guard.uninstall();
  }
});

test("mo-uiy4ok: collectComposerEditors and hasActiveVoiceDomIndicator coalesce DOM queries into a single querySelectorAll call", () => {
  const queries = [];
  const doc = {
    querySelectorAll(selector) {
      queries.push(selector);
      return [];
    },
  };
  assert.deepEqual(collectComposerEditors(doc), []);
  assert.equal(queries.length, 1, "expected single combined querySelectorAll for composer editors");
  assert.equal(hasActiveVoiceDomIndicator(doc), false);
  assert.equal(queries.length, 2, "expected single combined querySelectorAll for voice indicators");
});

test("mo-uiy4ok: reload-guard MutationObserver ignores editable composer, timeline row, and banner mutations", () => {
  const { documentImpl, windowImpl, body } = makeFakeDom();
  const observers = [];
  const rafQueue = [];
  windowImpl.MutationObserver = class {
    constructor(cb) {
      this.cb = cb;
      observers.push(this);
    }
    observe() {}
    disconnect() {}
  };
  windowImpl.requestAnimationFrame = (cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  windowImpl.cancelAnimationFrame = () => {};

  const composer = {
    nodeType: 1,
    tagName: "DIV",
    isContentEditable: true,
    closest: () => composer,
  };
  const timelineNode = {
    nodeType: 1,
    tagName: "SPAN",
    isContentEditable: false,
    closest: (sel) => (sel === "[data-timeline-row-id]" ? {} : null),
  };
  const sidebarNode = {
    nodeType: 1,
    tagName: "DIV",
    isContentEditable: false,
    closest: () => null,
  };

  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => false,
  });
  guard.install();
  guard.requestReload(() => true, { reason: "new-version", autoReload: false, version: "9.9.9" });

  assert.equal(observers.length, 1);
  assert.equal(body.children.length, 1);
  const banner = body.children[0];
  const before = rafQueue.length;

  observers[0].cb([{ target: composer }]);
  observers[0].cb([{ target: timelineNode }]);
  observers[0].cb([{ target: banner }]);
  assert.equal(rafQueue.length, before, "composer, timeline, and banner mutations must not schedule layout");

  observers[0].cb([{ target: sidebarNode }]);
  assert.equal(rafQueue.length, before + 1, "sidebar mutation must still schedule banner layout");
  guard.uninstall();
});

test("mo-uiy4ok: noteUserActivity switches banner message to voice active when voice starts while typing in composer", () => {
  let voiceActive = false;
  const composer = makeFakeElement({
    tagName: "TEXTAREA",
    value: "hello draft",
    attrs: { "data-testid": "prompt-input" },
  });
  composer.closest = (selector) => (selector.includes("chat-composer") ? composer : null);
  composer.matches = (selector) => selector.includes("textarea") || selector.includes("chat-composer");
  const { documentImpl, windowImpl, body } = makeFakeDom({
    editors: [composer],
    activeElement: composer,
  });

  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isVoiceActive: () => voiceActive,
  });
  guard.install();
  try {
    guard.requestReload(() => true, { reason: "new-version", autoReload: false, version: "9.9.9" });
    assert.equal(body.children.length, 1);
    const banner = body.children[0];
    assert.equal(
      banner._messageEl.textContent,
      "Draft saved in composer. Reload when ready.",
      "initial banner should show composer draft message",
    );

    // Voice starts while user is still typing in the chat composer.
    voiceActive = true;
    documentImpl.dispatch("input", { target: composer });
    assert.equal(
      banner._messageEl.textContent,
      "Voice input is active. Reload when ready.",
      "banner must immediately switch to voice active message instead of staying stale",
    );
  } finally {
    guard.uninstall();
  }
});

test("mo-hivpoc: reload guard registers beforeunload in capture phase and keeps window.__t3ReloadGuardPending synced", () => {
  const { documentImpl, windowImpl } = makeFakeDom();
  const capturedCalls = [];
  const origAdd = windowImpl.addEventListener.bind(windowImpl);
  const origRemove = windowImpl.removeEventListener.bind(windowImpl);
  windowImpl.addEventListener = (type, fn, opts) => {
    if (type === "beforeunload") capturedCalls.push({ action: "add", opts });
    return origAdd(type, fn, opts);
  };
  windowImpl.removeEventListener = (type, fn, opts) => {
    if (type === "beforeunload") capturedCalls.push({ action: "remove", opts });
    return origRemove(type, fn, opts);
  };

  const guard = createReloadGuard({
    windowImpl,
    documentImpl,
    isDesktop: true,
    isVoiceActive: () => false,
  });
  guard.install();
  assert.deepEqual(capturedCalls, [{ action: "add", opts: true }]);

  guard.requestReload(() => true, { reason: "new-version", version: "v2" });
  assert.equal(windowImpl.__t3ReloadGuardPending, true);

  guard.dismissPendingReload();
  assert.equal(windowImpl.__t3ReloadGuardPending, false);

  guard.requestReload(() => true, { reason: "new-version", version: "v3" });
  assert.equal(windowImpl.__t3ReloadGuardPending, true);

  guard.triggerPendingReloadNow();
  assert.equal(windowImpl.__t3ReloadGuardPending, false);

  guard.uninstall();
  assert.deepEqual(capturedCalls, [
    { action: "add", opts: true },
    { action: "remove", opts: true },
  ]);
});
