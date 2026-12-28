import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, verify } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { connect as connectNet, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createPerfCapture } from "../src/perf-capture.mjs";

import {
  challengeHeader,
  keyHeader,
  keyType,
  maxAssetBytes,
  proof,
  proofHeader,
  watchPath,
} from "../src/protocol.mjs";

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

function perfReport(overrides = {}) {
  return {
    schemaVersion: 1,
    capturedAt: new Date(0).toISOString(),
    trigger: "manual",
    durationMs: 5000,
    buildVersion: "0.1.19",
    viewport: { cssWidth: 100, cssHeight: 80, physicalWidth: 200, physicalHeight: 160, devicePixelRatio: 2 },
    environment: { userAgent: "test", platform: "test" },
    longAnimationFrames: [], longTasks: [], profiler: null,
    raf: { callbackCount: 1, elapsedMs: 5000, averageFrameMs: 16, maxFrameMs: 16 },
    animations: [], backdropFilterCount: 0, willChangeCount: 0, domNodeCount: 1, iframeCount: 0,
    observers: { mutationCallbacks: 0, resizeCallbacks: 0 },
    ...overrides,
  };
}

async function withServer(extraEnv, run, {
  keyPair = generateKeyPairSync(keyType),
  html = "<!doctype html><html><body>ok</body></html>\n",
  ephemeralPorts = false,
  observeListeners = ephemeralPorts,
} = {}) {
  const workDir = mkdtempSync(join(tmpdir(), "t3-infinity-server-test-"));
  let serverProc;
  try {
    const clientDir = join(workDir, "client");
    mkdirSync(clientDir, { recursive: true });
    writeFileSync(join(clientDir, "index.html"), html);
    const digest = createHash("sha256").update(html).digest("hex");
    const manifest = JSON.stringify([["index.html", Buffer.byteLength(html), digest]]);
    writeFileSync(join(workDir, "assets.json"), manifest);

    const { privateKey, publicKey } = keyPair;
    const keyFile = join(workDir, "signing-key.b64");
    writeFileSync(
      keyFile,
      privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    );

    const requestedPort = ephemeralPorts ? 0 : await freePort();
    const frontendHost = ephemeralPorts ? "desktop.example.org" : `127.0.0.1:${requestedPort}`;

    const overrides = extraEnv(workDir, frontendHost);
    const env = {
      ...process.env,
      T3_INFINITY_PERF_REPORT_URL: undefined,
      PERF_REPORT_TOKEN: "test-perf-token-0123456789",
      PERF_REPORT_ORIGIN: "https://perf.example.test",
      ASSET_DIR: workDir,
      DRAIN_GRACE_MS: "0",
      FRONTEND_HOST: frontendHost,
      FRONTEND_PORT: String(requestedPort),
      METRICS_PORT: ephemeralPorts ? "0" : String(await freePort()),
      SIGNING_KEY_FILE: keyFile,
      T3_INFINITY_CONFIG_FILE: join(workDir, "nonexistent-config.json"),
      ...overrides,
    };
    delete env.T3_INFINITY_DEFAULT_WIDGETS;
    if (Object.hasOwn(overrides, "T3_INFINITY_DEFAULT_WIDGETS")) {
      env.T3_INFINITY_DEFAULT_WIDGETS = overrides.T3_INFINITY_DEFAULT_WIDGETS;
    }

    let stderr = "";
    const entry = observeListeners ? "tests/server-listeners.mjs" : "src/server.mjs";
    serverProc = spawn(process.execPath, [join(rootDir, entry)], {
      env,
      stdio: observeListeners ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"],
    });

    const { frontendPort, metricsPort } = await new Promise((resolveReady, rejectReady) => {
      let stdout = "";
      const timer = setTimeout(() => {
        rejectReady(new Error(`Server startup timeout. stderr=${stderr}`));
      }, 10_000);
      serverProc.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
        if (!observeListeners && stdout.includes("T3 Desktop frontend fingerprint:")) {
          clearTimeout(timer);
          resolveReady({ frontendPort: requestedPort, metricsPort: Number(env.METRICS_PORT) });
        }
      });
      if (observeListeners) {
        serverProc.once("message", (ports) => {
          clearTimeout(timer);
          resolveReady(ports);
        });
      }
      serverProc.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });
      serverProc.once("exit", (code) => {
        clearTimeout(timer);
        rejectReady(new Error(`Server exited early (${code}): ${stderr}`));
      });
    });

    await run({
      baseUrl: `http://127.0.0.1:${frontendPort}`,
      metricsUrl: `http://127.0.0.1:${metricsPort}`,
      frontendHost,
      frontendPort,
      metricsPort,
      serverProc,
      publicKey,
      manifest,
      env: { ...env, FRONTEND_PORT: String(frontendPort), METRICS_PORT: String(metricsPort) },
      workDir,
      getStderr: () => stderr,
    });
  } finally {
    if (serverProc && serverProc.exitCode === null && serverProc.signalCode === null) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => serverProc.once("exit", r));
    }
    rmSync(workDir, { recursive: true, force: true });
  }
}

