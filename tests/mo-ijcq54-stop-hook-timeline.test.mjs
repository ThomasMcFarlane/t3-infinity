import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { readEventEnvelope, validateEventEnvelope } from "../src/structured-envelopes.mjs";
import {
  STOP_HOOK_COPY,
  formatStopHookLabel,
  formatStopHookSeverity,
  isStopHookEvent,
  normalizeStopHookEvent,
  resolveStopHookLocale,
} from "../src/stop-hook-event.mjs";
import {
  isSystemEventMessage,
  parseSystemEventMessage,
  renderSystemEventOrUserRow,
  SystemEventRow,
} from "../src/system-event-rows.mjs";
import { mapT3RowsToRailEntries } from "../src/t3-transcript-rail.mjs";

function createFakeJsx() {
  const Fragment = Symbol("Fragment");
  return {
    Fragment,
    jsx(type, props, key) {
      return { type, props, key };
    },
    jsxs(type, props, key) {
      return { type, props, key };
    },
  };
}

function createFakeReact(initialState = []) {
  const states = [...initialState];
  let cursor = 0;
  return {
    Fragment: Symbol("React.Fragment"),
    useState(init) {
      const idx = cursor++;
      if (idx >= states.length) {
        states[idx] = typeof init === "function" ? init() : init;
      }
      const setState = (next) => {
        states[idx] = typeof next === "function" ? next(states[idx]) : next;
      };
      return [states[idx], setState];
    },
    reset() {
      cursor = 0;
    },
  };
}

function collectByClass(node, className, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) collectByClass(child, className, out);
    return out;
  }
  const cls = node.props?.className;
  if (typeof cls === "string" && cls.split(/\s+/).includes(className)) {
    out.push(node);
  }
  if (node.props?.children !== undefined) {
    collectByClass(node.props.children, className, out);
  }
  return out;
}

const FULL_EVENT = {
  schema: "t3.event.v1",
  kind: "stop_hook.blocked",
  gateId: "unanswered-question",
  severity: "block",
  reason: "Ask the open design question before closing the turn.",
  runId: "run-991",
  createdAt: "2026-12-31T12:00:00Z",
  extraUnknownField: { preserved: true, count: 2 },
};

test("validateEventEnvelope accepts stop_hook.blocked with all fields and unknown extras", () => {
  const checked = validateEventEnvelope(FULL_EVENT);
  assert.ok(checked);
  assert.equal(checked.kind, "stop_hook.blocked");
  assert.deepEqual(checked.extraUnknownField, { preserved: true, count: 2 });
  assert.ok(Object.isFrozen(checked));

  const normalized = normalizeStopHookEvent(checked);
  assert.deepEqual(normalized, {
    gateId: "unanswered-question",
    severity: "block",
    reason: "Ask the open design question before closing the turn.",
    runId: "run-991",
    createdAt: "2026-12-31T12:00:00Z",
  });
});

test("validateEventEnvelope accepts minimal stop_hook.blocked with missing optional fields", () => {
  const minimal = { schema: "t3.event.v1", kind: "stop_hook.blocked" };
  const checked = validateEventEnvelope(minimal);
  assert.ok(checked);
  assert.deepEqual(normalizeStopHookEvent(checked), {
    gateId: "",
    severity: "block",
    reason: "",
    runId: "",
    createdAt: "",
  });
  assert.equal(formatStopHookLabel("", "en-GB"), "Stop hook blocked");
  assert.equal(formatStopHookLabel("child-cleanup", "en-GB"), "Stop hook blocked · child-cleanup");
});

test("system.event with eventType or payload.eventType stop_hook.blocked is accepted", () => {
  const viaEventType = {
    schema: "t3.event.v1",
    kind: "system.event",
    badge: "Guard",
    eventType: "stop_hook.blocked",
    summary: "Blocked by gate",
    source: { threadId: "t1", environmentId: "hq0", projectId: "p1" },
    fields: { gateId: "turn-receipt", severity: "warning", reason: "Missing receipt." },
  };
  const viaPayload = {
    schema: "t3.event.v1",
    kind: "system.event",
    payload: {
      eventType: "stop_hook.blocked",
      gateId: "inbox-discipline",
      severity: "error",
      reason: "Do not dump logs into Inbox.",
    },
  };

  for (const env of [viaEventType, viaPayload]) {
    assert.ok(isStopHookEvent(env));
    assert.ok(validateEventEnvelope(env));
    const parsed = parseSystemEventMessage("", { message: { envelope: env } });
    assert.ok(parsed);
    assert.equal(parsed.kind, "stop_hook.blocked");
  }
  assert.equal(parseSystemEventMessage("", { message: { envelope: viaEventType } }).gateId, "turn-receipt");
  assert.equal(parseSystemEventMessage("", { message: { envelope: viaPayload } }).severity, "error");
});

