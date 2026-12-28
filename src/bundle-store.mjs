import { hash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { maxAssetBytes } from "./protocol.mjs";

// Bound both the staging snapshot and the active one. Each asset owns its buffer.
export const maxBundleBytes = 256 * 1024 * 1024;
export const maxBundleAssets = 4096;
export const maxManifestBytes = 2 * 1024 * 1024;
const maxPointerBytes = 8192;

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
  const bytes = Buffer.allocUnsafe(limit);
  let offset = 0;
  for await (const chunk of response.body) {
    if (offset + chunk.length > limit) throw new Error("Store response too large");
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes.subarray(0, offset);
}

async function downloadRelease(pointer, request) {
  const raw = await readBody(await request(pointer.manifest), maxManifestBytes);
  const manifest = JSON.parse(raw.toString());
  const assets = validateManifest(manifest);
  for (const asset of assets.values()) {
    const response = await request(`releases/${pointer.version}/client/${asset.name}`);
    const bytes = await readBody(response, asset.size);
    if (bytes.length !== asset.size || hash("sha256", bytes) !== asset.digest) {
      throw new Error("Asset verification failed");
    }
    asset.bytes = bytes;
  }
  const embedded = embeddedVersion(assets.get("/index.html").bytes.toString());
  if (embedded && embedded !== manifest.buildVersion) throw new Error("Inconsistent build version");
  return { assets, buildVersion: manifest.buildVersion };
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
      const pointer = JSON.parse((await readBody(response, maxPointerBytes)).toString());
      if (pointer.manifest !== releasePointer(pointer.version).manifest) throw new Error("Invalid manifest path");
      if (version === pointer.version) {
        metrics.noop++;
      } else {
        const next = await downloadRelease(pointer, request);
        signal.throwIfAborted();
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
