import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  POPUP_COMPACT_SCROLL_THRESHOLD_PX,
  POPUP_LIST_SHELL_CHROME_PX,
  POPUP_LIST_TAB_BAR_HEIGHT_PX,
  POPUP_MIN_USABLE_BODY_PX,
  THREAD_PANE_HEADER_SELECTORS,
  buildAvailableHeightCssVars,
  buildPopupHeightCssVars,
  collectPopupResizeTargets,
  findEnclosingThreadPane,
  findThreadPaneHeaderEl,
  measureAvailablePopupPanelHeightPx,
  measurePopupSheetChromeHeightPx,
  measureThreadPaneTopCeilingPx,
  shouldUseShortPaneScroll,
} from "../src/popup-visible-items.mjs";

const root = path.resolve(import.meta.dirname, "..");

function makePaneFixture({
  paneTop = 100,
  paneBottom = 500,
  headerHeight = 40,
  barTop = 440,
  barHeight = 36,
  paneAttr = "data-t3-split-chat",
  headerAttr = "data-workspace-titlebar",
} = {}) {
  let state = { paneTop, paneBottom, headerHeight, barTop, barHeight };
  const headerEl = {
    getBoundingClientRect: () => ({
      top: state.paneTop,
      bottom: state.paneTop + state.headerHeight,
      height: state.headerHeight,
    }),
    closest: () => null,
  };
  const paneEl = {
    getBoundingClientRect: () => ({
      top: state.paneTop,
      bottom: state.paneBottom,
      height: state.paneBottom - state.paneTop,
    }),
    querySelector: (selector) => (selector.includes(headerAttr) ? headerEl : null),
  };
  const barEl = {
    getBoundingClientRect: () => ({
      top: state.barTop,
      bottom: state.barTop + state.barHeight,
      height: state.barHeight,
    }),
  };
  const shellEl = {
    getBoundingClientRect: () => ({
      top: state.barTop,
      bottom: state.barTop + state.barHeight,
      height: state.barHeight,
    }),
    closest: (selector) => (selector.includes(paneAttr) ? paneEl : null),
  };
  return {
    paneEl,
    headerEl,
    barEl,
    shellEl,
    resize: (next) => {
      state = { ...state, ...next };
    },
  };
}

test("mo-61es77: measures thread panel title bar bottom as top ceiling for available height", () => {
  const fixture = makePaneFixture({ paneTop: 120, paneBottom: 520, headerHeight: 44, barTop: 460 });
  assert.equal(findEnclosingThreadPane(fixture.shellEl), fixture.paneEl);
  assert.equal(findThreadPaneHeaderEl(fixture.paneEl), fixture.headerEl);
  assert.equal(measureThreadPaneTopCeilingPx({ shellEl: fixture.shellEl }), 164);

  const margin = 16;
  const measured = measureAvailablePopupPanelHeightPx({
    shellEl: fixture.shellEl,
    barEl: fixture.barEl,
    viewportHeightPx: 1080,
    topMarginPx: margin,
  });
  assert.equal(measured, 460 - 164 - margin);
  assert.ok(measured <= 460 - 164 - margin);

  // Both list view and active question-answering sheet receive the exact same ceiling.
  const listVars = buildPopupHeightCssVars({ mode: "count", count: 8 }, measured);
  const sheetVars = buildAvailableHeightCssVars(measured);
  assert.equal(listVars["--t3-pill-available-height"], `${measured}px`);
  assert.equal(sheetVars["--t3-pill-available-height"], `${measured}px`);
  assert.equal(listVars["--t3-pill-shell-available-height"], sheetVars["--t3-pill-shell-available-height"]);
});

test("mo-61es77: falls back to enclosing pane top when no title bar element exists", () => {
  const paneEl = {
    getBoundingClientRect: () => ({ top: 150, bottom: 500, height: 350 }),
    querySelector: () => null,
  };
  const barEl = {
    getBoundingClientRect: () => ({ top: 440, bottom: 476, height: 36 }),
  };
  const shellEl = {
    closest: (selector) => (selector.includes("data-t3-split-chat") ? paneEl : null),
  };

  const ceiling = measureThreadPaneTopCeilingPx({ shellEl });
  assert.equal(ceiling, 150);
  const measured = measureAvailablePopupPanelHeightPx({
    shellEl,
    barEl,
    viewportHeightPx: 1080,
    topMarginPx: 16,
  });
  assert.equal(measured, 440 - 150 - 16);
});

