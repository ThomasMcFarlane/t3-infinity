import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  isSystemEventMessage,
  parseSystemEventMessage,
  renderQueuedSystemEventOrBubble,
  renderSystemEventOrUserRow,
  summariseAnswers,
  SystemEventRow,
} from "../src/system-event-rows.mjs";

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
    _states: states,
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

const MCP_OPTS = { message: { creationSource: "mcp", createdBy: "agent" } };

test("parseSystemEventMessage parses [momento-bridge] question.answered with multi-line JSON", () => {
  const raw = [
    "[momento-bridge] question.answered",
    "question_id: q_abc123",
    "title: Deploy strategy",
    "answered_by: Thomas",
    "answers:",
    '{"strategy": "canary", "rollback": true}',
  ].join("\n");

  const parsed = parseSystemEventMessage(raw, MCP_OPTS);
  assert.ok(parsed);
  assert.equal(parsed.kind, "momento-question-answered");
  assert.equal(parsed.badge, "Momento");
  assert.equal(parsed.eventType, "question.answered");
  assert.equal(parsed.questionId, "q_abc123");
  assert.equal(parsed.title, "Deploy strategy");
  assert.equal(parsed.answeredBy, "Thomas");
  assert.deepEqual(parsed.answers, { strategy: "canary", rollback: true });
  assert.equal(parsed.answerSummary, "Strategy: canary, Rollback: true");
  assert.equal(parsed.answersJson, JSON.stringify({ strategy: "canary", rollback: true }, null, 2));
});

test("parseSystemEventMessage formats real Momento widget answer objects (selected_labels, selected_option_ids, free_text)", () => {
  const raw = [
    "[momento-bridge] question.answered",
    "question_id: moq-123",
    "title: Release rollout",
    "answered_by: Thomas",
    "decision: approve",
    "answer_source: widget",
    "answers:",
    JSON.stringify({
      deploy_mode: {
        selected_option_ids: ["canary"],
        selected_labels: ["Canary 10%"],
        free_text: "watch eu3",
      },
      region: {
        selected_option_ids: ["eu3", "hq0"],
        selected_labels: [],
        free_text: "",
      },
      note: {
        selected_option_ids: [],
        selected_labels: [],
        free_text: "ship now",
      },
    }),
    "attachments:",
    "none",
  ].join("\n");

  const parsed = parseSystemEventMessage(raw, MCP_OPTS);
  assert.ok(parsed);
  assert.equal(parsed.decision, "approve");
  assert.equal(parsed.answerSource, "widget");
  assert.equal(parsed.hasTrailingSection, true);
  assert.equal(
    parsed.answerSummary,
    "approve · Deploy mode: Canary 10% · watch eu3, Note: ship now",
  );
  assert.ok(!parsed.answerSummary.includes("selected_option_ids"));
});

test("parseSystemEventMessage handles inline JSON answers and invalid JSON fallback", () => {
  const inline = [
    "[momento-bridge] question.answered",
    "question_id: mo-123456",
    "title: Choose env",
    "answered_by: owner",
    'answers: {"env": "staging"}',
  ].join("\n");
  const parsedInline = parseSystemEventMessage(inline, MCP_OPTS);
  assert.equal(parsedInline.answerSummary, "Env: staging");
  assert.equal(parsedInline.questionId, "mo-123456");

  const invalid = [
    "[momento-bridge] question.answered",
    "question_id: q_bad",
    "title: Broken payload",
    "answers:",
    "plain text answer here",
  ].join("\n");
  const parsedInvalid = parseSystemEventMessage(invalid, MCP_OPTS);
  assert.equal(parsedInvalid.answers, null);
  assert.equal(parsedInvalid.answersJson, null);
  assert.equal(parsedInvalid.answerSummary, "plain text answer here");

  const approvalOnly = [
    "[momento-bridge] question.answered",
    "question_id: moq-999",
    "title: Approve deploy",
    "decision: approved",
  ].join("\n");
  const parsedApproval = parseSystemEventMessage(approvalOnly, MCP_OPTS);
  assert.equal(parsedApproval.answerSummary, "approved");
});

test("parseSystemEventMessage handles leading whitespace and generic [momento-bridge] / [system-event]", () => {
  const genericMomento = parseSystemEventMessage("  \n[momento-bridge] question.dismissed\nquestion_id: q_99\n", MCP_OPTS);
  assert.ok(genericMomento);
  assert.equal(genericMomento.kind, "momento-bridge");
  assert.equal(genericMomento.badge, "Momento");
  assert.equal(genericMomento.summary, "question.dismissed");

  const genericMomentoColon = parseSystemEventMessage(
    "[momento-bridge: automated delivery, do not reply]\nquestion.answered\nquestion_id: moq-7",
    MCP_OPTS,
  );
  assert.ok(genericMomentoColon);
  assert.equal(genericMomentoColon.kind, "momento-question-answered");
  assert.equal(genericMomentoColon.badge, "Momento");
  assert.equal(genericMomentoColon.questionId, "moq-7");

  const genericMomentoColonNote = parseSystemEventMessage(
    "[momento-bridge: automated delivery, do not reply]\nBoard sync complete",
    MCP_OPTS,
  );
  assert.ok(genericMomentoColonNote);
  assert.equal(genericMomentoColonNote.kind, "momento-bridge");
  assert.equal(genericMomentoColonNote.badge, "Momento");
  assert.equal(genericMomentoColonNote.summary, "Board sync complete");

  const genericSystem = parseSystemEventMessage("[system-event] ci.completed\nstatus: green", MCP_OPTS);
  assert.ok(genericSystem);
  assert.equal(genericSystem.kind, "system-event");
  assert.equal(genericSystem.badge, "System");
  assert.equal(genericSystem.summary, "ci.completed");
});

