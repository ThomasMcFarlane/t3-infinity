import { getHostOpenThreadHandler, parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import { openRightPanelDeepLink } from "./right-panel-slot.mjs";
import {
  HOST_THEME_CSS_VARS,
  getThemeStore,
  readHostThemeCssVars,
} from "./theme-store.mjs";

const T3_THREAD_SCHEME_PREFIX = "t3-thread://";
const BRIDGE_MARKER = "__t3ThreadLinkBridgeInstalled";
const THEME_CSS_VAR_ALIASES = Object.freeze({
  "--surface-1": ["--card", "--background"],
  "--surface-3": ["--muted", "--secondary"],
  "--text-primary": ["--text", "--foreground"],
  "--text-secondary": ["--text-muted", "--muted-foreground"],
  "--border-subtle": ["--border"],
  "--border-strong": ["--sidebar-border", "--border"],
});
const THEME_CSS_VAR_NAMES = Object.freeze([
  ...HOST_THEME_CSS_VARS,
  ...Object.keys(THEME_CSS_VAR_ALIASES),
]);
const THEME_CSS_VALUE_RE = /[\u0000-\u001f\u007f{};]/;
const THEME_CSS_ALLOWED_CHARS_RE = /^[A-Za-z0-9#%(),.'"/+*_\s-]+$/;
const THEME_CSS_UNSAFE_RE = /(?:url\s*\(|image-set\s*\(|expression\s*\(|@import\b|behavior\s*:|-moz-binding\b)/i;

function decodeCssEscapes(value) {
  return value
    .replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[\t\n\f\r ]?)/g, (_, hex) => {
      const codePoint = Number.parseInt(hex, 16);
      return codePoint === 0 || codePoint > 0x10ffff ? "�" : String.fromCodePoint(codePoint);
    })
    .replace(/\\(.)/g, "$1");
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object") return false;
  try {
    if (Object.prototype.toString.call(value) !== "[object Object]") return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === null || prototype === Object.prototype || prototype?.constructor?.name === "Object";
  } catch {
    return false;
  }
}

function sanitiseThemeCssValue(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  const decoded = decodeCssEscapes(trimmed);
  if (
    !trimmed
    || THEME_CSS_VALUE_RE.test(decoded)
    || /<\/?style\b/i.test(decoded)
    || THEME_CSS_UNSAFE_RE.test(decoded)
    || !THEME_CSS_ALLOWED_CHARS_RE.test(decoded)
  ) return "";
  return trimmed;
}

function normaliseThemeCssVars(cssVars) {
  const input = isPlainObject(cssVars) ? cssVars : {};
  const output = {};
  for (const name of HOST_THEME_CSS_VARS) {
    const value = sanitiseThemeCssValue(input[name]);
    if (value) output[name] = value;
  }
  for (const [alias, sources] of Object.entries(THEME_CSS_VAR_ALIASES)) {
    for (const source of sources) {
      if (output[source]) {
        output[alias] = output[source];
        break;
      }
    }
  }
  return output;
}

function serialiseThemePayload(theme = "dark", cssVars = null) {
  const payload = {
    theme: theme === "light" ? "light" : "dark",
    cssVars: normaliseThemeCssVars(cssVars),
  };
  return JSON.stringify(payload).replace(/[<>&]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * Returns true when `rawHref` starts with `t3-thread://` (case-insensitive, trimmed).
 */
export function isT3ThreadSchemeHref(rawHref) {
  if (typeof rawHref !== "string") return false;
  return rawHref.trim().toLowerCase().startsWith(T3_THREAD_SCHEME_PREFIX);
}

function buildBridgeScript(mode, { theme = "dark", cssVars = null } = {}) {
  const isOpenLink = mode === "ui/open-link";
  const postExpr = isOpenLink
    ? 'window.parent.postMessage({jsonrpc:"2.0",id:"t3-thread-link-"+(++seq),method:"ui/open-link",params:{url:trimmed,metaKey:Boolean(e.metaKey),ctrlKey:Boolean(e.ctrlKey)}},"*")'
    : 'window.parent.postMessage({type:"t3:open_thread",href:trimmed},"*")';
  const originGuard = isOpenLink
    ? [
        "try{",
        'if(window.origin!=="null"||window.self===window.top){',
        'try{URL.revokeObjectURL(location.href.split("#")[0]);}catch(_){}',
        "try{window.stop();}catch(_){}",
        'try{location.replace("about:blank");}catch(_){}',
        'try{document.open();document.write("");document.close();}catch(_){}',
        "return;",
        "}",
        "}catch(_){",
        "try{window.stop();}catch(__){}",
        'try{location.replace("about:blank");}catch(__){}',
        "return;",
        "}",
      ].join("")
    : "";
  const hashListener = isOpenLink
    ? [
        'if(typeof window.addEventListener==="function"){',
        'window.addEventListener("click",function(e){',
        "if(e.defaultPrevented||e.button!==0)return;",
        "var t=e.target;",
        'if(!t||typeof t.closest!=="function")return;',
        'var a=t.closest("a[href]");',
        "if(!a)return;",
        'var href=a.getAttribute("href");',
        'if(typeof href!=="string")return;',
        "var trimmed=href.trim();",
        'if(trimmed.toLowerCase().indexOf("t3-thread://")===0)return;',
        'var isHashOnly=trimmed.charAt(0)==="#";',
        'var hashStr="";',
        "var isSameDocHash=isHashOnly;",
        "if(isHashOnly){hashStr=trimmed.slice(1);}",
        "else{try{",
        "var curUrl=new URL(window.location.href);",
        "var resUrl=new URL(trimmed,curUrl.href);",
        'if(resUrl.hash&&resUrl.href.split("#",1)[0]===curUrl.href.split("#",1)[0]){isSameDocHash=true;hashStr=resUrl.hash.slice(1);}',
        "}catch(_){}}",
        "if(!isSameDocHash)return;",
        "e.preventDefault();",
        'if(!hashStr||hashStr.toLowerCase()==="top"){try{window.scrollTo(0,0);}catch(_){}return;}',
        "var targetId=hashStr;",
        "try{targetId=decodeURIComponent(hashStr);}catch(_){}",
        "var el=null;",
        "try{el=document.getElementById(targetId);}catch(_){}",
        'if(!el&&typeof document.getElementsByName==="function"){try{var named=document.getElementsByName(targetId);if(named&&named.length>0)el=named[0];}catch(_){}}',
        'if(el&&typeof el.scrollIntoView==="function"){try{el.scrollIntoView({block:"start"});}catch(_){}}',
        "},false);",
        "}",
      ].join("")
    : "";
  const themeBootstrap = isOpenLink
    ? [
        `var themePayload=${serialiseThemePayload(theme, cssVars)};`,
        `var themeCssVarNames=${JSON.stringify(THEME_CSS_VAR_NAMES)};`,
        `var themeCssVarAliases=${JSON.stringify(THEME_CSS_VAR_ALIASES)};`,
        `function decodeThemeCssEscapes(value){return value.replace(/\\\\([0-9a-fA-F]{1,6})(?:\\r\\n|[\\t\\n\\f\\r ]?)/g,function(_,hex){var codePoint=parseInt(hex,16);return codePoint===0||codePoint>1114111?"�":String.fromCodePoint(codePoint);}).replace(/\\\\(.)/g,"$1");}`,
        `function isPlainThemeObject(value){if(value===null||typeof value!=="object")return false;try{if(Object.prototype.toString.call(value)!=="[object Object]")return false;var prototype=Object.getPrototypeOf(value);return prototype===null||prototype===Object.prototype||(prototype.constructor&&prototype.constructor.name==="Object");}catch(_){return false;}}`,
        `function cleanThemeCssValue(value){if(typeof value!=="string")return "";value=value.trim();var decoded=decodeThemeCssEscapes(value);if(!value||/[\\u0000-\\u001f\\u007f{};]/.test(decoded)||/<\\/?style\\b/i.test(decoded)||/(?:url\\s*\\(|image-set\\s*\\(|expression\\s*\\(|@import\\b|behavior\\s*:|-moz-binding\\b)/i.test(decoded)||!/^[A-Za-z0-9#%(),.'"/+*_\\s-]+$/.test(decoded))return "";return value;}`,
        'function applyTheme(nextTheme,nextVars){',
        'if((nextTheme!=="light"&&nextTheme!=="dark")||!isPlainThemeObject(nextVars))return false;',
        // Validate the whole update before resolving aliases or touching the document.
        'var vars=Object.create(null);',
        'for(var inputKey of Object.keys(nextVars)){',
        'if(!themeCssVarNames.includes(inputKey))return false;',
        'var value=cleanThemeCssValue(nextVars[inputKey]);',
        'if(!value)return false;',
        'vars[inputKey]=value;',
        '}',
        'for(var alias of Object.keys(themeCssVarAliases)){',
        'if(vars[alias])continue;',
        'for(var source of themeCssVarAliases[alias]){',
        'if(vars[source]){vars[alias]=vars[source];break;}',
        '}',
        '}',
        'var css=":root{";',
        'for(var key of themeCssVarNames){if(vars[key])css+=key+":"+vars[key]+";";}',
        'css+="}";',
        'var root=document.documentElement;if(root){if(root.dataset)root.dataset.theme=nextTheme;else if(typeof root.setAttribute==="function")root.setAttribute("data-theme",nextTheme);if(root.style)root.style.colorScheme=nextTheme;}',
        'var metas=typeof document.getElementsByTagName==="function"?document.getElementsByTagName("meta"):[];var meta=null;for(var i=0;i<metas.length;i++){var name=metas[i].getAttribute&&metas[i].getAttribute("name");if(typeof name==="string"&&name.toLowerCase()==="color-scheme"){meta=metas[i];break;}}if(!meta&&typeof document.createElement==="function"){meta=document.createElement("meta");meta.setAttribute("name","color-scheme");var parent=document.head||root||document.body;if(parent&&typeof parent.appendChild==="function")parent.appendChild(meta);}if(meta&&typeof meta.setAttribute==="function")meta.setAttribute("content","light dark");',
        'var style=typeof document.getElementById==="function"?document.getElementById("t3-host-theme"):null;if(!style&&typeof document.createElement==="function"){style=document.createElement("style");style.id="t3-host-theme";var styleParent=document.head||root||document.body;if(styleParent&&typeof styleParent.appendChild==="function")styleParent.appendChild(style);}',
        'if(style)style.textContent=css;return true;}',
        'applyTheme(themePayload.theme,themePayload.cssVars);',
        'if(typeof window.addEventListener==="function"){window.addEventListener("message",function(event){if(!event||event.source!==window.parent)return;var data=event.data;if(!isPlainThemeObject(data)||data.type!=="t3:theme")return;applyTheme(data.theme,data.cssVars);});}',
      ].join("")
    : "";
  return [
    "<script>(function(){",
    originGuard,
    `if(window.${BRIDGE_MARKER})return;`,
    `window.${BRIDGE_MARKER}=true;`,
    themeBootstrap,
    "var seq=0;",
    'document.addEventListener("click",function(e){',
    "if(e.defaultPrevented||e.button!==0)return;",
    "var t=e.target;",
    'if(!t||typeof t.closest!=="function")return;',
    'var a=t.closest("a[href]");',
    "if(!a)return;",
    'var href=a.getAttribute("href");',
    'if(typeof href!=="string")return;',
    "var trimmed=href.trim();",
    'if(trimmed.toLowerCase().indexOf("t3-thread://")!==0)return;',
    "e.preventDefault();",
    "e.stopPropagation();",
    `try{if(window.parent&&window.parent!==window){${postExpr};}}catch(_){}`,
    "},true);",
    hashListener,
    "})();</script>",
  ].join("");
}

/**
 * Self-contained click interceptor injected into `srcDoc` widget iframes.
 * Posts `{ type: "t3:open_thread", href }` to `window.parent` (handled by `createMomentoBridge`).
 */
export const HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT = buildBridgeScript("t3:open_thread");

/**
 * Self-contained click interceptor injected into `html_render` iframes loaded from T3 server.
 * Posts JSON-RPC 2.0 `ui/open-link` to `window.parent` (handled by `handleHtmlRenderOpenLinkMessage`).
 */
export const HTML_RENDER_OPEN_LINK_BRIDGE_SCRIPT = buildBridgeScript("ui/open-link");

// Raw-text elements in HTML are never self-closing (e.g. `<script/>` still opens a script block).
const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title", "iframe", "noscript", "xmp"]);
const INERT_NESTABLE_TAGS = new Set(["template"]);
const COLOR_SCHEME_META_RE = /^\s*<meta\b[^>]*\bname\s*=\s*(?:"color-scheme"|'color-scheme'|color-scheme)(?=[\s/>])[^>]*>/i;

/**
 * Find the end index (exclusive) of an HTML tag starting at `start` (pointing at `<`),
 * respecting quoted attribute values. Returns `-1` if unclosed.
 */
function findTagEnd(html, start) {
  let quote = null;
  for (let i = start + 1; i < html.length; i += 1) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i + 1;
    }
  }
  return -1;
}

/**
 * Scan real HTML markup tokens while skipping HTML comments (`<!-- ... -->`),
 * raw-text / inert elements (`<script>`, `<style>`, `<textarea>`, `<title>`,
 * `<iframe>`, `<noscript>`, `<xmp>`), and nestable `<template>` subtrees.
 */
function scanMarkupTags(html) {
  const tags = [];
  let i = 0;
  let templateDepth = 0;
  const len = html.length;
  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) break;
    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      if (endComment === -1) break;
      i = endComment + 3;
      continue;
    }
    const gtEnd = findTagEnd(html, lt);
    if (gtEnd === -1) break;
    const raw = html.slice(lt, gtEnd);
    const nameMatch = /^<\s*(\/?)\s*([a-zA-Z!][a-zA-Z0-9:-]*)/.exec(raw);
    if (nameMatch) {
      const isClose = nameMatch[1] === "/";
      const name = nameMatch[2].toLowerCase();
      if (INERT_NESTABLE_TAGS.has(name)) {
        if (isClose) {
          if (templateDepth > 0) templateDepth -= 1;
        } else {
          templateDepth += 1;
        }
        i = gtEnd;
        continue;
      }
      if (templateDepth > 0) {
        i = gtEnd;
        continue;
      }
      tags.push({ name, isClose, start: lt, end: gtEnd });
      // HTML raw-text elements are never self-closing; always skip to the matching end tag.
      if (!isClose && RAW_TEXT_TAGS.has(name)) {
        const closeRe = new RegExp(`<\\/\\s*${name}\\s*>`, "ig");
        closeRe.lastIndex = gtEnd;
        const closeMatch = closeRe.exec(html);
        if (!closeMatch) break;
        i = closeMatch.index + closeMatch[0].length;
        continue;
      }
    }
    i = gtEnd;
  }
  return tags;
}

