import test from "node:test";
import assert from "node:assert/strict";
import {
  applyDashboardEvent, checksFor, ciLimits, connectDashboard, eventsUrl, githubLink, isCiWatchCard, rowPriority, summary,
} from "../src/gh-watcher-model.mjs";
import { dualTime, duration, waitSummary } from "../src/gh-watcher-view.mjs";
import { createStickyWidgetRegistry, mountGhWatcher } from "../src/gh-watcher-widget.mjs";
import { createRuntimeConfigStore } from "../src/composer-widget-slot.mjs";
import { buildTranscriptCardElement, detectTranscriptCard } from "../src/transcript-cards.mjs";
import { documentFixture, snapshot, workflowSnapshot } from "./gh-watcher-fixture.mjs";

function card() {
  const { observedAt, scope, source, rows } = snapshot();
  return { schema: "t3.card.v1", kind: "ci_watch", observedAt, scope, source, rows };
}

function upsert(row) {
  return { type: "upsert", row, observedAt: snapshot().observedAt, schemaVersion: 1, generation: "a", sequence: 2 };
}

test("CI cards, snapshots and upserts reject oversized row fields and lists", () => {
  const base = snapshot();
  const tooLong = "x".repeat(ciLimits.text + 1);
  const tooMany = () => Array.from({ length: ciLimits.items + 1 }, () => ({ name: "Lint", state: "passed" }));
  for (const mutate of [
    row => { row.github.pr.title = "x".repeat(10_000_000); },
    row => { row.target.repo = tooLong; },
    row => { row.github.pr.headRef = tooLong; },
    row => { row.github.checks.items[0].name = tooLong; },
    row => { row.github.pr.url = "https://github.com/" + "x".repeat(ciLimits.longText); },
    row => { row.source.message = "x".repeat(ciLimits.longText + 1); },
    row => { row.github.checks.items = tooMany(); },
    row => { row.github.checks.items[0].jobs = tooMany(); },
    row => { row.github.checks.items[0].jobs[0].steps = tooMany(); },
    row => { row.github.pr.reviews = tooMany(); },
    row => { row.target.watchNames = Array(ciLimits.items + 1).fill("main"); },
    row => { row.wait.items = Array.from({ length: ciLimits.items + 1 }, () => ({ ...row.wait.items[0] })); },
    row => { row.source.logs = Array(ciLimits.diagnostics + 1).fill("line"); },
    row => { row.source.errors = Array(ciLimits.diagnostics + 1).fill("error"); },
    row => { row.extra = { nested: tooLong }; },
  ]) {
    const data = card();
    mutate(data.rows[0]);
    assert.equal(isCiWatchCard(data), false, String(mutate));
    assert.equal(detectTranscriptCard("", { envelope: data }), null);
    assert.equal(applyDashboardEvent(null, "snapshot", { ...snapshot(), rows: data.rows }), null);
    assert.equal(applyDashboardEvent(base, "upsert", upsert(data.rows[0])), null);
  }
  assert.deepEqual(base, snapshot());
});

test("a realistic workflow matrix passes and extension fields share the card budget", () => {
  const data = card();
  const row = data.rows[0];
  row.github.pr.title = "Release frontend for Android, iOS and desktop 🚀";
  row.github.pr.headRef = "release/v2";
  row.github.pr.reviews = [{ state: "approved", author: "octocat" }];
  row.github.checks.items[0].jobs = Array.from({ length: 32 }, (_, i) => ({
    name: "Integration shard " + i, state: "passed",
    steps: Array.from({ length: 12 }, (_, j) => ({ name: "Step " + j, state: "passed" })),
  }));
  assert.ok(detectTranscriptCard("", { structuredContent: data }));
  assert.ok(applyDashboardEvent(null, "snapshot", { ...snapshot(), rows: data.rows }));
  assert.ok(applyDashboardEvent(snapshot(), "upsert", upsert(row)));
  data.extra = Array.from({ length: ciLimits.depth + 1 }).reduce(nested => ({ nested }), {});
  assert.equal(isCiWatchCard(data), false);
  data.extra = Array.from({ length: ciLimits.items }, () => Array(ciLimits.items).fill(0));
  assert.equal(isCiWatchCard(data), false);
});

