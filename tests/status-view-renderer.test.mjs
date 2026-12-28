import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  STATUS_VIEW_SCHEMA_ID,
  createStatusViewRenderer,
  enhanceStatusViewElements,
  extractStatusViewSpecV1,
  installStatusViewObserver,
  isSafeStatusViewHttpUrl,
  validateStatusViewSpecV1,
} from "../src/status-view-renderer.mjs";

// Minimal pure-JS DOM stub (zero external dependencies, matches repo test style).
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
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(newChild, refChild) {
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
  get data() {
    return this._text;
  }
  get length() {
    return this._text.length;
  }
  set data(value) {
    this._text = String(value ?? "");
  }
}

class StubElement extends StubNode {
  constructor(tagName, namespaceURI = null) {
    super(1, tagName.toUpperCase());
    this.tagName = tagName;
    this.namespaceURI = namespaceURI;
    this.attributes = new Map();
    this.style = {};
    this._listeners = new Map();
    this._innerHTMLWrites = 0;
  }
  get innerHTML() {
    throw new Error("innerHTML should not be read");
  }
  set innerHTML(_v) {
    this._innerHTMLWrites += 1;
    throw new Error("innerHTML MUST never be used by status-view-renderer");
  }
  get className() {
    return this.attributes.get("class") ?? "";
  }
  set className(val) {
    this.attributes.set("class", String(val));
  }
  get type() {
    return this.attributes.get("type") ?? "";
  }
  set type(val) {
    this.attributes.set("type", String(val));
  }
  get title() {
    return this.attributes.get("title") ?? "";
  }
  set title(val) {
    this.attributes.set("title", String(val));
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
  focus() {
    if (this.ownerDocument) {
      this.ownerDocument.activeElement = this;
    }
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
    const fns = this._listeners.get("click") ?? [];
    const ev = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    for (const fn of fns) fn(ev);
    return ev;
  }
  closest(selector) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (matchesSimpleSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(selector) {
    const results = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (matchesSimpleSelector(child, selector)) results.push(child);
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
  if (selector.startsWith(".")) {
    const cls = selector.slice(1);
    return el.className.split(/\s+/).includes(cls);
  }
  if (selector.startsWith("[") && selector.endsWith("]")) {
    const inner = selector.slice(1, -1);
    const eq = inner.indexOf("=");
    if (eq === -1) return el.getAttribute(inner) !== null;
    const key = inner.slice(0, eq);
    const val = inner.slice(eq + 1).replace(/^["']|["']$/g, "");
    return el.getAttribute(key) === val;
  }
  return el.tagName.toLowerCase() === selector.toLowerCase();
}

function createStubDocument() {
  const doc = {
    activeElement: null,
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
  };
  doc.body = doc.createElement("body");
  return doc;
}

function makeDashboardSpec(overrides = {}) {
  return {
    schema: STATUS_VIEW_SCHEMA_ID,
    surface_id: "status-projects-001",
    title: "Workspace Status Breakdown",
    subtitle: "2 projects · active tasks",
    summary: "All critical deliverables on track.",
    query: {
      projects: ["acme/platform", "acme/surfaces"],
      labels: ["a2ui"],
      statuses: ["in_progress", "done"],
      truncated: true,
      total_matching: 42,
    },
    metrics: [
      { id: "m-total", label: "Total items", value: 12, tone: "neutral" },
      { id: "m-done", label: "Completed", value: 8, unit: "tasks", tone: "success", delta: "+3 today" },
    ],
    sections: [
      {
        kind: "tree",
        id: "sec-tree",
        title: "Hierarchy",
        nodes: [
          {
            id: "proj-1",
            ref: "E-7",
            label: "Surface Kit",
            href: "https://example.org/projects/surfaces",
            icon_url: "https://example.org/icons/surfaces.svg",
            thread_link: "t3-thread://v2/hq1/thread-abc",
            status: { value: "in_progress", label: "In Progress", tone: "progress" },
            priority: "P1",
            badges: [{ label: "a2ui", tone: "info" }],
            progress: { done: 8, total: 12, failed: 0, unit: "tasks" },
            meta: "ETA 20:00",
            expanded: true,
            children: [
              {
                id: "task-1",
                ref: "T-7.1",
                label: "Contract & Parity",
                status: { value: "done", label: "Done", tone: "success" },
              },
            ],
          },
        ],
      },
      {
        kind: "table",
        id: "sec-table",
        title: "Issues",
        columns: [
          { id: "title", label: "Issue", sortable: true },
          { id: "status", label: "Status", sortable: true },
          { id: "progress", label: "Progress", align: "end" },
          { id: "updated", label: "Updated", align: "end", sortable: true },
        ],
        rows: [
          {
            id: "row-1",
            href: "https://example.org/issues/1",
            icon_url: "https://example.org/icons/issue.png",
            thread_link: "t3-thread://v2/hq1/thread-row-1",
            cells: {
              title: { kind: "link", label: "Implement StatusView", href: "https://example.org/issues/1" },
              status: { kind: "status", value: "in_progress", label: "In Progress", tone: "progress" },
              progress: { kind: "progress", progress: { done: 3, total: 5, unit: "steps" } },
              updated: { kind: "time", at: "2026-12-27T10:15:00Z", label: "just now" },
            },
          },
          {
            id: "row-2",
            cells: {
              title: "No label time cell",
              status: { kind: "badge", label: "Blocked", tone: "danger" },
              progress: { kind: "progress", progress: { done: 0, total: 4, failed: 2 } },
              updated: { kind: "time", at: "2026-12-26T08:00:00Z" },
            },
          },
        ],
        sort: { column: "title", direction: "asc" },
      },
      {
        kind: "progress",
        id: "sec-progress",
        title: "Delivery Progress",
        items: [
          {
            id: "p-1",
            label: "acme/surfaces",
            action_ref: "open:surfaces",
            progress: {
              done: 8,
              total: 12,
              failed: 1,
              unit: "issues",
              parts: [
                { id: "done", label: "Done", value: 8, tone: "success" },
                { id: "active", label: "In Progress", value: 3, tone: "progress" },
                { id: "blocked", label: "Blocked", value: 1, tone: "danger" },
              ],
            },
          },
        ],
      },
      {
        kind: "chart",
        id: "sec-donut",
        title: "Distribution",
        chart_type: "donut",
        unit: "issues",
        series: [
          {
            id: "dist",
            label: "All",
            points: [
              { label: "Done", value: 8, tone: "success" },
              { label: "Active", value: 4, tone: "progress" },
            ],
          },
        ],
      },
      {
        kind: "chart",
        id: "sec-bar",
        title: "Bar Chart",
        chart_type: "bar",
        series: [{ id: "s1", label: "Count", points: [{ label: "A", value: 3 }, { label: "B", value: 7 }] }],
      },
      {
        kind: "chart",
        id: "sec-stacked",
        title: "Stacked",
        chart_type: "stacked_bar",
        series: [
          { id: "s1", label: "Sprint 1", points: [{ label: "Done", value: 5, tone: "success" }, { label: "Open", value: 2, tone: "warning" }] },
        ],
      },
      {
        kind: "chart",
        id: "sec-spark",
        title: "Sparkline",
        chart_type: "sparkline",
        series: [{ id: "s1", label: "Trend", tone: "info", points: [{ label: "D1", value: 1 }, { label: "D2", value: 4 }, { label: "D3", value: 2 }] }],
      },
    ],
    ...overrides,
  };
}

test("validates embedded parity vectors for agent-surfaces status-view.v1 contract", () => {
  const validSpec = makeDashboardSpec();
  const cases = [
    { name: "full valid dashboard", input: validSpec, expect_ok: true },
    { name: "minimal valid spec", input: { schema: STATUS_VIEW_SCHEMA_ID, surface_id: "s-1", title: "Status", sections: [] }, expect_ok: true },
    { name: "wrong schema", input: { ...validSpec, schema: "agent-surfaces.other.v1" }, expect_ok: false },
    { name: "missing surface_id", input: { schema: STATUS_VIEW_SCHEMA_ID, title: "Status", sections: [] }, expect_ok: false },
    { name: "missing title", input: { schema: STATUS_VIEW_SCHEMA_ID, surface_id: "s-1", sections: [] }, expect_ok: false },
    { name: "non-array sections", input: { schema: STATUS_VIEW_SCHEMA_ID, surface_id: "s-1", title: "Status", sections: {} }, expect_ok: false },
    { name: "invalid section kind", input: { schema: STATUS_VIEW_SCHEMA_ID, surface_id: "s-1", title: "Status", sections: [{ id: "x", kind: "unknown" }] }, expect_ok: false },
    {
      name: "unsafe javascript href rejected",
      input: makeDashboardSpec({
        sections: [{ kind: "table", id: "t1", columns: [{ id: "a", label: "A" }], rows: [{ id: "r1", cells: { a: { kind: "link", label: "Bad", href: "javascript:alert(1)" } } }] }],
      }),
      expect_ok: false,
    },
    {
      name: "unsafe data icon_url rejected",
      input: makeDashboardSpec({
        sections: [{ kind: "table", id: "t1", columns: [{ id: "a", label: "A" }], rows: [{ id: "r1", icon_url: "data:image/svg+xml,<svg/>", cells: { a: "ok" } }] }],
      }),
      expect_ok: false,
    },
    {
      name: "t3-thread in href rejected",
      input: makeDashboardSpec({
        sections: [{ kind: "table", id: "t1", columns: [{ id: "a", label: "A" }], rows: [{ id: "r1", href: "t3-thread://v2/hq1/t1", cells: { a: "ok" } }] }],
      }),
      expect_ok: false,
    },
  ];
  assert.ok(cases.length >= 10, "must test a non-empty embedded parity vector suite");
  for (const tc of cases) {
    const res = validateStatusViewSpecV1(tc.input);
    assert.equal(res.ok, tc.expect_ok, `vector case "${tc.name}" expected ok=${tc.expect_ok}, got ${res.ok}`);
  }

  // If external fixture is also present, validate it too (never skip silently as the only check).
  const vectorPath = "/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-custom-frontend/scratch/mo-dfiasy/status-view.json";
  if (fs.existsSync(vectorPath)) {
    const fixture = JSON.parse(fs.readFileSync(vectorPath, "utf8"));
    assert.equal(fixture.schema, STATUS_VIEW_SCHEMA_ID);
    assert.ok(Array.isArray(fixture.cases) && fixture.cases.length > 0);
    for (const tc of fixture.cases) {
      const res = validateStatusViewSpecV1(tc.input);
      assert.equal(res.ok, tc.expect_ok, `external vector case "${tc.name}" expected ok=${tc.expect_ok}, got ${res.ok}`);
    }
  }
});

test("isSafeStatusViewHttpUrl allows only strict http:/https: URLs", () => {
  assert.equal(isSafeStatusViewHttpUrl("https://example.org/path?a=1"), true);
  assert.equal(isSafeStatusViewHttpUrl("http://localhost:3000/status"), true);
  assert.equal(isSafeStatusViewHttpUrl("javascript:alert(1)"), false);
  assert.equal(isSafeStatusViewHttpUrl("data:text/html,<script>alert(1)</script>"), false);
  assert.equal(isSafeStatusViewHttpUrl("mailto:test@example.org"), false);
  assert.equal(isSafeStatusViewHttpUrl("t3-thread://v2/hq1/abc"), false);
  assert.equal(isSafeStatusViewHttpUrl("https://ex\uFEFFample.org/icon.svg"), false);
  assert.equal(isSafeStatusViewHttpUrl("https://example.org/a\\b"), false);
  assert.equal(isSafeStatusViewHttpUrl("https://example.org/\nfoo"), false);
});

test("extractStatusViewSpecV1 handles all contract envelope formats deterministically", () => {
  const spec = makeDashboardSpec();

  // Direct spec
  assert.equal(extractStatusViewSpecV1(spec)?.surface_id, spec.surface_id);

  // Dual-content envelope
  const envelope = {
    schema: STATUS_VIEW_SCHEMA_ID,
    surface_id: spec.surface_id,
    spec,
    fallback: "Status summary",
  };
  assert.equal(extractStatusViewSpecV1(envelope)?.surface_id, spec.surface_id);

  // Mismatched envelope surface_id MUST be rejected
  assert.equal(extractStatusViewSpecV1({ ...envelope, surface_id: "other-id" }), null);

  // MCP structuredContent
  assert.equal(extractStatusViewSpecV1({ structuredContent: envelope })?.surface_id, spec.surface_id);

  // MCP content[].text JSON mirror
  assert.equal(
    extractStatusViewSpecV1({ content: [{ type: "text", text: JSON.stringify(envelope) }] })?.surface_id,
    spec.surface_id,
  );

  // A2UI dataModelUpdate at path '/statusView'
  assert.equal(
    extractStatusViewSpecV1([
      { dataModelUpdate: { surfaceId: spec.surface_id, path: "/statusView", contents: envelope } },
    ])?.surface_id,
    spec.surface_id,
  );
  // Wrong A2UI path ignored
  assert.equal(
    extractStatusViewSpecV1([
      { dataModelUpdate: { surfaceId: spec.surface_id, path: "/other", contents: envelope } },
    ]),
    null,
  );

  // AG-UI CUSTOM event
  assert.equal(
    extractStatusViewSpecV1({ type: "CUSTOM", name: "agent-surfaces.render", value: envelope })?.surface_id,
    spec.surface_id,
  );

  // AG-UI STATE_SNAPSHOT
  assert.equal(
    extractStatusViewSpecV1({
      type: "STATE_SNAPSHOT",
      snapshot: { surfaces: { [spec.surface_id]: envelope } },
    })?.surface_id,
    spec.surface_id,
  );

  // Zero heuristic sniffing: unrelated JSON returns null
  assert.equal(extractStatusViewSpecV1({ title: "Not a status view", sections: [] }), null);
  assert.equal(extractStatusViewSpecV1("plain text output"), null);
});

test("renderer uses zero innerHTML, renders all primitives, enforces URL & host-routed link rules", () => {
  const doc = createStubDocument();
  const openedThreads = [];
  const actions = [];
  const renderer = createStatusViewRenderer({
    document: doc,
    theme: "dark",
    onOpenThread: (link, ctx) => openedThreads.push({ link, ctx }),
    onAction: (ev) => actions.push(ev),
  });

  const spec = makeDashboardSpec();
  renderer.update(spec);
  const el = renderer.element;

  assert.equal(el.getAttribute("data-t3-surface-id"), spec.surface_id);
  assert.equal(el.getAttribute("data-t3-sv-theme"), "dark");

  // Query truncated + total_matching chip
  const chips = el.querySelectorAll(".t3-sv-chip");
  assert.ok(chips.some((c) => c.textContent === "Truncated of 42" && c.getAttribute("data-tone") === "warning"));

  // Safe external links have rel=noopener noreferrer & target=_blank; never t3-thread://
  const links = el.querySelectorAll("a");
  assert.ok(links.length >= 2);
  for (const a of links) {
    assert.equal(a.getAttribute("rel"), "noopener noreferrer");
    assert.equal(a.getAttribute("target"), "_blank");
    const href = a.getAttribute("href");
    assert.ok(href.startsWith("https://") || href.startsWith("http://"));
  }

  // Safe icons have referrerpolicy=no-referrer
  const imgs = el.querySelectorAll("img");
  assert.ok(imgs.length >= 2);
  for (const img of imgs) {
    assert.equal(img.getAttribute("referrerpolicy"), "no-referrer");
  }

  // thread_link buttons route via host handler and never appear in <a href>
  const threadButtons = el.querySelectorAll("[data-thread-link]");
  assert.equal(threadButtons.length, 2);
  threadButtons[0].click();
  assert.equal(openedThreads.length, 1);
  assert.equal(openedThreads[0].link, "t3-thread://v2/hq1/thread-abc");

  // action_ref button routes via onAction
  const actionBtn = el.querySelector("[data-action-ref]");
  assert.ok(actionBtn);
  actionBtn.click();
  assert.ok(actions.some((a) => a.kind === "action_ref" && a.actionRef === "open:surfaces"));

  // { kind: 'time' } with label + tooltip, and without label (locale fallback + tooltip)
  const times = el.querySelectorAll("time");
  assert.equal(times.length, 2);
  const labeled = times.find((t) => t.textContent === "just now");
  assert.ok(labeled);
  assert.equal(labeled.getAttribute("title"), "2026-12-27T10:15:00Z");
  const unlabeled = times.find((t) => t.getAttribute("datetime") === "2026-12-26T08:00:00Z");
  assert.ok(unlabeled);
  assert.equal(unlabeled.getAttribute("title"), "2026-12-26T08:00:00Z");
  assert.ok(unlabeled.textContent.length > 0);

  // Explicit status text badges (never unlabelled dot)
  const statuses = el.querySelectorAll(".t3-sv-status");
  assert.ok(statuses.length >= 2);
  for (const st of statuses) {
    assert.ok(st.textContent.trim().length > 0);
  }

  // Collapsible tree toggle works
  const toggleBtn = el.querySelector(".t3-sv-tree-toggle");
  assert.ok(toggleBtn);
  assert.ok(el.querySelector('[data-node-id="task-1"]'));
  toggleBtn.click();
  assert.equal(el.querySelector('[data-node-id="task-1"]'), null);
  el.querySelector(".t3-sv-tree-toggle").click();
  assert.ok(el.querySelector('[data-node-id="task-1"]'));

  // Progress bar and charts (SVG for donut/sparkline)
  assert.ok(el.querySelectorAll('[role="progressbar"]').length >= 3);
  const svgs = el.querySelectorAll("svg");
  assert.equal(svgs.length, 2);
  assert.ok(el.querySelectorAll("circle").length === 2);
  assert.ok(el.querySelectorAll("polyline").length === 1);
});

test("rejects XSS payloads in href, icon_url, and renders text safely without HTML injection", () => {
  const xssSpec = makeDashboardSpec({
    title: '<img src=x onerror="alert(1)">',
    sections: [
      {
        kind: "table",
        id: "t-xss",
        columns: [{ id: "a", label: "A" }],
        rows: [
          {
            id: "r1",
            cells: { a: { kind: "link", label: "Bad", href: "javascript:alert(1)" } },
          },
        ],
      },
    ],
  });
  assert.equal(validateStatusViewSpecV1(xssSpec).ok, false);
  assert.equal(extractStatusViewSpecV1(xssSpec), null);

  const safeTitleSpec = makeDashboardSpec({
    title: '<script>alert("xss")</script>',
    sections: [],
  });
  const doc = createStubDocument();
  const renderer = createStatusViewRenderer({ document: doc });
  renderer.update(safeTitleSpec);
  assert.equal(renderer.element.querySelector("script"), null);
  assert.equal(renderer.element.querySelector("h2").textContent, '<script>alert("xss")</script>');
});

test("enhanceStatusViewElements is idempotent and wraps raw JSON in collapsed <details>", () => {
  const doc = createStubDocument();
  const pre = doc.createElement("pre");
  const code = doc.createElement("code");
  code.textContent = JSON.stringify({ content: [{ type: "text", text: JSON.stringify(makeDashboardSpec()) }] });
  pre.appendChild(code);
  doc.body.appendChild(pre);

  const first = enhanceStatusViewElements(doc.body, { document: doc });
  assert.equal(first.length, 1);
  assert.equal(doc.body.querySelectorAll(".t3-sv-mount").length, 1);
  assert.equal(doc.body.querySelectorAll("details").length, 1);

  // Second pass must NOT duplicate mounts
  const second = enhanceStatusViewElements(doc.body, { document: doc });
  assert.equal(second.length, 0);
  assert.equal(doc.body.querySelectorAll(".t3-sv-mount").length, 1);

  // Non-matching <pre> is untouched
  const plainPre = doc.createElement("pre");
  plainPre.textContent = "console.log('hello');";
  doc.body.appendChild(plainPre);
  assert.equal(enhanceStatusViewElements(doc.body, { document: doc }).length, 0);
});

test("installStatusViewObserver enhances existing nodes and cleans up cleanly", () => {
  const doc = createStubDocument();
  const pre = doc.createElement("pre");
  pre.textContent = JSON.stringify(makeDashboardSpec());
  doc.body.appendChild(pre);

  let disconnected = false;
  let observerCb = null;
  class FakeMO {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() { disconnected = true; }
  }

  const dispose = installStatusViewObserver({
    document: doc,
    window: { MutationObserver: FakeMO, requestAnimationFrame: (cb) => cb() },
  });
  assert.equal(doc.body.querySelectorAll(".t3-sv-mount").length, 1);

  // Removing a mounted node and triggering mutation prunes its controller safely.
  const mount = doc.body.querySelector(".t3-sv-mount");
  doc.body.removeChild(mount);
  observerCb?.();
  assert.equal(doc.body.querySelectorAll(".t3-sv-mount").length, 0);

  dispose();
  assert.equal(disconnected, true);
});

test("donut chart aggregates slices and totals across all series", () => {
  const doc = createStubDocument();
  const renderer = createStatusViewRenderer({ document: doc });
  renderer.update(makeDashboardSpec({
    sections: [
      {
        kind: "chart",
        id: "sec-multi-donut",
        title: "Multi-series Distribution",
        chart_type: "donut",
        unit: "issues",
        series: [
          {
            id: "s1",
            label: "Backend",
            tone: "success",
            points: [
              { label: "Done", value: 5 },
              { label: "Active", value: 2 },
            ],
          },
          {
            id: "s2",
            label: "Frontend",
            tone: "progress",
            points: [
              { label: "Done", value: 3 },
              { label: "Blocked", value: 2, tone: "danger" },
            ],
          },
        ],
      },
    ],
  }));

  const svg = renderer.element.querySelector("svg");
  assert.ok(svg);
  const circles = svg.querySelectorAll("circle");
  assert.equal(circles.length, 4);
  const centerText = svg.querySelector("text");
  assert.equal(centerText?.textContent, "12");
  const legendItems = renderer.element.querySelectorAll(".t3-sv-chart-legend-item");
  assert.equal(legendItems.length, 4);
  assert.ok(legendItems.some((item) => item.textContent.includes("Backend · Done: 5 issues")));
  assert.ok(legendItems.some((item) => item.textContent.includes("Frontend · Blocked: 2 issues")));
});

test("enhanceStatusViewElements extracts structuredContent alongside plain-text fallback", () => {
  const doc = createStubDocument();
  const pre = doc.createElement("pre");
  pre.textContent = "Plain text fallback summary (no JSON here)";
  pre.setAttribute(
    "data-structured-content",
    JSON.stringify({ structuredContent: makeDashboardSpec() }),
  );
  doc.body.appendChild(pre);

  const mounted = enhanceStatusViewElements(doc.body, { document: doc });
  assert.equal(mounted.length, 1);
  assert.equal(doc.body.querySelectorAll(".t3-sv-mount").length, 1);
  assert.equal(doc.body.querySelector(".t3-sv-mount").getAttribute("data-t3-surface-id"), "status-projects-001");

  // Also test React props containing structuredContent alongside plain-text fallback.
  const preReact = doc.createElement("pre");
  preReact.textContent = "Plain text fallback from MCP tool";
  preReact.__reactProps$test = {
    toolResult: {
      content: [{ type: "text", text: "Plain text fallback from MCP tool" }],
      structuredContent: makeDashboardSpec({ surface_id: "status-react-002" }),
    },
  };
  doc.body.appendChild(preReact);

  const mountedReact = enhanceStatusViewElements(doc.body, { document: doc });
  assert.equal(mountedReact.length, 1);
  const reactMount = doc.body.querySelector('[data-t3-surface-id="status-react-002"]');
  assert.ok(reactMount);
});

test("preserves keyboard focus across sort and tree toggle re-renders", () => {
  const doc = createStubDocument();
  const renderer = createStatusViewRenderer({ document: doc });
  renderer.update(makeDashboardSpec());

  const sortBtn = renderer.element.querySelector('[data-focus-key="sort:sec-table:status"]');
  assert.ok(sortBtn);
  sortBtn.focus();
  assert.equal(doc.activeElement, sortBtn);
  sortBtn.click();
  assert.equal(doc.activeElement?.getAttribute("data-focus-key"), "sort:sec-table:status");

  const treeToggle = renderer.element.querySelector('[data-focus-key="tree-toggle:sec-tree:proj-1"]');
  assert.ok(treeToggle);
  treeToggle.focus();
  assert.equal(doc.activeElement, treeToggle);
  treeToggle.click();
  assert.equal(doc.activeElement?.getAttribute("data-focus-key"), "tree-toggle:sec-tree:proj-1");
});

test("status-view CSS keeps tables scrollable on mobile and prevents single-letter status wrapping", () => {
  const cssPath = path.resolve(import.meta.dirname, "../src/status-view-renderer.css");
  const css = fs.readFileSync(cssPath, "utf8");
  assert.match(css, /\.t3-sv-table-wrap\s*\{[^}]*overflow-x:\s*auto/s);
  assert.match(css, /\.t3-sv-table-wrap\s*\{[^}]*max-width:\s*100%/s);
  assert.match(css, /\.t3-sv-table-wrap\s*\{[^}]*min-width:\s*0/s);
  assert.match(css, /\.t3-sv-table\s*\{[^}]*min-width:\s*max-content/s);
  assert.match(css, /\.t3-sv-badge,\s*\.t3-sv-status\s*\{[^}]*white-space:\s*nowrap/s);
  assert.doesNotMatch(css, /\.t3-sv-table\s+th,\s*\.t3-sv-table\s+td\s*\{[^}]*overflow-wrap:\s*anywhere/s);
});

test("chat-splits wires parsed thread navigation, canHandleAction, and single-dispatch handlers for status views", () => {
  const chatSplitsPath = path.resolve(import.meta.dirname, "../src/chat-splits.mjs");
  const source = fs.readFileSync(chatSplitsPath, "utf8");
  assert.match(source, /parseT3ThreadHref/);
  assert.match(source, /parseOpenThreadTarget/);
  assert.match(source, /openStatusViewThread/);
  assert.match(source, /canHandleStatusViewAction/);
  assert.match(source, /onOpenThread:\s*openStatusViewThread/);
  assert.match(source, /onAction:\s*handleStatusViewAction/);
  assert.match(source, /canHandleAction:\s*canHandleStatusViewAction/);
  assert.doesNotMatch(source, /t3-status-view-action/);
});

test("R2 F1: extracts tool.output.structuredContent, part.output.structuredContent, and hook memoizedState alongside plain-text fallback", () => {
  const doc = createStubDocument();

  // Case 1: React fiber ancestor holds memoizedProps.tool.output.structuredContent
  const preTool = doc.createElement("pre");
  preTool.textContent = "Plain text fallback summary from MCP tool";
  const toolFiber = {
    memoizedProps: {
      tool: {
        name: "momento_status",
        input: { project: "acme/surfaces" },
        output: {
          content: [{ type: "text", text: "Plain text fallback summary from MCP tool" }],
          structuredContent: makeDashboardSpec({ surface_id: "status-tool-output-001" }),
        },
      },
    },
    return: null,
  };
  preTool.__reactFiber$test = { memoizedProps: {}, return: { memoizedProps: {}, return: toolFiber } };
  doc.body.appendChild(preTool);

  // Case 2: React fiber ancestor holds memoizedProps.part.output.structuredContent
  const prePart = doc.createElement("pre");
  prePart.textContent = "Plain text fallback from part";
  const partFiber = {
    memoizedProps: {
      part: {
        output: {
          structuredContent: makeDashboardSpec({ surface_id: "status-part-output-002" }),
        },
      },
    },
    return: null,
  };
  prePart.__reactFiber$test = { memoizedProps: {}, return: partFiber };
  doc.body.appendChild(prePart);

  // Case 3: React fiber memoizedState hook holds result.structuredContent
  const preHook = doc.createElement("pre");
  preHook.textContent = "Plain text fallback from hook state";
  const hookFiber = {
    memoizedProps: {},
    memoizedState: {
      memoizedState: null,
      next: {
        memoizedState: {
          result: {
            structuredContent: makeDashboardSpec({ surface_id: "status-hook-state-003" }),
          },
        },
        next: null,
      },
    },
    return: null,
  };
  preHook.__reactFiber$test = { memoizedProps: {}, return: hookFiber };
  doc.body.appendChild(preHook);

  const mounted = enhanceStatusViewElements(doc.body, { document: doc });
  assert.equal(mounted.length, 3);
  assert.ok(doc.body.querySelector('[data-t3-surface-id="status-tool-output-001"]'));
  assert.ok(doc.body.querySelector('[data-t3-surface-id="status-part-output-002"]'));
  assert.ok(doc.body.querySelector('[data-t3-surface-id="status-hook-state-003"]'));
});

test("R2 F2: never mounts inside tool input containers and deduplicates mounts per tool call", () => {
  const doc = createStubDocument();
  const toolCard = doc.createElement("div");
  toolCard.setAttribute("data-tool-call-id", "call-123");

  const sharedFiber = {
    memoizedProps: {
      tool: {
        input: { query: "status" },
        output: {
          structuredContent: makeDashboardSpec({ surface_id: "status-dedup-001" }),
        },
      },
    },
    return: null,
  };

  // Input section with sibling label "Input" and shared fiber ancestor
  const inputSection = doc.createElement("div");
  const inputLabel = doc.createElement("div");
  inputLabel.textContent = "Input";
  const inputPre = doc.createElement("pre");
  inputPre.textContent = JSON.stringify({ query: "status" });
  inputPre.__reactFiber$test = { memoizedProps: {}, return: sharedFiber };
  inputSection.appendChild(inputLabel);
  inputSection.appendChild(inputPre);
  toolCard.appendChild(inputSection);

  // Output section with two <pre> nodes sharing the same tool call / fiber
  const outputSection = doc.createElement("div");
  const outputLabel = doc.createElement("div");
  outputLabel.textContent = "Output";
  const outputPre1 = doc.createElement("pre");
  outputPre1.textContent = "Plain text fallback output";
  outputPre1.__reactFiber$test = { memoizedProps: {}, return: sharedFiber };
  const outputPre2 = doc.createElement("pre");
  outputPre2.textContent = "Secondary plain text output";
  outputPre2.__reactFiber$test = { memoizedProps: {}, return: sharedFiber };
  outputSection.appendChild(outputLabel);
  outputSection.appendChild(outputPre1);
  outputSection.appendChild(outputPre2);
  toolCard.appendChild(outputSection);

  doc.body.appendChild(toolCard);

  const mounted = enhanceStatusViewElements(doc.body, { document: doc });
  assert.equal(mounted.length, 1);
  assert.equal(inputSection.querySelectorAll(".t3-sv-mount").length, 0);
  assert.equal(outputSection.querySelectorAll(".t3-sv-mount").length, 1);
  assert.equal(toolCard.querySelectorAll(".t3-sv-mount").length, 1);

  // Second pass remains idempotent
  assert.equal(enhanceStatusViewElements(doc.body, { document: doc }).length, 0);
  assert.equal(toolCard.querySelectorAll(".t3-sv-mount").length, 1);
});

test("R2 F3: omits dead Open button for unhandled action_ref when canHandleAction returns false", () => {
  const doc = createStubDocument();
  const actions = [];
  const renderer = createStatusViewRenderer({
    document: doc,
    onAction: (ev) => actions.push(ev),
    canHandleAction: (action) =>
      action.kind === "action_ref" &&
      (action.actionRef.startsWith("https://") || action.actionRef.startsWith("t3-thread://")),
  });

  renderer.update(makeDashboardSpec({
    sections: [
      {
        kind: "progress",
        id: "sec-delivery",
        title: "Delivery",
        items: [
          {
            id: "unhandled",
            label: "Unhandled delivery",
            action_ref: "open-delivery",
            progress: { done: 1, total: 2 },
          },
          {
            id: "handled-url",
            label: "Handled URL",
            action_ref: "https://example.org/delivery/1",
            progress: { done: 2, total: 2 },
          },
        ],
      },
    ],
  }));

  const buttons = renderer.element.querySelectorAll("[data-action-ref]");
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].getAttribute("data-action-ref"), "https://example.org/delivery/1");
  buttons[0].click();
  assert.equal(actions.length, 1);
  assert.equal(actions[0].actionRef, "https://example.org/delivery/1");
});

test("R2 F4: single activation for links and thread navigation (no double HTTP requests or double handler calls)", () => {
  const doc = createStubDocument();
  const openedThreads = [];
  const actions = [];
  const renderer = createStatusViewRenderer({
    document: doc,
    onOpenThread: (link, ctx) => openedThreads.push({ link, ctx }),
    onAction: (ev) => actions.push(ev),
  });
  renderer.update(makeDashboardSpec());

  // Link click with onAction prevents native anchor navigation and fires onAction once
  const link = renderer.element.querySelector("a");
  assert.ok(link);
  const ev = link.click();
  assert.equal(ev.defaultPrevented, true);
  const linkActions = actions.filter((a) => a.kind === "open_link");
  assert.equal(linkActions.length, 1);

  // Thread button click with both onOpenThread and onAction invokes only onOpenThread once
  const threadBtn = renderer.element.querySelector("[data-thread-link]");
  assert.ok(threadBtn);
  threadBtn.click();
  assert.equal(openedThreads.length, 1);
  assert.equal(actions.filter((a) => a.kind === "open_thread").length, 0);
});

test("R2 F5: quoted and backslash IDs preserve keyboard focus without querySelector SyntaxError", () => {
  const doc = createStubDocument();
  // Simulate strict browser querySelector that throws SyntaxError on unescaped quotes
  const origQuerySelector = StubElement.prototype.querySelector;
  StubElement.prototype.querySelector = function strictQuerySelector(sel) {
    if (sel.includes('""') || /\[data-focus-key="[^"]*"[^"]+"\]/.test(sel)) {
      throw new SyntaxError(`Invalid selector: ${sel}`);
    }
    return origQuerySelector.call(this, sel);
  };

  try {
    const renderer = createStatusViewRenderer({ document: doc });
    const quotedSectionId = 'sec-"quoted"\\id';
    const quotedColId = 'col-"a"\\b';
    const quotedNodeId = 'node-"1"\\x';
    renderer.update(makeDashboardSpec({
      sections: [
        {
          kind: "table",
          id: quotedSectionId,
          title: "Quoted Table",
          columns: [{ id: quotedColId, label: "Name", sortable: true }],
          rows: [
            { id: 'r-"1"', cells: { [quotedColId]: "Beta" } },
            { id: 'r-"2"', cells: { [quotedColId]: "Alpha" } },
          ],
        },
        {
          kind: "tree",
          id: 'tree-"sec"',
          title: "Quoted Tree",
          nodes: [
            {
              id: quotedNodeId,
              label: "Parent",
              expanded: true,
              children: [{ id: "child-1", label: "Child" }],
            },
          ],
        },
      ],
    }));

    const sortBtn = renderer.element.querySelectorAll(".t3-sv-sort-btn")[0];
    assert.ok(sortBtn);
    const expectedSortKey = `sort:${quotedSectionId}:${quotedColId}`;
    assert.equal(sortBtn.getAttribute("data-focus-key"), expectedSortKey);
    sortBtn.focus();
    sortBtn.click();
    assert.equal(doc.activeElement?.getAttribute("data-focus-key"), expectedSortKey);

    const treeToggle = renderer.element.querySelectorAll(".t3-sv-tree-toggle")[0];
    assert.ok(treeToggle);
    const expectedTreeKey = `tree-toggle:tree-"sec":${quotedNodeId}`;
    assert.equal(treeToggle.getAttribute("data-focus-key"), expectedTreeKey);
    treeToggle.focus();
    treeToggle.click();
    assert.equal(doc.activeElement?.getAttribute("data-focus-key"), expectedTreeKey);
  } finally {
    StubElement.prototype.querySelector = origQuerySelector;
  }
});

test("R3 F1: mounts dashboard in output container rather than array-input parameter <pre> for both plain-text and JSON results", () => {
  for (const mode of ["plain-text", "json"]) {
    const doc = createStubDocument();
    const toolCard = doc.createElement("div");
    toolCard.setAttribute("data-tool-call-id", `call-array-${mode}`);

    const spec = makeDashboardSpec({ surface_id: `status-array-${mode}` });
    const sharedFiber = {
      memoizedProps: {
        tool: {
          name: "momento_status",
          input: { projects: ["acme/surfaces", "acme/t3-infinity"] },
          output: {
            content: [{ type: "text", text: mode === "json" ? JSON.stringify(spec) : "Plain text summary" }],
            structuredContent: spec,
          },
        },
      },
      return: null,
    };

    // Array parameter input block labeled "projects" (no generic "Input" heading)
    const projectsParam = doc.createElement("div");
    const projectsLabel = doc.createElement("span");
    projectsLabel.textContent = "projects";
    const projectsPre = doc.createElement("pre");
    projectsPre.textContent = JSON.stringify(["acme/surfaces", "acme/t3-infinity"], null, 2);
    projectsPre.__reactFiber$test = { memoizedProps: {}, return: sharedFiber };
    projectsParam.appendChild(projectsLabel);
    projectsParam.appendChild(projectsPre);
    toolCard.appendChild(projectsParam);

    // Actual tool result block (plain text or JSON)
    const resultBlock = doc.createElement("div");
    const resultPre = doc.createElement("pre");
    resultPre.textContent = mode === "json" ? JSON.stringify(spec) : "Plain text summary";
    resultPre.__reactFiber$test = { memoizedProps: {}, return: sharedFiber };
    resultBlock.appendChild(resultPre);
    toolCard.appendChild(resultBlock);

    doc.body.appendChild(toolCard);

    const mounted = enhanceStatusViewElements(doc.body, { document: doc });
    assert.equal(mounted.length, 1, `expected 1 mount for ${mode}`);
    assert.equal(projectsParam.querySelectorAll(".t3-sv-mount").length, 0, `projects input must not receive mount (${mode})`);
    assert.equal(resultBlock.querySelectorAll(".t3-sv-mount").length, 1, `result block must receive mount (${mode})`);
    assert.ok(projectsParam.querySelector("pre"), `projects input <pre> must stay visible (${mode})`);
  }
});

test("R3 F2: omits unsupported thread_link destinations (e.g. thread://workspace/...) when canHandleAction rejects them", () => {
  const doc = createStubDocument();
  const openedThreads = [];
  const renderer = createStatusViewRenderer({
    document: doc,
    onOpenThread: (link, ctx) => openedThreads.push({ link, ctx }),
    canHandleAction: (action) => {
      if (action.kind === "open_thread") {
        return typeof action.threadLink === "string" && action.threadLink.startsWith("t3-thread://v2/");
      }
      return false;
    },
  });

  renderer.update(makeDashboardSpec({
    sections: [
      {
        kind: "tree",
        id: "sec-threads",
        title: "Threads",
        nodes: [
          {
            id: "unsupported",
            label: "Parity Fixture Node",
            thread_link: "thread://workspace/surfaces-orch",
          },
          {
            id: "supported",
            label: "T3 Thread Node",
            thread_link: "t3-thread://v2/env-1/thread-1",
          },
        ],
      },
    ],
  }));

  const buttons = renderer.element.querySelectorAll("[data-thread-link]");
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].getAttribute("data-thread-link"), "t3-thread://v2/env-1/thread-1");
  buttons[0].click();
  assert.equal(openedThreads.length, 1);
  assert.equal(openedThreads[0].link, "t3-thread://v2/env-1/thread-1");
});

