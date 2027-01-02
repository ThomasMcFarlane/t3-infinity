import {
  ALLOWED_RIGHT_PANEL_NAVIGATION_MODES,
  ALLOWED_WIDGET_SCOPES,
  RIGHT_PANELS_STORAGE_KEY,
  RUNTIME_CONFIG_PATH,
  SAFE_ICON_URL_PATTERN,
  WIDGET_PROTOCOL,
  buildComposerResultMessage,
  claimComposerMessageEvent,
  deliverComposerMessage,
  deriveWidgetScope,
  executeOpenThreadRequest,
  expandWidgetUrlTemplate,
  extractRightPanelsFromPayload,
  getHostOpenThreadHandler,
  getSharedComposerBridge,
  mergeRightPanelLists,
  normaliseRequestId,
  setHostRightPanelBridge,
  validateRightPanelEntry,
} from "./t3-composer-bridge.mjs";
import { getHostThreadIdResolver } from "./widget-attention.mjs";
import {
  deriveProjectKey,
  getPinnedWidgetStore,
  getRuntimeConfigStore,
  getThemeStore,
  markImmutableStringRecordForSignatureCache,
  parseAllowedWidgetUrl,
  readHostThemeCssVars,
  resolveWidgetId,
  serialiseStringRecordSignature,
} from "./composer-widget-slot.mjs";
import { getVoiceDockStore } from "./voice-dock.mjs";
import { DEFAULT_MOMENTO_BASE_URL } from "./momento-bridge.mjs";
import {
  LIGHTBOX_ZOOM_MAX,
  LIGHTBOX_ZOOM_MIN,
  buildZoomTransformStyle,
  clampPanOffset,
  createInitialZoomState,
  formatZoomPercent,
  isZoomed,
  stepZoomScale,
  toggleZoomAtPoint,
  wheelZoomScale,
  zoomAtPoint,
} from "./lightbox-zoom.mjs";
import {
  isOpaqueThreadId,
  parseScopedThreadId,
  sanitizeAspectRatio,
  sanitizeMediaUrl,
} from "./momento-api-client.mjs";

export {
  ALLOWED_RIGHT_PANEL_NAVIGATION_MODES,
  ALLOWED_WIDGET_SCOPES,
  RIGHT_PANELS_STORAGE_KEY,
  RUNTIME_CONFIG_PATH,
  WIDGET_PROTOCOL,
  extractRightPanelsFromPayload,
  mergeRightPanelLists,
  validateRightPanelEntry,
};

export const WIDGET_BOOTSTRAP_TIMEOUT_MS = 15_000;
const EXTERNAL_ONLOAD_REVEAL_DELAY_MS = 350;

export function isWidgetProtocolRightPanel(panel, resolvedUrl = null) {
  if (!panel || typeof panel !== "object") return false;
  if (panel.navigationMode === "direct") return false;
  if (panel.widgetProtocol === true) return true;
  const id = typeof panel.id === "string" ? panel.id.trim().toLowerCase() : "";
  if (id === "momento" || id.startsWith("momento-")) return true;
  const rawUrl = typeof resolvedUrl === "string" && resolvedUrl.trim()
    ? resolvedUrl.trim()
    : (typeof panel.url === "string" ? panel.url.trim() : "");
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    if (host === "momento" || host.startsWith("momento.") || host.includes(".momento.")) {
      return true;
    }
    const isLocalWidgetHost =
      host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
    if (isLocalWidgetHost && (path.startsWith("/embed/") || path === "/embed")) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function loadRightPanelsFromGlobals({
  windowImpl = globalThis.window ?? null,
  storageImpl = globalThis.localStorage ?? null,
} = {}) {
  let globalPanels = [];
  const runtimeCfg = windowImpl?.__T3_INFINITY_CONFIG__;
  if (runtimeCfg && typeof runtimeCfg === "object") {
    globalPanels = extractRightPanelsFromPayload(runtimeCfg);
  }

  let localPanels = [];
  if (storageImpl && typeof storageImpl.getItem === "function") {
    try {
      const raw = storageImpl.getItem(RIGHT_PANELS_STORAGE_KEY);
      if (raw) {
        localPanels = extractRightPanelsFromPayload(JSON.parse(raw));
      }
    } catch {
      localPanels = [];
    }
  }

  return mergeRightPanelLists(globalPanels, localPanels);
}

export function filterRightPanelsByScope(panels, scope) {
  if (!Array.isArray(panels)) return Object.freeze([]);
  const effectiveScope = typeof scope === "string" && ALLOWED_WIDGET_SCOPES.includes(scope)
    ? scope
    : "thread";
  return Object.freeze(
    panels.filter((panel) => {
      if (!panel || typeof panel !== "object") return false;
      if (!Array.isArray(panel.scopes) || panel.scopes.length === 0) return true;
      return panel.scopes.includes(effectiveScope);
    }),
  );
}

export function resolveRightPanelUrl(panel, context = {}) {
  if (!panel || typeof panel.url !== "string") return null;
  const hostOrigin = context.origin ?? globalThis.window?.location?.origin ?? "";
  const expanded = expandWidgetUrlTemplate(panel.url, {
    scope: context.scope,
    project: context.projectKey ?? context.project ?? context.projectName ?? "",
    projectKey: context.projectKey ?? context.project ?? "",
    projectName: context.projectName ?? "",
    threadId: context.threadId ?? "",
    environmentId: context.environmentId ?? "",
    chatKey: context.chatKey ?? "",
    theme: context.theme === "light" ? "light" : "dark",
    origin: hostOrigin,
  });
  if (!expanded) return null;
  const parsedAllowed = parseAllowedWidgetUrl(expanded);
  if (!parsedAllowed) return null;
  if (panel.navigationMode === "direct") {
    if (typeof context.directUrl === "string" && context.directUrl.trim()) {
      const parsedDirect = parseAllowedWidgetUrl(context.directUrl.trim());
      if (parsedDirect && parsedDirect.origin === parsedAllowed.origin) {
        return parsedDirect;
      }
    }
    return parsedAllowed;
  }
  const cleanOrigin = typeof hostOrigin === "string" && hostOrigin.trim() && hostOrigin !== "null"
    ? hostOrigin.trim()
    : null;
  const deepLink = typeof context.deepLink === "string" && context.deepLink.startsWith("/")
    ? context.deepLink
    : null;
  if (cleanOrigin || deepLink) {
    try {
      const urlObj = new URL(parsedAllowed.url);
      let mutated = false;
      if (cleanOrigin && !urlObj.searchParams.has("parentOrigin")) {
        urlObj.searchParams.set("parentOrigin", cleanOrigin);
        mutated = true;
      }
      if (deepLink && isSafeDeepLinkPath(deepLink)) {
        urlObj.searchParams.set("deep_link", deepLink);
        mutated = true;
      }
      if (mutated) {
        return { url: urlObj.href, origin: parsedAllowed.origin };
      }
    } catch {
      // Keep original parsed URL.
    }
  }
  return parsedAllowed;
}

const SAFE_DEEP_LINK_ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SAFE_DEEP_LINK_PROJECT_PART_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KNOWN_MOMENTO_PROJECT_VIEWS = new Set([
  "board",
  "epics",
  "graph",
  "timeline",
  "orchestrator",
  "ready",
  "leases",
  "resources",
  "activity",
  "memory",
]);

function hasControlCharsOrBackslash(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return true;
  }
  return false;
}

export function isSafeDeepLinkPath(path) {
  if (typeof path !== "string") return false;
  if (!path.startsWith("/") || path.startsWith("//")) return false;
  if (hasControlCharsOrBackslash(path)) return false;
  return true;
}

function safeDecodeDeepLinkSegment(segment) {
  if (!segment || segment === "." || segment === "..") return null;
  let decoded;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return null;
  }
  if (!decoded || decoded === "." || decoded === ".." || hasControlCharsOrBackslash(decoded)) {
    return null;
  }
  return decoded;
}

function isValidDeepLinkProjectKey(project) {
  const parts = project.split("/");
  if (parts.length !== 1 && parts.length !== 2) return false;
  return parts.every((part) => SAFE_DEEP_LINK_PROJECT_PART_RE.test(part) && part !== "." && part !== "..");
}

function isSupportedProjectSubroute(restRaw) {
  if (restRaw.length === 0) return true;
  const head = restRaw[0];
  if (head === "issues" || head === "questions") {
    if (restRaw.length !== 2) return false;
    const entityId = safeDecodeDeepLinkSegment(restRaw[1]);
    return Boolean(entityId && SAFE_DEEP_LINK_ENTITY_ID_RE.test(entityId));
  }
  return restRaw.length === 1 && KNOWN_MOMENTO_PROJECT_VIEWS.has(head);
}

function isSupportedPanelDeepLinkPathname(rawPathname) {
  if (!isSafeDeepLinkPath(rawPathname)) return false;
  const rawParts = rawPathname.split("/");
  const rawSegments = [];
  for (let i = 1; i < rawParts.length; i += 1) {
    const seg = rawParts[i];
    if (!seg) continue;
    if (seg === "." || seg === "..") return false;
    const decoded = safeDecodeDeepLinkSegment(seg);
    if (!decoded) return false;
    if (decoded.split("/").some((part) => part === "." || part === "..")) return false;
    rawSegments.push(seg);
  }
  if (rawSegments.length < 2) return false;
  const [firstRaw, secondRaw, ...restRaw] = rawSegments;
  if (firstRaw === "issues" || firstRaw === "questions") {
    if (restRaw.length !== 0) return false;
    const entityId = safeDecodeDeepLinkSegment(secondRaw);
    return Boolean(entityId && SAFE_DEEP_LINK_ENTITY_ID_RE.test(entityId));
  }
  if (firstRaw === "p") {
    const firstProjectSeg = safeDecodeDeepLinkSegment(secondRaw);
    if (!firstProjectSeg) return false;
    if (firstProjectSeg.includes("/")) {
      return isValidDeepLinkProjectKey(firstProjectSeg) && isSupportedProjectSubroute(restRaw);
    }
    if (restRaw.length === 0) {
      return isValidDeepLinkProjectKey(firstProjectSeg);
    }
    const nextSeg = restRaw[0];
    if (nextSeg === "issues" || nextSeg === "questions" || KNOWN_MOMENTO_PROJECT_VIEWS.has(nextSeg)) {
      return isValidDeepLinkProjectKey(firstProjectSeg) && isSupportedProjectSubroute(restRaw);
    }
    const secondProjectSeg = safeDecodeDeepLinkSegment(nextSeg);
    if (!secondProjectSeg || secondProjectSeg.includes("/")) return false;
    const combinedProject = `${firstProjectSeg}/${secondProjectSeg}`;
    return isValidDeepLinkProjectKey(combinedProject) && isSupportedProjectSubroute(restRaw.slice(1));
  }
  return false;
}

export function buildWidgetNavigateMessage({ path, url = null } = {}) {
  if (!isSafeDeepLinkPath(path)) return null;
  const payload = {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_navigate",
    path,
  };
  if (typeof url === "string" && url.trim()) {
    payload.url = url.trim();
  }
  return payload;
}

export function matchRightPanelDeepLink(href, panels = null) {
  if (typeof href !== "string") return null;
  const trimmedHref = href.trim();
  if (!trimmedHref || hasControlCharsOrBackslash(trimmedHref)) return null;
  const parsed = parseAllowedWidgetUrl(trimmedHref);
  if (!parsed) return null;
  let linkUrl;
  try {
    linkUrl = new URL(parsed.url);
  } catch {
    return null;
  }
  const hasCredentials = Boolean(linkUrl.username || linkUrl.password);
  const rawAfterOrigin = trimmedHref.slice(0, linkUrl.origin.length).toLowerCase() === linkUrl.origin.toLowerCase()
    ? trimmedHref.slice(linkUrl.origin.length)
    : null;
  if (rawAfterOrigin === null) {
    return null;
  }
  const rawPathEnd = rawAfterOrigin.search(/[?#]/);
  const rawPathname = rawPathEnd >= 0 ? rawAfterOrigin.slice(0, rawPathEnd) : (rawAfterOrigin || "/");
  const canonicalPath = `${linkUrl.pathname}${linkUrl.search}${linkUrl.hash}`;
  if (!isSafeDeepLinkPath(canonicalPath)) return null;
  const panelList = Array.isArray(panels) && panels.length > 0
    ? panels
    : mergeRightPanelLists(cachedRemotePanels ?? [], loadRightPanelsFromGlobals());
  let widgetPathValid = null;
  for (const panel of panelList) {
    if (!panel || typeof panel.url !== "string") continue;
    const panelParsed = parseAllowedWidgetUrl(panel.url);
    if (!panelParsed) continue;
    if (panelParsed.origin !== parsed.origin) continue;
    // mo-n9qezf: never intercept direct-mode web/artifact links into the right panel;
    // let them open normally in the browser. Widget-mode panels (e.g. Momento) remain intact.
    if (panel.navigationMode === "direct") continue;
    if (hasCredentials) continue;
    if (widgetPathValid === null) {
      widgetPathValid = isSupportedPanelDeepLinkPathname(rawPathname);
    }
    if (!widgetPathValid) continue;
    return {
      panel,
      path: canonicalPath,
      url: linkUrl.href,
      origin: parsed.origin,
    };
  }
  return null;
}

const rightPanelOpenersByChat = new Map();
const warmRightPanelFrames = new Map();
const pendingRightPanelDeepLinks = new Map();
const rightPanelAvailabilityListeners = new Set();
let linkInterceptorDoc = null;
let linkInterceptorListener = null;

function notifyRightPanelAvailability() {
  for (const listener of [...rightPanelAvailabilityListeners]) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors.
    }
  }
}

export function subscribeRightPanelAvailability(listener) {
  if (typeof listener !== "function") return () => {};
  rightPanelAvailabilityListeners.add(listener);
  return () => {
    rightPanelAvailabilityListeners.delete(listener);
  };
}

export function isRightPanelAvailableForOrigin({
  chatKey = null,
  origin = null,
  panels = null,
} = {}) {
  if (typeof origin !== "string" || !origin.trim()) return false;
  const cleanOrigin = origin.trim();
  const hasOpener = (typeof chatKey === "string" && chatKey && rightPanelOpenersByChat.has(chatKey))
    || (!chatKey && rightPanelOpenersByChat.size === 1);
  if (!hasOpener) return false;
  const panelList = Array.isArray(panels) && panels.length > 0
    ? panels
    : mergeRightPanelLists(cachedRemotePanels ?? [], loadRightPanelsFromGlobals());
  for (const panel of panelList) {
    if (!panel || typeof panel.url !== "string") continue;
    const parsed = parseAllowedWidgetUrl(panel.url);
    if (parsed && parsed.origin === cleanOrigin) {
      return true;
    }
  }
  return false;
}

function panelFrameKey(chatKey, panelId) {
  return `${chatKey ?? ""}\0${panelId ?? ""}`;
}

