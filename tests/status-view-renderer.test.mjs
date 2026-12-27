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
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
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

test("validates parity vectors from agent-surfaces status-view.v1 contract", () => {
  const vectorPath = "/home/Storage/Projects/repositories/.data/ThomasMcFarlane/t3-custom-frontend/scratch/mo-dfiasy/status-view.json";
  if (!fs.existsSync(vectorPath)) return;
  const fixture = JSON.parse(fs.readFileSync(vectorPath, "utf8"));
  assert.equal(fixture.schema, STATUS_VIEW_SCHEMA_ID);
  for (const tc of fixture.cases) {
    const res = validateStatusViewSpecV1(tc.input);
    assert.equal(res.ok, tc.expect_ok, `vector case "${tc.name}" expected ok=${tc.expect_ok}, got ${res.ok}`);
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
  class FakeMO {
    constructor(_cb) {}
    observe() {}
    disconnect() { disconnected = true; }
  }

  const dispose = installStatusViewObserver({ document: doc, window: { MutationObserver: FakeMO } });
  assert.equal(doc.body.querySelectorAll(".t3-sv-mount").length, 1);
  dispose();
  assert.equal(disconnected, true);
});
