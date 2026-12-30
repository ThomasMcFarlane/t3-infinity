/**
 * Desktop Settings -> Appearance preference for the visible item count of the
 * bottom pill pop-up list views (Questions, Ready for test, Approvals) (mo-6rfuzm).
 *
 * - Default is 8 items (taller than the legacy 3-item 208px cap).
 * - Effectively limitless: accepts any positive integer (>= 1) with no low cap,
 *   plus an explicit "Unlimited (fit viewport)" mode (or blank input).
 * - Always constrained to the available viewport height so lists never overflow
 *   outside the viewport and scroll cleanly inside.
 * - Full `en-GB` and `th` i18n, persisted in `localStorage` with cross-tab
 *   `storage` sync and an in-tab custom event for instant live updates.
 * - Exports both a React row component (`PopupVisibleItemsSettingsRow`) and a
 *   lightweight DOM injector (`installPopupVisibleItemsSettingsInjector`) that
 *   mounts into Settings -> Appearance without fragile minified bundle anchors.
 */

export const STORAGE_KEY_POPUP_VISIBLE_ITEMS = "t3-infinity:popup-visible-items:v1";
export const POPUP_VISIBLE_ITEMS_CHANGE_EVENT = "t3-infinity:popup-visible-items-change";
export const STORAGE_KEY_UI_LOCALE = "t3-infinity:locale";
export const UI_LOCALE_CHANGE_EVENT = "t3-infinity:locale-change";

export const POPUP_LIST_ROW_HEIGHT_PX = 50;
export const POPUP_LIST_ROW_GAP_PX = 4;
export const POPUP_LIST_HEADER_HEIGHT_PX = 38;
export const POPUP_LIST_PANEL_PADDING_PX = 26;
export const POPUP_LIST_TAB_BAR_HEIGHT_PX = 36;
export const POPUP_LIST_SHELL_BORDER_PX = 3;
export const POPUP_LIST_SHELL_CHROME_PX = POPUP_LIST_TAB_BAR_HEIGHT_PX + POPUP_LIST_SHELL_BORDER_PX;
export const POPUP_LIST_CHROME_PX = 180;
export const POPUP_VIEWPORT_TOP_MARGIN_PX = 16;
export const POPUP_MIN_LIST_HEIGHT_PX = 54;

export const DEFAULT_POPUP_VISIBLE_ITEMS_COUNT = 8;
export const DEFAULT_POPUP_VISIBLE_ITEMS_CONFIG = Object.freeze({
  mode: "count",
  count: DEFAULT_POPUP_VISIBLE_ITEMS_COUNT,
});

export const POPUP_VISIBLE_ITEMS_COPY = Object.freeze({
  "en-GB": Object.freeze({
    title: "Pop-up list visible items",
    description: "Maximum rows shown in the Questions, Ready for test, and Approvals pop-ups. Always constrained to the available viewport height.",
    modeLabel: "Height mode",
    modeCount: "Fixed item count",
    modeUnlimited: "Unlimited (fit viewport)",
    countLabel: "Visible items",
    countPlaceholder: "Any positive number, or blank for unlimited",
    unitItems: "items",
    unlimitedSummary: "Expands to fill available viewport height.",
    countSummary: (n) => `Shows up to ${n} ${n === 1 ? "item" : "items"}, constrained to viewport height.`,
    errorWholeNumber: "Enter a whole number (1 or more), or leave blank for unlimited.",
    errorMinOne: "Must be at least 1 item, or leave blank for unlimited.",
    errorUnsafeInt: "Number is too large to represent safely.",
  }),
  th: Object.freeze({
    title: "จำนวนรายการที่แสดงในป๊อปอัป",
    description: "จำนวนแถวสูงสุดที่แสดงในป๊อปอัปคำถาม พร้อมทดสอบ และรออนุมัติ โดยจำกัดไม่ให้เกินความสูงหน้าจอเสมอ",
    modeLabel: "โหมดความสูง",
    modeCount: "กำหนดจำนวนรายการ",
    modeUnlimited: "ไม่จำกัด (พอดีความสูงหน้าจอ)",
    countLabel: "จำนวนรายการที่แสดง",
    countPlaceholder: "กรอกเลขจำนวนเต็มบวก หรือเว้นว่างเพื่อไม่จำกัด",
    unitItems: "รายการ",
    unlimitedSummary: "ขยายเต็มความสูงพื้นที่หน้าจอที่มีอยู่",
    countSummary: (n) => `แสดงสูงสุด ${n} รายการ โดยไม่เกินความสูงหน้าจอ`,
    errorWholeNumber: "กรอกเลขจำนวนเต็มตั้งแต่ 1 ขึ้นไป หรือเว้นว่างเพื่อไม่จำกัด",
    errorMinOne: "ต้องมีอย่างน้อย 1 รายการ หรือเว้นว่างเพื่อไม่จำกัด",
    errorUnsafeInt: "ตัวเลขมีขนาดใหญ่เกินกว่าจะใช้งานได้อย่างปลอดภัย",
  }),
});

export function resolvePopupItemsLocale(rawLocale) {
  const value = typeof rawLocale === "string" && rawLocale.trim()
    ? rawLocale.trim().toLowerCase()
    : (typeof globalThis?.document?.documentElement?.lang === "string"
      ? globalThis.document.documentElement.lang.trim().toLowerCase()
      : "en-gb");
  if (value === "th" || value.startsWith("th-")) return "th";
  return "en-GB";
}

export function getPopupVisibleItemsCopy(rawLocale) {
  return POPUP_VISIBLE_ITEMS_COPY[resolvePopupItemsLocale(rawLocale)] ?? POPUP_VISIBLE_ITEMS_COPY["en-GB"];
}

function getDefaultStorage() {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
    if (typeof globalThis !== "undefined" && globalThis.localStorage) return globalThis.localStorage;
  } catch {
    // Ignore restricted storage access.
  }
  return null;
}

function getDefaultWindow() {
  try {
    if (typeof window !== "undefined") return window;
    if (typeof globalThis !== "undefined" && globalThis.window) return globalThis.window;
  } catch {
    // Ignore inaccessible window.
  }
  return null;
}