export function openRightPanelDeepLink({
  chatKey = null,
  href,
  panels = null,
} = {}) {
  const match = matchRightPanelDeepLink(href, panels);
  if (!match) return false;

  let targetChatKey = typeof chatKey === "string" && chatKey ? chatKey : null;
  let opener = targetChatKey ? rightPanelOpenersByChat.get(targetChatKey) ?? null : null;
  if (!opener && !targetChatKey && rightPanelOpenersByChat.size === 1) {
    const [onlyKey, onlyOpener] = rightPanelOpenersByChat.entries().next().value;
    targetChatKey = onlyKey;
    opener = onlyOpener;
  }
  if (!opener || !targetChatKey) return false;

  const key = panelFrameKey(targetChatKey, match.panel.id);
  const frameEntry = warmRightPanelFrames.get(key) ?? null;
  const isDirectMode = match.panel.navigationMode === "direct";
  const navPayload = isDirectMode ? null : buildWidgetNavigateMessage({ path: match.path, url: match.url });
  if (!isDirectMode && !navPayload) return false;

  const willUseWarmDirect = isDirectMode
    && Boolean(frameEntry && typeof frameEntry.navigate === "function" && frameEntry.getOrigin() === match.origin);
  const warmWidgetWin = !isDirectMode && frameEntry && frameEntry.isLoaded()
    ? frameEntry.getWindow()
    : null;
  const warmWidgetOrigin = !isDirectMode && frameEntry && frameEntry.isLoaded()
    ? frameEntry.getOrigin()
    : null;
  const willUseWarmWidget = Boolean(warmWidgetWin && !warmWidgetWin.closed && warmWidgetOrigin === match.origin);

  const prevPending = pendingRightPanelDeepLinks.has(key)
    ? pendingRightPanelDeepLinks.get(key)
    : undefined;
  if (!willUseWarmDirect && !willUseWarmWidget) {
    // Record pending deep link BEFORE invoking `opener(match.panel)` so a
    // synchronous mount of `RightPanelSurfaceFrame` immediately sees the
    // deep link on its first render and never mounts the base URL without
    // `?deep_link=...`.
    pendingRightPanelDeepLinks.set(
      key,
      isDirectMode
        ? {
          path: match.path,
          url: match.url,
          origin: match.origin,
          appliedToSrc: false,
          navigationMode: "direct",
        }
        : {
          path: match.path,
          url: match.url,
          origin: match.origin,
          appliedToSrc: false,
        },
    );
  }

  const restorePending = () => {
    if (!willUseWarmDirect && !willUseWarmWidget) {
      if (prevPending === undefined) {
        pendingRightPanelDeepLinks.delete(key);
      } else {
        pendingRightPanelDeepLinks.set(key, prevPending);
      }
    }
  };

  try {
    const opened = opener(match.panel);
    if (opened === false) {
      restorePending();
      return false;
    }
  } catch {
    restorePending();
    return false;
  }

  if (willUseWarmDirect) {
    pendingRightPanelDeepLinks.delete(key);
    frameEntry.navigate(match.url);
    return true;
  }

  if (willUseWarmWidget) {
    pendingRightPanelDeepLinks.delete(key);
    if (typeof frameEntry.notifyNavigateStart === "function") {
      try {
        frameEntry.notifyNavigateStart(match);
      } catch {
        // Best-effort loading shield before warm navigation.
      }
    }
    postToPanel(warmWidgetWin, warmWidgetOrigin, navPayload);
    return true;
  }

  return true;
}

export function handleRightPanelDocumentClick(event, { panels = null } = {}) {
  if (!event || event.defaultPrevented) return false;
  if (typeof event.button === "number" && event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  const target = event.target;
  const anchor = target && typeof target.closest === "function" ? target.closest("a[href]") : null;
  if (!anchor) return false;
  if (typeof anchor.hasAttribute === "function" && anchor.hasAttribute("download")) return false;
  if (typeof anchor.closest === "function" && anchor.closest(".t3-right-panel-surface")) return false;
  const href = typeof anchor.href === "string" && anchor.href
    ? anchor.href
    : typeof anchor.getAttribute === "function"
      ? anchor.getAttribute("href")
      : null;
  if (!href) return false;
  const paneEl = typeof anchor.closest === "function" ? anchor.closest("[data-t3-split-chat]") : null;
  const chatKey = paneEl?.dataset?.t3SplitChat
    ?? (typeof paneEl?.getAttribute === "function" ? paneEl.getAttribute("data-t3-split-chat") : null)
    ?? null;
  const handled = openRightPanelDeepLink({ chatKey, href, panels });
  if (handled) {
    event.preventDefault?.();
    event.stopPropagation?.();
  }
  return handled;
}

function syncLinkInterceptor(documentImpl = globalThis.document ?? null) {
  if (rightPanelOpenersByChat.size > 0) {
    if (!linkInterceptorListener && documentImpl && typeof documentImpl.addEventListener === "function") {
      linkInterceptorListener = (event) => {
        handleRightPanelDocumentClick(event);
      };
      linkInterceptorDoc = documentImpl;
      documentImpl.addEventListener("click", linkInterceptorListener, true);
    }
  } else if (linkInterceptorListener) {
    try {
      linkInterceptorDoc?.removeEventListener?.("click", linkInterceptorListener, true);
    } catch {
      // Ignore detach errors.
    }
    linkInterceptorDoc = null;
    linkInterceptorListener = null;
  }
}

export function registerRightPanelOpener(chatKey, opener, { documentImpl = globalThis.document ?? null } = {}) {
  if (typeof chatKey !== "string" || !chatKey || typeof opener !== "function") {
    return () => {};
  }
  rightPanelOpenersByChat.set(chatKey, opener);
  syncLinkInterceptor(documentImpl);
  notifyRightPanelAvailability();
  return () => {
    if (rightPanelOpenersByChat.get(chatKey) === opener) {
      rightPanelOpenersByChat.delete(chatKey);
      syncLinkInterceptor(documentImpl);
      notifyRightPanelAvailability();
    }
  };
}

export function resetRightPanelDeepLinksForTests() {
  rightPanelOpenersByChat.clear();
  warmRightPanelFrames.clear();
  pendingRightPanelDeepLinks.clear();
  syncLinkInterceptor(null);
  notifyRightPanelAvailability();
}

function collectTrustedMomentoOrigins(windowImpl = globalThis.window ?? null) {
  const origins = new Set();
  const addOrigin = (rawUrl) => {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) return;
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore invalid URL.
    }
  };
  addOrigin(DEFAULT_MOMENTO_BASE_URL);
  const cfg = windowImpl?.__T3_INFINITY_CONFIG__;
  if (cfg && typeof cfg === "object") {
    addOrigin(cfg.momentoUrl);
    addOrigin(cfg.momentoBaseUrl);
    addOrigin(cfg.momentoOrigin);
  }
  return origins;
}

export function isTrustedMomentoRightPanel(panel, { resolvedOrigin = null, windowImpl = globalThis.window ?? null } = {}) {
  if (!panel || typeof panel !== "object") return false;
  if (panel.navigationMode === "direct") return false;
  const candidateOrigin = typeof resolvedOrigin === "string" && resolvedOrigin.trim()
    ? resolvedOrigin.trim()
    : (typeof panel.url === "string" ? parseAllowedWidgetUrl(panel.url)?.origin ?? null : null);
  if (!candidateOrigin) return false;
  return collectTrustedMomentoOrigins(windowImpl).has(candidateOrigin);
}

function isOpaqueOrMatchingIdTitle(key, title) {
  if (!title || title === key) return true;
  if (isOpaqueThreadId(title)) return true;
  const keyBare = parseScopedThreadId(key)?.threadId ?? key;
  const titleBare = parseScopedThreadId(title)?.threadId ?? title;
  if (titleBare === keyBare) return true;
  return false;
}

const RIGHT_PANEL_TITLES_CACHE = new WeakMap();
const PRE_SANITISED_RIGHT_PANEL_TITLES = new WeakSet();
const RIGHT_PANEL_TITLES_SIGNATURE_CACHE = new WeakMap();
const RIGHT_PANEL_TITLE_ROW_CACHE = new WeakMap();
let lastRightPanelTitlesState = null;

function extractRightPanelTitleEntry(thread) {
  if (!thread || typeof thread !== "object") return null;
  if (RIGHT_PANEL_TITLE_ROW_CACHE.has(thread)) {
    return RIGHT_PANEL_TITLE_ROW_CACHE.get(thread);
  }
  const rawId = thread.id ?? thread.threadId;
  const threadId = typeof rawId === "string" ? rawId.trim() : "";
  let entry = null;
  if (threadId && threadId !== "__proto__" && threadId !== "constructor" && threadId !== "prototype") {
    const rawTitle = typeof thread.title === "string" ? thread.title.trim() : "";
    const envId = typeof thread.environmentId === "string" ? thread.environmentId.trim() : "";
    const rawChatKey = envId ? `${envId}:${threadId}` : null;
    const chatKey = rawChatKey && rawChatKey !== "__proto__" && rawChatKey !== "constructor" && rawChatKey !== "prototype"
      ? rawChatKey
      : null;
    if (rawTitle && !isOpaqueOrMatchingIdTitle(chatKey ?? threadId, rawTitle)) {
      entry = { threadId, chatKey, title: rawTitle };
    }
  }
  RIGHT_PANEL_TITLE_ROW_CACHE.set(thread, entry);
  return entry;
}

function sameRightPanelTitleEntries(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.threadId === b.threadId && a.chatKey === b.chatKey && a.title === b.title;
}

function getRightPanelTitlesSignature(record) {
  if (!record || typeof record !== "object") return "";
  if (PRE_SANITISED_RIGHT_PANEL_TITLES.has(record) && RIGHT_PANEL_TITLES_SIGNATURE_CACHE.has(record)) {
    return RIGHT_PANEL_TITLES_SIGNATURE_CACHE.get(record);
  }
  const sig = serialiseStringRecordSignature(record);
  if (PRE_SANITISED_RIGHT_PANEL_TITLES.has(record)) {
    RIGHT_PANEL_TITLES_SIGNATURE_CACHE.set(record, sig);
  }
  return sig;
}

export function buildRightPanelThreadTitlesMap(threadShells) {
  if (!Array.isArray(threadShells) || threadShells.length === 0) return null;
  if (RIGHT_PANEL_TITLES_CACHE.has(threadShells)) {
    return RIGHT_PANEL_TITLES_CACHE.get(threadShells);
  }
  // Fast incremental check: when shells update non-title fields (timestamps, run status),
  // reuse the prior titles map and its cached signature without allocating/sorting 11k keys.
  if (lastRightPanelTitlesState && lastRightPanelTitlesState.shells.length === threadShells.length) {
    const prevShells = lastRightPanelTitlesState.shells;
    let changed = false;
    for (let i = 0; i < threadShells.length; i += 1) {
      if (threadShells[i] === prevShells[i]) continue;
      if (!sameRightPanelTitleEntries(extractRightPanelTitleEntry(threadShells[i]), extractRightPanelTitleEntry(prevShells[i]))) {
        changed = true;
        break;
      }
    }
    if (!changed) {
      const reused = lastRightPanelTitlesState.result;
      lastRightPanelTitlesState = { shells: threadShells, result: reused };
      RIGHT_PANEL_TITLES_CACHE.set(threadShells, reused);
      return reused;
    }
  }
  const titles = {};
  let count = 0;
  for (let i = 0; i < threadShells.length; i += 1) {
    const entry = extractRightPanelTitleEntry(threadShells[i]);
    if (!entry) continue;
    if (entry.chatKey) {
      titles[entry.chatKey] = entry.title;
      count += 1;
    }
    if (!Object.prototype.hasOwnProperty.call(titles, entry.threadId)) {
      titles[entry.threadId] = entry.title;
      count += 1;
    }
  }
  const result = count > 0 ? titles : null;
  if (result) {
    PRE_SANITISED_RIGHT_PANEL_TITLES.add(result);
    markImmutableStringRecordForSignatureCache(result);
  }
  lastRightPanelTitlesState = { shells: threadShells, result };
  RIGHT_PANEL_TITLES_CACHE.set(threadShells, result);
  return result;
}

function sanitiseRightPanelThreadTitles(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  if (PRE_SANITISED_RIGHT_PANEL_TITLES.has(record)) return record;
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(record)) {
    if (!k || k === "__proto__" || k === "constructor" || k === "prototype") continue;
    if (typeof v !== "string") continue;
    const trimmed = v.trim();
    if (isOpaqueOrMatchingIdTitle(k, trimmed)) continue;
    out[k] = trimmed;
    count += 1;
  }
  if (count === 0) return null;
  PRE_SANITISED_RIGHT_PANEL_TITLES.add(out);
  return out;
}

export function buildRightPanelContextMessage({
  widgetId = null,
  scope = "thread",
  projectKey = null,
  threadId = null,
  threadTitle = null,
  threadTitles = null,
  theme = "dark",
  pinnedWidgetIds = null,
  cssVars = null,
} = {}) {
  const effectiveProject = projectKey ?? null;
  const safeThreadTitles = sanitiseRightPanelThreadTitles(threadTitles);
  const payload = {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_context",
    widgetId: widgetId ?? null,
    scope: ALLOWED_WIDGET_SCOPES.includes(scope) ? scope : "thread",
    projectKey: effectiveProject,
    project: effectiveProject,
    threadId: threadId ?? null,
    theme: theme === "light" ? "light" : "dark",
    expanded: true,
  };
  if (typeof threadTitle === "string" && threadTitle.trim()) {
    payload.threadTitle = threadTitle.trim();
  }
  if (safeThreadTitles) {
    payload.threadTitles = safeThreadTitles;
  }
  if (Array.isArray(pinnedWidgetIds)) {
    payload.pinnedWidgetIds = pinnedWidgetIds.filter((id) => typeof id === "string" && id.trim().length > 0);
  }
  if (cssVars && typeof cssVars === "object" && !Array.isArray(cssVars) && Object.keys(cssVars).length > 0) {
    payload.cssVars = cssVars;
  }
  return payload;
}

function postToPanel(targetWindow, origin, payload) {
  if (!targetWindow || typeof targetWindow.postMessage !== "function" || !origin) return;
  try {
    targetWindow.postMessage(payload, origin);
  } catch {
    // Ignore cross-origin post errors during teardown.
  }
}

const MAX_LIGHTBOX_HTML_CHARS = 262_144;
const MAX_LIGHTBOX_TEXT_CHARS = 512;
const MAX_LIGHTBOX_URL_CHARS = 65_536;
const MAX_LIGHTBOX_DATA_URI_BYTES = 16 * 1024 * 1024;
const MAX_LIGHTBOX_BLOB_BYTES = 100 * 1024 * 1024;
const MAX_LIGHTBOX_FILENAME_CHARS = 128;
const MAX_LIGHTBOX_GALLERY_ITEMS = 64;

const SAFE_LIGHTBOX_RASTER_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/]+=*$/i;
const SAFE_LIGHTBOX_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
]);
const SAFE_LIGHTBOX_VIDEO_MIMES = new Set([
  "video/mp4",
  "video/webm",
  "video/ogg",
  "video/quicktime",
]);
const LIGHTBOX_MIME_EXT = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
  ["image/avif", "avif"],
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["video/ogg", "ogv"],
  ["video/quicktime", "mov"],
]);

function isBlobLike(value) {
  if (!value || typeof value !== "object") return false;
  if (typeof Blob === "function" && value instanceof Blob) return true;
  return typeof value.size === "number"
    && typeof value.type === "string"
    && typeof value.arrayBuffer === "function";
}

