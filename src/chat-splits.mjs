import { installMomentoBridge } from "./momento-bridge.mjs";
import { installStatusViewObserver } from "./status-view-renderer.mjs";
import { installAgentOrchestratorObserver } from "./agent-orchestrator-renderer.mjs";
import {
  getSharedComposerBridge,
  installComposerBridge,
  parseOpenThreadTarget,
  parseT3ThreadHref,
  setHostOpenThreadHandler,
} from "./t3-composer-bridge.mjs";
import {
  AttentionFeedHost,
  getAttentionFeedRegistry,
  getHostThreadIdResolver,
} from "./widget-attention.mjs";
import {
  WarmComposerEmbedLayer,
  getEmbedWidgetStateCache,
  getRuntimeConfigStore,
  getThemeStore,
  getWarmEmbedHostRegistry,
} from "./composer-widget-slot.mjs";

export const sidebarSectionDragType = "application/x-t3-sidebar-section";
export const sidebarThreadDragType = "application/x-t3-sidebar-thread";
export const sidebarBulkThreadDragType = "application/x-t3-sidebar-threads";

const storageKey = "t3code:hosted-chat-splits:v1";
const maxSavedTreeDepth = 256;
const maxPaneKeyLength = 1024;
const edges = ["left", "right", "top", "bottom"];
const full = { x: 0, y: 0, width: 100, height: 100 };

const threadKey = ({ environmentId, threadId }) => environmentId + ":" + threadId;
const draftKeyPrefix = "draft:";
const draftKey = (draftId) => draftKeyPrefix + draftId;

export function isDraftKey(key) {
  return typeof key === "string"
    && key.startsWith(draftKeyPrefix)
    && key.length > draftKeyPrefix.length
    && key.length <= maxPaneKeyLength;
}

export function parseDraftKey(key) {
  if (!isDraftKey(key)) return null;
  return { draftId: key.slice(draftKeyPrefix.length) };
}

export function parseThreadKey(key) {
  if (typeof key !== "string" || key.length > maxPaneKeyLength || isDraftKey(key)) return null;
  const separator = key.indexOf(":");
  if (separator <= 0 || separator === key.length - 1) return null;
  return { environmentId: key.slice(0, separator), threadId: key.slice(separator + 1) };
}

export function parsePaneKey(key) {
  const draft = parseDraftKey(key);
  if (draft) return { kind: "draft", draftId: draft.draftId };
  const threadRef = parseThreadKey(key);
  if (threadRef) return { kind: "server", threadRef };
  return null;
}

export function routeKeyForTarget(target) {
  if (target?.kind === "server" && target.threadRef?.environmentId && target.threadRef?.threadId) {
    const key = threadKey(target.threadRef);
    return parseThreadKey(key) ? key : null;
  }
  if (target?.kind === "draft" && typeof target.draftId === "string" && target.draftId) {
    const key = draftKey(target.draftId);
    return parseDraftKey(key) ? key : null;
  }
  return null;
}

const leaf = (key) => ({ tabs: [key], selected: key });
const isLeaf = (node) => "tabs" in node;
const clampRatio = (ratio) => Math.min(0.85, Math.max(0.15, ratio));

function findLeaf(node, key) {
  if (!node) return null;
  if (isLeaf(node)) return node.tabs.includes(key) ? node : null;
  return findLeaf(node.first, key) ?? findLeaf(node.second, key);
}

function firstLeaf(node) {
  return isLeaf(node) ? node : firstLeaf(node.first);
}

function chatKeys(node) {
  return isLeaf(node) ? [node.selected] : [...chatKeys(node.first), ...chatKeys(node.second)];
}

function chatCount(node) {
  return isLeaf(node) ? node.tabs.length : chatCount(node.first) + chatCount(node.second);
}

function updateLeaf(node, key, update) {
  if (!node) return null;
  if (isLeaf(node)) return node.tabs.includes(key) ? update(node) : node;
  const first = updateLeaf(node.first, key, update);
  const second = updateLeaf(node.second, key, update);
  if (!first || !second) return first ?? second;
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

export function removeChat(tree, key) {
  return updateLeaf(tree, key, (node) => {
    const index = node.tabs.indexOf(key);
    const tabs = node.tabs.filter((item) => item !== key);
    if (!tabs.length) return null;
    return {
      tabs,
      selected: node.selected === key ? tabs[Math.min(index, tabs.length - 1)] : node.selected,
    };
  });
}

export function selectChat(tree, key) {
  return updateLeaf(tree, key, (node) =>
    node.selected === key ? node : { ...node, selected: key },
  );
}

// Each pane shows one chat. A centre drop replaces the chat of the target pane.
export function placeChat(tree, source, target, zone) {
  const destination = findLeaf(tree, target);
  if (!destination || !parsePaneKey(source) || source === target) return tree;
  return updateLeaf(removeChat(tree, source), target, (node) => {
    if (!edges.includes(zone)) return leaf(source);
    const before = zone === "left" || zone === "top";
    return {
      axis: zone === "left" || zone === "right" ? "x" : "y",
      ratio: 0.5,
      first: before ? leaf(source) : node,
      second: before ? node : leaf(source),
    };
  });
}

function resizeSplit(tree, path, ratio) {
  if (isLeaf(tree)) return tree;
  if (!path.length) return { ...tree, ratio: clampRatio(ratio) };
  const [branch, ...rest] = path;
  return { ...tree, [branch]: resizeSplit(tree[branch], rest, ratio) };
}

function readLayout() {
  const keys = new Set();
  function sanitise(node, depth) {
    if (!node || depth >= maxSavedTreeDepth) throw new Error("Invalid split tree");
    if (Array.isArray(node.tabs)) {
      // Older layouts kept tabs. Keep only the chat that each pane showed.
      const key = node.selected;
      if (!node.tabs.includes(key)) throw new Error("Invalid tabs");
      if (!parseThreadKey(key) || keys.has(key)) {
        throw new Error("Invalid chat identity");
      }
      keys.add(key);
      return leaf(key);
    }
    if (!["x", "y"].includes(node.axis) || !Number.isFinite(node.ratio)) {
      throw new Error("Invalid divider");
    }
    return {
      axis: node.axis,
      ratio: clampRatio(node.ratio),
      first: sanitise(node.first, depth + 1),
      second: sanitise(node.second, depth + 1),
    };
  }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved?.tree) {
      const tree = sanitise(saved.tree, 0);
      if (keys.has(saved.active)) {
        return {
          tree: selectChat(tree, saved.active),
          active: saved.active,
          maximised: saved.maximised === true,
        };
      }
    }
  } catch {
    // Invalid saved state and unavailable storage both start a fresh workspace.
  }
  return { tree: null, active: null, maximised: false };
}