function getDefaultDocument() {
  try {
    if (typeof document !== "undefined") return document;
    if (typeof globalThis !== "undefined" && globalThis.document) return globalThis.document;
  } catch {
    // Ignore inaccessible document.
  }
  return null;
}

export function readPopupItemsUiLocale({ storage, windowObj, documentObj } = {}) {
  let raw = null;
  try {
    const store = storage !== undefined ? storage : getDefaultStorage();
    if (store && typeof store.getItem === "function") {
      const stored = store.getItem(STORAGE_KEY_UI_LOCALE);
      if (typeof stored === "string" && stored.trim()) raw = stored;
    }
  } catch {
    // Ignore restricted storage access.
  }
  if (!raw) {
    try {
      const win = windowObj !== undefined ? windowObj : getDefaultWindow();
      const winLocale = win?.__t3InfinityLocale ?? globalThis?.__t3InfinityLocale ?? null;
      if (typeof winLocale === "string" && winLocale.trim()) raw = winLocale;
    } catch {
      // Ignore inaccessible global locale.
    }
  }
  if (!raw) {
    try {
      const doc = documentObj !== undefined ? documentObj : getDefaultDocument();
      const docLang = doc?.documentElement?.lang;
      if (typeof docLang === "string" && docLang.trim()) raw = docLang;
    } catch {
      // Ignore inaccessible document lang.
    }
  }
  return resolvePopupItemsLocale(raw ?? "en-GB");
}

/**
 * Validate a user-entered visible item count.
 * - Blank / null / undefined -> unlimited (fit viewport)
 * - Any positive safe integer (>= 1) -> fixed item count (no low cap)
 * - Anything else -> localized validation error
 */
export function validatePopupVisibleItemsInput(raw, locale = "en-GB") {
  const copy = getPopupVisibleItemsCopy(locale);

  if (raw === null || raw === undefined) {
    return { valid: true, mode: "unlimited", count: null, error: null };
  }

  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) {
      return { valid: false, mode: null, count: null, error: copy.errorWholeNumber };
    }
    if (!Number.isInteger(raw)) {
      return { valid: false, mode: null, count: null, error: copy.errorWholeNumber };
    }
    if (raw < 1) {
      return { valid: false, mode: null, count: null, error: copy.errorMinOne };
    }
    if (!Number.isSafeInteger(raw)) {
      return { valid: false, mode: null, count: null, error: copy.errorUnsafeInt };
    }
    return { valid: true, mode: "count", count: raw, error: null };
  }

  const trimmed = String(raw).trim();
  if (trimmed === "") {
    return { valid: true, mode: "unlimited", count: null, error: null };
  }

  if (/^unlimited$/i.test(trimmed)) {
    return { valid: true, mode: "unlimited", count: null, error: null };
  }

  if (!/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed) && parsed < 1) {
      return { valid: false, mode: null, count: null, error: copy.errorMinOne };
    }
    return { valid: false, mode: null, count: null, error: copy.errorWholeNumber };
  }

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || !Number.isSafeInteger(parsed)) {
    return { valid: false, mode: null, count: null, error: copy.errorUnsafeInt };
  }
  if (parsed < 1) {
    return { valid: false, mode: null, count: null, error: copy.errorMinOne };
  }
  return { valid: true, mode: "count", count: parsed, error: null };
}

export function normalizePopupVisibleItemsConfig(raw) {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_POPUP_VISIBLE_ITEMS_CONFIG };
  }
  if (raw.mode === "unlimited" || raw.count === null) {
    return { mode: "unlimited", count: null };
  }
  const check = validatePopupVisibleItemsInput(raw.count);
  if (check.valid && check.mode === "count") {
    return { mode: "count", count: check.count };
  }
  if (check.valid && check.mode === "unlimited") {
    return { mode: "unlimited", count: null };
  }
  return { ...DEFAULT_POPUP_VISIBLE_ITEMS_CONFIG };
}

export function readPopupVisibleItemsConfig(storage) {
  const store = storage !== undefined ? storage : getDefaultStorage();
  if (!store || typeof store.getItem !== "function") {
    return { ...DEFAULT_POPUP_VISIBLE_ITEMS_CONFIG };
  }
  try {
    const raw = store.getItem(STORAGE_KEY_POPUP_VISIBLE_ITEMS);
    if (!raw) return { ...DEFAULT_POPUP_VISIBLE_ITEMS_CONFIG };
    const parsed = JSON.parse(raw);
    return normalizePopupVisibleItemsConfig(parsed);
  } catch {
    return { ...DEFAULT_POPUP_VISIBLE_ITEMS_CONFIG };
  }
}

export function writePopupVisibleItemsConfig(next, storage, windowObj) {
  const normalized = normalizePopupVisibleItemsConfig(next);
  const store = storage !== undefined ? storage : getDefaultStorage();
  if (store && typeof store.setItem === "function") {
    try {
      store.setItem(STORAGE_KEY_POPUP_VISIBLE_ITEMS, JSON.stringify(normalized));
    } catch {
      // Ignore quota / private-browsing storage errors.
    }
  }
  const win = windowObj !== undefined ? windowObj : getDefaultWindow();
  if (win && typeof win.dispatchEvent === "function") {
    try {
      const EventCtor = typeof CustomEvent === "function" ? CustomEvent : null;
      if (EventCtor) {
        win.dispatchEvent(new EventCtor(POPUP_VISIBLE_ITEMS_CHANGE_EVENT, { detail: normalized }));
      }
    } catch {
      // Ignore non-browser environments where CustomEvent dispatch is unavailable.
    }
  }
  return normalized;
}

