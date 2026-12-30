import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  RUNTIME_LIMITS_PROXY_ENDPOINT,
  RUNTIME_VERSIONS_PROXY_ENDPOINT,
  buildBrokerResourcesUrl,
  createRuntimeLimitsProxyHandler,
  createRuntimeVersionsProxyHandler,
  createRuntimeVersionsUpstreamFetcher,
  deriveRuntimeLimitsUrl,
  deriveRuntimeVersionsUrl,
  extractRuntimeLimitsThreadId,
  parseUpstreamUrls,
  resolveRuntimeVersionsCorsOrigin,
  validateRuntimeLimitsPayload,
  validateRuntimeLimitsThreadId,
} from "../src/runtime-versions-proxy.mjs";

function makeReq(method, url, headers = {}) {
  return { method, url, headers };
}

function makeRes() {
  const headers = {};
  let status = 0;
  let body = "";
  return {
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    writeHead(code, extra = {}) {
      status = code;
      for (const [k, v] of Object.entries(extra)) {
        headers[k.toLowerCase()] = v;
      }
      return this;
    },
    end(chunk = "") {
      body = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    },
    get status() { return status; },
    get headers() { return headers; },
    get body() { return body; },
  };
}

describe("runtime-versions-proxy", () => {
  test("parseUpstreamUrls parses comma-separated http/https URLs and rejects credentials", () => {
    const urls = parseUpstreamUrls(
      "http://t3-hq0.t3-cluster.svc.cluster.local:9479/api/runtime-versions, https://user:pass@evil.example/x, http://t3-hq1.t3-cluster.svc.cluster.local:9479/api/runtime-versions",
    );
    assert.deepStrictEqual(urls, [
      "http://t3-hq0.t3-cluster.svc.cluster.local:9479/api/runtime-versions",
      "http://t3-hq1.t3-cluster.svc.cluster.local:9479/api/runtime-versions",
    ]);
  });

  test("deriveRuntimeVersionsUrl derives endpoint from telemetryUrl when explicitUrl is unset", () => {
    assert.strictEqual(
      deriveRuntimeVersionsUrl({
        telemetryUrl: "https://t3-infinity.dynacom.dev/@t3code/desktop-frontend-telemetry",
      }),
      "https://t3-infinity.dynacom.dev/@t3code/desktop-frontend-runtime-versions",
    );
  });

  test("resolveRuntimeVersionsCorsOrigin allows t3code://app and *.dynacom.dev, blocks third-party origins", () => {
    assert.strictEqual(resolveRuntimeVersionsCorsOrigin("t3code://app"), "t3code://app");
    assert.strictEqual(resolveRuntimeVersionsCorsOrigin("https://t3.hq0.dynacom.dev"), "https://t3.hq0.dynacom.dev");
    assert.strictEqual(resolveRuntimeVersionsCorsOrigin("https://evil.example"), null);
  });

  test("enforces Bearer authToken, fails over across upstreams, and caches responses", async () => {
    const calls = [];
    let currentNow = 1_000;
    const samplePayload = {
      nodes: { hq0: { cpuPercent: 12.5, memoryPercent: 30.1 } },
      threads: { "thread-1": { node: "hq0", resources: { cpuPercent: 1.2, memoryPercent: 5.4 } } },
    };
    const handler = createRuntimeVersionsProxyHandler({
      upstreams: [
        "http://t3-hq0.t3-cluster.svc.cluster.local:9479/api/runtime-versions",
        "http://t3-hq1.t3-cluster.svc.cluster.local:9479/api/runtime-versions",
      ],
      authToken: "secret-runtime-token-1234",
      cacheTtlMs: 5_000,
      now: () => currentNow,
      fetchImpl: async (url) => {
        calls.push(url);
        if (url.includes("t3-hq0")) return { ok: false, status: 503 };
        return { ok: true, status: 200, json: async () => samplePayload };
      },
    });

    // Reject missing/wrong token
    const unauthRes = makeRes();
    await handler(makeReq("GET", RUNTIME_VERSIONS_PROXY_ENDPOINT, { origin: "t3code://app" }), unauthRes);
    assert.strictEqual(unauthRes.status, 401);
    assert.strictEqual(unauthRes.headers["access-control-allow-origin"], "t3code://app");
    assert.strictEqual(calls.length, 0);

    // Preflight OPTIONS succeeds without token
    const optRes = makeRes();
    await handler(makeReq("OPTIONS", RUNTIME_VERSIONS_PROXY_ENDPOINT, { origin: "t3code://app" }), optRes);
    assert.strictEqual(optRes.status, 204);
    assert.strictEqual(optRes.headers["access-control-allow-origin"], "t3code://app");

    // Authorized GET fails over from hq0 to hq1 and caches result
    const okRes = makeRes();
    await handler(makeReq("GET", RUNTIME_VERSIONS_PROXY_ENDPOINT, {
      origin: "t3code://app",
      authorization: "Bearer secret-runtime-token-1234",
    }), okRes);
    assert.strictEqual(okRes.status, 200);
    assert.deepStrictEqual(JSON.parse(okRes.body), samplePayload);
    assert.strictEqual(calls.length, 2);

    // Second GET within cache TTL hits cache
    currentNow += 2_000;
    const cachedRes = makeRes();
    await handler(makeReq("GET", RUNTIME_VERSIONS_PROXY_ENDPOINT, {
      origin: "t3code://app",
      authorization: "Bearer secret-runtime-token-1234",
    }), cachedRes);
    assert.strictEqual(cachedRes.status, 200);
    assert.strictEqual(calls.length, 2);
  });

  test("fails closed with 503 when authToken is unset and does not contact upstreams", async () => {
    let called = 0;
    const handler = createRuntimeVersionsProxyHandler({
      upstreams: ["http://t3-hq0.t3-cluster.svc.cluster.local:9479/api/runtime-versions"],
      authToken: "",
      fetchImpl: async () => {
        called += 1;
        return { ok: true, status: 200, json: async () => ({ nodes: { hq0: {} }, threads: {} }) };
      },
    });
    const res = makeRes();
    await handler(makeReq("GET", RUNTIME_VERSIONS_PROXY_ENDPOINT, { origin: "t3code://app" }), res);
    assert.strictEqual(res.status, 503);
    assert.strictEqual(called, 0);
  });

  test("OPTIONS preflight returns Access-Control-Allow-Private-Network when requested and sets Vary", async () => {
    const handler = createRuntimeVersionsProxyHandler({ authToken: "tok" });
    const pnaRes = makeRes();
    await handler(makeReq("OPTIONS", RUNTIME_VERSIONS_PROXY_ENDPOINT, {
      origin: "t3code://app",
      "access-control-request-private-network": "true",
    }), pnaRes);
    assert.strictEqual(pnaRes.status, 204);
    assert.strictEqual(pnaRes.headers["access-control-allow-origin"], "t3code://app");
    assert.strictEqual(pnaRes.headers["access-control-allow-private-network"], "true");
    assert.strictEqual(pnaRes.headers["vary"], "Origin, Access-Control-Request-Private-Network");

    const plainRes = makeRes();
    await handler(makeReq("OPTIONS", RUNTIME_VERSIONS_PROXY_ENDPOINT, {
      origin: "t3code://app",
    }), plainRes);
    assert.strictEqual(plainRes.status, 204);
    assert.strictEqual(plainRes.headers["access-control-allow-private-network"], undefined);
    assert.strictEqual(plainRes.headers["vary"], "Origin, Access-Control-Request-Private-Network");
  });

  test("shared fetcher caches across handler and fetchSnapshot, and throttles error logs without leaking secrets", async () => {
    let currentNow = 10_000;
    let calls = 0;
    const errorLogs = [];
    const samplePayload = { nodes: { hq0: { cpuPercent: 5 } }, threads: {} };
    const upstreamToken = "super-secret-upstream-token-xyz";
    let fail = true;

    const fetcher = createRuntimeVersionsUpstreamFetcher({
      upstreams: ["http://t3-eu2:9479/api/runtime-versions"],
      upstreamToken,
      cacheTtlMs: 5_000,
      errorLogIntervalMs: 30_000,
      now: () => currentNow,
      onUpstreamError: (entry) => errorLogs.push(entry),
      fetchImpl: async () => {
        calls += 1;
        if (fail) throw new Error("connection refused");
        return { ok: true, status: 200, json: async () => samplePayload };
      },
    });
    const handler = createRuntimeVersionsProxyHandler({
      authToken: "secret-auth-token",
      upstreamFetcher: fetcher,
    });

    assert.strictEqual(typeof handler.fetchSnapshot, "function");
    assert.strictEqual(await handler.fetchSnapshot(), null);
    currentNow += 5_000;
    assert.strictEqual(await handler.fetchSnapshot(), null);
    // Throttled to once per 30s
    assert.strictEqual(errorLogs.length, 1);
    assert.strictEqual(errorLogs[0].event, "runtime_versions_upstream_error");
    assert.strictEqual(errorLogs[0].url, "http://t3-eu2:9479/api/runtime-versions");
    assert.ok(!JSON.stringify(errorLogs).includes(upstreamToken));
    assert.ok(!JSON.stringify(errorLogs).includes("secret-auth-token"));

    // After 30s, next error logs again
    currentNow += 30_000;
    assert.strictEqual(await handler.fetchSnapshot(), null);
    assert.strictEqual(errorLogs.length, 2);

    // Succeeds via fetchSnapshot, then handler hits the shared cache
    fail = false;
    const buf = await handler.fetchSnapshot();
    assert.ok(Buffer.isBuffer(buf));
    const callsAfterFetch = calls;
    const res = makeRes();
    await handler(makeReq("GET", RUNTIME_VERSIONS_PROXY_ENDPOINT, {
      authorization: "Bearer secret-auth-token",
    }), res);
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(res.body), samplePayload);
    assert.strictEqual(calls, callsAfterFetch);
  });

  test("upstream error logs sanitize URL query/userinfo, never leak secret bodies or header errors, and throttle per URL", async () => {
    let currentNow = 50_000;
    const errorLogs = [];
    const fetcher = createRuntimeVersionsUpstreamFetcher({
      upstreams: [
        "http://user:pass@t3-eu2:9479/api/runtime-versions?token=QUERYSECRET",
        "http://t3-eu3:9479/api/runtime-versions?api_key=SECONDSECRET",
      ],
      upstreamToken: "bad-token\nwith-newline",
      cacheTtlMs: 1_000,
      errorLogIntervalMs: 30_000,
      now: () => currentNow,
      onUpstreamError: (entry) => errorLogs.push(entry),
      fetchImpl: async (url) => {
        if (url.includes("t3-eu2")) {
          throw new Error("TypeError: Invalid header value \"Bearer bad-token\\nwith-newline\"");
        }
        return {
          ok: true,
          status: 200,
          json: async () => {
            throw new SyntaxError("Unexpected token 'S' in \"SECRET_BODY_VALUE\"");
          },
        };
      },
    });

    assert.strictEqual(await fetcher.fetchSnapshot(), null);
    // Both upstreams logged independently (per-URL throttle, not global)
    assert.strictEqual(errorLogs.length, 2);
    assert.strictEqual(errorLogs[0].url, "http://t3-eu2:9479/api/runtime-versions");
    assert.strictEqual(errorLogs[0].error, "fetch_failed");
    assert.strictEqual(errorLogs[1].url, "http://t3-eu3:9479/api/runtime-versions");
    assert.strictEqual(errorLogs[1].error, "invalid_json");

    const serialized = JSON.stringify(errorLogs);
    assert.ok(!serialized.includes("QUERYSECRET"));
    assert.ok(!serialized.includes("SECONDSECRET"));
    assert.ok(!serialized.includes("user:pass"));
    assert.ok(!serialized.includes("bad-token"));
    assert.ok(!serialized.includes("SECRET_BODY_VALUE"));
  });

  test("OPTIONS does not emit Access-Control-Allow-Private-Network for disallowed origins", async () => {
    const handler = createRuntimeVersionsProxyHandler({
      upstreams: ["http://t3-eu2:9479/api/runtime-versions"],
      authToken: "secret-auth-token",
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ nodes: {}, threads: {} }) }),
    });
    const res = makeRes();
    await handler(makeReq("OPTIONS", RUNTIME_VERSIONS_PROXY_ENDPOINT, {
      origin: "https://evil.example",
      "access-control-request-private-network": "true",
    }), res);
    assert.strictEqual(res.status, 204);
    assert.strictEqual(res.headers["access-control-allow-origin"], undefined);
    assert.strictEqual(res.headers["access-control-allow-private-network"], undefined);
  });

  test("stale-while-revalidate serves cached payload immediately, deduplicates refresh, and never returns 502 on transient upstream failure", async () => {
    let currentNow = 10_000;
    let calls = 0;
    let resolveSecond = null;
    const v1 = { nodes: { hq0: { cpuPercent: 21 } }, threads: { "mcp:launch:a": { node: "hq0" } } };
    const v2 = { nodes: { hq0: { cpuPercent: 34 } }, threads: { "mcp:launch:a": { node: "hq0" } } };
    let mode = "v1";

    const fetcher = createRuntimeVersionsUpstreamFetcher({
      upstreams: ["http://t3-eu2:9479/api/runtime-versions"],
      cacheTtlMs: 5_000,
      staleWhileRevalidateMs: 180_000,
      now: () => currentNow,
      fetchImpl: async () => {
        calls += 1;
        if (mode === "v1") {
          return { ok: true, status: 200, json: async () => v1 };
        }
        if (mode === "slow-v2") {
          return new Promise((resolve) => {
            resolveSecond = () => resolve({ ok: true, status: 200, json: async () => v2 });
          });
        }
        throw new Error("upstream timeout");
      },
    });
    const handler = createRuntimeVersionsProxyHandler({
      authToken: "tok-swr",
      upstreamFetcher: fetcher,
    });

    // Warm cache with v1
    const first = await fetcher.fetchSnapshot();
    assert.deepStrictEqual(JSON.parse(first.toString("utf8")), v1);
    assert.strictEqual(calls, 1);

    // Advance past cacheTtlMs (5s) but inside staleWhileRevalidateMs (180s)
    currentNow += 10_000;
    mode = "slow-v2";

    // Two concurrent requests return cached v1 immediately and share ONE background refresh
    const [r1, r2] = await Promise.all([fetcher.fetchSnapshot(), fetcher.fetchSnapshot()]);
    assert.deepStrictEqual(JSON.parse(r1.toString("utf8")), v1);
    assert.deepStrictEqual(JSON.parse(r2.toString("utf8")), v1);
    assert.strictEqual(calls, 2);

    // Complete background refresh -> subsequent request serves v2
    resolveSecond();
    await new Promise((r) => setTimeout(r, 10));
    const afterRefresh = await fetcher.fetchSnapshot();
    assert.deepStrictEqual(JSON.parse(afterRefresh.toString("utf8")), v2);

    // Advance past cacheTtlMs again, upstream now fails -> still serves v2 with HTTP 200 (never 502)
    currentNow += 10_000;
    mode = "fail";
    const res = makeRes();
    await handler(makeReq("GET", RUNTIME_VERSIONS_PROXY_ENDPOINT, {
      authorization: "Bearer tok-swr",
    }), res);
    assert.strictEqual(res.status, 200);
    assert.deepStrictEqual(JSON.parse(res.body), v2);
  });

  test("concurrent upstream failover returns fast second upstream and aborts slow first without bogus error logs", async () => {
    const errorLogs = [];
    const abortedUrls = [];
    const payload = { nodes: { hq0: { cpuPercent: 18 } }, threads: {} };

    const fetcher = createRuntimeVersionsUpstreamFetcher({
      upstreams: [
        "http://t3-eu2:9479/api/runtime-versions",
        "http://t3-eu3:9479/api/runtime-versions",
      ],
      fetchTimeoutMs: 15_000,
      onUpstreamError: (entry) => errorLogs.push(entry),
      fetchImpl: async (url, init) => {
        if (url.includes("t3-eu2")) {
          return new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => {
              abortedUrls.push(url);
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
        }
        return { ok: true, status: 200, json: async () => payload };
      },
    });

    const buf = await fetcher.fetchSnapshot();
    assert.ok(Buffer.isBuffer(buf));
    assert.deepStrictEqual(JSON.parse(buf.toString("utf8")), payload);
    assert.deepStrictEqual(abortedUrls, ["http://t3-eu2:9479/api/runtime-versions"]);
    assert.strictEqual(errorLogs.length, 0);
  });

  test("warm background refresh loop populates cache and stops cleanly", async () => {
    let calls = 0;
    const payload = { nodes: { hq0: { cpuPercent: 12 } }, threads: {} };
    const fetcher = createRuntimeVersionsUpstreamFetcher({
      upstreams: ["http://t3-eu2:9479/api/runtime-versions"],
      cacheTtlMs: 5,
      fetchImpl: async () => {
        calls += 1;
        return { ok: true, status: 200, json: async () => payload };
      },
    });

    fetcher.startBackgroundRefresh(20);
    try {
      await new Promise((r) => setTimeout(r, 35));
      assert.ok(calls >= 1);
      const cached = await fetcher.fetchSnapshot();
      assert.deepStrictEqual(JSON.parse(cached.toString("utf8")), payload);
    } finally {
      fetcher.stopBackgroundRefresh();
    }
    const callsAfterStop = calls;
    await new Promise((r) => setTimeout(r, 40));
    assert.strictEqual(calls, callsAfterStop);
  });

  test("prefers telemetry-bearing upstream over faster empty payload and aborts in-flight fetch on stop", async () => {
    const emptyPayload = { threads: {} };
    const goodPayload = { nodes: { hq0: { cpuPercent: 18 } }, threads: { t1: { node: "hq0" } } };
    const fetcher = createRuntimeVersionsUpstreamFetcher({
      upstreams: [
        "http://t3-eu2:9479/api/runtime-versions",
        "http://t3-eu3:9479/api/runtime-versions",
      ],
      cacheTtlMs: 1,
      staleWhileRevalidateMs: 60_000,
      fetchTimeoutMs: 5_000,
      fetchImpl: async (url) => {
        if (url.includes("t3-eu2")) {
          return { ok: true, status: 200, json: async () => emptyPayload };
        }
        await new Promise((r) => setTimeout(r, 25));
        return { ok: true, status: 200, json: async () => goodPayload };
      },
    });
    const buf = await fetcher.fetchSnapshot();
    assert.deepStrictEqual(JSON.parse(buf.toString("utf8")), goodPayload);

    // stopBackgroundRefresh() must abort an in-flight upstream fetch immediately.
    let aborted = false;
    const abortFetcher = createRuntimeVersionsUpstreamFetcher({
      upstreams: ["http://t3-eu2:9479/api/runtime-versions"],
      fetchTimeoutMs: 10_000,
      fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          aborted = true;
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      }),
    });
    abortFetcher.startBackgroundRefresh(5_000);
    await new Promise((r) => setTimeout(r, 15));
    abortFetcher.stopBackgroundRefresh();
    assert.strictEqual(aborted, true, "stopBackgroundRefresh must abort in-flight upstream request");
  });

  test("mo-kaj2gq R3: stopBackgroundRefresh settles multi-upstream fetchSnapshot with null and empty upstream respects staleUntil", async () => {
    // 1. Two upstreams hanging: stopBackgroundRefresh() must abort both AND resolve fetchSnapshot() with null.
    const abortedUrls = [];
    const multiFetcher = createRuntimeVersionsUpstreamFetcher({
      upstreams: [
        "http://t3-eu2:9479/api/runtime-versions",
        "http://t3-eu3:9479/api/runtime-versions",
      ],
      fetchTimeoutMs: 10_000,
      fetchImpl: async (url, init) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          abortedUrls.push(url);
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      }),
    });
    const pending = multiFetcher.fetchSnapshot();
    await new Promise((r) => setTimeout(r, 15));
    multiFetcher.stopBackgroundRefresh();
    const settled = await Promise.race([
      pending,
      new Promise((r) => setTimeout(() => r("HUNG"), 500)),
    ]);
    assert.strictEqual(settled, null, "Two-upstream race must settle to null on stopBackgroundRefresh");
    assert.strictEqual(abortedUrls.length, 2, "Both upstream requests must be aborted");

    // 2. Empty upstream keeps telemetry within staleUntil, then expires after staleUntil.
    let clock = 1_000_000;
    let returnEmpty = false;
    const goodPayload = { nodes: { hq0: { cpuPercent: 18 } }, threads: { t1: { node: "hq0" } } };
    const emptyPayload = { threads: {} };
    const staleFetcher = createRuntimeVersionsUpstreamFetcher({
      upstreams: ["http://t3-eu2:9479/api/runtime-versions"],
      cacheTtlMs: 1_000,
      staleWhileRevalidateMs: 180_000,
      now: () => clock,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => (returnEmpty ? emptyPayload : goodPayload),
      }),
    });
    const first = await staleFetcher.fetchSnapshot();
    assert.deepStrictEqual(JSON.parse(first.toString("utf8")), goodPayload);

    returnEmpty = true;
    // Within staleUntil (60s elapsed): empty upstream must not overwrite good telemetry.
    clock += 60_000;
    const withinStale = await staleFetcher.refreshFromUpstreams();
    assert.deepStrictEqual(JSON.parse(withinStale.toString("utf8")), goodPayload);

    // Past staleUntil (>180s elapsed): must expire old telemetry and store the empty payload.
    clock += 200_000;
    const afterStale = await staleFetcher.fetchSnapshot();
    assert.deepStrictEqual(JSON.parse(afterStale.toString("utf8")), emptyPayload);
  });
});

