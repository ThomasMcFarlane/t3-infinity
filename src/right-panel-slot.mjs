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
  parseAllowedWidgetUrl,
  readHostThemeCssVars,
  resolveWidgetId,
} from "./composer-widget-slot.mjs";
import { getVoiceDockStore } from "./voice-dock.mjs";
import { DEFAULT_MOMENTO_BASE_URL } from "./momento-bridge.mjs";
import { isOpaqueThreadId, parseScopedThreadId } from "./momento-api-client.mjs";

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

function isSafeDirectDeepLinkPathname(rawPathname) {
  if (!isSafeDeepLinkPath(rawPathname)) return false;
  const rawParts = rawPathname.split("/");
  for (let i = 1; i < rawParts.length; i += 1) {
    const seg = rawParts[i];
    if (!seg) continue;
    if (seg === "." || seg === "..") return false;
    const decoded = safeDecodeDeepLinkSegment(seg);
    if (!decoded) return false;
    if (decoded.split("/").some((part) => part === "." || part === "..")) return false;
  }
  return true;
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
  let directPathValid = null;
  for (const panel of panelList) {
    if (!panel || typeof panel.url !== "string") continue;
    const panelParsed = parseAllowedWidgetUrl(panel.url);
    if (!panelParsed) continue;
    if (panelParsed.origin !== parsed.origin) continue;
    const isDirect = panel.navigationMode === "direct";
    if (isDirect) {
      if (hasCredentials) continue;
      if (directPathValid === null) {
        directPathValid = isSafeDirectDeepLinkPathname(rawPathname);
      }
      if (!directPathValid) continue;
    } else {
      if (widgetPathValid === null) {
        widgetPathValid = isSupportedPanelDeepLinkPathname(rawPathname);
      }
      if (!widgetPathValid) continue;
    }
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

  try {
    const opened = opener(match.panel);
    if (opened === false) return false;
  } catch {
    return false;
  }

  if (isDirectMode) {
    if (frameEntry && typeof frameEntry.navigate === "function" && frameEntry.getOrigin() === match.origin) {
      pendingRightPanelDeepLinks.delete(key);
      frameEntry.navigate(match.url);
      return true;
    }
    pendingRightPanelDeepLinks.set(key, {
      path: match.path,
      url: match.url,
      origin: match.origin,
      appliedToSrc: false,
      navigationMode: "direct",
    });
    return true;
  }

  if (frameEntry && frameEntry.isLoaded()) {
    const win = frameEntry.getWindow();
    const origin = frameEntry.getOrigin();
    if (win && !win.closed && origin === match.origin) {
      pendingRightPanelDeepLinks.delete(key);
      postToPanel(win, origin, navPayload);
      return true;
    }
  }

  pendingRightPanelDeepLinks.set(key, {
    path: match.path,
    url: match.url,
    origin: match.origin,
    appliedToSrc: false,
  });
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

export function buildRightPanelThreadTitlesMap(threadShells) {
  if (!Array.isArray(threadShells) || threadShells.length === 0) return null;
  const titles = {};
  let count = 0;
  for (const thread of threadShells) {
    if (!thread || typeof thread !== "object") continue;
    const rawId = thread.id ?? thread.threadId;
    const threadId = typeof rawId === "string" ? rawId.trim() : "";
    if (!threadId || threadId === "__proto__" || threadId === "constructor" || threadId === "prototype") continue;
    const rawTitle = typeof thread.title === "string" ? thread.title.trim() : "";
    const envId = typeof thread.environmentId === "string" ? thread.environmentId.trim() : "";
    const chatKey = envId ? `${envId}:${threadId}` : null;
    if (!rawTitle || rawTitle === threadId || (chatKey && rawTitle === chatKey) || isOpaqueThreadId(rawTitle)) continue;
    if (chatKey && chatKey !== "__proto__" && chatKey !== "constructor" && chatKey !== "prototype") {
      titles[chatKey] = rawTitle;
      count += 1;
    }
    if (!Object.prototype.hasOwnProperty.call(titles, threadId)) {
      titles[threadId] = rawTitle;
      count += 1;
    }
  }
  return count > 0 ? titles : null;
}

function sanitiseRightPanelThreadTitles(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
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
  return count > 0 ? out : null;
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

export async function handleRightPanelMessage(event, {
  iframe = null,
  expectedOrigin = null,
  widgetId = null,
  chatKey = null,
  getContext = null,
  onReady = null,
  onState = null,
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
  const activePanel = panelList.find((p) => p.id === panelId) ?? null;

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
  const isDirectMode = activePanel?.navigationMode === "direct";
  const currentFrameKey = activePanel ? panelFrameKey(chatKey, activePanel.id) : null;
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
    const computed = explicitThreadTitles && typeof explicitThreadTitles === "object"
      ? explicitThreadTitles
      : buildRightPanelThreadTitlesMap(liveThreadShells);
    const merged = computed ? { ...computed } : {};
    if (typeof threadTitle === "string" && threadTitle.trim()) {
      if (chatKey && !merged[chatKey]) merged[chatKey] = threadTitle.trim();
      if (threadId && !merged[threadId]) merged[threadId] = threadTitle.trim();
    }
    const safe = sanitiseRightPanelThreadTitles(merged);
    const sig = safe
      ? Object.entries(safe).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}\0${v}`).join("\u0001")
      : "";
    return { resolvedThreadTitles: safe, resolvedThreadTitlesSignature: sig };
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
  }, [activePanel?.id, activePanel?.url, isDirectMode, activeDirectUrl, chatKey]);

  activeOriginRef.current = resolvedPanel?.origin ?? null;

  React.useEffect(() => {
    if (!activePanel || !chatKey) return;
    const key = panelFrameKey(chatKey, activePanel.id);
    const entry = {
      getWindow: () => iframeRef.current?.contentWindow ?? iframeWindowRef.current ?? null,
      getOrigin: () => activeOriginRef.current,
      isLoaded: () => frameLoadedRef.current,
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
    };
  }, [chatKey, activePanel?.id, isDirectMode]);

  React.useEffect(() => {
    if (isDirectMode) return;
    if (!visible || !activePanel || !resolvedPanel) return;
    const frame = iframeRef.current;
    if (!frame?.contentWindow) return;
    postToPanel(frame.contentWindow, resolvedPanel.origin, currentContext);
  }, [isDirectMode, visible, activePanel?.id, resolvedPanel?.origin, currentContext]);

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
        getContext: () => currentContext,
        resolveThreadId: getHostThreadIdResolver(),
        voiceDockStore,
        pinnedStore,
      });
    };
    globalThis.window?.addEventListener("message", onMessage);
    return () => {
      globalThis.window?.removeEventListener("message", onMessage);
    };
  }, [isDirectMode, activePanel?.id, resolvedPanel?.origin, chatKey, currentContext, voiceDockStore, pinnedStore]);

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

  if (!activePanel || !resolvedPanel) {
    const emptyText = panelsLoaded
      ? (surface?.title ? `${surface.title} is unavailable` : "Panel unavailable")
      : (surface?.title ? `Loading ${surface.title}…` : "Panel unavailable");
    return jsx("div", {
      className: "t3-right-panel-surface t3-right-panel-empty",
      "data-t3-right-panel-surface": panelId ?? "",
      children: emptyText,
    });
  }

  const iframeProps = {
    key: isDirectMode ? `${activePanel.id}:${activeDirectNonce}:${directNavCount}` : activePanel.id,
    ref: setIframeEl,
    className: "t3-right-panel-frame",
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

  return jsx("div", {
    className: "t3-right-panel-surface",
    "data-t3-right-panel-surface": activePanel.id,
    style: { colorScheme: effectiveTheme },
    children: iframeEl,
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