export function subscribePopupVisibleItemsConfig(listener, { storage, windowObj } = {}) {
  if (typeof listener !== "function") return () => {};
  const win = windowObj !== undefined ? windowObj : getDefaultWindow();
  if (!win || typeof win.addEventListener !== "function") return () => {};

  const onStorage = (event) => {
    if (!event || event.key === null || event.key === STORAGE_KEY_POPUP_VISIBLE_ITEMS) {
      listener(readPopupVisibleItemsConfig(storage));
    }
  };
  const onChange = (event) => {
    const next = event?.detail ? normalizePopupVisibleItemsConfig(event.detail) : readPopupVisibleItemsConfig(storage);
    listener(next);
  };

  win.addEventListener("storage", onStorage);
  win.addEventListener(POPUP_VISIBLE_ITEMS_CHANGE_EVENT, onChange);
  return () => {
    win.removeEventListener?.("storage", onStorage);
    win.removeEventListener?.(POPUP_VISIBLE_ITEMS_CHANGE_EVENT, onChange);
  };
}

/**
 * Compute configured and viewport-constrained heights in pixels.
 * Always guarantees the list stays within the available viewport height.
 */
export function computePopupListMaxHeightPx({
  config,
  viewportHeightPx,
  barBottomOffsetPx = null,
  barHeightPx = null,
  chromeReservePx = POPUP_LIST_CHROME_PX,
  topMarginPx = POPUP_VIEWPORT_TOP_MARGIN_PX,
  headerHeightPx = POPUP_LIST_HEADER_HEIGHT_PX,
  panelPaddingPx = POPUP_LIST_PANEL_PADDING_PX,
} = {}) {
  const normalized = normalizePopupVisibleItemsConfig(config);
  const safeViewportPx = Number.isFinite(viewportHeightPx) && viewportHeightPx > 0
    ? viewportHeightPx
    : 720;

  let availablePanelPx;
  if (Number.isFinite(barBottomOffsetPx) && Number.isFinite(barHeightPx)) {
    availablePanelPx = Math.floor(safeViewportPx - barBottomOffsetPx - barHeightPx - topMarginPx);
  } else {
    availablePanelPx = Math.floor(safeViewportPx - chromeReservePx);
  }

  const minPanelPx = POPUP_MIN_LIST_HEIGHT_PX + headerHeightPx + panelPaddingPx;
  const clampedAvailablePanelPx = Math.max(minPanelPx, availablePanelPx);
  const clampedAvailableListPx = Math.max(POPUP_MIN_LIST_HEIGHT_PX, clampedAvailablePanelPx - headerHeightPx - panelPaddingPx);

  if (normalized.mode === "unlimited") {
    return {
      mode: "unlimited",
      count: null,
      configuredListPx: null,
      configuredPanelPx: null,
      availableListPx: clampedAvailableListPx,
      availablePanelPx: clampedAvailablePanelPx,
      effectiveListPx: clampedAvailableListPx,
      effectivePanelPx: clampedAvailablePanelPx,
      isViewportConstrained: true,
    };
  }

  const n = normalized.count;
  // Cap the arithmetic multiplier only for CSS pixel safety (avoid Infinity/scientific notation in CSS)
  const safeCountForPx = Math.min(n, 1000000);
  const configuredListPx = safeCountForPx * POPUP_LIST_ROW_HEIGHT_PX + Math.max(0, safeCountForPx - 1) * POPUP_LIST_ROW_GAP_PX;
  const configuredPanelPx = configuredListPx + headerHeightPx + panelPaddingPx;
  const effectiveListPx = Math.min(configuredListPx, clampedAvailableListPx);
  const effectivePanelPx = Math.min(configuredPanelPx, clampedAvailablePanelPx);

  return {
    mode: "count",
    count: n,
    configuredListPx,
    configuredPanelPx,
    availableListPx: clampedAvailableListPx,
    availablePanelPx: clampedAvailablePanelPx,
    effectiveListPx,
    effectivePanelPx,
    isViewportConstrained: configuredListPx > clampedAvailableListPx,
  };
}

export const THREAD_PANE_CONTAINER_SELECTORS = Object.freeze([
  "[data-t3-split-chat]",
  "[data-pane-id]",
  "[data-split-pane]",
  '[data-slot="sidebar-inset"]',
  "[data-t3-thread-pane]",
]);

export const POPUP_COMPACT_SCROLL_THRESHOLD_PX = 260;
export const POPUP_MIN_USABLE_BODY_PX = 48;

function measureElementOuterHeightPx(el) {
  if (!el) return 0;
  if (typeof el.getBoundingClientRect === "function") {
    const rect = el.getBoundingClientRect();
    if (rect && Number.isFinite(rect.height) && rect.height > 0) {
      return rect.height;
    }
  }
  if (Number.isFinite(el.offsetHeight) && el.offsetHeight > 0) {
    return el.offsetHeight;
  }
  return 0;
}

/**
 * Measure the non-scrolling header + footer chrome height (in px) of the active
 * pop-up sheet (`.ast-qmeta`, `.ast-qfoot` including `.mo-composer` / reply box /
 * attachment chips / errors, `.mo-stale` banners, or `.ast-head`).
 */
export function measurePopupSheetChromeHeightPx({ shellEl = null } = {}) {
  if (!shellEl || typeof shellEl.querySelector !== "function") return 0;
  const panelEl = shellEl.querySelector(".ast-panel");
  if (!panelEl) return 0;

  let total = 0;
  const seen = new Set();
  const addHeight = (el) => {
    if (!el || seen.has(el)) return;
    seen.add(el);
    total += measureElementOuterHeightPx(el);
  };

  const qviewEl = typeof panelEl.querySelector === "function"
    ? panelEl.querySelector(".ast-qview")
    : null;
  if (qviewEl) {
    // Include any stale banner mounted above the active sheet inside .ast-panel.
    if (typeof panelEl.querySelector === "function") {
      const staleEl = panelEl.querySelector(".mo-stale");
      if (staleEl && (!qviewEl.contains || !qviewEl.contains(staleEl))) {
        addHeight(staleEl);
      }
    }
    if (qviewEl.children && typeof qviewEl.children[Symbol.iterator] === "function") {
      for (const child of qviewEl.children) {
        const cls = typeof child?.className === "string" ? child.className : "";
        if (cls.split(/\s+/).includes("ast-qbody")) continue;
        addHeight(child);
      }
    } else if (typeof qviewEl.querySelector === "function") {
      addHeight(qviewEl.querySelector(".ast-qmeta"));
      addHeight(qviewEl.querySelector(".ast-qfoot"));
    }
    return Math.ceil(total);
  }

  if (typeof panelEl.querySelector === "function") {
    addHeight(panelEl.querySelector(".mo-stale"));
    addHeight(panelEl.querySelector(".ast-head"));
    addHeight(panelEl.querySelector(".ast-qmeta"));
    addHeight(panelEl.querySelector(".ast-qfoot"));
  }
  return Math.ceil(total);
}

