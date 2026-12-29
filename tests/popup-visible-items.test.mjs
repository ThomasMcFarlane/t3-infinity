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
  POPUP_MIN_LIST_HEIGHT_PX,
  POPUP_VISIBLE_ITEMS_CHANGE_EVENT,
  POPUP_VISIBLE_ITEMS_COPY,
  STORAGE_KEY_POPUP_VISIBLE_ITEMS,
  STORAGE_KEY_UI_LOCALE,
  UI_LOCALE_CHANGE_EVENT,
  buildPopupHeightCssVars,
  computePopupListMaxHeightPx,
  getPopupVisibleItemsCopy,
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
  assert.equal(varsCount["--t3-pill-panel-configured-height"], `${8 * 50 + 7 * 4 + 56}px`);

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