test("successive deltas cannot exceed the snapshot row count or aggregate byte budget", () => {
  const full = snapshot(ciLimits.rows);
  assert.ok(applyDashboardEvent(null, "snapshot", full));
  assert.ok(applyDashboardEvent(full, "upsert", upsert(full.rows[0])));
  const extra = { ...snapshot().rows[0], rowKey: "one-more" };
  assert.equal(applyDashboardEvent(full, "upsert", upsert(extra)), null);
  assert.equal(full.rows.length, ciLimits.rows);
  const rows = [...full.rows, extra];
  assert.equal(applyDashboardEvent(null, "snapshot", { ...full, rows }), null);
  assert.equal(isCiWatchCard({ ...card(), rows }), false);

  const large = snapshot(2);
  for (const row of large.rows) {
    row.source.logs = Array(ciLimits.diagnostics).fill("界".repeat(ciLimits.longText));
    row.source.errors = row.source.logs.slice();
  }
  const first = applyDashboardEvent(null, "snapshot", { ...large, rows: large.rows.slice(0, 1) });
  assert.ok(first);
  assert.ok(applyDashboardEvent(snapshot(0), "upsert", upsert(large.rows[1])));
  assert.equal(applyDashboardEvent(first, "upsert", upsert(large.rows[1])), null);
  assert.equal(first.rows.length, 1);
  assert.equal(isCiWatchCard({ ...card(), rows: large.rows }), false);
});

test("recognises both structured CI shapes without interpreting prose or reading accessors", () => {
  const data = card();
  assert.equal(detectTranscriptCard(JSON.stringify(data)), null);
  const detect = result => detectTranscriptCard("", { workEntry: { toolCall: { result: { structuredContent: result } } } });
  assert.equal(detect(data).kind, "ci_watch");
  assert.equal(detectTranscriptCard("", { toolResult: data }).kind, "ci_watch");
  delete data.schema;
  assert.equal(detect({ ...data, type: "t3.card.v1", schemaVersion: 1 }).kind, "ci_watch");
  assert.equal(detect({ ...data, type: "t3.card.v1", schemaVersion: 2 }), null);
  const invalid = card();
  Object.defineProperty(invalid, "rows", { get() { assert.fail("accessor"); } });
  assert.equal(detect(invalid), null);
});

test("CI renders literal text, five proportional segments, safe links, jobs, steps and a disposable timer", () => {
  const doc = documentFixture();
  let tick, cleared;
  doc.defaultView.setInterval = fn => { tick = fn; return 7; };
  doc.defaultView.clearInterval = id => { cleared = id; };
  const data = card();
  const root = buildTranscriptCardElement(doc, detectTranscriptCard("", { structuredContent: data }));
  assert.equal(root.getAttribute("data-t3-transcript-card"), "ci_watch");
  assert.deepEqual(root.querySelector(".gh-progress").children.map(c => c.style.flexGrow), ["1", "2", "3", "1", "1"]);
  assert.equal(root.querySelector(".gh-detail"), undefined);
  root.open = true;
  root.listeners.toggle();
  assert.ok(root.textContent.includes("<img onerror=alert(1)>"));
  assert.ok(root.textContent.includes("Lint"));
  assert.ok(root.textContent.includes("1m 10s"));
  assert.ok(root.textContent.includes("Duration unavailable"));
  assert.equal(root.querySelectorAll("a").length, 1);
  assert.equal(root.querySelector("a").rel, "noopener noreferrer");
  assert.equal(root.querySelector("img"), undefined);
  tick();
  assert.equal(cleared, 7);
  const wait = data.rows[0].wait;
  wait.phase = wait.items[0].phase = "finished";
  wait.activeCount = 0;
  wait.items[0].endedAt = "2026-12-22T17:11:03Z";
  doc.defaultView.setInterval = () => assert.fail("finished timer");
  assert.ok(buildTranscriptCardElement(doc, detectTranscriptCard("", { structuredContent: data })).textContent.includes("1m 03s"));
  assert.equal(duration(-1), "Duration unavailable");
});

test("only canonical HTTPS GitHub URLs become links", () => {
  for (const url of [null, "https://github.com", "https://github.com:443/x", "https://github.com:3000/x",
    "https://github.com.evil.example/", "https://user@github.com/", "https://github.com@evil.example/",
    "http://github.com/", "//github.com/", "javascript:alert(0)", "data:text/html,hello", "https://api.github.com/"]) {
    assert.equal(githubLink(url), null);
  }
  assert.equal(githubLink("https://github.com/octo/repo/pull/5"), "https://github.com/octo/repo/pull/5");
});