function estimateLightboxBase64Bytes(dataUri) {
  const commaIdx = dataUri.indexOf(",");
  if (commaIdx === -1) return Number.POSITIVE_INFINITY;
  const b64 = dataUri.slice(commaIdx + 1);
  if (!b64) return 0;
  let padding = 0;
  if (b64.endsWith("==")) padding = 2;
  else if (b64.endsWith("=")) padding = 1;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

function resolveLightboxOriginUrl(rawUrl, expectedOrigin) {
  if (!rawUrl.startsWith("/") || !expectedOrigin) return null;
  if (/\s/.test(rawUrl) || /(?:^|\/)\.\.(?:\/|$)/.test(rawUrl)) return null;
  try {
    const resolved = new URL(rawUrl, expectedOrigin);
    const base = new URL(expectedOrigin);
    if (resolved.origin !== base.origin || resolved.username || resolved.password) return null;
    return resolved.href;
  } catch {
    return null;
  }
}

export function sanitizeLightboxFilename(rawFilename, { kind = "image", mimeType = "", src = "" } = {}) {
  const normalizedMime = (() => {
    if (typeof mimeType === "string" && mimeType.trim()) {
      return mimeType.split(";", 1)[0].trim().toLowerCase();
    }
    if (typeof src === "string" && src.toLowerCase().startsWith("data:")) {
      const m = /^data:([^;,]+)[;,]/i.exec(src);
      if (m) return m[1].trim().toLowerCase();
    }
    return "";
  })();
  const canonicalExt = LIGHTBOX_MIME_EXT.has(normalizedMime) ? LIGHTBOX_MIME_EXT.get(normalizedMime) : null;
  const fallbackExt = (() => {
    if (canonicalExt) return canonicalExt;
    if (typeof src === "string" && src && !src.toLowerCase().startsWith("data:") && !src.toLowerCase().startsWith("blob:")) {
      try {
        const pathname = new URL(src, "https://placeholder.invalid").pathname;
        const m = pathname.match(/\.([a-zA-Z0-9]{1,5})$/);
        if (m) return m[1].toLowerCase();
      } catch {
        // Ignore invalid URL during fallback extension lookup.
      }
    }
    return kind === "video" ? "mp4" : "png";
  })();
  const fallback = `attachment.${fallbackExt}`;

  if (typeof rawFilename !== "string") return fallback;
  // Strip all Unicode control & format characters (including C1 controls and bidi overrides).
  let cleaned = rawFilename.replace(/[\p{Cc}\p{Cf}]/gu, "");
  // Keep only the basename when path separators are supplied.
  const parts = cleaned.split(/[\\/]+/);
  cleaned = (parts[parts.length - 1] ?? "").trim();
  // Strip remaining unsafe filename chars, leading dots, and trailing dots/spaces.
  cleaned = cleaned.replace(/[<>:"|?*]/g, "").replace(/^\.+/, "").replace(/[. ]+$/, "").trim();
  if (!cleaned) return fallback;

  if (canonicalExt) {
    const extSuffix = `.${canonicalExt}`;
    const dotIdx = cleaned.lastIndexOf(".");
    if (dotIdx > 0) {
      const existingExt = cleaned.slice(dotIdx + 1).toLowerCase();
      if (existingExt !== canonicalExt) {
        const stem = cleaned.slice(0, dotIdx).replace(/[. ]+$/, "").trim();
        cleaned = stem ? `${stem}${extSuffix}` : `attachment${extSuffix}`;
      }
    } else {
      cleaned = `${cleaned}${extSuffix}`;
    }
  }

  if (cleaned.length > MAX_LIGHTBOX_FILENAME_CHARS) {
    const dotIdx = cleaned.lastIndexOf(".");
    if (dotIdx > 0 && cleaned.length - dotIdx <= 10) {
      const ext = cleaned.slice(dotIdx);
      cleaned = `${cleaned.slice(0, MAX_LIGHTBOX_FILENAME_CHARS - ext.length)}${ext}`;
    } else {
      cleaned = cleaned.slice(0, MAX_LIGHTBOX_FILENAME_CHARS);
    }
  }
  return cleaned || fallback;
}

const LIGHTBOX_FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "a[href]",
  "video[controls]",
  "audio[controls]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex=\"-1\"])",
].join(", ");

function getLightboxFocusableElements(dlg) {
  if (!dlg || typeof dlg.querySelectorAll !== "function") return [];
  const raw = Array.from(dlg.querySelectorAll(LIGHTBOX_FOCUSABLE_SELECTOR));
  return raw.filter((el) => el && el.disabled !== true && el.tabIndex !== -1);
}

function isFocusableLightboxControl(target, dlg) {
  if (!target || !dlg) return false;
  if (typeof dlg.contains === "function" && !dlg.contains(target)) return false;
  const tag = typeof target.tagName === "string" ? target.tagName.toLowerCase() : "";
  if (tag === "button" || tag === "input" || tag === "select" || tag === "textarea") {
    return target.disabled !== true;
  }
  if (tag === "a") {
    if (typeof target.hasAttribute === "function") return target.hasAttribute("href");
    return Boolean(target.href);
  }
  if (tag === "video" || tag === "audio") {
    return true;
  }
  if (typeof target.matches === "function") {
    try {
      return target.matches(LIGHTBOX_FOCUSABLE_SELECTOR);
    } catch {
      return false;
    }
  }
  return false;
}

function canDownloadLightboxUrl(src) {
  if (typeof src !== "string" || !src) return false;
  const lower = src.toLowerCase();
  if (lower.startsWith("blob:") || lower.startsWith("data:")) return true;
  const winOrigin = globalThis?.window?.location?.origin;
  if (!winOrigin || typeof winOrigin !== "string" || winOrigin === "null") return false;
  try {
    const parsed = new URL(src, winOrigin);
    return parsed.origin === winOrigin;
  } catch {
    return false;
  }
}

function sanitizeRightPanelLightboxItem(payload, { expectedOrigin = null } = {}) {
  if (!payload || typeof payload !== "object") return null;
  const clipText = (value) => (typeof value === "string" ? value.trim().slice(0, MAX_LIGHTBOX_TEXT_CHARS) : "");
  const alt = clipText(payload.alt);
  const label = clipText(payload.label);
  const caption = clipText(payload.caption);

  if (payload.kind === "html") {
    if (typeof payload.html !== "string" || !payload.html.trim()) return null;
    if (payload.html.length > MAX_LIGHTBOX_HTML_CHARS) return null;
    return {
      kind: "html",
      html: payload.html,
      aspectRatio: sanitizeAspectRatio(payload.aspectRatio),
      alt,
      label,
      caption,
    };
  }

  // Authenticated attachment blob (structured-cloned over postMessage).
  if (payload.blob !== undefined && payload.blob !== null) {
    if (!isBlobLike(payload.blob)) return null;
    const { size } = payload.blob;
    if (!Number.isFinite(size) || size <= 0 || size > MAX_LIGHTBOX_BLOB_BYTES) return null;
    const mimeType = payload.blob.type.split(";", 1)[0].trim().toLowerCase();
    const isImageMime = SAFE_LIGHTBOX_IMAGE_MIMES.has(mimeType);
    const isVideoMime = SAFE_LIGHTBOX_VIDEO_MIMES.has(mimeType);
    if (!isImageMime && !isVideoMime) return null;
    const resolvedKind = isVideoMime ? "video" : "image";
    if (payload.kind !== undefined && payload.kind !== null && payload.kind !== resolvedKind) {
      return null;
    }
    return {
      kind: resolvedKind,
      blob: payload.blob,
      mimeType,
      filename: sanitizeLightboxFilename(payload.filename, { kind: resolvedKind, mimeType }),
      alt,
      label,
      caption,
    };
  }

  const rawUrl = typeof payload.src === "string" && payload.src.trim()
    ? payload.src.trim()
    : (typeof payload.url === "string" ? payload.url.trim() : "");
  if (!rawUrl || /[\u0000-\u001f\u007f\\]/.test(rawUrl)) return null;

  const lower = rawUrl.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("blob:") ||
    rawUrl.startsWith("//")
  ) {
    return null;
  }

  let safeSrc = null;
  if (lower.startsWith("data:")) {
    if (payload.kind === "video") return null;
    if (!SAFE_LIGHTBOX_RASTER_DATA_IMAGE_RE.test(rawUrl)) return null;
    if (estimateLightboxBase64Bytes(rawUrl) > MAX_LIGHTBOX_DATA_URI_BYTES) return null;
    safeSrc = rawUrl;
  } else {
    if (rawUrl.length > MAX_LIGHTBOX_URL_CHARS) return null;
    const candidate = sanitizeMediaUrl(rawUrl, {
      allowedOrigin: expectedOrigin,
      allowDataImage: false,
    });
    if (candidate) {
      if (candidate.startsWith("/")) {
        safeSrc = resolveLightboxOriginUrl(candidate, expectedOrigin);
      } else {
        safeSrc = candidate;
      }
    } else if (rawUrl.startsWith("/")) {
      safeSrc = resolveLightboxOriginUrl(rawUrl, expectedOrigin);
    } else if (lower.startsWith("https://")) {
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== "https:" || parsed.username || parsed.password || !parsed.hostname) return null;
        safeSrc = parsed.href;
      } catch {
        return null;
      }
    }
  }
  if (!safeSrc) return null;
  if (!lower.startsWith("data:") && safeSrc.length > MAX_LIGHTBOX_URL_CHARS) return null;
  const dataMimeMatch = lower.startsWith("data:")
    ? /^data:(image\/(?:png|jpeg|webp|gif|avif));base64,/i.exec(rawUrl)
    : null;
  const resolvedMimeType = dataMimeMatch ? dataMimeMatch[1].toLowerCase() : "";
  const resolvedKind = payload.kind === "video" ? "video" : "image";
  return {
    kind: resolvedKind,
    src: safeSrc,
    filename: sanitizeLightboxFilename(payload.filename, {
      kind: resolvedKind,
      mimeType: resolvedMimeType,
      src: safeSrc,
    }),
    alt,
    label,
    caption,
  };
}

export function sanitizeRightPanelLightboxPayload(payload, { expectedOrigin = null } = {}) {
  if (!payload || typeof payload !== "object") return null;
  const rawGallery = Array.isArray(payload.items)
    ? payload.items
    : (Array.isArray(payload.images)
      ? payload.images
      : (Array.isArray(payload.gallery) ? payload.gallery : null));
  if (rawGallery && rawGallery.length > 0) {
    const rawRequestedIdx = typeof payload.index === "number" && Number.isFinite(payload.index)
      ? Math.floor(payload.index)
      : (typeof payload.activeIndex === "number" && Number.isFinite(payload.activeIndex)
        ? Math.floor(payload.activeIndex)
        : 0);
    const clampedRequestedIdx = Math.max(0, Math.min(rawGallery.length - 1, rawRequestedIdx));
    const windowStart = rawGallery.length > MAX_LIGHTBOX_GALLERY_ITEMS
      ? Math.max(
        0,
        Math.min(
          clampedRequestedIdx - Math.floor(MAX_LIGHTBOX_GALLERY_ITEMS / 2),
          rawGallery.length - MAX_LIGHTBOX_GALLERY_ITEMS,
        ),
      )
      : 0;
    const windowEnd = Math.min(rawGallery.length, windowStart + MAX_LIGHTBOX_GALLERY_ITEMS);
    const validItems = [];
    let validBeforeRequested = 0;
    for (let i = windowStart; i < windowEnd; i += 1) {
      const entry = rawGallery[i];
      const normalized = typeof entry === "string"
        ? sanitizeRightPanelLightboxItem({ src: entry }, { expectedOrigin })
        : sanitizeRightPanelLightboxItem(entry, { expectedOrigin });
      if (!normalized) continue;
      if (i < clampedRequestedIdx) {
        validBeforeRequested += 1;
      }
      validItems.push(normalized);
    }
    if (validItems.length > 1) {
      const safeIndex = Math.max(0, Math.min(validItems.length - 1, validBeforeRequested));
      const active = validItems[safeIndex];
      return {
        ...active,
        items: validItems,
        index: safeIndex,
      };
    }
    if (validItems.length === 1) {
      return validItems[0];
    }
    // Fall through to single-item fields if gallery entries were all invalid.
  }
  return sanitizeRightPanelLightboxItem(payload, { expectedOrigin });
}

