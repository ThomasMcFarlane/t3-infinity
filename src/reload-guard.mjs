/**
 * Prevent automatic frontend reloads on new custom frontend deploys and chunk
 * mismatches.
 *
 * When a new version or reload request arrives, displays a non-intrusive
 * floating "New version available" popup with manual "Reload" and dismiss
 * actions. Automatic reload is permanently disabled so ongoing typing, voice
 * input, or reading is never interrupted.
 */

export const VOICE_ACTIVE_REGISTRY_KEY = Symbol.for("t3.custom.hasActiveVoiceSession");

function defaultIsVoiceActive() {
  const checker = globalThis[VOICE_ACTIVE_REGISTRY_KEY];
  return typeof checker === "function" ? Boolean(checker()) : false;
}

export const DEFAULT_TYPING_GRACE_MS = 10_000;
export const DEFAULT_IDLE_RELOAD_DELAY_MS = 2_000;
export const DEFAULT_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_CHUNK_RELOAD_COOLDOWN_MS = 15_000;
export const DEFAULT_VERSION_POLL_INTERVAL_MS = 60_000;
export const DEFAULT_VERSION_FETCH_TIMEOUT_MS = 10_000;
export const DEFAULT_BYPASS_BEFORE_UNLOAD_MS = 1_500;
export const DEFAULT_EXECUTE_RELOAD_BYPASS_MS = 5_000;
export const DEFAULT_DOUBLE_UNLOAD_WINDOW_MS = 3_000;
export const BUILD_VERSION_META_NAME = "t3-infinity-build-version";
export const VERSION_PATH = "/t3-infinity-version.json";
export const RELOAD_BANNER_ID = "t3-reload-guard-banner";
const BANNER_MESSAGE_VOICE_ACTIVE = "Voice input is active. Reload when ready.";
const BANNER_MESSAGE_CHAT_DRAFT = "Draft saved in composer. Reload when ready.";
const BANNER_MESSAGE_TYPING = "Finish what you're typing, then reload when ready.";
export const MOBILE_FALLBACK_BREAKPOINT_PX = 768;
export const SIDEBAR_MIN_WIDTH_PX = 140;
export const SIDEBAR_MIN_HEIGHT_PX = 120;
export const SIDEBAR_ANCHOR_INSET_PX = 8;
export const FLOATING_EDGE_INSET_PX = 12;
export const FLOATING_TOP_OFFSET_PX = 56;
export const FLOATING_TOP_RIGHT_OFFSET_PX = 12;
export const FLOATING_BANNER_EST_WIDTH_PX = 300;
export const FLOATING_BANNER_EST_HEIGHT_PX = 104;
const SVG_NS = "http://www.w3.org/2000/svg";
const MOBILE_SIDEBAR_SHEET_SELECTOR = '[data-slot="sidebar"][data-mobile="true"]';
const SIDEBAR_SELECTOR_CANDIDATES = Object.freeze([
  '[data-slot="sidebar"][data-side="left"]',
  '[data-slot="sidebar"]',
  "[data-app-sidebar]",
]);
const SIDEBAR_CONTAINER_SELECTOR = '[data-slot="sidebar-container"]';
const SIDEBAR_FOOTER_SELECTOR = '[data-slot="sidebar-footer"], [data-sidebar="footer"]';
const FLOATING_OBSTACLE_SELECTORS = Object.freeze([
  "[data-chat-composer-main-surface]",
  ".t3-native-bottom-pill",
  ".t3-composer-widget-slot",
  '.t3-warm-embed-item[data-visible="true"]',
]);
const STICKY_DISMISS_REASONS = new Set([
  "vite:preloadError",
  "tanstack-router-reload",
  "desktop-reload-blocked",
]);
const MAX_FAILED_CHUNK_KEYS = 20;

// Vite catches failed imports before TanStack sees them. An exhausted import
// must not start a second retry cycle when the preload prompt is dismissed.
// Only the inner import can bypass the browser's cached rejection. Keep its
// loader with the error Vite dispatches, never the outer router factory.
const exhaustedImports = new WeakMap();
let retrySequence = 0;
const nextRetrySuffix = () => `?t3-retry=${++retrySequence}`;

export async function retryTransientImport(importer, {
  isChunkError,
  retryOnRecovery = false,
  delaysMs = [250, 500, 1000],
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      // Browsers cache rejected module loads by URL for the page lifetime.
      // The first request must still share the original modulepreload URL.
      return await importer(attempt === 0 ? "" : nextRetrySuffix());
    } catch (error) {
      if (!isChunkError(error) || exhaustedImports.has(error)) throw error;
      if (attempt >= delaysMs.length) {
        if (error instanceof Error) exhaustedImports.set(error, retryOnRecovery ? importer : null);
        throw error;
      }
      await sleep(delaysMs[attempt]);
    }
  }
}

export function isDesktopApp(win = globalThis.window ?? null) {
  if (!win) return false;
  return Boolean(win.desktopBridge) || win.location?.protocol === "t3code:";
}

export function isExplicitReloadOrCloseShortcut(event) {
  if (!event) return false;
  const key = typeof event.key === "string" ? event.key : "";
  if (!key) return false;
  if (key === "F5") return true;
  if (event.altKey) return false;
  const hasPrimaryModifier = Boolean(event.metaKey || event.ctrlKey);
  if (!hasPrimaryModifier) return false;
  const lower = key.toLowerCase();
  if (lower === "r") return true;
  if (lower === "q" && event.metaKey && !event.shiftKey) return true;
  return false;
}

export function readEmbeddedBuildVersion(documentImpl = globalThis.document ?? null) {
  try {
    const meta = documentImpl?.querySelector?.(`meta[name="${BUILD_VERSION_META_NAME}"]`);
    const content = typeof meta?.getAttribute === "function" ? meta.getAttribute("content") : meta?.content;
    if (typeof content === "string" && content.trim()) {
      return content.trim();
    }
  } catch {
    // Ignore DOM query errors.
  }
  const globalVersion = globalThis.T3_INFINITY_BUILD_VERSION;
  if (typeof globalVersion === "string" && globalVersion.trim()) {
    return globalVersion.trim();
  }
  return null;
}

function normaliseChunkKey(chunkKey) {
  if (typeof chunkKey === "string") return chunkKey.trim().slice(0, 512);
  if (chunkKey && typeof chunkKey === "object") {
    const candidate =
      typeof chunkKey.href === "string"
        ? chunkKey.href
        : typeof chunkKey.url === "string"
          ? chunkKey.url
          : typeof chunkKey.message === "string"
            ? chunkKey.message
            : "";
    return candidate.trim().slice(0, 512);
  }
  return "";
}

function readChunkReloadState(raw) {
  if (raw === null || raw === "") {
    return { ts: NaN, keys: [] };
  }
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      const ts = Number(parsed?.ts);
      const keys = Array.isArray(parsed?.keys)
        ? parsed.keys.filter((item) => typeof item === "string" && item.length > 0).slice(-MAX_FAILED_CHUNK_KEYS)
        : [];
      return { ts, keys };
    } catch {
      return { ts: NaN, keys: [] };
    }
  }
  return { ts: Number(raw), keys: [] };
}

export function allowChunkReload(
  getStorage = () => globalThis.window?.sessionStorage,
  triggerReload = () => globalThis.window?.location?.reload?.(),
  storageKey = "t3code:chunk-load-reloaded",
  { cooldownMs = DEFAULT_CHUNK_RELOAD_COOLDOWN_MS, now = () => Date.now(), chunkKey = "" } = {},
) {
  let storage;
  try {
    storage = typeof getStorage === "function" ? getStorage() : getStorage;
    if (!storage || typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
      return false;
    }
    const currentTime = now();
    const { ts: lastTs, keys: seenKeys } = readChunkReloadState(storage.getItem(storageKey));
    const normalizedKey = normaliseChunkKey(chunkKey);
    if (normalizedKey && seenKeys.includes(normalizedKey)) {
      return false;
    }
    if (
      Number.isFinite(lastTs) &&
      lastTs > 0 &&
      currentTime >= lastTs &&
      currentTime - lastTs < cooldownMs
    ) {
      return false;
    }
    const nextKeys = normalizedKey
      ? [...seenKeys, normalizedKey].slice(-MAX_FAILED_CHUNK_KEYS)
      : seenKeys;
    storage.setItem(storageKey, JSON.stringify({ ts: currentTime, keys: nextKeys }));
  } catch {
    return false;
  }
  if (typeof triggerReload === "function") {
    triggerReload();
  }
  return true;
}