/**
 * Find a markup-safe insertion offset near the start of an HTML document:
 * 1. Immediately after the first real `<head>` open tag.
 * 2. Else immediately after the first real `<html>` open tag.
 * 3. Else immediately after a leading `<!doctype ...>` (and any immediately following
 *    `<meta name="color-scheme" ...>` tag so existing color-scheme invariants hold).
 * 4. Else `0`.
 */
function findSafeBridgeInsertionIndex(html, tags = scanMarkupTags(html)) {
  const headOpen = tags.find((t) => !t.isClose && t.name === "head");
  if (headOpen) return headOpen.end;
  const htmlOpen = tags.find((t) => !t.isClose && t.name === "html");
  if (htmlOpen) return htmlOpen.end;
  const doctype = tags.find((t) => !t.isClose && t.name === "!doctype");
  if (doctype) {
    const afterDoctype = html.slice(doctype.end);
    const metaMatch = COLOR_SCHEME_META_RE.exec(afterDoctype);
    if (metaMatch) return doctype.end + metaMatch[0].length;
    return doctype.end;
  }
  return 0;
}

/**
 * Find the leading insertion offset for the opaque-origin guard in `blob:` documents.
 * Uses only a strict leading-doctype match (never `scanMarkupTags`) so malformed
 * doctypes, processing instructions, comments, or bogus tags cannot smuggle a
 * `<script>` ahead of the guard.
 */