/**
 * Determine whether the pop-up shell should switch to whole-sheet scroll mode
 * (`data-short-pane="true"`). True when:
 * - available height is at or below the compact baseline (260px), OR
 * - measured sheet chrome (header + footer/reply box) plus a minimum usable body
 *   allowance exceeds the available height.
 */
export function shouldUseShortPaneScroll(
  availablePanelPx,
  sheetChromePx = 0,
  {
    thresholdPx = POPUP_COMPACT_SCROLL_THRESHOLD_PX,
    minBodyPx = POPUP_MIN_USABLE_BODY_PX,
  } = {},
) {
  if (availablePanelPx === null || availablePanelPx === undefined || !Number.isFinite(availablePanelPx)) {
    return false;
  }
  if (availablePanelPx <= thresholdPx) {
    return true;
  }
  if (Number.isFinite(sheetChromePx) && sheetChromePx > 0) {
    const safeMinBodyPx = Number.isFinite(minBodyPx) && minBodyPx >= 0 ? minBodyPx : POPUP_MIN_USABLE_BODY_PX;
    return sheetChromePx + safeMinBodyPx > availablePanelPx;
  }
  return false;
}

export const THREAD_PANE_HEADER_SELECTORS = Object.freeze([
  "[data-chat-header]",
  "[data-workspace-titlebar]",
  "[data-workspace-topbar]",
  "[data-thread-titlebar]",
  "[data-thread-header]",
  "[data-t3-pane-header]",
  "[data-t3-split-header]",
  '[data-slot="header"]',
  "header",
]);

/**
 * Find the closest enclosing thread pane / split pane container for the pill.
 */
export function findEnclosingThreadPane(shellEl) {
  if (!shellEl || typeof shellEl.closest !== "function") return null;
  for (const selector of THREAD_PANE_CONTAINER_SELECTORS) {
    const match = shellEl.closest(selector);
    if (match) return match;
  }
  return null;
}

/**
 * Find the thread panel title bar / header element inside the enclosing pane.
 */
export function findThreadPaneHeaderEl(paneEl) {
  if (!paneEl || typeof paneEl.querySelector !== "function") return null;
  for (const selector of THREAD_PANE_HEADER_SELECTORS) {
    const candidate = paneEl.querySelector(selector);
    if (!candidate) continue;
    // Ignore headers nested inside the bottom pill itself.
    if (typeof candidate.closest === "function" && candidate.closest(".t3-native-bottom-pill")) {
      continue;
    }
    return candidate;
  }
  return null;
}

/**
 * Resolve the vertical ceiling (in viewport coordinates) below which the
 * bottom pill pop-up (both list and detail/question sheets) must stay.
 *
 * Priority:
 * 1. Bottom edge of the enclosing thread panel title bar / header.
 * 2. Top edge of the enclosing thread panel / split pane container.
 * 3. Viewport top (0).
 */
export function measureThreadPaneTopCeilingPx({ shellEl = null, paneEl = null, headerEl = null } = {}) {
  const resolvedPane = paneEl ?? findEnclosingThreadPane(shellEl);
  const resolvedHeader = headerEl ?? findThreadPaneHeaderEl(resolvedPane);

  if (resolvedHeader && typeof resolvedHeader.getBoundingClientRect === "function") {
    const headerRect = resolvedHeader.getBoundingClientRect();
    if (headerRect && Number.isFinite(headerRect.bottom) && headerRect.bottom > 0) {
      return headerRect.bottom;
    }
  }

  if (resolvedPane && typeof resolvedPane.getBoundingClientRect === "function") {
    const paneRect = resolvedPane.getBoundingClientRect();
    if (paneRect && Number.isFinite(paneRect.top) && paneRect.top > 0) {
      return paneRect.top;
    }
  }

  return 0;
}

/**
 * Build inline CSS custom properties applied to the bottom pill shell so:
 * - Both list views and expanded question/approval/ready-for-test sheets share
 *   the real available height ceiling (`--t3-pill-available-height`).
 * - List views also grow up to the configured item count (`mo-6rfuzm`), clamped
 *   to `--t3-pill-available-height`.
 */
export function buildPopupHeightCssVars(config, availablePanelPx = null) {
  const normalized = normalizePopupVisibleItemsConfig(config);
  const vars = {};
  const shellChromePx = POPUP_LIST_SHELL_CHROME_PX;
  vars["--t3-pill-shell-chrome-height"] = `${shellChromePx}px`;

  if (normalized.mode === "unlimited") {
    vars["--t3-pill-list-configured-height"] = "100dvh";
    vars["--t3-pill-panel-configured-height"] = "100dvh";
    vars["--t3-pill-shell-configured-height"] = "100dvh";
    vars["--t3-pill-visible-items-mode"] = "unlimited";
    vars["--t3-pill-visible-items-count"] = "unlimited";
  } else {
    const n = normalized.count;
    const safeCountForPx = Math.min(n, 1000000);
    const listPx = safeCountForPx * POPUP_LIST_ROW_HEIGHT_PX + Math.max(0, safeCountForPx - 1) * POPUP_LIST_ROW_GAP_PX;
    const panelPx = listPx + POPUP_LIST_HEADER_HEIGHT_PX + POPUP_LIST_PANEL_PADDING_PX;
    vars["--t3-pill-list-configured-height"] = `${listPx}px`;
    vars["--t3-pill-panel-configured-height"] = `${panelPx}px`;
    vars["--t3-pill-shell-configured-height"] = `${panelPx + shellChromePx}px`;
    vars["--t3-pill-visible-items-mode"] = "count";
    vars["--t3-pill-visible-items-count"] = String(n);
  }

  if (availablePanelPx !== null && availablePanelPx !== undefined && Number.isFinite(availablePanelPx)) {
    // Strictly respect measured ceiling (including 0px) without re-imposing a minimum floor.
    const clampedAvailablePanelPx = Math.max(0, Math.floor(availablePanelPx));
    vars["--t3-pill-available-height"] = `${clampedAvailablePanelPx}px`;
    vars["--t3-pill-shell-available-height"] = `${clampedAvailablePanelPx + shellChromePx}px`;
  }

  return vars;
}

