import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_RESOLVED_FAVICONS,
  MAX_RESOLVED_FAVICON_BYTES,
  setBoundedFaviconEntry,
} from "../src/composer-widget-slot.mjs";
import { createMomentoApiClient } from "../src/momento-api-client.mjs";
import {
  MAX_ICON_FETCH_ATTEMPTED,
  MAX_RESOLVED_ICON_DATA_URIS,
  updateResolvedIconDataUris,
} from "../src/native-bottom-pill.mjs";

test("mo-dij2gx: fetchProjectIconDataUri accepts 200 KiB valid PNG and rejects >256 KiB", async () => {
  const valid200KiB = Buffer.alloc(200 * 1024, 0x55);
  const tooLarge260KiB = Buffer.alloc(260 * 1024, 0x66);

  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: Date.now() + 60_000 }),
    fetchImpl: async (url) => {
      const path = new URL(url).pathname;
      const body = path.includes("too-large") ? tooLarge260KiB : valid200KiB;
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === "content-type" ? "image/png" : null) },
        arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
      };
    },
  });

  const accepted = await client.fetchProjectIconDataUri("/api/v1/icons/soiru.png");
  assert.ok(accepted && accepted.startsWith("data:image/png;base64,"));

  const rejected = await client.fetchProjectIconDataUri("/api/v1/icons/too-large.png");
  assert.equal(rejected, null);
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
  assert.ok(MAX_RESOLVED_FAVICON_BYTES >= 32 * 1024 * 1024);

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