function findLeadingGuardInsertionIndex(html) {
  return /^[\t\n\f\r ]*<!doctype[^>]*>/i.exec(html)?.[0].length ?? 0;
}

/**
 * Inject the `t3-thread://` click interceptor script into an HTML string.
 * - For `mode: "ui/open-link"` (`blob:` `html_render` iframes), injects right after
 *   a leading `<!doctype ...>` (or offset `0`) without using `scanMarkupTags` so
 *   no guest `<script>` can execute before the guard. Idempotency only skips when
 *   `html.startsWith(script, insertAt)`.
 * - For `mode: "t3:open_thread"` (`srcDoc` widget cards), inserts near the start
 *   in real markup (after `<head>`, `<html>`, or `<!doctype>` + color-scheme meta).
 * Never injects inside HTML comments, raw-text/inert blocks (`<script>`, `<style>`,
 * `<iframe>`, `<noscript>`, `<textarea>`, `<title>`, `<xmp>`), or `<template>` subtrees.
 * Does NOT inject `<base>`. Idempotent if already present.
 */
export function injectHtmlRenderThreadLinkBridge(
  html,
  { mode = "t3:open_thread", theme = "dark", cssVars = null } = {},
) {
  if (typeof html !== "string" || !html) return html;
  const isOpenLink = mode === "ui/open-link";
  const script = isOpenLink
    ? buildBridgeScript("ui/open-link", { theme, cssVars })
    : HTML_RENDER_THREAD_LINK_BRIDGE_SCRIPT;

  if (isOpenLink) {
    const insertAt = findLeadingGuardInsertionIndex(html);
    if (html.startsWith(script, insertAt)) return html;
    return `${html.slice(0, insertAt)}${script}${html.slice(insertAt)}`;
  }

  if (html.includes(script)) return html;
  const tags = scanMarkupTags(html);
  const insertAt = findSafeBridgeInsertionIndex(html, tags);
  return `${html.slice(0, insertAt)}${script}${html.slice(insertAt)}`;
}