test("origin metadata gating keeps [system-event] strictly MCP-only while structured [momento-bridge] deliveries work without MCP", () => {
  const systemText = "[system-event] ci.completed\nstatus: green";
  const momentoText = "[momento-bridge] question.answered\nquestion_id: q1\ntitle: T";

  // Genuine MCP deliveries match (from message or projectedItem)
  assert.ok(parseSystemEventMessage(systemText, { message: { creationSource: "mcp" } }));
  assert.ok(parseSystemEventMessage(momentoText, { message: { creationSource: "mcp", createdBy: "agent" } }));
  assert.ok(parseSystemEventMessage(systemText, { projectedItem: { item: { creationSource: "mcp" } } }));

  // [system-event] MUST still strictly require creationSource === "mcp"
  assert.equal(parseSystemEventMessage(systemText), null);
  assert.equal(parseSystemEventMessage(systemText, { message: { id: "m1", role: "user", text: systemText } }), null);
  assert.equal(parseSystemEventMessage(systemText, { message: { creationSource: "user" } }), null);
  assert.equal(parseSystemEventMessage(systemText, { message: { creationSource: "web", createdBy: "agent" } }), null);
  assert.equal(parseSystemEventMessage(systemText, { message: { createdBy: "agent" } }), null);

  // Structured [momento-bridge] deliveries match even when creationSource is missing/web/server/provider
  for (const opts of [
    {},
    { message: { id: "m2", role: "user", text: momentoText } },
    { message: { creationSource: "web", createdBy: "user" } },
    { message: { creationSource: "server", createdBy: "agent" } },
    { message: { creationSource: "provider" } },
  ]) {
    const parsed = parseSystemEventMessage(momentoText, opts);
    assert.ok(parsed, `expected structured [momento-bridge] delivery to parse for ${JSON.stringify(opts)}`);
    assert.equal(parsed.kind, "momento-question-answered");
    assert.equal(parsed.questionId, "q1");
  }

  // Ordinary prose starting with [momento-bridge] without MCP metadata MUST NOT match
  assert.equal(parseSystemEventMessage("[momento-bridge] is really helpful in chat", { message: { creationSource: "web" } }), null);
  assert.equal(parseSystemEventMessage("[momento-bridge] looks broken today"), null);
});

test("parseSystemEventMessage resists ReDoS headers and deeply nested JSON arrays", () => {
  const start = Date.now();
  const maliciousHeader = `[momento-bridge] question.answered\na:${" ".repeat(100000)}\r\nquestion_id: q1`;
  const parsedHeader = parseSystemEventMessage(maliciousHeader, MCP_OPTS);
  const elapsedMs = Date.now() - start;
  assert.ok(parsedHeader);
  assert.ok(elapsedMs < 200, `expected linear-time header parsing, took ${elapsedMs}ms`);

  let nested = "leaf";
  for (let i = 0; i < 2000; i += 1) nested = [nested];
  assert.doesNotThrow(() => {
    const summary = summariseAnswers({ deep: nested });
    assert.ok(summary.includes("[…]"));
  });
});

test("normal user messages return null and pass through untouched", () => {
  assert.equal(parseSystemEventMessage("Hello, please fix the bug.", MCP_OPTS), null);
  assert.equal(parseSystemEventMessage("Here is an example: [momento-bridge] mid-sentence", MCP_OPTS), null);
  assert.equal(parseSystemEventMessage("Quoted [system-event] text", MCP_OPTS), null);
  assert.equal(isSystemEventMessage({ role: "user", creationSource: "mcp", text: "Just a normal prompt" }), false);

  const jsx = createFakeJsx();
  const React = createFakeReact();
  const sentinelUser = { kind: "user-bubble" };
  const sentinelAuto = { kind: "auto-bubble" };

  const userOut = renderSystemEventOrUserRow({
    React,
    jsx,
    row: { message: { text: "Normal user message" } },
    parsedMessage: { text: "Normal user message", attribution: null },
    renderAutomation: () => sentinelAuto,
    renderUser: () => sentinelUser,
  });
  assert.equal(userOut, sentinelUser);

  const autoOut = renderSystemEventOrUserRow({
    React,
    jsx,
    row: { message: { text: "Scheduled task run" } },
    parsedMessage: { text: "Scheduled task run", attribution: "automation" },
    renderAutomation: () => sentinelAuto,
    renderUser: () => sentinelUser,
  });
  assert.equal(autoOut, sentinelAuto);
});

test("SystemEventRow renders compact single-line summary and toggles expanded details", () => {
  const jsx = createFakeJsx();
  const React = createFakeReact();
  const raw = [
    "[momento-bridge] question.answered",
    "question_id: q_42",
    "title: Release target",
    "answered_by: Thomas",
    "decision: approve",
    "answer_source: widget",
    "answers:",
    '{"env": "prod", "region": "eu"}',
  ].join("\n");
  const parsed = parseSystemEventMessage(raw, MCP_OPTS);

  // Collapsed render
  React.reset();
  const collapsed = SystemEventRow({ React, jsx, parsed, note: null });
  assert.equal(collapsed.props.className, "t3-system-event-row");
  assert.equal(collapsed.props["data-t3-system-event"], "momento-question-answered");

  const toggles = collectByClass(collapsed, "t3-system-event-toggle");
  assert.equal(toggles.length, 1);
  assert.equal(toggles[0].props["aria-expanded"], false);
  assert.equal(collectByClass(collapsed, "t3-system-event-badge")[0].props.children, "Answered");
  assert.equal(collectByClass(collapsed, "t3-system-event-summary")[0].props.children, "Release target");
  assert.equal(collectByClass(collapsed, "t3-system-event-id")[0].props.children, "q_42");
  assert.equal(collectByClass(collapsed, "t3-system-event-answer")[0].props.children, "approve · Env: prod, Region: eu");
  assert.equal(collectByClass(collapsed, "t3-system-event-details").length, 0);

  // Click toggle to expand
  toggles[0].props.onClick();
  React.reset();
  const expanded = SystemEventRow({ React, jsx, parsed, note: null });
  const expandedToggle = collectByClass(expanded, "t3-system-event-toggle")[0];
  assert.equal(expandedToggle.props["aria-expanded"], true);

  const details = collectByClass(expanded, "t3-system-event-details");
  assert.equal(details.length, 1);
  const pre = collectByClass(details[0], "t3-system-event-raw")[0];
  assert.ok(pre.props.children.includes('"env": "prod"'));
  assert.ok(pre.props.children.includes('"region": "eu"'));

  assert.equal(collectByClass(expanded, "t3-answered-by")[0].props.children, "by Thomas");
  assert.equal(collectByClass(expanded, "t3-answered-id")[0].props.children, "q_42");
  assert.equal(collectByClass(expanded, "t3-answered-title")[0].props.children, "Release target");
  assert.equal(collectByClass(expanded, "t3-answered-label")[0].props.children, "approve");

  // Click toggle again to collapse
  expandedToggle.props.onClick();
  React.reset();
  const reCollapsed = SystemEventRow({ React, jsx, parsed, note: null });
  assert.equal(collectByClass(reCollapsed, "t3-system-event-details").length, 0);
});