/**
 * Build only the available-height ceiling CSS custom properties for non-list
 * expanded sheets (question-answering, approval, ready-for-test details).
 */
export function buildAvailableHeightCssVars(availablePanelPx = null) {
  if (availablePanelPx === null || availablePanelPx === undefined || !Number.isFinite(availablePanelPx)) {
    return undefined;
  }
  const shellChromePx = POPUP_LIST_SHELL_CHROME_PX;
  const clampedAvailablePanelPx = Math.max(0, Math.floor(availablePanelPx));
  return {
    "--t3-pill-shell-chrome-height": `${shellChromePx}px`,
    "--t3-pill-available-height": `${clampedAvailablePanelPx}px`,
    "--t3-pill-shell-available-height": `${clampedAvailablePanelPx + shellChromePx}px`,
  };
}

/**
 * Measure available vertical space between the enclosing thread panel's title
 * bar (or top edge / viewport top) and the bottom pill bar.
 *
 * Strictly guarantees `panelHeight <= barTop - topCeiling - topMarginPx` when
 * a positive space exists (never forcing a minimum height taller than the pane
 * ceiling when a split pane is resized very short).
 */
export function measureAvailablePopupPanelHeightPx({
  shellEl,
  barEl,
  paneEl = null,
  headerEl = null,
  viewportHeightPx,
  topMarginPx = POPUP_VIEWPORT_TOP_MARGIN_PX,
} = {}) {
  const win = getDefaultWindow();
  const vh = Number.isFinite(viewportHeightPx) && viewportHeightPx > 0
    ? viewportHeightPx
    : (Number.isFinite(win?.innerHeight) && win.innerHeight > 0 ? win.innerHeight : 720);
  const safeTopMarginPx = Number.isFinite(topMarginPx) && topMarginPx >= 0 ? topMarginPx : POPUP_VIEWPORT_TOP_MARGIN_PX;
  const topCeilingPx = measureThreadPaneTopCeilingPx({ shellEl, paneEl, headerEl });
  const minPanelPx = POPUP_MIN_LIST_HEIGHT_PX + POPUP_LIST_HEADER_HEIGHT_PX + POPUP_LIST_PANEL_PADDING_PX;

  const clampToCeiling = (rawAvailablePx, hasExplicitCeiling) => {
    const floored = Math.floor(rawAvailablePx);
    if (hasExplicitCeiling) {
      // Never cross above the thread panel title bar on very short/resized panes.
      return Math.max(0, floored);
    }
    return Math.max(minPanelPx, floored);
  };
  const hasExplicitCeiling = topCeilingPx > 0;

  const barRect = barEl && typeof barEl.getBoundingClientRect === "function"
    ? barEl.getBoundingClientRect()
    : null;
  const shellRect = shellEl && typeof shellEl.getBoundingClientRect === "function"
    ? shellEl.getBoundingClientRect()
    : null;
  const barHeight = barRect && Number.isFinite(barRect.height) && barRect.height > 0
    ? barRect.height
    : POPUP_LIST_TAB_BAR_HEIGHT_PX;

  // Prefer the shell's fixed bottom edge minus the tab bar height (clamped with
  // barRect.top when normal) so an ultra-short list panel whose padding/border
  // temporarily pushes .ast-tabs-wrap downward cannot over-measure available
  // height when resizing the pane back up (mo-61es77 R2 B2).
  if (shellRect && Number.isFinite(shellRect.bottom) && shellRect.bottom > 0) {
    const fixedBarTopPx = Math.min(vh, shellRect.bottom) - barHeight;
    const effectiveBarTopPx = barRect && Number.isFinite(barRect.top) && barRect.top > 0
      ? Math.min(barRect.top, fixedBarTopPx)
      : fixedBarTopPx;
    return clampToCeiling(effectiveBarTopPx - topCeilingPx - safeTopMarginPx, hasExplicitCeiling);
  }

  if (barRect && Number.isFinite(barRect.top) && barRect.top > 0) {
    return clampToCeiling(barRect.top - topCeilingPx - safeTopMarginPx, hasExplicitCeiling);
  }

  return clampToCeiling(vh - topCeilingPx - POPUP_LIST_CHROME_PX, hasExplicitCeiling);
}

/**
 * Collect DOM targets whose resizing can shift the pill or its thread panel
 * ceiling (split pane container, title bar/header, `[data-chat-composer-stack]`,
 * and ancestor form/composer containers) so `--t3-pill-available-height`
 * updates immediately on split-pane or window resize.
 */
export function collectPopupResizeTargets({ shellEl = null, barEl = null, paneEl = null, headerEl = null, documentObj = getDefaultDocument() } = {}) {
  const pillRoot = shellEl?.closest?.(".t3-native-bottom-pill") ?? null;
  const resolvedPane = paneEl ?? findEnclosingThreadPane(shellEl);
  const resolvedHeader = headerEl ?? findThreadPaneHeaderEl(resolvedPane);
  const docComposerStacks = documentObj && typeof documentObj.querySelectorAll === "function"
    ? [...documentObj.querySelectorAll("[data-chat-composer-stack]")]
    : [];
  const candidates = [
    barEl,
    resolvedPane,
    resolvedHeader,
    shellEl?.querySelector?.(".ast-head") ?? null,
    shellEl?.querySelector?.(".ast-qmeta") ?? null,
    shellEl?.querySelector?.(".ast-qfoot") ?? null,
    shellEl?.querySelector?.(".mo-composer") ?? null,
    shellEl?.querySelector?.(".mo-composer-input") ?? null,
    shellEl?.parentElement ?? null,
    shellEl?.parentElement?.parentElement ?? null,
    pillRoot?.parentElement ?? null,
    shellEl?.closest?.("[data-chat-composer-stack]") ?? null,
    pillRoot?.closest?.("[data-chat-composer-stack]") ?? null,
    shellEl?.closest?.("form") ?? null,
    pillRoot?.closest?.("form") ?? null,
    documentObj?.querySelector?.("[data-chat-composer-stack]") ?? null,
    ...docComposerStacks,
    documentObj?.body ?? null,
  ];
  const seen = new Set();
  const targets = [];
  for (const target of candidates) {
    if (target && !seen.has(target)) {
      seen.add(target);
      targets.push(target);
    }
  }
  return targets;
}

