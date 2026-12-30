import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import {
  STORAGE_KEY_OPEN,
  readDrawerOpenPreference,
  writeDrawerOpenPreference,
  isLocalEnvironmentEntry,
  isEnvironmentEnabled,
  getEnvironmentConnectionStatus,
  extractEnvironmentDisconnectError,
  getEnvironmentDisconnectMessage,
  extractHostnameNodeCandidates,
  normalizeNodeTelemetry,
  extractEnvironmentTelemetryMap,
  lookupEnvironmentTelemetry,
  getMetricBarTone,
  formatMetricPercent,
  getSeverePressureKinds,
  formatPressureKindLabel,
  filterPersistentEnvironments,
  summarizeEnvironments,
  createDrawerStateController,
  createEnvironmentsDrawerComponents,
  createRuntimeVersionsTelemetryAdapter,
} from "../src/environments-drawer.mjs";
import { createRuntimeVersionsStore, normalizeRuntimeVersionsPayload } from "../src/runtime-versions.mjs";

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function makeFakeReact() {
  const slots = [];
  let cursor = 0;
  return {
    reset() {
      cursor = 0;
    },
    React: {
      useState(init) {
        const idx = cursor++;
        if (!(idx in slots)) {
          slots[idx] = typeof init === "function" ? init() : init;
        }
        const setState = (next) => {
          slots[idx] = typeof next === "function" ? next(slots[idx]) : next;
        };
        return [slots[idx], setState];
      },
      useMemo(fn) {
        return fn();
      },
      useCallback(fn) {
        return fn;
      },
      useEffect() {},
      useId() {
        return "t3i-test-panel-id";
      },
    },
    jsx(type, props, key) {
      return { type, props: props ?? {}, key };
    },
    jsxs(type, props, key) {
      return { type, props: props ?? {}, key };
    },
  };
}

function findAll(node, predicate, acc = []) {
  if (node == null || typeof node !== "object") return acc;
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, acc);
    return acc;
  }
  if (predicate(node)) acc.push(node);
  if (node.props && node.props.children !== undefined) {
    findAll(node.props.children, predicate, acc);
  }
  return acc;
}

describe("persistence helpers", () => {
  test("reads and writes open preference across simulated reloads", () => {
    const storage = makeMemoryStorage();
    assert.equal(readDrawerOpenPreference(storage, STORAGE_KEY_OPEN, false), false);
    assert.equal(writeDrawerOpenPreference(true, storage, STORAGE_KEY_OPEN), true);
    assert.equal(readDrawerOpenPreference(storage, STORAGE_KEY_OPEN, false), true);

    // Simulate reload with a fresh controller reading the same storage.
    const reloaded = createDrawerStateController(storage, STORAGE_KEY_OPEN);
    assert.equal(reloaded.getOpen(), true);

    reloaded.toggle();
    assert.equal(reloaded.getOpen(), false);
    assert.equal(storage.getItem(STORAGE_KEY_OPEN), "false");
  });

  test("handles missing or invalid storage values safely", () => {
    assert.equal(readDrawerOpenPreference(null, STORAGE_KEY_OPEN, true), true);
    assert.equal(writeDrawerOpenPreference(true, null, STORAGE_KEY_OPEN), false);
    const bad = makeMemoryStorage({ [STORAGE_KEY_OPEN]: "garbage" });
    assert.equal(readDrawerOpenPreference(bad, STORAGE_KEY_OPEN, false), false);
    assert.equal(readDrawerOpenPreference(bad, STORAGE_KEY_OPEN, true), true);
  });

  test("controller notifies subscribers on toggle and stays open", () => {
    const storage = makeMemoryStorage();
    const ctrl = createDrawerStateController(storage, STORAGE_KEY_OPEN);
    const seen = [];
    const unsub = ctrl.subscribe((val) => seen.push(val));

    ctrl.toggle();
    ctrl.setOpen(true); // no-op when already true
    ctrl.toggle();
    unsub();
    ctrl.toggle();

    assert.deepEqual(seen, [true, false]);
    assert.equal(ctrl.getOpen(), true);
  });
});

describe("strict filtering (enabled + remote-only)", () => {
  test("isEnvironmentEnabled excludes disabled or unspecified entries", () => {
    assert.equal(isEnvironmentEnabled({ entry: { enabled: true } }), true);
    assert.equal(isEnvironmentEnabled({ entry: { enabled: false } }), false);
    assert.equal(isEnvironmentEnabled({ entry: {} }), false);
    assert.equal(isEnvironmentEnabled({ isEnabled: true }), true);
    assert.equal(isEnvironmentEnabled({ isEnabled: false }), false);
    assert.equal(isEnvironmentEnabled({ enabled: true }), true);
    assert.equal(isEnvironmentEnabled({ enabled: false }), false);
    assert.equal(isEnvironmentEnabled({}), false);
    assert.equal(isEnvironmentEnabled(null), false);
  });

  test("isLocalEnvironmentEntry excludes Primary, local: bearer, flags, and primaryEnvironmentId", () => {
    assert.equal(
      isLocalEnvironmentEntry({
        environmentId: "env-1",
        entry: { target: { _tag: "PrimaryConnectionTarget" } },
      }),
      true,
    );
    assert.equal(
      isLocalEnvironmentEntry({
        environmentId: "env-2",
        entry: { target: { _tag: "BearerConnectionTarget", connectionId: "local:macbook" } },
      }),
      true,
    );
    assert.equal(isLocalEnvironmentEntry({ environmentId: "env-3", isLocal: true }), true);
    assert.equal(isLocalEnvironmentEntry({ environmentId: "env-4", isPrimary: true }), true);
    assert.equal(isLocalEnvironmentEntry({ environmentId: "env-5" }, "env-5"), true);
    assert.equal(
      isLocalEnvironmentEntry({
        environmentId: "env-remote",
        entry: { target: { _tag: "BearerConnectionTarget", connectionId: "remote:alpha" } },
      }, "env-primary"),
      false,
    );
  });

  test("getEnvironmentConnectionStatus maps live phases accurately", () => {
    assert.deepEqual(getEnvironmentConnectionStatus({ connection: { phase: "connected" } }), {
      connected: true,
      state: "connected",
      label: "Connected",
      detail: "Connected",
    });
    assert.equal(getEnvironmentConnectionStatus({ connection: { phase: "connecting" } }).connected, false);
    assert.equal(getEnvironmentConnectionStatus({ connection: { phase: "connecting" } }).state, "connecting");
    assert.equal(getEnvironmentConnectionStatus({ connection: { phase: "reconnecting" } }).state, "reconnecting");
    assert.equal(getEnvironmentConnectionStatus({ connection: { phase: "backoff" } }).state, "reconnecting");
    assert.equal(getEnvironmentConnectionStatus({ connection: { phase: "offline" } }).state, "disconnected");
    assert.equal(getEnvironmentConnectionStatus({ connectionState: "connected" }).connected, true);
  });
});