test("mo-l5zkts: [momento-bridge: automated delivery, ...] unwraps nested [momento-bridge] question.answered regardless of creationSource", () => {
  const doubleWrapped = [
    "[momento-bridge: automated delivery, not typed directly by the user]",
    "[momento-bridge] question.answered",
    "question_id: moq-zzb2uczo",
    "title: Stop T3 Desktop force-reloading on t3-infinity deploys (mo-nfr1m4)",
    "answered_by: owner@example.com (human)",
    "answers:",
    JSON.stringify({
      desktop_reload_strategy: {
        selected_labels: ["Keep non-blocking state"],
        free_text: "No proxy needed",
      },
    }),
  ].join("\n");

  for (const opts of [
    {},
    { message: { creationSource: "web", createdBy: "user" } },
    { message: { creationSource: "server", createdBy: "agent" } },
    { message: { creationSource: "mcp", createdBy: "user" } },
  ]) {
    const parsed = parseSystemEventMessage(doubleWrapped, opts);
    assert.ok(parsed, `expected automated delivery envelope to parse for ${JSON.stringify(opts)}`);
    assert.equal(parsed.kind, "momento-question-answered");
    assert.equal(parsed.badge, "Momento");
    assert.equal(parsed.questionId, "moq-zzb2uczo");
    assert.equal(parsed.title, "Stop T3 Desktop force-reloading on t3-infinity deploys (mo-nfr1m4)");
    assert.equal(parsed.answeredBy, "owner@example.com (human)");
    assert.equal(
      parsed.answerSummary,
      "Desktop reload strategy: Keep non-blocking state · No proxy needed",
    );
  }

  // Generic automated delivery without question.answered still collapses cleanly on web creationSource
  const genericAuto = [
    "[momento-bridge: automated delivery, not typed directly by the user]",
    "title: New board comment",
    "Check PR #133",
  ].join("\n");
  const parsedGeneric = parseSystemEventMessage(genericAuto, {
    message: { creationSource: "web", createdBy: "user" },
  });
  assert.ok(parsedGeneric);
  assert.equal(parsedGeneric.kind, "momento-bridge");
  assert.equal(parsedGeneric.badge, "Momento");
  assert.equal(parsedGeneric.summary, "New board comment");

  // Unrelated [momento-bridge: custom] without "automated delivery" still requires creationSource === "mcp"
  assert.equal(
    parseSystemEventMessage("[momento-bridge: custom]\nhello", {
      message: { creationSource: "web", createdBy: "user" },
    }),
    null,
  );
});

test("mo-514hua: queued, optimistic/draft, steer, relay-wrapped, and typed [momento-bridge] alerts collapse cleanly", () => {
  const jsx = createFakeJsx();
  const React = createFakeReact();
  const sentinelBubble = { kind: "raw-queued-bubble" };
  const sentinelActions = { kind: "queued-actions" };

  // [T3 Code: ...] relay wrapper + leading whitespace before [momento-bridge]
  const relayWrapped = [
    '  [T3 Code: the agent in T3 thread "mcp:launch:abc" sent this message, not the user.]',
    "",
    "[momento-bridge: alert] Pod CrashLoopBackOff on eu3",
    "severity: P1",
    "service: api-gateway",
  ].join("\n");
  const parsedRelay = parseSystemEventMessage(relayWrapped, {
    message: { creationSource: "web", createdBy: "user" },
  });
  assert.ok(parsedRelay);
  assert.equal(parsedRelay.kind, "momento-bridge");
  assert.equal(parsedRelay.badge, "Momento");
  assert.equal(parsedRelay.summary, "Pod CrashLoopBackOff on eu3");

  // Other t3-momento-bridge colon headers without creationSource: "mcp"
  for (const header of [
    "[momento-bridge: escalation] Owner action required",
    "[momento-bridge: question] Confirm rollout window",
    "[momento-bridge: approval] Pending prod deploy",
    "[momento-bridge: notification] Build green",
    "[MOMENTO-BRIDGE: ALERT] Case-insensitive header",
  ]) {
    const parsed = parseSystemEventMessage(`${header}\ntitle: Test event`);
    assert.ok(parsed, `expected header to parse without mcp: ${header}`);
    assert.equal(parsed.badge, "Momento");
    assert.equal(parsed.summary, "Test event");
  }

  // Relay wrapper followed by ordinary user prose mentioning [momento-bridge] mid-sentence MUST NOT match
  assert.equal(
    parseSystemEventMessage(
      '[T3 Code: the agent in T3 thread "abc" sent this message, not the user.]\n\nPlease investigate [momento-bridge] alerts.',
      MCP_OPTS,
    ),
    null,
  );

  // Optimistic / draft queued message (message: undefined, previewText only)
  React.reset();
  const optimisticOut = renderQueuedSystemEventOrBubble({
    React,
    jsx,
    message: undefined,
    previewText: "[momento-bridge: alert] CPU spike on hq0\nseverity: P1",
    isEditing: false,
    renderBubble: () => sentinelBubble,
    renderActions: () => sentinelActions,
  });
  assert.equal(optimisticOut.type, React.Fragment);
  assert.equal(optimisticOut.props.children.length, 2);
  const queuedNode = optimisticOut.props.children[0];
  assert.equal(queuedNode.type, SystemEventRow);
  assert.equal(queuedNode.props.state, "queued");
  assert.equal(optimisticOut.props.children[1], sentinelActions);

  // Render the SystemEventRow in queued state and verify compact collapsed pill + Queued tag
  const renderedQueued = SystemEventRow({
    React,
    jsx,
    parsed: queuedNode.props.parsed,
    state: queuedNode.props.state,
  });
  assert.equal(renderedQueued.props["data-t3-system-event-state"], "queued");
  assert.equal(collectByClass(renderedQueued, "t3-system-event-state")[0].props.children, "Queued");
  assert.equal(collectByClass(renderedQueued, "t3-system-event-details").length, 0);

  // Editing a queued bridge message falls back to normal editable bubble
  const editingOut = renderQueuedSystemEventOrBubble({
    React,
    jsx,
    message: { text: "[momento-bridge: alert] CPU spike" },
    previewText: "[momento-bridge: alert] CPU spike",
    isEditing: true,
    renderBubble: () => sentinelBubble,
    renderActions: () => sentinelActions,
  });
  assert.equal(editingOut, sentinelBubble);

  // Normal human queued message passes through untouched
  const normalQueuedOut = renderQueuedSystemEventOrBubble({
    React,
    jsx,
    message: { text: "Please look into [momento-bridge] mid-sentence" },
    previewText: "Please look into [momento-bridge] mid-sentence",
    isEditing: false,
    renderBubble: () => sentinelBubble,
    renderActions: () => sentinelActions,
  });
  assert.equal(normalQueuedOut, sentinelBubble);

  // Timeline steer and promoted_queued_to_steer [momento-bridge] deliveries stay compact with Steer state
  for (const intent of ["steer", "promoted_queued_to_steer"]) {
    const steerOut = renderSystemEventOrUserRow({
      React,
      jsx,
      row: {
        message: {
          text: "[momento-bridge] alert.raised\ntitle: Disk 95% full on eu4\nseverity: P1",
          inputIntent: intent,
        },
      },
      parsedMessage: { text: "[momento-bridge] alert.raised\ntitle: Disk 95% full on eu4", attribution: null },
      renderAutomation: () => ({ kind: "auto" }),
      renderUser: () => ({ kind: "user" }),
    });
    assert.equal(steerOut.type, SystemEventRow);
    assert.equal(steerOut.props.state, intent);
    React.reset();
    const renderedSteer = SystemEventRow({
      React,
      jsx,
      parsed: steerOut.props.parsed,
      state: steerOut.props.state,
    });
    assert.equal(renderedSteer.props["data-t3-system-event-state"], intent);
    assert.equal(collectByClass(renderedSteer, "t3-system-event-state")[0].props.children, "Steer");
    assert.equal(collectByClass(renderedSteer, "t3-system-event-details").length, 0);
  }

  // XSS payloads remain plain React text children (never raw HTML)
  const xssParsed = parseSystemEventMessage(
    '[momento-bridge: alert] <img src=x onerror=alert(1)>\ntitle: <script>alert("xss")</script>',
  );
  assert.ok(xssParsed);
  React.reset();
  const xssCollapsed = SystemEventRow({ React, jsx, parsed: xssParsed });
  const summaryNode = collectByClass(xssCollapsed, "t3-system-event-summary")[0];
  assert.equal(summaryNode.props.children, '<script>alert("xss")</script>');
  assert.equal(summaryNode.props.dangerouslySetInnerHTML, undefined);
});