export const COMPOSER_EDITOR_SELECTORS = Object.freeze([
  '[data-testid="composer-editor"] [contenteditable="true"]',
  '[data-testid="composer-editor"] [contenteditable=""]',
  '[data-testid="composer-editor"] [contenteditable="plaintext-only"]',
  '[data-testid="composer-editor"] textarea',
  '[data-testid*="composer"] [contenteditable="true"]',
  '[data-testid*="composer"] [contenteditable=""]',
  '[data-testid*="composer"] [contenteditable="plaintext-only"]',
  '[data-testid*="composer"] textarea',
  '[data-workspace-area="composer"] [contenteditable="true"]',
  '[data-workspace-area="composer"] [contenteditable=""]',
  '[data-workspace-area="composer"] [contenteditable="plaintext-only"]',
  '[data-workspace-area="composer"] textarea',
  '[data-t3-split-chat] [role="textbox"]',
  '[data-t3-split-chat] [contenteditable="true"]',
  '[data-t3-split-chat] textarea',
  '[data-lexical-editor="true"]',
  '[role="textbox"][contenteditable]:not([contenteditable="false"])',
  'textarea:not([disabled]):not([readonly])',
  '.t3-native-bottom-pill textarea:not([disabled]):not([readonly])',
  '.t3-native-bottom-pill input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]):not([disabled]):not([readonly])',
  '.t3-native-bottom-pill [contenteditable="true"]',
  '.t3-native-bottom-pill [contenteditable=""]',
  '.t3-native-bottom-pill [contenteditable="plaintext-only"]',
]);

export const ACTIVE_VOICE_DOM_SELECTORS = Object.freeze([
  '[data-speech-state="preparing"]',
  '[data-speech-state="recording"]',
  '[data-speech-state="transcribing"]',
  '[data-speech-state="post-processing"]',
  '[data-speech-recording="true"]',
  'button[aria-pressed="true"][aria-label*="voice" i]',
  'button[aria-pressed="true"][aria-label*="dictat" i]',
  'button[aria-pressed="true"][aria-label*="speech" i]',
  'button[aria-pressed="true"][aria-label*="mic" i]',
  'button[aria-pressed="true"][aria-label*="record" i]',
]);

const COMPOSER_SCOPE_SELECTOR =
  '[data-testid*="composer"], [data-workspace-area="composer"], [data-lexical-editor="true"]';

const CHAT_COMPOSER_DRAFT_SELECTOR =
  '[data-chat-composer-stack="true"], [data-chat-composer-form="true"], [data-chat-composer-main-surface], [data-testid*="composer"], [data-workspace-area="composer"], [data-lexical-editor="true"], [data-t3-split-chat], .t3-native-bottom-pill';

const NON_COMPOSER_INPUT_SELECTOR =
  '[data-slot="sidebar"], [data-app-sidebar], [data-sidebar], [role="search"], [data-t3-search-input]';

const NON_TEXT_INPUT_TYPES = new Set([
  "hidden",
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "file",
  "image",
  "range",
  "color",
]);

function isElementHiddenOrInert(element) {
  if (!element) return true;
  if (element.hidden || element.inert) return true;
  if (typeof element.getAttribute === "function") {
    if (element.getAttribute("aria-hidden") === "true") return true;
    if (element.getAttribute("data-split-hidden") !== null) return true;
  }
  if (typeof element.closest === "function" && element.closest("[hidden], [inert], [data-split-hidden]")) {
    return true;
  }
  return false;
}

function isIgnoredInputElement(element) {
  if (!element) return true;
  if (element.disabled || element.readOnly) return true;
  const className = typeof element.className === "string" ? element.className : "";
  // xterm.js uses a hidden helper textarea for terminal keyboard input.
  if (className.includes("xterm-helper-textarea")) return true;
  const tag = String(element.tagName ?? "").toUpperCase();
  if (tag === "INPUT") {
    const rawType = typeof element.type === "string" && element.type
      ? element.type
      : typeof element.getAttribute === "function"
        ? element.getAttribute("type") ?? "text"
        : "text";
    if (NON_TEXT_INPUT_TYPES.has(String(rawType).toLowerCase())) return true;
  }
  if (typeof element.getAttribute === "function") {
    if (element.getAttribute("aria-disabled") === "true") return true;
    if (element.getAttribute("contenteditable") === "false") return true;
    // Ignore Appearance font/prompt/theme preview editors (e.g. aria-label="Prompt font preview")
    // so untouched sample text never activates draft protection. Check only the element's own
    // aria-label so threads titled "Preview ..." keep their genuine chat composer protected.
    const ariaLabel = element.getAttribute("aria-label") ?? "";
    if (/\b(?:font|prompt|theme)\s+preview\b/i.test(ariaLabel)) return true;
    // Ignore non-composer search/filter inputs unless inside a composer container.
    const role = element.getAttribute("role");
    if (role === "searchbox") return true;
  }
  return false;
}

function normalizeEditorText(raw) {
  if (typeof raw !== "string") return "";
  // Lexical and contenteditable editors often keep zero-width spaces or lone
  // newlines as empty placeholders.
  return raw.replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
}

export function readEditorText(element) {
  if (!element) return "";
  const tag = String(element.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "INPUT") {
    return normalizeEditorText(typeof element.value === "string" ? element.value : "");
  }
  const text = typeof element.textContent === "string"
    ? element.textContent
    : typeof element.innerText === "string"
      ? element.innerText
      : "";
  return normalizeEditorText(text);
}

export function isComposerElement(element) {
  if (!element || isIgnoredInputElement(element)) return false;
  const tag = String(element.tagName ?? "").toUpperCase();
  const contentEditableAttr = typeof element.getAttribute === "function" ? element.getAttribute("contenteditable") : null;
  const hasEditableContentAttr =
    contentEditableAttr === "true" ||
    contentEditableAttr === "" ||
    contentEditableAttr === "plaintext-only";
  const isEditable =
    tag === "TEXTAREA" ||
    tag === "INPUT" ||
    element.isContentEditable === true ||
    (typeof element.getAttribute === "function" &&
      (hasEditableContentAttr ||
        element.getAttribute("role") === "textbox" ||
        element.getAttribute("data-lexical-editor") === "true"));
  if (!isEditable) return false;
  if (typeof element.closest === "function" && element.closest(COMPOSER_SCOPE_SELECTOR)) {
    return true;
  }
  return (
    tag === "TEXTAREA" ||
    tag === "INPUT" ||
    element.isContentEditable === true ||
    hasEditableContentAttr ||
    element.getAttribute?.("role") === "textbox" ||
    element.getAttribute?.("data-lexical-editor") === "true"
  );
}

export function collectComposerEditors(documentImpl = globalThis.document ?? null) {
  if (!documentImpl || typeof documentImpl.querySelectorAll !== "function") return [];
  const seen = new Set();
  const editors = [];
  let matches = null;
  let combinedOk = false;
  try {
    matches = documentImpl.querySelectorAll(COMPOSER_EDITOR_SELECTORS.join(", "));
    combinedOk = Boolean(matches);
  } catch {
    combinedOk = false;
  }
  if (combinedOk) {
    for (const el of matches) {
      if (!el || seen.has(el)) continue;
      if (isIgnoredInputElement(el) || isElementHiddenOrInert(el)) continue;
      seen.add(el);
      editors.push(el);
    }
    return editors;
  }
  for (const selector of COMPOSER_EDITOR_SELECTORS) {
    try {
      matches = documentImpl.querySelectorAll(selector);
    } catch {
      continue;
    }
    if (!matches) continue;
    for (const el of matches) {
      if (!el || seen.has(el)) continue;
      if (isIgnoredInputElement(el) || isElementHiddenOrInert(el)) continue;
      seen.add(el);
      editors.push(el);
    }
  }
  return editors;
}

export function isChatComposerElement(element) {
  if (!element || isIgnoredInputElement(element)) return false;
  if (
    typeof element.closest === "function" &&
    element.closest(NON_COMPOSER_INPUT_SELECTOR)
  ) {
    return false;
  }
  if (typeof element.closest === "function" && element.closest(CHAT_COMPOSER_DRAFT_SELECTOR)) {
    return true;
  }
  if (typeof element.getAttribute === "function") {
    if (element.getAttribute("data-lexical-editor") === "true") return true;
    const testId = element.getAttribute("data-testid") ?? "";
    if (/composer/i.test(testId)) return true;
  }
  return false;
}

export function hasUnsentChatComposerText(documentImpl = globalThis.document ?? null) {
  for (const editor of collectComposerEditors(documentImpl)) {
    if (isChatComposerElement(editor) && readEditorText(editor).length > 0) return true;
  }
  return false;
}

export function hasUnsentComposerText(documentImpl = globalThis.document ?? null) {
  for (const editor of collectComposerEditors(documentImpl)) {
    if (readEditorText(editor).length > 0) return true;
  }
  return false;
}