describe("runtime-limits-proxy (mo-a7rhhb / mo-3lortc)", () => {
  test("derives runtime-limits URL and validates threadId / payload strictly", () => {
    assert.strictEqual(
      deriveRuntimeLimitsUrl({
        runtimeVersionsUrl: "https://t3-infinity.dynacom.dev/@t3code/desktop-frontend-runtime-versions",
      }),
      "https://t3-infinity.dynacom.dev/@t3code/desktop-frontend-runtime-limits",
    );

    assert.strictEqual(validateRuntimeLimitsThreadId("mcp:launch:abc-123"), "mcp:launch:abc-123");
    assert.strictEqual(validateRuntimeLimitsThreadId("../secret"), null);
    assert.strictEqual(validateRuntimeLimitsThreadId("a/b"), null);
    assert.strictEqual(validateRuntimeLimitsThreadId("a\\b"), null);
    assert.strictEqual(validateRuntimeLimitsThreadId("has space"), null);
    assert.strictEqual(
      extractRuntimeLimitsThreadId(`${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3Aabc`),
      "mcp:launch:abc",
    );
    assert.strictEqual(
      extractRuntimeLimitsThreadId(`${RUNTIME_LIMITS_PROXY_ENDPOINT}/mcp%3Alaunch%3Axyz`),
      "mcp:launch:xyz",
    );
    assert.strictEqual(
      extractRuntimeLimitsThreadId(`${RUNTIME_LIMITS_PROXY_ENDPOINT}/..%2Fadmin`),
      null,
    );
    assert.strictEqual(
      buildBrokerResourcesUrl("http://broker.t3.svc:8080/", "mcp:launch:abc"),
      "http://broker.t3.svc:8080/v1/pods/by-thread/mcp%3Alaunch%3Aabc/resources",
    );

    assert.strictEqual(validateRuntimeLimitsPayload({ cpuMilli: 2000 }).ok, true);
    assert.strictEqual(validateRuntimeLimitsPayload({ memoryBytes: 4 * 1024 ** 3 }).ok, true);
    assert.strictEqual(validateRuntimeLimitsPayload({}).ok, false);
    assert.strictEqual(validateRuntimeLimitsPayload({ cpuMilli: 50 }).ok, false);
    assert.strictEqual(validateRuntimeLimitsPayload({ cpuMilli: 1.5 }).ok, false);
    assert.strictEqual(validateRuntimeLimitsPayload({ memoryBytes: 1024 }).ok, false);
  });

  test("proxies GET and PATCH with CSRF/same-origin protection, X-T3-Infinity-Client, optional write token, and broker error mapping", async () => {
    const calls = [];
    let refreshed = 0;
    const brokerGetPayload = {
      memoryLimitBytes: 4 * 1024 ** 3,
      memoryHighBytes: 3 * 1024 ** 3,
      cpuLimitMilli: 2000,
      qos: "Burstable",
      node: "hq0",
      pod: "agent-run-123",
      bounds: {
        minMemoryBytes: 512 * 1024 ** 2,
        maxMemoryBytes: 32 * 1024 ** 3,
        minCpuMilli: 500,
        maxCpuMilli: 8000,
        cpuStepMilli: 500,
      },
    };
    const brokerPatchPayload = {
      ok: true,
      pod: "agent-run-123",
      uid: "uid-1",
      node: "hq0",
      thread: "mcp:launch:t1",
      qos: "Burstable",
      previous: { memoryLimitBytes: 4 * 1024 ** 3, cpuLimitMilli: 2000 },
      applied: { memoryLimitBytes: 4 * 1024 ** 3, memoryHighBytes: 3 * 1024 ** 3, cpuLimitMilli: 2500 },
      bounds: brokerGetPayload.bounds,
    };

    const handler = createRuntimeLimitsProxyHandler({
      brokerUrl: "http://agent-resource-broker.t3-cluster.svc.cluster.local:8080",
      brokerToken: "broker-sa-token",
      authToken: "proxy-client-token",
      writeAuthToken: "owner-limits-token",
      onSuccess: () => { refreshed += 1; },
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        if (init.method === "GET") {
          return { ok: true, status: 200, json: async () => brokerGetPayload };
        }
        const body = JSON.parse(init.body);
        if (body.cpuMilli === 500) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: "limit_below_usage",
              code: "limit_below_usage",
              currentUsageMilli: 900,
              secretInternalField: "must-not-leak",
              stackTrace: "Error: boom",
            }),
          };
        }
        return { ok: true, status: 200, json: async () => brokerPatchPayload };
      },
    });

    const makePatchReq = (url, headers, bodyObj) => {
      const payload = Buffer.from(JSON.stringify(bodyObj), "utf8");
      const handlers = {};
      return {
        method: "PATCH",
        url,
        headers: {
          "content-type": "application/json",
          "x-t3-infinity-client": "desktop",
          ...headers,
        },
        on(ev, fn) {
          handlers[ev] = fn;
          if (ev === "end") {
            queueMicrotask(() => {
              handlers.data?.(payload);
              handlers.end?.();
            });
          }
        },
        resume() {},
      };
    };

    // OPTIONS preflight allows GET, PATCH and X-T3-Infinity-Client, never "*"
    const optRes = makeRes();
    await handler(makeReq("OPTIONS", RUNTIME_LIMITS_PROXY_ENDPOINT, { origin: "t3code://app" }), optRes);
    assert.strictEqual(optRes.status, 204);
    assert.strictEqual(optRes.headers["access-control-allow-methods"], "GET, PATCH, OPTIONS");
    assert.match(optRes.headers["access-control-allow-headers"], /X-T3-Infinity-Client/);
    assert.notStrictEqual(optRes.headers["access-control-allow-origin"], "*");

    // Rejects disallowed origin
    const badOriginRes = makeRes();
    await handler(makeReq("GET", `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=t1`, {
      origin: "https://evil.example",
      host: "t3-infinity.internal:5173",
    }), badOriginRes);
    assert.strictEqual(badOriginRes.status, 403);

    // Accepts same-origin matching Host header
    const sameOriginRes = makeRes();
    await handler(makeReq("GET", `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3At1`, {
      origin: "http://t3-infinity.internal:5173",
      host: "t3-infinity.internal:5173",
      "x-t3-infinity-client": "desktop",
    }), sameOriginRes);
    assert.strictEqual(sameOriginRes.status, 200);
    assert.strictEqual(sameOriginRes.headers["access-control-allow-origin"], "http://t3-infinity.internal:5173");
    assert.strictEqual(JSON.parse(sameOriginRes.body).writable, true);

    // Rejects Sec-Fetch-Site: cross-site on PATCH
    const crossSiteRes = makeRes();
    await handler(
      makePatchReq(
        `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3At1`,
        {
          origin: "t3code://app",
          authorization: "Bearer owner-limits-token",
          "sec-fetch-site": "cross-site",
        },
        { cpuMilli: 2500 },
      ),
      crossSiteRes,
    );
    assert.strictEqual(crossSiteRes.status, 403);
    assert.strictEqual(JSON.parse(crossSiteRes.body).error, "forbidden_cross_site");

    // Rejects missing/invalid X-T3-Infinity-Client header on PATCH
    const missingClientRes = makeRes();
    await handler(
      makePatchReq(
        `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3At1`,
        {
          origin: "t3code://app",
          authorization: "Bearer owner-limits-token",
          "x-t3-infinity-client": "",
        },
        { cpuMilli: 2500 },
      ),
      missingClientRes,
    );
    assert.strictEqual(missingClientRes.status, 403);
    assert.strictEqual(JSON.parse(missingClientRes.body).error, "forbidden_client");

    // Rejects non-JSON Content-Type on PATCH with 415
    const badCtRes = makeRes();
    await handler(
      makePatchReq(
        `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3At1`,
        {
          origin: "t3code://app",
          authorization: "Bearer owner-limits-token",
          "content-type": "text/plain",
        },
        { cpuMilli: 2500 },
      ),
      badCtRes,
    );
    assert.strictEqual(badCtRes.status, 415);

    // Rejects invalid threadId traversal including "." and ".."
    const badThreadRes = makeRes();
    await handler(
      makeReq("GET", `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=..%2Fsecret`, {
        origin: "t3code://app",
        authorization: "Bearer proxy-client-token",
      }),
      badThreadRes,
    );
    assert.strictEqual(badThreadRes.status, 400);

    for (const badId of [".", ".."]) {
      const dotRes = makeRes();
      await handler(
        makeReq("GET", `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=${encodeURIComponent(badId)}`, {
          origin: "t3code://app",
          authorization: "Bearer proxy-client-token",
        }),
        dotRes,
      );
      assert.strictEqual(dotRes.status, 400, `expected 400 for threadId=${badId}`);
    }

    // Read-only telemetry token MUST be rejected on PATCH
    const readTokPatchRes = makeRes();
    await handler(
      makePatchReq(
        `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3At1`,
        { origin: "t3code://app", authorization: "Bearer proxy-client-token" },
        { cpuMilli: 2500 },
      ),
      readTokPatchRes,
    );
    assert.strictEqual(readTokPatchRes.status, 403);
    assert.strictEqual(JSON.parse(readTokPatchRes.body).error, "forbidden");
    assert.strictEqual(calls.length, 1, "PATCH with read-only telemetry token must not reach broker");

    // Forged proxy headers (tailscale-user-login / cf-access-authenticated-user-email) NEVER bypass auth
    const forgedHeaderRes = makeRes();
    await handler(
      makePatchReq(
        `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3At1`,
        {
          origin: "t3code://app",
          "tailscale-user-login": "thomas@example.com",
          "cf-access-authenticated-user-email": "thomas@example.com",
        },
        { cpuMilli: 2500, actor: "fake-user" },
      ),
      forgedHeaderRes,
    );
    assert.strictEqual(forgedHeaderRes.status, 401);

    // Authorized GET with read-only telemetry token proxies to broker and marks writable: true
    const getRes = makeRes();
    await handler(
      makeReq("GET", `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3At1`, {
        origin: "t3code://app",
        authorization: "Bearer proxy-client-token",
      }),
      getRes,
    );
    assert.strictEqual(getRes.status, 200);
    assert.deepStrictEqual(JSON.parse(getRes.body), { ...brokerGetPayload, writable: true });
    assert.strictEqual(
      calls[1].url,
      "http://agent-resource-broker.t3-cluster.svc.cluster.local:8080/v1/pods/by-thread/mcp%3Alaunch%3At1/resources",
    );
    assert.strictEqual(calls[1].init.headers.Authorization, "Bearer broker-sa-token");

    // 409 limit_below_usage maps cleanly and strips non-whitelisted broker fields
    const conflictRes = makeRes();
    await handler(
      makePatchReq(
        `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3At1`,
        { origin: "t3code://app", authorization: "Bearer owner-limits-token" },
        { cpuMilli: 500, actor: "spoofed-actor" },
      ),
      conflictRes,
    );
    assert.strictEqual(conflictRes.status, 409);
    const conflictBody = JSON.parse(conflictRes.body);
    assert.strictEqual(conflictBody.error, "limit_below_usage");
    assert.strictEqual(conflictBody.code, "limit_below_usage");
    assert.strictEqual(conflictBody.currentUsageMilli, 900);
    assert.strictEqual("secretInternalField" in conflictBody, false);
    assert.strictEqual("stackTrace" in conflictBody, false);
    assert.match(conflictBody.message, /below current usage/i);
    assert.strictEqual(JSON.parse(calls[2].init.body).actor, "t3-infinity-owner");
    assert.strictEqual(refreshed, 0);

    // Successful PATCH with dedicated owner token forwards, overwrites actor, and triggers onSuccess
    const patchRes = makeRes();
    await handler(
      makePatchReq(
        `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3At1`,
        { origin: "t3code://app", authorization: "Bearer owner-limits-token" },
        { cpuMilli: 2500, reason: "manual step", actor: "attacker@evil.example" },
      ),
      patchRes,
    );
    assert.strictEqual(patchRes.status, 200);
    assert.deepStrictEqual(JSON.parse(patchRes.body), brokerPatchPayload);
    assert.strictEqual(JSON.parse(calls[3].init.body).actor, "t3-infinity-owner");
    assert.strictEqual(refreshed, 1);

    // When writeAuthToken is unset, Tailscale-boundary + CSRF + X-T3-Infinity-Client authorizes PATCH
    // and ALWAYS sets actor: "t3-infinity-owner", still rejecting read-only telemetry token.
    const tailscaleCalls = [];
    const tailscaleHandler = createRuntimeLimitsProxyHandler({
      brokerUrl: "http://agent-resource-broker.t3-cluster.svc.cluster.local:8080",
      authToken: "proxy-client-token",
      fetchImpl: async (url, init) => {
        tailscaleCalls.push({ url, init });
        return { ok: true, status: 200, json: async () => brokerPatchPayload };
      },
    });
    const deniedReadTokRes = makeRes();
    await tailscaleHandler(
      makePatchReq(
        `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=t1`,
        { origin: "t3code://app", authorization: "Bearer proxy-client-token" },
        { cpuMilli: 2000 },
      ),
      deniedReadTokRes,
    );
    assert.strictEqual(deniedReadTokRes.status, 403);

    const allowedTailscaleRes = makeRes();
    await tailscaleHandler(
      makePatchReq(
        `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=t1`,
        {
          origin: "http://100.64.0.10:5173",
          host: "100.64.0.10:5173",
          "x-t3-infinity-client": "android",
        },
        { cpuMilli: 2000, actor: "spoofed@evil.example" },
      ),
      allowedTailscaleRes,
    );
    assert.strictEqual(allowedTailscaleRes.status, 200);
    assert.strictEqual(JSON.parse(tailscaleCalls[0].init.body).actor, "t3-infinity-owner");

    // Rejects foreign *.dynacom.dev and localhost origins when not same-host or explicitly configured
    for (const badOrigin of ["https://other.dynacom.dev", "http://localhost:9999", "https://artifacts.dynacom.dev"]) {
      const foreignOriginRes = makeRes();
      await handler(
        makePatchReq(
          `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3At1`,
          {
            origin: badOrigin,
            host: "t3-infinity.internal:5173",
            authorization: "Bearer owner-limits-token",
          },
          { cpuMilli: 2500 },
        ),
        foreignOriginRes,
      );
      assert.strictEqual(foreignOriginRes.status, 403, `expected 403 for foreign origin ${badOrigin}`);
      assert.strictEqual(JSON.parse(foreignOriginRes.body).error, "forbidden_origin");
    }

    // Accepts explicitly configured T3_INFINITY_ALLOWED_ORIGINS on PATCH
    const explicitOriginCalls = [];
    const explicitOriginHandler = createRuntimeLimitsProxyHandler({
      brokerUrl: "http://agent-resource-broker.t3-cluster.svc.cluster.local:8080",
      writeAuthToken: "owner-limits-token",
      allowedOrigins: ["https://allowed.dynacom.dev"],
      fetchImpl: async (url, init) => {
        explicitOriginCalls.push({ url, init });
        return { ok: true, status: 200, json: async () => brokerPatchPayload };
      },
    });
    const explicitOriginRes = makeRes();
    await explicitOriginHandler(
      makePatchReq(
        `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3At1`,
        {
          origin: "https://allowed.dynacom.dev",
          host: "t3-infinity.internal:5173",
          authorization: "Bearer owner-limits-token",
        },
        { cpuMilli: 2500 },
      ),
      explicitOriginRes,
    );
    assert.strictEqual(explicitOriginRes.status, 200);
    assert.strictEqual(explicitOriginRes.headers["access-control-allow-origin"], "https://allowed.dynacom.dev");
    assert.strictEqual(explicitOriginCalls.length, 1);

    // Unconfigured brokerUrl fails closed with 503 broker_unconfigured and writable: false
    const uncfgHandler = createRuntimeLimitsProxyHandler({
      brokerUrl: "",
      authToken: "proxy-client-token",
    });
    const uncfgRes = makeRes();
    await uncfgHandler(
      makeReq("GET", `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=t1`, {
        origin: "t3code://app",
        authorization: "Bearer proxy-client-token",
      }),
      uncfgRes,
    );
    assert.strictEqual(uncfgRes.status, 503);
    assert.strictEqual(JSON.parse(uncfgRes.body).error, "broker_unconfigured");
    assert.strictEqual(JSON.parse(uncfgRes.body).writable, false);
  });

  test("returns 502 bad_gateway when upstream broker returns 2xx non-object body for GET and PATCH", async () => {
    const cases = [
      {
        label: "200 text/html",
        makeResponse: () => ({
          ok: true,
          status: 200,
          headers: { get: (k) => (k.toLowerCase() === "content-type" ? "text/html" : null) },
          json: async () => {
            throw new SyntaxError("Unexpected token '<'");
          },
        }),
      },
      {
        label: "200 empty body",
        makeResponse: () => ({
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => {
            throw new SyntaxError("Unexpected end of JSON input");
          },
        }),
      },
      {
        label: "200 null",
        makeResponse: () => ({
          ok: true,
          status: 200,
          headers: { get: (k) => (k.toLowerCase() === "content-type" ? "application/json" : null) },
          json: async () => null,
        }),
      },
      {
        label: "200 array",
        makeResponse: () => ({
          ok: true,
          status: 200,
          headers: { get: (k) => (k.toLowerCase() === "content-type" ? "application/json" : null) },
          json: async () => [],
        }),
      },
    ];

    const makePatchReq = (url, headers, bodyObj) => {
      const payload = Buffer.from(JSON.stringify(bodyObj), "utf8");
      const handlers = {};
      return {
        method: "PATCH",
        url,
        headers: {
          "content-type": "application/json",
          "x-t3-infinity-client": "desktop",
          ...headers,
        },
        on(ev, fn) {
          handlers[ev] = fn;
          if (ev === "end") {
            queueMicrotask(() => {
              handlers.data?.(payload);
              handlers.end?.();
            });
          }
        },
        resume() {},
      };
    };

    for (const testCase of cases) {
      let refreshed = 0;
      const handler = createRuntimeLimitsProxyHandler({
        brokerUrl: "http://agent-resource-broker.t3-cluster.svc.cluster.local:8080",
        brokerToken: "broker-sa-token",
        authToken: "proxy-client-token",
        writeAuthToken: "owner-limits-token",
        onSuccess: () => { refreshed += 1; },
        fetchImpl: async () => testCase.makeResponse(),
      });

      const getRes = makeRes();
      await handler(
        makeReq("GET", `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3At1`, {
          origin: "t3code://app",
          authorization: "Bearer proxy-client-token",
        }),
        getRes,
      );
      assert.strictEqual(getRes.status, 502, `GET ${testCase.label} must return 502`);
      assert.deepStrictEqual(JSON.parse(getRes.body), {
        ok: false,
        error: "bad_gateway",
        message: "Resource broker returned an invalid response.",
      });

      const patchRes = makeRes();
      await handler(
        makePatchReq(
          `${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3At1`,
          { origin: "t3code://app", authorization: "Bearer owner-limits-token" },
          { cpuMilli: 2500 },
        ),
        patchRes,
      );
      assert.strictEqual(patchRes.status, 502, `PATCH ${testCase.label} must return 502`);
      assert.deepStrictEqual(JSON.parse(patchRes.body), {
        ok: false,
        error: "bad_gateway",
        message: "Resource broker returned an invalid response.",
      });
      assert.strictEqual(refreshed, 0, `PATCH ${testCase.label} must not trigger onSuccess`);
    }
  });
});