/**
 * Return true when `src` is a same-origin URL (or `t3code://app` desktop bootstrap URL)
 * that can safely be fetched client-side with `credentials: "same-origin"`.
 */
export function isSameOriginHtmlRenderSrc(src, baseHref = globalThis.window?.location?.href) {
  if (typeof src !== "string" || !src.trim()) return false;
  if (typeof baseHref !== "string" || !baseHref.trim()) return false;
  let base;
  let target;
  try {
    base = new URL(baseHref);
    target = new URL(src, base);
  } catch {
    return false;
  }
  if (target.protocol === "http:" || target.protocol === "https:") {
    return target.origin !== "null" && target.origin === base.origin;
  }
  if (base.protocol === "t3code:" && base.host === "app") {
    return target.protocol === "t3code:" && target.host === "app";
  }
  return false;
}

/**
 * Extract the fragment (including leading `#`) from a URL string, or `""` if absent.
 */
function extractUrlHash(src) {
  if (typeof src !== "string") return "";
  const idx = src.indexOf("#");
  return idx === -1 ? "" : src.slice(idx);
}

/**
 * Fetch a same-origin `html_render` document, inject the `ui/open-link`
 * `t3-thread://` click interceptor (without adding `<base>`), and return a
 * `{ blobUrl, url }` where `url = blobUrl + originalHash`.
 *
 * Returns `null` if `URL.createObjectURL`/`Blob` is unavailable, `src` is
 * cross-origin, response is non-2xx/non-HTML, or fetch fails so the caller
 * falls back cleanly to the original `src`.
 */