test("raw turn_item / message text carrying a t3.event.v1 stop_hook.blocked envelope parses", () => {
  const raw = JSON.stringify(FULL_EVENT);
  const parsed = parseSystemEventMessage(raw, {});
  assert.ok(parsed);
  assert.equal(parsed.kind, "stop_hook.blocked");
  assert.equal(parsed.gateId, "unanswered-question");
  assert.ok(isSystemEventMessage({ text: raw }));

  // Structured metadata wins and never reads message.text.
  const message = {
    envelope: { ...FULL_EVENT, gateId: "openui-enforcement" },
    get text() {
      assert.fail("should not read message.text when envelope exists");
    },
  };
  assert.equal(readEventEnvelope(message).gateId, "openui-enforcement");
  assert.equal(parseSystemEventMessage(undefined, { message }).gateId, "openui-enforcement");
});

test("SystemEventRow renders stop_hook.blocked collapsed by default and expands cleanly", () => {
  const jsx = createFakeJsx();
  const React = createFakeReact();
  const parsed = parseSystemEventMessage("", { message: { envelope: FULL_EVENT } });

  const collapsedTree = SystemEventRow({ React, jsx, parsed, locale: "en-GB" });
  const collapsedBadge = collectByClass(collapsedTree, "t3-system-event-badge")[0];
  assert.equal(collapsedBadge.props.children, "Stop hook blocked · unanswered-question");
  const collapsedSummary = collectByClass(collapsedTree, "t3-system-event-summary")[0];
  assert.equal(collapsedSummary.props.children, FULL_EVENT.reason);
  assert.equal(collectByClass(collapsedTree, "t3-system-event-details").length, 0);

  const toggleBtn = collectByClass(collapsedTree, "t3-system-event-toggle")[0];
  assert.equal(toggleBtn.props["aria-expanded"], false);
  assert.equal(toggleBtn.props.title, STOP_HOOK_COPY["en-GB"].showReason);

  // Toggle open.
  toggleBtn.props.onClick();
  React.reset();
  const expandedTree = SystemEventRow({ React, jsx, parsed, locale: "en-GB" });
  assert.equal(collectByClass(expandedTree, "t3-system-event-details").length, 1);
  assert.equal(collectByClass(expandedTree, "t3-stop-hook-reason")[0].props.children, FULL_EVENT.reason);
  assert.equal(
    collectByClass(expandedTree, "t3-system-event-toggle")[0].props.title,
    STOP_HOOK_COPY["en-GB"].hideReason,
  );
  const metaText = JSON.stringify(collectByClass(expandedTree, "t3-stop-hook-meta"));
  assert.match(metaText, /unanswered-question/);
  assert.match(metaText, /Block/);
  assert.match(metaText, /run-991/);

  // Thai localization.
  React.reset();
  const thTree = SystemEventRow({ React, jsx, parsed, locale: "th" });
  assert.equal(
    collectByClass(thTree, "t3-system-event-badge")[0].props.children,
    `${STOP_HOOK_COPY.th.label} · unanswered-question`,
  );
  assert.equal(
    collectByClass(thTree, "t3-system-event-toggle")[0].props.title,
    STOP_HOOK_COPY.th.hideReason,
  );
});

test("stop_hook.blocked rejects prototype pollution and unsafe attachments, renders reason as plain text", () => {
  const polluted = JSON.parse('{"schema":"t3.event.v1","kind":"stop_hook.blocked","__proto__":{"polluted":true}}');
  assert.equal(validateEventEnvelope(polluted), null);
  assert.equal(Object.prototype.polluted, undefined);

  const unsafeAttachment = { ...FULL_EVENT, attachments: [{ url: "javascript:alert(1)" }] };
  assert.equal(validateEventEnvelope(unsafeAttachment), null);

  const xssReason = "<script>alert(1)</script> Missing <mo-id>";
  const parsed = parseSystemEventMessage("", {
    message: { envelope: { ...FULL_EVENT, reason: xssReason } },
  });
  assert.ok(parsed);
  const jsx = createFakeJsx();
  const React = createFakeReact();
  const tree = SystemEventRow({ React, jsx, parsed, defaultExpanded: true });
  const reasonNode = collectByClass(tree, "t3-stop-hook-reason")[0];
  assert.equal(reasonNode.props.children, xssReason);
  assert.equal(reasonNode.props.dangerouslySetInnerHTML, undefined);
  assert.doesNotMatch(JSON.stringify(tree), /dangerouslySetInnerHTML/);
});