test("GET /t3-infinity-version.json returns a manifest build version and stable instance", async () => {
  await withServer(() => ({}), async ({ baseUrl, manifest, publicKey }) => {
    const challenge = "aabbccddeeff00112233445566778899";
    const res = await fetch(`${baseUrl}/t3-infinity-version.json`, {
      headers: { [challengeHeader]: challenge },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(res.headers.get("cache-control"), "no-store");

    const bodyText = await res.text();
    const parsed = JSON.parse(bodyText);
    const instance = res.headers.get(challengeHeader);
    const publicKeyDer = publicKey.export({ format: "der", type: "spki" }).toString("base64url");
    assert.equal(instance, createHash("sha256").update(publicKeyDer).digest("hex"));
    assert.equal(parsed.version, createHash("sha256").update(manifest).digest("hex"));
    assert.notEqual(parsed.version, instance);
    assert.match(parsed.version, /^[a-f0-9]{64}$/);

    const sig = Buffer.from(res.headers.get(proofHeader), "base64url");
    const bodyDigest = createHash("sha256").update(bodyText, "utf8").digest("hex");
    assert.equal(
      verify(
        null,
        proof(challenge, instance, "/t3-infinity-version.json", 200, "application/json; charset=utf-8", bodyDigest),
        publicKey,
        sig,
      ),
      true,
    );
  });
});

test("perf report endpoint validates, rate limits, bounds and returns its ring buffer", async () => {
  await withServer(() => ({ PERF_REPORT_RATE_LIMIT_MS: "0" }), async ({ metricsUrl }) => {
    const post = (body) => fetch(`${metricsUrl}/t3-infinity-perf-report`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer test-perf-token-0123456789", origin: "https://perf.example.test" }, body: typeof body === "string" ? body : JSON.stringify(body),
    });
    let response = await post(perfReport());
    assert.equal(response.status, 202);
    response = await post({ ...perfReport(), message: "must be rejected" });
    assert.equal(response.status, 400);
    response = await post("x".repeat(300_000));
    assert.equal(response.status, 413);
    for (let i = 0; i < 21; i += 1) {
      response = await post(perfReport({ buildVersion: `0.1.${i}` }));
      assert.equal(response.status, 202);
    }
    const reports = await fetch(`${metricsUrl}/t3-infinity-perf-reports`, { headers: { authorization: "Bearer test-perf-token-0123456789", origin: "https://perf.example.test" } });
    assert.equal(reports.status, 200);
    const body = await reports.json();
    assert.equal(body.reports.length, 20);
    assert.equal(body.reports[0].report.buildVersion, "0.1.20");
  });
});

test("perf report endpoint applies the default per-client rate limit", async () => {
  await withServer(() => ({}), async ({ baseUrl, metricsUrl }) => {
    const post = () => fetch(`${metricsUrl}/t3-infinity-perf-report`, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer test-perf-token-0123456789", origin: "https://perf.example.test" }, body: JSON.stringify(perfReport()),
    });
    assert.equal((await post()).status, 202);
    assert.equal((await post()).status, 429);
  });
});

test("mo-f3z4ur: signed watches and assets keep the same identity across builds", async () => {
  const keyPair = generateKeyPairSync(keyType);
  const encodedKey = keyPair.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  const instance = createHash("sha256").update(encodedKey).digest("hex");

  for (const version of ["build-a", "build-b"]) {
    const html = `<html><head><meta name="t3-infinity-build-version" content="${version}"></head></html>`;
    await withServer(() => ({}), async ({ baseUrl, env, serverProc }) => {
      const challenge = randomBytes(16).toString("hex");
      const watch = await fetch(baseUrl + watchPath, { headers: { [challengeHeader]: challenge } });
      assert.equal(watch.status, 200);
      assert.equal(watch.headers.get(challengeHeader), instance);
      assert.equal(watch.headers.get(keyHeader), encodedKey);
      assert.ok(verify(null, proof(challenge, instance), keyPair.publicKey,
        Buffer.from(watch.headers.get(proofHeader), "base64url")));
      const reader = watch.body.getReader();
      assert.equal((await reader.read()).done, false);

      async function signedAsset(path, status) {
        const nonce = randomBytes(16).toString("hex");
        const res = await fetch(baseUrl + path, { headers: { [challengeHeader]: nonce } });
        assert.equal(res.status, status);
        assert.equal(res.headers.get(challengeHeader), instance);
        const body = await res.text();
        const digest = createHash("sha256").update(body).digest("hex");
        const payload = proof(nonce, instance, path, status, res.headers.get("content-type") ?? "", digest);
        assert.ok(verify(null, payload, keyPair.publicKey, Buffer.from(res.headers.get(proofHeader), "base64url")));
        return body;
      }

      assert.equal(await signedAsset("/", 200), html);
      assert.deepEqual(JSON.parse(await signedAsset("/t3-infinity-version.json", 200)), { version });
      assert.equal(await signedAsset("/assets/removed-after-rollout.js", 404), "");
      const health = await runHealthProbe(["--readiness"], { ...env, POD_IP: "127.0.0.1" });
      assert.equal(health.code, 0, health.stderr);

      const exited = once(serverProc, "exit");
      serverProc.kill("SIGTERM");
      assert.equal((await reader.read()).done, true);
      assert.deepEqual(await exited, [0, null]);
    }, { keyPair, html });
  }
});