/**
 * React component for T3 Settings -> Appearance.
 * Can be mounted directly inside a React settings panel or tested standalone.
 */
export function PopupVisibleItemsSettingsRow({ React, jsx, jsxs, storage, windowObj, locale }) {
  const { useEffect, useState } = React;
  const [config, setConfig] = useState(() => readPopupVisibleItemsConfig(storage));
  const [draft, setDraft] = useState(() => {
    const initial = readPopupVisibleItemsConfig(storage);
    return initial.mode === "unlimited" ? "" : String(initial.count);
  });
  const [uiLocale, setUiLocale] = useState(() => locale ? resolvePopupItemsLocale(locale) : readPopupItemsUiLocale({ storage, windowObj }));
  const [error, setError] = useState(null);

  useEffect(() => {
    if (locale) {
      setUiLocale(resolvePopupItemsLocale(locale));
    }
  }, [locale]);

  useEffect(() => {
    const unsubConfig = subscribePopupVisibleItemsConfig((next) => {
      setConfig(next);
      setDraft(next.mode === "unlimited" ? "" : String(next.count));
      setError(null);
    }, { storage, windowObj });

    const win = windowObj !== undefined ? windowObj : getDefaultWindow();
    if (!win || typeof win.addEventListener !== "function") return unsubConfig;

    const onLocaleStorage = (event) => {
      if (!event || event.key === null || event.key === STORAGE_KEY_UI_LOCALE) {
        if (!locale) setUiLocale(readPopupItemsUiLocale({ storage, windowObj }));
      }
    };
    const onLocaleEvent = (event) => {
      if (locale) return;
      const detailLocale = event?.detail?.locale;
      setUiLocale(typeof detailLocale === "string" && detailLocale.trim()
        ? resolvePopupItemsLocale(detailLocale)
        : readPopupItemsUiLocale({ storage, windowObj }));
    };

    win.addEventListener("storage", onLocaleStorage);
    win.addEventListener(UI_LOCALE_CHANGE_EVENT, onLocaleEvent);
    return () => {
      unsubConfig();
      win.removeEventListener?.("storage", onLocaleStorage);
      win.removeEventListener?.(UI_LOCALE_CHANGE_EVENT, onLocaleEvent);
    };
  }, [locale, storage, windowObj]);

  const copy = getPopupVisibleItemsCopy(uiLocale);
  const summary = config.mode === "unlimited" ? copy.unlimitedSummary : copy.countSummary(config.count);

  const handleModeChange = (event) => {
    const nextMode = event?.target?.value === "unlimited" ? "unlimited" : "count";
    setError(null);
    if (nextMode === "unlimited") {
      const next = { mode: "unlimited", count: null };
      setConfig(next);
      setDraft("");
      writePopupVisibleItemsConfig(next, storage, windowObj);
    } else {
      const fallbackCount = config.mode === "count" && Number.isSafeInteger(config.count) && config.count >= 1
        ? config.count
        : DEFAULT_POPUP_VISIBLE_ITEMS_COUNT;
      const next = { mode: "count", count: fallbackCount };
      setConfig(next);
      setDraft(String(fallbackCount));
      writePopupVisibleItemsConfig(next, storage, windowObj);
    }
  };

  const commitCountDraft = (rawValue, badInput = false) => {
    if (badInput) {
      setError(copy.errorWholeNumber);
      return;
    }
    const raw = String(rawValue ?? "");
    const check = validatePopupVisibleItemsInput(raw, uiLocale);
    if (!check.valid) {
      setError(check.error);
      return;
    }
    setError(null);
    const next = check.mode === "unlimited"
      ? { mode: "unlimited", count: null }
      : { mode: "count", count: check.count };
    setConfig(next);
    setDraft(next.mode === "unlimited" ? "" : String(next.count));
    writePopupVisibleItemsConfig(next, storage, windowObj);
  };

  const handleCountChange = (event) => {
    const target = event?.target;
    const badInput = Boolean(target?.validity?.badInput);
    const raw = String(target?.value ?? "");
    setDraft(raw);
    if (badInput) {
      setError(copy.errorWholeNumber);
      return;
    }
    // Keep an empty field as an in-progress draft while typing so clearing "8"
    // to enter "12" never switches to Unlimited or hides the input mid-edit.
    if (raw.trim() === "") {
      setError(null);
      return;
    }
    const check = validatePopupVisibleItemsInput(raw, uiLocale);
    if (!check.valid) {
      setError(check.error);
      return;
    }
    setError(null);
    const next = { mode: "count", count: check.count };
    setConfig(next);
    writePopupVisibleItemsConfig(next, storage, windowObj);
  };

  const handleCountBlur = (event) => {
    const target = event?.target;
    commitCountDraft(target?.value ?? draft, Boolean(target?.validity?.badInput));
  };

  const handleCountKeyDown = (event) => {
    if (event?.key !== "Enter") return;
    const target = event?.target;
    commitCountDraft(target?.value ?? draft, Boolean(target?.validity?.badInput));
  };

  return jsxs("div", {
    className: "t3-popup-items-setting",
    "data-t3-popup-items-setting": "true",
    children: [
      jsxs("div", {
        className: "t3-popup-items-info",
        children: [
          jsx("div", {
            className: "t3-popup-items-title",
            children: copy.title,
          }),
          jsx("div", {
            className: "t3-popup-items-desc",
            children: copy.description,
          }),
          jsx("div", {
            className: "t3-popup-items-summary",
            "data-t3-popup-items-summary": "true",
            children: summary,
          }),
        ],
      }),
      jsxs("div", {
        className: "t3-popup-items-controls",
        children: [
          jsxs("select", {
            className: "t3-popup-items-select",
            "aria-label": copy.modeLabel,
            "data-t3-popup-items-mode": "true",
            value: config.mode,
            onChange: handleModeChange,
            children: [
              jsx("option", { value: "count", children: copy.modeCount }),
              jsx("option", { value: "unlimited", children: copy.modeUnlimited }),
            ],
          }),
          config.mode === "count"
            ? jsxs("div", {
                className: "t3-popup-items-count-wrap",
                children: [
                  jsx("input", {
                    type: "number",
                    className: "t3-popup-items-input",
                    "aria-label": copy.countLabel,
                    "aria-invalid": error ? "true" : "false",
                    "data-t3-popup-items-input": "true",
                    min: 1,
                    step: 1,
                    inputMode: "numeric",
                    placeholder: copy.countPlaceholder,
                    value: draft,
                    onChange: handleCountChange,
                    onBlur: handleCountBlur,
                    onKeyDown: handleCountKeyDown,
                  }),
                  jsx("span", {
                    className: "t3-popup-items-unit",
                    children: copy.unitItems,
                  }),
                ],
              })
            : null,
          error
            ? jsx("div", {
                className: "t3-popup-items-error",
                role: "alert",
                "data-t3-popup-items-error": "true",
                children: error,
              })
            : null,
        ],
      }),
    ],
  });
}

