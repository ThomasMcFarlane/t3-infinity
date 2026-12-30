import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { resolve } from "node:path";

import {
  RUNTIME_LIMITS_PROXY_ENDPOINT,
  computeNextCpuLimit,
  computeNextMemoryLimit,
  fetchThreadRuntimeLimits,
  formatCpuCoresLabel,
  formatMemoryLimitLabel,
  getRuntimeCardCopy,
  getRuntimeLogoPaths,
  resolveRuntimeBrand,
  updateThreadRuntimeLimits,
} from "../overlay/apps/mobile/src/features/infinity/runtimeLimits.ts";

const repoRoot = resolve(import.meta.dirname, "../..");

describe("mo-a7rhhb Android runtime card helpers", () => {
  test("resolves logos and accessible tooltips for all supported runtimes plus fallback", () => {
    const cases = [
      { input: { provider: "codex", cli: { name: "codex", version: "1.2.3" } }, brand: "codex", match: /Codex.*1\.2\.3/ },
      { input: { provider: "anthropic" }, brand: "claude", match: /Claude/ },
      { input: { provider: "gemini", cli: { name: "agy", version: "2.1.0" } }, brand: "gemini", match: /Gemini.*agy 2\.1\.0/ },
      { input: { cli: { name: "antigravity" } }, brand: "antigravity", match: /Antigravity/ },
      { input: { provider: "opencode" }, brand: "opencode", match: /OpenCode/ },
      { input: { provider: "cursor" }, brand: "cursor", match: /Cursor/ },
      { input: { provider: "grok" }, brand: "grok", match: /Grok/ },
      { input: { provider: "my-custom-agent" }, brand: "unknown", match: /my-custom-agent/ },
    ];
    for (const c of cases) {
      const info = resolveRuntimeBrand(c.input);
      assert.ok(info, `expected brand for ${JSON.stringify(c.input)}`);
      assert.equal(info.brand, c.brand);
      assert.match(info.tooltip, c.match);
      assert.ok(getRuntimeLogoPaths(info.brand).length > 0);
    }
    assert.equal(resolveRuntimeBrand({}), null);
  });

  test("computeNextCpuLimit and computeNextMemoryLimit respect broker bounds", () => {
    const bounds = {
      minCpuMilli: 1000,
      maxCpuMilli: 6000,
      cpuStepMilli: 500,
      minMemoryBytes: 1024 ** 3,
      maxMemoryBytes: 8 * 1024 ** 3,
    };
    assert.equal(computeNextCpuLimit(2000, 1, bounds), 2500);
    assert.equal(computeNextCpuLimit(2000, -1, bounds), 1500);
    assert.equal(computeNextCpuLimit(1000, -1, bounds), 1000);
    assert.equal(computeNextCpuLimit(6000, 1, bounds), 6000);
    assert.equal(formatCpuCoresLabel(2500), "2.5 vCPU");

    assert.equal(computeNextMemoryLimit(4 * 1024 ** 3, 1, bounds), 5 * 1024 ** 3);
    assert.equal(computeNextMemoryLimit(1024 ** 3, -1, bounds), 1024 ** 3);
    assert.equal(computeNextMemoryLimit(8 * 1024 ** 3, 1, bounds), 8 * 1024 ** 3);
    assert.equal(formatMemoryLimitLabel(512 * 1024 ** 2), "512 MiB");
    assert.equal(formatMemoryLimitLabel(4 * 1024 ** 3), "4 GiB");
  });

  test("en-GB and th copy share identical keys and non-empty strings", () => {
    const en = getRuntimeCardCopy("en-GB");
    const th = getRuntimeCardCopy("th");
    assert.deepEqual(Object.keys(th).sort(), Object.keys(en).sort());
    assert.match(en.limitBelowUsage, /below current usage/i);
    assert.match(th.limitBelowUsage, /ต่ำกว่า/);
    assert.ok(en.decreaseLimitTo("CPU", "2 vCPU").includes("2 vCPU"));
    assert.ok(th.increaseLimitTo("ซีพียู", "4 vCPU").includes("4 vCPU"));
  });

  test("fetchThreadRuntimeLimits and updateThreadRuntimeLimits call exact broker proxy contract", async () => {
    const calls = [];
    const mockFetch = async (url, init) => {
      calls.push({ url, init });
      if (init.method === "GET") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            memoryLimitBytes: 4 * 1024 ** 3,
            cpuLimitMilli: 2000,
            bounds: { minCpuMilli: 500, maxCpuMilli: 8000, cpuStepMilli: 500 },
          }),
        };
      }
      return {
        ok: false,
        status: 409,
        json: async () => ({ error: "limit_below_usage" }),
      };
    };

    const getRes = await fetchThreadRuntimeLimits({
      baseUrl: "https://t3-infinity.dynacom.dev",
      threadId: "mcp:launch:abc",
      authToken: "tok-123",
      fetchImpl: mockFetch,
    });
    assert.equal(getRes.ok, true);
    assert.equal(
      calls[0].url,
      `https://t3-infinity.dynacom.dev${RUNTIME_LIMITS_PROXY_ENDPOINT}?threadId=mcp%3Alaunch%3Aabc`,
    );
    assert.equal(calls[0].init.method, "GET");
    assert.equal(calls[0].init.headers.Authorization, "Bearer tok-123");

    const patchRes = await updateThreadRuntimeLimits({
      baseUrl: "https://t3-infinity.dynacom.dev",
      threadId: "mcp:launch:abc",
      cpuMilli: 1500,
      authToken: "tok-123",
      locale: "en-GB",
      fetchImpl: mockFetch,
    });
    assert.equal(patchRes.ok, false);
    assert.equal(patchRes.status, 409);
    assert.match(patchRes.error, /below current usage/i);
    assert.equal(calls[1].init.method, "PATCH");
    assert.deepEqual(JSON.parse(calls[1].init.body), { cpuMilli: 1500 });
  });

  test("Desktop CSS and Android RuntimeCard have zero thick left accent borders and overflow guards", () => {
    const css = readFileSync(resolve(repoRoot, "src/runtime-versions.css"), "utf8");
    assert.doesNotMatch(css, /border-left\s*:\s*[3-9]px\s+solid/i);
    assert.match(css, /\.t3-rt-limit-controls/);

    const card = readFileSync(
      resolve(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/RuntimeCard.tsx"),
      "utf8",
    );
    assert.doesNotMatch(card, /border-l-[34]|borderLeftWidth/);
    assert.match(card, /min-w-0/);
  });

  test("Thai locale (including th-TH) maps structured error codes before English message", async () => {
    const thCopy = getRuntimeCardCopy("th-TH");
    assert.equal(thCopy.runtimeTitle, "รันไทม์");

    const mockFetch = async () => ({
      ok: false,
      status: 409,
      json: async () => ({
        error: "limit_below_usage",
        message: "English fallback message that must not hide Thai localisation",
      }),
    });
    const res = await updateThreadRuntimeLimits({
      baseUrl: "https://t3-infinity.dynacom.dev",
      threadId: "mcp:launch:th",
      cpuMilli: 500,
      locale: "th-TH",
      fetchImpl: mockFetch,
    });
    assert.equal(res.ok, false);
    assert.equal(res.error, thCopy.limitBelowUsage);
  });

  test("mounts Android RuntimeCard via numbered mobile patch alongside WatchedTasksPanel", () => {
    const patch = readFileSync(
      resolve(repoRoot, "mobile/patches/16-runtime-card.patch"),
      "utf8",
    );
    assert.match(patch, /a\/apps\/mobile\/src\/features\/threads\/ThreadAgentsSheet\.tsx/);
    assert.match(patch, /import \{ RuntimeCard \} from "\.\.\/infinity\/RuntimeCard"/);
    assert.match(patch, /<RuntimeCard\b/);
    assert.match(patch, /<WatchedTasksPanel\b/);

    const verifyScript = readFileSync(
      resolve(repoRoot, "mobile/scripts/verify.mjs"),
      "utf8",
    );
    assert.match(verifyScript, /<RuntimeCard\\b/);
  });
});