export async function fetchHtmlRenderBlobUrl(
  src,
  {
    fetchImpl = globalThis.fetch,
    baseHref = globalThis.window?.location?.href,
    signal = undefined,
    urlImpl = globalThis.URL,
    BlobImpl = globalThis.Blob,
    theme = "dark",
    cssVars = null,
  } = {},
) {
  if (typeof fetchImpl !== "function") return null;
  if (typeof urlImpl?.createObjectURL !== "function") return null;
  if (typeof BlobImpl !== "function") return null;
  if (!isSameOriginHtmlRenderSrc(src, baseHref)) return null;

  const parsed = new URL(src, baseHref);
  const hash = extractUrlHash(src);
  const fetchUrl = parsed.href.split("#", 1)[0];

  try {
    const response = await fetchImpl(fetchUrl, {
      credentials: "same-origin",
      signal,
    });
    if (!response || !response.ok) return null;
    const contentType = response.headers?.get?.("content-type") ?? "";
    if (contentType && !/\b(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType)) {
      return null;
    }
    const html = await response.text();
    if (typeof html !== "string" || !html) return null;
    const injected = injectHtmlRenderThreadLinkBridge(html, { mode: "ui/open-link", theme, cssVars });
    const blob = new BlobImpl([injected], { type: "text/html;charset=utf-8" });
    const blobUrl = urlImpl.createObjectURL(blob);
    if (typeof blobUrl !== "string" || !blobUrl) return null;
    return { blobUrl, url: `${blobUrl}${hash}` };
  } catch {
    return null;
  }
}

