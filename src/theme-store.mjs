export const HOST_THEME_CSS_VARS = Object.freeze([
  "--background",
  "--card",
  "--popover",
  "--muted",
  "--secondary",
  "--sidebar",
  "--sidebar-border",
  "--surface-2",
  "--border",
  "--foreground",
  "--muted-foreground",
  "--primary",
  "--success",
  "--info",
  "--warning",
  "--destructive",
  "--radius",
  "--font-sans",
  "--font-mono",
  "--bg-elevated",
  "--bg-hover",
  "--accent",
  "--text",
  "--text-muted",
  "--danger",
  "--shadow-2",
]);

const HOST_THEME_CSS_VAR_SOURCES = Object.freeze({
  "--card": ["--card", "--background"],
  "--surface-2": ["--surface-2", "--secondary", "--muted"],
  "--bg-elevated": ["--bg-elevated", "--card", "--background"],
  "--bg-hover": ["--bg-hover", "--accent", "--muted", "--secondary"],
  "--accent": ["--primary"],
  "--text": ["--text", "--foreground"],
  "--text-muted": ["--text-muted", "--muted-foreground"],
  "--danger": ["--danger", "--destructive", "--error"],
});

export function readHostThemeCssVars(
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
) {
  const root = documentImpl?.documentElement ?? null;
  if (!root || typeof windowImpl?.getComputedStyle !== "function") return null;
  let computed;
  try {
    computed = windowImpl.getComputedStyle(root);
  } catch {
    return null;
  }
  if (!computed || typeof computed.getPropertyValue !== "function") return null;
  const vars = {};
  let count = 0;
  for (const name of HOST_THEME_CSS_VARS) {
    const sources = HOST_THEME_CSS_VAR_SOURCES[name] ?? [name];
    let value = "";
    for (const source of sources) {
      const candidate = computed.getPropertyValue(source)?.trim?.() ?? "";
      if (candidate) {
        value = candidate;
        break;
      }
    }
    if (value) {
      vars[name] = value;
      count += 1;
    }
  }
  return count > 0 ? vars : null;
}

export function detectDocumentTheme(
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
) {
  const root = documentImpl?.documentElement ?? null;
  if (root) {
    const dataTheme = typeof root.getAttribute === "function" ? root.getAttribute("data-theme") : null;
    if (dataTheme === "light" || dataTheme === "dark") return dataTheme;
    if (root.classList?.contains?.("dark")) return "dark";
    if (root.classList?.contains?.("light")) return "light";
    if (typeof windowImpl?.getComputedStyle === "function") {
      try {
        const computed = windowImpl.getComputedStyle(root);
        const rawScheme = (
          typeof computed?.colorScheme === "string" && computed.colorScheme.trim()
            ? computed.colorScheme
            : computed?.getPropertyValue?.("color-scheme") ?? ""
        ).trim().toLowerCase();
        const tokens = rawScheme.split(/\s+/).filter(Boolean);
        const hasLight = tokens.includes("light");
        const hasDark = tokens.includes("dark");
        if (hasDark && !hasLight) return "dark";
        if (hasLight && !hasDark) return "light";
      } catch {
        // Ignore getComputedStyle errors in restricted runtimes.
      }
    }
  }
  if (typeof windowImpl?.matchMedia === "function") {
    try {
      return windowImpl.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    } catch {
      // Ignore matchMedia errors in restricted runtimes.
    }
  }
  return "dark";
}

function computeThemeSignature(theme, documentImpl, windowImpl) {
  const root = documentImpl?.documentElement ?? null;
  const themeId = root?.getAttribute?.("data-theme-id") ?? "";
  const dataTheme = root?.getAttribute?.("data-theme") ?? "";
  const className = typeof root?.className === "string" ? root.className : "";
  const cssVars = readHostThemeCssVars(documentImpl, windowImpl);
  return `${theme}\0${themeId}\0${dataTheme}\0${className}\0${JSON.stringify(cssVars)}`;
}

export function createThemeStore({
  documentImpl = globalThis.document ?? null,
  windowImpl = globalThis.window ?? null,
} = {}) {
  let theme = detectDocumentTheme(documentImpl, windowImpl);
  let signature = computeThemeSignature(theme, documentImpl, windowImpl);
  let revision = 0;
  const listeners = new Set();
  let observer = null;
  let mediaQuery = null;

  function sync() {
    const next = detectDocumentTheme(documentImpl, windowImpl);
    const nextSignature = computeThemeSignature(next, documentImpl, windowImpl);
    if (next === theme && nextSignature === signature) return;
    theme = next;
    signature = nextSignature;
    revision += 1;
    for (const listener of listeners) listener();
  }

  function attach() {
    if (observer || mediaQuery) return;
    const root = documentImpl?.documentElement ?? null;
    const ObserverCtor = windowImpl?.MutationObserver ?? globalThis.MutationObserver;
    if (root && typeof ObserverCtor === "function") {
      observer = new ObserverCtor(sync);
      observer.observe(root, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-theme-id"] });
    }
    if (typeof windowImpl?.matchMedia === "function") {
      try {
        mediaQuery = windowImpl.matchMedia("(prefers-color-scheme: dark)");
        mediaQuery.addEventListener?.("change", sync);
      } catch {
        mediaQuery = null;
      }
    }
    sync();
  }

  function detach() {
    observer?.disconnect?.();
    observer = null;
    mediaQuery?.removeEventListener?.("change", sync);
    mediaQuery = null;
  }

  function subscribe(listener) {
    if (listeners.size === 0) attach();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) detach();
    };
  }

  return {
    subscribe,
    getSnapshot: () => theme,
    getRevision: () => revision,
    sync,
  };
}

let sharedThemeStore = null;
let sharedThemeStoreDocument = null;
let sharedThemeStoreWindow = null;
export function getThemeStore() {
  const documentImpl = globalThis.document ?? null;
  const windowImpl = globalThis.window ?? null;
  if (!sharedThemeStore || sharedThemeStoreDocument !== documentImpl || sharedThemeStoreWindow !== windowImpl) {
    sharedThemeStore = createThemeStore({ documentImpl, windowImpl });
    sharedThemeStoreDocument = documentImpl;
    sharedThemeStoreWindow = windowImpl;
  }
  return sharedThemeStore;
}