test("mo-t4owa4: status scans batch added roots, skip unrelated Fibers and release detached views", () => {
  const doc = createStubDocument();
  const stable = doc.body.appendChild(doc.createElement("pre"));
  let reads = 0;
  Object.defineProperty(stable, "__reactFiber$stable", {
    enumerable: true, get() { reads++; return { memoizedProps: {} }; },
  });
  let deliver;
  let count = 0;
  let frame;
  let cancelled;
  const win = {
    MutationObserver: class {
      constructor(cb) { deliver = cb; }
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame(cb) { frame = cb; return ++count; },
    cancelAnimationFrame(id) { cancelled = id; },
  };
  const dispose = installStatusViewObserver({ document: doc, window: win });
  assert.ok(reads > 0);
  reads = 0;
  const change = (target, addedNodes = [], removedNodes = []) => deliver([{ target, addedNodes, removedNodes }]);
  const p = doc.body.appendChild(doc.createElement("p"));
  change(p, [doc.createTextNode("stream")]);
  const token = p.appendChild(doc.createTextNode("stream"));
  Object.defineProperty(token, "parentElement", {
    get() { assert.fail("unrelated tokens must not trigger ancestor lookups"); },
  });
  deliver([{ type: "characterData", target: token }]);
  token.data = "Output " + "stream".repeat(100);
  deliver([{ type: "characterData", target: token }]);
  assert.equal(count, 0);
  const pre = doc.body.appendChild(doc.createElement("pre"));
  pre.textContent = JSON.stringify(makeDashboardSpec());
  change(doc.body, [pre]);
  change(pre, [pre.firstChild]);
  const gone = doc.body.appendChild(doc.createElement("pre"));
  gone.textContent = pre.textContent;
  change(doc.body, [gone]);
  doc.body.removeChild(gone);
  assert.equal(count, 1);
  frame();
  assert.equal(reads, 0);
  const mount = doc.body.querySelector(".t3-sv-mount");
  assert.ok(mount);
  assert.equal(gone.getAttribute("data-t3-surface-id"), null);
  const view = mount.firstChild;
  assert.ok(view.firstChild);
  change(mount, [view]);
  assert.equal(count, 1);
  doc.body.removeChild(mount);
  change(doc.body, [], [mount]);
  frame();
  assert.equal(view.firstChild, null, "destroy releases the detached view");
  const late = doc.body.appendChild(doc.createElement("pre"));
  late.textContent = pre.textContent;
  change(doc.body, [late]);
  dispose();
  assert.equal(cancelled, 3);
  frame();
  assert.equal(doc.body.querySelector(".t3-sv-mount"), null);
  assert.equal(reads, 0);
});

test("mo-t4owa4: replacing a timeline label reveals the reused status output", () => {
  const doc = createStubDocument();
  const row = doc.body.appendChild(doc.createElement("div"));
  row.setAttribute("data-timeline-row-id", "out0");
  const input = row.appendChild(doc.createElement("span"));
  input.textContent = "Input";
  const pre = row.appendChild(doc.createElement("pre"));
  pre.textContent = JSON.stringify(makeDashboardSpec());
  let deliver;
  let flush;
  const win = {
    MutationObserver: class {
      constructor(cb) { deliver = cb; }
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame(cb) { flush = cb; return 1; },
  };
  const dispose = installStatusViewObserver({ document: doc, window: win });
  try {
    assert.equal(row.querySelector(".t3-sv-mount"), null);
    row.removeChild(input);
    const output = doc.createElement("span");
    output.textContent = "Output";
    row.insertBefore(output, pre);
    deliver([{ target: row, addedNodes: [output], removedNodes: [input] }]);
    flush();
    assert.equal(row.querySelectorAll(".t3-sv-mount").length, 1);
    assert.equal(row.querySelector("pre"), pre);
  } finally {
    dispose();
  }
});

test("mo-t4owa4: mutating a preserved timeline label text node reveals the reused status output", () => {
  const doc = createStubDocument();
  const row = doc.body.appendChild(doc.createElement("div"));
  row.setAttribute("data-timeline-row-id", "out-character-data");
  const label = row.appendChild(doc.createElement("span"));
  label.textContent = "Input";
  const pre = row.appendChild(doc.createElement("pre"));
  pre.textContent = JSON.stringify(makeDashboardSpec());
  let deliver;
  let flush;
  let observedOptions;
  const win = {
    MutationObserver: class {
      constructor(cb) { deliver = cb; }
      observe(_target, options) { observedOptions = options; }
      disconnect() {}
    },
    requestAnimationFrame(cb) { flush = cb; return 1; },
  };
  const dispose = installStatusViewObserver({ document: doc, window: win });
  try {
    assert.equal(row.querySelector(".t3-sv-mount"), null);
    assert.equal(observedOptions.characterData, true);
    const labelText = label.firstChild;
    label.firstChild.data = "Output";
    deliver([{ type: "characterData", target: labelText }]);
    flush();
    assert.equal(row.firstChild, label);
    assert.equal(label.firstChild, labelText);
    assert.equal(row.querySelectorAll(".t3-sv-mount").length, 1);
    assert.equal(row.querySelector("details").querySelector("pre"), pre);
  } finally {
    dispose();
  }
});