function containsDraft(node) {
  if (!node) return false;
  if (isLeaf(node)) return isDraftKey(node.selected);
  return containsDraft(node.first) || containsDraft(node.second);
}

function stripDrafts(node) {
  if (!node) return null;
  if (isLeaf(node)) {
    return isDraftKey(node.selected) ? null : node;
  }
  const first = stripDrafts(node.first);
  const second = stripDrafts(node.second);
  if (!first || !second) return first ?? second;
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

export function sanitizeLayoutForStorage(layout) {
  const tree = stripDrafts(layout?.tree);
  if (!tree) return { tree: null, active: null, maximised: false };
  const active = findLeaf(tree, layout.active) ? layout.active : firstLeaf(tree).selected;
  return {
    tree: selectChat(tree, active),
    active,
    maximised: layout.maximised === true && chatCount(tree) > 1,
  };
}

function applyRoute(layout, routeKey) {
  const { tree, active } = layout;
  if (!tree || chatCount(tree) === 1 && routeKey !== active) {
    return { tree: leaf(routeKey), active: routeKey, maximised: false };
  }
  if (findLeaf(tree, routeKey)) return { ...layout, active: routeKey };
  // A route to a chat outside the workspace replaces the chat in the active pane.
  return { ...layout, tree: updateLeaf(tree, active, () => leaf(routeKey)), active: routeKey };
}

function measure(node, box, leaves, dividers, path = []) {
  if (isLeaf(node)) {
    leaves.push({ node, box, path, paneId: path.join(".") || "root" });
    return;
  }
  const { x, y, width, height } = box;
  const ratio = node.ratio;
  const horizontal = node.axis === "x";
  const first = horizontal ? { ...box, width: width * ratio } : { ...box, height: height * ratio };
  const second = horizontal
    ? { ...box, x: x + first.width, width: width - first.width }
    : { ...box, y: y + first.height, height: height - first.height };
  dividers.push(...dividerSegments(node, box, first, second, path));
  measure(node.first, first, leaves, dividers, [...path, "first"]);
  measure(node.second, second, leaves, dividers, [...path, "second"]);
}

const aligned = (node) => !isLeaf(node.first) && !isLeaf(node.second)
  && node.first.axis !== node.axis && node.second.axis !== node.axis
  && Math.abs(node.first.ratio - node.second.ratio) < 0.001;

// A divider whose two sides split at the same place is drawn as two segments.
// Each segment can move alone. With MOD, all segments on one line move together.
function dividerSegments(node, box, first, second, path) {
  const horizontal = node.axis === "x";
  const line = horizontal ? box.x + first.width : box.y + first.height;
  const base = { axis: node.axis, ratio: node.ratio, box, path, line };
  if (!aligned(node)) {
    return [{ ...base, id: path.join(".") || "root", part: null,
      span: horizontal ? [box.y, box.y + box.height] : [box.x, box.x + box.width] }];
  }
  const cross = node.first.ratio;
  return ["first", "second"].map((part) => {
    const segment = horizontal
      ? (part === "first" ? { ...box, height: box.height * cross } : { ...box, y: box.y + box.height * cross, height: box.height * (1 - cross) })
      : (part === "first" ? { ...box, width: box.width * cross } : { ...box, x: box.x + box.width * cross, width: box.width * (1 - cross) });
    return { ...base, id: (path.join(".") || "root") + ":" + part, part, segmentBox: segment,
      span: horizontal ? [segment.y, segment.y + segment.height] : [segment.x, segment.x + segment.width] };
  });
}

// Swap a grid of two splits so that one half of the divider can move alone:
// columns of rows become rows of columns, or the reverse.
export function transposeSplit(tree, path) {
  if (path.length) {
    const [branch, ...rest] = path;
    return { ...tree, [branch]: transposeSplit(tree[branch], rest) };
  }
  if (!aligned(tree)) return tree;
  const { first, second } = tree;
  return {
    axis: first.axis,
    ratio: first.ratio,
    first: { axis: tree.axis, ratio: tree.ratio, first: first.first, second: second.first },
    second: { axis: tree.axis, ratio: tree.ratio, first: first.second, second: second.second },
  };
}

// Segments on the same line that touch end to end, starting from one segment.
export function linkedSegments(segments, start) {
  const same = segments.filter((other) => other.axis === start.axis && Math.abs(other.line - start.line) < 0.05);
  const group = [start];
  let grown = true;
  while (grown) {
    grown = false;
    for (const other of same) {
      if (group.includes(other)) continue;
      if (group.some((member) => other.span[0] <= member.span[1] + 0.05 && member.span[0] <= other.span[1] + 0.05)) {
        group.push(other);
        grown = true;
      }
    }
  }
  return group;
}

export const isModKey = (event) => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "")
  ? event.metaKey : event.ctrlKey;

function position({ x, y, width, height }) {
  return { left: x + "%", top: y + "%", width: width + "%", height: height + "%" };
}

function dropZoneAt(bounds, clientX, clientY) {
  const x = (clientX - bounds.left) / bounds.width;
  const y = (clientY - bounds.top) / bounds.height;
  const distances = [x, 1 - x, y, 1 - y];
  const nearest = Math.min(...distances);
  return nearest < 0.25 ? edges[distances.indexOf(nearest)] : "centre";
}

function hasDragType(event, type) {
  const types = event?.dataTransfer?.types;
  if (!types) return false;
  return typeof types.includes === "function" ? types.includes(type) : Array.from(types).includes(type);
}

export function isSidebarThreadDrag(event) {
  if (hasDragType(event, sidebarSectionDragType)) return false;
  return hasDragType(event, sidebarThreadDragType) || hasDragType(event, sidebarBulkThreadDragType);
}

export function getSidebarDraggedThreadKey(event) {
  const direct = event?.dataTransfer?.getData?.(sidebarThreadDragType);
  if (direct && parsePaneKey(direct)) return direct;
  const fallback = globalThis.__t3DraggedThread?.key;
  if (typeof fallback === "string" && parsePaneKey(fallback)) return fallback;
  const rawBulk = event?.dataTransfer?.getData?.(sidebarBulkThreadDragType);
  if (rawBulk) {
    try {
      const parsed = JSON.parse(rawBulk);
      if (Array.isArray(parsed)) {
        const first = parsed.find((item) => typeof item === "string" && parsePaneKey(item));
        if (first) return first;
      }
    } catch {
      // Ignore malformed bulk drag payloads.
    }
  }
  return null;
}

export function dropZoneLabel(zone) {
  if (zone === "left") return "+ Split left";
  if (zone === "right") return "+ Split right";
  if (zone === "top") return "+ Split top";
  if (zone === "bottom") return "+ Split bottom";
  if (zone === "centre") return "Open here";
  return null;
}