describe("runtime-versions nodes telemetry wiring", () => {
  test("normalizeRuntimeVersionsPayload preserves valid additive nodes map and stays fail-open", () => {
    const withNodes = normalizeRuntimeVersionsPayload({
      latest: null,
      threads: {},
      nodes: {
        "node-a": {
          cpuPercent: 42.5,
          cpuUsedMillicores: 51000,
          cpuLimitMillicores: 120000,
          memoryPercent: 81.2,
          memoryUsedBytes: 123456,
          memoryLimitBytes: 152000,
          updatedAt: "2026-12-26T20:20:00Z",
        },
        invalid: "skip-me",
      },
    });
    assert.ok(withNodes.nodes);
    assert.equal(withNodes.nodes["node-a"].cpuPercent, 42.5);
    assert.equal(withNodes.nodes["node-a"].memoryPercent, 81.2);
    assert.equal(withNodes.nodes.invalid, undefined);

    const withoutNodes = normalizeRuntimeVersionsPayload({ latest: null, threads: {} });
    assert.equal("nodes" in withoutNodes, false);
  });

  test("extractHostnameNodeCandidates parses generic service/host prefixes without hardcoding names", () => {
    assert.deepEqual(
      extractHostnameNodeCandidates("https://t3.alpha.example.com"),
      ["t3.alpha.example.com", "alpha", "t3"],
    );
    assert.deepEqual(
      extractHostnameNodeCandidates("https://beta.example.com:8443/path"),
      ["beta.example.com", "beta"],
    );
  });

  test("lookupEnvironmentTelemetry matches by ID, normalized label, or hostname prefix", () => {
    const map = extractEnvironmentTelemetryMap({
      nodes: {
        alpha: { cpuPercent: 30, memoryPercent: 55 },
        beta: { cpuUsedMillicores: 4500, cpuLimitMillicores: 5000, memoryUsedBytes: 82, memoryLimitBytes: 100 },
      },
    });
    assert.deepEqual(lookupEnvironmentTelemetry(map, "env-1", "Alpha", ""), {
      cpuPercent: 30,
      memoryPercent: 55,
    });
    assert.deepEqual(lookupEnvironmentTelemetry(map, "env-2", "Remote Box", "https://t3.beta.example.com"), {
      cpuPercent: 90,
      memoryPercent: 82,
      cpuUsedMillicores: 4500,
      cpuLimitMillicores: 5000,
      memoryUsedBytes: 82,
      memoryLimitBytes: 100,
    });
    assert.equal(lookupEnvironmentTelemetry(map, "env-3", "Unknown", "https://gamma.example.com"), null);
  });

  test("getMetricBarTone reuses runtime-versions thresholds (>=80 warning, >=90 critical)", () => {
    assert.equal(getMetricBarTone(45), "normal");
    assert.equal(getMetricBarTone(79.9), "normal");
    assert.equal(getMetricBarTone(80), "warning");
    assert.equal(getMetricBarTone(89.9), "warning");
    assert.equal(getMetricBarTone(90), "critical");
    assert.equal(getMetricBarTone(null), "unknown");
    assert.equal(formatMetricPercent(42.4), "42%");
    assert.equal(formatMetricPercent(null), "—");
  });

  test("normalizeNodeTelemetry handles malformed payloads safely", () => {
    assert.equal(normalizeNodeTelemetry(null), null);
    assert.equal(normalizeNodeTelemetry({}), null);
    assert.deepEqual(normalizeNodeTelemetry({ cpuPercent: 140, memoryPercent: 12 }), {
      cpuPercent: 100,
      memoryPercent: 12,
    });
  });
});

describe("filterPersistentEnvironments & summarizeEnvironments", () => {
  test("keeps only enabled remote environments, sorts overloaded first, attaches live status & telemetry", () => {
    const telemetryMap = extractEnvironmentTelemetryMap({
      nodes: {
        zeta: { cpuPercent: 94, memoryPercent: 82 },
        alpha: { cpuPercent: 20, memoryPercent: 35 },
      },
    });
    const pressureByEnv = new Map([
      ["env-zeta", { cpu: "severe", memory: "none", io: "none", disk: "none", severeSince: { cpu: 1000 }, heaviestAgents: [] }],
    ]);
    const raw = [
      {
        environmentId: "env-local",
        label: "This Laptop",
        entry: { enabled: true, target: { _tag: "PrimaryConnectionTarget", label: "This Laptop" } },
        connection: { phase: "connected" },
      },
      {
        environmentId: "env-local-bearer",
        label: "Local Tunnel",
        entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "local:abc", label: "Local Tunnel" } },
        connection: { phase: "connected" },
      },
      {
        environmentId: "env-disabled",
        label: "Disabled Remote",
        entry: { enabled: false, target: { _tag: "BearerConnectionTarget", connectionId: "remote:off", label: "Disabled Remote" } },
        connection: { phase: "connected" },
      },
      {
        environmentId: "env-alpha",
        label: "Alpha",
        displayUrl: "https://t3.alpha.example.com",
        entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:a", label: "Alpha" } },
        connection: { phase: "connected" },
      },
      {
        environmentId: "env-beta",
        label: "Beta",
        displayUrl: "https://t3.beta.example.com",
        entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:b", label: "Beta" } },
        connection: { phase: "offline" },
      },
      {
        environmentId: "env-zeta",
        label: "Zeta",
        displayUrl: "https://t3.zeta.example.com",
        entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:z", label: "Zeta" } },
        connection: { phase: "connected" },
      },
    ];

    const filtered = filterPersistentEnvironments(raw, {
      primaryEnvironmentId: "env-local",
      telemetryMap,
      pressureByEnv,
    });

    assert.deepEqual(filtered.map((e) => e.environmentId), ["env-zeta", "env-alpha", "env-beta"]);
    assert.equal(filtered[0].overloaded, true);
    assert.deepEqual(filtered[0].pressureKinds, ["cpu"]);
    assert.equal(filtered[0].canDismissUntilClear, true);
    assert.deepEqual(filtered[0].telemetry, { cpuPercent: 94, memoryPercent: 82 });
    assert.equal(filtered[1].connected, true);
    assert.equal(filtered[2].connected, false);
    assert.equal(filtered[2].telemetry, null);

    const summary = summarizeEnvironments(filtered);
    assert.deepEqual(summary, {
      total: 3,
      connected: 2,
      disconnected: 1,
      overloaded: 1,
      badgeText: "2/3",
      ariaLabel: "2 of 3 remote environments connected, 1 disconnected, 1 overloaded",
    });
  });

  test("returns empty state when no enabled remote environments exist", () => {
    const filtered = filterPersistentEnvironments([
      {
        environmentId: "env-local",
        label: "Local",
        entry: { enabled: true, target: { _tag: "PrimaryConnectionTarget" } },
        connection: { phase: "connected" },
      },
      {
        environmentId: "env-off",
        label: "Off",
        entry: { enabled: false, target: { _tag: "BearerConnectionTarget", connectionId: "remote:x" } },
        connection: { phase: "connected" },
      },
    ]);
    assert.deepEqual(filtered, []);
    assert.equal(summarizeEnvironments(filtered).ariaLabel, "No enabled remote environments");
  });

  test("pressure helpers extract and label severe kinds", () => {
    assert.deepEqual(
      getSeverePressureKinds({ cpu: "severe", memory: "elevated", disk: "severe", io: "none" }),
      ["disk", "cpu"],
    );
    assert.equal(formatPressureKindLabel("cpu"), "Overloaded");
    assert.equal(formatPressureKindLabel("memory"), "Low memory");
  });
});