test("unverified checks suppress old counts and items, wait and row counts stay independent", () => {
  const { rows } = snapshot(3);
  rows[1].github.checks.state = "unverified";
  rows[2].github.pr.headSha = "newhead";
  assert.deepEqual(checksFor(rows[2]).items, []);
  assert.equal(summary(rows).totals.unverified, 2);
  assert.equal(summary(rows).counts.passed, 3);
  assert.equal(summary(rows).waits, 3);
  assert.ok(rowPriority(rows[0]) < rowPriority(rows[1]));
  rows[1].wait = { phase: "idle", items: [], activeCount: 0 };
  assert.equal(summary(rows).waits, 2);
  const doc = documentFixture();
  assert.ok(waitSummary(doc, rows[0].wait).textContent.includes("Waiting for merge"));
  assert.ok(waitSummary(doc, rows[1].wait).textContent.includes("Idle"));
  assert.ok(dualTime(doc, "2026-07-01T17:10:00Z").textContent.includes("18:10 BST"));
  assert.ok(dualTime(doc, "2026-12-22T17:10:00Z").textContent.includes("00:10 ICT"));
});

test("row replacement and removal require a continuous stream, consistent key, scope and valid payload", () => {
  const base = snapshot();
  const row = structuredClone(base.rows[0]);
  delete row.github.pr.title;
  const event = { type: "upsert", row, rowKey: row.rowKey, observedAt: base.observedAt, schemaVersion: 1, generation: "a", sequence: 2 };
  const next = applyDashboardEvent(base, "upsert", event);
  assert.equal(next.rows[0].github.pr.title, undefined);
  assert.equal(base.rows[0].github.pr.title, "Check release");
  for (const invalid of [{ generation: "b" }, { sequence: 1 }, { sequence: 3 }, { rowKey: "wrong" },
    { scope: { kind: "thread" } }, { row: null }, { schemaVersion: 2 }, { type: "remove" }]) {
    assert.equal(applyDashboardEvent(base, "upsert", { ...event, ...invalid }), null);
  }
  const remove = { ...event, type: undefined, row: undefined, kind: "remove", sequence: 3 };
  assert.equal(applyDashboardEvent(next, "snapshot", base), null);
  assert.deepEqual(applyDashboardEvent(next, "remove", remove).rows, []);
  const bad = snapshot();
  bad.rows[0].github.checks.counts.passed = -1;
  assert.equal(applyDashboardEvent(null, "snapshot", bad), null);
  assert.equal(applyDashboardEvent(null, "upsert", event), null);
});

function fakeWindow() {
  const streams = [];
  const timers = new Map();
  return Object.assign(new EventTarget(), {
    location: { href: "https://example.org/" }, streams, timers,
    EventSource: class {
      constructor(url) { this.url = url; streams.push(this); }
      close() { this.closed = true; }
      addEventListener(kind, fn) { this[kind] = fn; }
    },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(id) { timers.delete(id); },
    retry() { const [fn] = timers.keys(); timers.delete(fn); fn(); },
  });
}

test("SSE checks UTF-8 bytes before JSON.parse and keeps the last good snapshot through recovery", t => {
  const win = fakeWindow();
  const seen = [];
  const stop = connectDashboard("/events", (...args) => seen.push(args), win);
  const parse = t.mock.method(JSON, "parse");
  const good = JSON.stringify(snapshot()).padEnd(ciLimits.bytes);
  win.streams[0].snapshot({ data: good });
  const [status, healthy] = seen[0];
  assert.equal(status, "Live");
  assert.equal(parse.mock.callCount(), 1);
  for (const raw of [good + " ", JSON.stringify({ title: "界".repeat(Math.ceil(ciLimits.bytes / 3)) })]) {
    const stream = win.streams.at(-1);
    stream.snapshot({ data: raw });
    assert.equal(parse.mock.callCount(), 1);
    assert.equal(stream.closed, true);
    assert.equal(seen.at(-1)[0], "Offline");
    assert.equal(seen.at(-1)[1], healthy);
    win.retry();
  }
  const next = win.streams.at(-1);
  next.snapshot({ data: JSON.stringify({ ...snapshot(), sequence: 2 }) });
  const restored = seen.at(-1)[1];
  assert.equal(seen.at(-1)[0], "Live");
  const row = snapshot().rows[0];
  row.github.pr.title = "x".repeat(ciLimits.text + 1);
  next.upsert({ data: JSON.stringify({ ...upsert(row), sequence: 3 }) });
  assert.equal(seen.at(-1)[0], "Offline");
  assert.equal(seen.at(-1)[1], restored);
  stop();
});

