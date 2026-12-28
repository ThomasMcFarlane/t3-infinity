import { createHash, hash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { maxAssetBytes } from "./protocol.mjs";

// Keep release metadata resident and bound verified response bytes with an LRU cache.
export const maxBundleBytes = 256 * 1024 * 1024;
export const maxBundleAssets = 4096;
export const maxManifestBytes = 2 * 1024 * 1024;
const maxPointerBytes = 8192;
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

function removeCached(key) {
  const entry = assetCache.get(key);
  if (!entry) return;
  cachedBytes -= entry.bytes.byteLength;
  assetCache.delete(key);
}

function cacheAsset(version, name, bytes) {
  const key = `${version}/${name}`;
  removeCached(key);
  if (bytes.byteLength > cacheMaxBytes) return;
  while (cachedBytes + bytes.byteLength > cacheMaxBytes) removeCached(assetCache.keys().next().value);
  assetCache.set(key, { version, bytes });
  cachedBytes += bytes.byteLength;
}

function cachedAsset(version, name) {
  const key = `${version}/${name}`;
  const entry = assetCache.get(key);
  if (!entry) return;
  assetCache.delete(key);
  assetCache.set(key, entry);
  return entry.bytes;
}

export function activateBundle(bundle) {
  activeRelease = bundle.version;
  for (const [key, entry] of assetCache) {
    if (entry.version !== bundle.version) removeCached(key);
  }
}

function referencedAssets(indexBytes) {
  const references = new Set();
  const html = indexBytes.toString("utf8");
  const pattern = /\b(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  for (const match of html.matchAll(pattern)) {
    const value = match[1].trim();
    if (!value || value.startsWith("#") || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(value)) continue;
    let url;
    try {
      url = new URL(value, "https://bundle.invalid/");
    } catch {
      throw new Error("Invalid referenced asset");
    }
    if (url.origin !== "https://bundle.invalid") continue;
    const name = decodeURIComponent(url.pathname).replace(/^\//, "");
    if (!name) continue;
    validateName(name);
    references.add(name);
  }
  return references;
}

export async function storeRequest(path, { headers = {}, signal, token, ...options } = {}) {
  const base = new URL(process.env.BUNDLE_STORE_URL);
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error("Expected an HTTP(S) bucket URL");
  }
  base.pathname = base.pathname.replace(/\/+$/, "") + "/" + path.split("/").map(encodeURIComponent).join("/");
  headers["Accept-Encoding"] = "identity";
  if (token) headers.Authorization = `Bearer ${token}`;
  const ms = Number(process.env.BUNDLE_REQUEST_TIMEOUT_MS);
  const timeout = AbortSignal.timeout(Number.isInteger(ms) && ms > 0 && ms <= 2 ** 31 - 1 ? ms : 15_000);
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

// Check decoded bytes as they arrive, including chunked and compressed responses.
async function readBody(response, limit) {
  if (response.status !== 200 || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new Error("Unexpected store response");
  }
  const chunks = [];
  let total = 0;
  if (!response.body) throw new Error("Unexpected store response");
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > limit) throw new Error("Store response too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

async function verifyAssetResponse(response, asset, retain = false) {
  if (response.status !== 200 || Number(response.headers.get("content-length")) > asset.size || !response.body) {
    await response.body?.cancel();
    throw new Error("Unexpected store response");
  }
  const digest = createHash("sha256");
  const chunks = retain ? [] : null;
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > asset.size) throw new Error("Store response too large");
    digest.update(chunk);
    chunks?.push(chunk);
  }
  if (total !== asset.size || digest.digest("hex") !== asset.digest) throw new Error("Asset verification failed");
  return chunks ? Buffer.concat(chunks, total) : undefined;
}

async function downloadRelease(pointer, request) {
  const raw = await readBody(await request(pointer.manifest), maxManifestBytes);
  if (hash("sha256", raw) !== pointer.manifestSha256) throw new Error("Manifest verification failed");
  let manifest;
  try {
    manifest = JSON.parse(raw.toString());
  } catch {
    throw new Error("Invalid bundle manifest");
  }
  const assets = validateManifest(manifest);
  if (manifest.assets.length !== pointer.assetCount) throw new Error("Manifest asset count mismatch");
  const index = assets.get("/index.html");
  const indexResponse = await request(`releases/${pointer.version}/client/${index.name}`);
  const indexBytes = await verifyAssetResponse(indexResponse, index, true);
  for (const name of referencedAssets(indexBytes)) {
    if (!assets.has("/" + name)) throw new Error("Missing referenced asset");
  }
  for (const asset of assets.values()) {
    if (asset === index) continue;
    await verifyAssetResponse(await request(`releases/${pointer.version}/client/${asset.name}`), asset);
  }
  const embedded = embeddedVersion(indexBytes.toString());
  if (embedded && embedded !== manifest.buildVersion) throw new Error("Inconsistent build version");
  return { version: pointer.version, assets, buildVersion: manifest.buildVersion, remote: true };
}

export async function fetchBundleAsset(bundle, asset) {
  if (asset.bytes) return asset.bytes;
  const cached = cachedAsset(bundle.version, asset.name);
  if (cached) return cached;
  const key = `${bundle.version}/${asset.name}`;
  let pending = inFlightAssets.get(key);
  if (!pending) {
    pending = (async () => {
      const token = await readToken();
      const response = await storeRequest(`releases/${bundle.version}/client/${asset.name}`, { token });
      const bytes = await verifyAssetResponse(response, asset, true);
      if (activeRelease === bundle.version) cacheAsset(bundle.version, asset.name, bytes);
      return bytes;
    })().finally(() => inFlightAssets.delete(key));
    inFlightAssets.set(key, pending);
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
      const request = (path, headers) => storeRequest(path, { signal, token, headers });
      const response = await request("current.json", etag ? { "If-None-Match": etag } : {});
      if (response.status === 304 && etag) {
        metrics.noop++;
        return;
      }
      let pointer;
      try {
        pointer = JSON.parse((await readBody(response, maxPointerBytes)).toString());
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
        const next = await downloadRelease(pointer, request);
        signal.throwIfAborted();
        activateBundle(next);
        activate(next);
        version = pointer.version;
        metrics.ok++;
        metrics.lastSuccess = Date.now() / 1000;
      }
      // Commit the validator only after verification. A transient failure must retry.
      etag = response.headers.get("etag");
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