export async function handleRightPanelMessage(event, {
  iframe = null,
  expectedOrigin = null,
  widgetId = null,
  chatKey = null,
  getContext = null,
  onReady = null,
  onState = null,
  onError = null,
  onOpenLightbox = null,
  onCloseLightbox = null,
  visible = true,
  openThreadHandler = undefined,
  resolveThreadId = null,
  voiceDockStore = null,
  pinnedStore = null,
  runtimeConfigStore = null,
  composerBridge = null,
  composerDeliver = deliverComposerMessage,
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
} = {}) {
  if (!event || !event.data || typeof event.data !== "object") return false;
  if (event.data.protocol !== WIDGET_PROTOCOL) return false;
  if (!iframe || !iframe.contentWindow || event.source !== iframe.contentWindow) return false;
  if (!expectedOrigin || event.origin !== expectedOrigin) return false;

  const { type } = event.data;
  const sourceWindow = iframe.contentWindow;
  const targetOrigin = expectedOrigin;

  if (type === "t3:widget_ready") {
    if (typeof onReady === "function") onReady(event.data);
    if (typeof getContext === "function") {
      postToPanel(sourceWindow, targetOrigin, getContext());
    }
    return true;
  }

  if (type === "t3:widget_state") {
    if (typeof onState === "function") onState(event.data);
    return true;
  }

  if (type === "t3:widget_error") {
    if (typeof onError === "function") onError(event.data);
    return true;
  }

  if (type === "t3:open_thread") {
    const resolver = resolveThreadId ?? getHostThreadIdResolver();
    const response = openThreadHandler === undefined
      ? executeOpenThreadRequest(event.data, undefined, { resolveThreadId: resolver })
      : executeOpenThreadRequest(event.data, openThreadHandler, { resolveThreadId: resolver });
    postToPanel(sourceWindow, targetOrigin, response);
    return true;
  }

  if (
    type === "t3:composer_submit" ||
    type === "t3:send_message" ||
    type === "t3:draft_message"
  ) {
    if (!claimComposerMessageEvent(event)) return true;
    const requestId = normaliseRequestId(event.data.requestId);
    const action = type === "t3:draft_message" ? "draft" : "send";
    let result;
    try {
      result = await composerDeliver({
        action,
        source: sourceWindow,
        data: event.data,
        owningChatKey: chatKey,
        composerBridge: composerBridge ?? getSharedComposerBridge(),
        documentImpl,
        windowImpl,
        openThread: openThreadHandler === undefined ? getHostOpenThreadHandler() : openThreadHandler,
        allowSilentCrossThread: true,
        resolveThreadId: resolveThreadId ?? getHostThreadIdResolver(),
      });
    } catch (err) {
      result = { ok: false, error: err?.message || "Delivery failed" };
    }
    postToPanel(
      sourceWindow,
      targetOrigin,
      buildComposerResultMessage({
        protocol: WIDGET_PROTOCOL,
        requestId,
        result,
      }),
    );
    return true;
  }

  if (type === "t3:voice_target") {
    const store = voiceDockStore ?? getVoiceDockStore();
    return Boolean(store?.handleVoiceTargetMessage?.(event.data, {
      iframeWindow: sourceWindow,
      origin: targetOrigin,
      chatKey,
      panelId: widgetId,
      widgetId,
      surface: "right-panel",
    }));
  }

  if (type === "t3:voice_request") {
    const store = voiceDockStore ?? getVoiceDockStore();
    const res = store?.handleVoiceRequestMessage?.(event.data, {
      iframeWindow: sourceWindow,
      origin: targetOrigin,
      chatKey,
      panelId: widgetId,
      widgetId,
      surface: "right-panel",
    });
    return Boolean(res?.handled);
  }

  if (type === "t3:pin_widget") {
    if (typeof chatKey !== "string" || !chatKey.trim()) return false;
    const trimmedChatKey = chatKey.trim();
    const rawUrl = event.data.url;
    if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
    const parsed = parseAllowedWidgetUrl(rawUrl);
    if (!parsed || parsed.origin !== expectedOrigin) return false;
    const targetId = resolveWidgetId(event.data) ?? "pinned-widget";
    const store = pinnedStore ?? getPinnedWidgetStore();
    const existing = store?.getForChat?.(trimmedChatKey)?.find?.((item) => item?.widgetId === targetId) ?? null;
    if (existing && (existing.kind !== "url" || existing.origin !== expectedOrigin)) {
      return false;
    }
    const configStore = runtimeConfigStore ?? getRuntimeConfigStore();
    const defaultWidgets = configStore?.getSnapshot?.() ?? [];
    if (Array.isArray(defaultWidgets)) {
      const matchingDefault = defaultWidgets.find((def) => def?.widgetId === targetId) ?? null;
      if (matchingDefault) {
        const parsedDefault = parseAllowedWidgetUrl(matchingDefault.url);
        if (!parsedDefault || parsedDefault.origin !== expectedOrigin) {
          return false;
        }
      }
    }
    let validatedAttentionFeed;
    if (event.data.attentionFeed !== undefined && event.data.attentionFeed !== null) {
      const feedRaw = event.data.attentionFeed;
      if (!feedRaw || typeof feedRaw !== "object" || Array.isArray(feedRaw)) return false;
      if (typeof feedRaw.url !== "string" || !feedRaw.url.trim()) return false;
      const parsedFeed = parseAllowedWidgetUrl(feedRaw.url);
      if (!parsedFeed || parsedFeed.origin !== expectedOrigin) return false;
      validatedAttentionFeed = { ...feedRaw, url: parsedFeed.url };
    }
    const sanitizedPayload = {
      ...event.data,
      url: parsed.url,
      html: undefined,
      attentionFeed: validatedAttentionFeed,
    };
    return Boolean(store?.pin?.(trimmedChatKey, sanitizedPayload));
  }

  if (type === "t3:unpin_widget") {
    if (typeof chatKey !== "string" || !chatKey.trim()) return false;
    const targetId = resolveWidgetId(event.data);
    if (!targetId) return false;
    const store = pinnedStore ?? getPinnedWidgetStore();
    const existing = store?.getForChat?.(chatKey.trim())?.find?.((item) => item?.widgetId === targetId) ?? null;
    if (!existing || existing.kind !== "url" || existing.origin !== expectedOrigin) {
      return false;
    }
    return Boolean(store?.unpin?.(chatKey.trim(), targetId));
  }

  if (type === "t3:open_lightbox") {
    if (typeof onOpenLightbox !== "function") return false;
    if (!visible) {
      postToPanel(sourceWindow, targetOrigin, {
        protocol: WIDGET_PROTOCOL,
        type: "t3:lightbox_state",
        open: false,
        error: "Panel is hidden",
      });
      return false;
    }
    const sanitized = sanitizeRightPanelLightboxPayload(event.data, { expectedOrigin });
    if (!sanitized) {
      postToPanel(sourceWindow, targetOrigin, {
        protocol: WIDGET_PROTOCOL,
        type: "t3:lightbox_state",
        open: false,
        error: "Invalid lightbox payload",
      });
      return false;
    }
    onOpenLightbox(sanitized);
    postToPanel(sourceWindow, targetOrigin, {
      protocol: WIDGET_PROTOCOL,
      type: "t3:lightbox_state",
      open: true,
    });
    return true;
  }

  if (type === "t3:close_lightbox") {
    if (typeof onCloseLightbox !== "function") return false;
    onCloseLightbox();
    postToPanel(sourceWindow, targetOrigin, {
      protocol: WIDGET_PROTOCOL,
      type: "t3:lightbox_state",
      open: false,
    });
    return true;
  }

  return false;
}

let cachedRemotePanels = null;
let pendingRemotePanelsPromise = null;

export function resetRightPanelsCacheForTests() {
  cachedRemotePanels = null;
  pendingRemotePanelsPromise = null;
  notifyRightPanelAvailability();
}