function safeRevokeObjectURL(blobUrl, urlImpl = globalThis.URL) {
  if (typeof blobUrl !== "string" || !blobUrl) return;
  if (typeof urlImpl?.revokeObjectURL !== "function") return;
  try {
    urlImpl.revokeObjectURL(blobUrl);
  } catch {
    // Ignore revoke failures during teardown.
  }
}

function canUseBlobUpgrade(src, baseHref = globalThis.window?.location?.href) {
  return (
    typeof globalThis.URL?.createObjectURL === "function"
    && typeof globalThis.Blob === "function"
    && isSameOriginHtmlRenderSrc(src, baseHref)
  );
}

/**
 * React wrapper for upstream `html_render` iframes (`pageScrollController-*.js`).
 * Upgrades same-origin `src` URLs to a `blob:` URL with the original `#hash`
 * fragment preserved and the `t3-thread://` click interceptor injected, keeping
 * the exact same `sandbox` attribute. Revokes `blob:` URLs cleanly on `src`
 * change, unmount, or late resolution after cancellation.
 * Falls back cleanly to `src` unchanged if fetching fails, is cross-origin, or
 * `URL.createObjectURL` is unavailable.
 */
export function HtmlRenderThreadLinkIframe({
  React,
  jsx,
  iframeRef,
  src,
  title,
  sandbox = "allow-scripts allow-forms",
  allow,
  loading,
  onLoad,
  className,
  style,
}) {
  const themeStore = getThemeStore();
  const [theme, setTheme] = React.useState(() => themeStore.getSnapshot());
  const postTheme = () => {
    const contentWindow = iframeRef?.current?.contentWindow;
    if (!contentWindow || typeof contentWindow.postMessage !== "function") return;
    try {
      contentWindow.postMessage({
        type: "t3:theme",
        theme: themeStore.getSnapshot(),
        cssVars: readHostThemeCssVars(),
      }, "*");
    } catch {
      // Ignore postMessage errors during iframe teardown.
    }
  };
  const [resolved, setResolved] = React.useState(() => {
    const canUpgrade = canUseBlobUpgrade(src);
    return { src, url: canUpgrade ? null : src, fallback: !canUpgrade };
  });

  React.useEffect(() => {
    const unsubscribe = themeStore.subscribe(() => {
      setTheme(themeStore.getSnapshot());
      postTheme();
    });
    if (!canUseBlobUpgrade(src)) {
      setResolved({ src, url: src, fallback: true });
      return unsubscribe;
    }
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let active = true;
    let ownedBlobUrl = null;
    setResolved({ src, url: null, fallback: false });

    void fetchHtmlRenderBlobUrl(src, {
      signal: controller ? controller.signal : undefined,
      theme: themeStore.getSnapshot(),
      cssVars: readHostThemeCssVars(),
    }).then((result) => {
      if (!active) {
        if (result?.blobUrl) safeRevokeObjectURL(result.blobUrl);
        return;
      }
      if (result?.url) {
        ownedBlobUrl = result.blobUrl;
        setResolved({ src, url: result.url, fallback: false });
      } else {
        setResolved({ src, url: src, fallback: true });
      }
    });

    return () => {
      unsubscribe();
      active = false;
      controller?.abort();
      if (ownedBlobUrl) {
        safeRevokeObjectURL(ownedBlobUrl);
        ownedBlobUrl = null;
      }
    };
  }, [src, themeStore]);

  const current = resolved.src === src
    ? resolved
    : { src, url: canUseBlobUpgrade(src) ? null : src, fallback: !canUseBlobUpgrade(src) };

  const iframeProps = {
    ref: iframeRef,
    title,
    sandbox,
    allow,
    loading,
    onLoad: (event) => {
      postTheme();
      onLoad?.(event);
    },
    className,
    style: { ...(style ?? {}), colorScheme: theme },
  };
  if (current.url !== null) {
    iframeProps.src = current.url;
  }

  return jsx("iframe", iframeProps);
}

