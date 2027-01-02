import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  AGENT_ORCHESTRATOR_SCHEMA_ID,
  buildInspectorModelView,
  createOrchestratorTelemetryStore,
  extractAgentOrchestratorSpecV1,
  getOrchestratorProviderSvgSpec,
  mergeOrchestratorTelemetry,
  normalizeStance,
  resolveOrchestratorLocale,
  resolveOrchestratorProvider,
  splitAssistantOrchestratorBlocks,
  validateAgentOrchestratorSpecV1,
} from "../src/agent-orchestrator-core.mjs";

import {
  createAgentOrchestratorRenderer,
  enhanceAgentOrchestratorElements,
  installAgentOrchestratorObserver,
} from "../src/agent-orchestrator-renderer.mjs";

// Minimal pure-JS DOM stub enforcing ZERO innerHTML usage.
class StubNode {
  constructor(nodeType, nodeName) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.parentNode = null;
    this.childNodes = [];
    this.ownerDocument = null;
  }
  get parentElement() {
    return this.parentNode?.nodeType === 1 ? this.parentNode : null;
  }
  get firstChild() {
    return this.childNodes[0] ?? null;
  }
  appendChild(child) {
    if (child.nodeType === 11) {
      for (const grand of [...child.childNodes]) this.appendChild(grand);
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(newChild, refChild) {
    if (newChild.nodeType === 11) {
      for (const grand of [...newChild.childNodes]) this.insertBefore(grand, refChild);
      return newChild;
    }
    if (newChild.parentNode) newChild.parentNode.removeChild(newChild);
    const idx = this.childNodes.indexOf(refChild);
    if (idx === -1) return this.appendChild(newChild);
    newChild.parentNode = this;
    newChild.ownerDocument = this.ownerDocument;
    this.childNodes.splice(idx, 0, newChild);
    return newChild;
  }
  removeChild(child) {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  get textContent() {
    if (this.nodeType === 3) return this._text;
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(val) {
    if (this.nodeType === 3) {
      this._text = String(val ?? "");
      return;
    }
    this.childNodes = [];
    const text = String(val ?? "");
    if (text.length > 0) {
      const t = new StubText(text);
      t.ownerDocument = this.ownerDocument;
      t.parentNode = this;
      this.childNodes.push(t);
    }
  }
}

class StubText extends StubNode {
  constructor(text) {
    super(3, "#text");
    this._text = String(text ?? "");
  }
}

class StubFragment extends StubNode {
  constructor() {
    super(11, "#document-fragment");
  }
}

class StubElement extends StubNode {
  constructor(tagName, namespaceURI = null) {
    super(1, tagName.toUpperCase());
    this.tagName = tagName;
    this.namespaceURI = namespaceURI;
    this.attributes = new Map();
    this.style = {
      _props: new Map(),
      setProperty(k, v) {
        this._props.set(k, String(v));
      },
      getPropertyValue(k) {
        return this._props.get(k) ?? "";
      },
    };
    this._listeners = new Map();
  }
  get innerHTML() {
    throw new Error("innerHTML MUST never be read by agent-orchestrator-renderer");
  }
  set innerHTML(_v) {
    throw new Error("innerHTML MUST never be written by agent-orchestrator-renderer");
  }
  get className() {
    return this.attributes.get("class") ?? "";
  }
  set className(val) {
    this.attributes.set("class", String(val));
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  get isConnected() {
    let cur = this;
    while (cur) {
      if (this.ownerDocument && cur === this.ownerDocument.body) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(type, fn, opts) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
    if (opts?.signal) {
      opts.signal.addEventListener("abort", () => {
        const arr = this._listeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx !== -1) arr.splice(idx, 1);
      }, { once: true });
    }
  }
  click() {
    const fns = [...(this._listeners.get("click") ?? [])];
    const ev = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    for (const fn of fns) fn(ev);
    return ev;
  }
  matches(selector) {
    return selector.split(",").map((s) => s.trim()).some((part) => matchesSimpleSelector(this, part));
  }
  closest(selector) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(selector) {
    const results = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (child.matches(selector)) results.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return results;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchesSimpleSelector(el, selector) {
  if (!selector) return false;
  if (selector.startsWith(".")) {
    const cls = selector.slice(1);
    return el.className.split(/\s+/).includes(cls);
  }
  if (selector.startsWith("[") && selector.endsWith("]")) {
    const parts = selector.match(/\[[^\]]+\]/g);
    if (!parts || parts.join("") !== selector) return false;
    return parts.every((part) => {
      const inner = part.slice(1, -1);
      const eq = inner.indexOf("=");
      if (eq === -1) return el.getAttribute(inner) !== null;
      const key = inner.slice(0, eq);
      const val = inner.slice(eq + 1).replace(/^["']|["']$/g, "");
      return el.getAttribute(key) === val;
    });
  }
  return el.tagName.toLowerCase() === selector.toLowerCase();
}

function createStubDocument(lang = "en-GB") {
  const doc = {
    documentElement: { lang },
    createElement(tag) {
      const el = new StubElement(tag);
      el.ownerDocument = doc;
      return el;
    },
    createElementNS(ns, tag) {
      const el = new StubElement(tag, ns);
      el.ownerDocument = doc;
      return el;
    },
    createTextNode(text) {
      const t = new StubText(text);
      t.ownerDocument = doc;
      return t;
    },
    createDocumentFragment() {
      const frag = new StubFragment();
      frag.ownerDocument = doc;
      return frag;
    },
  };
  doc.body = doc.createElement("body");
  return doc;
}

function makeSampleRunSpec(overrides = {}) {
  return {
    schema: AGENT_ORCHESTRATOR_SCHEMA_ID,
    runId: "cnpg-failover-audit",
    status: "done",
    prompt: "Run a 4-model audit on yesterday's CloudNativePG switchover stall, arbitrate conflicting causes across rounds, and return a consensus fix list.",
    models: [
      {
        id: "claude",
        provider: "claude",
        model: "Claude Opus 5.6",
        short: "Claude",
        threadId: "thr-claude-1",
        environmentId: "hq0",
        title: "Failover lease timing",
        status: "done",
        durationMs: 7800,
        toolCallCount: 4,
        summary: "CNPG lease expiry aligns with 15s stall window.",
        tokens: 27200,
        costUsd: 0.066,
        findings: [
          { title: "Lease renewal", text: "Primary lease held for 15s before fencing.", evidence: "cnpg-events.log:84" },
        ],
        toolTrace: [
          { title: "kubectl_events --ns databases", detail: "Found 15s lease transition gap", durationMs: 1400 },
        ],
      },
      {
        id: "codex",
        provider: "codex",
        model: "GPT-6.3 Astra",
        short: "GPT-6.3",
        threadId: "thr-codex-1",
        environmentId: "hq0",
        title: "Pool saturation",
        status: "done",
        durationMs: 7400,
        toolCallCount: 5,
        summary: "default_pool_size=24 exhausts during switchover.",
        tokens: 25600,
        costUsd: 0.055,
        findings: [
          { title: "Pool ceiling", text: "cl_waiting peaked at 61 during switchover.", evidence: "pgbouncer_stats" },
        ],
        toolTrace: [
          { title: "pgbouncer_stats --window 15m", detail: "cl_waiting peaked at 61 · default_pool_size=24", durationMs: 1800 },
        ],
      },
      {
        id: "gemini",
        provider: "gemini",
        model: "Gemini 4 Neon",
        short: "Gemini",
        threadId: "thr-gemini-1",
        environmentId: "hq1",
        title: "Retry & drain paths",
        status: "done",
        durationMs: 8100,
        toolCallCount: 4,
        summary: "SIGTERM drain cuts in-flight queries at 15s.",
        tokens: 23800,
        costUsd: 0.035,
      },
      {
        id: "grok",
        provider: "grok",
        model: "Grok 4",
        short: "Grok",
        threadId: "thr-grok-1",
        environmentId: "hq1",
        title: "WAL & checkpoints",
        status: "done",
        durationMs: 6900,
        toolCallCount: 3,
        summary: "Checkpoint I/O adds 1.9s replay lag on replica.",
        tokens: 23200,
        costUsd: 0.025,
      },
    ],
    rounds: [
      {
        round: 1,
        title: "Peer critique",
        busMeta: "3-peer cross-feed · 3/4 aligned",
        alignedCount: 3,
        totalCount: 4,
        entries: [
          {
            modelId: "claude",
            stance: "adopted",
            summary: "Adopted PgBouncer pool cap; challenged 15s drain",
            durationMs: 3400,
            tokens: 11200,
            costUsd: 0.018,
            peerInputs: 3,
          },
          {
            modelId: "codex",
            stance: "revised",
            summary: "Kept pool=48; added 10s reserve pool timeout",
            detail: "**Held pool sizing, challenged by Gemini on drain.** Retained `default_pool_size=48` and added 10s reserve pool; held 15s drain pending write-drop trace.",
            durationMs: 3100,
            tokens: 10600,
            costUsd: 0.016,
            peerInputs: 3,
            diff: [
              { kind: "add", sign: "+", text: "default_pool_size = 48, reserve = 10s", meta: "4/4 agree" },
              { kind: "del", sign: "~", text: "preStop drain = 15s (challenged)", meta: "Gemini dissent" },
            ],
          },
          {
            modelId: "gemini",
            stance: "dissent",
            summary: "Held 25s preStop drain; cited 4 dropped writes",
            durationMs: 3800,
            tokens: 11800,
            costUsd: 0.014,
            peerInputs: 3,
          },
          {
            modelId: "grok",
            stance: "confirmed",
            summary: "Confirmed 1.9s WAL replay lag compounds stall",
            durationMs: 2900,
            tokens: 9400,
            costUsd: 0.011,
            peerInputs: 3,
          },
        ],
      },
      {
        round: 2,
        title: "Drain window rebuttal",
        busMeta: "Drain rebuttal",
        busOutcome: "4/4 consensus · 1.9s",
        alignedCount: 4,
        totalCount: 4,
        compact: true,
        entries: [
          { modelId: "claude", stance: "aligned", summary: "Adopted 25s preStop drain", durationMs: 1900 },
          {
            modelId: "codex",
            stance: "revised",
            summary: "Synced pool=48 + 25s drain",
            durationMs: 1900,
            exchanges: [
              {
                provider: "gemini",
                model: "Gemini 4 Neon",
                tag: "R1 Dissent → Evidence",
                tone: "amber",
                text: "Shared `vm-trace #4819`: 4 long writes ran 17–22s during failover and aborted at the 15s `preStop` cutoff.",
              },
              {
                provider: "codex",
                model: "GPT-6.3 Astra · Revision",
                tag: "Revised → Aligned",
                tone: "blue",
                text: "Accepted 25s `preStop` drain and matched PgBouncer `server_idle_timeout`. Logged dissent on WAL checkpoint spread as optional.",
              },
            ],
            diff: [
              { kind: "del", sign: "-", text: "preStop.exec.sleep: 15s", meta: "R1 stance" },
              { kind: "add", sign: "+", text: "preStop.exec.sleep: 25s", meta: "R2 aligned" },
              { kind: "warn", sign: "!", text: "checkpoint_completion_target: 0.9", meta: "Optional (3/4)" },
            ],
            toolTrace: [
              { kind: "exchange", title: "Ingested 3 peer dossiers (R1 → R2)", detail: "Claude, Gemini, Grok · Published 25s drain revision", durationMs: 5000 },
            ],
          },
          { modelId: "gemini", stance: "resolved", summary: "Dissent merged into plan", durationMs: 1900 },
          { modelId: "grok", stance: "confirmed", summary: "WAL replay under 0.8s", durationMs: 1900 },
        ],
      },
    ],
    agreementMatrix: [
      {
        finding: "PgBouncer default_pool_size → 48",
        shortFinding: "Pool size → 48",
        cells: ["adopted", "agree", "agree", "agree"],
      },
      {
        finding: "Graceful preStop drain → 25s",
        shortFinding: "preStop drain → 25s",
        cells: ["revised", "revised", "adopted", "agree"],
      },
      {
        finding: "WAL checkpoint spread < 0.8s",
        shortFinding: "WAL spread < 0.8s",
        cells: ["agree", "dissent", "agree", "adopted"],
      },
    ],
    consensus: {
      summary: "PgBouncer saturates before the pod drain completes. All four models agree on raising the pool limit and extending the drain window; three of four also recommend spreading replica WAL checkpoints:",
      bullets: [
        { title: "Pool capacity", text: "Raise PgBouncer `default_pool_size` from 24 to 48 with a 10s reserve pool timeout." },
        { title: "Graceful drain", text: "Extend `preStop` drain from 15s to 25s after Round 2 evidence showed 4 aborted writes at 17–22s." },
        { title: "WAL replay lag", text: "Tighten replica checkpoint spread to hold replay lag under 0.8s (marked optional by GPT-6.3)." },
      ],
    },
    metrics: {
      wallTimeMs: 14200,
      speedup: 2.8,
    },
    ...overrides,
  };
}

test("validateAgentOrchestratorSpecV1 validates valid payloads, strips Lead fields, and rejects malformed input", () => {
  const withLead = { ...makeSampleRunSpec(), lead: "claude", leadProvider: "anthropic" };
  const res = validateAgentOrchestratorSpecV1(withLead);
  assert.equal(res.ok, true);
  assert.equal(res.value.models.length, 4);
  assert.equal(res.value.rounds.length, 2);
  assert.equal(res.value.agreementMatrix.length, 3);
  assert.equal("lead" in res.value, false);
  assert.equal("leadProvider" in res.value, false);

  assert.equal(validateAgentOrchestratorSpecV1(null).ok, false);
  assert.equal(validateAgentOrchestratorSpecV1({ schema: "wrong.v1", models: [] }).ok, false);
  assert.equal(validateAgentOrchestratorSpecV1({ schema: AGENT_ORCHESTRATOR_SCHEMA_ID, models: [] }).ok, false);
});

test("splitAssistantOrchestratorBlocks extracts fenced t3.agent_orchestrator.v1 blocks without disturbing normal fences", () => {
  const specJson = JSON.stringify(makeSampleRunSpec());
  const md = [
    "Here is the parallel audit:",
    "",
    "```t3.agent_orchestrator.v1",
    specJson,
    "```",
    "",
    "```bash",
    "echo unchanged",
    "```",
  ].join("\n");

  const blocks = splitAssistantOrchestratorBlocks(md);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].kind, "markdown");
  assert.equal(blocks[1].kind, "orchestrator");
  assert.equal(blocks[1].spec.runId, "cnpg-failover-audit");
  assert.equal(blocks[2].kind, "markdown");
  assert.match(blocks[2].text, /echo unchanged/);
});

test("resolveOrchestratorProvider and SVG descriptors cover Claude, Codex, Gemini, Grok, GLM", () => {
  for (const [input, expected] of [
    ["anthropic", "claude"],
    ["Claude Opus 5.6", "claude"],
    ["openai", "codex"],
    ["GPT-6.3 Astra", "codex"],
    ["google", "gemini"],
    ["Gemini 4 Neon", "gemini"],
    ["xai", "grok"],
    ["Grok 4", "grok"],
    ["z.ai", "glm"],
    ["GLM-5", "glm"],
  ]) {
    assert.equal(resolveOrchestratorProvider(input), expected);
    const svg = getOrchestratorProviderSvgSpec(input);
    assert.ok(svg.paths.length >= 1);
  }
  assert.ok(getOrchestratorProviderSvgSpec("gemini").gradient);
});

test("mergeOrchestratorTelemetry overlays live threadShells and projectedSubagents and falls back to snapshot", () => {
  const spec = extractAgentOrchestratorSpecV1(makeSampleRunSpec({
    status: "running",
    startedAt: "2027-01-02T12:00:00Z",
    models: [
      { id: "claude", provider: "claude", model: "Claude Opus 5.6", threadId: "thr-claude-1", environmentId: "hq0", status: "running", durationMs: 1000 },
      { id: "codex", provider: "codex", model: "GPT-6.3 Astra", threadId: "thr-codex-1", environmentId: "hq0", status: "done", durationMs: 7400 },
    ],
    rounds: [],
    agreementMatrix: [],
  }));

  const merged = mergeOrchestratorTelemetry(
    spec,
    {
      threadShells: [
        {
          id: "thr-claude-1",
          environmentId: "hq0",
          isWorking: true,
          currentActivity: "Inspecting CNPG lease metrics",
          latestRun: {
            status: "running",
            startedAt: "2027-01-02T12:00:00Z",
            usage: { totalTokens: 14500, costUsd: 0.032 },
          },
        },
      ],
      projectedSubagents: [],
    },
    Date.parse("2027-01-02T12:00:09Z"),
  );

  assert.equal(merged.status, "running");
  assert.equal(merged.hasLiveTelemetry, true);
  assert.equal(merged.models[0].status, "running");
  assert.equal(merged.models[0].statusText, "Inspecting CNPG lease metrics");
  assert.equal(merged.models[0].durationLabel, "9.0s");
  assert.equal(merged.models[0].tokensLabel, "14.5k");
  assert.equal(merged.models[0].costLabel, "$0.032");
  // Unmatched completed model falls back cleanly to snapshot data.
  assert.equal(merged.models[1].status, "done");
  assert.equal(merged.models[1].durationLabel, "7.4s");
});

test("Desktop renderer renders borderless flow, zero Lead agent, collapsed Prompt/Metrics, Agreement Matrix, and interactive Inspector", () => {
  const doc = createStubDocument("en-GB");
  const openedThreads = [];
  const store = createOrchestratorTelemetryStore();
  const ctrl = createAgentOrchestratorRenderer({
    document: doc,
    window: { innerWidth: 1280, addEventListener() {} },
    mode: "desktop",
    inspectorMode: "split",
    telemetryStore: store,
    onOpenThread: (target) => openedThreads.push(target),
  });
  doc.body.appendChild(ctrl.element);

  const ok = ctrl.update(makeSampleRunSpec());
  assert.equal(ok, true);

  // Borderless flow, zero Lead agent, zero Copy summary button
  const fullText = ctrl.element.textContent;
  assert.match(fullText, /Parallel investigation/);
  assert.match(fullText, /Arbitration \(2 rounds\)/);
  assert.match(fullText, /Consensus/);
  assert.match(fullText, /PgBouncer saturates before the pod drain completes/);
  assert.match(fullText, /Finished/);
  assert.match(fullText, /14\.2s/);
  assert.match(fullText, /4 models/);
  assert.doesNotMatch(fullText, /\bLead\b/);
  assert.doesNotMatch(fullText, /Copy summary/i);

  // Prompt starts collapsed, expands on click
  assert.equal(ctrl.element.querySelector("[data-t3-ao-prompt-body]"), null);
  ctrl.element.querySelector("[data-t3-ao-prompt-toggle]").click();
  assert.ok(ctrl.element.querySelector("[data-t3-ao-prompt-body]"));

  // Metrics start collapsed, expand on click showing speedup & tokens
  assert.equal(ctrl.element.querySelector("[data-t3-ao-metrics-detail]"), null);
  ctrl.element.querySelector("[data-t3-ao-metrics-toggle]").click();
  const metricsDetail = ctrl.element.querySelector("[data-t3-ao-metrics-detail]");
  assert.ok(metricsDetail);
  assert.match(metricsDetail.textContent, /2\.8x/);

  // Clicking Codex Round 1 card opens Inspector on Arbitration tab with Round 1 -> Round 2 diff
  const codexR1 = ctrl.element.querySelector('[data-ao-stage="r1"][data-ao-lane-id="codex"]');
  assert.ok(codexR1);
  codexR1.click();
  const inspector = ctrl.element.querySelector("[data-t3-ao-inspector]");
  assert.ok(inspector);
  assert.equal(inspector.getAttribute("data-t3-ao-inspector-model"), "codex");
  assert.match(inspector.textContent, /GPT-6\.3 Astra/);
  assert.match(inspector.textContent, /preStop\.exec\.sleep: 25s/);

  // Switch to Findings and Tool trace tabs
  ctrl.element.querySelector('[data-t3-ao-tab="findings"]').click();
  assert.match(ctrl.element.querySelector("[data-t3-ao-inspector]").textContent, /cl_waiting peaked at 61/);
  ctrl.element.querySelector('[data-t3-ao-tab="tools"]').click();
  assert.match(ctrl.element.querySelector("[data-t3-ao-inspector]").textContent, /pgbouncer_stats --window 15m/);

  // Open linked thread button dispatches onOpenThread
  ctrl.element.querySelector("[data-t3-ao-open-thread]").click();
  assert.deepEqual(openedThreads, [{ environmentId: "hq0", threadId: "thr-codex-1" }]);

  // Close inspector
  ctrl.element.querySelector("[data-t3-ao-inspector-close]").click();
  assert.equal(ctrl.element.querySelector("[data-t3-ao-inspector]"), null);

  ctrl.destroy();
});

test("Mobile renderer renders vertical stack, round switcher, and full-screen modal inspector", () => {
  const doc = createStubDocument("en-GB");
  const ctrl = createAgentOrchestratorRenderer({
    document: doc,
    window: { innerWidth: 390, addEventListener() {} },
    mode: "mobile",
    inspectorMode: "mobile",
  });
  doc.body.appendChild(ctrl.element);
  ctrl.update(makeSampleRunSpec());

  assert.match(ctrl.element.className, /\bis-mobile\b/);
  // Round switcher switches from R1 to R2 in vertical stack
  const r2Pill = ctrl.element.querySelector('[data-t3-ao-mobile-round="2"]');
  assert.ok(r2Pill);
  r2Pill.click();
  assert.equal(ctrl.getState().mobileRoundIndex, 1);
  assert.ok(ctrl.element.querySelector('[data-ao-stage="r2"]'));

  // Clicking a card opens full-screen mobile inspector with back button
  ctrl.element.querySelector('[data-ao-stage="s1"][data-ao-lane-id="claude"]').click();
  const modal = ctrl.element.querySelector('[data-t3-ao-inspector-mode="mobile"]');
  assert.ok(modal);
  const backBtn = modal.querySelector("[data-t3-ao-inspector-back]");
  assert.ok(backBtn);
  backBtn.click();
  assert.equal(ctrl.element.querySelector("[data-t3-ao-inspector]"), null);

  ctrl.destroy();
});

test("XSS safety: untrusted HTML/script strings render strictly as inert text without innerHTML", () => {
  const doc = createStubDocument("en-GB");
  const xssPayload = '<img src=x onerror="alert(1)"><script>window.__pwned=1</script>';
  const spec = makeSampleRunSpec({
    prompt: xssPayload,
    consensus: {
      summary: `Safe prose with ${xssPayload} and \`${xssPayload}\``,
      bullets: [{ title: xssPayload, text: xssPayload }],
    },
  });
  const ctrl = createAgentOrchestratorRenderer({
    document: doc,
    window: { innerWidth: 1280, addEventListener() {} },
    mode: "desktop",
  });
  doc.body.appendChild(ctrl.element);
  // StubElement throws if innerHTML is ever read or written!
  assert.doesNotThrow(() => ctrl.update(spec));
  assert.equal(ctrl.element.querySelector("script"), null);
  assert.equal(ctrl.element.querySelector("img"), null);
  assert.ok(ctrl.element.textContent.includes("<script>window.__pwned=1</script>"));
  ctrl.destroy();
});

test("i18n supports en-GB and th locales across stage header, stances, matrix, and inspector", () => {
  assert.equal(resolveOrchestratorLocale("th-TH"), "th");
  assert.equal(resolveOrchestratorLocale("en-GB"), "en-GB");
  assert.equal(normalizeStance("revised", "th").label, "ปรับแก้");
  assert.equal(normalizeStance("dissent", "th").label, "เห็นต่าง");

  const doc = createStubDocument("th");
  const ctrl = createAgentOrchestratorRenderer({
    document: doc,
    window: { innerWidth: 1280, addEventListener() {} },
    mode: "desktop",
    locale: "th",
    initialInspectorOpen: false,
    initialModelId: "codex",
  });
  doc.body.appendChild(ctrl.element);
  ctrl.update(makeSampleRunSpec());

  const closedText = ctrl.element.textContent;
  assert.match(closedText, /สำรวจแบบขนาน/);
  assert.match(closedText, /อนุญาโตตุลาการ \(2 รอบ\)/);
  assert.match(closedText, /ข้อสรุปร่วม/);
  assert.match(closedText, /ประเด็นที่พบ/);
  assert.match(closedText, /เสร็จสิ้น/);
  assert.match(closedText, /ปรับแก้/);

  ctrl.openInspector("codex", "arbitration");
  const openText = ctrl.element.textContent;
  assert.match(openText, /ขนาน/);
  assert.match(openText, /บันทึกเครื่องมือ/);
  assert.match(openText, /ความแตกต่าง รอบ 1 → รอบ 2/);

  const view = buildInspectorModelView(extractAgentOrchestratorSpecV1(makeSampleRunSpec()), "codex", "th");
  assert.equal(view.locale, "th");
  assert.equal(view.latestStance.label, "ปรับแก้");
  ctrl.destroy();
});

test("enhanceAgentOrchestratorElements mounts inline in chat timeline, skips bottom pill, and preserves source node", () => {
  const doc = createStubDocument("en-GB");

  // 1. Valid chat message <pre>
  const article = doc.createElement("article");
  const pre = doc.createElement("pre");
  pre.textContent = JSON.stringify(makeSampleRunSpec());
  article.appendChild(pre);
  doc.body.appendChild(article);

  // 2. Bottom pill container MUST NEVER mount orchestrator
  const pill = doc.createElement("div");
  pill.className = "t3-native-bottom-pill";
  const pillPre = doc.createElement("pre");
  pillPre.textContent = JSON.stringify(makeSampleRunSpec());
  pill.appendChild(pillPre);
  doc.body.appendChild(pill);

  const mounted = enhanceAgentOrchestratorElements(doc.body, {
    document: doc,
    window: { innerWidth: 1280, addEventListener() {} },
  });
  assert.equal(mounted.length, 1);
  assert.equal(pre.getAttribute("data-t3-ao-source-hidden"), "true");
  assert.equal(pre.parentNode, article);
  assert.equal(pill.querySelector(".t3-ao-mount"), null);

  // Idempotent on second pass
  const again = enhanceAgentOrchestratorElements(doc.body, {
    document: doc,
    window: { innerWidth: 1280, addEventListener() {} },
  });
  assert.equal(again.length, 0);

  for (const c of mounted) c.destroy();
});

test("installAgentOrchestratorObserver prunes mounted view when React removes source node", () => {
  const doc = createStubDocument("en-GB");
  let observerCb = null;
  class FakeMO {
    constructor(cb) {
      observerCb = cb;
    }
    observe() {}
    disconnect() {}
  }

  const article = doc.createElement("article");
  const pre = doc.createElement("pre");
  pre.textContent = JSON.stringify(makeSampleRunSpec());
  article.appendChild(pre);
  doc.body.appendChild(article);

  const dispose = installAgentOrchestratorObserver({
    document: doc,
    window: {
      innerWidth: 1280,
      MutationObserver: FakeMO,
      requestAnimationFrame: (fn) => { fn(); return 1; },
      cancelAnimationFrame() {},
      addEventListener() {},
    },
  });

  assert.ok(article.querySelector(".t3-ao-mount"));
  // Simulate React removing <pre> during unmount/reconciliation
  article.removeChild(pre);
  observerCb([{ type: "childList", target: article, removedNodes: [pre], addedNodes: [] }]);
  assert.equal(article.querySelector(".t3-ao-mount"), null);

  dispose();
});

test("CSS invariants: zero thick left accent borders (3px/4px) and overflow-x: clip enforced", () => {
  const cssPath = path.resolve(import.meta.dirname, "../src/agent-orchestrator.css");
  const css = fs.readFileSync(cssPath, "utf8");
  assert.doesNotMatch(css, /border-left\s*:\s*[34]px/i);
  assert.doesNotMatch(css, /border-left-width\s*:\s*[34]px/i);
  assert.match(css, /overflow-x:\s*clip/);
  assert.match(css, /min-width:\s*0/);
});