test("mo-514hua R1: ordinary keyword-leading prose stays expanded while next-line dotted events collapse across timeline, queued, and optimistic paths", () => {
  const jsx = createFakeJsx();
  const React = createFakeReact();
  const sentinelUser = { kind: "user-bubble" };
  const sentinelAuto = { kind: "auto-bubble" };
  const sentinelBubble = { kind: "raw-queued-bubble" };
  const sentinelActions = { kind: "queued-actions" };

  // Ordinary prose starting with a known keyword + space MUST NOT collapse
  for (const prose of [
    "[momento-bridge] status looks wrong to me",
    "[momento-bridge] alert looks noisy today",
    "[momento-bridge] question about the rollout",
    "[momento-bridge] update broke my view",
    "[momento-bridge]\nstatus looks wrong to me",
  ]) {
    assert.equal(parseSystemEventMessage(prose), null, `expected prose not to parse: ${prose}`);
    assert.equal(
      parseSystemEventMessage(prose, { message: { creationSource: "web", createdBy: "user" } }),
      null,
      `expected web prose not to parse: ${prose}`,
    );

    // Timeline path
    const timelineOut = renderSystemEventOrUserRow({
      React,
      jsx,
      row: { message: { text: prose } },
      parsedMessage: { text: prose, attribution: null },
      renderAutomation: () => sentinelAuto,
      renderUser: () => sentinelUser,
    });
    assert.equal(timelineOut, sentinelUser, `expected timeline prose to stay a user bubble: ${prose}`);

    // Queued path
    const queuedOut = renderQueuedSystemEventOrBubble({
      React,
      jsx,
      message: { text: prose },
      previewText: prose,
      isEditing: false,
      renderBubble: () => sentinelBubble,
      renderActions: () => sentinelActions,
    });
    assert.equal(queuedOut, sentinelBubble, `expected queued prose to stay a raw bubble: ${prose}`);

    // Optimistic path (no message object, previewText only)
    const optimisticOut = renderQueuedSystemEventOrBubble({
      React,
      jsx,
      message: undefined,
      previewText: prose,
      isEditing: false,
      renderBubble: () => sentinelBubble,
      renderActions: () => sentinelActions,
    });
    assert.equal(optimisticOut, sentinelBubble, `expected optimistic prose to stay a raw bubble: ${prose}`);
  }

  // Known keyword followed by structured delimiter (:, —, – or |) MUST collapse
  for (const header of [
    "[momento-bridge] status: degraded",
    "[momento-bridge] alert — Pod CrashLoopBackOff",
    "[momento-bridge] alert – CPU spike",
    "[momento-bridge] alert | P1",
  ]) {
    const parsed = parseSystemEventMessage(header);
    assert.ok(parsed, `expected delimited header to parse: ${header}`);
    assert.equal(parsed.badge, "Momento");
    assert.equal(parsed.kind, "momento-bridge");
  }

  // Bare [momento-bridge] with next-line dotted event type MUST collapse across all 3 paths
  for (const structured of [
    "[momento-bridge]\nalert.raised\nseverity: P1\ntitle: Disk 95% full on eu4",
    "[momento-bridge]\n\nalert.raised\ntitle: Disk 95% full on eu4",
    "[momento-bridge]\nalert.raised\nDisk 95% full on eu4",
  ]) {
    const parsed = parseSystemEventMessage(structured);
    assert.ok(parsed, `expected next-line dotted event to parse: ${structured}`);
    assert.equal(parsed.kind, "momento-bridge");
    assert.equal(parsed.eventType, "alert.raised");
    assert.equal(parsed.badge, "Momento");

    // Timeline path
    React.reset();
    const timelineOut = renderSystemEventOrUserRow({
      React,
      jsx,
      row: { message: { text: structured } },
      parsedMessage: { text: structured, attribution: null },
      renderAutomation: () => sentinelAuto,
      renderUser: () => sentinelUser,
    });
    assert.equal(timelineOut.type, SystemEventRow, `expected timeline pill for: ${structured}`);

    // Queued path
    React.reset();
    const queuedOut = renderQueuedSystemEventOrBubble({
      React,
      jsx,
      message: { text: structured },
      previewText: structured,
      isEditing: false,
      renderBubble: () => sentinelBubble,
      renderActions: () => sentinelActions,
    });
    assert.equal(queuedOut.type, React.Fragment, `expected queued pill for: ${structured}`);
    assert.equal(queuedOut.props.children[0].type, SystemEventRow);
    assert.equal(queuedOut.props.children[0].props.state, "queued");

    // Optimistic path
    React.reset();
    const optimisticOut = renderQueuedSystemEventOrBubble({
      React,
      jsx,
      message: undefined,
      previewText: structured,
      isEditing: false,
      renderBubble: () => sentinelBubble,
      renderActions: () => sentinelActions,
    });
    assert.equal(optimisticOut.type, React.Fragment, `expected optimistic pill for: ${structured}`);
    assert.equal(optimisticOut.props.children[0].type, SystemEventRow);
    assert.equal(optimisticOut.props.children[0].props.state, "queued");
  }

  // Bare [momento-bridge] followed by question.answered on next line
  const nextLineQuestion = [
    "[momento-bridge]",
    "question.answered",
    "question_id: moq-nextline",
    "title: Confirm cutover",
    "decision: approve",
  ].join("\n");
  const parsedQuestion = parseSystemEventMessage(nextLineQuestion);
  assert.ok(parsedQuestion);
  assert.equal(parsedQuestion.kind, "momento-question-answered");
  assert.equal(parsedQuestion.questionId, "moq-nextline");
  assert.equal(parsedQuestion.answerSummary, "approve");
});