function setThreadDraggingAttr(active) {
  const docEl = typeof document !== "undefined" ? document.documentElement : null;
  if (!docEl) return;
  if (active) docEl.setAttribute("data-t3-split-thread-dragging", "");
  else docEl.removeAttribute("data-t3-split-thread-dragging");
}

function endDrag() {
  document.documentElement.removeAttribute("data-t3-split-dragging");
}

// Pointer events can outpace paint. Keep only the latest position and
// apply it before pointerup, even when a frame has not run yet.
function frameMove(apply) {
  let frame = null;
  let latest = null;
  const flush = () => {
    frame = null;
    const event = latest;
    latest = null;
    if (event) apply(event);
  };
  const move = (event) => {
    latest = event;
    if (frame !== null) return;
    if (typeof window.requestAnimationFrame === "function") frame = window.requestAnimationFrame(flush);
    else flush();
  };
  const finish = (commit) => {
    if (frame !== null) window.cancelAnimationFrame?.(frame);
    frame = null;
    if (commit) flush();
    latest = null;
  };
  return { move, finish };
}

// The pane handle uses pointer events, not native drag and drop. A native drag
// cannot start from a button in every engine, and in Desktop a window drag region
// can take the press. The workspace receives "t3-split-pointer-drag" events.
function beginPointerDrag({ clientX, clientY }, key, onStop) {
  let moving = false;
  const emit = (phase, event) => window.dispatchEvent(new CustomEvent("t3-split-pointer-drag", {
    detail: { phase, key, x: event?.clientX, y: event?.clientY },
  }));
  const preview = frameMove(event => emit("move", event));
  const move = (event) => {
    if (!moving) {
      if (Math.hypot(event.clientX - clientX, event.clientY - clientY) < 4) return;
      moving = true;
      document.documentElement.setAttribute("data-t3-split-dragging", "");
    }
    event.preventDefault();
    preview.move(event);
  };
  let stopped = false;
  const stop = (event, phase) => {
    if (stopped) return;
    stopped = true;
    preview.finish(false);
    onStop();
    window.removeEventListener("blur", cancel);
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", drop, true);
    window.removeEventListener("pointercancel", cancel, true);
    window.removeEventListener("keydown", escape, true);
    if (moving) emit(phase, event);
    endDrag();
  };
  const drop = (event) => stop(event, "drop");
  const cancel = () => stop(null, "cancel");
  const escape = (event) => {
    if (event.key === "Escape") cancel();
  };
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", drop, true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("keydown", escape, true);
  window.addEventListener("blur", cancel);
  return cancel;
}

// The workspace publishes its pane count so each breadcrumb can show pane controls.
let paneState = { count: 0, maximised: false };
const paneListeners = new Set();
function publishPanes(next) {
  if (next.count === paneState.count && next.maximised === paneState.maximised) return;
  paneState = next;
  for (const listener of paneListeners) listener();
}
function subscribePanes(listener) {
  paneListeners.add(listener);
  return () => paneListeners.delete(listener);
}

// Ask the workspace to show a chat. An edge zone opens it in a new pane on that side.
export function openChatInPane(key, zone = "centre") {
  window.dispatchEvent(new CustomEvent("t3-split-add-chat", { detail: { key, zone } }));
}

function paneCommand(action, key) {
  window.dispatchEvent(new CustomEvent("t3-split-pane-command", { detail: { action, key } }));
}

function PaneControls({ React, jsx, chatKey }) {
  const cancelDrag = React.useRef(null);
  React.useEffect(() => () => cancelDrag.current?.(), [chatKey]);
  const panes = React.useSyncExternalStore(subscribePanes, () => paneState, () => paneState);
  const icon = (label, glyph, action) => jsx("button", {
    type: "button",
    className: "t3-split-breadcrumb-button",
    title: label,
    "aria-label": label,
    onClick: (event) => {
      event.stopPropagation();
      paneCommand(action, chatKey);
    },
    children: glyph,
  }, action);
  return [
    jsx("button", {
      type: "button",
      className: "t3-split-breadcrumb-button t3-split-breadcrumb-handle",
      title: "Drag to a pane edge to split, or to a pane centre to replace its chat",
      "aria-label": "Move chat pane",
      onPointerDown: (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        cancelDrag.current?.();
        cancelDrag.current = beginPointerDrag(event, chatKey, () => { cancelDrag.current = null; });
      },
      children: "⠿",
    }, "handle"),
    panes.count > 1 && icon(
      panes.maximised ? "Restore chat panes" : "Maximise chat pane",
      panes.maximised ? "↙" : "□",
      "maximise",
    ),
    panes.count > 1 && icon("Close chat pane", "×", "close"),
  ];
}

function SplitBreadcrumbControls({ React, jsx, chatKey }) {
  const ctx = getSplitPaneContext(React);
  const splitCtx = typeof React?.useContext === "function" && ctx
    ? React.useContext(ctx)
    : null;
  const effectiveKey = isDraftKey(splitCtx?.key)
    ? splitCtx.key
    : (parsePaneKey(chatKey) ? chatKey : splitCtx?.key ?? null);
  if (!parsePaneKey(effectiveKey)) return null;
  return jsx("span", {
    className: "t3-split-breadcrumb-controls",
    "data-thread-selection-safe": true,
    children: jsx(PaneControls, { React, jsx, chatKey: effectiveKey }),
  }, "t3-split-controls");
}

// Prepend the pane controls to the thread breadcrumb row, left of the project icon.
export function splitBreadcrumb(React, jsx, element, chatKey) {
  if (!React.isValidElement(element)) return element;
  const children = React.Children.toArray(element.props.children);
  return React.cloneElement(element, undefined,
    jsx(SplitBreadcrumbControls, { React, jsx, chatKey }, "t3-split-controls-slot"),
    ...children);
}

let splitPaneContext = null;

export function getSplitPaneContext(React) {
  if (!splitPaneContext && typeof React?.createContext === "function") {
    splitPaneContext = React.createContext(null);
  }
  return splitPaneContext;
}

export function resolveSplitEventKey(embedded, splitPane, splitContext, fallbackKey) {
  if (embedded) return null;
  if (typeof splitPane === "string" && splitPane) return splitPane;
  if (typeof splitContext?.key === "string" && splitContext.key) return splitContext.key;
  return splitPane ? (fallbackKey ?? null) : null;
}