test("disabled without configuration, registry changes via runtime config and host events only", async () => {
  const win = fakeWindow();
  for (const value of [undefined, "", "data:,x", "http://elsewhere.example/events", "//other.example/events",
    "https://user:pw@example.org/events", "/events?token=secret", "events"]) {
    assert.equal(eventsUrl(value, win.location.href), null);
    connectDashboard(value, assert.fail, win)();
  }
  assert.equal(win.streams.length, 0);
  const registry = createStickyWidgetRegistry(win);
  assert.equal(registry.getSnapshot().length, 0);
  const stop = registry.subscribe(() => {});
  const register = eventsUrl => win.dispatchEvent(new CustomEvent("t3-sticky-widget-register",
    { detail: { widgetId: "gh-watcher", eventsUrl } }));
  register("/events");
  assert.equal(registry.getSnapshot()[0].url, "https://example.org/events");
  register("");
  stop();
  register("/events");
  assert.equal(registry.getSnapshot().length, 0);
  const config = createRuntimeConfigStore({ windowImpl: win, fetchImpl: async () => ({
    ok: true, json: () => ({ ghWatcher: { eventsUrl: "/api/dashboard/events" } }),
  }) });
  await config.load();
  assert.equal(config.stickyWidgets.getSnapshot()[0].url, "https://example.org/api/dashboard/events");
  assert.equal(win.streams.length, 0);
});

test("reconnect rejects replayed snapshots and requires a fresh baseline before deltas", () => {
  const win = fakeWindow();
  const seen = [];
  const stop = connectDashboard("/events", (...args) => seen.push(args), win);
  const send = event => win.streams.at(-1)[event.type]({
    data: JSON.stringify(event), lastEventId: event.generation + ":" + event.sequence,
  });
  const original = workflowSnapshot();
  send(original);
  const newer = { ...snapshot(2), generation: "r2", sequence: 5 };
  newer.rows[0].github.pr.headSha = "12345678";
  send(newer);
  const remove = { schemaVersion: 1, type: "remove", generation: "r2", sequence: 6,
    observedAt: newer.observedAt, rowKey: newer.rows[1].rowKey };
  send(remove);
  const [status, latest] = seen.at(-1);
  assert.equal(status, "Live");
  assert.equal(latest.sequence, 6);
  assert.equal(latest.rows.length, 1);
  assert.equal(checksFor(latest.rows[0]).state, "unverified");
  win.streams.at(-1).onerror();
  for (const replay of [original, { ...original, sequence: 6 }, remove, { ...remove, sequence: 7 }]) {
    win.retry();
    win.streams.at(-1).onopen();
    send(replay);
    assert.equal(seen.at(-1)[0], "Offline");
    assert.equal(seen.at(-1)[1], latest);
  }
  win.retry();
  const restart = { ...snapshot(0), generation: "r3" };
  send(restart);
  assert.deepEqual(seen.at(-1), ["Live", restart]);
  stop();
});

test("bounded retries keep last good rows, ignore old callbacks and require a fresh snapshot", () => {
  const win = fakeWindow();
  const seen = [];
  const stop = connectDashboard("/events", (...args) => seen.push(args), win);
  const [first] = win.streams;
  first.snapshot({ data: JSON.stringify(snapshot()), lastEventId: "a:1" });
  first.remove({ data: JSON.stringify({ ...snapshot(), type: "remove", sequence: 4, rowKey: "repo#0" }) });
  assert.equal(first.closed, true);
  assert.equal(seen.at(-1)[0], "Offline");
  assert.equal(seen.at(-1)[1].rows.length, 1);
  first.onerror();
  assert.equal(win.timers.size, 1);
  for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
    assert.deepEqual([...win.timers.values()], [delay]);
    win.retry();
    const stream = win.streams.at(-1);
    stream.onopen();
    assert.equal(seen.at(-1)[0], "Refreshing");
    stream.upsert({ data: "{}" });
  }
  win.retry();
  const last = win.streams.at(-1);
  last.snapshot({ data: JSON.stringify({ ...snapshot(0), sequence: 2 }) });
  assert.equal(seen.at(-1)[0], "Live");
  last.snapshot({ data: "bad" });
  assert.deepEqual([...win.timers.values()], [1000]);
  stop();
  assert.equal(win.timers.size, 0);
});

test("two panes share one source, batch a frame and close on the last unmount", () => {
  const doc = documentFixture();
  const win = doc.defaultView = fakeWindow();
  let frame;
  win.requestAnimationFrame = fn => { frame = fn; return 1; };
  const roots = [doc.createElement("div"), doc.createElement("div")];
  const stops = roots.map(root => mountGhWatcher(root, "/events"));
  assert.equal(win.streams.length, 1);
  const [stream] = win.streams;
  stream.snapshot({ data: JSON.stringify(snapshot()) });
  stream.remove({ data: JSON.stringify({ ...snapshot(), type: "remove", sequence: 2, rowKey: "repo#0" }) });
  frame();
  assert.ok(roots.every(root => root.textContent.includes("No watches")));
  stops[0]();
  assert.ok(!stream.closed);
  stops[1]();
  assert.equal(stream.closed, true);
});