test("mo-514hua R1: light-mode .t3-system-event-state contrast meets WCAG AA (>= 4.5:1)", () => {
  const css = fs.readFileSync(new URL("../src/system-event-rows.css", import.meta.url), "utf8");
  const lightRule = /:root:not\(\.dark\)\s+\.t3-system-event-state\s*\{([^}]*)\}/.exec(css);
  assert.ok(lightRule, "expected :root:not(.dark) .t3-system-event-state rule");
  const mixMatch = /color:\s*color-mix\(in srgb,\s*var\(--message-foreground,\s*var\(--foreground,\s*(#[0-9a-fA-F]{6})\)\)\s+(\d+)%,\s*var\(--muted-foreground,\s*(#[0-9a-fA-F]{6})\)\)/.exec(
    lightRule[1],
  );
  assert.ok(mixMatch, "expected color-mix blending --message-foreground and --muted-foreground");

  const hexToRgb = (hex) => [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
  const luminance = ([r, g, b]) => {
    const lin = [r, g, b].map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  };
  const contrastRatio = (fg, bg) => {
    const l1 = luminance(fg);
    const l2 = luminance(bg);
    const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
    return (hi + 0.05) / (lo + 0.05);
  };
  const weight = Number(mixMatch[2]) / 100;
  const fgFallback = hexToRgb(mixMatch[1]);
  const mutedFallback = hexToRgb(mixMatch[3]);
  const blend = (a, b, w) => a.map((v, i) => v * w + b[i] * (1 - w));

  // Verify fallback mix and worst-case light Tailwind muted-foreground (#737373) against light pill surfaces
  for (const muted of [mutedFallback, hexToRgb("#71717a"), hexToRgb("#737373")]) {
    const mixed = blend(fgFallback, muted, weight);
    for (const bgHex of ["#ffffff", "#f4f4f5", "#ececef", "#e4e4e7"]) {
      const ratio = contrastRatio(mixed, hexToRgb(bgHex));
      assert.ok(ratio >= 4.5, `expected contrast >= 4.5:1 on ${bgHex}, got ${ratio.toFixed(2)}:1`);
    }
  }
});

test("mo-514hua R2: colon phrase headers, URL lines, and domain names stay visible as normal messages", () => {
  const jsx = createFakeJsx();
  const React = createFakeReact();
  const sentinelUser = { kind: "user-bubble" };
  const sentinelAuto = { kind: "auto-bubble" };
  const sentinelBubble = { kind: "raw-queued-bubble" };
  const sentinelActions = { kind: "queued-actions" };

  // 1. Colon header keyword must match whole token or structured delimiter, not a phrase prefix
  const colonPhraseProse = [
    "[momento-bridge: alert settings] Why is this here?",
    "[momento-bridge: status page] is down again",
    "[momento-bridge: question history] where did this go?",
  ];

  // 2. Ordinary URL lines after [momento-bridge] must not count as structured key: value metadata
  const urlLineProse = [
    "[momento-bridge]\nhttps://example.com/alerts",
    "[momento-bridge]\nhttp://localhost:3000/status",
    "[momento-bridge]\nmailto:owner@example.com",
    "[momento-bridge]\nfile:///etc/hosts",
    "[momento-bridge]\ncustom+scheme://open/item",
  ];

  // 3. Domain names must not be treated as dotted event types
  const domainProse = [
    "[momento-bridge] example.org is unreachable",
    "[momento-bridge] example.org",
    "[momento-bridge]\nexample.org",
    "[momento-bridge]\nexample.org\nPlease check this site",
    "[momento-bridge] status.example.org returned 502",
    "[momento-bridge] docs.github.io looks outdated",
    "[momento-bridge] alert.dev failed to load",
  ];

  for (const prose of [...colonPhraseProse, ...urlLineProse, ...domainProse]) {
    assert.equal(parseSystemEventMessage(prose), null, `expected prose not to parse: ${prose}`);
    assert.equal(
      parseSystemEventMessage(prose, { message: { creationSource: "web", createdBy: "user" } }),
      null,
      `expected web prose not to parse: ${prose}`,
    );

    const timelineOut = renderSystemEventOrUserRow({
      React,
      jsx,
      row: { message: { text: prose } },
      parsedMessage: { text: prose, attribution: null },
      renderAutomation: () => sentinelAuto,
      renderUser: () => sentinelUser,
    });
    assert.equal(timelineOut, sentinelUser, `expected timeline prose to stay a user bubble: ${prose}`);

    const queuedOut = renderQueuedSystemEventOrBubble({
      React,
      jsx,
      message: { text: prose },
      previewText: prose,
      isEditing: false,
      renderBubble: () => sentinelBubble,
      renderActions: () => sentinelActions,
    });
    assert.equal(queuedOut, sentinelBubble, `expected queued prose to stay a raw bubble: ${prose}`);
  }

  // Real structured headers with URL values still parse as metadata, and raw URL lines are ignored
  const realUrlField = parseSystemEventMessage(
    "[momento-bridge] alert.raised\nurl: https://example.com/alerts\nhttps://example.com/ignored\nseverity: P1",
  );
  assert.ok(realUrlField);
  assert.equal(realUrlField.fields.url, "https://example.com/alerts");
  assert.equal(realUrlField.fields.https, undefined);

  // Real colon envelopes with structured delimiters still collapse
  for (const header of [
    "[momento-bridge: alert] Pod CrashLoopBackOff",
    "[momento-bridge: alert: P1] Pod CrashLoopBackOff",
    "[momento-bridge: alert, do not reply]\nPod CrashLoopBackOff",
    "[momento-bridge: alert | P1] Pod CrashLoopBackOff",
    "[momento-bridge: alert — P1] Pod CrashLoopBackOff",
  ]) {
    const parsed = parseSystemEventMessage(header);
    assert.ok(parsed, `expected real colon envelope to parse: ${header}`);
    assert.equal(parsed.badge, "Momento");
  }
});

test("mo-514hua R3: non-bridge header keys, event-shaped prose, and multi-segment domains stay visible", () => {
  const jsx = createFakeJsx();
  const React = createFakeReact();
  const sentinelUser = { kind: "user-bubble" };
  const sentinelAuto = { kind: "auto-bubble" };
  const sentinelBubble = { kind: "raw-queued-bubble" };
  const sentinelActions = { kind: "queued-actions" };

  const proseSamples = [
    "[momento-bridge]\n10:30 works for me.",
    "[momento-bridge]\nSteps: open the chat and retry the request.",
    "[momento-bridge] alert.raised appears twice",
    "[momento-bridge] status.example.de is down",
    "[momento-bridge]\nstatus.example.de",
    "[momento-bridge] alert.de is down",
  ];

  for (const prose of proseSamples) {
    assert.equal(parseSystemEventMessage(prose), null, `expected prose not to parse: ${prose}`);
    assert.equal(
      parseSystemEventMessage(prose, { message: { creationSource: "web", createdBy: "user" } }),
      null,
      `expected web prose not to parse: ${prose}`,
    );

    const timelineOut = renderSystemEventOrUserRow({
      React,
      jsx,
      row: { message: { text: prose } },
      parsedMessage: { text: prose, attribution: null },
      renderAutomation: () => sentinelAuto,
      renderUser: () => sentinelUser,
    });
    assert.equal(timelineOut, sentinelUser, `expected timeline prose to stay a user bubble: ${prose}`);

    const queuedOut = renderQueuedSystemEventOrBubble({
      React,
      jsx,
      message: { text: prose },
      previewText: prose,
      isEditing: false,
      renderBubble: () => sentinelBubble,
      renderActions: () => sentinelActions,
    });
    assert.equal(queuedOut, sentinelBubble, `expected queued prose to stay a raw bubble: ${prose}`);
  }

  // Known structured bridge metadata keys and delimited two-segment dotted event headers still collapse
  for (const structured of [
    "[momento-bridge]\nseverity: P1\ntitle: Pod CrashLoopBackOff",
    "[momento-bridge]\nquestion_id: moq-42\nstatus: pending",
    "[momento-bridge] alert.raised: Disk 95% full on eu4",
    "[momento-bridge] alert.raised — Disk 95% full on eu4",
    "[momento-bridge] alert.raised – Disk 95% full on eu4",
    "[momento-bridge] alert.raised | P1",
    "[momento-bridge] alert.auto_resolved",
  ]) {
    const parsed = parseSystemEventMessage(structured);
    assert.ok(parsed, `expected structured delivery to parse: ${structured}`);
    assert.equal(parsed.badge, "Momento");
  }
});

test("mo-514hua R3: light-mode badge and answer text contrast meets WCAG AA (>= 4.5:1)", () => {
  const css = fs.readFileSync(new URL("../src/system-event-rows.css", import.meta.url), "utf8");

  const hexToRgb = (hex) => [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
  const luminance = ([r, g, b]) => {
    const lin = [r, g, b].map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  };
  const contrastRatio = (fg, bg) => {
    const l1 = luminance(fg);
    const l2 = luminance(bg);
    const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
    return (hi + 0.05) / (lo + 0.05);
  };
  const blend = (a, b, w) => a.map((v, i) => v * w + b[i] * (1 - w));

  for (const selector of [".t3-system-event-badge", ".t3-system-event-answer"]) {
    const escaped = selector.replace(".", "\\.");
    const lightRule = new RegExp(`:root:not\\(\\.dark\\)\\s+${escaped}\\s*\\{([^}]*)\\}`).exec(css);
    assert.ok(lightRule, `expected :root:not(.dark) ${selector} rule`);
    const mixMatch = /color:\s*color-mix\(in srgb,\s*var\(--message-foreground,\s*var\(--foreground,\s*(#[0-9a-fA-F]{6})\)\)\s+(\d+)%,\s*var\(--muted-foreground,\s*(#[0-9a-fA-F]{6})\)\)/.exec(
      lightRule[1],
    );
    assert.ok(mixMatch, `expected color-mix rule on :root:not(.dark) ${selector}`);

    const weight = Number(mixMatch[2]) / 100;
    const fgFallback = hexToRgb(mixMatch[1]);
    const mutedFallback = hexToRgb(mixMatch[3]);
    for (const muted of [mutedFallback, hexToRgb("#71717a"), hexToRgb("#737373")]) {
      const mixed = blend(fgFallback, muted, weight);
      for (const bgHex of ["#ffffff", "#f4f4f5", "#ececef", "#e4e4e7"]) {
        const ratio = contrastRatio(mixed, hexToRgb(bgHex));
        assert.ok(ratio >= 4.5, `expected ${selector} contrast >= 4.5:1 on ${bgHex}, got ${ratio.toFixed(2)}:1`);
      }
    }
  }
});

test("mo-514hua R4: queued attachments preserved, generic prose headers stay expanded, next-line delimited events collapse, unclosed colon envelopes stay expanded", () => {
  const jsx = createFakeJsx();
  const React = createFakeReact();
  const sentinelUser = { kind: "user-bubble" };
  const sentinelAuto = { kind: "auto-bubble" };
  const sentinelBubble = { kind: "raw-queued-bubble" };
  const sentinelActions = { kind: "queued-actions" };

  // 1. Queued messages with attachments or thumbnails pass through to upstream renderBubble()
  const bridgedText = "[momento-bridge: alert] Screenshot attached\nseverity: P1";
  const thumbOut = renderQueuedSystemEventOrBubble({
    React,
    jsx,
    message: { text: bridgedText },
    previewText: bridgedText,
    thumbnails: [{ id: "img-1", name: "screen.png", previewUrl: "data:image/png;base64,AA==" }],
    isEditing: false,
    renderBubble: () => sentinelBubble,
    renderActions: () => sentinelActions,
  });
  assert.equal(thumbOut, sentinelBubble, "expected queued message with thumbnails to preserve upstream bubble");

  const attachmentOut = renderQueuedSystemEventOrBubble({
    React,
    jsx,
    message: {
      text: bridgedText,
      attachments: [{ id: "att-1", name: "logs.txt" }],
    },
    previewText: bridgedText,
    thumbnails: [],
    isEditing: false,
    renderBubble: () => sentinelBubble,
    renderActions: () => sentinelActions,
  });
  assert.equal(attachmentOut, sentinelBubble, "expected queued message with message.attachments to preserve upstream bubble");

  // Without attachments, the same queued message still collapses to a compact pill
  React.reset();
  const noAttachmentOut = renderQueuedSystemEventOrBubble({
    React,
    jsx,
    message: { text: bridgedText, attachments: [] },
    previewText: bridgedText,
    thumbnails: [],
    isEditing: false,
    renderBubble: () => sentinelBubble,
    renderActions: () => sentinelActions,
  });
  assert.equal(noAttachmentOut.type, React.Fragment);
  assert.equal(noAttachmentOut.props.children[0].type, SystemEventRow);

  // 2. Human prose starting with [momento-bridge] followed by generic Link:/Title:/Summary: lines stays expanded
  const genericHeaderProse = [
    "[momento-bridge]\nLink: https://example.com/issue",
    "[momento-bridge]\nTitle: Notes from triage",
    "[momento-bridge]\nSummary: Something looked odd",
    "[momento-bridge] I noticed a bug\nLink: https://example.com/issue",
    "[momento-bridge] I noticed a bug\nTitle: Notes from triage",
    "[momento-bridge] I noticed a bug\nSummary: Something looked odd",
    "[momento-bridge] I noticed a bug\nseverity: P1",
  ];
  for (const prose of genericHeaderProse) {
    assert.equal(parseSystemEventMessage(prose), null, `expected prose not to parse: ${prose}`);
    assert.equal(
      parseSystemEventMessage(prose, { message: { creationSource: "web", createdBy: "user" } }),
      null,
      `expected web prose not to parse: ${prose}`,
    );

    const timelineOut = renderSystemEventOrUserRow({
      React,
      jsx,
      row: { message: { text: prose } },
      parsedMessage: { text: prose, attribution: null },
      renderAutomation: () => sentinelAuto,
      renderUser: () => sentinelUser,
    });
    assert.equal(timelineOut, sentinelUser, `expected timeline prose to stay expanded: ${prose}`);
  }

  // 3. Delimited dotted event headers on the line after bare [momento-bridge] collapse
  for (const nextLineDelimited of [
    "[momento-bridge]\nalert.raised: Disk 95% full on eu4",
    "[momento-bridge]\n\nalert.raised — Disk 95% full on eu4",
    "[momento-bridge]\nalert.raised – Disk 95% full on eu4",
    "[momento-bridge]\nalert.raised | P1",
  ]) {
    const parsed = parseSystemEventMessage(nextLineDelimited);
    assert.ok(parsed, `expected next-line delimited event to parse: ${nextLineDelimited}`);
    assert.equal(parsed.badge, "Momento");
    assert.equal(parsed.eventType, "alert.raised");
    assert.equal(parsed.kind, "momento-bridge");
  }

  // Non-event prose or domains after bare [momento-bridge] still stay expanded
  for (const notEvent of [
    "[momento-bridge]\nalert.raised appears twice",
    "[momento-bridge]\nstatus.example.de: down",
    "[momento-bridge]\nexample.org: unreachable",
  ]) {
    assert.equal(parseSystemEventMessage(notEvent), null, `expected non-event next line not to parse: ${notEvent}`);
  }

  // 4. Malformed colon envelopes without a closing bracket stay expanded (even with MCP source)
  for (const unclosed of [
    "[momento-bridge: alert: P1 Pod CrashLoopBackOff",
    "[momento-bridge: alert | P1",
    "[momento-bridge: alert, do not reply",
    "[momento-bridge: alert — P1",
    "[momento-bridge: automated delivery, do not reply",
    "[momento-bridge: custom",
  ]) {
    assert.equal(parseSystemEventMessage(unclosed), null, `expected unclosed envelope not to parse: ${unclosed}`);
    assert.equal(parseSystemEventMessage(unclosed, MCP_OPTS), null, `expected unclosed MCP envelope not to parse: ${unclosed}`);
  }
});

test("mo-514hua R5: leading generic bridge metadata keys before structured key collapse regardless of order", () => {
  const titleFirst = "[momento-bridge]\ntitle: Service recovered\nseverity: P3";
  const severityFirst = "[momento-bridge]\nseverity: P3\ntitle: Service recovered";
  const parsedTitleFirst = parseSystemEventMessage(titleFirst);
  const parsedSeverityFirst = parseSystemEventMessage(severityFirst);
  assert.ok(parsedTitleFirst, "expected title-first structured bridge delivery to parse");
  assert.ok(parsedSeverityFirst, "expected severity-first structured bridge delivery to parse");
  assert.equal(parsedTitleFirst.badge, "Momento");
  assert.equal(parsedTitleFirst.fields.title, "Service recovered");
  assert.equal(parsedTitleFirst.fields.severity, "P3");

  // Generic prose-only headers without a structured bridge key still stay expanded
  assert.equal(
    parseSystemEventMessage("[momento-bridge]\ntitle: Service recovered\nsummary: All green\nlink: https://example.com"),
    null,
  );
  // Prose before a structured key still stays expanded
  assert.equal(
    parseSystemEventMessage("[momento-bridge]\nSteps: open chat\nseverity: P3"),
    null,
  );
  assert.equal(
    parseSystemEventMessage("[momento-bridge]\ntitle: Service recovered\n\nseverity: P3"),
    null,
  );
});

test("mo-514hua R6: structured bridge deliveries with image attachments preserve upstream renderer in timeline, steer, and promoted-steer rows", () => {
  const React = createFakeReact();
  const jsx = createFakeJsx();
  const sentinelAuto = { kind: "upstream-automation" };
  const sentinelUser = { kind: "upstream-user" };
  const bridgedText = "[momento-bridge]\ntitle: Service recovered\nseverity: P3";
  const imageAttachment = { id: "att-1", type: "image", name: "screenshot.png", url: "https://example.com/screenshot.png" };

  const cases = [
    {
      name: "timeline row with message.attachments",
      row: { message: { text: bridgedText, attachments: [imageAttachment] } },
    },
    {
      name: "steer row with message.attachments",
      row: { message: { text: bridgedText, inputIntent: "steer", attachments: [imageAttachment] } },
    },
    {
      name: "promoted-steer row with message.attachments",
      row: { message: { text: bridgedText, inputIntent: "promoted_queued_to_steer", attachments: [imageAttachment] } },
    },
    {
      name: "promoted-steer row with projectedItem.item.attachments",
      row: {
        message: { text: bridgedText },
        projectedItem: { item: { inputIntent: "promoted_queued_to_steer", attachments: [imageAttachment] } },
      },
    },
  ];

  for (const tc of cases) {
    React.reset();
    const out = renderSystemEventOrUserRow({
      React,
      jsx,
      row: tc.row,
      parsedMessage: { text: bridgedText, attribution: null },
      renderAutomation: () => sentinelAuto,
      renderUser: () => sentinelUser,
    });
    assert.equal(out, sentinelUser, `expected ${tc.name} to preserve upstream renderer`);
  }

  // Without attachments, timeline, steer, and promoted-steer still collapse to compact pills
  for (const intent of [null, "steer", "promoted_queued_to_steer"]) {
    React.reset();
    const out = renderSystemEventOrUserRow({
      React,
      jsx,
      row: { message: { text: bridgedText, ...(intent ? { inputIntent: intent } : {}), attachments: [] } },
      parsedMessage: { text: bridgedText, attribution: null },
      renderAutomation: () => sentinelAuto,
      renderUser: () => sentinelUser,
    });
    assert.equal(out.type, SystemEventRow, `expected attachment-free ${intent ?? "timeline"} row to collapse`);
    assert.equal(out.props.state, intent);
  }
});

test("summariseAnswers handles arrays, empty objects, primitives, and truncation", () => {
  assert.equal(summariseAnswers(["a", "b", "c"]), "a, b, c");
  assert.equal(summariseAnswers({}), "");
  assert.equal(summariseAnswers(true), "true");
  assert.equal(summariseAnswers(42), "42");
  const longText = "x".repeat(250);
  const truncated = summariseAnswers(longText);
  assert.ok(truncated.length <= 180);
  assert.ok(truncated.endsWith("…"));
});

function renderAnswer(parsed, defaultExpanded = true) {
  return SystemEventRow({ React: createFakeReact(), jsx: createFakeJsx(), parsed, defaultExpanded });
}

function visibleText(node) {
  if (Array.isArray(node)) return node.map(visibleText).join("");
  if (typeof node === "string") return node;
  if (!node?.props || (node.type === "details" && !node.props.open)) return "";
  return visibleText(node.props.children);
}

const answerHeader = "[momento-bridge] question.answered\nquestion_id: moq-test\ntitle: Release plan";

test("Answered pairs prompts with labels and free text, keeping IDs in closed Raw JSON", () => {
  const answers = {
    rollout_plan: { selected_labels: ["Canary"], selected_option_ids: ["internal-1"], free_text: "Wait\nfor sign-off" },
    target_regions: { selected_labels: ["London", "Paris"] },
    notes: { text: "Check metrics" },
    follow_up: { value: "Tomorrow" },
    unknown: { selected_option_ids: ["internal-2"] },
  };
  const parsed = parseSystemEventMessage(`${answerHeader}\nanswers: ${JSON.stringify(answers)}\nattachments:\nnone`);
  const tree = renderAnswer(parsed);
  const rows = collectByClass(tree, "t3-answered-row");
  assert.deepEqual(rows.map(visibleText), [
    "Rollout planCanaryWait\nfor sign-off", "Target regionsLondonParis",
    "NotesCheck metrics", "Follow upTomorrow", "UnknownAnswer unavailable",
  ]);
  assert.deepEqual(collectByClass(tree, "t3-answered-label").map(visibleText), ["Canary", "London", "Paris"]);
  for (const view of [tree, renderAnswer(parsed, false)]) {
    assert.doesNotMatch(visibleText(view), /internal-|selected_|rollout_plan|question_id/);
  }
  const [debug] = collectByClass(tree, "t3-answered-debug");
  assert.equal(debug.type, "details");
  assert.ok(!debug.props.open);
  assert.equal(debug.props.children[0].type, "summary");
  assert.equal(visibleText(debug.props.children[0]), "Raw JSON");
  const [json, attachments] = collectByClass(debug, "t3-system-event-raw");
  assert.deepEqual(JSON.parse(visibleText(json)), answers);
  assert.equal(visibleText(attachments), "attachments:\nnone");
});

test("Answered handles missing, malformed and plain legacy answers without exposing broken JSON", () => {
  for (const suffix of ["", "\nanswers: {}", '\nanswers: {"selected_option_ids": [']) {
    const parsed = parseSystemEventMessage(answerHeader + suffix);
    const tree = renderAnswer(parsed);
    assert.match(visibleText(tree), /Answer unavailable/);
    assert.doesNotMatch(visibleText(tree) + parsed.answerSummary, /[{}]|selected_option_ids/);
    const raw = collectByClass(tree, "t3-system-event-raw");
    assert.equal(raw.length, suffix ? 1 : 0);
    if (suffix) assert.equal(visibleText(raw[0]), suffix.split("answers: ")[1]);
  }
  const plain = parseSystemEventMessage(answerHeader + "\nanswers: Send on Monday");
  assert.match(visibleText(renderAnswer(plain)), /Send on Monday/);
});

test("t3.event.v1 answers work without legacy text on timeline, projection and queue", () => {
  const envelope = {
    schema: "t3.event.v1", kind: "momento.question.answered",
    fields: { question_id: "moq-abc", answered_by: "Sam", title: "Target" },
    answers: { target_region: { selected_labels: ["West"] }, retry: { value: false } },
  };
  const React = createFakeReact();
  const jsx = createFakeJsx();
  for (const row of [{ envelope }, { message: { envelope } }, { projectedItem: { item: { envelope } } }]) {
    const rendered = renderSystemEventOrUserRow({ React, jsx, row });
    assert.equal(rendered.type, SystemEventRow);
    const tree = renderAnswer(rendered.props.parsed);
    assert.match(visibleText(tree), /by Sammoq-abcMomento questionTargetTarget regionWestRetryfalse/);
  }
  const queued = renderQueuedSystemEventOrBubble({ React, jsx, message: { envelope } });
  assert.equal(queued.props.children[0].props.parsed.questionId, "moq-abc");
  assert.equal(parseSystemEventMessage("", { envelope: { ...envelope, schema: "unknown" } }), null);
  assert.equal(parseSystemEventMessage("", { envelope: { ...envelope, kind: "t3.relay" } }), null);
  assert.equal(parseSystemEventMessage(JSON.stringify(envelope)), null);
});

test("Answered preserves native image previews and queued thumbnails before dispatch", () => {
  const image = { type: "image", name: "diagram.png" };
  const message = { text: answerHeader, envelope: { schema: "t3.event.v1", eventType: "question.answered", answers: {} } };
  const preview = { image };
  for (const attribution of ["automation", "user"]) {
    const row = { message, projectedItem: { item: { attachments: [image] } } };
    const render = () => preview;
    assert.equal(renderSystemEventOrUserRow({
      row, parsedMessage: { attribution },
      renderAutomation: attribution === "automation" ? render : assert.fail,
      renderUser: attribution === "user" ? render : assert.fail,
    }), preview);
  }
  assert.equal(renderQueuedSystemEventOrBubble({ message, thumbnails: [image], renderBubble: () => preview }), preview);
});

test("Answered treats untrusted metadata, prompts, labels, text and raw payload as text nodes", () => {
  const input = '<img src=x onerror="alert(1)">';
  const parsed = parseSystemEventMessage("", { envelope: {
    schema: "t3.event.v1", eventType: "question.answered",
    title: input, answered_by: input, question_id: input,
    answers: { [input]: { selected_labels: [input], free_text: input } },
  } });
  const tree = renderAnswer(parsed);
  assert.equal(visibleText(tree).split(input).length - 1, 6);
  assert.match(visibleText(collectByClass(tree, "t3-system-event-raw")[0]), /<img src=/);
  assert.doesNotMatch(JSON.stringify(tree), /dangerouslySetInnerHTML|"type":"img"|"onerror":/);
});

test("structured answers supersede stale bridge answers without dropping legacy metadata", () => {
  const envelope = {
    schema: "t3.event.v1", eventType: "question.answered",
    answers: JSON.stringify({ rollout_plan: { text: "Ship today" } }),
  };
  const parsed = parseSystemEventMessage(answerHeader + '\nanswered_by: Sam\nanswers: {"plan":"Wait"}', { envelope });
  assert.equal(parsed.questionId, "moq-test");
  assert.equal(parsed.title, "Release plan");
  assert.equal(parsed.answeredBy, "Sam");
  assert.equal(parsed.answerSummary, "Rollout plan: Ship today");
  assert.doesNotMatch(visibleText(renderAnswer(parsed)), /Wait/);
  assert.equal(summariseAnswers({ selected_option_ids: "internal" }), "");
});