export function hasActiveVoiceDomIndicator(documentImpl = globalThis.document ?? null) {
  if (!documentImpl) return false;
  if (typeof documentImpl.querySelectorAll === "function") {
    try {
      const matches = documentImpl.querySelectorAll(ACTIVE_VOICE_DOM_SELECTORS.join(", "));
      if (matches) {
        for (const match of matches) {
          if (match && !isElementHiddenOrInert(match)) return true;
        }
        return false;
      }
    } catch {
      // Fall back to per-selector queries for limited DOM shims.
    }
  }
  for (const selector of ACTIVE_VOICE_DOM_SELECTORS) {
    try {
      if (typeof documentImpl.querySelectorAll === "function") {
        const matches = documentImpl.querySelectorAll(selector);
        if (matches) {
          for (const match of matches) {
            if (match && !isElementHiddenOrInert(match)) return true;
          }
        }
      } else if (typeof documentImpl.querySelector === "function") {
        const match = documentImpl.querySelector(selector);
        if (match && !isElementHiddenOrInert(match)) return true;
      }
    } catch {
      continue;
    }
  }
  return false;
}

function getElementRect(element) {
  if (!element || typeof element.getBoundingClientRect !== "function") return null;
  try {
    const rect = element.getBoundingClientRect();
    if (!rect) return null;
    const width = Number(rect.width);
    const height = Number(rect.height);
    const left = Number(rect.left);
    const top = Number(rect.top);
    const right = Number.isFinite(Number(rect.right)) ? Number(rect.right) : left + width;
    const bottom = Number.isFinite(Number(rect.bottom)) ? Number(rect.bottom) : top + height;
    if (![width, height, left, top, right, bottom].every(Number.isFinite)) return null;
    return { width, height, left, top, right, bottom };
  } catch {
    return null;
  }
}

function isElementVisuallyHidden(element, windowImpl = globalThis.window ?? null) {
  if (!element || isElementHiddenOrInert(element)) return true;
  if (typeof windowImpl?.getComputedStyle === "function") {
    try {
      const style = windowImpl.getComputedStyle(element);
      if (style) {
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
          return true;
        }
      }
    } catch {
      // Ignore computed style errors on detached or fake nodes.
    }
  }
  return false;
}

function isSidebarCollapsed(sidebarEl) {
  if (!sidebarEl) return true;
  if (typeof sidebarEl.getAttribute === "function") {
    if (sidebarEl.getAttribute("data-state") === "collapsed") return true;
  }
  const slotHost = typeof sidebarEl.closest === "function" ? sidebarEl.closest('[data-slot="sidebar"]') : null;
  if (slotHost && slotHost !== sidebarEl && typeof slotHost.getAttribute === "function") {
    if (slotHost.getAttribute("data-state") === "collapsed") return true;
  }
  return false;
}

function querySelectorAllSafe(documentImpl, selector) {
  if (!documentImpl) return [];
  try {
    if (typeof documentImpl.querySelectorAll === "function") {
      const matches = documentImpl.querySelectorAll(selector);
      return matches ? Array.from(matches) : [];
    }
    if (typeof documentImpl.querySelector === "function") {
      const single = documentImpl.querySelector(selector);
      return single ? [single] : [];
    }
  } catch {
    return [];
  }
  return [];
}

function rectsIntersect(a, b) {
  if (!a || !b) return false;
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function collectFloatingObstacles(documentImpl = globalThis.document ?? null, windowImpl = globalThis.window ?? null) {
  const seen = new Set();
  const obstacles = [];
  for (const selector of FLOATING_OBSTACLE_SELECTORS) {
    for (const el of querySelectorAllSafe(documentImpl, selector)) {
      if (!el || seen.has(el)) continue;
      if (isElementVisuallyHidden(el, windowImpl)) continue;
      const rect = getElementRect(el);
      if (!rect || rect.width <= 0 || rect.height <= 0) continue;
      seen.add(el);
      obstacles.push({ el, rect });
    }
  }
  return obstacles;
}

function resolveSidebarAnchor(candidate, viewportWidth, viewportHeight, windowImpl, { mobile = false } = {}) {
  if (!candidate) return null;
  if (isSidebarCollapsed(candidate) || isElementVisuallyHidden(candidate, windowImpl)) return null;
  const containerEl =
    typeof candidate.querySelector === "function"
      ? candidate.querySelector(SIDEBAR_CONTAINER_SELECTOR) ?? candidate
      : candidate;
  if (containerEl !== candidate && isElementVisuallyHidden(containerEl, windowImpl)) return null;
  const rect = getElementRect(containerEl) ?? getElementRect(candidate);
  if (!rect) return null;
  if (rect.width < SIDEBAR_MIN_WIDTH_PX || rect.height < SIDEBAR_MIN_HEIGHT_PX) return null;
  if (rect.right <= 0) return null;
  if (viewportWidth > 0) {
    if (rect.left >= viewportWidth) return null;
    if (rect.left > Math.max(80, viewportWidth * 0.25)) return null;
  }
  if (viewportHeight > 0 && rect.bottom <= 0) return null;

  const footerEl =
    typeof candidate.querySelector === "function"
      ? candidate.querySelector(SIDEBAR_FOOTER_SELECTOR)
      : null;
  const footerVisible = footerEl && !isElementVisuallyHidden(footerEl, windowImpl);
  const footerRect = footerVisible ? getElementRect(footerEl) : null;
  const hasUsableFooter = Boolean(
    footerRect &&
      footerRect.height > 0 &&
      (viewportHeight === 0 || (footerRect.top < viewportHeight && footerRect.bottom > 0)),
  );

  const left = Math.max(SIDEBAR_ANCHOR_INSET_PX, Math.round(rect.left + SIDEBAR_ANCHOR_INSET_PX));
  const availableWidth =
    viewportWidth > 0
      ? Math.max(120, viewportWidth - left - FLOATING_EDGE_INSET_PX)
      : Math.round(rect.width - SIDEBAR_ANCHOR_INSET_PX * 2);
  const width = Math.max(
    120,
    Math.min(Math.round(rect.width - SIDEBAR_ANCHOR_INSET_PX * 2), availableWidth),
  );
  const anchorEdgeY = hasUsableFooter ? footerRect.top : rect.bottom;
  const rawBottom =
    viewportHeight > 0
      ? Math.round(viewportHeight - anchorEdgeY + SIDEBAR_ANCHOR_INSET_PX)
      : SIDEBAR_ANCHOR_INSET_PX;
  const bottom =
    viewportHeight > 0
      ? Math.min(Math.max(FLOATING_EDGE_INSET_PX, rawBottom), Math.max(FLOATING_EDGE_INSET_PX, viewportHeight - 100))
      : Math.max(FLOATING_EDGE_INSET_PX, rawBottom);

  return {
    docked: true,
    mobile,
    left,
    bottom,
    width,
    sidebarEl: candidate,
    containerEl,
    footerEl: hasUsableFooter ? footerEl : null,
  };
}

export function findLeftSidebarAnchor(
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
) {
  if (!documentImpl) return null;
  const rawWidth = Number(windowImpl?.innerWidth ?? documentImpl?.documentElement?.clientWidth ?? 0);
  const rawHeight = Number(windowImpl?.innerHeight ?? documentImpl?.documentElement?.clientHeight ?? 0);
  const viewportWidth = Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : 0;
  const viewportHeight = Number.isFinite(rawHeight) && rawHeight > 0 ? rawHeight : 0;

  // Check for an open mobile sidebar sheet first (even at <= 768px) so the popup
  // docks cleanly above the sheet footer instead of covering its buttons.
  for (const candidate of querySelectorAllSafe(documentImpl, MOBILE_SIDEBAR_SHEET_SELECTOR)) {
    const anchor = resolveSidebarAnchor(candidate, viewportWidth, viewportHeight, windowImpl, { mobile: true });
    if (anchor) return anchor;
  }

  if (viewportWidth > 0 && viewportWidth <= MOBILE_FALLBACK_BREAKPOINT_PX) {
    return null;
  }

  for (const selector of SIDEBAR_SELECTOR_CANDIDATES) {
    for (const candidate of querySelectorAllSafe(documentImpl, selector)) {
      const anchor = resolveSidebarAnchor(candidate, viewportWidth, viewportHeight, windowImpl, { mobile: false });
      if (anchor) return anchor;
    }
  }
  return null;
}

export function computeFloatingPlacement(
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
  bannerEl = null,
) {
  const rawWidth = Number(windowImpl?.innerWidth ?? documentImpl?.documentElement?.clientWidth ?? 0);
  const rawHeight = Number(windowImpl?.innerHeight ?? documentImpl?.documentElement?.clientHeight ?? 0);
  const viewportWidth = Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : 0;
  const viewportHeight = Number.isFinite(rawHeight) && rawHeight > 0 ? rawHeight : 0;
  const obstacles = collectFloatingObstacles(documentImpl, windowImpl);

  if (obstacles.length === 0 || viewportHeight <= 0) {
    return { placement: "floating", obstacles };
  }

  const currentRect = getElementRect(bannerEl);
  const fallbackWidth =
    viewportWidth > 0
      ? Math.max(
          0,
          viewportWidth <= 480
            ? viewportWidth - FLOATING_EDGE_INSET_PX * 2
            : Math.min(viewportWidth <= MOBILE_FALLBACK_BREAKPOINT_PX ? 320 : FLOATING_BANNER_EST_WIDTH_PX, viewportWidth - FLOATING_EDGE_INSET_PX * 2),
        )
      : FLOATING_BANNER_EST_WIDTH_PX;
  const width = currentRect && currentRect.width > 0 ? currentRect.width : fallbackWidth;
  const height = currentRect && currentRect.height > 0 ? currentRect.height : FLOATING_BANNER_EST_HEIGHT_PX;
  const bottom = viewportHeight - FLOATING_EDGE_INSET_PX;
  const candidates = [
    {
      placement: "floating",
      rect: {
        left: FLOATING_EDGE_INSET_PX,
        right: FLOATING_EDGE_INSET_PX + width,
        top: bottom - height,
        bottom,
        width,
        height,
      },
    },
    {
      placement: "floating-top",
      rect: {
        left: FLOATING_EDGE_INSET_PX,
        right: FLOATING_EDGE_INSET_PX + width,
        top: FLOATING_TOP_OFFSET_PX,
        bottom: FLOATING_TOP_OFFSET_PX + height,
        width,
        height,
      },
    },
  ];
  if (viewportWidth > 0) {
    candidates.push({
      placement: "floating-top-right",
      rect: {
        left: viewportWidth - FLOATING_EDGE_INSET_PX - width,
        right: viewportWidth - FLOATING_EDGE_INSET_PX,
        top: FLOATING_TOP_RIGHT_OFFSET_PX,
        bottom: FLOATING_TOP_RIGHT_OFFSET_PX + height,
        width,
        height,
      },
    });
  }

  for (const candidate of candidates) {
    if (!obstacles.some(({ rect }) => rectsIntersect(candidate.rect, rect))) {
      return { placement: candidate.placement, obstacles };
    }
  }
  return { placement: "yielded", obstacles };
}

function createSvgElement(documentImpl, tag, attrs = {}) {
  if (typeof documentImpl?.createElementNS !== "function") return null;
  const el = documentImpl.createElementNS(SVG_NS, tag);
  if (!el) return null;
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute?.(key, String(value));
  }
  return el;
}

