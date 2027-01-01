import assert from "node:assert/strict";
import test from "node:test";

import { MAX_RESOLVED_FAVICONS, MAX_RESOLVED_FAVICON_BYTES } from "../src/composer-widget-slot.mjs";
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

test("mo-dij2gx: composer-widget-slot favicon caps support 135+ projects across environments", () => {
  assert.ok(MAX_RESOLVED_FAVICONS >= 512);
  assert.ok(MAX_RESOLVED_FAVICON_BYTES >= 16 * 1024 * 1024);
});
