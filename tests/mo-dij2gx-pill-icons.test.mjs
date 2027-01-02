import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_RESOLVED_FAVICONS,
  MAX_RESOLVED_FAVICON_BYTES,
  setBoundedFaviconEntry,
} from "../src/composer-widget-slot.mjs";
import {
  createMomentoApiClient,
  normalizeAdrSummary,
} from "../src/momento-api-client.mjs";
import {
  MAX_ICON_FETCH_ATTEMPTED,
  MAX_RESOLVED_ICON_DATA_URIS,
  NativeBottomPill,
  updateResolvedIconDataUris,
} from "../src/native-bottom-pill.mjs";

test("mo-dij2gx: fetchProjectIconDataUri accepts 2.5 MiB PNG, caches it, and rejects >10 MiB", async () => {
  const valid25MiB = Buffer.alloc(Math.round(2.5 * 1024 * 1024), 0x55);
  const tooLarge10MiB = Buffer.alloc(10 * 1024 * 1024 + 1, 0x66);
  const fetchCounts = new Map();

  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: Date.now() + 60_000 }),
    fetchImpl: async (url) => {
      const path = new URL(url).pathname;
      fetchCounts.set(path, (fetchCounts.get(path) ?? 0) + 1);
      const body = path.includes("too-large") ? tooLarge10MiB : valid25MiB;
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === "content-type" ? "image/png" : null) },
        arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
      };
    },
  });

  const accepted = await client.fetchProjectIconDataUri("/api/v1/icons/soirush.png");
  assert.ok(accepted && accepted.startsWith("data:image/png;base64,"));
  // Verify the 2.5 MiB (~6.67 MiB UTF-16) data URI was cached (second call does not re-fetch).
  const acceptedAgain = await client.fetchProjectIconDataUri("/api/v1/icons/soirush.png");
  assert.equal(acceptedAgain, accepted);
  assert.equal(fetchCounts.get("/api/v1/icons/soirush.png"), 1);

  const rejected = await client.fetchProjectIconDataUri("/api/v1/icons/too-large.png");
  assert.equal(rejected, null);
});

test("mo-dij2gx: fetchProjectIconDataUri downscales >128 KiB raster icons to <=128x128 and closes bitmap", async () => {
  const oversizedPng = Buffer.alloc(300 * 1024, 0x51);
  const prevCreateImageBitmap = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  const prevOffscreenCanvas = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas");

  let bitmapClosed = 0;
  let drawnDims = null;
  let canvasDims = null;

  Object.defineProperty(globalThis, "createImageBitmap", {
    configurable: true,
    writable: true,
    value: async () => ({
      width: 512,
      height: 256,
      close() {
        bitmapClosed += 1;
      },
    }),
  });
  Object.defineProperty(globalThis, "OffscreenCanvas", {
    configurable: true,
    writable: true,
    value: class FakeOffscreenCanvas {
      constructor(width, height) {
        canvasDims = { width, height };
        this.width = width;
        this.height = height;
      }
      getContext(kind) {
        assert.equal(kind, "2d");
        return {
          imageSmoothingEnabled: false,
          imageSmoothingQuality: "low",
          clearRect() {},
          drawImage(_bmp, _x, _y, w, h) {
            drawnDims = { width: w, height: h };
          },
        };
      }
      async convertToBlob({ type }) {
        if (type === "image/webp") {
          return new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/webp" });
        }
        return new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])], { type: "image/png" });
      }
    },
  });

  try {
    const client = createMomentoApiClient({
      origin: "https://momento.example.test",
      tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: Date.now() + 60_000 }),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === "content-type" ? "image/png" : null) },
        arrayBuffer: async () => oversizedPng.buffer.slice(oversizedPng.byteOffset, oversizedPng.byteOffset + oversizedPng.byteLength),
      }),
    });

    const result = await client.fetchProjectIconDataUri("/api/v1/icons/large-raster.png");
    assert.equal(result, `data:image/webp;base64,${Buffer.from([1, 2, 3, 4]).toString("base64")}`);
    assert.deepEqual(canvasDims, { width: 128, height: 64 });
    assert.deepEqual(drawnDims, { width: 128, height: 64 });
    assert.equal(bitmapClosed, 1);
  } finally {
    if (prevCreateImageBitmap) Object.defineProperty(globalThis, "createImageBitmap", prevCreateImageBitmap);
    else delete globalThis.createImageBitmap;
    if (prevOffscreenCanvas) Object.defineProperty(globalThis, "OffscreenCanvas", prevOffscreenCanvas);
    else delete globalThis.OffscreenCanvas;
  }
});