export function createInfinityLogoElement(documentImpl = globalThis.document ?? null) {
  if (!documentImpl?.createElement) return null;
  const wrapper = documentImpl.createElement("div");
  wrapper.className = "t3-reload-guard-logo";
  wrapper.setAttribute?.("aria-hidden", "true");

  const svg = createSvgElement(documentImpl, "svg", {
    viewBox: "0 0 32 32",
    width: "28",
    height: "28",
    fill: "none",
    class: "t3-reload-guard-logo-svg",
  });
  if (!svg || !wrapper.appendChild) return wrapper;

  const defs = createSvgElement(documentImpl, "defs");
  const bgGrad = createSvgElement(documentImpl, "linearGradient", {
    id: "t3-rg-bg-grad",
    x1: "0",
    y1: "0",
    x2: "32",
    y2: "32",
    gradientUnits: "userSpaceOnUse",
  });
  if (bgGrad) {
    const s1 = createSvgElement(documentImpl, "stop", { offset: "0%", "stop-color": "#312e81" });
    const s2 = createSvgElement(documentImpl, "stop", { offset: "55%", "stop-color": "#1e1b4b" });
    const s3 = createSvgElement(documentImpl, "stop", { offset: "100%", "stop-color": "#0f172a" });
    if (s1) bgGrad.appendChild(s1);
    if (s2) bgGrad.appendChild(s2);
    if (s3) bgGrad.appendChild(s3);
    defs?.appendChild(bgGrad);
  }

  const infGrad = createSvgElement(documentImpl, "linearGradient", {
    id: "t3-rg-inf-grad",
    x1: "4.5",
    y1: "12",
    x2: "27.5",
    y2: "22",
    gradientUnits: "userSpaceOnUse",
  });
  if (infGrad) {
    const i1 = createSvgElement(documentImpl, "stop", { offset: "0%", "stop-color": "#fde68a" });
    const i2 = createSvgElement(documentImpl, "stop", { offset: "38%", "stop-color": "#f59e0b" });
    const i3 = createSvgElement(documentImpl, "stop", { offset: "72%", "stop-color": "#d97706" });
    const i4 = createSvgElement(documentImpl, "stop", { offset: "100%", "stop-color": "#fef08a" });
    if (i1) infGrad.appendChild(i1);
    if (i2) infGrad.appendChild(i2);
    if (i3) infGrad.appendChild(i3);
    if (i4) infGrad.appendChild(i4);
    defs?.appendChild(infGrad);
  }

  const metalGrad = createSvgElement(documentImpl, "linearGradient", {
    id: "t3-rg-metal-grad",
    x1: "8",
    y1: "7",
    x2: "24",
    y2: "22",
    gradientUnits: "userSpaceOnUse",
  });
  if (metalGrad) {
    const m1 = createSvgElement(documentImpl, "stop", { offset: "0%", "stop-color": "#e2e8f0", "stop-opacity": "0.52" });
    const m2 = createSvgElement(documentImpl, "stop", { offset: "55%", "stop-color": "#c4b5fd", "stop-opacity": "0.34" });
    const m3 = createSvgElement(documentImpl, "stop", { offset: "100%", "stop-color": "#94a3b8", "stop-opacity": "0.28" });
    if (m1) metalGrad.appendChild(m1);
    if (m2) metalGrad.appendChild(m2);
    if (m3) metalGrad.appendChild(m3);
    defs?.appendChild(metalGrad);
  }

  if (defs) svg.appendChild(defs);

  const badge = createSvgElement(documentImpl, "rect", {
    x: "1",
    y: "1",
    width: "30",
    height: "30",
    rx: "8",
    fill: "url(#t3-rg-bg-grad)",
    stroke: "rgba(245, 158, 11, 0.42)",
    "stroke-width": "1",
  });
  if (badge) svg.appendChild(badge);

  // Subtle brushed-silver T3 emblem backdrop matching favicon.png.
  const tBar = createSvgElement(documentImpl, "path", {
    d: "M7.6 8.4h7.8M11.5 8.4v14.4",
    stroke: "url(#t3-rg-metal-grad)",
    "stroke-width": "2.2",
    "stroke-linecap": "round",
  });
  if (tBar) svg.appendChild(tBar);

  const threeArc = createSvgElement(documentImpl, "path", {
    d: "M18.2 8.6h4.6c1.3 0 2.1.85 2.1 1.95 0 .95-.75 1.7-1.85 1.95 1.2.2 2.05 1.05 2.05 2.25 0 1.4-1.05 2.4-2.55 2.4h-2.8",
    stroke: "url(#t3-rg-metal-grad)",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  if (threeArc) svg.appendChild(threeArc);

  const infinityPathD =
    "M9.2 21.1c-2.25 0-3.7-1.6-3.7-3.6s1.45-3.6 3.7-3.6c2.65 0 4.45 2.2 6.8 3.6 2.35 1.4 4.15 3.6 6.8 3.6 2.25 0 3.7-1.6 3.7-3.6s-1.45-3.6-3.7-3.6c-2.65 0-4.45 2.2-6.8 3.6-2.35 1.4-4.15 3.6-6.8 3.6Z";

  const infShadow = createSvgElement(documentImpl, "path", {
    d: infinityPathD,
    stroke: "rgba(15, 23, 42, 0.72)",
    "stroke-width": "4.2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  if (infShadow) svg.appendChild(infShadow);

  const infBase = createSvgElement(documentImpl, "path", {
    d: infinityPathD,
    stroke: "url(#t3-rg-inf-grad)",
    "stroke-width": "2.6",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  if (infBase) svg.appendChild(infBase);

  const infShimmer = createSvgElement(documentImpl, "path", {
    d: infinityPathD,
    stroke: "#fffbeb",
    "stroke-width": "1.2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    class: "t3-reload-guard-infinity-shimmer",
  });
  if (infShimmer) svg.appendChild(infShimmer);

  wrapper.appendChild(svg);
  return wrapper;
}

export function createReloadGuard({
  windowImpl = globalThis.window ?? null,
  documentImpl = globalThis.document ?? null,
  isVoiceActive = defaultIsVoiceActive,
  now = () => Date.now(),
  setTimeoutImpl,
  clearTimeoutImpl = globalThis.clearTimeout?.bind(globalThis),
  setIntervalImpl = globalThis.setInterval?.bind(globalThis),
  clearIntervalImpl = globalThis.clearInterval?.bind(globalThis),
  typingGraceMs = DEFAULT_TYPING_GRACE_MS,
  idleReloadDelayMs = DEFAULT_IDLE_RELOAD_DELAY_MS,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  versionUrl = VERSION_PATH,
  versionPollIntervalMs = DEFAULT_VERSION_POLL_INTERVAL_MS,
  versionFetchTimeoutMs = DEFAULT_VERSION_FETCH_TIMEOUT_MS,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  enableVersionCheck = false,
  initialVersion = undefined,
  isDesktop = undefined,
  bypassBeforeUnloadWindowMs = DEFAULT_BYPASS_BEFORE_UNLOAD_MS,
  executeReloadBypassMs = DEFAULT_EXECUTE_RELOAD_BYPASS_MS,
} = {}) {
  const hasCustomSetTimeout = typeof setTimeoutImpl === "function";
  const resolvedSetTimeout = hasCustomSetTimeout
    ? setTimeoutImpl
    : globalThis.setTimeout?.bind(globalThis);
  const isRunningInDesktop =
    typeof isDesktop === "function"
      ? () => Boolean(isDesktop())
      : typeof isDesktop === "boolean"
        ? () => isDesktop
        : () => isDesktopApp(windowImpl);
  let installed = false;
  let lastTypingAt = -Infinity;
  let pendingReload = null; // { run, reason, autoReload, version, dismissed }
  let baselineVersion =
    initialVersion === undefined
      ? readEmbeddedBuildVersion(documentImpl)
      : typeof initialVersion === "string" && initialVersion.trim()
        ? initialVersion.trim()
        : null;
  let dismissedVersion = null;
  let dismissedPendingDesktopVersion = false;
  let dismissedReasons = new Set();
  let dismissListeners = new Set();
  let pendingDeferredErrors = new Set();
  const rollbackClearedErrors = new WeakSet();
  let versionCheckInFlight = null;
  let lastVersionCheckAt = -Infinity;
  let idleTimer = null;
  let pollTimer = null;
  let versionTimer = null;
  let bypassTimer = null;
  let bannerEl = null;
  let bypassBeforeUnloadUntil = -Infinity;
  let cleanups = [];
  let positionCleanups = [];
  let resizeObserver = null;
  let mutationObserver = null;
  let observedTargets = new Set();
  let positionRafId = null;
  let positionTimerId = null;

  function isVoiceCurrentlyActive() {
    let tracked = false;
    try {
      tracked = Boolean(isVoiceActive());
    } catch {
      tracked = false;
    }
    return tracked || hasActiveVoiceDomIndicator(documentImpl);
  }

  function isComposerFocusedAndRecentlyTyped() {
    if (now() - lastTypingAt > typingGraceMs) return false;
    const active = documentImpl?.activeElement ?? null;
    if (!active || isIgnoredInputElement(active) || isElementHiddenOrInert(active)) return false;
    return isComposerElement(active) || Boolean(active.closest?.(COMPOSER_SCOPE_SELECTOR));
  }

  function getBlockReason() {
    if (isVoiceCurrentlyActive()) return "voice";
    if (hasUnsentComposerText(documentImpl)) return "draft";
    if (isComposerFocusedAndRecentlyTyped()) return "typing";
    return null;
  }

  function shouldBlockReload() {
    return getBlockReason() !== null;
  }

  function clearIdleTimer() {
    if (idleTimer !== null && typeof clearTimeoutImpl === "function") {
      clearTimeoutImpl(idleTimer);
    }
    idleTimer = null;
  }

  function stopPolling() {
    if (pollTimer !== null && typeof clearIntervalImpl === "function") {
      clearIntervalImpl(pollTimer);
    }
    pollTimer = null;
  }

  function stopVersionPolling() {
    if (versionTimer !== null && typeof clearIntervalImpl === "function") {
      clearIntervalImpl(versionTimer);
    }
    versionTimer = null;
  }

  function clearBypassTimer() {
    if (bypassTimer !== null && typeof clearTimeoutImpl === "function") {
      clearTimeoutImpl(bypassTimer);
    }
    bypassTimer = null;
  }

  function grantBeforeUnloadBypass(durationMs = bypassBeforeUnloadWindowMs) {
    bypassBeforeUnloadUntil = now() + durationMs;
    clearBypassTimer();
    if (typeof resolvedSetTimeout === "function") {
      bypassTimer = resolvedSetTimeout(() => {
        bypassTimer = null;
        if (now() >= bypassBeforeUnloadUntil) {
          bypassBeforeUnloadUntil = -Infinity;
        }
      }, durationMs);
      bypassTimer?.unref?.();
    }
  }

  function revokeBeforeUnloadBypass() {
    clearBypassTimer();
    bypassBeforeUnloadUntil = -Infinity;
  }

  function isBeforeUnloadBypassed() {
    return now() < bypassBeforeUnloadUntil;
  }

  function isEditableMutationTarget(node) {
    if (!node) return false;
    const el = node.nodeType === 1 ? node : node.parentElement ?? null;
    if (!el) return false;
    const tag = String(el.tagName ?? "").toUpperCase();
    if (tag === "TEXTAREA" || tag === "INPUT") return true;
    if (el.isContentEditable === true) return true;
    return Boolean(el.closest?.('textarea, input, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'));
  }

  function setBannerStyleProp(el, prop, value) {
    if (!el?.style) return;
    if (typeof el.style.setProperty === "function") {
      if (value === null || value === "") {
        const cur = typeof el.style.getPropertyValue === "function" ? el.style.getPropertyValue(prop) : undefined;
        if (cur === "") return;
        if (typeof el.style.removeProperty === "function") {
          el.style.removeProperty(prop);
        } else {
          el.style.setProperty(prop, "");
        }
      } else {
        const nextVal = String(value);
        const cur = typeof el.style.getPropertyValue === "function" ? el.style.getPropertyValue(prop) : undefined;
        if (cur === nextVal) return;
        el.style.setProperty(prop, nextVal);
      }
      return;
    }
    const camel = prop.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    if (value === null || value === "") {
      if (!(camel in el.style)) return;
      delete el.style[camel];
    } else {
      const nextVal = String(value);
      if (el.style[camel] === nextVal) return;
      el.style[camel] = nextVal;
    }
  }

  function syncObservedSidebarTargets(anchor, obstacles = []) {
    if (!resizeObserver) return;
    const nextTargets = new Set();
    if (anchor?.sidebarEl) nextTargets.add(anchor.sidebarEl);
    if (anchor?.containerEl) nextTargets.add(anchor.containerEl);
    if (anchor?.footerEl) nextTargets.add(anchor.footerEl);
    if (bannerEl) nextTargets.add(bannerEl);
    if (documentImpl?.body) nextTargets.add(documentImpl.body);
    for (const item of obstacles) {
      if (item?.el) nextTargets.add(item.el);
    }
    for (const prev of observedTargets) {
      if (!nextTargets.has(prev)) {
        try {
          resizeObserver.unobserve?.(prev);
        } catch {
          // Ignore unobserve errors on detached nodes.
        }
      }
    }
    for (const next of nextTargets) {
      if (!observedTargets.has(next)) {
        try {
          resizeObserver.observe?.(next);
        } catch {
          // Ignore observe errors on unsupported targets.
        }
      }
    }
    observedTargets = nextTargets;
  }

  function updateBannerPosition() {
    if (!bannerEl) return null;
    const anchor = findLeftSidebarAnchor(documentImpl, windowImpl);
    if (anchor?.docked) {
      syncObservedSidebarTargets(anchor, []);
      if (bannerEl.getAttribute?.("data-placement") !== "sidebar") {
        bannerEl.setAttribute?.("data-placement", "sidebar");
      }
      if (bannerEl.getAttribute?.("aria-hidden") !== null) {
        bannerEl.removeAttribute?.("aria-hidden");
      }
      setBannerStyleProp(bannerEl, "visibility", "");
      setBannerStyleProp(bannerEl, "pointer-events", "");
      setBannerStyleProp(bannerEl, "opacity", "");
      setBannerStyleProp(bannerEl, "left", `${anchor.left}px`);
      setBannerStyleProp(bannerEl, "bottom", `${anchor.bottom}px`);
      setBannerStyleProp(bannerEl, "width", `${anchor.width}px`);
      setBannerStyleProp(bannerEl, "right", "auto");
      setBannerStyleProp(bannerEl, "top", "auto");
      setBannerStyleProp(bannerEl, "max-width", `calc(100vw - ${FLOATING_EDGE_INSET_PX * 2}px)`);
      return anchor;
    }

    const { placement, obstacles } = computeFloatingPlacement(documentImpl, windowImpl, bannerEl);
    syncObservedSidebarTargets(null, obstacles);
    if (bannerEl.getAttribute?.("data-placement") !== placement) {
      bannerEl.setAttribute?.("data-placement", placement);
    }
    if (placement === "yielded") {
      if (bannerEl.getAttribute?.("aria-hidden") !== "true") {
        bannerEl.setAttribute?.("aria-hidden", "true");
      }
      setBannerStyleProp(bannerEl, "visibility", "hidden");
      setBannerStyleProp(bannerEl, "pointer-events", "none");
      setBannerStyleProp(bannerEl, "opacity", "0");
    } else {
      if (bannerEl.getAttribute?.("aria-hidden") !== null) {
        bannerEl.removeAttribute?.("aria-hidden");
      }
      setBannerStyleProp(bannerEl, "visibility", "");
      setBannerStyleProp(bannerEl, "pointer-events", "");
      setBannerStyleProp(bannerEl, "opacity", "");
    }
    if (placement === "floating-top") {
      setBannerStyleProp(bannerEl, "top", `${FLOATING_TOP_OFFSET_PX}px`);
      setBannerStyleProp(bannerEl, "bottom", "auto");
      setBannerStyleProp(bannerEl, "left", `${FLOATING_EDGE_INSET_PX}px`);
      setBannerStyleProp(bannerEl, "right", "auto");
      setBannerStyleProp(bannerEl, "width", "");
      setBannerStyleProp(bannerEl, "max-width", `calc(100vw - ${FLOATING_EDGE_INSET_PX * 2}px)`);
    } else if (placement === "floating-top-right") {
      setBannerStyleProp(bannerEl, "top", `${FLOATING_TOP_RIGHT_OFFSET_PX}px`);
      setBannerStyleProp(bannerEl, "bottom", "auto");
      setBannerStyleProp(bannerEl, "left", "auto");
      setBannerStyleProp(bannerEl, "right", `${FLOATING_EDGE_INSET_PX}px`);
      setBannerStyleProp(bannerEl, "width", "");
      setBannerStyleProp(bannerEl, "max-width", `calc(100vw - ${FLOATING_EDGE_INSET_PX * 2}px)`);
    } else {
      setBannerStyleProp(bannerEl, "left", "");
      setBannerStyleProp(bannerEl, "bottom", "");
      setBannerStyleProp(bannerEl, "width", "");
      setBannerStyleProp(bannerEl, "right", "");
      setBannerStyleProp(bannerEl, "top", "");
      setBannerStyleProp(bannerEl, "max-width", "");
    }
    return anchor;
  }

  function schedulePositionUpdate() {
    if (!bannerEl) return;
    if (typeof windowImpl?.requestAnimationFrame === "function") {
      if (positionRafId !== null) return;
      positionRafId = windowImpl.requestAnimationFrame(() => {
        positionRafId = null;
        updateBannerPosition();
      });
      return;
    }
    if (positionTimerId !== null || typeof resolvedSetTimeout !== "function") {
      if (positionTimerId === null) updateBannerPosition();
      return;
    }
    positionTimerId = resolvedSetTimeout(() => {
      positionTimerId = null;
      updateBannerPosition();
    }, 16);
    positionTimerId?.unref?.();
  }

  function stopPositionTracking() {
    if (positionRafId !== null) {
      try {
        windowImpl?.cancelAnimationFrame?.(positionRafId);
      } catch {
        // Ignore cancelAnimationFrame errors.
      }
      positionRafId = null;
    }
    if (positionTimerId !== null && typeof clearTimeoutImpl === "function") {
      clearTimeoutImpl(positionTimerId);
    }
    positionTimerId = null;
    if (resizeObserver) {
      try {
        resizeObserver.disconnect?.();
      } catch {
        // Ignore disconnect errors.
      }
      resizeObserver = null;
    }
    observedTargets.clear();
    if (mutationObserver) {
      try {
        mutationObserver.disconnect?.();
      } catch {
        // Ignore disconnect errors.
      }
      mutationObserver = null;
    }
    for (const cleanup of positionCleanups) {
      try {
        cleanup();
      } catch {
        // Ignore position cleanup errors.
      }
    }
    positionCleanups = [];
  }

  function startPositionTracking() {
    if (resizeObserver || mutationObserver || positionCleanups.length > 0) {
      updateBannerPosition();
      return;
    }
    const onResize = () => schedulePositionUpdate();
    if (windowImpl?.addEventListener) {
      windowImpl.addEventListener("resize", onResize, { passive: true });
      positionCleanups.push(() => {
        windowImpl.removeEventListener?.("resize", onResize, { passive: true });
      });
    }
    const ResizeObserverCtor = windowImpl?.ResizeObserver ?? globalThis.ResizeObserver;
    if (typeof ResizeObserverCtor === "function") {
      try {
        resizeObserver = new ResizeObserverCtor(() => {
          schedulePositionUpdate();
        });
      } catch {
        resizeObserver = null;
      }
    }
    const MutationObserverCtor = windowImpl?.MutationObserver ?? globalThis.MutationObserver;
    const rootTarget = documentImpl?.body ?? documentImpl?.documentElement ?? null;
    if (typeof MutationObserverCtor === "function" && rootTarget) {
      try {
        mutationObserver = new MutationObserverCtor((records) => {
          if (Array.isArray(records) && records.length > 0) {
            const hasRelevantMutation = records.some((record) => {
              if (record?.type === "attributes" && (record.attributeName === "style" || record.attributeName === "class")) {
                return false;
              }
              const target = record?.target ?? null;
              if (!target) return true;
              if (bannerEl && (target === bannerEl || bannerEl.contains?.(target))) return false;
              if (isEditableMutationTarget(target)) return false;
              const el = target.nodeType === 1 ? target : target.parentElement ?? null;
              if (el?.closest?.("[data-timeline-row-id]")) return false;
              if (el?.closest?.(".t3-composer-voice-dock, [data-t3-voice-status-docked]")) return false;
              if (el?.closest?.('[data-t3-transcript-rail], [data-t3-card-host], [data-slot="scroll-area-thumb"], [data-t3-runtime-status], [data-t3-runtime-resources], [role="progressbar"]')) return false;
              return true;
            });
            if (!hasRelevantMutation) return;
          }
          schedulePositionUpdate();
        });
        mutationObserver.observe(rootTarget, {
          attributes: true,
          attributeFilter: ["data-state", "data-collapsible", "hidden", "aria-hidden"],
          childList: true,
          subtree: true,
        });
      } catch {
        mutationObserver = null;
      }
    }
    updateBannerPosition();
  }

  function removeBanner() {
    stopPositionTracking();
    if (bannerEl) {
      try {
        bannerEl.remove?.();
      } catch {
        // Ignore removal errors on detached nodes.
      }
      bannerEl = null;
    }
  }

  function syncPendingFlag() {
    if (!windowImpl || typeof windowImpl !== "object") return;
    try {
      windowImpl.__t3ReloadGuardPending = Boolean(pendingReload && !pendingReload.dismissed);
    } catch {
      // Ignore read-only window shims.
    }
  }

  function hideBanner() {
    clearIdleTimer();
    stopPolling();
    if (pendingReload) {
      pendingReload.dismissed = true;
    }
    syncPendingFlag();
    removeBanner();
  }

  function formatBannerMessage(blockReason, reloadReason = pendingReload?.reason) {
    if (blockReason === "voice") {
      return BANNER_MESSAGE_VOICE_ACTIVE;
    }
    if (blockReason === "draft" || blockReason === "typing") {
      const hasChatDraft = hasUnsentChatComposerText(documentImpl);
      const active = documentImpl?.activeElement ?? null;
      const typingInChatComposer =
        blockReason === "typing" && active && isChatComposerElement(active);
      if (hasChatDraft || typingInChatComposer) {
        return BANNER_MESSAGE_CHAT_DRAFT;
      }
      return BANNER_MESSAGE_TYPING;
    }
    if (reloadReason === "new-version" || reloadReason === "desktop-reload-blocked") {
      return "A newer version is ready. Reload when convenient.";
    }
    return "Reload to load the latest version.";
  }

  function renderBanner() {
    if (!pendingReload || pendingReload.dismissed) {
      removeBanner();
      return;
    }
    const host = documentImpl?.body ?? documentImpl?.documentElement ?? null;
    if (!documentImpl?.createElement || !host?.appendChild) return;

    const message = formatBannerMessage(getBlockReason());
    if (!bannerEl) {
      const container = documentImpl.createElement("div");
      container.id = RELOAD_BANNER_ID;
      container.className = "t3-reload-guard-banner";
      container.setAttribute?.("role", "status");
      container.setAttribute?.("aria-live", "polite");

      const copyEl = documentImpl.createElement("div");
      copyEl.className = "t3-reload-guard-copy";

      const titleEl = documentImpl.createElement("span");
      titleEl.className = "t3-reload-guard-title";
      titleEl.textContent = "New version available";

      const textEl = documentImpl.createElement("span");
      textEl.className = "t3-reload-guard-message";
      textEl.textContent = message;

      copyEl.appendChild(titleEl);
      copyEl.appendChild(textEl);

      const actionsEl = documentImpl.createElement("div");
      actionsEl.className = "t3-reload-guard-actions";

      const reloadBtn = documentImpl.createElement("button");
      reloadBtn.type = "button";
      reloadBtn.className = "t3-reload-guard-btn t3-reload-guard-btn-primary";
      reloadBtn.textContent = "Reload";
      reloadBtn.addEventListener?.("click", () => {
        triggerPendingReloadNow();
      });

      const dismissBtn = documentImpl.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "t3-reload-guard-btn t3-reload-guard-btn-dismiss";
      dismissBtn.textContent = "\u00d7";
      dismissBtn.setAttribute?.("aria-label", "Dismiss");
      dismissBtn.setAttribute?.("title", "Dismiss");
      dismissBtn.addEventListener?.("click", () => {
        dismissPendingReload();
      });

      const logoEl = createInfinityLogoElement(documentImpl);

      actionsEl.appendChild(reloadBtn);
      actionsEl.appendChild(dismissBtn);
      container.appendChild(copyEl);
      container.appendChild(actionsEl);
      if (logoEl) container.appendChild(logoEl);
      host.appendChild(container);
      bannerEl = container;
      bannerEl._titleEl = titleEl;
      bannerEl._messageEl = textEl;
      bannerEl._logoEl = logoEl;
      startPositionTracking();
    } else {
      if (bannerEl._messageEl && bannerEl._messageEl.textContent !== message) {
        bannerEl._messageEl.textContent = message;
      }
      schedulePositionUpdate();
    }
  }

  function executeReload(run, { fallbackToLocationReload = false } = {}) {
    clearIdleTimer();
    stopPolling();
    pendingReload = null;
    syncPendingFlag();
    removeBanner();
    grantBeforeUnloadBypass(executeReloadBypassMs);
    try {
      const result = run();
      if (result === false) {
        if (fallbackToLocationReload && typeof windowImpl?.location?.reload === "function") {
          windowImpl.location.reload();
          return true;
        }
        revokeBeforeUnloadBypass();
      }
      return result;
    } catch {
      if (fallbackToLocationReload && typeof windowImpl?.location?.reload === "function") {
        try {
          windowImpl.location.reload();
          return true;
        } catch {
          // Fall through and restore guard.
        }
      }
      revokeBeforeUnloadBypass();
      return false;
    }
  }

  function triggerPendingReloadNow() {
    if (!pendingReload) return false;
    const { run } = pendingReload;
    return executeReload(run, { fallbackToLocationReload: true });
  }

  function onBannerDismiss(listener) {
    if (typeof listener !== "function") return () => {};
    dismissListeners.add(listener);
    return () => {
      dismissListeners.delete(listener);
    };
  }

  function notifyBannerDismiss(detail) {
    for (const listener of Array.from(dismissListeners)) {
      try {
        listener(detail);
      } catch {
        // Ignore dismiss listener errors.
      }
    }
    try {
      if (typeof windowImpl?.dispatchEvent === "function") {
        const EventCtor = windowImpl.CustomEvent ?? windowImpl.Event ?? globalThis.CustomEvent ?? globalThis.Event;
        if (typeof EventCtor === "function") {
          const ev = EventCtor === (windowImpl.CustomEvent ?? globalThis.CustomEvent)
            ? new EventCtor("t3-reload-guard:dismissed", { detail })
            : new EventCtor("t3-reload-guard:dismissed");
          if (ev && typeof ev === "object" && !("detail" in ev)) {
            ev.detail = detail;
          }
          windowImpl.dispatchEvent(ev);
        }
      }
    } catch {
      // Ignore event dispatch errors on minimal shims.
    }
  }

  function createDeferredErrorPromise(error, reason = "vite:preloadError") {
    if (reason && dismissedReasons.has(reason)) {
      const rejected = Promise.reject(error);
      // Mark handled so fire-and-forget callers (e.g. Vite CSS link error loops)
      // never emit unhandledrejection while awaiting callers still receive `error`.
      rejected.catch(() => {});
      return rejected;
    }
    const deferred = new Promise((resolve, reject) => {
      const importer = exhaustedImports.get(error);
      let inFlight;
      const entry = {
        error,
        reason,
        retry: importer && (() => {
          // Overlapping online/visibility checks share one fresh module load.
          inFlight ??= Promise.resolve().then(() => importer(nextRetrySuffix())).then(module => {
            if (!pendingDeferredErrors.delete(entry)) return;
            unsubscribe();
            resolve(module);
          }).finally(() => { inFlight = null; });
          return inFlight;
        }),
        settle(detail = null) {
          if (!pendingDeferredErrors.delete(entry)) return;
          unsubscribe();
          if (detail?.cleared && error && (typeof error === "object" || typeof error === "function")) {
            rollbackClearedErrors.add(error);
          }
          reject(error);
        },
      };
      const unsubscribe = onBannerDismiss((detail) => {
        entry.settle(detail);
      });
      pendingDeferredErrors.add(entry);
    });
    deferred.catch(() => {});
    return deferred;
  }

  function consumeRollbackClearedError(error) {
    if (!error || (typeof error !== "object" && typeof error !== "function")) return false;
    return rollbackClearedErrors.delete(error);
  }

  function rejectDeferredErrors(reason = null, targetError = undefined) {
    for (const entry of Array.from(pendingDeferredErrors)) {
      if (targetError !== undefined && entry.error !== targetError) continue;
      if (!reason || entry.reason === reason) {
        entry.settle();
      }
    }
  }

  function waitForBannerDismiss(reason = null) {
    if (reason && dismissedReasons.has(reason)) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const unsubscribe = onBannerDismiss(() => {
        unsubscribe();
        resolve();
      });
    });
  }

  function dismissPendingReload() {
    if (!pendingReload) return;
    const dismissedReason = pendingReload.reason ?? null;
    const dismissedVer = pendingReload.version ?? null;
    pendingReload.dismissed = true;
    if (pendingReload.version) {
      dismissedVersion = pendingReload.version;
      dismissedPendingDesktopVersion = false;
    } else if (pendingReload.reason === "desktop-reload-blocked") {
      dismissedPendingDesktopVersion = true;
    }
    if (pendingReload.reason) {
      dismissedReasons.add(pendingReload.reason);
      if (pendingReload.reason === "vite:preloadError") {
        dismissedReasons.add("tanstack-router-reload");
      } else if (pendingReload.reason === "tanstack-router-reload") {
        dismissedReasons.add("vite:preloadError");
      }
    }
    clearIdleTimer();
    stopPolling();
    syncPendingFlag();
    removeBanner();
    notifyBannerDismiss({ reason: dismissedReason, version: dismissedVer });
  }

  function scheduleIdleCheck() {
    if (!pendingReload || pendingReload.dismissed) return;
    // Never auto-reload: always keep the manual "New version available" banner visible
    // and wait for an explicit user click on Reload.
    clearIdleTimer();
    renderBanner();
  }

  function ensurePolling() {
    if (pollTimer !== null || typeof setIntervalImpl !== "function") return;
    pollTimer = setIntervalImpl(() => {
      if (!pendingReload || pendingReload.dismissed) {
        stopPolling();
        return;
      }
      scheduleIdleCheck();
    }, pollIntervalMs);
    pollTimer?.unref?.();
  }

  function requestReload(
    run = () => {
      windowImpl?.location?.reload?.();
      return true;
    },
    { reason = "bundle-update", autoReload: _ignoredAutoReload = false, version = null } = {},
  ) {
    const blockReason = getBlockReason();
    // mo-vavexl invariant: never execute automatic reloads, even if a caller passes autoReload: true.
    const shouldAutoReload = false;
    const normalizedVersion = typeof version === "string" && version.trim() ? version.trim() : null;
    const effectiveVersion = normalizedVersion ?? pendingReload?.version ?? null;
    if (
      STICKY_DISMISS_REASONS.has(reason) &&
      (dismissedReasons.has(reason) || (effectiveVersion !== null && effectiveVersion === dismissedVersion))
    ) {
      return {
        reloaded: false,
        deferred: true,
        blockReason,
        result: false,
        dismissed: true,
      };
    }
    if (normalizedVersion !== null && normalizedVersion !== dismissedVersion) {
      dismissedReasons.clear();
    }
    pendingReload = {
      run,
      reason,
      autoReload: shouldAutoReload,
      version: effectiveVersion,
      dismissed: false,
    };
    syncPendingFlag();
    clearIdleTimer();
    renderBanner();
    ensurePolling();
    return {
      reloaded: false,
      deferred: true,
      blockReason,
      result: false,
    };
  }

  async function checkForNewVersion({ force = false } = {}) {
    if (typeof fetchImpl !== "function" || !versionUrl) return { changed: false };
    const currentNow = now();
    if (!force && versionCheckInFlight) return { changed: false };
    if (!force && currentNow - lastVersionCheckAt < 5_000) return { changed: false };
    // A recovery check can overtake an offline request. Only the most recent
    // response can change the prompt, including after uninstall.
    const request = Symbol();
    versionCheckInFlight = request;
    lastVersionCheckAt = currentNow;
    let timeoutId = null;
    let signal;
    if (
      !hasCustomSetTimeout &&
      typeof AbortSignal !== "undefined" &&
      typeof AbortSignal.timeout === "function"
    ) {
      signal = AbortSignal.timeout(versionFetchTimeoutMs);
    } else if (typeof AbortController !== "undefined" && typeof resolvedSetTimeout === "function") {
      const controller = new AbortController();
      signal = controller.signal;
      timeoutId = resolvedSetTimeout(() => {
        controller.abort();
      }, versionFetchTimeoutMs);
    }
    try {
      const response = await fetchImpl(versionUrl, signal ? { cache: "no-store", signal } : { cache: "no-store" });
      if (!response?.ok) return { changed: false };
      const payload = await response.json();
      if (versionCheckInFlight !== request) return { changed: false };
      const version = typeof payload?.version === "string" ? payload.version.trim() : "";
      if (!version) return { changed: false };
      if (baselineVersion === null) {
        baselineVersion = version;
        dismissedPendingDesktopVersion = false;
        if (pendingReload?.reason !== "vite:preloadError") return { changed: false, version };
      }
      if (version === baselineVersion) {
        dismissedPendingDesktopVersion = false;
        let cleared = false;
        const vitePrompt =
          pendingReload?.reason === "vite:preloadError" &&
          pendingReload.version === null &&
          !pendingReload.dismissed;
        if (pendingReload && (pendingReload.version !== null || pendingReload.reason === "desktop-reload-blocked" || vitePrompt)) {
          // A healthy version endpoint does not prove the chunk is available.
          // Retry once per recovery signal and keep the same banner on failure.
          const retries = [...pendingDeferredErrors].filter(entry => entry.retry);
          if (vitePrompt && retries.length === 0) {
            return { changed: false, version };
          }
          if (retries.length) {
            const prompt = pendingReload;
            const results = await Promise.allSettled(retries.map(entry => entry.retry()));
            if (versionCheckInFlight !== request || pendingReload !== prompt || prompt.dismissed ||
                results.some(result => result.status === "rejected")) {
              return { changed: false, version };
            }
          }
          const clearedReason = pendingReload.reason ?? null;
          const clearedVersion = pendingReload.version ?? null;
          clearIdleTimer();
          stopPolling();
          pendingReload = null;
          syncPendingFlag();
          removeBanner();
          notifyBannerDismiss({ reason: clearedReason, version: clearedVersion, cleared: true });
          cleared = true;
        }
        return { changed: false, version, ...(cleared ? { cleared: true } : {}) };
      }
      if (dismissedPendingDesktopVersion) {
        dismissedVersion = version;
        dismissedPendingDesktopVersion = false;
        return { changed: false, version, dismissed: true };
      }
      if (version === dismissedVersion) {
        return { changed: false, version, dismissed: true };
      }
      if (pendingReload && !pendingReload.dismissed && pendingReload.version === version) {
        return { changed: true, version, alreadyShown: true };
      }
      requestReload(undefined, {
        reason: "new-version",
        autoReload: false,
        version,
      });
      return { changed: true, version };
    } catch {
      return { changed: false };
    } finally {
      if (timeoutId !== null && typeof clearTimeoutImpl === "function") {
        clearTimeoutImpl(timeoutId);
      }
      if (versionCheckInFlight === request) versionCheckInFlight = null;
    }
  }

  function startVersionPolling() {
    if (versionTimer !== null || typeof setIntervalImpl !== "function" || typeof fetchImpl !== "function") {
      return;
    }
    void checkForNewVersion({ force: true });
    versionTimer = setIntervalImpl(() => {
      void checkForNewVersion();
    }, versionPollIntervalMs);
    versionTimer?.unref?.();
  }

  function noteUserActivity(event) {
    const target = event?.target ?? null;
    if (!target || isIgnoredInputElement(target) || isElementHiddenOrInert(target)) {
      return;
    }
    if (!isComposerElement(target) && !target.closest?.(COMPOSER_SCOPE_SELECTOR)) {
      return;
    }
    const isChatDraft = isChatComposerElement(target);
    lastTypingAt = now();
    if (pendingReload && !pendingReload.dismissed) {
      clearIdleTimer();
      if (!bannerEl) {
        renderBanner();
      } else if (bannerEl._messageEl) {
        const expected = isVoiceCurrentlyActive()
          ? BANNER_MESSAGE_VOICE_ACTIVE
          : isChatDraft
            ? BANNER_MESSAGE_CHAT_DRAFT
            : BANNER_MESSAGE_TYPING;
        if (bannerEl._messageEl.textContent !== expected) {
          const message = formatBannerMessage(getBlockReason());
          if (bannerEl._messageEl.textContent !== message) {
            bannerEl._messageEl.textContent = message;
          }
        }
        schedulePositionUpdate();
      } else {
        schedulePositionUpdate();
      }
    }
  }

  function handleBeforeUnload(event) {
    if (isBeforeUnloadBypassed()) return;
    const blockReason = getBlockReason();
    const desktop = isRunningInDesktop();
    // On standard web browsers, only guard unload while voice input is active
    // or the composer has unsent text/recent typing. On T3 Desktop (Electron),
    // always guard unload unless explicitly bypassed so pod-roll
    // reloadIgnoringCache() calls surface the manual "New version available"
    // popup instead of silently wiping the renderer. Repeated programmatic
    // reloads stay blocked until the user explicitly chooses Reload.
    if (!blockReason && !desktop) return;
    event?.preventDefault?.();
    if (event && typeof event === "object") {
      event.returnValue = "";
    }
    if (desktop && !blockReason) {
      if (pendingReload && !pendingReload.dismissed) {
        renderBanner();
      } else if (!(pendingReload?.dismissed && pendingReload.version !== null && pendingReload.version === dismissedVersion)) {
        requestReload(undefined, {
          reason: "desktop-reload-blocked",
          autoReload: false,
        });
      }
      checkAfterRecovery();
    }
    return "";
  }

  function checkAfterRecovery() {
    const promptVisible = Boolean(pendingReload && !pendingReload.dismissed);
    if (promptVisible || enableVersionCheck) {
      void checkForNewVersion({ force: promptVisible });
    }
  }

  function install() {
    if (installed) return;
    installed = true;
    const onBypassShortcutKeyDown = (event) => {
      if (isRunningInDesktop() && isExplicitReloadOrCloseShortcut(event)) {
        grantBeforeUnloadBypass();
      }
    };
    if (documentImpl?.addEventListener) {
      const onInput = (event) => noteUserActivity(event);
      const onKeyDown = (event) => {
        if (!windowImpl?.addEventListener && isRunningInDesktop() && isExplicitReloadOrCloseShortcut(event)) {
          grantBeforeUnloadBypass();
        }
        if (event?.metaKey || event?.ctrlKey || event?.altKey) return;
        noteUserActivity(event);
      };
      const onVisibilityChange = () => {
        if (documentImpl.visibilityState === "visible") checkAfterRecovery();
      };
      documentImpl.addEventListener("input", onInput, true);
      documentImpl.addEventListener("keydown", onKeyDown, true);
      documentImpl.addEventListener("visibilitychange", onVisibilityChange);
      cleanups.push(() => {
        documentImpl.removeEventListener?.("input", onInput, true);
        documentImpl.removeEventListener?.("keydown", onKeyDown, true);
        documentImpl.removeEventListener?.("visibilitychange", onVisibilityChange);
      });
    }
    if (windowImpl?.addEventListener) {
      windowImpl.addEventListener("keydown", onBypassShortcutKeyDown, true);
      windowImpl.addEventListener("beforeunload", handleBeforeUnload, true);
      windowImpl.addEventListener("online", checkAfterRecovery);
      cleanups.push(() => {
        windowImpl.removeEventListener?.("keydown", onBypassShortcutKeyDown, true);
        windowImpl.removeEventListener?.("beforeunload", handleBeforeUnload, true);
        windowImpl.removeEventListener?.("online", checkAfterRecovery);
      });
    }
    if (enableVersionCheck) {
      startVersionPolling();
    }
  }

  function uninstall() {
    installed = false;
    clearIdleTimer();
    stopPolling();
    stopVersionPolling();
    versionCheckInFlight = null;
    revokeBeforeUnloadBypass();
    dismissedPendingDesktopVersion = false;
    dismissListeners.clear();
    pendingDeferredErrors.clear();
    pendingReload = null;
    syncPendingFlag();
    removeBanner();
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch {
        // Ignore cleanup errors.
      }
    }
    cleanups = [];
  }

  return {
    install,
    uninstall,
    requestReload,
    shouldBlockReload,
    getBlockReason,
    triggerPendingReloadNow,
    dismissPendingReload,
    hasPendingReload: () => Boolean(pendingReload && !pendingReload.dismissed),
    hasDismissedReason: (reason) => Boolean(reason && dismissedReasons.has(reason)),
    isDismissed: (reason) => (reason ? dismissedReasons.has(reason) : Boolean(pendingReload?.dismissed || dismissedReasons.size > 0)),
    onBannerDismiss,
    createDeferredErrorPromise,
    consumeRollbackClearedError,
    rejectDeferredErrors,
    waitForBannerDismiss,
    checkIdleNow: () => scheduleIdleCheck(),
    checkForNewVersion,
    startVersionPolling,
    stopVersionPolling,
    updateBannerPosition,
    hideBanner,
    handleBeforeUnload,
  };
}

let sharedGuard = null;

export function getSharedReloadGuard() {
  if (!sharedGuard) {
    sharedGuard = createReloadGuard({ enableVersionCheck: true });
    sharedGuard.install();
  }
  return sharedGuard;
}

export function guardedReload(run, options) {
  return getSharedReloadGuard().requestReload(run, options);
}
