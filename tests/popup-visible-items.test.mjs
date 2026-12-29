import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  DEFAULT_POPUP_VISIBLE_ITEMS_CONFIG,
  DEFAULT_POPUP_VISIBLE_ITEMS_COUNT,
  POPUP_LIST_HEADER_HEIGHT_PX,
  POPUP_LIST_PANEL_PADDING_PX,
  POPUP_LIST_ROW_GAP_PX,
  POPUP_LIST_ROW_HEIGHT_PX,
  POPUP_LIST_SHELL_BORDER_PX,
  POPUP_LIST_SHELL_CHROME_PX,
  POPUP_LIST_TAB_BAR_HEIGHT_PX,
  POPUP_MIN_LIST_HEIGHT_PX,
  POPUP_VISIBLE_ITEMS_CHANGE_EVENT,
  POPUP_VISIBLE_ITEMS_COPY,
  PopupVisibleItemsSettingsRow,
  STORAGE_KEY_POPUP_VISIBLE_ITEMS,
  STORAGE_KEY_UI_LOCALE,
  UI_LOCALE_CHANGE_EVENT,
  buildPopupHeightCssVars,
  buildPopupVisibleItemsSettingElement,
  collectPopupResizeTargets,
  computePopupListMaxHeightPx,
  getPopupVisibleItemsCopy,
  installPopupVisibleItemsSettingsInjector,
  isAppearanceSettingsRoute,
  measureAvailablePopupPanelHeightPx,
  normalizePopupVisibleItemsConfig,
  readPopupVisibleItemsConfig,
  resolvePopupItemsLocale,
  subscribePopupVisibleItemsConfig,
  validatePopupVisibleItemsInput,
  writePopupVisibleItemsConfig,
} from "../src/popup-visible-items.mjs";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function makeEventWindow() {
  const listeners = new Map();
  return {
    innerHeight: 900,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const set = listeners.get(event.type);
      if (!set) return true;
      for (const fn of [...set]) fn(event);
      return true;
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

test("default popup visible items count is taller than legacy 3-item cap", () => {
  assert.ok(DEFAULT_POPUP_VISIBLE_ITEMS_COUNT > 3);
  assert.equal(DEFAULT_POPUP_VISIBLE_ITEMS_CONFIG.mode, "count");
  assert.equal(DEFAULT_POPUP_VISIBLE_ITEMS_CONFIG.count, DEFAULT_POPUP_VISIBLE_ITEMS_COUNT);
});

test("validatePopupVisibleItemsInput accepts any positive integer and unlimited mode", () => {
  assert.deepEqual(validatePopupVisibleItemsInput("1"), { valid: true, mode: "count", count: 1, error: null });
  assert.deepEqual(validatePopupVisibleItemsInput("8"), { valid: true, mode: "count", count: 8, error: null });
  assert.deepEqual(validatePopupVisibleItemsInput("50"), { valid: true, mode: "count", count: 50, error: null });
  assert.deepEqual(validatePopupVisibleItemsInput("9999"), { valid: true, mode: "count", count: 9999, error: null });
  assert.deepEqual(validatePopupVisibleItemsInput(250), { valid: true, mode: "count", count: 250, error: null });
  assert.deepEqual(validatePopupVisibleItemsInput(""), { valid: true, mode: "unlimited", count: null, error: null });
  assert.deepEqual(validatePopupVisibleItemsInput("   "), { valid: true, mode: "unlimited", count: null, error: null });
  assert.deepEqual(validatePopupVisibleItemsInput("unlimited"), { valid: true, mode: "unlimited", count: null, error: null });
  assert.deepEqual(validatePopupVisibleItemsInput(null), { valid: true, mode: "unlimited", count: null, error: null });
});

test("validatePopupVisibleItemsInput rejects invalid values in en-GB and th", () => {
  for (const invalid of ["0", "-5", "3.5", "abc", NaN, Infinity, 0, -1, 2.2]) {
    const en = validatePopupVisibleItemsInput(invalid, "en-GB");
    const th = validatePopupVisibleItemsInput(invalid, "th");
    assert.equal(en.valid, false, `expected invalid en-GB for ${String(invalid)}`);
    assert.equal(th.valid, false, `expected invalid th for ${String(invalid)}`);
    assert.ok(en.error && en.error.length > 0);
    assert.ok(th.error && th.error.length > 0);
    assert.notEqual(en.error, th.error);
  }
});

test("persistence write/read/subscribe round-trips across in-tab and cross-tab events", () => {
  const storage = makeMemoryStorage();
  const win = makeEventWindow();
  const seen = [];
  const unsub = subscribePopupVisibleItemsConfig((next) => seen.push(next), { storage, windowObj: win });

  assert.deepEqual(readPopupVisibleItemsConfig(storage), DEFAULT_POPUP_VISIBLE_ITEMS_CONFIG);

  writePopupVisibleItemsConfig({ mode: "count", count: 50 }, storage, win);
  assert.deepEqual(readPopupVisibleItemsConfig(storage), { mode: "count", count: 50 });
  assert.equal(JSON.parse(storage.getItem(STORAGE_KEY_POPUP_VISIBLE_ITEMS)).count, 50);

  writePopupVisibleItemsConfig({ mode: "unlimited", count: null }, storage, win);
  assert.deepEqual(readPopupVisibleItemsConfig(storage), { mode: "unlimited", count: null });

  // Simulate cross-tab storage event
  storage.setItem(STORAGE_KEY_POPUP_VISIBLE_ITEMS, JSON.stringify({ mode: "count", count: 12 }));
  win.dispatchEvent({ type: "storage", key: STORAGE_KEY_POPUP_VISIBLE_ITEMS });

  assert.equal(seen.length, 3);
  assert.deepEqual(seen[0], { mode: "count", count: 50 });
  assert.deepEqual(seen[1], { mode: "unlimited", count: null });
  assert.deepEqual(seen[2], { mode: "count", count: 12 });

  unsub();
  assert.equal(win.listenerCount("storage"), 0);
  assert.equal(win.listenerCount(POPUP_VISIBLE_ITEMS_CHANGE_EVENT), 0);
});

test("normalizePopupVisibleItemsConfig falls back safely on corrupt stored JSON", () => {
  const storage = makeMemoryStorage();
  storage.setItem(STORAGE_KEY_POPUP_VISIBLE_ITEMS, "{not-json");
  assert.deepEqual(readPopupVisibleItemsConfig(storage), DEFAULT_POPUP_VISIBLE_ITEMS_CONFIG);
  assert.deepEqual(normalizePopupVisibleItemsConfig({ mode: "count", count: -3 }), DEFAULT_POPUP_VISIBLE_ITEMS_CONFIG);
  assert.deepEqual(normalizePopupVisibleItemsConfig({ mode: "unlimited" }), { mode: "unlimited", count: null });
});

test("computePopupListMaxHeightPx constrains large counts and unlimited mode to viewport", () => {
  const smallCountTallViewport = computePopupListMaxHeightPx({
    config: { mode: "count", count: 3 },
    viewportHeightPx: 900,
  });
  const expected3 = 3 * POPUP_LIST_ROW_HEIGHT_PX + 2 * POPUP_LIST_ROW_GAP_PX;
  assert.equal(smallCountTallViewport.configuredListPx, expected3);
  assert.equal(smallCountTallViewport.effectiveListPx, expected3);
  assert.equal(smallCountTallViewport.isViewportConstrained, false);

  const largeCountSmallViewport = computePopupListMaxHeightPx({
    config: { mode: "count", count: 50 },
    viewportHeightPx: 600,
  });
  assert.ok(largeCountSmallViewport.configuredListPx > largeCountSmallViewport.availableListPx);
  assert.equal(largeCountSmallViewport.effectiveListPx, largeCountSmallViewport.availableListPx);
  assert.equal(largeCountSmallViewport.effectivePanelPx, largeCountSmallViewport.availablePanelPx);
  assert.equal(largeCountSmallViewport.isViewportConstrained, true);

  const unlimitedTallViewport = computePopupListMaxHeightPx({
    config: { mode: "unlimited", count: null },
    viewportHeightPx: 1080,
  });
  assert.equal(unlimitedTallViewport.configuredListPx, null);
  assert.equal(unlimitedTallViewport.effectivePanelPx, 900);
  assert.equal(unlimitedTallViewport.effectiveListPx, 900 - POPUP_LIST_HEADER_HEIGHT_PX - POPUP_LIST_PANEL_PADDING_PX);
  assert.equal(unlimitedTallViewport.isViewportConstrained, true);
  assert.ok(unlimitedTallViewport.effectiveListPx > largeCountSmallViewport.effectiveListPx);

  const tinyViewport = computePopupListMaxHeightPx({
    config: { mode: "count", count: 100 },
    viewportHeightPx: 200,
  });
  assert.ok(tinyViewport.effectiveListPx >= POPUP_MIN_LIST_HEIGHT_PX);
});

test("buildPopupHeightCssVars outputs configured and available viewport CSS custom properties", () => {
  const varsCount = buildPopupHeightCssVars({ mode: "count", count: 8 }, 520);
  assert.equal(varsCount["--t3-pill-visible-items-mode"], "count");
  assert.equal(varsCount["--t3-pill-visible-items-count"], "8");
  assert.equal(varsCount["--t3-pill-available-height"], "520px");
  assert.equal(varsCount["--t3-pill-list-configured-height"], `${8 * 50 + 7 * 4}px`);
  assert.equal(varsCount["--t3-pill-panel-configured-height"], `${8 * 50 + 7 * 4 + POPUP_LIST_HEADER_HEIGHT_PX + POPUP_LIST_PANEL_PADDING_PX}px`);

  const varsUnlimited = buildPopupHeightCssVars({ mode: "unlimited", count: null }, 720);
  assert.equal(varsUnlimited["--t3-pill-visible-items-mode"], "unlimited");
  assert.equal(varsUnlimited["--t3-pill-visible-items-count"], "unlimited");
  assert.equal(varsUnlimited["--t3-pill-list-configured-height"], "100dvh");
  assert.equal(varsUnlimited["--t3-pill-panel-configured-height"], "100dvh");
  assert.equal(varsUnlimited["--t3-pill-available-height"], "720px");
});

test("measureAvailablePopupPanelHeightPx uses live pill bar top offset when available", () => {
  const barEl = { getBoundingClientRect: () => ({ top: 540, bottom: 580, height: 40 }) };
  assert.equal(measureAvailablePopupPanelHeightPx({ barEl, viewportHeightPx: 600, topMarginPx: 16 }), 524);

  const fallback = measureAvailablePopupPanelHeightPx({ viewportHeightPx: 900 });
  assert.equal(fallback, 720);
});

test("full en-GB and th i18n copy exists and resolves locale properly", () => {
  assert.equal(resolvePopupItemsLocale("th"), "th");
  assert.equal(resolvePopupItemsLocale("th-TH"), "th");
  assert.equal(resolvePopupItemsLocale("en-GB"), "en-GB");
  assert.equal(resolvePopupItemsLocale("en-US"), "en-GB");

  const en = getPopupVisibleItemsCopy("en-GB");
  const th = getPopupVisibleItemsCopy("th");
  for (const key of Object.keys(POPUP_VISIBLE_ITEMS_COPY["en-GB"])) {
    assert.ok(key in th, `missing th key: ${key}`);
    if (typeof en[key] === "function") {
      assert.ok(en[key](8).includes("8"));
      assert.ok(th[key](8).includes("8"));
    } else {
      assert.ok(String(en[key]).trim().length > 0);
      assert.ok(String(th[key]).trim().length > 0);
      assert.notEqual(en[key], th[key], `expected localized th copy for ${key}`);
    }
  }
  assert.equal(STORAGE_KEY_UI_LOCALE, "t3-infinity:locale");
  assert.equal(UI_LOCALE_CHANGE_EVENT, "t3-infinity:locale-change");
});

test("CSS and build wiring include popup-visible-items module with clip-x and min-width: 0", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const css = readFileSync(path.join(root, "src/popup-visible-items.css"), "utf8");
  const pillCss = readFileSync(path.join(root, "src/native-bottom-pill.css"), "utf8");
  const buildAssets = readFileSync(path.join(root, "src/build-assets.py"), "utf8");
  const chatSplits = readFileSync(path.join(root, "src/chat_splits.py"), "utf8");

  assert.match(css, /min-width:\s*0/);
  assert.match(css, /overflow-x:\s*clip/);
  assert.match(pillCss, /\.ast-panel\.is-popup-list/);
  assert.match(pillCss, /--t3-pill-panel-configured-height/);
  assert.match(pillCss, /--t3-pill-available-height/);
  assert.match(pillCss, /overflow-x:\s*clip/);
  assert.match(buildAssets, /popup-visible-items\.mjs/);
  assert.match(buildAssets, /popup-visible-items\.css/);
  assert.match(chatSplits, /\/assets\/popup-visible-items\.css/);
});

// Minimal real-behaviour DOM harness for injector, input drafts, and routes.
function makeDomNode(tagName) {
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const node = {
    tagName: String(tagName).toUpperCase(),
    className: "",
    textContent: "",
    value: "",
    type: "",
    min: "",
    step: "",
    inputMode: "",
    placeholder: "",
    hidden: false,
    validity: { badInput: false },
    parentElement: null,
    children,
    setAttribute(name, value) {
      attrs.set(name, String(value));
      if (name === "id") node.id = String(value);
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    appendChild(child) {
      if (child.parentElement) child.parentElement.removeChild(child);
      child.parentElement = node;
      children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentElement = null;
      return child;
    },
    remove() {
      if (node.parentElement) node.parentElement.removeChild(node);
    },
    contains(target) {
      if (target === node) return true;
      return children.some((c) => c.contains(target));
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(event) {
      const list = listeners.get(event.type) ?? [];
      for (const fn of [...list]) fn({ ...event, target: event.target ?? node });
      return true;
    },
    querySelector(selector) {
      return node.querySelectorAll(selector)[0] ?? null;
    },
    querySelectorAll(selector) {
      const out = [];
      const matches = (el) => {
        if (selector === "section#appearance") return el.tagName === "SECTION" && el.getAttribute("id") === "appearance";
        if (selector === "[data-t3-popup-items-setting='true']" || selector === '[data-t3-popup-items-setting="true"]') {
          return el.getAttribute("data-t3-popup-items-setting") === "true";
        }
        return false;
      };
      const walk = (el) => {
        for (const child of el.children) {
          if (matches(child)) out.push(child);
          walk(child);
        }
      };
      walk(node);
      return out;
    },
  };
  return node;
}

function makeFakeDoc({ pathname = "/" } = {}) {
  const body = makeDomNode("body");
  return {
    body,
    documentElement: { lang: "en-GB" },
    location: { pathname },
    createElement: makeDomNode,
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
}

function makeFakeReact() {
  const states = [];
  const effects = [];
  let stateIdx = 0;
  let effectIdx = 0;
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const jsxs = jsx;
  const React = {
    useState(initial) {
      const idx = stateIdx++;
      if (!(idx in states)) states[idx] = typeof initial === "function" ? initial() : initial;
      const setState = (next) => {
        states[idx] = typeof next === "function" ? next(states[idx]) : next;
      };
      return [states[idx], setState];
    },
    useEffect(fn, deps) {
      const idx = effectIdx++;
      const prev = effects[idx];
      const changed = !prev || !deps || deps.length !== prev.deps.length || deps.some((d, i) => d !== prev.deps[i]);
      if (changed) {
        prev?.cleanup?.();
        effects[idx] = { deps, cleanup: fn() };
      }
    },
  };
  return {
    React,
    jsx,
    jsxs,
    render(Component, props) {
      stateIdx = 0;
      effectIdx = 0;
      return Component({ React, jsx, jsxs, ...props });
    },
  };
}

function findVNode(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  const children = node.props?.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const hit = findVNode(child, predicate);
      if (hit) return hit;
    }
  } else if (children) {
    return findVNode(children, predicate);
  }
  return null;
}

test("B1: opening a list with 260px below the pill populates --t3-pill-available-height immediately", () => {
  // Viewport 900px, pill bar sits 260px above the bottom (top=600, bottom=640, height=40).
  const barEl = { getBoundingClientRect: () => ({ top: 600, bottom: 640, height: 40 }) };
  const measured = measureAvailablePopupPanelHeightPx({ barEl, viewportHeightPx: 900, topMarginPx: 16 });
  assert.equal(measured, 584);
  const vars = buildPopupHeightCssVars({ mode: "count", count: 8 }, measured);
  assert.equal(vars["--t3-pill-available-height"], "584px");
  assert.equal(vars["--t3-pill-shell-available-height"], `${584 + POPUP_LIST_SHELL_CHROME_PX}px`);

  // Verify the hook in NativeBottomPill runs when a popup list opens (not only on mount [])
  // before the early hidden return, and observes container resizes with ResizeObserver.
  const root = path.resolve(import.meta.dirname, "..");
  const pillSrc = readFileSync(path.join(root, "src/native-bottom-pill.mjs"), "utf8");
  assert.match(pillSrc, /useLayoutEffectHook\(\(\) => \{\s*if \(!isPopupSheetViewForHook\) return undefined;/);
  assert.match(pillSrc, /\}, \[isPopupSheetViewForHook, effectiveTab, expandedInputId, expandedApprovalKey\]\);/);
  assert.match(pillSrc, /new ResizeObserver\(updateAvailableHeight\)/);
});

test("B2: configured N (1, 3, 8) includes shell chrome overhead so all N full rows fit", () => {
  assert.equal(POPUP_LIST_SHELL_CHROME_PX, POPUP_LIST_TAB_BAR_HEIGHT_PX + POPUP_LIST_SHELL_BORDER_PX);
  for (const n of [1, 3, 8]) {
    const vars = buildPopupHeightCssVars({ mode: "count", count: n }, 900);
    const listPx = n * POPUP_LIST_ROW_HEIGHT_PX + Math.max(0, n - 1) * POPUP_LIST_ROW_GAP_PX;
    const panelPx = listPx + POPUP_LIST_HEADER_HEIGHT_PX + POPUP_LIST_PANEL_PADDING_PX;
    const shellPx = panelPx + POPUP_LIST_SHELL_CHROME_PX;
    assert.equal(vars["--t3-pill-list-configured-height"], `${listPx}px`);
    assert.equal(vars["--t3-pill-panel-configured-height"], `${panelPx}px`);
    assert.equal(vars["--t3-pill-shell-configured-height"], `${shellPx}px`);
    assert.equal(shellPx - POPUP_LIST_SHELL_CHROME_PX - POPUP_LIST_HEADER_HEIGHT_PX - POPUP_LIST_PANEL_PADDING_PX, listPx);
  }
  const root = path.resolve(import.meta.dirname, "..");
  const pillCss = readFileSync(path.join(root, "src/native-bottom-pill.css"), "utf8");
  assert.match(pillCss, /--t3-pill-shell-configured-height/);
  assert.match(pillCss, /--t3-pill-shell-available-height/);
});

test("B3: DOM injector keeps empty field as draft while typing 8 -> '' -> 12 and handles badInput", () => {
  const storage = makeMemoryStorage();
  const win = makeEventWindow();
  const doc = makeFakeDoc({ pathname: "/settings/appearance" });
  const built = buildPopupVisibleItemsSettingElement({ documentObj: doc, storage, windowObj: win });
  const selectEl = built.element.children[1].children[0];
  const countWrap = built.element.children[1].children[1];
  const inputEl = countWrap.children[0];
  const errorEl = built.element.children[1].children[2];

  assert.equal(selectEl.value, "count");
  assert.equal(countWrap.hidden, false);
  assert.equal(inputEl.value, "8");

  // User clears "8" to type "12". Must NOT switch to unlimited or hide input.
  inputEl.value = "";
  inputEl.validity = { badInput: false };
  inputEl.dispatchEvent({ type: "input" });
  assert.equal(selectEl.value, "count");
  assert.equal(countWrap.hidden, false);
  assert.equal(errorEl.hidden, true);
  assert.deepEqual(readPopupVisibleItemsConfig(storage), { mode: "count", count: 8 });

  // User types "12". Saves count=12 immediately.
  inputEl.value = "12";
  inputEl.dispatchEvent({ type: "input" });
  assert.equal(selectEl.value, "count");
  assert.equal(countWrap.hidden, false);
  assert.deepEqual(readPopupVisibleItemsConfig(storage), { mode: "count", count: 12 });

  // Browser reports invalid numeric text via validity.badInput (value is "").
  inputEl.value = "";
  inputEl.validity = { badInput: true };
  inputEl.dispatchEvent({ type: "input" });
  assert.equal(selectEl.value, "count");
  assert.equal(countWrap.hidden, false);
  assert.equal(errorEl.hidden, false);
  assert.equal(inputEl.getAttribute("aria-invalid"), "true");
  assert.deepEqual(readPopupVisibleItemsConfig(storage), { mode: "count", count: 12 });

  // Committing valid blank input on blur explicitly switches to unlimited.
  inputEl.value = "";
  inputEl.validity = { badInput: false };
  inputEl.dispatchEvent({ type: "blur" });
  assert.equal(selectEl.value, "unlimited");
  assert.equal(countWrap.hidden, true);
  assert.deepEqual(readPopupVisibleItemsConfig(storage), { mode: "unlimited", count: null });

  built.dispose();
});

test("B3: React PopupVisibleItemsSettingsRow keeps empty field as draft and handles badInput", () => {
  const storage = makeMemoryStorage();
  const win = makeEventWindow();
  const harness = makeFakeReact();

  let tree = harness.render(PopupVisibleItemsSettingsRow, { storage, windowObj: win, locale: "en-GB" });
  let input = findVNode(tree, (n) => n.props?.["data-t3-popup-items-input"] === "true");
  assert.ok(input);
  assert.equal(input.props.value, "8");

  // Clear "8" -> "" while typing. Input must stay mounted and config stays 8.
  input.props.onChange({ target: { value: "", validity: { badInput: false } } });
  tree = harness.render(PopupVisibleItemsSettingsRow, { storage, windowObj: win, locale: "en-GB" });
  input = findVNode(tree, (n) => n.props?.["data-t3-popup-items-input"] === "true");
  assert.ok(input, "input must stay visible while empty draft is typed");
  assert.equal(input.props.value, "");
  assert.deepEqual(readPopupVisibleItemsConfig(storage), { mode: "count", count: 8 });

  // badInput shows error and does not switch to unlimited.
  input.props.onChange({ target: { value: "", validity: { badInput: true } } });
  tree = harness.render(PopupVisibleItemsSettingsRow, { storage, windowObj: win, locale: "en-GB" });
  const errNode = findVNode(tree, (n) => n.props?.["data-t3-popup-items-error"] === "true");
  assert.ok(errNode, "badInput must display validation error");
  assert.deepEqual(readPopupVisibleItemsConfig(storage), { mode: "count", count: 8 });

  // Enter commits "12".
  input = findVNode(tree, (n) => n.props?.["data-t3-popup-items-input"] === "true");
  input.props.onKeyDown({ key: "Enter", target: { value: "12", validity: { badInput: false } } });
  tree = harness.render(PopupVisibleItemsSettingsRow, { storage, windowObj: win, locale: "en-GB" });
  assert.deepEqual(readPopupVisibleItemsConfig(storage), { mode: "count", count: 12 });
});

test("B4: injector never mutates chat messages with <h2>Appearance</h2> and only mounts on /settings/appearance", () => {
  const observers = [];
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; observers.push(this); }
    observe() {}
    disconnect() {}
  }

  // Case 1: chat thread containing <h2>Appearance</h2> must NOT be mutated.
  const chatDoc = makeFakeDoc({ pathname: "/threads/abc-123" });
  const msgSection = makeDomNode("section");
  const h2 = makeDomNode("h2");
  h2.textContent = "Appearance";
  msgSection.appendChild(h2);
  chatDoc.body.appendChild(msgSection);
  const chatWin = { ...makeEventWindow(), location: chatDoc.location, MutationObserver: FakeMutationObserver };

  assert.equal(isAppearanceSettingsRoute(chatWin, chatDoc), false);
  const disposeChat = installPopupVisibleItemsSettingsInjector({ documentObj: chatDoc, windowObj: chatWin, storage: makeMemoryStorage() });
  assert.equal(chatDoc.body.querySelector("[data-t3-popup-items-setting='true']"), null);
  disposeChat();

  // Case 2: even on /settings/appearance, a bare <h2>Appearance</h2> without section#appearance is NOT mounted.
  const wrongContainerDoc = makeFakeDoc({ pathname: "/settings/appearance" });
  const bareH2 = makeDomNode("h2");
  bareH2.textContent = "Appearance";
  const bareWrap = makeDomNode("div");
  bareWrap.appendChild(bareH2);
  wrongContainerDoc.body.appendChild(bareWrap);
  const wrongWin = { ...makeEventWindow(), location: wrongContainerDoc.location, MutationObserver: FakeMutationObserver };
  const disposeWrong = installPopupVisibleItemsSettingsInjector({ documentObj: wrongContainerDoc, windowObj: wrongWin, storage: makeMemoryStorage() });
  assert.equal(wrongContainerDoc.body.querySelector("[data-t3-popup-items-setting='true']"), null);
  disposeWrong();

  // Case 3: real <section id="appearance"> on /settings/appearance IS mounted and unmounts on route leave.
  const settingsDoc = makeFakeDoc({ pathname: "/settings/appearance" });
  const section = makeDomNode("section");
  section.setAttribute("id", "appearance");
  settingsDoc.body.appendChild(section);
  const settingsWin = { ...makeEventWindow(), location: settingsDoc.location, MutationObserver: FakeMutationObserver };
  const disposeSettings = installPopupVisibleItemsSettingsInjector({ documentObj: settingsDoc, windowObj: settingsWin, storage: makeMemoryStorage() });
  assert.ok(section.querySelector("[data-t3-popup-items-setting='true']"));

  settingsDoc.location.pathname = "/threads/abc-123";
  settingsWin.dispatchEvent({ type: "popstate" });
  assert.equal(section.querySelector("[data-t3-popup-items-setting='true']"), null);
  disposeSettings();
});