export function isAppearanceSettingsRoute(win, doc) {
  const loc = win?.location ?? doc?.location ?? null;
  const pathname = typeof loc?.pathname === "string" ? loc.pathname : "";
  return pathname === "/settings/appearance" || pathname.startsWith("/settings/appearance/");
}

function findAppearanceSettingsContainer(doc) {
  if (!doc || typeof doc.querySelector !== "function") return null;
  return doc.querySelector("section#appearance") ?? null;
}

/**
 * Lightweight DOM injector that mounts the Appearance setting row into T3's
 * Desktop Settings -> Appearance page whenever it is rendered, without relying
 * on fragile minified bundle anchors.
 */
export function buildPopupVisibleItemsSettingElement({ documentObj, storage, windowObj } = {}) {
  const doc = documentObj !== undefined ? documentObj : getDefaultDocument();
  if (!doc || typeof doc.createElement !== "function") return null;

  let currentLocale = readPopupItemsUiLocale({ storage, windowObj, documentObj: doc });
  let currentConfig = readPopupVisibleItemsConfig(storage);

  const root = doc.createElement("div");
  root.className = "t3-popup-items-setting";
  root.setAttribute("data-t3-popup-items-setting", "true");

  const info = doc.createElement("div");
  info.className = "t3-popup-items-info";

  const titleEl = doc.createElement("div");
  titleEl.className = "t3-popup-items-title";

  const descEl = doc.createElement("div");
  descEl.className = "t3-popup-items-desc";

  const summaryEl = doc.createElement("div");
  summaryEl.className = "t3-popup-items-summary";
  summaryEl.setAttribute("data-t3-popup-items-summary", "true");

  info.appendChild(titleEl);
  info.appendChild(descEl);
  info.appendChild(summaryEl);

  const controls = doc.createElement("div");
  controls.className = "t3-popup-items-controls";

  const selectEl = doc.createElement("select");
  selectEl.className = "t3-popup-items-select";
  selectEl.setAttribute("data-t3-popup-items-mode", "true");

  const optCount = doc.createElement("option");
  optCount.value = "count";
  const optUnlimited = doc.createElement("option");
  optUnlimited.value = "unlimited";
  selectEl.appendChild(optCount);
  selectEl.appendChild(optUnlimited);

  const countWrap = doc.createElement("div");
  countWrap.className = "t3-popup-items-count-wrap";

  const inputEl = doc.createElement("input");
  inputEl.type = "number";
  inputEl.className = "t3-popup-items-input";
  inputEl.setAttribute("data-t3-popup-items-input", "true");
  inputEl.min = "1";
  inputEl.step = "1";
  inputEl.inputMode = "numeric";

  const unitEl = doc.createElement("span");
  unitEl.className = "t3-popup-items-unit";

  countWrap.appendChild(inputEl);
  countWrap.appendChild(unitEl);

  const errorEl = doc.createElement("div");
  errorEl.className = "t3-popup-items-error";
  errorEl.setAttribute("role", "alert");
  errorEl.setAttribute("data-t3-popup-items-error", "true");
  errorEl.hidden = true;

  controls.appendChild(selectEl);
  controls.appendChild(countWrap);
  controls.appendChild(errorEl);

  root.appendChild(info);
  root.appendChild(controls);

  const syncCopy = () => {
    const copy = getPopupVisibleItemsCopy(currentLocale);
    titleEl.textContent = copy.title;
    descEl.textContent = copy.description;
    selectEl.setAttribute("aria-label", copy.modeLabel);
    optCount.textContent = copy.modeCount;
    optUnlimited.textContent = copy.modeUnlimited;
    inputEl.setAttribute("aria-label", copy.countLabel);
    inputEl.placeholder = copy.countPlaceholder;
    unitEl.textContent = copy.unitItems;
    summaryEl.textContent = currentConfig.mode === "unlimited"
      ? copy.unlimitedSummary
      : copy.countSummary(currentConfig.count);
  };

  const syncState = (nextConfig, { preserveInput = false } = {}) => {
    currentConfig = normalizePopupVisibleItemsConfig(nextConfig);
    selectEl.value = currentConfig.mode;
    countWrap.hidden = currentConfig.mode === "unlimited";
    if (!preserveInput) {
      inputEl.value = currentConfig.mode === "unlimited" ? "" : String(currentConfig.count);
    }
    inputEl.setAttribute("aria-invalid", "false");
    errorEl.textContent = "";
    errorEl.hidden = true;
    syncCopy();
  };

  selectEl.addEventListener("change", () => {
    const nextMode = selectEl.value === "unlimited" ? "unlimited" : "count";
    if (nextMode === "unlimited") {
      const next = writePopupVisibleItemsConfig({ mode: "unlimited", count: null }, storage, windowObj);
      syncState(next);
    } else {
      const fallbackCount = currentConfig.mode === "count" && currentConfig.count >= 1
        ? currentConfig.count
        : DEFAULT_POPUP_VISIBLE_ITEMS_COUNT;
      const next = writePopupVisibleItemsConfig({ mode: "count", count: fallbackCount }, storage, windowObj);
      syncState(next);
    }
  });

  const showValidationError = (message) => {
    inputEl.setAttribute("aria-invalid", "true");
    errorEl.textContent = message;
    errorEl.hidden = false;
  };

  const clearValidationError = () => {
    inputEl.setAttribute("aria-invalid", "false");
    errorEl.textContent = "";
    errorEl.hidden = true;
  };

  const commitInput = () => {
    const copy = getPopupVisibleItemsCopy(currentLocale);
    if (inputEl.validity?.badInput) {
      showValidationError(copy.errorWholeNumber);
      return;
    }
    const check = validatePopupVisibleItemsInput(inputEl.value, currentLocale);
    if (!check.valid) {
      showValidationError(check.error);
      return;
    }
    const next = writePopupVisibleItemsConfig(
      check.mode === "unlimited" ? { mode: "unlimited", count: null } : { mode: "count", count: check.count },
      storage,
      windowObj,
    );
    syncState(next);
  };

  inputEl.addEventListener("input", () => {
    const copy = getPopupVisibleItemsCopy(currentLocale);
    if (inputEl.validity?.badInput) {
      showValidationError(copy.errorWholeNumber);
      return;
    }
    // Keep an empty field as an in-progress draft while typing so clearing "8"
    // to enter "12" never switches to Unlimited or hides the input mid-edit.
    if (String(inputEl.value ?? "").trim() === "") {
      clearValidationError();
      return;
    }
    const check = validatePopupVisibleItemsInput(inputEl.value, currentLocale);
    if (!check.valid) {
      showValidationError(check.error);
      return;
    }
    const next = writePopupVisibleItemsConfig(
      { mode: "count", count: check.count },
      storage,
      windowObj,
    );
    syncState(next, { preserveInput: true });
  });

  inputEl.addEventListener("blur", commitInput);
  inputEl.addEventListener("keydown", (event) => {
    if (event?.key === "Enter") {
      commitInput();
    }
  });

  const unsubConfig = subscribePopupVisibleItemsConfig((next) => {
    syncState(next);
  }, { storage, windowObj });

  const win = windowObj !== undefined ? windowObj : getDefaultWindow();
  const onLocaleStorage = (event) => {
    if (!event || event.key === null || event.key === STORAGE_KEY_UI_LOCALE) {
      currentLocale = readPopupItemsUiLocale({ storage, windowObj, documentObj: doc });
      syncCopy();
    }
  };
  const onLocaleChange = (event) => {
    const detailLocale = event?.detail?.locale;
    currentLocale = typeof detailLocale === "string" && detailLocale.trim()
      ? resolvePopupItemsLocale(detailLocale)
      : readPopupItemsUiLocale({ storage, windowObj, documentObj: doc });
    syncCopy();
  };
  win?.addEventListener?.("storage", onLocaleStorage);
  win?.addEventListener?.(UI_LOCALE_CHANGE_EVENT, onLocaleChange);

  syncState(currentConfig);

  return {
    element: root,
    dispose() {
      unsubConfig();
      win?.removeEventListener?.("storage", onLocaleStorage);
      win?.removeEventListener?.(UI_LOCALE_CHANGE_EVENT, onLocaleChange);
    },
  };
}