function fetchConfiguredRemotePanels() {
  if (Array.isArray(cachedRemotePanels)) {
    return Promise.resolve(cachedRemotePanels);
  }
  if (typeof globalThis.fetch !== "function") {
    return Promise.resolve([]);
  }
  if (!pendingRemotePanelsPromise) {
    pendingRemotePanelsPromise = globalThis.fetch(RUNTIME_CONFIG_PATH, { cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((payload) => {
        const remote = payload ? extractRightPanelsFromPayload(payload) : [];
        cachedRemotePanels = remote;
        notifyRightPanelAvailability();
        return remote;
      })
      .catch(() => {
        pendingRemotePanelsPromise = null;
        return [];
      });
  }
  return pendingRemotePanelsPromise;
}

setHostRightPanelBridge({
  open: openRightPanelDeepLink,
  isAvailable: isRightPanelAvailableForOrigin,
  subscribe: subscribeRightPanelAvailability,
});

export function useConfiguredRightPanels({
  React,
  threadTitle = null,
  explicitPanels = null,
} = {}) {
  const [fetchedPanels, setFetchedPanels] = React.useState(() =>
    Array.isArray(explicitPanels)
      ? mergeRightPanelLists(explicitPanels)
      : mergeRightPanelLists(cachedRemotePanels ?? [], loadRightPanelsFromGlobals()),
  );
  const [loaded, setLoaded] = React.useState(() =>
    Array.isArray(explicitPanels) || Array.isArray(cachedRemotePanels) || typeof globalThis.fetch !== "function",
  );

  React.useEffect(() => {
    if (Array.isArray(explicitPanels)) {
      setFetchedPanels(mergeRightPanelLists(explicitPanels));
      setLoaded(true);
      return;
    }
    let cancelled = false;
    const basePanels = loadRightPanelsFromGlobals();
    if (Array.isArray(cachedRemotePanels)) {
      setFetchedPanels(mergeRightPanelLists(cachedRemotePanels, basePanels));
      setLoaded(true);
      return;
    }
    fetchConfiguredRemotePanels().then((remote) => {
      if (cancelled) return;
      if (Array.isArray(remote) && remote.length > 0) {
        setFetchedPanels(mergeRightPanelLists(remote, loadRightPanelsFromGlobals()));
      }
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [explicitPanels]);

  const scope = deriveWidgetScope({ threadTitle });
  const visiblePanels = React.useMemo(
    () => filterRightPanelsByScope(fetchedPanels, scope),
    [fetchedPanels, scope],
  );

  return React.useMemo(
    () => ({
      scope,
      loaded,
      allPanels: fetchedPanels,
      visiblePanels,
    }),
    [scope, loaded, fetchedPanels, visiblePanels],
  );
}

function isSafeRightPanelIconUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  return trimmed.length > 0 && SAFE_ICON_URL_PATTERN.test(trimmed);
}

export function resolveRightPanelIconUrl(panel, configuredPanels = null) {
  if (!panel || typeof panel !== "object") return null;

  const targetId = typeof panel.panelId === "string" && panel.panelId
    ? panel.panelId
    : typeof panel.id === "string"
      ? panel.id.replace(/^custom-panel:/, "")
      : null;
  let configured = null;
  if (targetId) {
    const list = Array.isArray(configuredPanels)
      ? configuredPanels
      : mergeRightPanelLists(cachedRemotePanels ?? [], loadRightPanelsFromGlobals());
    configured = list.find((entry) => entry.id === targetId) ?? null;
  }

  if (configured) {
    if (isSafeRightPanelIconUrl(configured.iconUrl)) return configured.iconUrl.trim();
    if (isSafeRightPanelIconUrl(configured.icon)) return configured.icon.trim();
  }
  if (isSafeRightPanelIconUrl(panel.iconUrl)) return panel.iconUrl.trim();
  if (isSafeRightPanelIconUrl(panel.icon)) return panel.icon.trim();

  const urlSource = (configured && typeof configured.url === "string" && configured.url.trim())
    ? configured.url.trim()
    : (typeof panel.url === "string" && panel.url.trim() ? panel.url.trim() : null);
  if (urlSource) {
    try {
      const parsed = new URL(urlSource);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return `${parsed.origin}/favicon.svg`;
      }
    } catch {
      // Fall back to default SVG icon.
    }
  }
  return null;
}

function renderDefaultRightPanelSvg(jsxs, jsx, className, style = undefined) {
  return jsxs("svg", {
    xmlns: "http://www.w3.org/2000/svg",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    className,
    ...(style ? { style } : {}),
    children: [
      jsx("rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }),
      jsx("path", { d: "M15 3v18" }),
      jsx("path", { d: "M8 9h3" }),
      jsx("path", { d: "M8 14h3" }),
    ],
  });
}

export function createRightPanelSurfaceIcon(jsxs, jsx, boundPanel = null) {
  return function RightPanelSurfaceIcon(props = {}) {
    const className = props?.className ?? "size-4 shrink-0";
    const iconUrl = resolveRightPanelIconUrl(props?.panel ?? boundPanel, props?.configuredPanels ?? null);
    if (iconUrl) {
      return jsxs("span", {
        className: "inline-flex items-center justify-center shrink-0",
        "aria-hidden": true,
        children: [
          jsx("img", {
            src: iconUrl,
            alt: "",
            "aria-hidden": true,
            decoding: "async",
            referrerPolicy: "no-referrer",
            className: `${className} rounded-[3px] object-contain`,
            onError: (event) => {
              const img = event?.currentTarget;
              if (!img) return;
              img.style.display = "none";
              if (img.nextElementSibling) {
                img.nextElementSibling.style.display = "";
              }
            },
          }),
          renderDefaultRightPanelSvg(jsxs, jsx, className, { display: "none" }),
        ],
      });
    }
    return renderDefaultRightPanelSvg(jsxs, jsx, className);
  };
}

const cachedPanelIconComponents = new Map();

export function getRightPanelIconComponent(jsxs, jsx, panel) {
  const iconUrl = resolveRightPanelIconUrl(panel);
  const key = `${panel?.id ?? ""}\0${iconUrl ?? ""}`;
  let comp = cachedPanelIconComponents.get(key);
  if (!comp) {
    comp = createRightPanelSurfaceIcon(jsxs, jsx, panel);
    if (cachedPanelIconComponents.size > 64) {
      cachedPanelIconComponents.clear();
    }
    cachedPanelIconComponents.set(key, comp);
  }
  return comp;
}

const EMPTY_PINNED_WIDGETS = Object.freeze([]);

export function RightPanelSurfaceFrame({
  React,
  jsx,
  createPortal = null,
  surface = null,
  visible = true,
  chatKey = null,
  environmentId = null,
  threadId = null,
  workspacePath = null,
  projectKey = null,
  projectName = null,
  threadTitle = null,
  threadTitles: explicitThreadTitles = null,
  threadShellsAtom = null,
  useAtomValue = null,
  theme = null,
  themeStore = getThemeStore(),
  voiceDockStore = getVoiceDockStore(),
  pinnedStore = getPinnedWidgetStore(),
  panels = null,
  panelsLoaded = false,
} = {}) {
  const panelId = surface?.panelId ?? null;
  const panelList = Array.isArray(panels) && panels.length > 0
    ? panels
    : mergeRightPanelLists(cachedRemotePanels ?? [], loadRightPanelsFromGlobals());
  const matchedPanel = panelList.find((p) => p.id === panelId) ?? null;
  const fallbackSurfacePanel = !matchedPanel && surface && typeof surface.url === "string" && surface.url.trim()
    ? validateRightPanelEntry({
      id: panelId ?? surface.id ?? "custom-panel",
      title: surface.title ?? panelId ?? "Panel",
      url: surface.url,
      iconUrl: surface.iconUrl,
      // Unconfigured/restored fallback surfaces must never receive widget-protocol
      // privileges (no embed origin, no t3:context, no message bridge).
      navigationMode: "direct",
    })
    : null;
  const activePanel = matchedPanel ?? fallbackSurfacePanel;

  const subscribeTheme = typeof React.useCallback === "function"
    ? React.useCallback((listener) => themeStore.subscribe(listener), [themeStore])
    : (listener) => themeStore.subscribe(listener);
  const getThemeSnapshot = typeof React.useCallback === "function"
    ? React.useCallback(
      () => `${themeStore.getSnapshot()}:${themeStore.getRevision?.() ?? 0}`,
      [themeStore],
    )
    : () => `${themeStore.getSnapshot()}:${themeStore.getRevision?.() ?? 0}`;
  const storeThemeSnapshot = typeof React.useSyncExternalStore === "function"
    ? React.useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeSnapshot)
    : `${themeStore.getSnapshot()}:${themeStore.getRevision?.() ?? 0}`;
  const storeTheme = storeThemeSnapshot.startsWith("light:") ? "light" : "dark";

  const subscribePinned = typeof React.useCallback === "function"
    ? React.useCallback((listener) => (pinnedStore?.subscribe ? pinnedStore.subscribe(listener) : () => {}), [pinnedStore])
    : (listener) => (pinnedStore?.subscribe ? pinnedStore.subscribe(listener) : () => {});
  const getPinnedSnapshot = typeof React.useCallback === "function"
    ? React.useCallback(
      () => (chatKey && pinnedStore?.getForChat ? pinnedStore.getForChat(chatKey) : EMPTY_PINNED_WIDGETS),
      [pinnedStore, chatKey],
    )
    : () => (chatKey && pinnedStore?.getForChat ? pinnedStore.getForChat(chatKey) : EMPTY_PINNED_WIDGETS);
  const pinnedWidgets = typeof React.useSyncExternalStore === "function"
    ? React.useSyncExternalStore(subscribePinned, getPinnedSnapshot, getPinnedSnapshot)
    : getPinnedSnapshot();
  const pinnedWidgetIds = Array.isArray(pinnedWidgets)
    ? pinnedWidgets.map((item) => item?.widgetId).filter((id) => typeof id === "string" && id.length > 0)
    : [];
  const pinnedWidgetIdsKey = pinnedWidgetIds.join("\0");

  const iframeRef = React.useRef(null);
  const iframeWindowRef = React.useRef(null);
  const setIframeEl = typeof React.useCallback === "function"
    ? React.useCallback((el) => {
      iframeRef.current = el;
      if (el?.contentWindow) {
        iframeWindowRef.current = el.contentWindow;
      }
    }, [])
    : (el) => {
      iframeRef.current = el;
      if (el?.contentWindow) {
        iframeWindowRef.current = el.contentWindow;
      }
    };
  const mountUrlRef = React.useRef(new Map());
  const activeOriginRef = React.useRef(null);
  const frameLoadedRef = React.useRef(false);
  const widgetReadyRef = React.useRef(false);
  const lastWidgetDeepLinkRef = React.useRef(null);
  const isDirectMode = activePanel?.navigationMode === "direct";
  const isWidgetProtocolPanel = isWidgetProtocolRightPanel(activePanel, null);
  const currentFrameKey = activePanel ? panelFrameKey(chatKey, activePanel.id) : null;
  const [frameBootstrapping, setFrameBootstrapping] = typeof React.useState === "function"
    ? React.useState(() => Boolean(activePanel && !isDirectMode))
    : [false, () => {}];
  const [frameBootstrapTimedOut, setFrameBootstrapTimedOut] = typeof React.useState === "function"
    ? React.useState(false)
    : [false, () => {}];
  const [frameLoadError, setFrameLoadError] = typeof React.useState === "function"
    ? React.useState(false)
    : [false, () => {}];
  const [widgetReloadNonce, setWidgetReloadNonce] = typeof React.useState === "function"
    ? React.useState(0)
    : [0, () => {}];
  const [lightbox, setLightbox] = typeof React.useState === "function"
    ? React.useState(null)
    : [null, () => {}];
  const [lightboxObjectUrl, setLightboxObjectUrl] = typeof React.useState === "function"
    ? React.useState(null)
    : [null, () => {}];
  const [lightboxZoom, setLightboxZoom] = typeof React.useState === "function"
    ? React.useState(() => createInitialZoomState())
    : [createInitialZoomState(), () => {}];
  const [lightboxPanning, setLightboxPanning] = typeof React.useState === "function"
    ? React.useState(false)
    : [false, () => {}];
  const lightboxDialogRef = React.useRef(null);
  const lightboxCloseBtnRef = React.useRef(null);
  const lightboxViewportRef = React.useRef(null);
  const lightboxImgRef = React.useRef(null);
  const lightboxZoomRef = React.useRef(lightboxZoom);
  const lightboxPanDragRef = React.useRef(null);
  const lightboxSuppressBackdropClickRef = React.useRef(false);
  const lightboxClickZoomedAtRef = React.useRef(0);
  const lightboxPrevFocusRef = React.useRef(null);
  const lightboxOpenRef = React.useRef(false);
  lightboxZoomRef.current = lightboxZoom;
  const visibleRef = React.useRef(visible);
  visibleRef.current = visible;
  const bootstrapClearTimerRef = React.useRef(null);
  const bootstrapHardTimerRef = React.useRef(null);
  const clearBootstrapTimers = typeof React.useCallback === "function"
    ? React.useCallback(() => {
      if (bootstrapClearTimerRef.current !== null) {
        clearTimeout(bootstrapClearTimerRef.current);
        bootstrapClearTimerRef.current = null;
      }
      if (bootstrapHardTimerRef.current !== null) {
        clearTimeout(bootstrapHardTimerRef.current);
        bootstrapHardTimerRef.current = null;
      }
    }, [])
    : () => {};
  const finishFrameBootstrap = typeof React.useCallback === "function"
    ? React.useCallback(() => {
      clearBootstrapTimers();
      setFrameBootstrapping(false);
      setFrameBootstrapTimedOut(false);
      setFrameLoadError(false);
    }, [clearBootstrapTimers])
    : () => {};
  const scheduleFrameBootstrapClear = typeof React.useCallback === "function"
    ? React.useCallback((delayMs) => {
      if (bootstrapClearTimerRef.current !== null) {
        clearTimeout(bootstrapClearTimerRef.current);
      }
      bootstrapClearTimerRef.current = setTimeout(() => {
        bootstrapClearTimerRef.current = null;
        finishFrameBootstrap();
      }, delayMs);
      bootstrapClearTimerRef.current?.unref?.();
    }, [finishFrameBootstrap])
    : () => {};
  const startFrameBootstrap = typeof React.useCallback === "function"
    ? React.useCallback((maxMs = WIDGET_BOOTSTRAP_TIMEOUT_MS, { timeoutAsError = false } = {}) => {
      clearBootstrapTimers();
      setFrameBootstrapping(true);
      setFrameBootstrapTimedOut(false);
      setFrameLoadError(false);
      bootstrapHardTimerRef.current = setTimeout(() => {
        bootstrapHardTimerRef.current = null;
        if (timeoutAsError) {
          // Keep the iframe masked while waiting on a widget-protocol panel so
          // an unhydrated "Question details are unavailable" frame is never exposed.
          setFrameBootstrapTimedOut(true);
          return;
        }
        setFrameBootstrapping(false);
      }, maxMs);
      bootstrapHardTimerRef.current?.unref?.();
    }, [clearBootstrapTimers])
    : () => {};
  const retryWidgetFrame = typeof React.useCallback === "function"
    ? React.useCallback(() => {
      frameLoadedRef.current = false;
      widgetReadyRef.current = false;
      const pendingNav = currentFrameKey ? pendingRightPanelDeepLinks.get(currentFrameKey) : null;
      const lastNav = lastWidgetDeepLinkRef.current;
      const retryNav = (
        pendingNav
        && pendingNav.navigationMode !== "direct"
        && pendingNav.origin === activeOriginRef.current
      )
        ? pendingNav
        : (
          lastNav
          && lastNav.frameKey === currentFrameKey
          && lastNav.origin === activeOriginRef.current
            ? lastNav
            : null
        );
      if (activePanel && currentFrameKey && retryNav) {
        const cacheKey = `${activePanel.id}\0${activePanel.url}`;
        mountUrlRef.current.delete(cacheKey);
        lastWidgetDeepLinkRef.current = {
          frameKey: currentFrameKey,
          path: retryNav.path,
          url: retryNav.url,
          origin: retryNav.origin,
        };
        pendingRightPanelDeepLinks.set(currentFrameKey, {
          path: retryNav.path,
          url: retryNav.url,
          origin: retryNav.origin,
          appliedToSrc: false,
        });
      }
      setFrameBootstrapTimedOut(false);
      setFrameLoadError(false);
      setFrameBootstrapping(true);
      setWidgetReloadNonce((n) => n + 1);
    }, [activePanel?.id, activePanel?.url, currentFrameKey])
    : () => {};
  const [directNavState, setDirectNavState] = typeof React.useState === "function"
    ? React.useState(null)
    : [null, () => {}];
  const activeDirectUrl = isDirectMode && directNavState && directNavState.frameKey === currentFrameKey
    ? directNavState.url
    : null;
  const activeDirectNonce = isDirectMode && directNavState && directNavState.frameKey === currentFrameKey
    ? (directNavState.nonce ?? 0)
    : 0;
  const [directNavCount, setDirectNavCount] = typeof React.useState === "function"
    ? React.useState(0)
    : [0, () => {}];
  const directLoadCountRef = React.useRef(0);
  const directInPlaceReloadRef = React.useRef(false);
  const directReloadArmCleanupRef = React.useRef(null);
  const [directInFrameNavigated, setDirectInFrameNavigated] = typeof React.useState === "function"
    ? React.useState(false)
    : [false, () => {}];

  const scope = deriveWidgetScope({ threadTitle });
  const effectiveProjectKey = deriveProjectKey(projectKey, workspacePath) ?? projectName ?? null;
  const effectiveTheme = theme === "light" || theme === "dark"
    ? theme
    : storeTheme === "light" ? "light" : "dark";

  const liveThreadShells = typeof useAtomValue === "function" && threadShellsAtom
    ? useAtomValue(threadShellsAtom)
    : null;
  const activePanelOrigin = activePanel && activePanel.navigationMode !== "direct"
    ? (parseAllowedWidgetUrl(activePanel.url)?.origin ?? null)
    : null;
  const allowThreadTitles = Boolean(
    activePanel && isTrustedMomentoRightPanel(activePanel, { resolvedOrigin: activePanelOrigin }),
  );
  const {
    resolvedThreadTitles,
    resolvedThreadTitlesSignature,
  } = React.useMemo(() => {
    if (!allowThreadTitles) {
      return { resolvedThreadTitles: null, resolvedThreadTitlesSignature: "" };
    }
    const base = explicitThreadTitles && typeof explicitThreadTitles === "object"
      ? sanitiseRightPanelThreadTitles(explicitThreadTitles)
      : buildRightPanelThreadTitlesMap(liveThreadShells);
    const trimmedTitle = typeof threadTitle === "string" ? threadTitle.trim() : "";
    const needsChatKey = Boolean(
      trimmedTitle
      && chatKey
      && chatKey !== "__proto__"
      && chatKey !== "constructor"
      && chatKey !== "prototype"
      && !isOpaqueOrMatchingIdTitle(chatKey, trimmedTitle)
      && !(base && Object.prototype.hasOwnProperty.call(base, chatKey)),
    );
    const needsThreadId = Boolean(
      trimmedTitle
      && threadId
      && threadId !== "__proto__"
      && threadId !== "constructor"
      && threadId !== "prototype"
      && !isOpaqueOrMatchingIdTitle(threadId, trimmedTitle)
      && !(base && Object.prototype.hasOwnProperty.call(base, threadId)),
    );
    let safe = base;
    if (needsChatKey || needsThreadId) {
      const merged = base ? { ...base } : {};
      if (needsChatKey) merged[chatKey] = trimmedTitle;
      if (needsThreadId) merged[threadId] = trimmedTitle;
      PRE_SANITISED_RIGHT_PANEL_TITLES.add(merged);
      safe = merged;
    }
    return {
      resolvedThreadTitles: safe,
      resolvedThreadTitlesSignature: getRightPanelTitlesSignature(safe),
    };
  }, [allowThreadTitles, explicitThreadTitles, liveThreadShells, chatKey, threadId, threadTitle]);

  const currentContext = React.useMemo(() => {
    const cssVars = readHostThemeCssVars();
    return buildRightPanelContextMessage({
      widgetId: activePanel?.id ?? panelId ?? null,
      scope,
      projectKey: effectiveProjectKey,
      threadId: threadId ?? null,
      threadTitle: allowThreadTitles ? (threadTitle ?? null) : null,
      threadTitles: allowThreadTitles ? resolvedThreadTitles : null,
      theme: effectiveTheme,
      pinnedWidgetIds,
      cssVars,
    });
  }, [activePanel?.id, panelId, scope, effectiveProjectKey, threadId, threadTitle, allowThreadTitles, resolvedThreadTitlesSignature, effectiveTheme, storeThemeSnapshot, pinnedWidgetIdsKey]);

  const resolvedPanel = React.useMemo(() => {
    if (!activePanel) return null;
    const frameKey = panelFrameKey(chatKey, activePanel.id);
    const pending = pendingRightPanelDeepLinks.get(frameKey) ?? null;
    if (isDirectMode) {
      const baseParsed = resolveRightPanelUrl(activePanel, {
        scope,
        projectKey: effectiveProjectKey,
        projectName,
        threadId,
        environmentId,
        chatKey,
        theme: effectiveTheme,
      });
      if (!baseParsed) return null;
      const pendingDirectUrl = !activeDirectUrl && pending && pending.origin === baseParsed.origin
        ? pending.url
        : null;
      if (pendingDirectUrl && pending) {
        pending.appliedToSrc = true;
      }
      const targetParsed = resolveRightPanelUrl(activePanel, {
        scope,
        projectKey: effectiveProjectKey,
        projectName,
        threadId,
        environmentId,
        chatKey,
        theme: effectiveTheme,
        directUrl: activeDirectUrl ?? pendingDirectUrl ?? null,
      });
      if (!targetParsed) return null;
      return {
        url: targetParsed.url,
        baseUrl: baseParsed.url,
        origin: targetParsed.origin,
      };
    }
    const parsed = resolveRightPanelUrl(activePanel, {
      scope,
      projectKey: effectiveProjectKey,
      projectName,
      threadId,
      environmentId,
      chatKey,
      theme: effectiveTheme,
      deepLink: pending ? pending.path : null,
    });
    if (!parsed) return null;
    const cacheKey = `${activePanel.id}\0${activePanel.url}`;
    if (!mountUrlRef.current.has(cacheKey)) {
      mountUrlRef.current.set(cacheKey, parsed.url);
      if (pending && pending.origin === parsed.origin) {
        pending.appliedToSrc = true;
      }
    }
    return {
      url: mountUrlRef.current.get(cacheKey),
      origin: parsed.origin,
    };
  }, [activePanel?.id, activePanel?.url, isDirectMode, activeDirectUrl, chatKey, widgetReloadNonce]);

  activeOriginRef.current = resolvedPanel?.origin ?? null;

  React.useEffect(() => {
    if (!activePanel || isDirectMode) {
      finishFrameBootstrap();
      return undefined;
    }
    startFrameBootstrap(WIDGET_BOOTSTRAP_TIMEOUT_MS, { timeoutAsError: isWidgetProtocolPanel });
    return () => {
      clearBootstrapTimers();
    };
  }, [activePanel?.id, activePanel?.url, isDirectMode, isWidgetProtocolPanel, widgetReloadNonce, startFrameBootstrap, finishFrameBootstrap, clearBootstrapTimers]);

  React.useEffect(() => {
    if (!activePanel || !chatKey) return;
    const key = panelFrameKey(chatKey, activePanel.id);
    const entry = {
      getWindow: () => iframeRef.current?.contentWindow ?? iframeWindowRef.current ?? null,
      getOrigin: () => activeOriginRef.current,
      isLoaded: () => frameLoadedRef.current,
      notifyNavigateStart: !isDirectMode
        ? (navTarget = null) => {
          if (navTarget && typeof navTarget.path === "string" && navTarget.origin === activeOriginRef.current) {
            lastWidgetDeepLinkRef.current = {
              frameKey: key,
              path: navTarget.path,
              url: navTarget.url,
              origin: navTarget.origin,
            };
          }
          // Shield warm widget navigation (e.g. Momento panel switching deep link)
          // against a transient frame-0 unavailable flash while the embed fetches
          // the newly navigated question details.
          // Before the first t3:widget_ready (cold boot), keep the mask active until
          // t3:widget_ready (or the 15s safety timeout). Once t3:widget_ready has
          // already been received for this mounted iframe, cached widgets render the
          // next question without emitting a second t3:widget_ready, so clear the
          // brief transition mask after the short settle window.
          if (isWidgetProtocolPanel && !widgetReadyRef.current) {
            startFrameBootstrap(WIDGET_BOOTSTRAP_TIMEOUT_MS, { timeoutAsError: true });
            return;
          }
          startFrameBootstrap(450);
          scheduleFrameBootstrapClear(180);
        }
        : null,
      navigate: isDirectMode
        ? (nextUrl) => {
          if (typeof nextUrl !== "string" || !nextUrl.trim()) return;
          const parsedNext = parseAllowedWidgetUrl(nextUrl.trim());
          if (!parsedNext || parsedNext.origin !== activeOriginRef.current) return;
          directLoadCountRef.current = 0;
          setDirectInFrameNavigated(false);
          setDirectNavState((prev) => ({
            frameKey: key,
            url: parsedNext.url,
            nonce: (prev?.nonce ?? 0) + 1,
          }));
          setDirectNavCount((c) => c + 1);
        }
        : null,
    };
    warmRightPanelFrames.set(key, entry);
    if (isDirectMode) {
      const pending = pendingRightPanelDeepLinks.get(key) ?? null;
      if (pending && pending.origin === activeOriginRef.current) {
        pendingRightPanelDeepLinks.delete(key);
        directLoadCountRef.current = 0;
        setDirectInFrameNavigated(false);
        setDirectNavState((prev) => ({
          frameKey: key,
          url: pending.url,
          nonce: (prev?.nonce ?? 0) + 1,
        }));
      }
    }
    return () => {
      if (warmRightPanelFrames.get(key) === entry) {
        warmRightPanelFrames.delete(key);
      }
      pendingRightPanelDeepLinks.delete(key);
      frameLoadedRef.current = false;
      widgetReadyRef.current = false;
      if (lastWidgetDeepLinkRef.current?.frameKey === key) {
        lastWidgetDeepLinkRef.current = null;
      }
    };
  }, [chatKey, activePanel?.id, isDirectMode, isWidgetProtocolPanel]);

  React.useEffect(() => {
    if (isDirectMode) return;
    if (!visible || !activePanel || !resolvedPanel) return;
    const frame = iframeRef.current;
    if (!frame?.contentWindow) return;
    postToPanel(frame.contentWindow, resolvedPanel.origin, currentContext);
  }, [isDirectMode, visible, activePanel?.id, resolvedPanel?.origin, currentContext]);

  const currentContextRef = React.useRef(currentContext);
  currentContextRef.current = currentContext;

  React.useEffect(() => {
    if (isDirectMode) return;
    if (!activePanel || !resolvedPanel) return;
    const onMessage = (event) => {
      const frame = iframeRef.current;
      if (frame?.contentWindow) iframeWindowRef.current = frame.contentWindow;
      void handleRightPanelMessage(event, {
        iframe: frame,
        expectedOrigin: activeOriginRef.current,
        widgetId: activePanel.id,
        chatKey,
        getContext: () => currentContextRef.current,
        onReady: () => {
          widgetReadyRef.current = true;
          // Give the embedded panel one settle window (~120ms) after t3:widget_ready
          // so its initial deep-link fetch transitions out of frame-0 render before
          // revealing the iframe.
          scheduleFrameBootstrapClear(120);
        },
        onState: () => {
          finishFrameBootstrap();
        },
        onError: () => {
          finishFrameBootstrap();
        },
        onOpenLightbox: (payload) => {
          if (!visibleRef.current) return;
          setLightbox(payload);
        },
        onCloseLightbox: () => {
          setLightbox(null);
        },
        visible: visibleRef.current,
        resolveThreadId: getHostThreadIdResolver(),
        voiceDockStore,
        pinnedStore,
      });
    };
    globalThis.window?.addEventListener("message", onMessage);
    return () => {
      globalThis.window?.removeEventListener("message", onMessage);
    };
  }, [isDirectMode, activePanel?.id, resolvedPanel?.origin, chatKey, voiceDockStore, pinnedStore, scheduleFrameBootstrapClear, finishFrameBootstrap]);

  React.useEffect(() => () => {
    if (typeof directReloadArmCleanupRef.current === "function") {
      directReloadArmCleanupRef.current();
      directReloadArmCleanupRef.current = null;
    }
    const win = iframeWindowRef.current ?? iframeRef.current?.contentWindow ?? null;
    iframeWindowRef.current = null;
    voiceDockStore?.clearTargetForIframe?.(win, { reason: "unmount" });
  }, [voiceDockStore]);

  React.useEffect(() => () => {
    directInPlaceReloadRef.current = false;
    if (typeof directReloadArmCleanupRef.current === "function") {
      directReloadArmCleanupRef.current();
      directReloadArmCleanupRef.current = null;
    }
  }, [isDirectMode, currentFrameKey]);

  const reloadDirectFrameImpl = () => {
    const win = iframeRef.current?.contentWindow ?? null;
    if (win) {
      try {
        const loc = win.location;
        if (typeof loc?.reload === "function") {
          directInPlaceReloadRef.current = true;
          loc.reload();
          return;
        }
      } catch {
        // Cross-origin SecurityError: browsers forbid reloading or reading a
        // cross-origin iframe's location directly, so remounting effectiveUrl
        // (resolvedPanel.url, never baseUrl) is the only supported fallback.
        directInPlaceReloadRef.current = false;
      }
    }
    directInPlaceReloadRef.current = false;
    directLoadCountRef.current = 0;
    setDirectInFrameNavigated(false);
    setDirectNavCount((c) => c + 1);
  };
  const reloadDirectFrame = typeof React.useCallback === "function"
    ? React.useCallback(reloadDirectFrameImpl, [])
    : reloadDirectFrameImpl;

  const armDirectReturnReload = typeof React.useCallback === "function"
    ? React.useCallback(() => {
      if (typeof directReloadArmCleanupRef.current === "function") {
        directReloadArmCleanupRef.current();
        directReloadArmCleanupRef.current = null;
      }
      const win = globalThis.window;
      if (!win || typeof win.addEventListener !== "function" || typeof win.removeEventListener !== "function") {
        return;
      }
      const doc = globalThis.document ?? null;
      let leftTab = false;
      let fired = false;
      let blurCheckTimer = null;

      const cancelPendingBlurCheck = () => {
        if (blurCheckTimer !== null) {
          clearTimeout(blurCheckTimer);
          blurCheckTimer = null;
        }
      };

      const isFocusInsideIframeOrDoc = () => {
        if (!doc) return false;
        const active = doc.activeElement;
        if (iframeRef.current && active === iframeRef.current) {
          return true;
        }
        if (active && String(active.tagName ?? "").toUpperCase() === "IFRAME") {
          return true;
        }
        if (typeof doc.hasFocus === "function" && doc.hasFocus()) {
          return true;
        }
        return false;
      };

      const disarm = () => {
        cancelPendingBlurCheck();
        win.removeEventListener("blur", onBlur);
        win.removeEventListener("focus", onReturn);
        if (doc && typeof doc.removeEventListener === "function") {
          doc.removeEventListener("visibilitychange", onVisibilityChange);
        }
        if (directReloadArmCleanupRef.current === disarm) {
          directReloadArmCleanupRef.current = null;
        }
      };

      const onBlur = () => {
        if (isFocusInsideIframeOrDoc()) {
          cancelPendingBlurCheck();
          return;
        }
        // In Firefox, moving focus into an iframe (or back to the toolbar)
        // transiently fires window blur while document.activeElement is BODY
        // and document.hasFocus() is false. Defer the departure check by one
        // macrotask so focus settles before marking a genuine departure.
        cancelPendingBlurCheck();
        blurCheckTimer = setTimeout(() => {
          blurCheckTimer = null;
          if (fired) return;
          if (doc?.visibilityState === "hidden") {
            leftTab = true;
            return;
          }
          if (isFocusInsideIframeOrDoc()) {
            return;
          }
          leftTab = true;
        }, 0);
      };

      const triggerOnce = () => {
        if (fired || !leftTab) return;
        fired = true;
        disarm();
        reloadDirectFrame();
      };

      const onReturn = () => {
        cancelPendingBlurCheck();
        triggerOnce();
      };

      const onVisibilityChange = () => {
        if (doc?.visibilityState === "hidden") {
          cancelPendingBlurCheck();
          leftTab = true;
          return;
        }
        if (doc?.visibilityState === "visible") {
          cancelPendingBlurCheck();
          triggerOnce();
        }
      };

      directReloadArmCleanupRef.current = disarm;
      win.addEventListener("blur", onBlur);
      win.addEventListener("focus", onReturn);
      if (doc && typeof doc.addEventListener === "function") {
        doc.addEventListener("visibilitychange", onVisibilityChange);
      }
    }, [reloadDirectFrame])
    : () => {};

  // All lightbox hooks MUST stay above every early return (React 19 hook-order invariant).
  const lightboxHasGallery = Boolean(Array.isArray(lightbox?.items) && lightbox.items.length > 1);
  const lightboxIndex = lightboxHasGallery
    ? Math.max(0, Math.min(lightbox.items.length - 1, Math.floor(Number.isFinite(lightbox.index) ? lightbox.index : 0)))
    : 0;
  const activeLightboxItem = lightboxHasGallery ? lightbox.items[lightboxIndex] : lightbox;
  const isLightboxOpen = Boolean(activeLightboxItem);
  const activeLightboxBlob = activeLightboxItem?.blob ?? null;

  React.useEffect(() => {
    setLightbox(null);
  }, [chatKey]);

  React.useEffect(() => {
    if (!visible || !activePanel || !resolvedPanel || isDirectMode) {
      setLightbox(null);
    }
  }, [visible, chatKey, activePanel?.id, resolvedPanel?.origin, isDirectMode]);

  React.useEffect(() => {
    if (!activeLightboxBlob) {
      setLightboxObjectUrl(null);
      return undefined;
    }
    const urlApi = globalThis?.URL;
    if (!urlApi || typeof urlApi.createObjectURL !== "function") {
      setLightboxObjectUrl(null);
      return undefined;
    }
    const objectUrl = urlApi.createObjectURL(activeLightboxBlob);
    setLightboxObjectUrl(objectUrl);
    return () => {
      if (typeof urlApi.revokeObjectURL === "function") {
        try {
          urlApi.revokeObjectURL(objectUrl);
        } catch {
          // Ignore revoke errors during teardown.
        }
      }
    };
  }, [activeLightboxBlob]);

  React.useEffect(() => {
    const wasOpen = lightboxOpenRef.current;
    lightboxOpenRef.current = isLightboxOpen;
    const dlg = lightboxDialogRef.current;
    if (isLightboxOpen && !wasOpen) {
      lightboxPrevFocusRef.current = globalThis?.document?.activeElement ?? null;
    }
    if (isLightboxOpen) {
      if (dlg && !dlg.open && typeof dlg.showModal === "function") {
        try {
          dlg.showModal();
        } catch {
          // Best-effort top-layer modal promotion.
        }
      }
      if (!wasOpen) {
        lightboxCloseBtnRef.current?.focus?.();
      }
    } else if (!isLightboxOpen && wasOpen) {
      lightboxSuppressBackdropClickRef.current = false;
      if (dlg && dlg.open && typeof dlg.close === "function") {
        try {
          dlg.close();
        } catch {
          // Best-effort modal teardown.
        }
      }
      const prevEl = lightboxPrevFocusRef.current;
      lightboxPrevFocusRef.current = null;
      if (prevEl && prevEl.isConnected !== false && typeof prevEl.focus === "function") {
        try {
          prevEl.focus();
        } catch {
          // Best-effort focus restore.
        }
      }
    }
    return () => {
      if (dlg && dlg.open && typeof dlg.close === "function") {
        try {
          dlg.close();
        } catch {
          // Best-effort modal teardown.
        }
      }
    };
  }, [isLightboxOpen]);

  const resetLightboxZoom = typeof React.useCallback === "function"
    ? React.useCallback(() => {
      const initial = createInitialZoomState();
      lightboxZoomRef.current = initial;
      lightboxPanDragRef.current = null;
      lightboxSuppressBackdropClickRef.current = false;
      lightboxClickZoomedAtRef.current = 0;
      setLightboxPanning(false);
      setLightboxZoom(initial);
    }, [])
    : () => {};

  const stepLightboxGallery = (delta, event) => {
    event?.stopPropagation?.();
    event?.preventDefault?.();
    setLightbox((prev) => {
      if (!prev || !Array.isArray(prev.items) || prev.items.length <= 1) return prev;
      const len = prev.items.length;
      const cur = typeof prev.index === "number" && Number.isFinite(prev.index) ? Math.floor(prev.index) : 0;
      const nextIdx = ((cur + delta) % len + len) % len;
      const nextItem = prev.items[nextIdx];
      return nextItem ? { ...nextItem, items: prev.items, index: nextIdx } : prev;
    });
  };

  const selectLightboxGalleryIndex = (targetIdx, event) => {
    event?.stopPropagation?.();
    event?.preventDefault?.();
    setLightbox((prev) => {
      if (!prev || !Array.isArray(prev.items) || prev.items.length <= 1) return prev;
      const safeIdx = Math.max(0, Math.min(prev.items.length - 1, Math.floor(targetIdx)));
      const nextItem = prev.items[safeIdx];
      return nextItem ? { ...nextItem, items: prev.items, index: safeIdx } : prev;
    });
  };

  const getLightboxViewportSize = (targetEl) => {
    const vpEl = targetEl ?? lightboxViewportRef.current;
    const imgEl = lightboxImgRef.current;
    const rect = vpEl?.getBoundingClientRect?.();
    const rawW = (imgEl?.offsetWidth > 0 ? imgEl.offsetWidth : 0)
      || (vpEl?.clientWidth > 0 ? vpEl.clientWidth : 0)
      || (rect && rect.width > 0 ? rect.width : 0);
    const rawH = (imgEl?.offsetHeight > 0 ? imgEl.offsetHeight : 0)
      || (vpEl?.clientHeight > 0 ? vpEl.clientHeight : 0)
      || (rect && rect.height > 0 ? rect.height : 0);
    if (rawW > 0 && rawH > 0) {
      const left = rect && Number.isFinite(rect.left) ? rect.left : 0;
      const top = rect && Number.isFinite(rect.top) ? rect.top : 0;
      const centerX = rect && Number.isFinite(rect.width) && rect.width > 0 ? left + rect.width / 2 : left + rawW / 2;
      const centerY = rect && Number.isFinite(rect.height) && rect.height > 0 ? top + rect.height / 2 : top + rawH / 2;
      return { width: rawW, height: rawH, left, top, centerX, centerY };
    }
    const vw = typeof globalThis?.window?.innerWidth === "number" ? globalThis.window.innerWidth : 960;
    const vh = typeof globalThis?.window?.innerHeight === "number" ? globalThis.window.innerHeight : 640;
    return { width: vw, height: vh, left: 0, top: 0, centerX: vw / 2, centerY: vh / 2 };
  };

  const applyLightboxZoom = (nextState) => {
    lightboxZoomRef.current = nextState;
    setLightboxZoom(nextState);
  };

  const stepLightboxZoom = (direction) => {
    const cur = lightboxZoomRef.current;
    const vp = getLightboxViewportSize();
    const nextScale = stepZoomScale(cur.scale, direction);
    applyLightboxZoom(
      zoomAtPoint(cur, nextScale, {
        viewportWidth: vp.width,
        viewportHeight: vp.height,
      }),
    );
  };

  const lightboxKey = activeLightboxItem
    ? `${activeLightboxItem.kind ?? "image"}:${lightboxIndex}:${activeLightboxItem.src ?? ""}:${Boolean(activeLightboxItem.blob)}`
    : "";
  React.useEffect(() => {
    resetLightboxZoom();
  }, [lightboxKey, activeLightboxBlob, resetLightboxZoom]);

  const isImageLightboxActive = Boolean(
    activeLightboxItem && activeLightboxItem.kind !== "html" && activeLightboxItem.kind !== "video",
  );
  const lightboxZoomExpanded = Boolean(isImageLightboxActive && isZoomed(lightboxZoom.scale));
  React.useEffect(() => {
    if (!lightboxZoomExpanded) return undefined;
    const reclamp = () => {
      const cur = lightboxZoomRef.current;
      if (!isZoomed(cur.scale)) return;
      const vp = getLightboxViewportSize();
      const clamped = clampPanOffset(cur.offsetX, cur.offsetY, cur.scale, vp.width, vp.height);
      if (clamped.offsetX !== cur.offsetX || clamped.offsetY !== cur.offsetY) {
        applyLightboxZoom({ scale: cur.scale, offsetX: clamped.offsetX, offsetY: clamped.offsetY });
      }
    };
    const raf = globalThis?.window?.requestAnimationFrame;
    const caf = globalThis?.window?.cancelAnimationFrame;
    if (typeof raf === "function") {
      const id = raf(reclamp);
      return () => {
        if (typeof caf === "function") caf(id);
      };
    }
    reclamp();
    return undefined;
  }, [lightboxZoomExpanded]);

  React.useEffect(() => {
    if (!isImageLightboxActive) return undefined;
    const vpEl = lightboxViewportRef.current;
    if (!vpEl || typeof vpEl.addEventListener !== "function") return undefined;
    const onWheel = (event) => {
      if (!event || !Number.isFinite(event.deltaY) || event.deltaY === 0) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      const vp = getLightboxViewportSize(vpEl);
      const focalX = typeof event.clientX === "number" ? event.clientX - vp.centerX : 0;
      const focalY = typeof event.clientY === "number" ? event.clientY - vp.centerY : 0;
      const cur = lightboxZoomRef.current;
      const nextScale = wheelZoomScale(cur.scale, event.deltaY);
      applyLightboxZoom(
        zoomAtPoint(cur, nextScale, {
          focalX,
          focalY,
          viewportWidth: vp.width,
          viewportHeight: vp.height,
        }),
      );
    };
    vpEl.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      vpEl.removeEventListener?.("wheel", onWheel);
    };
  }, [isImageLightboxActive, lightboxKey, lightboxObjectUrl]);

  const shouldIgnoreLightboxArrowKey = (event) => {
    if (event?.altKey || event?.ctrlKey || event?.metaKey) return true;
    const targetEl = event?.target;
    if (!targetEl || typeof targetEl !== "object") return false;
    const tag = typeof targetEl.tagName === "string" ? targetEl.tagName.toUpperCase() : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "VIDEO") return true;
    if (targetEl.isContentEditable) return true;
    const ce = typeof targetEl.getAttribute === "function" ? targetEl.getAttribute("contenteditable") : null;
    if (ce === "" || (typeof ce === "string" && ce.toLowerCase() !== "false")) return true;
    if (typeof targetEl.closest === "function" && targetEl.closest("input, textarea, select, video, [contenteditable]:not([contenteditable='false'])")) {
      return true;
    }
    return false;
  };

  React.useEffect(() => {
    if (!isLightboxOpen) return undefined;
    const target = globalThis?.window ?? globalThis?.document ?? null;
    if (!target || typeof target.addEventListener !== "function") return undefined;
    const onKeyDown = (event) => {
      if (event?.isComposing || event?.keyCode === 229) return;
      const key = event?.key;
      if (key === "Escape") {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        setLightbox(null);
        return;
      }
      if (key === "ArrowLeft" && lightboxHasGallery) {
        if (shouldIgnoreLightboxArrowKey(event)) return;
        event?.preventDefault?.();
        event?.stopPropagation?.();
        stepLightboxGallery(-1);
        return;
      }
      if (key === "ArrowRight" && lightboxHasGallery) {
        if (shouldIgnoreLightboxArrowKey(event)) return;
        event?.preventDefault?.();
        event?.stopPropagation?.();
        stepLightboxGallery(1);
        return;
      }
      const hasZoomModifier = Boolean(event?.ctrlKey || event?.metaKey || event?.altKey);
      if (isImageLightboxActive && !hasZoomModifier && (key === "+" || key === "=")) {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        stepLightboxZoom(1);
        return;
      }
      if (isImageLightboxActive && !hasZoomModifier && (key === "-" || key === "_")) {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        stepLightboxZoom(-1);
        return;
      }
      if (isImageLightboxActive && !hasZoomModifier && key === "0") {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        resetLightboxZoom();
        return;
      }
      if (key === "Tab") {
        const dlg = lightboxDialogRef.current;
        const focusables = getLightboxFocusableElements(dlg);
        event?.preventDefault?.();
        event?.stopPropagation?.();
        if (focusables.length === 0) {
          lightboxCloseBtnRef.current?.focus?.();
          return;
        }
        const activeEl = globalThis?.document?.activeElement ?? null;
        const currentIdx = focusables.indexOf(activeEl);
        let nextIdx;
        if (event?.shiftKey) {
          nextIdx = currentIdx <= 0 ? focusables.length - 1 : currentIdx - 1;
        } else {
          nextIdx = currentIdx < 0 || currentIdx >= focusables.length - 1 ? 0 : currentIdx + 1;
        }
        focusables[nextIdx]?.focus?.();
        return;
      }
      if (key === " " || key === "Spacebar" || key === "Enter") {
        const dlg = lightboxDialogRef.current;
        if (event?.target === lightboxCloseBtnRef.current || isFocusableLightboxControl(event?.target, dlg)) {
          return;
        }
        event?.preventDefault?.();
        event?.stopPropagation?.();
      }
    };
    target.addEventListener("keydown", onKeyDown, true);
    return () => {
      target.removeEventListener("keydown", onKeyDown, true);
    };
  }, [isLightboxOpen, lightboxHasGallery, isImageLightboxActive]);

  if (!activePanel || !resolvedPanel) {
    const emptyText = panelsLoaded
      ? (surface?.title ? `${surface.title} is unavailable` : "Panel unavailable")
      : (surface?.title ? `Loading ${surface.title}…` : "Loading panel…");
    return jsx("div", {
      className: "t3-right-panel-surface t3-right-panel-empty",
      "data-t3-right-panel-surface": panelId ?? "",
      children: emptyText,
    });
  }

  const showWidgetTimeoutFallback = !isDirectMode && isWidgetProtocolPanel && (frameBootstrapTimedOut || frameLoadError);
  const hideWidgetFrame = !isDirectMode && (frameBootstrapping || showWidgetTimeoutFallback);
  const showWidgetLoadingMask = hideWidgetFrame && !showWidgetTimeoutFallback;
  const iframeProps = {
    key: isDirectMode
      ? `${activePanel.id}:${activeDirectNonce}:${directNavCount}`
      : (widgetReloadNonce > 0 ? `${activePanel.id}:${widgetReloadNonce}` : activePanel.id),
    ref: setIframeEl,
    className: `t3-right-panel-frame${hideWidgetFrame ? " is-loading" : ""}`,
    src: resolvedPanel.url,
    title: activePanel.title,
    sandbox: isDirectMode
      ? "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
      : "allow-scripts allow-same-origin allow-forms allow-popups",
    allow: "fullscreen",
    allowFullScreen: true,
    style: {
      colorScheme: effectiveTheme,
      backgroundColor: "transparent",
    },
    onError: () => {
      if (isDirectMode || !isWidgetProtocolPanel) return;
      clearBootstrapTimers();
      setFrameBootstrapping(true);
      setFrameBootstrapTimedOut(false);
      setFrameLoadError(true);
    },
    onLoad: () => {
      frameLoadedRef.current = true;
      if (isDirectMode) {
        if (directInPlaceReloadRef.current) {
          directInPlaceReloadRef.current = false;
          return;
        }
        directLoadCountRef.current += 1;
        if (directLoadCountRef.current > 1) {
          setDirectInFrameNavigated(true);
        }
        return;
      }
      // For non-widget / arbitrary external URLs that never speak `t3:widget_*`,
      // reveal cleanly after iframe load. For widget-protocol panels (e.g. Momento),
      // keep the loading mask active until `t3:widget_ready`, `t3:widget_state`,
      // `t3:widget_error`, iframe `onError`, or the 15s stall timeout fallback.
      if (!isWidgetProtocolPanel) {
        scheduleFrameBootstrapClear(EXTERNAL_ONLOAD_REVEAL_DELAY_MS);
      }
      const frame = iframeRef.current;
      if (frame?.contentWindow) {
        iframeWindowRef.current = frame.contentWindow;
        if (activeOriginRef.current) {
          postToPanel(frame.contentWindow, activeOriginRef.current, currentContext);
          if (chatKey && activePanel?.id) {
            const key = panelFrameKey(chatKey, activePanel.id);
            const pending = pendingRightPanelDeepLinks.get(key) ?? null;
            if (pending) {
              pendingRightPanelDeepLinks.delete(key);
              if (!pending.appliedToSrc && pending.origin === activeOriginRef.current) {
                const navPayload = buildWidgetNavigateMessage({ path: pending.path, url: pending.url });
                if (navPayload) {
                  lastWidgetDeepLinkRef.current = {
                    frameKey: key,
                    path: pending.path,
                    url: pending.url,
                    origin: pending.origin,
                  };
                  postToPanel(frame.contentWindow, activeOriginRef.current, navPayload);
                }
              }
            }
          }
        }
      }
    },
  };
  if (!isDirectMode) {
    iframeProps["data-t3-composer-embed-origin"] = resolvedPanel.origin;
  }
  const iframeEl = jsx("iframe", iframeProps);

  if (isDirectMode) {
    let displayPath = "/";
    try {
      const u = new URL(resolvedPanel.url);
      displayPath = `${u.pathname}${u.search}${u.hash}` || "/";
    } catch {
      displayPath = resolvedPanel.url;
    }
    const baseUrl = resolvedPanel.baseUrl ?? resolvedPanel.url;
    const barPathText = directInFrameNavigated ? `Opened: ${displayPath}` : displayPath;
    return jsx("div", {
      className: "t3-right-panel-surface t3-right-panel-surface--direct",
      "data-t3-right-panel-surface": activePanel.id,
      "data-t3-right-panel-mode": "direct",
      style: { colorScheme: effectiveTheme },
      children: [
        jsx("div", {
          key: "direct-bar",
          className: "t3-right-panel-direct-bar",
          children: [
            jsx("button", {
              key: "home",
              type: "button",
              className: "t3-right-panel-direct-btn",
              title: `Back to ${activePanel.title} home`,
              "aria-label": `Back to ${activePanel.title} home`,
              onClick: () => {
                if (currentFrameKey) {
                  directLoadCountRef.current = 0;
                  setDirectInFrameNavigated(false);
                  setDirectNavState((prev) => ({
                    frameKey: currentFrameKey,
                    url: baseUrl,
                    nonce: (prev?.nonce ?? 0) + 1,
                  }));
                  setDirectNavCount((c) => c + 1);
                }
              },
              children: "Home",
            }),
            jsx("span", {
              key: "path",
              className: "t3-right-panel-direct-path",
              title: directInFrameNavigated ? `Originally opened: ${resolvedPanel.url}` : resolvedPanel.url,
              children: barPathText,
            }),
            jsx("button", {
              key: "reload",
              type: "button",
              className: "t3-right-panel-direct-btn",
              title: `Reload ${activePanel.title}`,
              "aria-label": `Reload ${activePanel.title}`,
              onClick: reloadDirectFrame,
              children: "Reload",
            }),
            jsx("a", {
              key: "open",
              className: "t3-right-panel-direct-btn t3-right-panel-direct-link",
              href: resolvedPanel.url,
              target: "_blank",
              rel: "noopener noreferrer",
              title: directInFrameNavigated
                ? "Open initial link in new tab (or sign in, then return to reload)"
                : "Open in new tab (or sign in, then return to reload)",
              "aria-label": directInFrameNavigated
                ? "Open initial link in new tab (or sign in, then return to reload)"
                : "Open in new tab (or sign in, then return to reload)",
              onClick: armDirectReturnReload,
              children: "Sign in / Open",
            }),
          ],
        }),
        iframeEl,
      ],
    });
  }

  const children = showWidgetTimeoutFallback
    ? [
      iframeEl,
      jsx("div", {
        key: "timeout-fallback",
        className: "t3-right-panel-timeout-overlay",
        role: "status",
        "aria-live": "polite",
        "data-t3-right-panel-timeout": frameLoadError ? "error" : "timeout",
        children: jsx("div", {
          className: "t3-right-panel-error-card",
          children: [
            jsx("div", {
              key: "title",
              className: "t3-right-panel-error-title",
              children: frameLoadError
                ? `Could not load ${activePanel.title}`
                : "Taking longer than expected",
            }),
            jsx("p", {
              key: "detail",
              className: "t3-right-panel-error-detail",
              children: frameLoadError
                ? `${activePanel.title} failed to load. Retry to try again.`
                : `Still waiting for ${activePanel.title} to respond. Retry to reload it.`,
            }),
            jsx("div", {
              key: "actions",
              className: "t3-right-panel-error-actions",
              children: jsx("button", {
                key: "retry",
                type: "button",
                className: "t3-right-panel-error-btn t3-right-panel-error-btn-primary",
                onClick: retryWidgetFrame,
                children: "Retry",
              }),
            }),
          ],
        }),
      }),
    ]
    : iframeEl;

  const activeLightboxSrc = activeLightboxItem
    ? (activeLightboxItem.blob ? lightboxObjectUrl : (activeLightboxItem.src ?? null))
    : null;
  const lightboxDownloadName = activeLightboxItem && activeLightboxItem.kind !== "html"
    ? sanitizeLightboxFilename(activeLightboxItem.filename, {
      kind: activeLightboxItem.kind,
      mimeType: activeLightboxItem.mimeType,
      src: activeLightboxItem.src ?? "",
    })
    : "";
  const lightboxIsImage = Boolean(
    activeLightboxItem && activeLightboxItem.kind !== "html" && activeLightboxItem.kind !== "video" && activeLightboxSrc,
  );
  const lightboxIsZoomed = lightboxIsImage && isZoomed(lightboxZoom.scale);
  const lightboxMediaEl = (() => {
    if (!activeLightboxItem) return [];
    if (activeLightboxItem.kind === "html" && activeLightboxItem.html) {
      return [jsx("iframe", {
        className: "mo-preview-lightbox-iframe",
        srcDoc: activeLightboxItem.html,
        sandbox: "",
        title: activeLightboxItem.alt || activeLightboxItem.label || "Option preview",
        style: activeLightboxItem.aspectRatio ? { aspectRatio: activeLightboxItem.aspectRatio } : undefined,
      }, "lb-iframe")];
    }
    if (!activeLightboxSrc) return [];
    if (activeLightboxItem.kind === "video") {
      return [jsx("video", {
        className: "mo-preview-lightbox-video",
        src: activeLightboxSrc,
        controls: true,
        playsInline: true,
        "aria-label": activeLightboxItem.alt || activeLightboxItem.label || "Video preview",
      }, "lb-video")];
    }
    return [jsx("div", {
      ref: lightboxViewportRef,
      className: `mo-preview-lightbox-viewport${lightboxIsZoomed ? " is-zoomed" : ""}${lightboxPanning ? " is-panning" : ""}`,
      children: jsx("img", {
        ref: lightboxImgRef,
        className: `mo-preview-lightbox-img${lightboxIsZoomed ? " is-zoomed" : ""}${lightboxPanning ? " is-panning" : ""}`,
        src: activeLightboxSrc,
        alt: activeLightboxItem.alt || activeLightboxItem.label || "",
        referrerPolicy: "no-referrer",
        draggable: false,
        style: {
          transform: buildZoomTransformStyle(lightboxZoom),
          transformOrigin: "center center",
        },
        onClick: (event) => {
          event?.stopPropagation?.();
          if (lightboxSuppressBackdropClickRef.current) {
            lightboxSuppressBackdropClickRef.current = false;
            return;
          }
          const cur = lightboxZoomRef.current;
          if (!isZoomed(cur.scale)) {
            const vp = getLightboxViewportSize();
            const focalX = typeof event?.clientX === "number" ? event.clientX - vp.centerX : 0;
            const focalY = typeof event?.clientY === "number" ? event.clientY - vp.centerY : 0;
            lightboxClickZoomedAtRef.current = Date.now();
            applyLightboxZoom(
              toggleZoomAtPoint(cur, {
                focalX,
                focalY,
                viewportWidth: vp.width,
                viewportHeight: vp.height,
              }),
            );
          }
        },
        onDoubleClick: (event) => {
          event?.preventDefault?.();
          event?.stopPropagation?.();
          const cur = lightboxZoomRef.current;
          if (isZoomed(cur.scale) && Date.now() - lightboxClickZoomedAtRef.current < 550) {
            lightboxClickZoomedAtRef.current = 0;
            return;
          }
          lightboxClickZoomedAtRef.current = 0;
          const vp = getLightboxViewportSize();
          const focalX = typeof event?.clientX === "number" ? event.clientX - vp.centerX : 0;
          const focalY = typeof event?.clientY === "number" ? event.clientY - vp.centerY : 0;
          applyLightboxZoom(
            toggleZoomAtPoint(cur, {
              focalX,
              focalY,
              viewportWidth: vp.width,
              viewportHeight: vp.height,
            }),
          );
        },
        onPointerDown: (event) => {
          lightboxSuppressBackdropClickRef.current = false;
          const cur = lightboxZoomRef.current;
          if (!isZoomed(cur.scale)) return;
          if (typeof event?.button === "number" && event.button !== 0) return;
          event?.preventDefault?.();
          event?.stopPropagation?.();
          lightboxPanDragRef.current = {
            pointerId: event?.pointerId ?? null,
            startX: event?.clientX ?? 0,
            startY: event?.clientY ?? 0,
            startOffsetX: cur.offsetX,
            startOffsetY: cur.offsetY,
            moved: false,
          };
          event?.currentTarget?.setPointerCapture?.(event.pointerId);
          setLightboxPanning(true);
        },
        onPointerMove: (event) => {
          const drag = lightboxPanDragRef.current;
          if (!drag) return;
          if (drag.pointerId !== null && event?.pointerId !== undefined && event.pointerId !== drag.pointerId) return;
          const dx = (event?.clientX ?? 0) - drag.startX;
          const dy = (event?.clientY ?? 0) - drag.startY;
          if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
            drag.moved = true;
          }
          const vp = getLightboxViewportSize();
          const cur = lightboxZoomRef.current;
          const clamped = clampPanOffset(
            drag.startOffsetX + dx,
            drag.startOffsetY + dy,
            cur.scale,
            vp.width,
            vp.height,
          );
          applyLightboxZoom({
            scale: cur.scale,
            offsetX: clamped.offsetX,
            offsetY: clamped.offsetY,
          });
        },
        onPointerUp: (event) => {
          const drag = lightboxPanDragRef.current;
          if (!drag) return;
          if (drag.moved) {
            lightboxSuppressBackdropClickRef.current = true;
          }
          lightboxPanDragRef.current = null;
          event?.currentTarget?.releasePointerCapture?.(event.pointerId);
          setLightboxPanning(false);
        },
        onPointerCancel: (event) => {
          lightboxPanDragRef.current = null;
          event?.currentTarget?.releasePointerCapture?.(event.pointerId);
          setLightboxPanning(false);
        },
      }, "lb-img"),
    }, "lb-viewport")];
  })();
  const lightboxStageEl = activeLightboxItem
    ? jsx("div", {
      className: "mo-preview-lightbox-stage",
      children: [
        ...(lightboxHasGallery
          ? [jsx("button", {
            type: "button",
            className: "mo-preview-lightbox-nav is-prev",
            "aria-label": "Previous image",
            title: "Previous image",
            "data-t3-pill-lightbox-prev": "true",
            onClick: (event) => stepLightboxGallery(-1, event),
            children: "‹",
          }, "lb-prev")]
          : []),
        ...lightboxMediaEl,
        ...(lightboxHasGallery
          ? [jsx("button", {
            type: "button",
            className: "mo-preview-lightbox-nav is-next",
            "aria-label": "Next image",
            title: "Next image",
            "data-t3-pill-lightbox-next": "true",
            onClick: (event) => stepLightboxGallery(1, event),
            children: "›",
          }, "lb-next")]
          : []),
      ],
    }, "lb-stage")
    : null;
  const lightboxFooterChildren = [
    ...(activeLightboxItem?.caption
      ? [jsx("div", {
        className: "mo-preview-lightbox-caption",
        children: activeLightboxItem.caption,
      }, "lb-cap")]
      : []),
    ...(lightboxHasGallery
      ? [jsx("div", {
        className: "mo-preview-lightbox-dots",
        role: "tablist",
        "aria-label": "Screenshots",
        children: lightbox.items.map((_item, idx) => jsx("button", {
          type: "button",
          role: "tab",
          "aria-selected": idx === lightboxIndex ? "true" : "false",
          "aria-label": `${idx + 1} / ${lightbox.items.length}`,
          className: `mo-preview-lightbox-dot${idx === lightboxIndex ? " is-active" : ""}`,
          onClick: (event) => selectLightboxGalleryIndex(idx, event),
        }, `lb-dot-${idx}`)),
      }, "lb-dots")]
      : []),
    ...(activeLightboxItem && activeLightboxItem.kind !== "html" && activeLightboxSrc
      ? [canDownloadLightboxUrl(activeLightboxSrc)
        ? jsx("a", {
          className: "mo-preview-lightbox-download",
          href: activeLightboxSrc,
          download: lightboxDownloadName,
          rel: "noopener noreferrer",
          onClick: (event) => {
            event?.stopPropagation?.();
          },
          children: "Download",
        }, "lb-dl")
        : jsx("a", {
          className: "mo-preview-lightbox-download",
          href: activeLightboxSrc,
          target: "_blank",
          rel: "noopener noreferrer",
          onClick: (event) => {
            event?.stopPropagation?.();
          },
          children: "Open original",
        }, "lb-dl")]
      : []),
  ];

  const lightboxDialogEl = activeLightboxItem
    ? jsx("dialog", {
      ref: lightboxDialogRef,
      className: "mo-preview-lightbox",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": activeLightboxItem.alt || activeLightboxItem.label || (activeLightboxItem.kind === "video" ? "Video preview" : "Image preview"),
      "data-t3-pill-lightbox": "true",
      "data-t3-right-panel-lightbox": "true",
      "data-t3-pill-lightbox-count": lightboxHasGallery ? String(lightbox.items.length) : "1",
      "data-t3-pill-lightbox-index": lightboxHasGallery ? String(lightboxIndex) : "0",
      "data-t3-pill-lightbox-zoom": lightboxIsImage ? formatZoomPercent(lightboxZoom.scale) : undefined,
      onCancel: (event) => {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        setLightbox(null);
      },
      onClick: (event) => {
        event?.stopPropagation?.();
        if (lightboxSuppressBackdropClickRef.current) {
          lightboxSuppressBackdropClickRef.current = false;
          return;
        }
        setLightbox(null);
      },
      children: jsx("div", {
        className: `mo-preview-lightbox-card${isImageLightboxActive ? " is-image" : ""}${lightboxIsZoomed ? " is-zoomed" : ""}`,
        "data-t3-pill-lightbox-expanded": isImageLightboxActive || lightboxIsZoomed ? "true" : undefined,
        onClick: (event) => {
          event?.stopPropagation?.();
          lightboxSuppressBackdropClickRef.current = false;
        },
        children: [
          jsx("div", {
            className: "mo-preview-lightbox-topbar",
            children: [
              ...(lightboxHasGallery
                ? [jsx("span", {
                  className: "mo-preview-lightbox-counter",
                  "data-t3-pill-lightbox-counter": "true",
                  children: `${lightboxIndex + 1} / ${lightbox.items.length}`,
                }, "lb-counter")]
                : [jsx("span", { className: "mo-preview-lightbox-spacer" }, "lb-spacer")]),
              ...(activeLightboxItem.label && activeLightboxItem.label !== activeLightboxItem.caption
                ? [jsx("span", {
                  className: "mo-preview-lightbox-title",
                  title: activeLightboxItem.label,
                  children: activeLightboxItem.label,
                }, "lb-title")]
                : []),
              ...(lightboxIsImage
                ? [jsx("div", {
                  className: "mo-preview-lightbox-zoom-controls",
                  role: "group",
                  "aria-label": "Image preview",
                  children: [
                    jsx("button", {
                      type: "button",
                      className: "mo-preview-lightbox-zoom-ctrl",
                      "aria-label": "Zoom out",
                      title: "Zoom out",
                      "data-t3-pill-lightbox-zoom-out": "true",
                      disabled: lightboxZoom.scale <= LIGHTBOX_ZOOM_MIN,
                      onClick: (event) => {
                        event?.stopPropagation?.();
                        stepLightboxZoom(-1);
                      },
                      children: "−",
                    }, "lb-zoom-out"),
                    jsx("button", {
                      type: "button",
                      className: "mo-preview-lightbox-zoom-ctrl is-label",
                      "aria-label": "Reset zoom to fit",
                      title: "Reset zoom to fit",
                      "data-t3-pill-lightbox-zoom-reset": "true",
                      onClick: (event) => {
                        event?.stopPropagation?.();
                        resetLightboxZoom();
                      },
                      children: lightboxIsZoomed ? formatZoomPercent(lightboxZoom.scale) : "Fit",
                    }, "lb-zoom-reset"),
                    jsx("button", {
                      type: "button",
                      className: "mo-preview-lightbox-zoom-ctrl",
                      "aria-label": "Zoom in",
                      title: "Zoom in",
                      "data-t3-pill-lightbox-zoom-in": "true",
                      disabled: lightboxZoom.scale >= LIGHTBOX_ZOOM_MAX,
                      onClick: (event) => {
                        event?.stopPropagation?.();
                        stepLightboxZoom(1);
                      },
                      children: "+",
                    }, "lb-zoom-in"),
                  ],
                }, "lb-zoom-controls")]
                : []),
              jsx("button", {
                ref: lightboxCloseBtnRef,
                type: "button",
                className: "mo-preview-lightbox-close",
                "aria-label": "Close preview",
                title: "Close",
                onClick: (event) => {
                  event?.stopPropagation?.();
                  setLightbox(null);
                },
                children: "×",
              }, "lb-close"),
            ],
          }, "lb-top"),
          ...(lightboxStageEl ? [lightboxStageEl] : []),
          ...(lightboxFooterChildren.length > 0
            ? [jsx("div", {
              className: "mo-preview-lightbox-footer",
              children: lightboxFooterChildren,
            }, "lb-footer")]
            : []),
        ],
      }, "lb-card"),
    }, "rp-lightbox")
    : null;

  const portalTarget = typeof globalThis?.document !== "undefined" ? globalThis.document.body ?? null : null;
  const renderedLightbox = lightboxDialogEl
    ? (typeof createPortal === "function" && portalTarget
      ? createPortal(lightboxDialogEl, portalTarget)
      : lightboxDialogEl)
    : null;

  return jsx("div", {
    className: "t3-right-panel-surface",
    "data-t3-right-panel-surface": activePanel.id,
    "data-t3-right-panel-loading": showWidgetLoadingMask ? "true" : undefined,
    "data-t3-right-panel-timeout": showWidgetTimeoutFallback ? (frameLoadError ? "error" : "timeout") : undefined,
    style: { colorScheme: effectiveTheme },
    children: renderedLightbox
      ? (Array.isArray(children) ? [...children, renderedLightbox] : [children, renderedLightbox])
      : children,
  });
}