test("mo-61es77: ignores headers nested inside the bottom pill itself", () => {
  const innerPillHeader = {
    closest: (selector) => (selector.includes(".t3-native-bottom-pill") ? {} : null),
    getBoundingClientRect: () => ({ top: 400, bottom: 430, height: 30 }),
  };
  const paneEl = {
    querySelector: () => innerPillHeader,
    getBoundingClientRect: () => ({ top: 80, bottom: 500, height: 420 }),
  };
  assert.equal(findThreadPaneHeaderEl(paneEl), null);
  assert.equal(measureThreadPaneTopCeilingPx({ paneEl }), 80);
});

test("mo-61es77: shrinking split pane immediately reduces --t3-pill-available-height below title bar", () => {
  const fixture = makePaneFixture({ paneTop: 80, paneBottom: 800, headerHeight: 40, barTop: 740 });
  const tall = measureAvailablePopupPanelHeightPx({
    shellEl: fixture.shellEl,
    barEl: fixture.barEl,
    viewportHeightPx: 1080,
    topMarginPx: 16,
  });
  assert.equal(tall, 740 - 120 - 16);

  // User drags split divider so pane is now very short.
  fixture.resize({ paneTop: 80, paneBottom: 280, headerHeight: 40, barTop: 220 });
  const short = measureAvailablePopupPanelHeightPx({
    shellEl: fixture.shellEl,
    barEl: fixture.barEl,
    viewportHeightPx: 1080,
    topMarginPx: 16,
  });
  assert.equal(short, 220 - 120 - 16);
  assert.ok(short < tall);
  assert.ok(short <= 220 - 120 - 16);

  const sheetVars = buildAvailableHeightCssVars(short);
  assert.equal(sheetVars["--t3-pill-available-height"], `${short}px`);
});

test("mo-61es77: collectPopupResizeTargets includes enclosing thread pane and title bar", () => {
  const fixture = makePaneFixture();
  const targets = collectPopupResizeTargets({
    shellEl: fixture.shellEl,
    barEl: fixture.barEl,
    documentObj: { querySelector: () => null, querySelectorAll: () => [], body: null },
  });
  assert.ok(targets.includes(fixture.barEl));
  assert.ok(targets.includes(fixture.paneEl));
  assert.ok(targets.includes(fixture.headerEl));
});