function CloseMissingDraftPane({ React, paneKey }) {
  const ctx = getSplitPaneContext(React);
  const splitCtx = typeof React?.useContext === "function" && ctx
    ? React.useContext(ctx)
    : null;
  const closePane = splitCtx?.closePane;
  React.useEffect(() => {
    if (typeof closePane === "function") {
      closePane(paneKey);
    } else {
      window.dispatchEvent(new CustomEvent("t3-split-pane-command", {
        detail: { action: "close", key: paneKey },
      }));
    }
  }, [paneKey, closePane]);
  return null;
}

export function handleSplitNavigate(React, jsx, navigateElement, paneKey, inactive) {
  if (inactive || !navigateElement) return null;
  if (navigateElement?.props?.to === "/") {
    if (paneKey && isDraftKey(paneKey)) {
      return jsx(CloseMissingDraftPane, { React, paneKey });
    }
    // Server panes never navigate the entire split workspace to "/".
    return null;
  }
  // Only allow an active promoted draft to navigate to its new server thread.
  if (paneKey && isDraftKey(paneKey)) {
    return navigateElement;
  }
  return null;
}

export function ownsSplitEvent(key, target) {
  const workspace = document.querySelector("[data-t3-split-active]");
  if (workspace?.dataset.t3SplitActive !== key) return false;
  const chat = target instanceof Element ? target.closest("[data-t3-split-chat]") : null;
  return chat === null || chat.dataset.t3SplitChat === key;
}

function findSplitPaneByKey(doc, chatKey) {
  if (!doc || typeof chatKey !== "string" || !chatKey) return null;
  const panes = doc.querySelectorAll?.("[data-t3-split-chat]");
  if (!panes) return null;
  for (const pane of panes) {
    const key = pane?.dataset?.t3SplitChat ?? pane?.getAttribute?.("data-t3-split-chat") ?? null;
    if (key === chatKey && pane.isConnected !== false) return pane;
  }
  return null;
}

export function findSplitChatKeyForElement(element) {
  if (!element || typeof element !== "object" || typeof element.closest !== "function") {
    return null;
  }
  if (element.isConnected === false) return null;
  const directPane = element.closest("[data-t3-split-chat]");
  const directKey = directPane?.dataset?.t3SplitChat
    ?? directPane?.getAttribute?.("data-t3-split-chat")
    ?? null;
  if (directKey && directPane.isConnected !== false) return directKey;
  const warmPane = element.closest("[data-t3-warm-embed-chat]");
  const warmKey = warmPane?.dataset?.t3WarmEmbedChat
    ?? warmPane?.getAttribute?.("data-t3-warm-embed-chat")
    ?? null;
  if (warmKey && warmPane.isConnected !== false) return warmKey;
  return null;
}

// Resolve the split pane that should receive programmatic focus. Never falls
// back to the first pane in DOM order when another split pane is active.
export function findSplitFocusPane(doc, preferred = null) {
  if (!doc || typeof doc.querySelector !== "function") return null;
  if (typeof preferred === "string" && preferred) {
    const byKey = findSplitPaneByKey(doc, preferred);
    if (byKey) return byKey;
  } else if (preferred && typeof preferred === "object") {
    const directPane = typeof preferred.closest === "function"
      ? preferred.closest("[data-t3-split-chat]")
      : null;
    if (directPane && directPane.isConnected !== false) return directPane;
    const warmPane = typeof preferred.closest === "function"
      ? preferred.closest("[data-t3-warm-embed-chat]")
      : null;
    const warmChatKey = warmPane?.dataset?.t3WarmEmbedChat
      ?? warmPane?.getAttribute?.("data-t3-warm-embed-chat")
      ?? null;
    if (warmChatKey) {
      const byWarmKey = findSplitPaneByKey(doc, warmChatKey);
      if (byWarmKey) return byWarmKey;
    }
  }
  const activePane = doc.querySelector("[data-t3-split-chat][data-split-active]");
  if (activePane && activePane.isConnected !== false) return activePane;
  const focusedChrome = doc.querySelector("[data-t3-split-pane][data-t3-split-focused]");
  const focusedKey = focusedChrome?.dataset?.t3SplitPane
    ?? focusedChrome?.getAttribute?.("data-t3-split-pane")
    ?? null;
  if (focusedKey) {
    const byFocused = findSplitPaneByKey(doc, focusedKey);
    if (byFocused) return byFocused;
  }
  const workspace = doc.querySelector("[data-t3-split-active]");
  const activeKey = workspace?.dataset?.t3SplitActive
    ?? workspace?.getAttribute?.("data-t3-split-active")
    ?? null;
  if (activeKey) {
    const byWorkspace = findSplitPaneByKey(doc, activeKey);
    if (byWorkspace) return byWorkspace;
  }
  return null;
}

export function isInSplitFocusScope(element, scopePane) {
  if (!scopePane) return true;
  const ownerPane = typeof element?.closest === "function"
    ? element.closest("[data-t3-split-chat]")
    : null;
  return ownerPane === null || ownerPane === scopePane;
}

export function findSplitScopedSelector(doc, selector, preferred = null) {
  if (!doc || typeof doc.querySelector !== "function" || !selector) return null;
  const scopePane = findSplitFocusPane(doc, preferred);
  if (scopePane && typeof scopePane.querySelector === "function") {
    const scoped = scopePane.querySelector(selector);
    if (scoped) return scoped;
  }
  return doc.querySelector(selector);
}