describe("createEnvironmentsDrawerComponents UI & overload relieve action", () => {
  test("toggle button shows overload badge, panel renders CPU/RAM & invokes real dismiss action", () => {
    const storage = makeMemoryStorage({ [STORAGE_KEY_OPEN]: "true" });
    const controller = createDrawerStateController(storage, STORAGE_KEY_OPEN);
    const fakeReact = makeFakeReact();

    let dismissalCalls = 0;
    let lastDismissed = null;
    const telemetryStore = {
      getSnapshot: () =>
        extractEnvironmentTelemetryMap({
          nodes: {
            alpha: { cpuPercent: 92, memoryPercent: 84 },
          },
        }),
      subscribe: () => () => {},
    };

    const { EnvironmentsFooterToggle, PersistentEnvironmentsPanel } =
      createEnvironmentsDrawerComponents({
        React: fakeReact.React,
        jsx: fakeReact.jsx,
        jsxs: fakeReact.jsxs,
        controller,
        telemetryStore,
        useEnvironments: () => ({
          environments: [
            {
              environmentId: "env-alpha",
              label: "Alpha",
              displayUrl: "https://t3.alpha.example.com",
              entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:alpha", label: "Alpha" } },
              connection: { phase: "connected" },
            },
            {
              environmentId: "env-local",
              label: "Local",
              entry: { enabled: true, target: { _tag: "PrimaryConnectionTarget", label: "Local" } },
              connection: { phase: "connected" },
            },
          ],
        }),
        usePrimaryEnvironmentId: () => "env-local",
        useHostPressureMap: () =>
          new Map([
            [
              "env-alpha",
              {
                cpu: "severe",
                memory: "none",
                disk: "none",
                io: "none",
                severeSince: { cpu: 12345 },
                heaviestAgents: [],
              },
            ],
          ]),
        useDismissals: () => [
          [],
          (updater) => {
            dismissalCalls += 1;
            lastDismissed = updater([]);
          },
        ],
        filterDismissed: (_d, item) => getSeverePressureKinds(item.pressure),
        applyDismissal: (prev, strained, mode) => [
          ...prev,
          { environmentId: strained[0].environmentId, mode, kinds: strained[0].kinds },
        ],
      });

    fakeReact.reset();
    const toggleTree = EnvironmentsFooterToggle();
    const badges = findAll(toggleTree, (n) => n.props["data-t3i-env-overload-badge"] === "true");
    assert.equal(badges.length, 1);
    assert.equal(String(badges[0].props.className || "").includes("t3i-env-toggle__warn-badge"), true);

    fakeReact.reset();
    const panelTree = PersistentEnvironmentsPanel();
    const rows = findAll(panelTree, (n) => n.props["data-t3i-env-row"] !== undefined);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].props["data-t3i-env-row"], "env-alpha");

    // Warning triangle icon to the left of the overloaded row with hover title, and NO amber pill spam.
    const warnIcons = findAll(rows[0], (n) => n.props["data-t3i-env-warning-icon"] === "true");
    assert.equal(warnIcons.length, 1);
    assert.equal(warnIcons[0].props.title, "Overloaded");
    assert.equal(findAll(panelTree, (n) => String(n.props.className || "").includes("t3i-env-drawer__header-overload")).length, 0);
    assert.equal(findAll(panelTree, (n) => String(n.props.className || "").includes("t3i-env-drawer__overload-pill")).length, 0);

    const metrics = findAll(panelTree, (n) => n.props["data-t3i-env-metric"] !== undefined);
    assert.equal(metrics.length, 2);

    const clearButtons = findAll(
      panelTree,
      (n) => n.props["data-t3i-env-clear"] === "env-alpha" && n.props["data-clear-mode"] === "untilClear",
    );
    assert.equal(clearButtons.length, 1);
    clearButtons[0].props.onClick();

    assert.equal(dismissalCalls, 1);
    assert.deepEqual(lastDismissed, [
      { environmentId: "env-alpha", mode: "untilClear", kinds: ["cpu"] },
    ]);
  });

  test("omits CPU/RAM meters gracefully when nodes telemetry is absent", () => {
    const storage = makeMemoryStorage({ [STORAGE_KEY_OPEN]: "true" });
    const controller = createDrawerStateController(storage, STORAGE_KEY_OPEN);
    const fakeReact = makeFakeReact();
    const telemetryStore = {
      getSnapshot: () => new Map(),
      subscribe: () => () => {},
    };

    const { PersistentEnvironmentsPanel } = createEnvironmentsDrawerComponents({
      React: fakeReact.React,
      jsx: fakeReact.jsx,
      jsxs: fakeReact.jsxs,
      controller,
      telemetryStore,
      useEnvironments: () => ({
        environments: [
          {
            environmentId: "env-beta",
            label: "Beta",
            displayUrl: "https://t3.beta.example.com",
            entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:beta", label: "Beta" } },
            connection: { phase: "offline" },
          },
        ],
      }),
      usePrimaryEnvironmentId: () => null,
    });

    fakeReact.reset();
    const panelTree = PersistentEnvironmentsPanel();
    const metrics = findAll(panelTree, (n) => n.props["data-t3i-env-metric"] !== undefined);
    assert.equal(metrics.length, 0);
    const rows = findAll(panelTree, (n) => n.props["data-t3i-env-row"] === "env-beta");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].props["data-connected"], "false");
  });

  test("environments-drawer.css enforces overflow clipping, light/dark themes, and mobile styles", () => {
    const css = readFileSync(new URL("../src/environments-drawer.css", import.meta.url), "utf8");
    assert.match(css, /overflow-x:\s*clip/);
    assert.match(css, /min-width:\s*0/);
    assert.match(css, /\.dark\s+\.t3i-env-drawer/);
    assert.match(css, /@media\s*\(max-width:\s*640px\)/);
    assert.match(css, /\.t3i-env-toggle-host\s*\{[^}]*flex-shrink:\s*0;/);
  });

  test("mo-0ohpnn: footer new-group and visibility icons stay right-aligned when Environments toggle has data-host-pressure", () => {
    const chatCss = readFileSync(new URL("../src/chat-splits.css", import.meta.url), "utf8");
    assert.match(chatCss, /\.t3-footer-new-group-item\s*\{[^}]*order:\s*999;[^}]*margin-left:\s*auto;/);
    assert.match(chatCss, /\.t3-footer-visibility-item\s*\{[^}]*order:\s*1000;[^}]*margin-left:\s*0;/);
    assert.match(
      chatCss,
      /:has\(\[data-sidebar-update\],\s*\[data-host-pressure\]:not\(\.t3i-env-toggle-host\):not\(\.t3i-env-toggle-host \*\):not\(\[data-t3i-env-toggle\]\)\)\s*>\s*\.t3-footer-new-group-item\s*\{[^}]*margin-left:\s*0;/,
    );
    assert.doesNotMatch(
      chatCss,
      /:has\(\[data-sidebar-update\],\s*\[data-host-pressure\]\)\s*>\s*\.t3-footer-new-group-item/,
    );
  });

  test("mo-cfarms R1: real runtime-versions store notify() updates telemetry, remote window-origin primary and overloaded local alerts are preserved, and Until tomorrow + error/unsupported statuses work", async () => {
    const { createRuntimeVersionsStore } = await import("../src/runtime-versions.mjs");
    const { createRuntimeVersionsTelemetryAdapter } = await import("../src/environments-drawer.mjs");

    // 1. Production adapter wrapping real runtime-versions store (which calls listener() with NO arguments).
    let fetchCount = 0;
    const realRtStore = createRuntimeVersionsStore({
      fetchImpl: async () => {
        fetchCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            latest: null,
            threads: {},
            nodes: {
              "node-a": { cpuPercent: 42, memoryPercent: 81 },
            },
          }),
        };
      },
      pollIntervalMs: 0,
      win: {
        location: {
          protocol: "https:",
          hostname: "t3.node-a.example.com",
          host: "t3.node-a.example.com",
          origin: "https://t3.node-a.example.com",
          href: "https://t3.node-a.example.com/",
        },
      },
    });
    const adapter = createRuntimeVersionsTelemetryAdapter(realRtStore);
    const received = [];
    const unsub = adapter.subscribe((map) => {
      received.push(map);
    });
    await realRtStore.refresh();
    unsub();
    assert.equal(fetchCount >= 1, true);
    assert.equal(received.length >= 1, true);
    const lastMap = received[received.length - 1];
    assert.deepEqual(lastMap.get("node-a"), { cpuPercent: 42, memoryPercent: 81 });

    // 2. Real upstream PrimaryConnectionTarget shape (no invented kind field):
    //    remote httpBaseUrl/displayUrl is NOT local; loopback primary IS local unless overloaded.
    const remotePrimary = {
      environmentId: "env-remote-primary",
      label: "Node A",
      displayUrl: "https://t3.node-a.example.com",
      entry: {
        enabled: true,
        target: {
          _tag: "PrimaryConnectionTarget",
          environmentId: "env-remote-primary",
          label: "Node A",
          httpBaseUrl: "https://t3.node-a.example.com/",
          wsBaseUrl: "wss://t3.node-a.example.com/",
        },
      },
      connection: { phase: "connected" },
    };
    const remotePrimaryViaHttpBase = {
      environmentId: "env-remote-primary-2",
      label: "Node B",
      entry: {
        enabled: true,
        target: {
          _tag: "PrimaryConnectionTarget",
          environmentId: "env-remote-primary-2",
          label: "Node B",
          httpBaseUrl: "https://t3.node-b.example.com/",
          wsBaseUrl: "wss://t3.node-b.example.com/",
        },
      },
      connection: { phase: "connected" },
    };
    const localPrimaryHealthy = {
      environmentId: "env-local-healthy",
      label: "Local Mac",
      displayUrl: "http://127.0.0.1:3773",
      entry: {
        enabled: true,
        target: {
          _tag: "PrimaryConnectionTarget",
          environmentId: "env-local-healthy",
          label: "Local Mac",
          httpBaseUrl: "http://127.0.0.1:3773",
          wsBaseUrl: "ws://127.0.0.1:3773",
        },
      },
      connection: { phase: "connected" },
    };
    const localPrimaryOverloaded = {
      environmentId: "env-local-hot",
      label: "Local Hot",
      displayUrl: "http://localhost:3773",
      entry: {
        enabled: true,
        target: {
          _tag: "PrimaryConnectionTarget",
          environmentId: "env-local-hot",
          label: "Local Hot",
          httpBaseUrl: "http://localhost:3773",
          wsBaseUrl: "ws://localhost:3773",
        },
      },
      connection: { phase: "connected" },
    };
    const filtered = filterPersistentEnvironments(
      [remotePrimary, remotePrimaryViaHttpBase, localPrimaryHealthy, localPrimaryOverloaded],
      {
        primaryEnvironmentId: "env-remote-primary",
        pressureByEnv: new Map([
          ["env-local-hot", { cpu: "severe", memory: "normal", io: "normal", disk: "normal", severeSince: 1000 }],
        ]),
      },
    );
    assert.equal(filtered.some((e) => e.environmentId === "env-remote-primary"), true, "remote primary with displayUrl is shown");
    assert.equal(filtered.some((e) => e.environmentId === "env-remote-primary-2"), true, "remote primary with httpBaseUrl is shown");
    assert.equal(filtered.some((e) => e.environmentId === "env-local-healthy"), false, "healthy loopback local primary is hidden");
    assert.equal(filtered.some((e) => e.environmentId === "env-local-hot" && e.overloaded && e.isLocalAlert), true, "overloaded local primary alert is preserved");

    // 3. Distinct status details for error and unsupported.
    assert.equal(getEnvironmentConnectionStatus({ connection: { phase: "error" } }).detail, "Disconnected (error)");
    assert.equal(getEnvironmentConnectionStatus({ connection: { phase: "unsupported" } }).detail, "Disconnected (unsupported)");

    // 4. Until tomorrow mute button renders and invokes applyDismissal("tomorrow").
    const storage = makeMemoryStorage({ [STORAGE_KEY_OPEN]: "true" });
    const controller = createDrawerStateController(storage, STORAGE_KEY_OPEN);
    const fakeReact = makeFakeReact();
    let lastMode = null;
    const { PersistentEnvironmentsPanel } = createEnvironmentsDrawerComponents({
      React: fakeReact.React,
      jsx: fakeReact.jsx,
      jsxs: fakeReact.jsxs,
      controller,
      telemetryStore: { getSnapshot: () => new Map(), subscribe: () => () => {} },
      useEnvironments: () => ({ environments: [localPrimaryOverloaded] }),
      usePrimaryEnvironmentId: () => "env-local-hot",
      useHostPressureMap: () => new Map([["env-local-hot", { cpu: "severe", severeSince: 1000 }]]),
      useDismissals: () => [[], (updater) => { updater([]); }],
      filterDismissed: () => ["cpu"],
      applyDismissal: (_prev, _strained, mode) => { lastMode = mode; return []; },
    });
    fakeReact.reset();
    const panelTree = PersistentEnvironmentsPanel();
    const tomorrowBtn = findAll(panelTree, (n) => n.props["data-clear-mode"] === "tomorrow");
    assert.equal(tomorrowBtn.length, 1);
    tomorrowBtn[0].props.onClick();
    assert.equal(lastMode, "tomorrow");
  });

  test("mo-u2bd7y: no count pill or green connected pills, disconnected row shows left icon and hides CPU/RAM even with stale telemetry", () => {
    const storage = makeMemoryStorage({ [STORAGE_KEY_OPEN]: "true" });
    const controller = createDrawerStateController(storage, STORAGE_KEY_OPEN);
    const fakeReact = makeFakeReact();
    const telemetryStore = {
      getSnapshot: () =>
        extractEnvironmentTelemetryMap({
          nodes: {
            alpha: { cpuPercent: 41, memoryPercent: 62 },
            beta: { cpuPercent: 88, memoryPercent: 77 },
          },
        }),
      subscribe: () => () => {},
    };

    const { PersistentEnvironmentsPanel } = createEnvironmentsDrawerComponents({
      React: fakeReact.React,
      jsx: fakeReact.jsx,
      jsxs: fakeReact.jsxs,
      controller,
      telemetryStore,
      useEnvironments: () => ({
        environments: [
          {
            environmentId: "env-alpha",
            label: "Alpha",
            displayUrl: "https://t3.alpha.example.com",
            entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:alpha", label: "Alpha" } },
            connection: { phase: "connected" },
          },
          {
            environmentId: "env-beta",
            label: "Beta",
            displayUrl: "https://t3.beta.example.com",
            entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:beta", label: "Beta" } },
            connection: { phase: "offline" },
          },
        ],
      }),
      usePrimaryEnvironmentId: () => null,
    });

    fakeReact.reset();
    const panelTree = PersistentEnvironmentsPanel();

    // No count pill (3/3), no summary dot, no Connected/Disconnected text pills.
    assert.equal(findAll(panelTree, (n) => String(n.props.className || "").includes("t3i-env-drawer__count")).length, 0);
    assert.equal(findAll(panelTree, (n) => String(n.props.className || "").includes("t3i-env-drawer__dot-summary")).length, 0);
    assert.equal(findAll(panelTree, (n) => String(n.props.className || "").includes("t3i-env-drawer__badge")).length, 0);
    assert.equal(findAll(panelTree, (n) => String(n.props.className || "").includes("t3i-env-drawer__status-dot")).length, 0);

    // Connected row: no disconnected icon, shows CPU + RAM.
    const alphaRow = findAll(panelTree, (n) => n.props["data-t3i-env-row"] === "env-alpha")[0];
    assert.ok(alphaRow);
    assert.equal(findAll(alphaRow, (n) => n.props["data-t3i-env-disconnected-icon"] === "true").length, 0);
    assert.equal(findAll(alphaRow, (n) => n.props["data-t3i-env-metric"] !== undefined).length, 2);

    // Disconnected row: shows disconnected icon to the left of label, hides CPU + RAM even with stale telemetry.
    const betaRow = findAll(panelTree, (n) => n.props["data-t3i-env-row"] === "env-beta")[0];
    assert.ok(betaRow);
    assert.equal(findAll(betaRow, (n) => n.props["data-t3i-env-disconnected-icon"] === "true").length, 1);
    assert.equal(findAll(betaRow, (n) => n.props["data-t3i-env-metric"] !== undefined).length, 0);

    // CSS has ONLY the single top border on .t3i-env-drawer, no nested card/header borders, and no amber/yellow card/button fills.
    const css = readFileSync(new URL("../src/environments-drawer.css", import.meta.url), "utf8");
    assert.match(css, /\.t3i-env-drawer\s*\{[^}]*border-top:\s*1px solid/);
    assert.doesNotMatch(css, /border-bottom:/);
    assert.doesNotMatch(css, /\.t3i-env-drawer__card\s*\{[^}]*border:\s*1px/);
    assert.doesNotMatch(css, /t3i-env-drawer__card--overloaded/);
    assert.doesNotMatch(css, /t3i-env-drawer__overload-pill/);
    assert.doesNotMatch(css, /t3i-env-drawer__header-overload/);
    assert.doesNotMatch(css, /#fef3c7|#451a03|#78350f/);
  });

  test("mo-29rtz5: disconnected rows render link-styled Retry connection on far right, trigger real retryNow, and expose real error in disconnect icon tooltip", () => {
    // 1. Error extraction & formatting helpers
    assert.equal(
      extractEnvironmentDisconnectError({ connection: { phase: "error", error: "ECONNREFUSED 10.0.0.5:3773" } }),
      "ECONNREFUSED 10.0.0.5:3773",
    );
    assert.equal(
      extractEnvironmentDisconnectError(
        { connection: { phase: "reconnecting", error: "raw", i18nError: { key: "timeout" } } },
        (conn) => (conn.i18nError?.key === "timeout" ? "Connection timed out" : conn.error),
      ),
      "Connection timed out",
    );
    assert.equal(
      getEnvironmentDisconnectMessage(
        { connection: { phase: "error", error: "TLS handshake failed" } },
        { detail: "Disconnected (error)" },
      ),
      "Connection failed: TLS handshake failed",
    );
    assert.equal(
      getEnvironmentDisconnectMessage(
        { connection: { phase: "reconnecting", error: "WebSocket closed (1006)" } },
        { detail: "Disconnected (reconnecting)" },
      ),
      "Reconnecting: WebSocket closed (1006)",
    );
    assert.equal(
      getEnvironmentDisconnectMessage(
        { connection: { phase: "reconnecting", awaitingApproval: true } },
        { detail: "Disconnected (reconnecting)" },
      ),
      "Waiting for approval on the host",
    );
    assert.equal(
      getEnvironmentDisconnectMessage(
        { connection: { phase: "offline" } },
        { detail: "Disconnected" },
      ),
      "Offline",
    );

    // 2. UI rendering & click wiring
    const storage = makeMemoryStorage({ [STORAGE_KEY_OPEN]: "true" });
    const controller = createDrawerStateController(storage, STORAGE_KEY_OPEN);
    const fakeReact = makeFakeReact();
    const retriedIds = [];

    const { PersistentEnvironmentsPanel } = createEnvironmentsDrawerComponents({
      React: fakeReact.React,
      jsx: fakeReact.jsx,
      jsxs: fakeReact.jsxs,
      controller,
      telemetryStore: { getSnapshot: () => new Map(), subscribe: () => () => {} },
      useRetryConnection: () => (envId) => {
        retriedIds.push(envId);
      },
      formatConnectionError: (conn) => conn?.formattedError ?? conn?.error ?? null,
      useEnvironments: () => ({
        environments: [
          {
            environmentId: "env-ok",
            label: "Alpha",
            displayUrl: "https://t3.alpha.example.com",
            entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:alpha" } },
            connection: { phase: "connected" },
          },
          {
            environmentId: "env-err",
            label: "Beta",
            displayUrl: "https://t3.beta.example.com",
            entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:beta" } },
            connection: { phase: "error", error: "502 Bad Gateway" },
          },
          {
            environmentId: "env-connecting",
            label: "Gamma",
            displayUrl: "https://t3.gamma.example.com",
            entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:gamma" } },
            connection: { phase: "connecting", error: "Dialing host" },
          },
          {
            environmentId: "env-unsupported",
            label: "Delta",
            displayUrl: "https://t3.delta.example.com",
            entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:delta" } },
            connection: { phase: "unsupported", error: "Upgrade required" },
          },
        ],
      }),
      usePrimaryEnvironmentId: () => null,
    });

    fakeReact.reset();
    const panelTree = PersistentEnvironmentsPanel();

    // Connected row: no retry link, no disconnect icon
    const okRow = findAll(panelTree, (n) => n.props["data-t3i-env-row"] === "env-ok")[0];
    assert.equal(findAll(okRow, (n) => n.props["data-t3i-env-retry"] !== undefined).length, 0);
    assert.equal(findAll(okRow, (n) => n.props["data-t3i-env-disconnected-icon"] === "true").length, 0);

    // Error row: disconnect icon carries real error tooltip; Retry connection link on far right triggers retryNow
    const errRow = findAll(panelTree, (n) => n.props["data-t3i-env-row"] === "env-err")[0];
    const errIcon = findAll(errRow, (n) => n.props["data-t3i-env-disconnected-icon"] === "true")[0];
    assert.ok(errIcon);
    assert.equal(errIcon.props.title, "Connection failed: 502 Bad Gateway");
    const errRetry = findAll(errRow, (n) => n.props["data-t3i-env-retry"] === "env-err")[0];
    assert.ok(errRetry);
    assert.equal(errRetry.props.children, "Retry connection");
    assert.equal(errRetry.props.className, "t3i-env-drawer__retry-link");
    assert.equal(errRetry.props.disabled, false);
    errRetry.props.onClick();
    assert.deepEqual(retriedIds, ["env-err"]);

    // Connecting row: Retry connection link is disabled and does not fire retryNow
    const connRow = findAll(panelTree, (n) => n.props["data-t3i-env-row"] === "env-connecting")[0];
    const connRetry = findAll(connRow, (n) => n.props["data-t3i-env-retry"] === "env-connecting")[0];
    assert.ok(connRetry);
    assert.equal(connRetry.props.disabled, true);
    connRetry.props.onClick();
    assert.deepEqual(retriedIds, ["env-err"]);

    // Unsupported row: disconnect icon shows unsupported reason, no Retry connection link
    const unsupRow = findAll(panelTree, (n) => n.props["data-t3i-env-row"] === "env-unsupported")[0];
    const unsupIcon = findAll(unsupRow, (n) => n.props["data-t3i-env-disconnected-icon"] === "true")[0];
    assert.equal(unsupIcon.props.title, "Client not supported: Upgrade required");
    assert.equal(findAll(unsupRow, (n) => n.props["data-t3i-env-retry"] !== undefined).length, 0);

    // CSS uses link style (transparent background, no border, underline, margin-left: auto)
    const css = readFileSync(new URL("../src/environments-drawer.css", import.meta.url), "utf8");
    assert.match(css, /\.t3i-env-drawer__retry-link\s*\{[^}]*margin-left:\s*auto/);
    assert.match(css, /\.t3i-env-drawer__retry-link\s*\{[^}]*border:\s*0/);
    assert.match(css, /\.t3i-env-drawer__retry-link\s*\{[^}]*background:\s*transparent/);
    assert.match(css, /\.t3i-env-drawer__retry-link\s*\{[^}]*text-decoration:\s*underline/);
  });

  test("mo-p9c4y9: renders disk / agent disk bars (used/free/total/%) and t3Version badge", () => {
    const storage = makeMemoryStorage({ [STORAGE_KEY_OPEN]: "true" });
    const controller = createDrawerStateController(storage);
    const gib = 1024 * 1024 * 1024;
    const telemetryMap = extractEnvironmentTelemetryMap({
      nodes: {
        hq0: {
          cpuPercent: 34,
          memoryPercent: 62,
          diskUsedBytes: 180 * gib,
          diskAvailableBytes: 320 * gib,
          diskTotalBytes: 500 * gib,
          diskPercent: 36,
          diskMountpoint: "/home/Storage/Projects/repositories",
          disks: [
            {
              mountpoint: "/home/Storage/Projects/repositories",
              usedBytes: 180 * gib,
              availableBytes: 320 * gib,
              totalBytes: 500 * gib,
              percent: 36,
            },
            {
              mountpoint: "/",
              usedBytes: 85 * gib,
              availableBytes: 15 * gib,
              totalBytes: 100 * gib,
              percent: 85,
            },
          ],
          t3Version: "0.1.19",
          t3Image: "ghcr.io/pingdotgg/t3code:0.1.19",
        },
        hq1: {
          diskUsedBytes: 92 * gib,
          diskAvailableBytes: 8 * gib,
          diskTotalBytes: 100 * gib,
          diskPercent: 92,
          diskMountpoint: "/",
        },
      },
    });
    const fakeStore = {
      getSnapshot: () => telemetryMap,
      subscribe: () => () => {},
      refresh: async () => telemetryMap,
    };
    const { React, jsx, jsxs } = makeFakeReact();
    const { PersistentEnvironmentsPanel } = createEnvironmentsDrawerComponents({
      React,
      jsx,
      jsxs,
      useEnvironments: () => ({
        environments: [
          {
            environmentId: "env-hq0",
            label: "hq0",
            displayUrl: "https://t3.hq0.dynacom.dev",
            entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:hq0" } },
            connection: { phase: "connected" },
          },
          {
            environmentId: "env-hq1",
            label: "hq1",
            displayUrl: "https://t3.hq1.dynacom.dev",
            entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:hq1" } },
            connection: { phase: "connected" },
          },
        ],
      }),
      usePrimaryEnvironmentId: () => "env-local",
      controller,
      telemetryStore: fakeStore,
    });

    const tree = PersistentEnvironmentsPanel();
    const hq0Row = findAll(tree, (n) => n.props["data-t3i-env-row"] === "env-hq0")[0];
    assert.ok(hq0Row);

    // T3 server version badge
    const versionBadge = findAll(hq0Row, (n) => n.props["data-t3i-env-version"] === "env-hq0")[0];
    assert.ok(versionBadge);
    assert.equal(versionBadge.props.children, "0.1.19");
    assert.match(versionBadge.props.title, /ghcr\.io\/pingdotgg\/t3code:0\.1\.19/);

    // Primary agent disk + root disk bars with used / total · free detail text
    const hq0Metrics = findAll(hq0Row, (n) => n.props["data-t3i-env-metric"] !== undefined);
    const metricIds = hq0Metrics.map((m) => m.props["data-t3i-env-metric"]);
    assert.deepEqual(metricIds, ["cpu", "ram", "disk-agent-disk", "disk-disk"]);

    const collectText = (n) => {
      if (n === null || n === undefined || typeof n === "boolean") return "";
      if (typeof n === "string" || typeof n === "number") return String(n);
      if (Array.isArray(n)) return n.map(collectText).join(" ");
      if (n.props && n.props.children !== undefined) return collectText(n.props.children);
      return "";
    };

    const agentBar = hq0Metrics[2];
    const agentText = collectText(agentBar);
    assert.match(agentText, /Agent/);
    assert.match(agentText, /36%/);
    assert.match(agentText, /180 \/ 500 GiB · 320 GiB free/);
    assert.match(agentBar.props.title, /\/home\/Storage\/Projects\/repositories/);

    const rootBar = hq0Metrics[3];
    const rootText = collectText(rootBar);
    assert.match(rootText, /Disk/);
    assert.match(rootText, /85%/);
    assert.match(rootText, /85 \/ 100 GiB · 15 GiB free/);
    const rootFill = findAll(rootBar, (n) => /metric-fill--warning/.test(n.props.className || ""))[0];
    assert.ok(rootFill);

    // hq1 has disk-only telemetry (no cpu/ram) and critical 92% fill
    const hq1Row = findAll(tree, (n) => n.props["data-t3i-env-row"] === "env-hq1")[0];
    const hq1Metrics = findAll(hq1Row, (n) => n.props["data-t3i-env-metric"] !== undefined);
    assert.equal(hq1Metrics.length, 1);
    assert.equal(hq1Metrics[0].props["data-t3i-env-metric"], "disk-disk");
    const hq1Fill = findAll(hq1Metrics[0], (n) => /metric-fill--critical/.test(n.props.className || ""))[0];
    assert.ok(hq1Fill);
  });

  test("mo-kaj2gq: end-to-end live Desktop schemeless displayUrl populates Environments drawer, Thread Details, and hover tooltip from singleton store", async () => {
    const {
      createRuntimeDetailsComponent,
      createRuntimeTooltipComponent,
      getRuntimeVersionsStore,
    } = await import("../src/runtime-versions.mjs");
    const {
      createRuntimeVersionsTelemetryAdapter,
    } = await import("../src/environments-drawer.mjs");

    const livePayload = {
      latest: { agentRuntimeDigest: null, agentGuard: null, ais: null, clis: {}, updatedAt: null },
      nodes: {
        hq: {
          cpuPercent: 45.44,
          cpuUsedMillicores: 6362,
          cpuLimitMillicores: 14000,
          memoryPercent: 95.0,
          memoryUsedBytes: 23859376128,
          memoryLimitBytes: 25116364800,
          updatedAt: "2026-12-28T22:36:59Z",
        },
        hq0: {
          cpuPercent: 31.47,
          cpuUsedMillicores: 38398,
          cpuLimitMillicores: 122000,
          memoryPercent: 28.16,
          memoryUsedBytes: 70595108864,
          memoryLimitBytes: 250700537856,
          updatedAt: "2026-12-28T22:37:00Z",
        },
        hq1: {
          cpuPercent: 23.97,
          cpuUsedMillicores: 29240,
          cpuLimitMillicores: 122000,
          memoryPercent: 29.98,
          memoryUsedBytes: 59973693440,
          memoryLimitBytes: 200016363520,
          updatedAt: "2026-12-28T22:37:00Z",
        },
      },
      threads: {
        "3c0d9050-c729-42ca-909e-53dafd80dc7a": {
          podName: "agent-run-362132d52e",
          node: "hq0",
          provider: "gemini",
          resources: {
            cpuUsedMillicores: 1,
            cpuLimitMillicores: 4000,
            cpuPercent: 0.03,
            memoryUsedBytes: 752611328,
            memoryLimitBytes: 4294967296,
            memoryPercent: 17.52,
          },
        },
      },
    };

    const origFetch = globalThis.fetch;
    const origWindow = globalThis.window;
    const calls = [];
    const authHeaders = [];
    globalThis.window = {
      location: { protocol: "t3code:" },
      desktopBridge: {
        getLocalEnvironmentBootstraps: () => [{ id: "primary", httpBaseUrl: "http://127.0.0.1:3773/" }],
      },
    };
    globalThis.fetch = async (url, init) => {
      calls.push(url);
      if (url === "/t3-infinity-runtime-versions.json") {
        authHeaders.push(init?.headers?.Authorization ?? null);
        return Response.json(livePayload);
      }
      if (url === "/t3-infinity-config.json") {
        return Response.json({
          runtimeVersionsUrl: "https://t3-infinity.dynacom.dev/@t3code/desktop-frontend-runtime-versions",
          runtimeVersionsToken: "test-rv-token-1234567890",
        });
      }
      if (url === "https://t3-infinity.dynacom.dev/@t3code/desktop-frontend-runtime-versions") {
        authHeaders.push(init?.headers?.Authorization ?? null);
        return Response.json(livePayload);
      }
      if (String(url).includes("127.0.0.1")) return new Response(null, { status: 404 });
      return Response.json(livePayload);
    };

    const rtStore = getRuntimeVersionsStore();
    const adapter = createRuntimeVersionsTelemetryAdapter(rtStore);
    const controller = createDrawerStateController(makeMemoryStorage({
      [STORAGE_KEY_OPEN]: "true",
    }));
    const cleanups = [];
    const mkEl = (type, props, key) => ({ type, props: props || {}, key });
    const React = {
      useState: (init) => [typeof init === "function" ? init() : init, () => {}],
      useEffect: (fn) => {
        const cleanup = fn();
        if (typeof cleanup === "function") cleanups.push(cleanup);
      },
      useMemo: (fn) => fn(),
      useCallback: (fn) => fn,
      useId: () => "env-panel-live",
      useRef: () => ({ current: null }),
      useSyncExternalStore: (_sub, getSnap) => getSnap(),
    };

    try {
      const { PersistentEnvironmentsPanel } = createEnvironmentsDrawerComponents({
        React,
        jsx: mkEl,
        jsxs: mkEl,
        useEnvironments: () => ({
          environments: [
            {
              environmentId: "env-hq",
              label: "hq",
              displayUrl: "t3.hq.dynacom.dev",
              entry: {
                enabled: true,
                target: {
                  _tag: "BearerConnectionTarget",
                  connectionId: "remote:hq",
                  httpBaseUrl: "https://t3.hq.dynacom.dev/",
                  wsBaseUrl: "wss://t3.hq.dynacom.dev/",
                },
              },
              connection: { phase: "connected" },
            },
            {
              environmentId: "env-hq0",
              label: "hq0",
              displayUrl: "t3.hq0.dynacom.dev",
              entry: {
                enabled: true,
                target: {
                  _tag: "BearerConnectionTarget",
                  connectionId: "remote:hq0",
                  httpBaseUrl: "https://t3.hq0.dynacom.dev/",
                },
              },
              connection: { phase: "connected" },
            },
            {
              environmentId: "env-hq1",
              label: "hq1",
              displayUrl: "t3.hq1.dynacom.dev:443",
              entry: {
                enabled: true,
                target: { _tag: "BearerConnectionTarget", connectionId: "remote:hq1" },
              },
              connection: { phase: "connected" },
            },
          ],
        }),
        usePrimaryEnvironmentId: () => "env-local",
        controller,
        telemetryStore: adapter,
      });

      // First render registers known environments via adapter.setEnvironments.
      PersistentEnvironmentsPanel();
      await adapter.refresh();
      assert.ok(calls.includes("/t3-infinity-runtime-versions.json"));
      assert.deepStrictEqual(authHeaders, [null]);
      assert.ok(calls.every((u) => !String(u).includes("/t3-infinity-config.json")));
      assert.ok(calls.every((u) => !String(u).includes("127.0.0.1")));
      assert.ok(calls.every((u) => !String(u).includes("t3.hq0.dynacom.dev")));

      const tree = PersistentEnvironmentsPanel();
      const collectText = (n) => {
        if (n === null || n === undefined || typeof n === "boolean") return "";
        if (typeof n === "string" || typeof n === "number") return String(n);
        if (Array.isArray(n)) return n.map(collectText).join(" ");
        if (n.props && n.props.children !== undefined) return collectText(n.props.children);
        return "";
      };

      const hqRow = findAll(tree, (n) => n.props["data-t3i-env-row"] === "env-hq")[0];
      assert.ok(hqRow);
      assert.match(collectText(hqRow), /45%/);
      assert.match(collectText(hqRow), /95%/);

      const hq0Row = findAll(tree, (n) => n.props["data-t3i-env-row"] === "env-hq0")[0];
      assert.ok(hq0Row);
      assert.match(collectText(hq0Row), /31%/);
      assert.match(collectText(hq0Row), /28%/);

      const hq1Row = findAll(tree, (n) => n.props["data-t3i-env-row"] === "env-hq1")[0];
      assert.ok(hq1Row);
      assert.match(collectText(hq1Row), /24%/);
      assert.match(collectText(hq1Row), /30%/);

      // Same singleton store populates Thread Details and hover tooltip.
      const Tooltip = createRuntimeTooltipComponent(React, mkEl);
      const Details = createRuntimeDetailsComponent(React, mkEl, mkEl, null);
      const tip = Tooltip({ threadId: "3c0d9050-c729-42ca-909e-53dafd80dc7a" });
      assert.ok(tip);
      assert.match(collectText(tip), /718 MiB \/ 4 GiB/);
      const details = Details({ threadId: "3c0d9050-c729-42ca-909e-53dafd80dc7a" });
      assert.ok(details);
      const detText = collectText(details);
      assert.match(detText, /18%/);
      assert.match(detText, /0\.001 \/ 4 vCPU/);
      assert.doesNotMatch(detText, /\bResources\b/);
      const detailsExpanded = Details({ threadId: "3c0d9050-c729-42ca-909e-53dafd80dc7a", defaultExpanded: true });
      assert.match(collectText(detailsExpanded), /agent-run-362132d52e/);
    } finally {
      for (const fn of cleanups) fn();
      rtStore.stop();
      rtStore.setRemoteOrigins([]);
      globalThis.fetch = origFetch;
      globalThis.window = origWindow;
    }
  });

  test("mo-kaj2gq: Environments drawer displays x / y CPU and RAM totals alongside percentages and retains last-known-good values with stale badge on error", async () => {
    const GiB = 1024 * 1024 * 1024;
    let shouldFail = false;
    let pollCalls = 0;

    const rtStore = createRuntimeVersionsStore({
      win: { location: { protocol: "t3code:" } },
      pollIntervalMs: 0,
      fetchImpl: async (url) => {
        pollCalls += 1;
        if (shouldFail) throw new Error("upstream 502");
        if (url === "/t3-infinity-runtime-versions.json") {
          return Response.json({
            nodes: {
              hq0: {
                cpuPercent: 24.5,
                cpuUsedMillicores: 31_300,
                cpuLimitMillicores: 128_000,
                memoryPercent: 37.3,
                memoryUsedBytes: Math.round(93.8 * GiB),
                memoryLimitBytes: Math.round(251.5 * GiB),
                t3Version: "0.1.19",
                brokerVersion: "2.4.1",
              },
              hq1: {
                cpuPercent: 50,
                cpuCores: 64,
                memoryPercent: 25,
                ramTotalBytes: 128 * GiB,
              },
            },
            threads: {},
          });
        }
        return new Response(null, { status: 404 });
      },
    });
    const adapter = createRuntimeVersionsTelemetryAdapter(rtStore);
    const controller = createDrawerStateController(
      makeMemoryStorage({ [STORAGE_KEY_OPEN]: "true" }),
    );

    const cleanups = [];
    const mkEl = (type, props, key) => ({ type, props: props || {}, key });
    const React = {
      useState: (init) => [typeof init === "function" ? init() : init, () => {}],
      useEffect: (fn) => {
        const res = fn();
        if (typeof res === "function") cleanups.push(res);
      },
      useMemo: (fn) => fn(),
      useCallback: (fn) => fn,
      useId: () => "env-totals-id",
      useRef: (v) => ({ current: v }),
    };

    const { PersistentEnvironmentsPanel } = createEnvironmentsDrawerComponents({
      React,
      jsx: mkEl,
      jsxs: mkEl,
      useEnvironments: () => ({
        environments: [
          {
            environmentId: "env-hq0",
            label: "hq0",
            displayUrl: "t3.hq0.dynacom.dev",
            entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:hq0" } },
            connection: { phase: "connected" },
          },
          {
            environmentId: "env-hq1",
            label: "hq1",
            displayUrl: "t3.hq1.dynacom.dev",
            entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:hq1" } },
            connection: { phase: "connected" },
          },
        ],
      }),
      usePrimaryEnvironmentId: () => "env-local",
      controller,
      telemetryStore: adapter,
    });

    const collectText = (n) => {
      if (n === null || n === undefined || typeof n === "boolean") return "";
      if (typeof n === "string" || typeof n === "number") return String(n);
      if (Array.isArray(n)) return n.map(collectText).join(" ");
      if (n.props && n.props.children !== undefined) return collectText(n.props.children);
      return "";
    };

    try {
      await adapter.refresh();
      assert.equal(pollCalls, 1);

      const tree = PersistentEnvironmentsPanel();
      assert.equal(tree.props["data-t3i-env-telemetry-stale"], undefined);
      assert.equal(findAll(tree, (n) => n.props["data-t3i-env-stale-badge"] === "true").length, 0);

      const hq0Row = findAll(tree, (n) => n.props["data-t3i-env-row"] === "env-hq0")[0];
      const hq0Text = collectText(hq0Row);
      assert.match(hq0Text, /31\.3 \/ 128 cores/);
      assert.match(hq0Text, /25%/);
      assert.match(hq0Text, /93\.8 \/ 251\.5 GiB/);
      assert.match(hq0Text, /37%/);

      // Derived from cpuCores + cpuPercent and ramTotalBytes + memoryPercent
      const hq1Row = findAll(tree, (n) => n.props["data-t3i-env-row"] === "env-hq1")[0];
      const hq1Text = collectText(hq1Row);
      assert.match(hq1Text, /32 \/ 64 cores/);
      assert.match(hq1Text, /32 \/ 128 GiB/);

      // Transient poll errors retain last-known-good metrics and show stale badge
      shouldFail = true;
      await adapter.refresh();
      await adapter.refresh();
      await adapter.refresh();

      const staleTree = PersistentEnvironmentsPanel();
      assert.equal(staleTree.props["data-t3i-env-telemetry-stale"], "true");
      const staleBadges = findAll(staleTree, (n) => n.props["data-t3i-env-stale-badge"] === "true");
      assert.equal(staleBadges.length, 1);
      assert.match(staleBadges[0].props.title, /Showing last-known-good metrics/);

      const staleHq0 = findAll(staleTree, (n) => n.props["data-t3i-env-row"] === "env-hq0")[0];
      assert.match(collectText(staleHq0), /31\.3 \/ 128 cores/);
      assert.match(collectText(staleHq0), /93\.8 \/ 251\.5 GiB/);
    } finally {
      for (const fn of cleanups) fn();
      rtStore.stop();
    }
  });

  test("mo-k41ts8: CPU and RAM detail text is inline hover-reveal between bar and percentage with equal gap and zero extra gap when hidden", () => {
    const { React, jsx, jsxs } = makeFakeReact();
    const storage = makeMemoryStorage({ [STORAGE_KEY_OPEN]: "true" });
    const controller = createDrawerStateController(storage);

    const GIB = 1024 ** 3;
    const telemetryMap = extractEnvironmentTelemetryMap({
      nodes: {
        hq0: {
          cpuPercent: 24.5,
          cpuUsedMillicores: 31300,
          cpuLimitMillicores: 128000,
          memoryPercent: 37.3,
          memoryUsedBytes: Math.round(93.8 * GIB),
          memoryLimitBytes: Math.round(251.5 * GIB),
          disks: [
            {
              mountpoint: "/home/Storage/Projects/repositories",
              usedBytes: 180 * GIB,
              availableBytes: 320 * GIB,
              totalBytes: 500 * GIB,
              percent: 36,
            },
          ],
        },
      },
    });
    const fakeStore = {
      getSnapshot: () => telemetryMap,
      subscribe: () => () => {},
      refresh: async () => telemetryMap,
    };

    const { PersistentEnvironmentsPanel } = createEnvironmentsDrawerComponents({
      React,
      jsx,
      jsxs,
      useEnvironments: () => ({
        environments: [
          {
            environmentId: "env-hq0",
            label: "hq0",
            displayUrl: "https://t3.hq0.dynacom.dev",
            entry: { enabled: true, target: { _tag: "BearerConnectionTarget", connectionId: "remote:hq0" } },
            connection: { phase: "connected" },
          },
        ],
      }),
      usePrimaryEnvironmentId: () => "env-local",
      controller,
      telemetryStore: fakeStore,
    });

    const tree = PersistentEnvironmentsPanel();
    const hq0Row = findAll(tree, (n) => n.props["data-t3i-env-row"] === "env-hq0")[0];
    assert.ok(hq0Row);

    const metrics = findAll(hq0Row, (n) => n.props["data-t3i-env-metric"] !== undefined);
    assert.deepEqual(
      metrics.map((m) => m.props["data-t3i-env-metric"]),
      ["cpu", "ram", "disk-home-storage-projects-repositories"],
    );

    // CPU and RAM use inline hover-reveal between bar and percentage
    for (const [metricGroup, expectedId, expectedDetail] of [
      [metrics[0], "cpu", "31.3 / 128 cores"],
      [metrics[1], "ram", "93.8 / 251.5 GiB"],
    ]) {
      assert.match(metricGroup.props.className, /t3i-env-drawer__metric-group--inline/);
      assert.equal(metricGroup.props.tabIndex, 0);
      assert.match(metricGroup.props.title, new RegExp(expectedDetail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

      // No stacked below-bar detail for CPU/RAM
      const stackedDetails = findAll(metricGroup, (n) =>
        typeof n.props.className === "string" && n.props.className.split(/\s+/).includes("t3i-env-drawer__metric-detail"));
      assert.equal(stackedDetails.length, 0);

      // Exact inline order: [label, track, inline-detail, value]
      const row = findAll(metricGroup, (n) => n.props.className === "t3i-env-drawer__metric")[0];
      assert.ok(row);
      const children = Array.isArray(row.props.children) ? row.props.children.filter(Boolean) : [row.props.children];
      assert.equal(children.length, 4);
      assert.match(children[0].props.className, /t3i-env-drawer__metric-label/);
      assert.match(children[1].props.className, /t3i-env-drawer__metric-track/);
      assert.equal(children[2].props.className, "t3i-env-drawer__metric-inline-detail");
      assert.equal(children[2].props["data-t3i-env-metric-detail"], expectedId);
      assert.equal(children[2].props.children, expectedDetail);
      assert.equal(children[3].props.className, "t3i-env-drawer__metric-value");
    }

    // Disk bar keeps stacked below-bar detail unchanged
    const diskBar = metrics[2];
    assert.doesNotMatch(diskBar.props.className, /t3i-env-drawer__metric-group--inline/);
    assert.equal(diskBar.props.tabIndex, undefined);
    const diskStackedDetails = findAll(diskBar, (n) => n.props.className === "t3i-env-drawer__metric-detail");
    assert.equal(diskStackedDetails.length, 1);
    const diskInlineDetails = findAll(diskBar, (n) => n.props.className === "t3i-env-drawer__metric-inline-detail");
    assert.equal(diskInlineDetails.length, 0);

    // CSS contract: hidden by default with zero double-gap, per-row hover/focus-visible reveals
    // detail with equal spacing on both sides and smooth reduced-motion-safe transition.
    const css = readFileSync(new URL("../src/environments-drawer.css", import.meta.url), "utf8");
    assert.match(css, /\.t3i-env-drawer__metric\s*\{[^}]*--t3i-env-metric-gap:\s*6px;/);
    assert.match(css, /\.t3i-env-drawer__metric\s*\{[^}]*gap:\s*var\(--t3i-env-metric-gap\);/);
    assert.match(
      css,
      /\.t3i-env-drawer__metric-inline-detail\s*\{[^}]*max-width:\s*0;[^}]*margin-left:\s*calc\(var\(--t3i-env-metric-gap\)\s*\*\s*-1\);[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;[^}]*opacity:\s*0;[^}]*pointer-events:\s*none;/,
    );
    assert.match(css, /\.t3i-env-drawer__metric-inline-detail\s*\{[^}]*transition:\s*max-width\s+160ms\s+ease,\s*opacity\s+160ms\s+ease,\s*margin-left\s+160ms\s+ease;/);
    assert.match(
      css,
      /\.t3i-env-drawer__metric-group--inline:hover\s+\.t3i-env-drawer__metric-inline-detail,\s*\.t3i-env-drawer__metric-group--inline:focus-visible\s+\.t3i-env-drawer__metric-inline-detail\s*\{[^}]*max-width:\s*140px;[^}]*opacity:\s*0\.76;[^}]*margin-left:\s*0;/,
    );
    assert.doesNotMatch(
      css,
      /\.t3i-env-drawer__metric-group--inline:focus-within/,
      ":focus-within must not reveal inline detail (keeps row stuck open after click)",
    );
    assert.match(
      css,
      /\.t3i-env-drawer__metric-group--inline:hover\s+\.t3i-env-drawer__metric-value,\s*\.t3i-env-drawer__metric-group--inline:focus-visible\s+\.t3i-env-drawer__metric-value\s*\{[^}]*flex:\s*0\s+0\s+auto;[^}]*min-width:\s*0;/,
      "percentage box must hug digits on hover/focus-visible so visible gaps match 6px",
    );
    assert.match(
      css,
      /\.t3i-env-drawer__metric-group--inline:focus-visible\s*\{[^}]*outline-offset:\s*-(?:1|1\.5|2)px;/,
      "negative outline-offset prevents focus ring clipping under overflow-x: clip",
    );
    assert.match(css, /\.t3i-env-drawer__metric-group--inline\s+\.t3i-env-drawer__metric-track\s*\{[^}]*min-width:\s*24px;/);
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.t3i-env-drawer__metric-inline-detail\s*\{[^}]*transition:\s*none;/);
  });
});