function isOpaqueSandboxedFrame(frame) {
  if (!frame) return false;
  if (typeof frame.sandbox?.contains === "function") {
    return Boolean(frame.sandbox.contains("allow-scripts") && !frame.sandbox.contains("allow-same-origin"));
  }
  const attr = typeof frame.sandbox === "string"
    ? frame.sandbox
    : typeof frame.getAttribute === "function"
      ? frame.getAttribute("sandbox")
      : null;
  if (typeof attr !== "string") return false;
  const tokens = new Set(attr.trim().split(/\s+/).filter(Boolean));
  return tokens.has("allow-scripts") && !tokens.has("allow-same-origin");
}

/**
 * Intercept JSON-RPC 2.0 `ui/open-link` messages from upstream T3 `html_render`
 * iframes when the requested URL uses the `t3-thread://` scheme.
 *
 * Returns `true` when the message was consumed (including invalid/malformed
 * `t3-thread://` URLs so they never fall through to `openExternal`/`window.open`).
 * Returns `false` for non-`ui/open-link` messages, unverified sources, or non-`t3-thread://` URLs.
 */
export function handleHtmlRenderOpenLinkMessage(
  event,
  frame,
  { openThread = undefined, ackFn = null } = {},
) {
  if (!event || !frame) return false;
  const contentWindow = frame.contentWindow;
  if (!contentWindow || event.source !== contentWindow) return false;
  if (isOpaqueSandboxedFrame(frame) && event.origin !== undefined && event.origin !== "null") {
    return false;
  }

  const data = event.data;
  if (!isPlainObject(data)) return false;
  const { jsonrpc, id, method, params } = data;
  if (jsonrpc !== "2.0" || method !== "ui/open-link") return false;
  if (typeof id !== "string" && (typeof id !== "number" || !Number.isFinite(id))) return false;
  if (!isPlainObject(params)) return false;

  const rawUrl = params.url;
  if (!isT3ThreadSchemeHref(rawUrl)) {
    if (
      typeof rawUrl === "string"
      && !params.metaKey
      && !params.ctrlKey
    ) {
      const paneEl = typeof frame.closest === "function" ? frame.closest("[data-t3-split-chat]") : null;
      const chatKey = paneEl?.dataset?.t3SplitChat
        ?? (typeof paneEl?.getAttribute === "function" ? paneEl.getAttribute("data-t3-split-chat") : null)
        ?? null;
      const handledByRightPanel = openRightPanelDeepLink({ chatKey, href: rawUrl.trim() });
      if (handledByRightPanel) {
        if (typeof ackFn === "function" && typeof contentWindow.postMessage === "function") {
          try {
            contentWindow.postMessage(ackFn(id), "*");
          } catch {
            // Ignore postMessage errors during iframe teardown.
          }
        }
        return true;
      }
    }
    return false;
  }

  const trimmed = rawUrl.trim();
  const normalised = `${T3_THREAD_SCHEME_PREFIX}${trimmed.slice(T3_THREAD_SCHEME_PREFIX.length)}`;
  const parsed = parseT3ThreadHref(normalised);
  if (parsed.ok) {
    const handler = openThread === undefined ? getHostOpenThreadHandler() : openThread;
    if (typeof handler === "function") {
      try {
        handler({
          environmentId: parsed.environmentId,
          threadId: parsed.threadId,
        });
      } catch {
        // Swallow handler errors so the guest iframe still receives its ack.
      }
    }
  }

  if (typeof ackFn === "function" && typeof contentWindow.postMessage === "function") {
    try {
      contentWindow.postMessage(ackFn(id), "*");
    } catch {
      // Ignore postMessage errors during iframe teardown.
    }
  }

  return true;
}