export function createSplitWorkspace({
  React,
  jsx,
  SidebarInset,
  ThreadRouteView,
  useNavigate,
  ComposerContext,
  warmEmbedRegistry = getWarmEmbedHostRegistry(),
  runtimeConfigStore = getRuntimeConfigStore(),
  themeStore = getThemeStore(),
  embedStateCache = getEmbedWidgetStateCache(),
  now = () => Date.now(),
  untaggedStateGraceMs,
}) {
  const { use, useEffect, useLayoutEffect, useRef, useState } = React;

  function Chat({ chatKey, active, hidden, modalOpen, box, onActivate, closePane }) {
    const sharedHandle = use(ComposerContext);
    const activeHandle = useRef(null);
    const [localHandle] = useState(() => {
      let current = null;
      return {
        get current() { return current; },
        set current(value) {
          current = value;
          if (activeHandle.current) activeHandle.current.current = value;
        },
      };
    });
    const [target] = useState(() => parsePaneKey(chatKey));
    useLayoutEffect(() => {
      if (!active || !sharedHandle) return;
      // The command palette follows the active pane. Each chat keeps its own ref.
      activeHandle.current = sharedHandle;
      sharedHandle.current = localHandle.current;
      return () => {
        activeHandle.current = null;
        sharedHandle.current = null;
      };
    }, [active, sharedHandle, localHandle]);
    if (!target) return null;
    const SplitPaneContext = getSplitPaneContext(React);
    const routeElement = jsx(ThreadRouteView, {
      target, background: modalOpen, split: { inactive: !active, hidden, key: chatKey },
    });
    const content = SplitPaneContext
      ? jsx(SplitPaneContext.Provider ?? SplitPaneContext, {
          value: { key: chatKey, inactive: !active, hidden, closePane },
          children: routeElement,
        })
      : routeElement;
    return jsx("section", {
      className: "t3-split-chat",
      "data-t3-split-chat": chatKey,
      "data-split-active": active || undefined,
      "data-split-hidden": hidden || undefined,
      inert: hidden || modalOpen,
      style: position(box),
      onPointerDownCapture: onActivate,
      onFocusCapture: onActivate,
      children: jsx(ComposerContext, {
        value: localHandle,
        children: content,
      }),
    });
  }

  function Divider({ segment, linked, onStart, onHover, onChange }) {
    const { axis, box, line, ratio } = segment;
    const area = segment.segmentBox ?? box;
    const horizontal = axis === "x";
    const style = horizontal
      ? { left: line + "%", top: area.y + "%", height: area.height + "%" }
      : { left: area.x + "%", top: line + "%", width: area.width + "%" };
    return jsx("div", {
      className: "t3-split-divider",
      role: "separator",
      tabIndex: 0,
      "aria-label": "Resize chat panes",
      "aria-orientation": horizontal ? "vertical" : "horizontal",
      "aria-valuemin": 15,
      "aria-valuemax": 85,
      "aria-valuenow": Math.round(ratio * 100),
      "data-t3-linked": linked || undefined,
      style,
      onPointerEnter: () => onHover(segment),
      onPointerLeave: () => onHover(null),
      onPointerDown: (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        onStart(event, segment);
      },
      onKeyDown: (event) => {
        const decrease = horizontal ? "ArrowLeft" : "ArrowUp";
        const increase = horizontal ? "ArrowRight" : "ArrowDown";
        if (event.key !== decrease && event.key !== increase) return;
        event.preventDefault();
        event.stopPropagation();
        onChange(ratio + (event.key === decrease ? -0.05 : 0.05));
      },
    });
  }

  return function SplitWorkspace({ target, modalOpen, fallback }) {
    const navigate = useNavigate();
    const routeKey = routeKeyForTarget(target);
    const invalidDraft = target?.kind === "draft" && !routeKey;
    const root = useRef(null);
    const [layout, setLayout] = useState(() => {
      const saved = readLayout();
      return routeKey ? applyRoute(saved, routeKey) : saved;
    });
    const [lastRoute, setLastRoute] = useState(routeKey);
    const [drop, setDrop] = useState(null);
    const [hovered, setHovered] = useState(null);
    const [modHeld, setModHeld] = useState(false);
    const [resizing, setResizing] = useState(null);
    const cancelResize = useRef(null);
    useEffect(() => () => cancelResize.current?.(), []);
    useEffect(() => {
      const track = (event) => setModHeld(isModKey(event));
      const clear = () => setModHeld(false);
      window.addEventListener("keydown", track);
      window.addEventListener("keyup", track);
      window.addEventListener("blur", clear);
      return () => {
        window.removeEventListener("keydown", track);
        window.removeEventListener("keyup", track);
        window.removeEventListener("blur", clear);
      };
    }, []);

    // Without MOD only the grabbed segment moves. A segment of a full-length
    // divider first swaps the grid so that its half becomes its own split.
    // With MOD every divider on the same line moves. The drag runs on window
    // listeners, so it continues when the swap renders new divider elements.
    function startResize(event, grabbed, segments) {
      cancelResize.current?.();
      const whole = isModKey(event);
      const bounds = root.current.getBoundingClientRect();
      const horizontal = grabbed.axis === "x";
      let members;
      if (whole) {
        const seen = new Set();
        members = linkedSegments(segments, grabbed).filter((member) => {
          const key = member.path.join(".");
          return !seen.has(key) && seen.add(key);
        }).map((member) => ({ path: member.path, box: member.box }));
      } else if (grabbed.part) {
        setLayout((current) => ({ ...current, tree: transposeSplit(current.tree, grabbed.path) }));
        members = [{ path: [...grabbed.path, grabbed.part], box: grabbed.segmentBox }];
      } else {
        members = [{ path: grabbed.path, box: grabbed.box }];
      }
      const ids = new Set(whole ? linkedSegments(segments, grabbed).map((member) => member.id)
        : [grabbed.part ? [...grabbed.path, grabbed.part].join(".") : grabbed.id]);
      setResizing(ids);
      const { move, finish } = frameMove((next) => {
        const at = horizontal
          ? (next.clientX - bounds.left) / bounds.width * 100
          : (next.clientY - bounds.top) / bounds.height * 100;
        setLayout((current) => {
          let tree = current.tree;
          for (const { path, box } of members) {
            const start = horizontal ? box.x : box.y;
            const length = horizontal ? box.width : box.height;
            tree = resizeSplit(tree, path, (at - start) / length);
          }
          return { ...current, tree };
        });
      });
      const stop = (event) => {
        finish(event?.type === "pointerup");
        cancelResize.current = null;
        window.removeEventListener("blur", stop);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", stop);
        window.removeEventListener("pointercancel", stop);
        if (event) setResizing(null);
      };
      cancelResize.current = stop;
      window.addEventListener("blur", stop);
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", stop);
      window.addEventListener("pointercancel", stop);
    }
    if (routeKey !== lastRoute) {
      setLastRoute(routeKey);
      if (routeKey) setLayout((current) => applyRoute(current, routeKey));
    }

    function go(key, replace = false) {
      const draft = parseDraftKey(key);
      if (draft) {
        void navigate({ to: "/draft/$draftId", params: { draftId: draft.draftId }, replace });
        return;
      }
      const params = parseThreadKey(key);
      void navigate(params
        ? { to: "/$environmentId/$threadId", params, replace }
        : { to: "/", replace });
    }

    function activate(key) {
      if (layout.active === key || modalOpen) return;
      setLayout((current) => ({ ...current, active: key, tree: selectChat(current.tree, key) }));
      go(key, true);
    }

    function place(source, destination, zone) {
      if (!parsePaneKey(source)) return;
      if (source === destination) {
        activate(source);
        return;
      }
      const tree = placeChat(layout.tree, source, destination, zone);
      if (!findLeaf(tree, source)) return;
      const isEdge = edges.includes(zone);
      setLayout({
        ...layout,
        active: source,
        tree: selectChat(tree, source),
        maximised: isEdge ? false : layout.maximised,
      });
      if (source !== layout.active) go(source, true);
    }

    function resolveDropChrome(event) {
      const container = root.current;
      if (!container) return null;
      const targetEl = event?.target;
      if (targetEl && typeof targetEl.closest === "function") {
        const direct = targetEl.closest(".t3-split-chrome");
        if (direct && container.contains?.(direct)) return direct;
      }
      if (typeof document !== "undefined" && typeof document.elementsFromPoint === "function"
        && Number.isFinite(event?.clientX) && Number.isFinite(event?.clientY)) {
        const hit = document.elementsFromPoint(event.clientX, event.clientY).find((element) =>
          element.classList?.contains?.("t3-split-chrome") && container.contains?.(element));
        if (hit) return hit;
      }
      if (typeof container.querySelector === "function") {
        return container.querySelector(".t3-split-chrome[data-t3-split-focused]")
          ?? container.querySelector(".t3-split-chrome");
      }
      return null;
    }

    function clearThreadDragState() {
      setDrop((old) => (old?.source === "thread" ? null : old));
      setThreadDraggingAttr(false);
    }

    function handleThreadDragOver(event) {
      if (modalOpen || !layout.tree || !isSidebarThreadDrag(event)) return;
      const chrome = resolveDropChrome(event);
      const targetKey = chrome?.dataset?.t3SplitPane ?? chrome?.getAttribute?.("data-t3-split-pane");
      if (!chrome || !targetKey) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      const bounds = chrome.getBoundingClientRect();
      const zone = bounds?.width > 0 && bounds?.height > 0
        ? dropZoneAt(bounds, event.clientX, event.clientY)
        : "centre";
      setThreadDraggingAttr(true);
      setDrop((old) => (old?.key === targetKey && old.zone === zone && old.source === "thread"
        ? old
        : { key: targetKey, zone, source: "thread" }));
    }

    function handleThreadDragLeave(event) {
      const container = root.current;
      const related = event?.relatedTarget;
      if (container && related && container.contains?.(related)) return;
      setDrop((old) => (old?.source === "thread" ? null : old));
    }

    function handleThreadDrop(event) {
      if (modalOpen || !layout.tree || !isSidebarThreadDrag(event)) return;
      const chrome = resolveDropChrome(event);
      const targetKey = chrome?.dataset?.t3SplitPane ?? chrome?.getAttribute?.("data-t3-split-pane");
      if (!chrome || !targetKey) return;
      event.preventDefault();
      event.stopPropagation?.();
      const sourceKey = getSidebarDraggedThreadKey(event);
      const bounds = chrome.getBoundingClientRect();
      const zone = bounds?.width > 0 && bounds?.height > 0
        ? dropZoneAt(bounds, event.clientX, event.clientY)
        : "centre";
      globalThis.__t3DraggedThread = null;
      setDrop(null);
      setThreadDraggingAttr(false);
      if (sourceKey) place(sourceKey, targetKey, zone);
    }

    function close(key) {
      const group = findLeaf(layout.tree, key);
      if (!group) return;
      const tree = removeChat(layout.tree, key);
      const sibling = group.tabs.find((tab) => tab !== key);
      const active = layout.active === key
        ? (sibling ?? (tree && firstLeaf(tree).selected))
        : layout.active;
      setLayout({ tree, active, maximised: layout.maximised && Boolean(tree) });
      if (active !== layout.active) go(active, true);
    }
    const closeRef = useRef(close);
    closeRef.current = close;
    const stableClosePaneRef = useRef(null);
    if (!stableClosePaneRef.current) {
      stableClosePaneRef.current = (key) => closeRef.current?.(key);
    }
    const closePane = stableClosePaneRef.current;

    useEffect(() => {
      if (invalidDraft) {
        void navigate({ to: "/", replace: true });
      }
    }, [invalidDraft, navigate]);

    useEffect(() => {
      try {
        // Keep the last saved server layout intact while any draft pane is open.
        if (containsDraft(layout.tree)) return;
        const persisted = sanitizeLayoutForStorage(layout);
        if (!persisted.tree && layout.tree) return;
        localStorage.setItem(storageKey, JSON.stringify(persisted));
      } catch {
        // A storage restriction affects persistence only.
      }
    }, [layout]);

    // Restore after a reload at the home route. Later navigation still shows Home.
    useEffect(() => {
      if (!target && !modalOpen && location.pathname === "/" && layout.active) {
        go(layout.active, true);
      }
    }, []);

    useEffect(() => {
      const add = ({ detail }) => {
        const key = typeof detail === "string" ? detail : detail?.key;
        const zone = edges.includes(detail?.zone) ? detail.zone : "centre";
        if (!parsePaneKey(key)) return;
        if (modalOpen && !detail?.allowFromModal) return;
        if (!layout.tree || (!routeKey && !modalOpen)) {
          go(key);
        } else if (findLeaf(layout.tree, key)) {
          setLayout((current) => ({ ...current, active: key, tree: selectChat(current.tree, key) }));
          go(key, !modalOpen);
        } else {
          const targetKey = layout.active ?? firstLeaf(layout.tree)?.selected ?? null;
          if (!targetKey) {
            go(key);
            return;
          }
          const tree = placeChat(layout.tree, key, targetKey, zone);
          if (!findLeaf(tree, key)) return;
          setLayout((current) => ({ ...current, active: key, tree: selectChat(tree, key) }));
          if (modalOpen || key !== layout.active) go(key, !modalOpen);
        }
      };
      window.addEventListener("t3-split-add-chat", add);
      return () => {
        window.removeEventListener("t3-split-add-chat", add);
      };
    }, [layout, routeKey, modalOpen, navigate]);

    useEffect(() => {
      if (modalOpen) return;
      const command = ({ detail }) => {
        if (!findLeaf(layout.tree, detail?.key)) return;
        if (detail.action === "close") close(detail.key);
        if (detail.action === "maximise") {
          setLayout((current) => ({
            ...current,
            active: detail.key,
            maximised: !current.maximised,
          }));
          if (detail.key !== layout.active) go(detail.key, true);
        }
      };
      const pointerDrag = ({ detail }) => {
        if (detail.phase === "cancel") {
          setDrop(null);
          return;
        }
        const chrome = document.elementsFromPoint(detail.x, detail.y).find((element) =>
          element.classList.contains("t3-split-chrome") && root.current?.contains(element));
        const target = chrome?.dataset.t3SplitPane;
        const zone = target && dropZoneAt(chrome.getBoundingClientRect(), detail.x, detail.y);
        if (detail.phase === "move") {
          setDrop((old) => !target ? null
            : old?.key === target && old.zone === zone ? old : { key: target, zone });
          return;
        }
        setDrop(null);
        if (target) place(detail.key, target, zone);
      };
      window.addEventListener("t3-split-pointer-drag", pointerDrag);
      window.addEventListener("t3-split-pane-command", command);
      let iframeFocusTimer = null;
      const clearIframeFocusTimer = () => {
        if (iframeFocusTimer !== null) {
          clearTimeout(iframeFocusTimer);
          iframeFocusTimer = null;
        }
      };
      const activateFocusedPaneIframe = () => {
        const activeEl = document.activeElement ?? null;
        if (!activeEl || String(activeEl.tagName || "").toUpperCase() !== "IFRAME") return false;
        if (!root.current?.contains?.(activeEl)) return false;
        if (typeof activeEl.closest === "function" && activeEl.closest("[data-t3-warm-embed-chat]")) {
          return false;
        }
        const key = findSplitChatKeyForElement(activeEl);
        if (!key || key === layout.active || !findLeaf(layout.tree, key)) return false;
        activate(key);
        return true;
      };
      const onWindowBlur = () => {
        if (activateFocusedPaneIframe()) return;
        clearIframeFocusTimer();
        iframeFocusTimer = setTimeout(() => {
          iframeFocusTimer = null;
          activateFocusedPaneIframe();
        }, 0);
      };
      const onWindowFocus = () => {
        clearIframeFocusTimer();
        activateFocusedPaneIframe();
      };
      window.addEventListener("blur", onWindowBlur);
      window.addEventListener("focus", onWindowFocus);
      const onSidebarThreadDrag = ({ detail }) => {
        if (detail?.phase === "start") {
          setThreadDraggingAttr(Boolean(routeKey && layout.tree));
          return;
        }
        clearThreadDragState();
      };
      const onGlobalDragEnd = () => {
        globalThis.__t3DraggedThread = null;
        clearThreadDragState();
      };
      const onGlobalKeyDown = (event) => {
        if (event?.key === "Escape") {
          globalThis.__t3DraggedThread = null;
          clearThreadDragState();
        }
      };
      window.addEventListener("t3-sidebar-thread-drag", onSidebarThreadDrag);
      window.addEventListener("dragend", onGlobalDragEnd);
      window.addEventListener("drop", onGlobalDragEnd);
      window.addEventListener("blur", clearThreadDragState);
      window.addEventListener("keydown", onGlobalKeyDown, true);
      return () => {
        clearIframeFocusTimer();
        setThreadDraggingAttr(false);
        window.removeEventListener("blur", onWindowBlur);
        window.removeEventListener("focus", onWindowFocus);
        window.removeEventListener("t3-split-pointer-drag", pointerDrag);
        window.removeEventListener("t3-split-pane-command", command);
        window.removeEventListener("t3-sidebar-thread-drag", onSidebarThreadDrag);
        window.removeEventListener("dragend", onGlobalDragEnd);
        window.removeEventListener("drop", onGlobalDragEnd);
        window.removeEventListener("blur", clearThreadDragState);
        window.removeEventListener("keydown", onGlobalKeyDown, true);
      };
    }, [layout, routeKey, modalOpen, navigate]);

    const paneCount = layout.tree ? chatCount(layout.tree) : 0;
    useEffect(() => {
      publishPanes({ count: paneCount, maximised: layout.maximised && paneCount > 1 });
    }, [paneCount, layout.maximised]);
    useEffect(() => () => publishPanes({ count: 0, maximised: false }), []);
    // The sidebar keeps every chat that a pane shows visible, also in a collapsed section.
    const openKeys = layout.tree ? chatKeys(layout.tree).join("\n") : "";
    useEffect(() => {
      globalThis.__t3OpenChats = openKeys ? openKeys.split("\n") : [];
      window.dispatchEvent(new Event("t3-open-chats"));
    }, [openKeys]);

    const activeThreadKeyRef = useRef(null);
    const activeContextKey = routeKey ? (layout.active ?? routeKey) : null;
    activeThreadKeyRef.current = activeContextKey;

    const openThreadRef = useRef(null);
    openThreadRef.current = ({ environmentId, threadId }) => {
      const key = threadKey({ environmentId, threadId });
      setLayout((current) => {
        const next = applyRoute(current, key);
        return next.tree ? { ...next, tree: selectChat(next.tree, key) } : next;
      });
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId },
      });
      return { ok: true };
    };

    useEffect(() => {
      const openThread = (target) => openThreadRef.current?.(target) ?? {
        ok: false,
        error: "open_thread handler is not available",
      };
      const feedRegistry = getAttentionFeedRegistry();
      feedRegistry.start();
      void runtimeConfigStore.load();
      const disposeOpenThread = setHostOpenThreadHandler(openThread);
      const disposeComposer = installComposerBridge({
        composerBridge: getSharedComposerBridge(),
        openThread,
        resolveThreadId: (threadId) => getHostThreadIdResolver()?.(threadId) ?? null,
      });
      const disposeMomento = installMomentoBridge(undefined, {
        getThreadId: () => parseThreadKey(activeThreadKeyRef.current)?.threadId ?? null,
        handleTopLevelComposer: false,
        openThread,
      });
      const openStatusViewThread = (threadLink) => {
        if (typeof threadLink === "string") {
          const parsed = parseT3ThreadHref(threadLink);
          if (!parsed.ok) return { ok: false, error: parsed.error };
          return openThread({
            environmentId: parsed.environmentId,
            threadId: parsed.threadId,
            href: threadLink.trim(),
          });
        }
        const parsed = parseOpenThreadTarget(threadLink);
        if (!parsed.ok) return { ok: false, error: parsed.error };
        return openThread({
          environmentId: parsed.environmentId,
          threadId: parsed.threadId,
        });
      };
      const canHandleStatusViewAction = (action) => {
        if (!action || typeof action !== "object") return false;
        if (action.kind === "action_ref" && typeof action.actionRef === "string") {
          const ref = action.actionRef.trim();
          if (!ref) return false;
          if (ref.toLowerCase().startsWith("t3-thread://")) {
            return parseT3ThreadHref(ref).ok;
          }
          if (ref.startsWith("http://") || ref.startsWith("https://")) {
            try {
              const parsed = new URL(ref);
              return parsed.protocol === "http:" || parsed.protocol === "https:";
            } catch {
              return false;
            }
          }
          return false;
        }
        if (action.kind === "open_thread") {
          if (typeof action.threadLink === "string") {
            return parseT3ThreadHref(action.threadLink).ok;
          }
          return parseOpenThreadTarget(action.threadLink).ok;
        }
        return action.kind === "open_link";
      };
      const handleStatusViewAction = (action) => {
        if (!action || typeof action !== "object") return { ok: false, error: "invalid action" };
        if (action.kind === "open_thread" && action.threadLink) {
          return openStatusViewThread(action.threadLink);
        }
        if (action.kind === "open_link" && typeof action.href === "string") {
          try {
            const parsed = new URL(action.href);
            if (parsed.protocol === "http:" || parsed.protocol === "https:") {
              window.open?.(parsed.href, "_blank", "noopener,noreferrer");
              return { ok: true };
            }
          } catch {
            return { ok: false, error: "invalid action link" };
          }
          return { ok: false, error: "disallowed link protocol" };
        }
        if (action.kind === "action_ref" && typeof action.actionRef === "string") {
          const ref = action.actionRef.trim();
          if (!ref) return { ok: false, error: "empty actionRef" };
          if (ref.toLowerCase().startsWith("t3-thread://")) {
            return openStatusViewThread(ref);
          }
          if (ref.startsWith("http://") || ref.startsWith("https://")) {
            try {
              const parsed = new URL(ref);
              if (parsed.protocol === "http:" || parsed.protocol === "https:") {
                window.open?.(parsed.href, "_blank", "noopener,noreferrer");
                return { ok: true };
              }
            } catch {
              return { ok: false, error: "invalid actionRef url" };
            }
          }
          return { ok: false, error: "unsupported actionRef" };
        }
        return { ok: false, error: "unsupported action" };
      };
      const disposeStatusViews = installStatusViewObserver({
        onOpenThread: openStatusViewThread,
        onAction: handleStatusViewAction,
        canHandleAction: canHandleStatusViewAction,
      });
      const disposeOrchestrators = installAgentOrchestratorObserver({
        onOpenThread: openStatusViewThread,
      });
      return () => {
        warmEmbedRegistry?.syncPanes?.([]);
        feedRegistry.stop();
        disposeOpenThread();
        disposeComposer();
        disposeMomento();
        disposeStatusViews();
        disposeOrchestrators();
      };
    }, []);

    const attentionFeedHost = jsx(AttentionFeedHost, {
      React,
      jsx,
    }, "attention-feed-host");

    // Keep chats as flat, keyed siblings so moving a pane preserves its mounted view.
    const leaves = [];
    const dividers = [];
    if (layout.tree) {
      measure(layout.tree, full, leaves, dividers);
    }
    const paneEntries = leaves.map(({ node, paneId }) => ({
      paneId,
      chatKeys: node.tabs,
    }));
    const paneMappingKey = paneEntries
      .map(({ paneId, chatKeys: keys }) => `${paneId}=${keys.join(",")}`)
      .join("|");
    warmEmbedRegistry?.syncPanes?.(paneEntries);
    useLayoutEffect(() => {
      warmEmbedRegistry?.flushPaneMapping?.();
    }, [warmEmbedRegistry, paneMappingKey]);

    const emptyFallback = fallback ?? (invalidDraft
      ? jsx("div", {
          className: "t3-split-invalid-draft",
          role: "status",
          children: "This draft link is invalid.",
        }, "invalid-draft")
      : null);

    if (!layout.tree) {
      return [attentionFeedHost, emptyFallback];
    }
    const hoveredSegment = hovered && dividers.find((segment) => segment.id === hovered.id);
    const highlighted = resizing ?? new Set(hoveredSegment
      ? (modHeld ? linkedSegments(dividers, hoveredSegment) : [hoveredSegment]).map((segment) => segment.id)
      : []);
    const show = Boolean(routeKey);
    const canMaximise = leaves.length > 1;
    const activeKey = show && !modalOpen && routeKey === layout.active ? layout.active : null;
    const anyMaximised = layout.maximised && canMaximise;
    return [
      attentionFeedHost,
      jsx(SidebarInset, {
        // The frame shows the same surface as the sidebar: surface-grain over the app background.
        className: "t3-split-workspace surface-grain",
        "data-t3-split-active": activeKey ?? undefined,
        hidden: !show,
        inert: modalOpen || !show,
        children: [
          jsx("div", {
            className: "t3-split-root",
            ref: root,
            onDragOver: handleThreadDragOver,
            onDragLeave: handleThreadDragLeave,
            onDrop: handleThreadDrop,
            children: [
              ...leaves.flatMap(({ node, box, paneId }) => {
                const focused = node.tabs.includes(layout.active);
                const visible = show && (!anyMaximised || focused);
                const rect = anyMaximised && focused ? full : box;
                const selected = node.selected;
                const isDropTarget = drop?.key === selected;
                const activeDropLabel = isDropTarget ? dropZoneLabel(drop?.zone) : null;
                return [
                  ...node.tabs.map((key) => jsx(Chat, {
                    chatKey: key, active: key === activeKey,
                    hidden: !visible || key !== selected, modalOpen, box: rect,
                    onActivate: () => activate(key),
                    closePane,
                  }, "chat:" + key)),
                  visible && jsx("div", {
                    className: "t3-split-chrome",
                    "data-t3-split-pane": selected,
                    "data-t3-split-focused": focused || undefined,
                    "data-drop-zone": isDropTarget ? drop.zone : undefined,
                    "data-drop-source": isDropTarget ? (drop.source ?? "pane") : undefined,
                    style: position(rect),
                    children: activeDropLabel
                      ? jsx("span", {
                          className: "t3-split-drop-badge",
                          "data-drop-zone": drop.zone,
                          children: activeDropLabel,
                        }, "drop-badge")
                      : null,
                  }, "chrome:" + paneId),
                ];
              }),
              jsx("div", {
                className: "t3-warm-embed-host",
                style: { pointerEvents: "none" },
                children: leaves.map(({ node, box, paneId }) => {
                  const focused = node.tabs.includes(layout.active);
                  const visible = show && (!anyMaximised || focused);
                  const rect = anyMaximised && focused ? full : box;
                  return jsx(WarmComposerEmbedLayer, {
                    React,
                    jsx,
                    paneId,
                    chatKey: node.selected,
                    paneVisible: visible,
                    modalOpen,
                    box: rect,
                    onActivate: () => activate(node.selected),
                    warmEmbedRegistry,
                    runtimeConfigStore,
                    themeStore,
                    embedStateCache,
                    now,
                    untaggedStateGraceMs,
                  }, "warm-embeds:" + paneId);
                }),
              }, "warm-embed-host"),
              !anyMaximised && dividers.map((segment) => jsx(Divider, {
                segment,
                linked: highlighted.has(segment.id),
                onHover: setHovered,
                onStart: (event, grabbed) => startResize(event, grabbed, dividers),
                onChange: (ratio) => setLayout((current) => ({
                  ...current,
                  tree: resizeSplit(current.tree, segment.path, ratio),
                })),
              }, "divider:" + segment.id)),
            ],
          }, "split-root"),
        ],
      }, "split-workspace"),
      !show && emptyFallback,
    ];
  };
}
