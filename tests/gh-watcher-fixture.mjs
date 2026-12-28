export function snapshot(count = 1) {
  const observedAt = "2026-12-22T17:10:00Z";
  return {
    schemaVersion: 1, type: "snapshot", generation: "a", sequence: 1, observedAt,
    scope: { kind: "local" }, source: { state: "live" },
    rows: Array.from({ length: count }, (_, i) => ({
      rowKey: "repo#" + i, target: { repo: "octo/examples", kind: "pr", ref: String(i + 1), saved: true },
      source: { state: "live" },
      github: {
        lifecycle: "open", reviewDecision: "approved", mergeState: "unknown",
        pr: { headSha: "abcdef123", title: "Check release", number: i + 1, reviews: [] },
        checks: {
          state: "failing", verifiedSha: "abcdef123",
          counts: { failed: 1, pending: 2, passed: 3, skipped: 1, neutral: 1 },
          items: [{
            id: "ci", kind: "workflow", state: "failed", name: "CI", durationMs: 70000,
            url: "https://github.com/octo/examples/actions/runs/1",
            jobs: [{ id: "lint", name: "<img onerror=alert(1)>", state: "failed",
              url: "javascript:alert(1)", steps: [{ name: "Lint", state: "failed" }] }],
          }],
        },
      },
      wait: { phase: "active", activeCount: 1, items: [
        { id: "one", phase: "active", startedAt: observedAt, mode: "pr", kinds: ["merged"] },
      ] },
    })),
  };
}

export function workflowSnapshot() {
  const data = snapshot(3);
  data.generation = "r2";
  const checks = data.rows[0].github.checks;
  checks.counts = { failed: 1, pending: 1, passed: 0, skipped: 0, neutral: 0 };
  checks.items = ["Build and test", "Deploy"].map((name, index) => {
    const run = 100 + index;
    const url = "https://github.com/octo/examples/actions/runs/" + run;
    const state = index ? "pending" : "failed";
    return {
      id: "run:" + run, kind: "workflow", name, state, url,
      jobs: [{ id: "linux", name: "Linux runner", state, url: url + "/job/5", steps: [{ name: "Lint", state }] }],
    };
  });
  return data;
}

// Only the DOM surface used by the card and footer. Browser tests cover CSS,
// native summary toggles and keyboard navigation.
export function documentFixture() {
  const doc = { defaultView: {}, createElement, createElementNS: (_, tag) => createElement(tag) };
  function createElement(tag) {
    const attributes = new Map();
    const node = {
      tag, ownerDocument: doc, children: [], dataset: {}, style: {}, listeners: {},
      get childElementCount() { return this.children.length; },
      get textContent() { return this.children.map(child => child.textContent ?? child).join(""); },
      set textContent(value) { this.replaceChildren(value); },
      addEventListener(name, listener) { this.listeners[name] = listener; },
      setAttribute(name, value) { attributes.set(name, value); },
      getAttribute(name) { return attributes.get(name); },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      insertBefore(child, before) {
        child.remove?.();
        this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child);
        child.remove = () => { this.children = this.children.filter(entry => entry !== child); };
      },
      contains(target) { return target === this || this.children.some(child => child.contains?.(target)); },
      focus() { doc.activeElement = this; },
      querySelector(selector) { return this.querySelectorAll(selector)[0]; },
      querySelectorAll(selector) {
        return this.children.flatMap(child => {
          if (!child.tag) return [];
          const match = selector.split(", ").includes(child.tag) || child.className?.split(" ").includes(selector.slice(1));
          return [...(match ? [child] : []), ...child.querySelectorAll(selector)];
        });
      },
    };
    return node;
  }
  return doc;
}