test("workflow focus follows the same link or disclosure across status sorting and removal", () => {
  const doc = documentFixture();
  const root = doc.createElement("div");
  const initial = workflowSnapshot();
  const [build, deploy] = initial.rows[0].github.checks.items;
  let update;
  const stop = mountGhWatcher(root, "/events", (_url, _win, render) => {
    update = render;
    render("Live", initial);
    return () => {};
  });
  root.querySelector(".gh-pill").onclick();
  const header = root.querySelector(".gh-row");
  header.onclick();
  const sorted = structuredClone(initial);
  sorted.rows[0].github.checks.items[0].state = "passed";
  root.querySelector("a").focus();
  update("Live", sorted);
  assert.equal(root.querySelector("a").href, deploy.url);
  assert.ok(root.contains(doc.activeElement));
  assert.equal(doc.activeElement.href, build.url);
  const opened = [];
  doc.defaultView.desktopBridge = { openExternal: href => opened.push(href) };
  doc.activeElement.listeners.click({ preventDefault() {} });
  assert.deepEqual(opened, [build.url]);
  root.querySelectorAll("summary").find(node => node.textContent.includes(build.name)).focus();
  update("Live", initial);
  assert.equal(doc.activeElement, root.querySelector("summary"));
  const removed = structuredClone(initial);
  removed.rows[0].github.checks.items.shift();
  update("Live", removed);
  assert.equal(doc.activeElement, header);
  stop();
});

test("open rows remain selected across head changes, hide old results, and release focus on removal", () => {
  const doc = documentFixture();
  const root = doc.createElement("div");
  const initial = snapshot(2);
  let update;
  const stop = mountGhWatcher(root, "/events", (_url, _win, render) => {
    update = render;
    render("Live", initial);
    return () => {};
  });
  root.querySelector(".gh-pill").onclick();
  const [first, second] = root.querySelectorAll(".gh-row");
  first.onclick();
  first.onkeydown({ key: "End", preventDefault() {} });
  assert.equal(doc.activeElement, second);
  first.focus();
  const next = structuredClone(initial);
  next.rows[0].github.pr.headSha = "12345678";
  update("Live", next);
  assert.equal(first.getAttribute("aria-expanded"), "true");
  assert.equal(doc.activeElement, first);
  assert.ok(first.textContent.includes("Checks unverified for 1234567"));
  assert.ok(!root.querySelector(".gh-detail").textContent.includes("Lint"));
  update("Offline", next);
  assert.ok(root.querySelector(".gh-banner").textContent.includes("Disconnected"));
  update("Refreshing", next);
  assert.ok(root.querySelector(".gh-banner").textContent.includes("Refreshing"));
  const stale = { ...next, source: { state: "error", warning: "private diagnostics" }, rows: next.rows.slice(1) };
  update("Live", stale);
  assert.equal(doc.activeElement, second);
  assert.equal(root.querySelector(".gh-detail"), undefined);
  assert.ok(root.querySelector(".gh-banner").textContent.includes("stale"));
  assert.ok(!root.textContent.includes("private diagnostics"));
  stop();
});

test("malformed nested values and stale event IDs never reach the view", () => {
  for (const mutate of [
    row => { row.github.pr.headSha = {}; },
    row => { row.github.checks.items[0].jobs[0].steps.push(null); },
    row => { row.wait.items[0].kinds = [false]; },
    row => { row.target.ref = ""; },
  ]) {
    const data = card();
    mutate(data.rows[0]);
    assert.equal(detectTranscriptCard("", { envelope: data }), null);
  }
  const win = fakeWindow();
  const seen = [];
  const stop = connectDashboard("/events", state => seen.push(state), win);
  win.streams[0].snapshot({ data: JSON.stringify(snapshot()), lastEventId: "b:1" });
  assert.deepEqual(seen, ["Offline"]);
  stop();
});

test("wait phases and finished outcomes are independent of the current GitHub result", () => {
  const doc = documentFixture();
  const wait = snapshot().rows[0].wait;
  const entry = wait.items[0];
  for (const phase of ["stale", "unknown", "finished"]) {
    wait.phase = entry.phase = phase;
    entry.heartbeatAt = entry.startedAt;
    entry.endedAt = entry.startedAt;
    entry.outcome = "matched";
    entry.matchedKind = "changes_requested";
    const line = waitSummary(doc, wait).textContent;
    assert.ok(line.toLowerCase().includes(phase));
    assert.equal(line.includes("Matched changes requested (waited for merge)"), phase === "finished");
  }
});
