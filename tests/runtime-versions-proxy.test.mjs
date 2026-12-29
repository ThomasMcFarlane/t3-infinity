import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  RUNTIME_VERSIONS_PROXY_ENDPOINT,
  createRuntimeVersionsProxyHandler,
  createRuntimeVersionsUpstreamFetcher,
  deriveRuntimeVersionsUrl,
  parseUpstreamUrls,
  resolveRuntimeVersionsCorsOrigin,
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
});