test("mo-61es77: Desktop CSS and pill wiring constrain both list and question sheets", () => {
  const css = readFileSync(path.join(root, "src/native-bottom-pill.css"), "utf8");
  const pill = readFileSync(path.join(root, "src/native-bottom-pill.mjs"), "utf8");

  assert.match(css, /\.ast-shell:not\(\.is-closed\)[\s\S]*?--t3-pill-shell-available-height/);
  assert.match(css, /\.ast-panel\.is-qview[\s\S]*?var\(--t3-pill-available-height,/);
  assert.match(css, /\.ast-qbody[\s\S]*?min-height:\s*0;[\s\S]*?max-height:\s*min\(60vh,\s*520px,\s*var\(--t3-pill-available-height,/);
  assert.match(css, /\.ast-qbody[\s\S]*?overflow-y:\s*auto;[\s\S]*?overflow-x:\s*hidden;/);
  assert.match(pill, /isPopupSheetViewForHook/);
  assert.match(pill, /buildAvailableHeightCssVars\(availablePopupPanelHeightPx\)/);
  assert.match(pill, /isPopupListViewRef\.current\s*=\s*isPopupBoundedSheet/);
});

test("mo-61es77: Android computePillOverlayMaxHeight reserves top safe area and header clearance", async () => {
  const { DEFAULT_PILL_HEADER_CLEARANCE_PX, computePillOverlayMaxHeight } = await import(
    "../mobile/overlay/apps/mobile/src/features/infinity/keyboardOffset.ts"
  );
  const maxHeight = computePillOverlayMaxHeight({
    windowHeight: 800,
    safeAreaTop: 32,
    bottom: 300,
  });
  assert.equal(maxHeight, 800 - 32 - DEFAULT_PILL_HEADER_CLEARANCE_PX - 300 - 8);

  const customHeaderMax = computePillOverlayMaxHeight({
    windowHeight: 800,
    safeAreaTop: 32,
    headerHeight: 72,
    bottom: 300,
  });
  assert.equal(customHeaderMax, 800 - 32 - 72 - 300 - 8);
});

test("mo-61es77 R1 B1/B2: measured 0px and 1-117px emit exact ceilings without falling back or applying 118px floor", () => {
  // B1: measured 0px MUST emit 0px, NOT omit vars / fall back to 100dvh - 180px.
  const listVarsZero = buildPopupHeightCssVars({ mode: "count", count: 8 }, 0);
  assert.equal(listVarsZero["--t3-pill-available-height"], "0px");
  assert.equal(listVarsZero["--t3-pill-shell-available-height"], `${POPUP_LIST_SHELL_CHROME_PX}px`);

  const sheetVarsZero = buildAvailableHeightCssVars(0);
  assert.ok(sheetVarsZero);
  assert.equal(sheetVarsZero["--t3-pill-available-height"], "0px");
  assert.equal(sheetVarsZero["--t3-pill-shell-available-height"], `${POPUP_LIST_SHELL_CHROME_PX}px`);

  // Only null / undefined / non-finite are treated as unset.
  assert.equal(buildAvailableHeightCssVars(null), undefined);
  assert.equal(buildAvailableHeightCssVars(undefined), undefined);
  assert.equal(buildAvailableHeightCssVars(Number.NaN), undefined);
  assert.equal(buildPopupHeightCssVars({ mode: "count", count: 8 }, null)["--t3-pill-available-height"], undefined);
  assert.equal(buildPopupHeightCssVars({ mode: "count", count: 8 }, undefined)["--t3-pill-available-height"], undefined);

  // B2: values 1..117px MUST NOT be raised to a 118px floor.
  for (const measured of [1, 32, 60, 100, 117]) {
    const listVars = buildPopupHeightCssVars({ mode: "count", count: 8 }, measured);
    const sheetVars = buildAvailableHeightCssVars(measured);
    assert.equal(listVars["--t3-pill-available-height"], `${measured}px`);
    assert.equal(listVars["--t3-pill-shell-available-height"], `${measured + POPUP_LIST_SHELL_CHROME_PX}px`);
    assert.equal(sheetVars["--t3-pill-available-height"], `${measured}px`);
    assert.equal(sheetVars["--t3-pill-shell-available-height"], `${measured + POPUP_LIST_SHELL_CHROME_PX}px`);
  }
});

test("mo-61es77 R1 minor: [data-chat-header] has highest priority ahead of generic header", () => {
  assert.equal(THREAD_PANE_HEADER_SELECTORS[0], "[data-chat-header]");
  assert.ok(
    THREAD_PANE_HEADER_SELECTORS.indexOf("[data-chat-header]")
      < THREAD_PANE_HEADER_SELECTORS.indexOf("header"),
  );
});

test("mo-61es77 R1 B3: short panes activate whole-sheet scroll mode so action buttons stay reachable", () => {
  const css = readFileSync(path.join(root, "src/native-bottom-pill.css"), "utf8");
  const pill = readFileSync(path.join(root, "src/native-bottom-pill.mjs"), "utf8");

  assert.equal(POPUP_COMPACT_SCROLL_THRESHOLD_PX, 260);
  assert.match(pill, /shouldUseShortPaneScroll\(availablePopupPanelHeightPx,\s*popupSheetChromeHeightPx\)/);
  assert.match(pill, /measurePopupSheetChromeHeightPx\(\{\s*shellEl\s*\}\)/);
  assert.match(pill, /"data-short-pane":\s*isShortPane\s*\?\s*"true"\s*:\s*undefined/);

  assert.match(
    css,
    /\.ast-shell\[data-short-pane="true"\]\s+\.ast-panel\.is-qview[\s\S]*?overflow-y:\s*auto;/,
  );
  assert.match(
    css,
    /\.ast-shell\[data-short-pane="true"\]\s+\.ast-panel\.is-popup-list\s*>\s*\.ast-list[\s\S]*?flex:\s*none;[\s\S]*?max-height:\s*none;[\s\S]*?overflow:\s*visible;/,
  );
  assert.match(
    css,
    /\.ast-shell\[data-short-pane="true"\]\s+\.ast-qview[\s\S]*?flex:\s*none;[\s\S]*?max-height:\s*none;[\s\S]*?overflow:\s*visible;/,
  );
  assert.match(
    css,
    /\.ast-shell\[data-short-pane="true"\]\s+\.ast-qbody[\s\S]*?flex:\s*none;[\s\S]*?max-height:\s*none;[\s\S]*?overflow:\s*visible;/,
  );
});

test("mo-61es77 R2 B3: dynamic whole-sheet scroll activates above 260px when header + footer exceed available height", () => {
  // Null/undefined/non-finite never activate short-pane scroll.
  assert.equal(shouldUseShortPaneScroll(null, 299), false);
  assert.equal(shouldUseShortPaneScroll(undefined, 299), false);
  assert.equal(shouldUseShortPaneScroll(Number.NaN, 299), false);

  // Baseline <= 260px always enables whole-sheet scroll even with 0px measured chrome.
  assert.equal(shouldUseShortPaneScroll(260, 0), true);
  assert.equal(shouldUseShortPaneScroll(64, 0), true);
  assert.equal(shouldUseShortPaneScroll(0, 0), true);

  // Long reply box (152px) => header (42px) + footer (257px) = 299px chrome.
  // With POPUP_MIN_USABLE_BODY_PX (48px), whole-sheet scroll stays ON at 273px, 283px, 303px, and 346px.
  const longReplyChromePx = 42 + 257;
  assert.equal(shouldUseShortPaneScroll(273, longReplyChromePx), true);
  assert.equal(shouldUseShortPaneScroll(283, longReplyChromePx), true);
  assert.equal(shouldUseShortPaneScroll(303, longReplyChromePx), true);
  assert.equal(shouldUseShortPaneScroll(longReplyChromePx + POPUP_MIN_USABLE_BODY_PX - 1, longReplyChromePx), true);

  // Once enough room exists for header + footer + usable body, return to inner-body scroll.
  assert.equal(shouldUseShortPaneScroll(longReplyChromePx + POPUP_MIN_USABLE_BODY_PX, longReplyChromePx), false);
  assert.equal(shouldUseShortPaneScroll(500, longReplyChromePx), false);

  // Verify DOM measurement of .ast-qview excludes .ast-qbody and sums header + footer + stale banner.
  const makeBox = (className, height) => ({
    className,
    getBoundingClientRect: () => ({ height }),
  });
  const staleEl = makeBox("mo-stale", 28);
  const headEl = makeBox("ast-qmeta", 42);
  const bodyEl = makeBox("ast-qbody", 400);
  const footEl = makeBox("ast-qfoot", 257);
  const qviewEl = {
    children: [headEl, bodyEl, footEl],
    contains: (el) => el === headEl || el === bodyEl || el === footEl,
  };
  const panelEl = {
    querySelector: (sel) => {
      if (sel === ".ast-qview") return qviewEl;
      if (sel === ".mo-stale") return staleEl;
      return null;
    },
  };
  const shellEl = {
    querySelector: (sel) => (sel === ".ast-panel" ? panelEl : null),
  };
  assert.equal(measurePopupSheetChromeHeightPx({ shellEl }), 28 + 42 + 257);
});

test("mo-61es77 R2 B3: collectPopupResizeTargets observes header, footer, and reply composer", () => {
  const fixture = makePaneFixture();
  const qmetaEl = { id: "qmeta" };
  const qfootEl = { id: "qfoot" };
  const composerEl = { id: "composer" };
  const composerInputEl = { id: "composer-input" };
  fixture.shellEl.querySelector = (sel) => {
    if (sel === ".ast-qmeta") return qmetaEl;
    if (sel === ".ast-qfoot") return qfootEl;
    if (sel === ".mo-composer") return composerEl;
    if (sel === ".mo-composer-input") return composerInputEl;
    return null;
  };
  const targets = collectPopupResizeTargets({
    shellEl: fixture.shellEl,
    barEl: fixture.barEl,
    documentObj: { querySelector: () => null, querySelectorAll: () => [], body: null },
  });
  assert.ok(targets.includes(qmetaEl));
  assert.ok(targets.includes(qfootEl));
  assert.ok(targets.includes(composerEl));
  assert.ok(targets.includes(composerInputEl));
});

test("mo-61es77 R2 B2: fixed-bottom measurement ignores pushed-down tab bar after ultra-short resize", () => {
  // Simulate resizing up from a 0px-available pane where 21px of list panel
  // padding/border temporarily pushed .ast-tabs-wrap down by 20px.
  const barHeight = POPUP_LIST_TAB_BAR_HEIGHT_PX;
  const shellBottom = 330;
  const paneTop = 80;
  const headerHeight = 40; // ceiling = 120
  const topMarginPx = 16;
  const pushedDownBarTop = shellBottom - barHeight + 20;

  const headerEl = {
    getBoundingClientRect: () => ({ top: paneTop, bottom: paneTop + headerHeight, height: headerHeight }),
    closest: () => null,
  };
  const paneEl = {
    getBoundingClientRect: () => ({ top: paneTop, bottom: shellBottom, height: shellBottom - paneTop }),
    querySelector: (selector) => (selector.includes("data-workspace-titlebar") ? headerEl : null),
  };
  const barEl = {
    getBoundingClientRect: () => ({
      top: pushedDownBarTop,
      bottom: pushedDownBarTop + barHeight,
      height: barHeight,
    }),
  };
  const shellEl = {
    getBoundingClientRect: () => ({
      top: shellBottom - barHeight,
      bottom: shellBottom,
      height: barHeight,
    }),
    closest: (selector) => (selector.includes("data-t3-split-chat") ? paneEl : null),
  };

  const measured = measureAvailablePopupPanelHeightPx({
    shellEl,
    barEl,
    viewportHeightPx: 1080,
    topMarginPx,
  });
  const expectedExact = shellBottom - barHeight - (paneTop + headerHeight) - topMarginPx;
  assert.equal(measured, expectedExact);
  assert.ok(measured <= pushedDownBarTop - (paneTop + headerHeight) - topMarginPx - 20);
});

test("mo-61es77 R1 S4: Android scales headerHeight with fontScale and wires it through InfinityPill to PillOverlay", async () => {
  const {
    DEFAULT_PILL_HEADER_CLEARANCE_PX,
    computePillOverlayMaxHeight,
    resolveScaledPillHeaderClearancePx,
  } = await import("../mobile/overlay/apps/mobile/src/features/infinity/keyboardOffset.ts");

  // Base scale (1.0) and smaller scales keep default 56dp floor.
  assert.equal(resolveScaledPillHeaderClearancePx(1), DEFAULT_PILL_HEADER_CLEARANCE_PX);
  assert.equal(resolveScaledPillHeaderClearancePx(0.85), DEFAULT_PILL_HEADER_CLEARANCE_PX);

  // Larger font scales expand header clearance proportionally (rounded up).
  assert.equal(resolveScaledPillHeaderClearancePx(1.3), Math.ceil(56 * 1.3));
  assert.equal(resolveScaledPillHeaderClearancePx(1.5), Math.ceil(56 * 1.5));
  assert.equal(resolveScaledPillHeaderClearancePx(2.0), 112);

  // computePillOverlayMaxHeight uses fontScale when headerHeight is omitted,
  // and respects an explicit headerHeight when passed.
  const scaledMax = computePillOverlayMaxHeight({
    windowHeight: 800,
    safeAreaTop: 32,
    fontScale: 1.5,
    bottom: 300,
  });
  assert.equal(scaledMax, 800 - 32 - Math.ceil(56 * 1.5) - 300 - 8);

  const explicitMax = computePillOverlayMaxHeight({
    windowHeight: 800,
    safeAreaTop: 32,
    headerHeight: 90,
    fontScale: 1.5,
    bottom: 300,
  });
  assert.equal(explicitMax, 800 - 32 - 90 - 300 - 8);

  const infinityPill = readFileSync(
    path.join(root, "mobile/overlay/apps/mobile/src/features/infinity/InfinityPill.tsx"),
    "utf8",
  );
  const pillOverlay = readFileSync(
    path.join(root, "mobile/overlay/apps/mobile/src/features/infinity/PillOverlay.tsx"),
    "utf8",
  );
  assert.match(infinityPill, /const\s*\{\s*height,\s*width,\s*fontScale\s*\}\s*=\s*useWindowDimensions\(\)/);
  assert.match(infinityPill, /headerHeight=\{resolveScaledPillHeaderClearancePx\(fontScale\)\}/);
  assert.match(pillOverlay, /headerHeight,\s*fontScale,/);
});