test("mo-dij2gx: fetchProjectIconDataUri bypasses raster downscaling for image/svg+xml and falls back if createImageBitmap fails", async () => {
  const largeSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${" ".repeat(150 * 1024)}</svg>`);
  const largePng = Buffer.alloc(160 * 1024, 0x44);
  const prevCreateImageBitmap = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
  const prevOffscreenCanvas = Object.getOwnPropertyDescriptor(globalThis, "OffscreenCanvas");

  let createImageBitmapCalls = 0;
  Object.defineProperty(globalThis, "createImageBitmap", {
    configurable: true,
    writable: true,
    value: async () => {
      createImageBitmapCalls += 1;
      throw new Error("decode failed");
    },
  });
  Object.defineProperty(globalThis, "OffscreenCanvas", {
    configurable: true,
    writable: true,
    value: class UnusedCanvas {},
  });

  try {
    const client = createMomentoApiClient({
      origin: "https://momento.example.test",
      tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: Date.now() + 60_000 }),
      fetchImpl: async (url) => {
        const isSvg = new URL(url).pathname.endsWith(".svg");
        const body = isSvg ? largeSvg : largePng;
        return {
          ok: true,
          status: 200,
          headers: { get: (name) => (name.toLowerCase() === "content-type" ? (isSvg ? "image/svg+xml" : "image/png") : null) },
          arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
        };
      },
    });

    const svgUri = await client.fetchProjectIconDataUri("/api/v1/icons/vector.svg");
    assert.ok(svgUri && svgUri.startsWith("data:image/svg+xml;base64,"));
    assert.equal(createImageBitmapCalls, 0);

    const pngUri = await client.fetchProjectIconDataUri("/api/v1/icons/fallback.png");
    assert.ok(pngUri && pngUri.startsWith("data:image/png;base64,"));
    assert.equal(createImageBitmapCalls, 1);
  } finally {
    if (prevCreateImageBitmap) Object.defineProperty(globalThis, "createImageBitmap", prevCreateImageBitmap);
    else delete globalThis.createImageBitmap;
    if (prevOffscreenCanvas) Object.defineProperty(globalThis, "OffscreenCanvas", prevOffscreenCanvas);
    else delete globalThis.OffscreenCanvas;
  }
});

test("mo-dij2gx: listProjects follows next_cursor pagination and deduplicates project keys", async () => {
  const requestedUrls = [];
  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: Date.now() + 60_000 }),
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      requestedUrls.push(`${parsed.pathname}${parsed.search}`);
      const cursor = parsed.searchParams.get("cursor");
      let payload;
      if (!cursor) {
        payload = {
          items: [
            { key: "DynacomSolutions/SoiRush", icon_url: "/api/v1/projects/DynacomSolutions/SoiRush/icon" },
          ],
          next_cursor: "page-2",
        };
      } else if (cursor === "page-2") {
        payload = {
          items: [
            { key: "dynacomsolutions/soirush", icon_url: "/api/v1/projects/dynacomsolutions/soirush/icon" },
            { key: "DynacomSolutions/MatrixInevitability", icon_url: "/api/v1/projects/DynacomSolutions/MatrixInevitability/icon" },
          ],
          next_cursor: null,
        };
      } else {
        payload = { items: [], next_cursor: null };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === "content-type" ? "application/json" : null) },
        json: async () => payload,
        text: async () => JSON.stringify(payload),
      };
    },
  });

  const projects = await client.listProjects();
  assert.deepEqual(requestedUrls, [
    "/api/v1/projects",
    "/api/v1/projects?cursor=page-2",
  ]);
  assert.equal(projects.length, 2);
  assert.equal(projects[0].key, "DynacomSolutions/SoiRush");
  assert.equal(projects[1].key, "DynacomSolutions/MatrixInevitability");
});

test("mo-dij2gx: updateResolvedIconDataUris supports >64 icons and evicts keys from attempted set", () => {
  assert.ok(MAX_RESOLVED_ICON_DATA_URIS >= 512);
  assert.ok(MAX_ICON_FETCH_ATTEMPTED >= 512);

  const attempted = new Set();
  let cache = {};
  for (let i = 0; i < 150; i += 1) {
    const url = `/api/v1/icons/proj-${i}.png`;
    attempted.add(url);
    cache = updateResolvedIconDataUris(cache, url, `data:image/png;base64,${i}`, attempted);
  }
  // All 150 icons remain cached without eviction at 64.
  assert.equal(Object.keys(cache).length, 150);
  assert.equal(attempted.has("/api/v1/icons/proj-0.png"), true);

  // Fill past maxEntries to verify evicted keys are removed from attemptedSet.
  const smallCap = 4;
  const smallAttempted = new Set();
  let smallCache = {};
  for (let i = 0; i < 6; i += 1) {
    const url = `/api/v1/icons/s-${i}.png`;
    smallAttempted.add(url);
    smallCache = updateResolvedIconDataUris(smallCache, url, `data:image/png;base64,${i}`, smallAttempted, smallCap);
  }
  assert.equal(Object.keys(smallCache).length, 4);
  assert.equal("/api/v1/icons/s-0.png" in smallCache, false);
  assert.equal("/api/v1/icons/s-1.png" in smallCache, false);
  assert.equal(smallAttempted.has("/api/v1/icons/s-0.png"), false);
  assert.equal(smallAttempted.has("/api/v1/icons/s-1.png"), false);
  assert.equal(smallAttempted.has("/api/v1/icons/s-2.png"), true);
  assert.equal(smallAttempted.has("/api/v1/icons/s-5.png"), true);
});

test("mo-dij2gx: composer-widget-slot favicon caps support 224+ projects and large favicons without eviction", () => {
  assert.ok(MAX_RESOLVED_FAVICONS >= 512);
  assert.ok(MAX_RESOLVED_FAVICON_BYTES >= 64 * 1024 * 1024);

  const map = new Map();
  // Simulate 1.5 MB raw PNG (~2.0 MB base64 ASCII -> ~4.0 MB UTF-16) for FavourOfFate.
  const favourOfFateDataUri = `data:image/png;base64,${"A".repeat(Math.ceil((1.5 * 1024 * 1024 * 4) / 3))}`;
  // Simulate 250 KB raw PNG (~333 KB base64 ASCII -> ~667 KB UTF-16) for MatrixInevitability.
  const matrixDataUri = `data:image/png;base64,${"B".repeat(Math.ceil((250 * 1024 * 4) / 3))}`;
  // Simulate 151 KB raw PNG (~201 KB base64 ASCII -> ~403 KB UTF-16) for SoiRush.
  const soiRushDataUri = `data:image/png;base64,${"C".repeat(Math.ceil((151 * 1024 * 4) / 3))}`;

  assert.equal(setBoundedFaviconEntry(map, "hq0\0/repos/FavourOfFate\0favicon.png", favourOfFateDataUri), true);
  assert.equal(setBoundedFaviconEntry(map, "hq0\0/repos/MatrixInevitability\0favicon.png", matrixDataUri), true);
  assert.equal(setBoundedFaviconEntry(map, "hq0\0/repos/SoiRush\0favicon.png", soiRushDataUri), true);

  // Add 230 more distinct projects (~233 total, matching >224 projects across 6 nodes).
  for (let i = 0; i < 230; i += 1) {
    const uri = `data:image/png;base64,${"D".repeat(4096)}`;
    assert.equal(setBoundedFaviconEntry(map, `hq1\0/repos/proj-${i}\0favicon.png`, uri), true);
  }

  assert.equal(map.size, 233);
  assert.equal(map.has("hq0\0/repos/FavourOfFate\0favicon.png"), true);
  assert.equal(map.has("hq0\0/repos/MatrixInevitability\0favicon.png"), true);
  assert.equal(map.has("hq0\0/repos/SoiRush\0favicon.png"), true);
});

test("mo-dij2gx: momento-api-client caches 224+ project icons including 151 KiB and 245 KiB PNGs without eviction", async () => {
  const fetchCounts = new Map();
  const matrixPng = Buffer.alloc(245 * 1024, 0x4d);
  const soiRushPng = Buffer.alloc(151 * 1024, 0x53);
  const standardPng = Buffer.alloc(20 * 1024, 0x50);

  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: Date.now() + 60_000 }),
    fetchImpl: async (url) => {
      const path = new URL(url).pathname;
      fetchCounts.set(path, (fetchCounts.get(path) ?? 0) + 1);
      const body = path.includes("matrix")
        ? matrixPng
        : (path.includes("soirush") ? soiRushPng : standardPng);
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === "content-type" ? "image/png" : null) },
        arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
      };
    },
  });

  const matrixUri = await client.fetchProjectIconDataUri("/api/v1/icons/matrix.png");
  const soiRushUri = await client.fetchProjectIconDataUri("/api/v1/icons/soirush.png");
  assert.ok(matrixUri && matrixUri.startsWith("data:image/png;base64,"));
  assert.ok(soiRushUri && soiRushUri.startsWith("data:image/png;base64,"));

  for (let i = 0; i < 230; i += 1) {
    const uri = await client.fetchProjectIconDataUri(`/api/v1/icons/p-${i}.png`);
    assert.ok(uri && uri.startsWith("data:image/png;base64,"));
  }

  // Re-reading MatrixInevitability and SoiRush must hit cache (fetch count stays 1).
  await client.fetchProjectIconDataUri("/api/v1/icons/matrix.png");
  await client.fetchProjectIconDataUri("/api/v1/icons/soirush.png");
  assert.equal(fetchCounts.get("/api/v1/icons/matrix.png"), 1);
  assert.equal(fetchCounts.get("/api/v1/icons/soirush.png"), 1);
});

test("mo-dij2gx: setBoundedFaviconEntry protects protectedKey from eviction", () => {
  const map = new Map();
  assert.equal(setBoundedFaviconEntry(map, "active", "data:image/png;base64,ACTIVE", {
    maxEntries: 3,
    protectedKey: "active",
  }), true);
  assert.equal(setBoundedFaviconEntry(map, "other-1", "data:image/png;base64,1", {
    maxEntries: 3,
    protectedKey: "active",
  }), true);
  assert.equal(setBoundedFaviconEntry(map, "other-2", "data:image/png;base64,2", {
    maxEntries: 3,
    protectedKey: "active",
  }), true);
  assert.equal(setBoundedFaviconEntry(map, "other-3", "data:image/png;base64,3", {
    maxEntries: 3,
    protectedKey: "active",
  }), true);
  assert.equal(map.size, 3);
  assert.equal(map.has("active"), true);
  assert.equal(map.has("other-1"), false);
  assert.equal(map.has("other-2"), true);
  assert.equal(map.has("other-3"), true);
});

test("mo-dij2gx: normalizeAdrSummary preserves optional project_key, project_icon_url, and icon_url", () => {
  const withIcons = normalizeAdrSummary({
    id: "adr-1",
    project: "DynacomSolutions/SoiRush",
    project_key: " DynacomSolutions/SoiRush ",
    title: "Test ADR",
    status: "proposed",
    project_icon_url: " /api/v1/projects/DynacomSolutions/SoiRush/icon ",
    icon_url: " https://example.test/icon.png ",
  });
  assert.equal(withIcons.project_key, "DynacomSolutions/SoiRush");
  assert.equal(withIcons.project_icon_url, "/api/v1/projects/DynacomSolutions/SoiRush/icon");
  assert.equal(withIcons.icon_url, "https://example.test/icon.png");

  const withoutIcons = normalizeAdrSummary({
    id: "adr-2",
    project: "DynacomSolutions/SoiRush",
    title: "No icons",
    status: "proposed",
  });
  assert.equal("project_key" in withoutIcons, false);
  assert.equal("project_icon_url" in withoutIcons, false);
  assert.equal("icon_url" in withoutIcons, false);
});

test("mo-dij2gx: updateResolvedIconDataUris enforces total byte cap and evicts oldest keys", () => {
  const attempted = new Set(["/api/1", "/api/2", "/api/3"]);
  let cache = {};
  const chunk = "A".repeat(40); // 80 bytes in UTF-16
  cache = updateResolvedIconDataUris(cache, "/api/1", chunk, attempted, 512, 160);
  cache = updateResolvedIconDataUris(cache, "/api/2", chunk, attempted, 512, 160);
  assert.deepEqual(Object.keys(cache), ["/api/1", "/api/2"]);
  cache = updateResolvedIconDataUris(cache, "/api/3", chunk, attempted, 512, 160);
  assert.deepEqual(Object.keys(cache), ["/api/2", "/api/3"]);
  assert.equal(attempted.has("/api/1"), false);
  assert.equal(attempted.has("/api/2"), true);
  assert.equal(attempted.has("/api/3"), true);
});

function createMiniReactHarness() {
  let hookIdx = 0;
  const states = [];
  const memos = [];
  const activeEffects = new Map();
  let pendingEffects = [];

  const React = {
    useState(init) {
      const idx = hookIdx++;
      if (!(idx in states)) states[idx] = typeof init === "function" ? init() : init;
      const setter = (next) => {
        states[idx] = typeof next === "function" ? next(states[idx]) : next;
      };
      return [states[idx], setter];
    },
    useRef(init) {
      const idx = hookIdx++;
      if (!(idx in states)) states[idx] = { current: init };
      return states[idx];
    },
    useMemo(fn, deps) {
      const idx = hookIdx++;
      const prev = memos[idx];
      const same = prev
        && Array.isArray(deps)
        && Array.isArray(prev.deps)
        && deps.length === prev.deps.length
        && deps.every((d, i) => Object.is(d, prev.deps[i]));
      if (same) return prev.value;
      const value = fn();
      memos[idx] = { deps, value };
      return value;
    },
    useCallback(fn, deps) {
      return React.useMemo(() => fn, deps);
    },
    useEffect(fn, deps) {
      const idx = hookIdx++;
      pendingEffects.push({ idx, fn, deps });
    },
    useLayoutEffect(fn, deps) {
      const idx = hookIdx++;
      pendingEffects.push({ idx, fn, deps });
    },
    useSyncExternalStore(_sub, getSnap) {
      hookIdx++;
      return getSnap();
    },
    useImperativeHandle() {
      hookIdx++;
    },
  };

  return {
    React,
    render(fn) {
      hookIdx = 0;
      pendingEffects = [];
      const out = fn();
      for (const eff of pendingEffects) {
        const prev = activeEffects.get(eff.idx);
        const same = prev
          && Array.isArray(eff.deps)
          && Array.isArray(prev.deps)
          && eff.deps.length === prev.deps.length
          && eff.deps.every((d, i) => Object.is(d, prev.deps[i]));
        if (same) continue;
        if (typeof prev?.cleanup === "function") prev.cleanup();
        const cleanup = eff.fn();
        activeEffects.set(eff.idx, { deps: eff.deps, cleanup });
      }
      return out;
    },
    unmount() {
      for (const entry of activeEffects.values()) {
        if (typeof entry.cleanup === "function") entry.cleanup();
      }
      activeEffects.clear();
    },
  };
}

test("mo-dij2gx: NativeBottomPill fetches catalogue-only displayKey icons and does not abort/re-fetch when icons resolve", async () => {
  const jsx = (type, props) => ({ type, props });
  const harness = createMiniReactHarness();
  const calls = [];
  let abortedCount = 0;
  let resolveIcon;
  const fakeClient = {
    async fetchProjectIconDataUri(url, signal) {
      calls.push(url);
      if (signal) {
        signal.addEventListener("abort", () => {
          abortedCount += 1;
        });
      }
      return new Promise((resolve) => {
        resolveIcon = () => resolve("data:image/png;base64,QUJD");
      });
    },
    async listOpenQuestions() {
      return [];
    },
    async listIssues() {
      return [];
    },
  };

  // Seed a saved project filter with NO host approvals so this project enters
  // the icon fetch effect ONLY through inboxProjectCatalog (and inboxCatalogKeysSignature).
  const storageKey = "t3-infinity.inbox.project-filter.v1";
  const prevWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  const prevStorage = new Map([[storageKey, JSON.stringify(["DynacomSolutions/SoiRush"])]]);
  const fakeWindow = {
    ...(globalThis.window ?? {}),
    localStorage: {
      getItem: (k) => prevStorage.get(k) ?? null,
      setItem: (k, v) => { prevStorage.set(k, String(v)); },
      removeItem: (k) => { prevStorage.delete(k); },
    },
  };
  Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true, writable: true });
  try {
    const emptyHostApprovalsStore = {
      subscribeApprovals: () => () => {},
      getApprovalsForScope: () => [],
      getApprovalsForChat: () => [],
    };
    const baseProps = {
      React: harness.React,
      jsx,
      apiClient: fakeClient,
      disableLiveUpdates: true,
      hostApprovalsStore: emptyHostApprovalsStore,
      context: {
        scope: "inbox",
        environmentId: "hq0",
        threadId: "t-inbox",
        chatKey: "hq0:t-inbox",
        projectIcons: {
          "DynacomSolutions/SoiRush": "/api/v1/projects/DynacomSolutions/SoiRush/icon",
        },
      },
    };

    harness.render(() => NativeBottomPill(baseProps));
    assert.deepEqual(calls, ["/api/v1/projects/DynacomSolutions/SoiRush/icon"]);
    assert.equal(abortedCount, 0);

    // Resolve the icon and re-render several times; inboxProjectCatalog rebuilds
    // with the new data URI, but inboxCatalogKeysSignature stays stable so the
    // effect must NOT abort or re-fetch.
    resolveIcon();
    for (let i = 0; i < 4; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
      harness.render(() => NativeBottomPill(baseProps));
    }
    assert.equal(abortedCount, 0, "Icon fetch must not be aborted when icons resolve");
    assert.equal(calls.length, 1, `Expected 1 icon fetch across re-renders, got ${calls.length}`);
    harness.unmount();
  } finally {
    if (prevWindowDescriptor) {
      Object.defineProperty(globalThis, "window", prevWindowDescriptor);
    } else {
      delete globalThis.window;
    }
  }
});

function installGlobalStubs(stubs) {
  const previous = new Map();
  for (const [key, value] of Object.entries(stubs)) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    if (value === undefined) {
      delete globalThis[key];
    } else {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value,
      });
    }
  }
  return () => {
    for (const [key, desc] of previous.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  };
}

function createFakeFileReaderClass(counter) {
  return class FakeFileReader {
    readAsDataURL(blob) {
      counter.reads += 1;
      Promise.resolve(blob.arrayBuffer()).then((buf) => {
        const mime = (blob.type || "application/octet-stream").split(";")[0].trim();
        this.result = `data:${mime};base64,${Buffer.from(buf).toString("base64")}`;
        this.onload?.();
      }).catch((err) => {
        this.error = err;
        this.onerror?.();
      });
    }
  };
}

test("mo-dij2gx: FileReader + response.blob() rejects >10 MiB blob without calling FileReader or createImageBitmap", async () => {
  const readerStats = { reads: 0 };
  let bitmapCalls = 0;
  const restore = installGlobalStubs({
    FileReader: createFakeFileReaderClass(readerStats),
    createImageBitmap: async () => {
      bitmapCalls += 1;
      return { width: 64, height: 64, close() {} };
    },
    OffscreenCanvas: class UnusedOffscreenCanvas {},
  });

  try {
    const oversizedBlob = {
      size: 10 * 1024 * 1024 + 1,
      type: "image/png",
      async arrayBuffer() {
        throw new Error("should not read oversized blob");
      },
    };
    const client = createMomentoApiClient({
      origin: "https://momento.example.test",
      tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: Date.now() + 60_000 }),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === "content-type" ? "image/png" : null) },
        blob: async () => oversizedBlob,
      }),
    });

    const result = await client.fetchProjectIconDataUri("/api/v1/icons/too-big-blob.png");
    assert.equal(result, null);
    assert.equal(readerStats.reads, 0);
    assert.equal(bitmapCalls, 0);
  } finally {
    restore();
  }
});

test("mo-dij2gx: FileReader + response.blob() downscales >128 KiB raster via OffscreenCanvas and document canvas fallback", async () => {
  const oversizedBytes = new Uint8Array(200 * 1024).fill(0x52);
  const readerStats = { reads: 0 };
  let bitmapClosed = 0;
  let offscreenDims = null;

  const restoreOffscreen = installGlobalStubs({
    FileReader: createFakeFileReaderClass(readerStats),
    createImageBitmap: async () => ({
      width: 256,
      height: 512,
      close() {
        bitmapClosed += 1;
      },
    }),
    OffscreenCanvas: class FakeOffscreenCanvas {
      constructor(width, height) {
        offscreenDims = { width, height };
        this.width = width;
        this.height = height;
      }
      getContext() {
        return {
          imageSmoothingEnabled: false,
          imageSmoothingQuality: "low",
          clearRect() {},
          drawImage() {},
        };
      }
      async convertToBlob({ type }) {
        if (type === "image/png") {
          return new Blob([new Uint8Array([9, 8, 7])], { type: "image/png" });
        }
        return new Blob([new Uint8Array([9, 8, 7, 6, 5])], { type: "image/webp" });
      }
    },
    document: undefined,
  });

  try {
    const client = createMomentoApiClient({
      origin: "https://momento.example.test",
      tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: Date.now() + 60_000 }),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === "content-type" ? "image/png" : null) },
        blob: async () => new Blob([oversizedBytes], { type: "image/png" }),
      }),
    });

    const uri = await client.fetchProjectIconDataUri("/api/v1/icons/offscreen-blob.png");
    assert.equal(uri, `data:image/png;base64,${Buffer.from([9, 8, 7]).toString("base64")}`);
    assert.deepEqual(offscreenDims, { width: 64, height: 128 });
    assert.equal(bitmapClosed, 1);
    assert.equal(readerStats.reads, 1);
  } finally {
    restoreOffscreen();
  }

  // Now verify document.createElement("canvas") fallback when OffscreenCanvas is unavailable.
  const docReaderStats = { reads: 0 };
  let docBitmapClosed = 0;
  let docCanvasDims = null;
  const restoreDocCanvas = installGlobalStubs({
    FileReader: createFakeFileReaderClass(docReaderStats),
    createImageBitmap: async () => ({
      width: 400,
      height: 200,
      close() {
        docBitmapClosed += 1;
      },
    }),
    OffscreenCanvas: undefined,
    document: {
      createElement(tag) {
        assert.equal(tag, "canvas");
        const canvas = {
          width: 0,
          height: 0,
          getContext(kind) {
            assert.equal(kind, "2d");
            return {
              imageSmoothingEnabled: false,
              imageSmoothingQuality: "low",
              clearRect() {},
              drawImage(_bmp, _x, _y, w, h) {
                docCanvasDims = { width: w, height: h };
              },
            };
          },
          toDataURL(mime) {
            if (mime === "image/webp") return "data:image/webp;base64,V0VCUA==";
            return "data:image/png;base64,UE5HUE5HUE5H";
          },
        };
        return canvas;
      },
    },
  });

  try {
    const client = createMomentoApiClient({
      origin: "https://momento.example.test",
      tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: Date.now() + 60_000 }),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === "content-type" ? "image/png" : null) },
        blob: async () => new Blob([oversizedBytes], { type: "image/png" }),
      }),
    });

    const uri = await client.fetchProjectIconDataUri("/api/v1/icons/doc-canvas-blob.png");
    assert.equal(uri, "data:image/webp;base64,V0VCUA==");
    assert.deepEqual(docCanvasDims, { width: 128, height: 64 });
    assert.equal(docBitmapClosed, 1);
    assert.equal(docReaderStats.reads, 0);
  } finally {
    restoreDocCanvas();
  }
});

test("mo-dij2gx: FileReader + response.blob() falls back to original blob when canvas APIs are absent or bitmap dimensions are invalid", async () => {
  const oversizedBytes = new Uint8Array(150 * 1024).fill(0x33);
  const expectedUri = `data:image/png;base64,${Buffer.from(oversizedBytes).toString("base64")}`;

  // 1) No canvas APIs available -> returns original blob data URI via FileReader.
  const noCanvasStats = { reads: 0 };
  const restoreNoCanvas = installGlobalStubs({
    FileReader: createFakeFileReaderClass(noCanvasStats),
    createImageBitmap: undefined,
    OffscreenCanvas: undefined,
    document: undefined,
  });
  try {
    const client = createMomentoApiClient({
      origin: "https://momento.example.test",
      tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: Date.now() + 60_000 }),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === "content-type" ? "image/png" : null) },
        blob: async () => new Blob([oversizedBytes], { type: "image/png" }),
      }),
    });

    const uri = await client.fetchProjectIconDataUri("/api/v1/icons/no-canvas.png");
    assert.equal(uri, expectedUri);
    assert.equal(noCanvasStats.reads, 1);
  } finally {
    restoreNoCanvas();
  }

  // 2) Zero and negative bitmap dimensions -> falls back to original blob and calls bitmap.close().
  const badDimsStats = { reads: 0 };
  let closedCount = 0;
  let nextDims = { width: 0, height: 128 };
  const restoreBadDims = installGlobalStubs({
    FileReader: createFakeFileReaderClass(badDimsStats),
    createImageBitmap: async () => ({
      width: nextDims.width,
      height: nextDims.height,
      close() {
        closedCount += 1;
      },
    }),
    OffscreenCanvas: class WorkingCanvas {
      getContext() { return { drawImage() {} }; }
      async convertToBlob({ type }) { return new Blob([new Uint8Array([1])], { type }); }
    },
  });
  try {
    const client = createMomentoApiClient({
      origin: "https://momento.example.test",
      tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: Date.now() + 60_000 }),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === "content-type" ? "image/png" : null) },
        blob: async () => new Blob([oversizedBytes], { type: "image/png" }),
      }),
    });

    const zeroWidthUri = await client.fetchProjectIconDataUri("/api/v1/icons/zero-width.png");
    assert.equal(zeroWidthUri, expectedUri);
    assert.equal(closedCount, 1);

    nextDims = { width: 128, height: -1 };
    const negHeightUri = await client.fetchProjectIconDataUri("/api/v1/icons/neg-height.png");
    assert.equal(negHeightUri, expectedUri);
    assert.equal(closedCount, 2);
    assert.equal(badDimsStats.reads, 2);
  } finally {
    restoreBadDims();
  }
});

test("mo-dij2gx: momento-api-client iconDataUriCache evicts oldest large icons past 32 MiB byte budget", async () => {
  // Each 5 MiB raw PNG produces ~6.67 MiB base64 ASCII -> ~13.33 MiB UTF-16.
  // 2 entries (~26.67 MiB) fit in 32 MiB; adding a 3rd (~40 MiB) must evict the 1st.
  const fiveMiBPng = Buffer.alloc(5 * 1024 * 1024, 0x41);
  const fetchCounts = new Map();

  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: Date.now() + 60_000 }),
    fetchImpl: async (url) => {
      const path = new URL(url).pathname;
      fetchCounts.set(path, (fetchCounts.get(path) ?? 0) + 1);
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === "content-type" ? "image/png" : null) },
        arrayBuffer: async () => fiveMiBPng.buffer.slice(fiveMiBPng.byteOffset, fiveMiBPng.byteOffset + fiveMiBPng.byteLength),
      };
    },
  });

  const u1 = await client.fetchProjectIconDataUri("/api/v1/icons/big-1.png");
  const u2 = await client.fetchProjectIconDataUri("/api/v1/icons/big-2.png");
  assert.ok(u1 && u1.startsWith("data:image/png;base64,"));
  assert.ok(u2 && u2.startsWith("data:image/png;base64,"));
  assert.equal(fetchCounts.get("/api/v1/icons/big-1.png"), 1);
  assert.equal(fetchCounts.get("/api/v1/icons/big-2.png"), 1);

  // Adding big-3 pushes total past 32 MiB and evicts big-1, keeping big-2 and big-3.
  const u3 = await client.fetchProjectIconDataUri("/api/v1/icons/big-3.png");
  assert.ok(u3 && u3.startsWith("data:image/png;base64,"));

  // big-2 and big-3 should still be cached (fetch count stays 1).
  await client.fetchProjectIconDataUri("/api/v1/icons/big-2.png");
  await client.fetchProjectIconDataUri("/api/v1/icons/big-3.png");
  assert.equal(fetchCounts.get("/api/v1/icons/big-2.png"), 1);
  assert.equal(fetchCounts.get("/api/v1/icons/big-3.png"), 1);

  // big-1 was evicted -> re-fetching increments fetch count to 2.
  await client.fetchProjectIconDataUri("/api/v1/icons/big-1.png");
  assert.equal(fetchCounts.get("/api/v1/icons/big-1.png"), 2);
});