test("mo-x41d51: malformed WEB_PORT does not prevent startup or change the embedded version", async () => {
  const version = "deadbeef0123456789abcdef0123456789abcdef0123456789abcdef01234567";
  const html = `<html><head><meta name="t3-infinity-build-version" content="${version}"></head></html>`;
  await withServer(() => ({ WEB_PORT: "invalid" }), async ({ baseUrl }) => {
    const res = await fetch(`${baseUrl}/t3-infinity-version.json`, {
      headers: { [challengeHeader]: "aabbccddeeff00112233445566778899" },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { version });
    assert.notEqual(res.headers.get(challengeHeader), version);
  }, { html });
});

test("GET /t3-infinity-config.json returns signed 200 empty defaultWidgets when unconfigured", async () => {
  await withServer(() => ({}), async ({ baseUrl, publicKey }) => {
    const challenge = "11223344556677889900aabbccddeeff";
    const res = await fetch(`${baseUrl}/t3-infinity-config.json`, {
      headers: { [challengeHeader]: challenge },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(res.headers.get("cache-control"), "no-store");

    const bodyText = await res.text();
    assert.deepEqual(JSON.parse(bodyText), { defaultWidgets: [], rightPanels: [] });

    const instance = res.headers.get(challengeHeader);
    const sig = Buffer.from(res.headers.get(proofHeader), "base64url");
    const bodyDigest = createHash("sha256").update(bodyText, "utf8").digest("hex");
    assert.equal(
      verify(
        null,
        proof(challenge, instance, "/t3-infinity-config.json", 200, "application/json; charset=utf-8", bodyDigest),
        publicKey,
        sig,
      ),
      true,
    );
  });
});

test("signed config exposes only valid collector URLs and honours the environment override", async () => {
  const endpoint = "https://metrics.example.test/t3-infinity-perf-report";
  for (const value of [endpoint, "/relative", "https://user@metrics.example.test/report"]) {
    await withServer(workDir => {
      const file = join(workDir, "config.json");
      writeFileSync(file, JSON.stringify({ perfReportUrl: "https://ignored.example.test/report" }));
      return { T3_INFINITY_CONFIG_FILE: file, T3_INFINITY_PERF_REPORT_URL: value };
    }, async ({ baseUrl }) => {
      const res = await fetch(baseUrl + "/t3-infinity-config.json", {
        headers: { [challengeHeader]: randomBytes(16).toString("hex") },
      });
      assert.equal(res.status, 200);
      assert.ok(res.headers.get(proofHeader));
      assert.deepEqual(await res.json(), {
        defaultWidgets: [], rightPanels: [], ...(value === endpoint ? { perfReportUrl: endpoint } : {}),
      });
    });
  }
});

test("GET /t3-infinity-config.json loads T3_INFINITY_CONFIG_FILE, merges T3_INFINITY_DEFAULT_WIDGETS, and blocks unsafe URLs", async () => {
  await withServer(
    (workDir) => {
      const cfgPath = join(workDir, "config.json");
      writeFileSync(
        cfgPath,
        JSON.stringify({
          defaultWidgets: [
            {
              widgetId: "board-dock",
              kind: "url",
              title: "File Board",
              url: "https://widgets.example.com/dock?scope={scope}&project={project}",
              attentionFeed: "https://widgets.example.com/feed",
              defaultCollapsed: false,
              scopes: ["inbox", "project", "thread"],
            },
            {
              widgetId: "file-only",
              kind: "url",
              title: "Status",
              url: "https://status.example.com/bar",
              scopes: ["project"],
            },
            {
              widgetId: "xss-url",
              kind: "url",
              title: "Bad JS",
              url: "javascript:alert(1)",
            },
            {
              widgetId: "data-url",
              kind: "url",
              title: "Bad Data",
              url: "data:text/html,<script>alert(1)</script>",
            },
            {
              widgetId: "bad-feed",
              kind: "url",
              title: "Bad Feed",
              url: "https://ok.example.com/dock",
              attentionFeed: "javascript:alert(2)",
            },
          ],
        }),
      );
      return {
        T3_INFINITY_CONFIG_FILE: cfgPath,
        T3_INFINITY_DEFAULT_WIDGETS: JSON.stringify([
          {
            widgetId: "board-dock",
            kind: "url",
            title: "Env Board Override",
            url: "https://widgets.example.com/dock-v2?scope={scope}&thread={threadId}",
            attentionFeed: "https://widgets.example.com/feed-v2",
            defaultCollapsed: true,
          },
          {
            widgetId: "env-extra",
            kind: "url",
            title: "Env Extra",
            url: "http://127.0.0.1:4100/panel",
          },
        ]),
      };
    },
    async ({ baseUrl }) => {
      const res = await fetch(`${baseUrl}/t3-infinity-config.json`, {
        headers: { [challengeHeader]: "aabbccddeeff00112233445566778899" },
      });
      assert.equal(res.status, 200);
      const payload = await res.json();
      assert.deepEqual(payload, {
        rightPanels: [],
        defaultWidgets: [
          {
            widgetId: "board-dock",
            kind: "url",
            title: "Env Board Override",
            url: "https://widgets.example.com/dock-v2?scope={scope}&thread={threadId}",
            attentionFeed: "https://widgets.example.com/feed-v2",
            defaultCollapsed: true,
          },
          {
            widgetId: "file-only",
            kind: "url",
            title: "Status",
            url: "https://status.example.com/bar",
            scopes: ["project"],
          },
          {
            widgetId: "env-extra",
            kind: "url",
            title: "Env Extra",
            url: "http://127.0.0.1:4100/panel",
          },
        ],
      });
    },
  );
});

test("GET /t3-infinity-config.json falls back safely and logs warning on malformed config file", async () => {
  await withServer(
    (workDir) => {
      const cfgPath = join(workDir, "broken.json");
      writeFileSync(cfgPath, "{ not valid json");
      return {
        T3_INFINITY_CONFIG_FILE: cfgPath,
        T3_INFINITY_DEFAULT_WIDGETS: JSON.stringify({
          defaultWidgets: [
            { widgetId: "fallback", kind: "url", title: "Fallback", url: "https://fallback.example.com/dock" },
          ],
        }),
      };
    },
    async ({ baseUrl, getStderr }) => {
      const res = await fetch(`${baseUrl}/t3-infinity-config.json`, {
        headers: { [challengeHeader]: "00112233445566778899aabbccddeeff" },
      });
      assert.equal(res.status, 200);
      const payload = await res.json();
      assert.equal(payload.defaultWidgets.length, 1);
      assert.equal(payload.defaultWidgets[0].widgetId, "fallback");
      assert.match(getStderr(), /failed to load config file/i);
    },
  );
});

function runHealthProbe(args, env) {
  return new Promise((resolveProbe) => {
    const proc = spawn(process.execPath, [join(rootDir, "src/health.mjs"), ...args], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    proc.once("exit", (code) => resolveProbe({ code, stderr }));
  });
}

test("mo-cbcx5p: SIGTERM ends watches immediately, refuses late watches, flips /readyz to 503, and drains signed assets", async () => {
  await withServer(
    () => ({ DRAIN_GRACE_MS: "2500", DRAIN_FORCE_CLOSE_MS: "250" }),
    async ({ baseUrl, metricsUrl, frontendHost, frontendPort, metricsPort, serverProc }) => {
      const probeEnv = {
        ...process.env,
        POD_IP: "127.0.0.1",
        FRONTEND_HOST: frontendHost,
        FRONTEND_PORT: String(frontendPort),
        METRICS_PORT: String(metricsPort),
      };

      // Before SIGTERM: both readiness and liveness are healthy.
      assert.equal((await fetch(`${metricsUrl}/readyz`)).status, 200);
      assert.equal((await fetch(`${metricsUrl}/healthz`)).status, 200);
      assert.equal((await runHealthProbe(["--readiness"], probeEnv)).code, 0);
      assert.equal((await runHealthProbe(["--liveness"], probeEnv)).code, 0);

      // Start an SSE watch before SIGTERM so we verify it closes immediately on SIGTERM.
      const watchController = new AbortController();
      const watchRes = await fetch(`${baseUrl}/@t3code/desktop-frontend`, {
        headers: { [challengeHeader]: "11223344556677889900aabbccddeeff" },
        signal: watchController.signal,
      });
      assert.equal(watchRes.status, 200);
      const watchReader = watchRes.body.getReader();
      const firstChunk = await watchReader.read();
      assert.equal(firstChunk.done, false);

      const exitPromise = new Promise((resolveExit) => serverProc.once("exit", resolveExit));
      const sigtermAt = Date.now();
      serverProc.kill("SIGTERM");
      // Duplicate SIGTERM must be ignored rather than terminating immediately.
      serverProc.kill("SIGTERM");

      // Active watch ends promptly on SIGTERM so T3 Desktop reconnects to the surge pod.
      const endChunk = await watchReader.read();
      assert.equal(endChunk.done, true);
      assert.ok(Date.now() - sigtermAt < 1500, "existing watch should close immediately on SIGTERM");

      // Immediately after SIGTERM: /readyz and --readiness fail, late watches return 503 with Connection: close.
      assert.equal((await fetch(`${metricsUrl}/readyz`)).status, 503);
      assert.equal((await fetch(`${metricsUrl}/healthz`)).status, 200);
      const readyDuringDrain = await runHealthProbe(["--readiness"], probeEnv);
      assert.notEqual(readyDuringDrain.code, 0);

      const lateWatch = await fetch(`${baseUrl}/@t3code/desktop-frontend`, {
        headers: { [challengeHeader]: "223344556677889900aabbccddeeff11" },
      });
      assert.equal(lateWatch.status, 503);
      assert.equal(lateWatch.headers.get("connection"), "close");

      // Signed assets and invalid requests continue serving with Connection: close during drain.
      const docDuringDrain = await fetch(`${baseUrl}/`, {
        headers: { [challengeHeader]: "aabbccddeeff00112233445566778899" },
      });
      assert.equal(docDuringDrain.status, 200);
      assert.equal(docDuringDrain.headers.get("connection"), "close");
      assert.match(await docDuringDrain.text(), /<body>ok<\/body>/);

      const badDuringDrain = await fetch(`${baseUrl}/`);
      assert.equal(badDuringDrain.status, 404);
      assert.equal(badDuringDrain.headers.get("connection"), "close");

      // Drain window completes and process exits 0.
      const exitCode = await exitPromise;
      assert.equal(exitCode, 0);
    },
  );
});

async function watchEvent(serverProc, signal, name = "sse_watch_disconnect") {
  const lines = createInterface({ input: serverProc.stdout, signal });
  for await (const line of lines) {
    if (!line.startsWith("{")) continue;
    const record = JSON.parse(line);
    if (record.event === name) return record;
  }
  assert.fail(`Missing ${name} log`);
}

test("mo-wf36ih: paused assets time out while a signed watch survives the request and idle timeouts", async () => {
  await withServer(
    (workDir) => {
      const name = "index.html";
      truncateSync(join(workDir, "client", name), maxAssetBytes);
      writeFileSync(join(workDir, "assets.json"), JSON.stringify([[name, maxAssetBytes, "0".repeat(64)]]));
      return { NODE_OPTIONS: "--import=" + new URL("./watch-timeout-probe.mjs", import.meta.url).href };
    },
    async ({ baseUrl, metricsUrl, serverProc, getStderr }) => {
      const headers = { [challengeHeader]: "11223344556677889900aabbccddeeff" };
      const signal = AbortSignal.timeout(20_000);
      const opened = watchEvent(serverProc, signal, "sse_watch_open");
      const started = performance.now();
      const response = await fetch(`${baseUrl}/@t3code/desktop-frontend`, {
        headers, signal,
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "text/event-stream");
      assert.equal(response.headers.get("cache-control"), "no-store, no-transform");
      assert.equal(response.headers.get("x-accel-buffering"), "no");

      const reader = response.body.getReader();
      const first = await reader.read();
      assert.equal(first.done, false);
      assert.match(new TextDecoder().decode(first.value), /: connected\n\n/);

      const request = get(baseUrl, { headers, agent: false });
      try {
        const [asset] = await once(request, "response", { signal });
        assert.equal(asset.statusCode, 200);
        asset.pause();
        const heartbeat = await reader.read();
        assert.equal(heartbeat.done, false);
        assert.match(new TextDecoder().decode(heartbeat.value), /: ping\n\n/);
        assert.ok(performance.now() - started > 10_000);
        assert.match(getStderr(), /Timed out and released asset descriptor/);
        const closed = once(asset, "close", { signal });
        asset.resume();
        await assert.rejects(closed, { code: "ECONNRESET" });
        assert.equal(asset.complete, false);
      } finally {
        request.destroy();
      }
      const closed = watchEvent(serverProc, signal);
      await reader.cancel();
      const event = await closed;
      assert.equal(event.event, "sse_watch_disconnect");
      assert.equal(event.watchId, (await opened).watchId);
      assert.equal(event.reason, "client_close");
      assert.equal(event.activeWatches, 0);
      const metrics = await (await fetch(metricsUrl + "/metrics")).text();
      assert.match(metrics, /^t3_sidebar_watch_connections 0$/m);
      assert.match(metrics, /^# TYPE t3_sidebar_watch_disconnects_total counter$/m);
      assert.match(metrics, /^t3_sidebar_watch_disconnects_total\{reason="client_close"\} 1$/m);
    },
  );
});

test("watch capacity returns after a client disconnect and SIGTERM records shutdown", async () => {
  await withServer(() => ({}), async ({ baseUrl, serverProc }) => {
    const signal = AbortSignal.timeout(10_000);
    const open = () => fetch(baseUrl + watchPath, {
      headers: { [challengeHeader]: randomBytes(16).toString("hex") }, signal,
    });
    const watches = await Promise.all(Array.from({ length: 64 }, open));
    assert.ok(watches.every((response) => response.status === 200));
    assert.equal((await open()).status, 503);
    const closed = watchEvent(serverProc, signal);
    await watches[0].body.cancel();
    assert.equal((await closed).activeWatches, 63);
    const replacement = await open();
    assert.equal(replacement.status, 200);
    const shutdown = watchEvent(serverProc, signal);
    serverProc.kill("SIGTERM");
    assert.equal((await shutdown).reason, "server_shutdown");
    assert.match(await replacement.text(), /^: connected\n\n/);
  });
});

test("mo-cbcx5p R2: blank DRAIN_GRACE_MS keeps default drain and stalled socket exits via SIGINT force-close", async () => {
  await withServer(
    () => ({ DRAIN_GRACE_MS: "   " }),
    async ({ baseUrl, serverProc }) => {
      serverProc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(serverProc.exitCode, null, "blank DRAIN_GRACE_MS must not exit immediately");
      const doc = await fetch(`${baseUrl}/`, {
        headers: { [challengeHeader]: "aabbccddeeff00112233445566778899" },
      });
      assert.equal(doc.status, 200);
      assert.equal(doc.headers.get("connection"), "close");
      await doc.text();
      serverProc.kill("SIGKILL");
      await new Promise((r) => serverProc.once("exit", r));
    },
  );

  await withServer(
    () => ({ DRAIN_GRACE_MS: "100", DRAIN_FORCE_CLOSE_MS: "150" }),
    async ({ frontendPort, frontendHost, serverProc }) => {
      // Open a raw socket with an incomplete/stalled request so closeIdleConnections alone would wait.
      const socket = connectNet(frontendPort, "127.0.0.1");
      await new Promise((resolveConnect, rejectConnect) => {
        socket.once("connect", resolveConnect);
        socket.once("error", rejectConnect);
      });
      socket.write(`GET / HTTP/1.1\r\nHost: ${frontendHost}\r\n`);

      const exitPromise = new Promise((resolveExit) => serverProc.once("exit", resolveExit));
      const startedAt = Date.now();
      serverProc.kill("SIGINT");
      const exitCode = await exitPromise;
      socket.destroy();
      assert.equal(exitCode, 0);
      assert.ok(Date.now() - startedAt < 3000, "stalled socket should be force-closed promptly");
    },
  );
});

test("mo-x41d51: WEB_PORT stays closed to web traffic and WEB_HOST does not affect Desktop or metrics", async () => {
  // Keep the legacy port occupied throughout startup. A web bind would fail.
  await using guard = createNetServer();
  guard.listen(0, "127.0.0.1");
  await once(guard, "listening");
  await withServer(
    () => ({ WEB_PORT: String(guard.address().port), WEB_HOST: "retired.example.org" }),
    async ({ frontendPort, metricsUrl, env }) => {
      // The readiness probe verifies the signed SSE watch and document together.
      const probe = await runHealthProbe(["--readiness"], { ...env, POD_IP: "127.0.0.1" });
      assert.equal(probe.code, 0, probe.stderr);

      for (const path of ["/", watchPath, "/t3-infinity-config.json", "/t3-infinity-version.json"]) {
        const req = get({ host: "127.0.0.1", port: frontendPort, path, headers: { Host: env.FRONTEND_HOST } });
        const [res] = await once(req, "response");
        res.resume();
        assert.equal(res.statusCode, 404, path);
      }
      for (const path of ["/healthz", "/readyz"]) {
        const res = await fetch(metricsUrl + path);
        assert.equal(res.status, 200);
        assert.equal(await res.text(), "ok\n");
      }
      const metrics = await fetch(metricsUrl + "/metrics");
      assert.equal(metrics.status, 200);
      const text = await metrics.text();
      assert.match(text, /^t3_sidebar_requests_total\{status="200"\} 2$/m);
      assert.match(text, /^t3_sidebar_watch_connections \d+$/m);
    },
    { ephemeralPorts: true },
  );
});

test("perf report routes require metrics listener auth, exact origin, and JSON", async () => {
  await withServer(() => ({}), async ({ baseUrl, metricsUrl }) => {
    const body = JSON.stringify(perfReport());
    assert.equal((await fetch(`${baseUrl}/t3-infinity-perf-reports`)).status, 404);
    assert.equal((await fetch(`${metricsUrl}/t3-infinity-perf-reports`, { headers: { authorization: "Bearer test-perf-token-0123456789", origin: "https://wrong.example.test" } })).status, 404);
    assert.equal((await fetch(`${metricsUrl}/t3-infinity-perf-report`, { method: "POST", headers: { authorization: "Bearer test-perf-token-0123456789", origin: "https://perf.example.test", "content-type": "text/plain" }, body })).status, 415);
    assert.equal((await fetch(`${metricsUrl}/t3-infinity-perf-report`, { method: "POST", headers: { authorization: "Bearer test-perf-token-0123456789", origin: "https://perf.example.test", "content-type": "application/json" }, body })).status, 202);
  });
});

test("Desktop rejects perf submissions and preflight for a different host", async () => {
  await withServer(() => ({ FRONTEND_HOST: "desktop.example.org" }), async ({ baseUrl }) => {
    const endpoint = baseUrl + "/t3-infinity-perf-report";
    const origin = "https://perf.example.test";
    assert.equal((await fetch(endpoint, {
      method: "OPTIONS", headers: { origin, "access-control-request-method": "POST" },
    })).status, 404);
    assert.equal((await fetch(endpoint, {
      method: "POST", body: JSON.stringify(perfReport()),
      headers: { origin, authorization: "Bearer test-perf-token-0123456789", "content-type": "application/json" },
    })).status, 404);
  });
});

test("perf preflight needs an exact origin and method, writes need a bearer and reads stay private", async () => {
  await withServer(() => ({ PERF_REPORT_RATE_LIMIT_MS: "0" }),
    async ({ baseUrl, metricsUrl }) => {
      const origin = "https://perf.example.test";
      const headers = { origin, authorization: "Bearer test-perf-token-0123456789", "content-type": "application/json" };
      const endpoint = metricsUrl + "/t3-infinity-perf-report";
      const preflight = (method, from = origin) => fetch(endpoint, {
        method: "OPTIONS",
        headers: { origin: from, "access-control-request-method": method,
          "access-control-request-headers": "authorization,content-type" },
      });
      assert.equal((await preflight("POST", "https://wrong.example.test")).status, 404);
      assert.equal((await preflight("DELETE")).status, 405);
      const options = await preflight("POST");
      assert.equal(options.status, 204);
      assert.equal(options.headers.get("access-control-allow-origin"), origin);
      assert.equal(options.headers.get("access-control-allow-methods"), "POST");
      assert.equal(options.headers.get("access-control-allow-headers"), "authorization, content-type");
      const report = perfReport({ capturedAt: 0, environment: {} });
      const post = { method: "POST", body: JSON.stringify(report) };
      assert.equal((await fetch(endpoint, { ...post, headers: { ...headers, origin: "https://wrong.example.test" } })).status, 404);
      assert.equal((await fetch(endpoint, { ...post, headers: { ...headers, "content-type": "text/plain" } })).status, 415);
      assert.equal((await fetch(endpoint, { ...post, headers, body: "x".repeat(300_000) })).status, 413);
      assert.equal((await fetch(endpoint, { ...post, headers: { origin } })).status, 404);
      const accepted = await fetch(endpoint, { ...post, headers });
      assert.equal(accepted.status, 202);
      assert.equal(accepted.headers.get("access-control-allow-origin"), origin);
      const desktop = baseUrl + "/t3-infinity-perf-report";
      assert.equal((await fetch(desktop, { ...post, headers })).status, 404);
      assert.equal((await fetch(desktop, {
        method: "OPTIONS", headers: { origin, "access-control-request-method": "POST" },
      })).status, 404);
      assert.equal((await fetch(baseUrl + "/t3-infinity-perf-reports", { headers })).status, 404);
      // A valid Desktop challenge must not turn the private route into an SPA navigation.
      const navigation = { ...headers, accept: "text/html", [challengeHeader]: randomBytes(16).toString("hex") };
      assert.equal((await fetch(baseUrl + "/t3-infinity-perf-reports", { headers: navigation })).status, 404);
      const read = await fetch(metricsUrl + "/t3-infinity-perf-reports", { headers });
      assert.equal(read.status, 200);
      assert.deepEqual((await read.json()).reports.map(entry => entry.report), [report]);
    });
});

test("perf invalid JSON consumes the metrics write slot before later body size or parsing checks", async () => {
  await withServer(() => ({}), async ({ metricsUrl }) => {
    const headers = { origin: "https://perf.example.test", authorization: "Bearer test-perf-token-0123456789",
      "content-type": "application/json" };
    const endpoint = metricsUrl + "/t3-infinity-perf-report";
    const post = body => fetch(endpoint, { method: "POST", headers, body });
    assert.equal((await post("{")).status, 400);
    assert.equal((await post("{")).status, 429);
    assert.equal((await post("x".repeat(300_000))).status, 429);
    const read = () => fetch(endpoint + "s", { headers });
    assert.deepEqual((await (await read()).json()).reports, []);
    assert.equal((await read()).status, 429);
  });
});

test("packaged Desktop reads signed config with GET and posts the exact report directly to metrics", async () => {
  const origin = "t3code://app";
  await withServer(() => ({ PERF_REPORT_ORIGIN: origin }),
    async ({ baseUrl, metricsUrl, env }) => {
      const endpoint = metricsUrl + "/t3-infinity-perf-report";
      writeFileSync(env.T3_INFINITY_CONFIG_FILE, JSON.stringify({ perfReportUrl: endpoint }));
      const requests = [];
      const observers = new Map();
      let clock = 0, finish;
      const token = "test-perf-token-0123456789";
      const capture = createPerfCapture({
        windowImpl: {
          __T3_INFINITY_PERF_TOKEN: token,
          PerformanceObserver: class {
            constructor(callback) { this.callback = callback; }
            observe({ type }) { observers.set(type, entry => this.callback({ getEntries: () => [entry] })); }
            disconnect() {}
          },
          Profiler: class {
            sampleInterval = 10;
            async stop() {
              return {
                resources: ["private"],
                frames: [{ resourceId: 0, line: 12 }, { resourceId: 0, line: 34, column: 5, name: "private" }],
                stacks: [{ frameId: 0 }, { frameId: 1, parentId: 0 }],
                samples: [{ timestamp: 1, stackId: 1 }, { timestamp: 11, stackId: 1 }, { timestamp: 21, stackId: 0 }],
              };
            }
          },
        },
        documentImpl: { getAnimations: () => [{ playState: "running", animationName: "private",
          effect: { target: { getBoundingClientRect: () => ({ width: 10, height: 20 }) } } }] },
        now: () => clock, setTimeoutImpl(callback) { finish = callback; },
        async fetchImpl(path, init) {
          const url = new URL(path, origin + "/");
          requests.push([init.method, url.href, init.mode, init.credentials, init.redirect]);
          if (url.protocol === "t3code:") {
            // Both packaged Desktop versions reject POST before the HTTP handoff.
            if (init.method !== "GET") return new Response(null, { status: 404 });
            return fetch(baseUrl + url.pathname, {
              ...init, headers: { [challengeHeader]: randomBytes(16).toString("hex") },
            });
          }
          return fetch(url, { ...init, headers: { ...init.headers, origin } });
        },
      });
      const pending = capture.trigger();
      clock = 500;
      observers.get("longtask")({ startTime: 10, duration: 60 });
      observers.get("long-animation-frame")({ startTime: 10, duration: 80, blockingDuration: 30,
        scripts: [{ duration: 60, sourceCharPosition: 123, sourceURL: "private" }] });
      clock = 5000;
      finish();
      const { delivery, ...report } = await pending;
      capture.dispose();
      assert.deepEqual(requests, [
        ["GET", origin + "/t3-infinity-config.json", "same-origin", "omit", "error"],
        ["POST", endpoint, "cors", "omit", "error"],
      ]);
      assert.equal(delivery, "accepted");
      assert.deepEqual(report.animations, [{ playState: "running", width: 10, height: 20 }]);
      assert.equal(report.longTasks[0].duration, 60);
      assert.deepEqual(report.longAnimationFrames[0].scripts, [{ duration: 60, sourceCharPosition: 123 }]);
      assert.deepEqual(report.profiler.samples[0].stack, [1, 0]);
      assert.deepEqual(report.profiler.frames[0], { frameId: 1, resourceId: 0, line: 34, column: 5 });
      assert.deepEqual(report.profiler.topSelfTime, [
        { frameId: 1, line: 34, selfTimeMs: 20 }, { frameId: 0, line: 12, selfTimeMs: 10 },
      ]);
      assert.equal(JSON.stringify(report).includes("private"), false);
      const read = await fetch(metricsUrl + "/t3-infinity-perf-reports", {
        headers: { origin, authorization: "Bearer " + token },
      });
      assert.equal(read.status, 200);
      assert.deepEqual((await read.json()).reports[0].report, report);
    }, { observeListeners: true });
});