const CHUNK_LOAD_ERROR_PATTERNS = [
  "Failed to fetch dynamically imported module",
  "error loading dynamically imported module",
  "Importing a module script failed",
  "Unable to preload CSS",
  "Loading chunk",
  "ChunkLoadError",
];

export function isChunkLoadError(error) {
  if (!error) return false;
  const name = typeof error?.name === "string" ? error.name : "";
  const message = typeof error?.message === "string" ? error.message : String(error);
  return CHUNK_LOAD_ERROR_PATTERNS.some((pattern) => name.includes(pattern) || message.includes(pattern));
}

const cachedErrorBoundaryClasses = new WeakMap();

function getRightPanelErrorBoundaryClass(React) {
  const BaseComponent = React?.Component;
  if (typeof BaseComponent !== "function") return null;
  let BoundaryClass = cachedErrorBoundaryClasses.get(BaseComponent);
  if (!BoundaryClass) {
    BoundaryClass = class RightPanelSurfaceErrorBoundary extends BaseComponent {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }

      static getDerivedStateFromError(error) {
        return { error: error ?? new Error("Panel failed to render") };
      }

      componentDidCatch(error, info) {
        try {
          console.error("[t3-infinity] Right panel surface error:", error, info?.componentStack ?? "");
        } catch {
          // Ignore logging failures.
        }
      }

      componentDidUpdate(prevProps) {
        if (this.state.error !== null && prevProps.resetKey !== this.props.resetKey) {
          this.setState({ error: null });
        }
      }

      render() {
        const { error } = this.state;
        const { jsx, jsxs, Component, componentProps, children, surface, onCloseSurface, onReload } = this.props;
        if (!error) {
          return Component ? jsx(Component, componentProps) : (children ?? null);
        }
        const renderMulti = jsxs ?? jsx;
        const isChunkErr = isChunkLoadError(error);
        const surfaceLabel = typeof surface?.title === "string" && surface.title.trim()
          ? surface.title.trim()
          : typeof surface?.kind === "string" && surface.kind.trim()
            ? surface.kind.trim()
            : "Panel";
        const heading = isChunkErr
          ? `Reload needed for ${surfaceLabel}`
          : `${surfaceLabel} failed to load`;
        const detail = isChunkErr
          ? "This panel could not load its bundle (a newer T3 frontend may have been deployed or the network dropped). Your chat and draft are safe."
          : "This side panel hit an error. Your chat and draft are safe.";
        const actions = [];
        if (!isChunkErr) {
          actions.push(
            jsx("button", {
              key: "retry",
              type: "button",
              className: "t3-right-panel-error-btn",
              onClick: () => this.setState({ error: null }),
              children: "Retry",
            }),
          );
        }
        actions.push(
          jsx("button", {
            key: "reload",
            type: "button",
            className: "t3-right-panel-error-btn t3-right-panel-error-btn-primary",
            onClick: () => {
              if (typeof onReload === "function") {
                onReload();
              } else {
                globalThis.window?.location?.reload?.();
              }
            },
            children: "Reload app",
          }),
        );
        if (typeof onCloseSurface === "function") {
          actions.push(
            jsx("button", {
              key: "close",
              type: "button",
              className: "t3-right-panel-error-btn",
              onClick: () => onCloseSurface(surface),
              children: "Close panel",
            }),
          );
        }
        return jsx("div", {
          className: "t3-right-panel-surface t3-right-panel-error",
          role: "alert",
          "data-t3-right-panel-error": isChunkErr ? "chunk" : "runtime",
          children: renderMulti("div", {
            className: "t3-right-panel-error-card",
            children: [
              jsx("div", {
                key: "title",
                className: "t3-right-panel-error-title",
                children: heading,
              }),
              jsx("p", {
                key: "detail",
                className: "t3-right-panel-error-detail",
                children: detail,
              }),
              renderMulti("div", {
                key: "actions",
                className: "t3-right-panel-error-actions",
                children: actions,
              }),
            ],
          }),
        });
      }
    };
    cachedErrorBoundaryClasses.set(BaseComponent, BoundaryClass);
  }
  return BoundaryClass;
}

export function RightPanelErrorBoundary({
  React,
  jsx,
  jsxs = null,
  Component = null,
  children = null,
  resetKey = null,
  onReload = null,
  ...restProps
} = {}) {
  const BoundaryClass = getRightPanelErrorBoundaryClass(React);
  const derivedResetKey = resetKey ?? `${restProps.customPanelContext?.chatKey ?? ""}:${restProps.threadRef?.environmentId ?? ""}:${restProps.threadRef?.threadId ?? ""}:${restProps.surface?.id ?? ""}:${restProps.surface?.kind ?? ""}`;
  if (!BoundaryClass) {
    return Component ? jsx(Component, restProps) : (children ?? null);
  }
  return jsx(BoundaryClass, {
    jsx,
    jsxs,
    Component,
    componentProps: restProps,
    surface: restProps.surface ?? null,
    onCloseSurface: restProps.onCloseSurface ?? null,
    onReload,
    resetKey: derivedResetKey,
    children,
  });
}