let activeInjectorDispose = null;

export function installPopupVisibleItemsSettingsInjector({ documentObj, windowObj, storage } = {}) {
  const doc = documentObj !== undefined ? documentObj : getDefaultDocument();
  const win = windowObj !== undefined ? windowObj : getDefaultWindow();
  if (!doc || !doc.body || typeof win?.MutationObserver !== "function") {
    return () => {};
  }

  let mounted = null;
  let scheduled = false;

  const ensureMounted = () => {
    scheduled = false;
    if (!isAppearanceSettingsRoute(win, doc)) {
      if (mounted) {
        mounted.dispose();
        mounted.element.remove?.();
        mounted = null;
      }
      return;
    }
    const container = findAppearanceSettingsContainer(doc);
    if (!container) {
      if (mounted) {
        mounted.dispose();
        mounted.element.remove?.();
        mounted = null;
      }
      return;
    }
    if (mounted && container.contains?.(mounted.element)) return;
    if (container.querySelector?.("[data-t3-popup-items-setting='true']")) return;
    if (mounted) {
      mounted.dispose();
      mounted.element.remove?.();
      mounted = null;
    }
    mounted = buildPopupVisibleItemsSettingElement({ documentObj: doc, storage, windowObj: win });
    if (mounted) container.appendChild(mounted.element);
  };

  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    if (typeof win.requestAnimationFrame === "function") {
      win.requestAnimationFrame(ensureMounted);
    } else {
      queueMicrotask(ensureMounted);
    }
  };

  const observer = new win.MutationObserver(schedule);
  observer.observe(doc.body, { childList: true, subtree: true });
  win.addEventListener?.("popstate", ensureMounted);
  win.addEventListener?.("hashchange", ensureMounted);
  ensureMounted();

  return () => {
    observer.disconnect();
    win.removeEventListener?.("popstate", ensureMounted);
    win.removeEventListener?.("hashchange", ensureMounted);
    if (mounted) {
      mounted.dispose();
      mounted.element.remove?.();
      mounted = null;
    }
  };
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  if (!activeInjectorDispose) {
    const start = () => {
      if (!activeInjectorDispose) {
        activeInjectorDispose = installPopupVisibleItemsSettingsInjector();
      }
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", start, { once: true });
    } else {
      start();
    }
  }
}