test("B1 R2: [data-chat-composer-stack] resize triggers re-measurement while list is open", () => {
  const composerStack = { id: "composer-stack" };
  const ancestorForm = { id: "composer-form" };
  const pillRoot = {
    parentElement: { id: "pill-parent" },
    closest(sel) {
      if (sel === "[data-chat-composer-stack]") return composerStack;
      if (sel === "form") return ancestorForm;
      return null;
    },
  };
  let barTop = 640;
  const barEl = {
    id: "tabs-bar",
    getBoundingClientRect: () => ({ top: barTop, bottom: barTop + 36, height: 36 }),
  };
  const shellEl = {
    id: "shell",
    parentElement: { id: "shell-parent", parentElement: { id: "shell-grandparent" } },
    closest(sel) {
      if (sel === ".t3-native-bottom-pill") return pillRoot;
      return null;
    },
  };
  const docComposerStack = { id: "doc-composer-stack" };
  const body = { id: "body" };
  const fakeDoc = {
    body,
    querySelector(sel) {
      return sel === "[data-chat-composer-stack]" ? docComposerStack : null;
    },
    querySelectorAll(sel) {
      return sel === "[data-chat-composer-stack]" ? [docComposerStack] : [];
    },
  };

  const targets = collectPopupResizeTargets({ shellEl, barEl, documentObj: fakeDoc });
  assert.ok(targets.includes(barEl));
  assert.ok(targets.includes(composerStack));
  assert.ok(targets.includes(ancestorForm));
  assert.ok(targets.includes(docComposerStack));
  assert.ok(targets.includes(body));
  assert.equal(new Set(targets).size, targets.length, "resize targets must be deduplicated");

  // Simulate ResizeObserver callback firing when composer grows from 1 line to multiline.
  const observed = new Set();
  let lastAvailablePx = measureAvailablePopupPanelHeightPx({ shellEl, barEl, viewportHeightPx: 900, topMarginPx: 16 });
  const observerCb = () => {
    lastAvailablePx = measureAvailablePopupPanelHeightPx({ shellEl, barEl, viewportHeightPx: 900, topMarginPx: 16 });
  };
  for (const t of targets) observed.add(t);
  assert.ok(observed.has(composerStack) && observed.has(docComposerStack));

  // Composer grows by 220px, pushing the pill bar upward from top=640 to top=420.
  const initialAvailablePx = lastAvailablePx;
  barTop = 420;
  observerCb();
  assert.ok(lastAvailablePx < initialAvailablePx);
  assert.equal(lastAvailablePx, 404);
  const shellTop = barTop - lastAvailablePx;
  assert.ok(shellTop >= 0, `expected shell top >= 0, got ${shellTop}`);

  // Confirm NativeBottomPill wires collectPopupResizeTargets into its ResizeObserver.
  const root = path.resolve(import.meta.dirname, "..");
  const pillSrc = readFileSync(path.join(root, "src/native-bottom-pill.mjs"), "utf8");
  assert.match(pillSrc, /collectPopupResizeTargets\(/);
});

test("B2 R2: setting 1, 3, and 8 fits full 46.4px rows in Inbox pill with 62px panel overhead", () => {
  const INBOX_ACTUAL_OVERHEAD_PX = 62;
  const INBOX_ACTUAL_ROW_PX = 46.4;

  const panelOverhead = POPUP_LIST_HEADER_HEIGHT_PX + POPUP_LIST_PANEL_PADDING_PX;
  assert.ok(panelOverhead >= INBOX_ACTUAL_OVERHEAD_PX, `panel overhead ${panelOverhead}px must cover Inbox ${INBOX_ACTUAL_OVERHEAD_PX}px`);

  for (const n of [1, 3, 8]) {
    const vars = buildPopupHeightCssVars({ mode: "count", count: n }, 900);
    const panelPx = Number.parseFloat(vars["--t3-pill-panel-configured-height"]);
    const inboxListPx = panelPx - INBOX_ACTUAL_OVERHEAD_PX;
    const neededRowsPx = n * INBOX_ACTUAL_ROW_PX + Math.max(0, n - 1) * POPUP_LIST_ROW_GAP_PX;
    if (n === 1) {
      assert.ok(inboxListPx >= 48, `setting 1 must give Inbox list >= 48px, got ${inboxListPx}px`);
    }
    assert.ok(
      inboxListPx >= neededRowsPx,
      `setting ${n}: Inbox list height ${inboxListPx}px must fit ${n} full ${INBOX_ACTUAL_ROW_PX}px rows (${neededRowsPx}px)`,
    );
  }

  const root = path.resolve(import.meta.dirname, "..");
  const pillCss = readFileSync(path.join(root, "src/native-bottom-pill.css"), "utf8");
  assert.match(pillCss, /var\(--t3-pill-available-height,\s*calc\(100dvh - 180px\)\)\s*-\s*64px/);
});
