import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { readEventEnvelope, validateEventEnvelope } from "../src/structured-envelopes.mjs";
import {
  STOP_HOOK_COPY,
  formatStopHookLabel,
  isStopHookEvent,
  normalizeStopHookEvent,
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
  assert.match(css, /\.t3-stop-hook\s+\.t3-system-event-summary[\s\S]*min-width:\s*0/);
  assert.match(css, /\.t3-stop-hook-reason[\s\S]*overflow-wrap:\s*anywhere/);
});