test("renderSystemEventOrUserRow dispatches stop_hook.blocked and transcript rail does not throw without source", () => {
  const jsx = createFakeJsx();
  const React = createFakeReact();
  const row = { id: "r1", kind: "message", message: { role: "user", envelope: FULL_EVENT } };
  const rendered = renderSystemEventOrUserRow({
    React,
    jsx,
    row,
    renderAutomation: () => assert.fail("should not render automation"),
    renderUser: () => assert.fail("should not render user"),
  });
  assert.equal(rendered.type, SystemEventRow);
  assert.equal(rendered.props.parsed.kind, "stop_hook.blocked");

  assert.doesNotThrow(() => {
    mapT3RowsToRailEntries({ rows: [row], includeIcons: true, projects: [], threadShells: [] });
  });
});

test("system-event-rows.css has no thick left accent border and sets min-width: 0", () => {
  const css = fs.readFileSync(new URL("../src/system-event-rows.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /border-left\s*:\s*[34]px\s+solid/i);
  assert.match(css, /\.t3-stop-hook\s+\.t3-system-event-badge[\s\S]*flex:\s*0\s+1\s+auto/);
  assert.match(css, /\.t3-stop-hook\s+\.t3-system-event-summary[\s\S]*min-width:\s*0/);
  assert.match(css, /\.t3-stop-hook-reason[\s\S]*overflow-wrap:\s*anywhere/);
});

test("formatStopHookSeverity is prototype-safe for __proto__ and constructor", () => {
  for (const dangerous of ["__proto__", "constructor"]) {
    const enLabel = formatStopHookSeverity(dangerous, "en-GB");
    const thLabel = formatStopHookSeverity(dangerous, "th");
    assert.equal(typeof enLabel, "string");
    assert.equal(typeof thLabel, "string");
    assert.equal(enLabel, dangerous);
    assert.equal(thLabel, dangerous);
    assert.notEqual(enLabel, Object.prototype);
    assert.notEqual(typeof enLabel, "function");
  }
});

test("raw-text stop_hook.blocked parsing rejects user-authored web messages", () => {
  const raw = JSON.stringify(FULL_EVENT);
  assert.equal(parseSystemEventMessage(raw, { message: { creationSource: "web" } }), null);
  assert.equal(parseSystemEventMessage(raw, { message: { createdBy: "user" } }), null);
  assert.equal(isSystemEventMessage({ text: raw, creationSource: "web" }), false);
  assert.equal(isSystemEventMessage({ text: raw, createdBy: "user" }), false);
  assert.ok(parseSystemEventMessage(raw, { message: { creationSource: "mcp" } }));
});

test("expanded stop_hook.blocked shows Raw JSON disclosure only when extra unknown fields exist", () => {
  const jsx = createFakeJsx();
  const React = createFakeReact();
  const withExtras = parseSystemEventMessage("", { message: { envelope: FULL_EVENT } });
  const extraTree = SystemEventRow({ React, jsx, parsed: withExtras, defaultExpanded: true });
  const debugSections = collectByClass(extraTree, "t3-answered-debug");
  assert.equal(debugSections.length, 1);
  assert.equal(debugSections[0].props.children[0].props.children, "Raw JSON");
  assert.match(debugSections[0].props.children[1].props.children, /extraUnknownField/);

  React.reset();
  const cleanEvent = {
    schema: "t3.event.v1",
    kind: "stop_hook.blocked",
    gateId: "clean-gate",
    severity: "block",
    reason: "No unknown fields.",
  };
  const cleanParsed = parseSystemEventMessage("", { message: { envelope: cleanEvent } });
  const cleanTree = SystemEventRow({ React, jsx, parsed: cleanParsed, defaultExpanded: true });
  assert.equal(collectByClass(cleanTree, "t3-answered-debug").length, 0);
});

test("railPreviewText uses normalised stop-hook text and ignores non-string summary", () => {
  const stopRow = { id: "s1", kind: "message", message: { role: "user", envelope: FULL_EVENT } };
  const stopEntries = mapT3RowsToRailEntries({ rows: [stopRow], includeIcons: true, projects: [], threadShells: [] });
  assert.equal(stopEntries[0].text, FULL_EVENT.reason);

  const labelOnlyRow = {
    id: "s2",
    kind: "message",
    message: {
      role: "user",
      envelope: { schema: "t3.event.v1", kind: "stop_hook.blocked", gateId: "gate-only" },
    },
  };
  const labelEntries = mapT3RowsToRailEntries({ rows: [labelOnlyRow], includeIcons: true, projects: [], threadShells: [] });
  assert.equal(labelEntries[0].text, "Stop hook blocked · gate-only");

  const objSummaryRow = {
    id: "s3",
    kind: "message",
    message: {
      role: "user",
      text: "Fallback row text",
      envelope: { schema: "t3.event.v1", kind: "stop_hook.blocked", summary: { bad: true } },
    },
  };
  const objEntries = mapT3RowsToRailEntries({ rows: [objSummaryRow], includeIcons: true, projects: [], threadShells: [] });
  assert.notEqual(objEntries[0].text, "[object Object]");
});

test("markerFromEnvelope normalises stop-hook summary and rejects non-string source IDs", () => {
  const validSource = { environmentId: "hq0", projectId: "proj-1" };
  const projects = [{ id: "proj-1", environmentId: "hq0", title: "Demo Project" }];

  // (a) summary: { bad: true } never becomes "[object Object]"
  const badSummaryRow = {
    id: "m1",
    kind: "message",
    message: {
      role: "user",
      envelope: {
        schema: "t3.event.v1",
        kind: "stop_hook.blocked",
        source: validSource,
        gateId: "gate-a",
        summary: { bad: true },
      },
    },
  };
  const badSummaryEntries = mapT3RowsToRailEntries({
    rows: [badSummaryRow],
    includeIcons: true,
    projects,
    threadShells: [],
  });
  assert.equal(badSummaryEntries.length, 1);
  assert.equal(badSummaryEntries[0].role, "anchor");
  assert.equal(badSummaryEntries[0].source.summary, "Stop hook blocked · gate-a");
  assert.notEqual(badSummaryEntries[0].text, "[object Object]");

  // (b) reason set with no summary uses reason
  const reasonOnlyRow = {
    id: "m2",
    kind: "message",
    message: {
      role: "user",
      envelope: {
        schema: "t3.event.v1",
        kind: "stop_hook.blocked",
        source: validSource,
        reason: "Wait for CI green before closing.",
      },
    },
  };
  const reasonOnlyEntries = mapT3RowsToRailEntries({
    rows: [reasonOnlyRow],
    includeIcons: true,
    projects,
    threadShells: [],
  });
  assert.equal(reasonOnlyEntries.length, 1);
  assert.equal(reasonOnlyEntries[0].role, "anchor");
  assert.equal(reasonOnlyEntries[0].source.summary, "Wait for CI green before closing.");
  assert.equal(reasonOnlyEntries[0].text, "Wait for CI green before closing.");

  // (c) source IDs as objects are rejected (no anchor marker with [object Object])
  const objSourceRow = {
    id: "m3",
    kind: "message",
    message: {
      role: "user",
      envelope: {
        schema: "t3.event.v1",
        kind: "stop_hook.blocked",
        source: { environmentId: { bad: true }, projectId: { bad: true } },
        reason: "Object source IDs",
      },
    },
  };
  const objSourceEntries = mapT3RowsToRailEntries({
    rows: [objSourceRow],
    includeIcons: true,
    projects,
    threadShells: [],
  });
  assert.equal(objSourceEntries.length, 1);
  assert.equal(objSourceEntries[0].source, null);
  assert.equal(objSourceEntries[0].text, "Object source IDs");
  assert.doesNotMatch(JSON.stringify(objSourceEntries), /\[object Object\]/);
});

test("resolveStopHookLocale checks document.documentElement.lang before navigator.language", () => {
  const prevDoc = globalThis.document;
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  try {
    globalThis.document = { documentElement: { lang: "th-TH" } };
    Object.defineProperty(globalThis, "navigator", { value: { language: "en-US" }, configurable: true });
    assert.equal(resolveStopHookLocale(), "th");

    globalThis.document = { documentElement: { lang: "en-GB" } };
    Object.defineProperty(globalThis, "navigator", { value: { language: "th-TH" }, configurable: true });
    assert.equal(resolveStopHookLocale(), "en-GB");
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
    else delete globalThis.navigator;
  }
});
