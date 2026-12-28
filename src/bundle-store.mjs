import { createHash, hash } from "node:crypto";
import { Agent, get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { readFile } from "node:fs/promises";
import { getDefaultHighWaterMark } from "node:stream";
import { finished } from "node:stream/promises";
import { isMarkedAsUntransferable, markAsUntransferable } from "node:worker_threads";
import { maxAssetBytes } from "./protocol.mjs";

// Keep release metadata resident and bound verified response bytes with an LRU cache.
export const maxBundleBytes = 256 * 1024 * 1024;
export const maxBundleAssets = 4096;
export const maxManifestBytes = 2 * 1024 * 1024;
export const maxPointerBytes = 8192;
const defaultCacheMaxBytes = 48 * 1024 * 1024;
const cacheMaxBytes = (() => {
  const configured = Number(process.env.BUNDLE_CACHE_MAX_BYTES);
  return Number.isSafeInteger(configured) && configured >= 0 ? configured : defaultCacheMaxBytes;
})();
const assetCache = new Map();
let cachedBytes = 0;
let activeRelease;
const inFlightAssets = new Map();

export function embeddedVersion(html) {
  return html.match(/<meta\s+name=["']t3-infinity-build-version["']\s+content=["']([A-Za-z0-9._-]+)["']/i)?.[1];
}

export function releasePointer(version) {
  if (typeof version !== "string" || !/^[A-Za-z0-9._-]+$/.test(version) || version === "." || version === "..") {
    throw new Error("Invalid bundle version");
  }
  const pointer = { version, manifest: `releases/${version}/manifest.json` };
  if (Buffer.byteLength(JSON.stringify(pointer)) > maxPointerBytes) throw new Error("Bundle pointer too large");
  return pointer;
}

export function validateName(name) {
  if (typeof name !== "string" || /[\\%\x00-\x1f\x7f]/.test(name) ||
      name.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error("Invalid asset name");
  }
}

export function validateManifest({ buildVersion, assets }) {
  if (typeof buildVersion !== "string" || !buildVersion.trim() || buildVersion !== buildVersion.trim() ||
      !Array.isArray(assets) || assets.length > maxBundleAssets) throw new Error("Invalid bundle manifest");
  const map = new Map();
  let total = 0;
  for (const { name, size, digest } of assets) {
    validateName(name);
    if (map.has("/" + name) || !Number.isSafeInteger(size) || size < 0 || size > maxAssetBytes ||
        typeof digest !== "string" || !/^[a-fA-F0-9]{64}$/.test(digest)) throw new Error("Invalid asset entry");
    total += size;
    if (total > maxBundleBytes) throw new Error("Bundle too large");
    map.set("/" + name, { name, size, digest: digest.toLowerCase() });
  }
  if (!map.get("/index.html")?.size) throw new Error("Missing index.html");
  return map;
}

// Manifest entries are unique objects per activation. A late response from
// an older snapshot cannot serve or repopulate a newer one, even on rollback.
function cacheAsset(bundle, asset, bytes) {
  if (bundle !== activeRelease || !cacheMaxBytes || bytes.length > cacheMaxBytes) return;
  while (cachedBytes + bytes.length > cacheMaxBytes) {
    const oldest = assetCache.keys().next().value;
    cachedBytes -= assetCache.get(oldest).length;
    assetCache.delete(oldest);
  }
  assetCache.set(asset, bytes);
  cachedBytes += bytes.length;
}

// Resolve before URL normalisation can silently clamp excess ".." at the root.
function checkReference(assets, source, value) {
  const path = value.trim().split(/[?#]/, 1)[0];
  if (!path || path === "/" || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(path)) return;
  const parts = path.startsWith("/") ? [] : source.split("/").slice(0, -1);
  for (const raw of path.replace(/^\//, "").split("/")) {
    const part = decodeURIComponent(raw);
    if (part === ".") continue;
    if (part === "..") {
      if (!parts.length) throw new Error("Reference outside bundle");
      parts.pop();
    } else {
      if (part.includes("/")) throw new Error("Invalid asset reference");
      parts.push(part);
    }
  }
  const name = parts.join("/");
  validateName(name);
  if (!assets.has("/" + name)) throw new Error("Missing referenced asset");
}

function checkIndex(assets, html) {
  const pattern = /\s(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  for (const match of html.matchAll(pattern)) {
    checkReference(assets, "index.html", match[1] ?? match[2] ?? match[3]);
  }
  // Inline modules and styles resolve against the document directory.
  let block;
  for (const tag of html.matchAll(/<(\/?)(script|style)\b[^<>]*>/gi)) {
    const type = tag[2].toLowerCase();
    if (!block && !tag[1]) {
      block = { type, start: tag.index + tag[0].length };
    } else if (tag[1] && block?.type === type) {
      checkDependencies(assets, type === "style" ? "index.css" : "index.js", html.slice(block.start, tag.index));
      block = undefined;
    }
  }
}

// Copy spans between comments so literals stay intact and adjacent tokens
// never join. Only JavaScript has line comments (CSS URLs can start with //).
function stripComments(text, javascript) {
  let result = "", start = 0;
  // Jump between delimiters without allocating a match per character.
  const syntax = javascript ? /[\\'"`$/{}[\]\r\n\u2028\u2029]/g : /[\\'"/]/g;
  // Quotes in a regexp can otherwise hide the rest of a minified line.
  // Inspect only the whitespace and expression prefix before a slash.
  const regexPrefix = /(?<=(?:^|[=(:,!?;[{&|+*~<>%^-]|\b(?:return|case|throw|yield|await|typeof|void|delete|in|of|instanceof))\s*)/y;
  const lineBreaks = "\r\n\u2028\u2029";
  let quote, inClass = false;
  // Count braces inside each template expression so nested literals retain
  // their own quotes, including URLs and MIME types such as image/*.
  const templates = [];
  while (syntax.test(text)) {
    const i = syntax.lastIndex - 1;
    const ch = text[i];
    if (ch === "\\") {
      syntax.lastIndex++;
    } else if (quote) {
      if (quote === "`" && ch === "$" && text[i + 1] === "{") {
        templates.push(0);
        quote = undefined;
        syntax.lastIndex++;
      } else if (quote === "/" && ch === "[") {
        inClass = true;
      } else if (quote === "/" && ch === "]") {
        inClass = false;
      } else if (quote === "/" && lineBreaks.includes(ch)) {
        quote = undefined;
        inClass = false;
      } else if (ch === quote && !inClass) {
        quote = undefined;
      }
    } else if (ch === '"' || ch === "'" || (javascript && ch === "`")) {
      quote = ch;
    } else if (templates.length && ch === "{") {
      templates[templates.length - 1]++;
    } else if (templates.length && ch === "}") {
      if (templates[templates.length - 1]-- === 0) {
        templates.pop();
        quote = "`";
      }
    } else if (ch === "/" && text[i + 1] === "*") {
      result += text.slice(start, i) + " ";
      const end = text.indexOf("*/", i + 2);
      if (end === -1) return result;
      start = end + 2;
      syntax.lastIndex = start;
    } else if (javascript && ch === "/" && text[i + 1] === "/") {
      result += text.slice(start, i) + " ";
      start = i + 2;
      while (start < text.length && !lineBreaks.includes(text[start])) start++;
      syntax.lastIndex = start;
    } else if (javascript && ch === "/") {
      regexPrefix.lastIndex = i;
      if (regexPrefix.test(text)) quote = "/";
    }
  }
  return result + text.slice(start);
}

export function checkDependencies(assets, source, text) {
  if (source === "index.html") return checkIndex(assets, text);
  const stylesheet = /\.css$/i.test(source);
  text = stripComments(text, !stylesheet);
  if (stylesheet) {
    // Consume quoted URLs in full, including parentheses in embedded data.
    const css = /@import\s*(?:"([^"]*)"|'([^']*)')|\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"'()]+))\s*\)/gi;
    for (const match of text.matchAll(css)) {
      checkReference(assets, source, match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5]);
    }
    return;
  }
  // Match the clause at the keyword. The named list cannot consume another
  // opening brace. Each alternative stops at its own delimiter.
  const declaration = /(?<![\w$.])(?:import|export)\b\s*(?:(?:[\w$]+\s*,\s*)?(?:\{[^{}]*\}|\*(?:\s*as\s+[\w$]+)?)|[\w$]+)\s*\bfrom\s*(?:"([^"]*)"|'([^']*)')/g;
  const sideEffect = /(?<![\w$.])import\s*(?:"([^"]*)"|'([^']*)')/g;
  const dynamic = /(?<![\w$.])import\s*\(\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)\s*[,)]/g;
  for (const pattern of [declaration, sideEffect, dynamic]) {
    for (const match of text.matchAll(pattern)) {
      if (match[3]?.includes("${")) continue;
      const value = match[1] ?? match[2] ?? match[3];
      if (/^(?:\.{1,2}\/|\/)/.test(value)) checkReference(assets, source, value);
    }
  }
}

function storeOptions(path, token, headers = {}) {
  const base = new URL(process.env.BUNDLE_STORE_URL);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error("Expected an HTTP(S) bucket URL");
  }
  base.pathname = base.pathname.replace(/\/+$/, "") + "/" + path.split("/").map(encodeURIComponent).join("/");
  headers["Accept-Encoding"] = "identity";
  if (token) headers.Authorization = `Bearer ${token}`;
  const ms = Number(process.env.BUNDLE_REQUEST_TIMEOUT_MS);
  return { base, headers, timeoutMs: Number.isInteger(ms) && ms > 0 && ms <= 2 ** 31 - 1 ? ms : 15_000 };
}

export async function storeRequest(path, { signal, token, ...options } = {}) {
  const { base, headers, timeoutMs } = storeOptions(path, token, options.headers);
  const timeout = AbortSignal.timeout(timeoutMs);
  return fetch(base, {
    ...options, headers, redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

export async function readToken() {
  const file = process.env.BUNDLE_AUTH_TOKEN_FILE;
  if (!file) return undefined;
  const token = (await readFile(file, "utf8")).trim();
  if (!token) throw new Error("Empty bundle token file");
  return token;
}

// Reuse a socket buffer during full HTTP scans. The HTTP parser consumes
// flowing data synchronously. Queued data must survive the next socket read.
// HTTPS uses the TLS socket's own buffering.
class StoreAgent extends Agent {
  createConnection(options, callback) {
    const buffer = Buffer.allocUnsafeSlow(getDefaultHighWaterMark(false));
    markAsUntransferable(buffer.buffer);
    return super.createConnection({
      ...options,
      onread: {
        buffer,
        callback(size, buffer) {
          const bytes = buffer.subarray(0, size);
          return this.push(this.readableFlowing && !this.readableLength ? bytes : Buffer.from(bytes));
        },
      },
    }, callback);
  }
}
const storeAgent = new StoreAgent({ keepAlive: true });

// Native GET streams each asset without following redirects. Keep the timeout
// in force until the response has been consumed, including stalled bodies.
async function readObject(path, { token, signal, etag, limit, asset, retain }) {
  const { base, headers, timeoutMs } = storeOptions(path, token, etag ? { "If-None-Match": etag } : {});
  const get = base.protocol === "https:" ? httpsGet : httpGet;
  let timer;
  try {
    const response = await new Promise((resolve, reject) => {
      const agent = base.protocol === "http:" ? storeAgent : undefined;
      const request = get(base, { agent, headers, signal }, resolve);
      request.on("error", reject);
      timer = setTimeout(() => request.destroy(new Error("Asset request timed out")), timeoutMs);
    });
    if (etag && response.statusCode === 304) {
      response.resume();
      return;
    }
    if (response.statusCode !== 200 || Number(response.headers["content-length"]) > limit ||
        (response.headers["content-encoding"] ?? "identity") !== "identity") {
      response.destroy();
      throw new Error("Unexpected store response");
    }
    if (asset) return await verifyAsset(response, asset, retain);
    const chunks = [];
    let total = 0;
    for await (const chunk of response) {
      total += chunk.length;
      if (total > limit) throw new Error("Store response too large");
      chunks.push(chunk);
    }
    return { bytes: Buffer.concat(chunks, total), etag: response.headers.etag };
  } finally {
    clearTimeout(timer);
  }
}

function readAsset(version, asset, token, signal, retain = false) {
  return readObject(`releases/${version}/client/${asset.name}`, {
    token, signal, limit: asset.size, asset, retain,
  });
}

async function verifyAsset(stream, asset, retain) {
  const digest = createHash("sha256");
  const bytes = retain ? Buffer.allocUnsafeSlow(asset.size) : undefined;
  let total = 0;
  stream.on("data", (chunk) => {
    if (total + chunk.length > asset.size) {
      stream.destroy(new Error("Asset too large"));
      return;
    }
    digest.update(chunk);
    bytes?.set(chunk, total);
    total += chunk.length;
    // A verification pass can read hundreds of MiB between GC cycles. Release
    // only dedicated, fully consumed buffers, never slices or pooled memory.
    if (chunk.byteLength === chunk.buffer.byteLength && !isMarkedAsUntransferable(chunk.buffer)) {
      chunk.buffer.transfer(0);
    }
  });
  await finished(stream, { cleanup: true });
  if (total !== asset.size || digest.digest("hex") !== asset.digest) throw new Error("Asset verification failed");
  return bytes;
}

async function downloadRelease(pointer, token, signal) {
  const { bytes: raw } = await readObject(pointer.manifest, { token, signal, limit: maxManifestBytes });
  if (hash("sha256", raw) !== pointer.manifestSha256.toLowerCase()) throw new Error("Manifest verification failed");
  let manifest;
  try {
    manifest = JSON.parse(raw.toString());
  } catch {
    throw new Error("Invalid bundle manifest");
  }
  const assets = validateManifest(manifest);
  if (manifest.assets.length !== pointer.assetCount) throw new Error("Manifest asset count mismatch");
  const index = assets.get("/index.html");
  const html = (await readAsset(pointer.version, index, token, signal, true)).toString();
  const embedded = embeddedVersion(html);
  if (embedded && embedded !== manifest.buildVersion) throw new Error("Inconsistent build version");
  checkDependencies(assets, index.name, html);
  // Every manifest script and stylesheet can be an entry point. Checking each
  // edge once also covers lazy chunks, cycles and imports split across reads.
  for (const asset of assets.values()) {
    if (asset === index) continue;
    const scan = /\.(?:m?js|css)$/i.test(asset.name);
    const bytes = await readAsset(pointer.version, asset, token, signal, scan);
    if (scan) checkDependencies(assets, asset.name, bytes.toString());
  }
  return { version: pointer.version, assets, buildVersion: manifest.buildVersion, remote: true };
}

export async function fetchBundleAsset(bundle, asset) {
  const cached = assetCache.get(asset);
  if (cached) {
    assetCache.delete(asset);
    assetCache.set(asset, cached);
    return cached;
  }
  let pending = inFlightAssets.get(asset);
  if (!pending) {
    pending = (async () => {
      const token = await readToken();
      const bytes = await readAsset(bundle.version, asset, token, undefined, true);
      cacheAsset(bundle, asset, bytes);
      return bytes;
    })().finally(() => inFlightAssets.delete(asset));
    inFlightAssets.set(asset, pending);
  }
  return pending;
}

export function startBundlePolling(activate, metrics) {
  const configured = Number(process.env.BUNDLE_POLL_INTERVAL_MS);
  const interval = Number.isSafeInteger(configured)
    ? Math.min(2 ** 31 - 1, Math.max(1000, configured)) : 15_000;
  const controller = new AbortController();
  const { signal } = controller;
  let timer, etag, version;

  async function poll() {
    try {
      const token = await readToken();
      const response = await readObject("current.json", { token, signal, etag, limit: maxPointerBytes });
      if (!response) {
        metrics.noop++;
        return;
      }
      let pointer;
      try {
        pointer = JSON.parse(response.bytes.toString());
      } catch {
        throw new Error("Invalid bundle pointer");
      }
      const expected = releasePointer(pointer.version);
      if (pointer.manifest !== expected.manifest ||
          typeof pointer.manifestSha256 !== "string" || !/^[a-fA-F0-9]{64}$/.test(pointer.manifestSha256) ||
          !Number.isSafeInteger(pointer.assetCount) || pointer.assetCount < 1 || pointer.assetCount > maxBundleAssets) {
        throw new Error("Invalid bundle pointer");
      }
      if (version === pointer.version) {
        metrics.noop++;
      } else {
        const next = await downloadRelease(pointer, token, signal);
        signal.throwIfAborted();
        assetCache.clear();
        cachedBytes = 0;
        activeRelease = next;
        activate(next);
        version = pointer.version;
        metrics.ok++;
        metrics.lastSuccess = Date.now() / 1000;
      }
      // Commit the validator only after verification. A transient failure must retry.
      etag = response.etag;
    } catch {
      if (!signal.aborted) {
        metrics.error++;
        // Fetch and parsing exceptions may contain credentials or remote content.
        console.warn("Bundle sync failed. Retaining the active bundle.");
      }
    } finally {
      if (!signal.aborted) timer = setTimeout(poll, interval).unref();
    }
  }
  void poll();
  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}
