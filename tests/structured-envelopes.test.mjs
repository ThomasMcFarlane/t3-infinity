import assert from "node:assert/strict";
import test from "node:test";

import {
  readCardEnvelope,
  readEventEnvelope,
  validateCardEnvelope,
  validateEventEnvelope,
} from "../src/structured-envelopes.mjs";
import { detectTranscriptCard } from "../src/transcript-cards.mjs";
import {
  isSystemEventMessage, parseSystemEventMessage, renderQueuedSystemEventOrBubble,
  renderSystemEventOrUserRow, SystemEventRow,
} from "../src/system-event-rows.mjs";
import { mapT3RowsToRailEntries } from "../src/t3-transcript-rail.mjs";

const card = {
  schema: "t3.card.v1",
  kind: "question",
  id: "moq-abc123",
  title: "Choose a rollout",
  status: "pending",
  toolName: "momento__ask_user_question",
  entryKey: "momento:moq-abc123",
};

const event = {
  schema: "t3.event.v1",
  kind: "momento.question.answered",
  badge: "Momento",
  eventType: "question.answered",
  source: { threadId: "thread-123", environmentId: "hq0", projectId: "project-456" },
  summary: "Rollout choice received",
  fields: { question_id: "moq-abc123", decision: "approved" },
  answers: { region: "eu3" },
  attachments: [],
};

test("card envelopes are extracted only from explicit structured metadata", () => {
  const extracted = readCardEnvelope({ structuredContent: card });
  assert.deepEqual(extracted, card);
  assert.equal(readCardEnvelope({ text: JSON.stringify(card) }), undefined);
  assert.deepEqual(detectTranscriptCard("ordinary prose says approval requested and moq-abc123", {
    structuredContent: card,
  }), {
    kind: "question",
    id: "moq-abc123",
    entryKey: "momento:moq-abc123",
    chatKey: null,
    title: "Choose a rollout",
    status: "Open",
    statusTone: "open",
    envelope: card,
  });
});

test("malformed card envelopes are ignored and legacy detection remains available", () => {
  const malformed = { ...card, kind: "unknown" };
  assert.equal(validateCardEnvelope(malformed), null);
  assert.equal(detectTranscriptCard("ordinary prose with no card marker", {
    structuredContent: malformed,
  }), null);
  const legacy = detectTranscriptCard(JSON.stringify({
    question_id: "moq-legacy123",
    title: "Legacy question",
    status: "open",
  }), { toolName: "momento__ask_user_question" });
  assert.equal(legacy?.id, "moq-legacy123");
});

test("event envelopes bypass bridge regexes and are read from persisted message metadata", () => {
  const message = { envelope: event };
  const extracted = readEventEnvelope(message);
  assert.deepEqual(extracted, event);
  const parsed = parseSystemEventMessage(
    "[system-event] javascript:alert(1) and [momento-bridge] question.answered",
    { message },
  );
  assert.ok(parsed);
  assert.equal(parsed.envelope.schema, "t3.event.v1");
  assert.equal(parsed.eventType, "question.answered");
  assert.equal(parsed.questionId, "moq-abc123");
  assert.deepEqual(parsed.answers, { region: "eu3" });
});

test("legacy system-event parsing still applies when envelope metadata is absent", () => {
  const parsed = parseSystemEventMessage(
    "[momento-bridge] question.answered\nquestion_id: moq-legacy123\ntitle: Legacy\nanswers:\n{\"ok\":true}",
    { message: { creationSource: "mcp" } },
  );
  assert.equal(parsed?.kind, "momento-question-answered");
  assert.equal(parsed?.questionId, "moq-legacy123");
});

test("event envelope source attribution wins over misleading message prose", () => {
  const rows = [{
    id: "row-1",
    kind: "message",
    createdAt: "2026-12-28T10:00:00Z",
    message: {
      role: "user",
      text: "[T3 Code: the agent in T3 thread \"wrong-thread\"] t3-thread://v2/wrong/wrong",
      envelope: event,
    },
  }];
  const entries = mapT3RowsToRailEntries({
    rows,
    threadKey: "hq0:current",
    includeIcons: true,
    projects: [{ id: "project-456", title: "Infinity", owner: "ThomasMcFarlane", name: "t3-infinity" }],
    threadShells: [],
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].source.projectId, "project-456");
  assert.equal(entries[0].source.label, "Infinity");
  assert.equal(entries[0].text, "Rollout choice received");
});

test("R1: environment and project together determine the rail label, identity and icon", () => {
  const local = { id: event.source.projectId, environmentId: "hq0", title: "East", iconUrl: "/east.png" };
  const remote = { ...local, environmentId: "hq1", title: "West", iconUrl: "/west.png" };
  const rows = [local, remote].map(({ environmentId }) => ({
    kind: "message", id: environmentId, message: { role: "user" },
    envelope: { ...event, source: { ...event.source, environmentId } },
  }));
  for (const projects of [[local, remote], [remote, local]]) {
    const [east, west] = mapT3RowsToRailEntries({ rows, projects, includeIcons: true });
    assert.equal(east.source.label, local.title);
    assert.equal(east.source.iconUrl, local.iconUrl);
    assert.equal(west.source.label, remote.title);
    assert.equal(west.source.iconUrl, remote.iconUrl);
    assert.notEqual(east.source.sourceId, west.source.sourceId);
  }
  const [missing] = mapT3RowsToRailEntries({ rows, projects: [remote], includeIcons: true });
  assert.equal(missing.source.label, local.id);
  assert.equal(missing.source.iconUrl, null);
});

for (const order of [["east", "west"], ["west", "east"]]) {
  test(`rail attention follows the envelope's environment and project (projects: ${order.join(", ")})`, () => {
    const threadShells = ["east", "west"].map(environmentId => ({
      environmentId, id: `${environmentId}-sender`, projectId: "p",
    }));
    const rows = threadShells.map(({ environmentId, id: threadId, projectId }) => ({
      kind: "message", id: environmentId, message: { role: "user" },
      metadata: { envelope: { ...event, source: { environmentId, threadId, projectId } } },
    }));
    const attention = {
      sourceId: "momento", environmentId: "east", chatKey: "east:east-sender",
      threadId: "east-sender", state: "needs_input",
    };
    for (const westTitle of ["Archive", "Rollout"]) {
      const projects = order.map(environmentId => ({
        id: "p", environmentId, title: environmentId === "east" ? "Rollout" : westTitle,
      }));
      const entries = mapT3RowsToRailEntries({
        rows, projects, threadShells, attentionEntries: [attention], includeIcons: true,
      });
      assert.deepEqual(entries.map(({ source }) => [source.sourceId, source.state]), [
        ["east:p", "needs"], ["west:p", "seen"],
      ], `west title: ${westTitle}`);
    }
  });
}

test("rail attention cannot use a different environment's thread or a matching chat key as a project", () => {
  const source = { environmentId: "west", projectId: "p", threadId: "sender" };
  const [entry] = mapT3RowsToRailEntries({
    rows: [{ kind: "message", id: "west", envelope: { ...event, source } }],
    projects: [{ id: "p", environmentId: "west", title: "Rollout" }],
    threadShells: [{ id: "sender", environmentId: "west", projectId: "p" }],
    attentionEntries: [
      { environmentId: "east", threadId: "sender", state: "needs_input" },
      { chatKey: "west:p", threadId: "p", state: "needs_input" },
    ],
    includeIcons: true,
  });
  assert.equal(entry.source.state, "seen");
});

test("duplicate sender IDs require an environment to select a project for rail attention", () => {
  const threadShells = ["east", "west"].map(environmentId => ({
    environmentId, id: "sender", projectId: "p",
  }));
  const rows = threadShells.map(({ environmentId, id: threadId, projectId }) => ({
    kind: "message", id: environmentId, envelope: { ...event, source: { environmentId, threadId, projectId } },
  }));
  function states(target) {
    return mapT3RowsToRailEntries({
      rows, threadShells, includeIcons: true,
      attentionEntries: [{ state: "needs_input", threadId: "sender", ...target }],
    }).map(entry => entry.source.state);
  }
  assert.deepEqual(states({}), ["seen", "seen"]);
  assert.deepEqual(states({ environmentId: "east" }), ["needs", "seen"]);
  assert.deepEqual(states({ chatKey: "west:sender" }), ["seen", "needs"]);
});

test("envelope validation rejects HTML, unsafe schemes, and prototype pollution", () => {
  assert.equal(validateCardEnvelope({ ...card, title: "<img src=x onerror=alert(1)>" }), null);
  assert.equal(validateCardEnvelope({ ...card, title: "javascript:alert(1)" }), null);
  assert.equal(validateEventEnvelope({
    ...event,
    attachments: [{ url: "javascript:alert(1)" }],
  }), null);
  const polluted = { ...event, fields: JSON.parse('{"__proto__":{"polluted":true}}') };
  assert.equal(validateEventEnvelope(polluted), null);
  assert.equal(Object.prototype.polluted, undefined);
});

test("card metadata uses only named output slots and never searches inputs or arbitrary JSON", () => {
  for (const source of [
    { part: { metadata: { envelope: card } } },
    { message: { parts: [{ type: "momento_card", data: card }] } },
    { toolResult: { content: [{ metadata: card }] } },
    { workEntry: { projectedItem: { item: { output: { structuredContent: card } } } } },
    { result: { structuredContent: card } },
  ]) {
    const detected = detectTranscriptCard(null, source);
    assert.deepEqual(detected.envelope, card);
  }
  for (const source of [
    card, { input: { structuredContent: card } }, { text: JSON.stringify(card) },
    { structuredContent: JSON.stringify(card) }, { data: card },
  ]) assert.equal(readCardEnvelope(source), undefined);
  assert.equal(readEventEnvelope({ structuredContent: event }), undefined);
});

test("malformed metadata cannot restore legacy classification or spoof source attribution", () => {
  const legacyCard = JSON.stringify({ question_id: "moq-legacy", status: "open" });
  for (const invalid of [{ ...card, id: "" }, { ...card, title: 1 }, { ...card, schema: "t3.card.v2" }]) {
    assert.equal(detectTranscriptCard(legacyCard, { toolName: card.toolName, structuredContent: invalid }), null);
  }
  for (const envelope of [null, JSON.stringify(event), { ...event, source: {} }, { ...event, kind: "unknown" }]) {
    const message = { envelope, role: "assistant", text: "t3-thread://v2/env/wrong" };
    assert.equal(parseSystemEventMessage("[momento-bridge] question.answered\nquestion_id: moq-spoof", { message }), null);
    const [tick] = mapT3RowsToRailEntries({
      rows: [{ kind: "message", message }], includeIcons: true,
      threadShells: [{ environmentId: "env", id: "wrong", title: "Spoof" }],
    });
    assert.equal(tick.source, null);
  }
});

test("timeline, queue, predicate and rail use persisted data without accessing message text", () => {
  const jsx = { jsx: (type, props) => ({ type, props }) };
  const React = { useState: () => [false, () => {}] };
  const message = { role: "user", get text() { assert.fail("read raw message"); } };
  const projectedItem = { item: { metadata: { envelope: event } } };
  const row = { id: "1", kind: "message", message, projectedItem };
  assert.ok(isSystemEventMessage(message, projectedItem));
  const timeline = renderSystemEventOrUserRow({ React, jsx, row });
  assert.equal(timeline.type, SystemEventRow);
  const output = JSON.stringify(SystemEventRow(timeline.props));
  assert.ok(output.includes(event.summary));
  assert.ok(output.includes("eu3"));
  const queued = renderQueuedSystemEventOrBubble({
    React, jsx, message: { get text() { assert.fail("read queued text"); }, envelope: event },
  });
  assert.equal(queued.props.children[0].props.parsed.questionId, card.id);
  for (const includeIcons of [true, false]) {
    const [entry] = mapT3RowsToRailEntries({
      rows: [{ ...row, envelope: event }], includeIcons,
      markerCache: { get() { assert.fail("read stale cache"); } },
    });
    assert.equal(entry.text, event.summary);
    assert.equal(entry.source?.projectId, includeIcons ? event.source.projectId : undefined);
  }
});

const answerReact = {
  useState: value => [value, () => {}],
  useSyncExternalStore: () => ({ momentoOrigin: "https://momento.example.test" }),
};

test("mo-b872l4: answered question blocks expose project, orchestrator, subthread, and Momento links", () => {
  const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
  const parsed = parseSystemEventMessage("", { envelope: {
    ...event,
    fields: { ...event.fields, project: { name: "Infinity" }, orchestrator_thread_id: "orch-2" },
  } });
  const tree = SystemEventRow({ React: answerReact, jsx, parsed });
  const [toggle, metadata] = tree.props.children[0].props.children;
  assert.equal(toggle.type, "button");
  const [project, parent, child, question] = metadata.props.children;
  assert.equal(project.props.title, "Infinity");
  assert.equal(parent.props.href, "t3-thread://v2/hq0/orch-2");
  assert.equal(child.props.href, "t3-thread://v2/hq0/thread-123");
  assert.equal(question.props.href, "https://momento.example.test/questions/moq-abc123");
  assert.equal(question.props.rel, "noopener noreferrer");
  assert.equal(question.props.target, "_blank");
  for (const anchor of [parent, child, question]) assert.equal(anchor.props.children[0].type, "svg");
});

test("mo-b872l4 R3: partial answers link to the displayed nested ID even with a stale URL", () => {
  const jsx = { jsx: (type, props) => ({ type, props }) };
  const parsed = parseSystemEventMessage("", { envelope: {
    schema: "t3.event.v1", eventType: "question.answered", question_id: "moq-report",
    fields: {
      title: "Which tests?", question_id: "moq-older",
      question_url: "https://momento.example.test/questions/moq-report",
    },
    answers: { tests: "Firefox" },
  } });
  assert.equal(parsed.questionId, "moq-older");
  const tree = SystemEventRow({ React: answerReact, jsx, parsed });
  const [, metadata] = tree.props.children[0].props.children;
  assert.equal(metadata.props.children[0].props.href, "https://momento.example.test/questions/" + parsed.questionId);
});

test("mo-b872l4: preserve project strings, reject malformed or unsafe structured metadata", () => {
  assert.equal(validateCardEnvelope({ ...card, project: "Org/Repo" }).project, "Org/Repo");
  assert.equal(validateCardEnvelope({ ...card, project: { title: 42 } }), null);
  for (const url of ["javascript:alert(1)", "data:text/html,x"]) {
    assert.equal(validateCardEnvelope({ ...card, url }), null);
    assert.equal(validateEventEnvelope({ ...event, fields: { ...event.fields, url } }), null);
  }
});

test("R1: row metadata wins over conflicting message data before upstream attribution", () => {
  const row = {
    kind: "message", metadata: { envelope: event },
    message: {
      role: "user", envelope: { ...event, summary: "Stale message" },
      get text() { assert.fail("read legacy prose"); },
    },
  };
  const parsed = renderSystemEventOrUserRow({
    row, jsx: { jsx: (_, props) => props.parsed },
    parseMessage: () => assert.fail("ran upstream attribution"),
  });
  const [marker] = mapT3RowsToRailEntries({ rows: [row], includeIcons: true });
  assert.equal(parsed.summary, event.summary);
  assert.equal(marker.text, parsed.summary);
  assert.equal(parsed.rows[0].text, "eu3");
  assert.equal(renderSystemEventOrUserRow({
    row: { message: { text: "Plain message" } },
    parseMessage: () => ({ attribution: "automation" }),
    renderAutomation: () => "automation",
  }), "automation");
});

test("validation rejects malformed shapes and accessors without running them", () => {
  const cycle = {};
  cycle.nested = cycle;
  const getter = { get unsafe() { assert.fail("executed getter"); } };
  for (const fields of [cycle, getter, new Date(), [], { n: NaN }, { nested: [{ constructor: {} }] },
    { url: "java\nscript:alert(1)" }, { bad: "<svg onload=alert(1)>" }, { bad: "\u0000" }]) {
    assert.equal(validateEventEnvelope({ ...event, fields }), null);
  }
  for (const key of Object.keys(event).filter(key => !["answers", "attachments"].includes(key))) {
    const partial = { ...event };
    delete partial[key];
    assert.equal(validateEventEnvelope(partial), null);
  }
  assert.equal(validateEventEnvelope({ ...event, attachments: [42] }), null);
  assert.equal(validateEventEnvelope({ ...event, answers: "not JSON" }), null);
  assert.equal(validateCardEnvelope({ ...card, project: null }), null);
  assert.equal(validateCardEnvelope({ ...card, prototype: {} }), null);
  assert.equal(validateCardEnvelope(Object.create(card)), null);
  const checked = validateEventEnvelope(event);
  assert.ok(Object.isFrozen(checked.answers));
  assert.notEqual(checked.answers, event.answers);
});

test("R1: dynamic output.result and message part results validate before prose", () => {
  const prose = "question_id: moq-historical\nstatus: open";
  const source = value => ({
    toolName: card.toolName,
    workEntry: { projectedItem: { item: { type: "dynamic_tool", output: { result: { structuredContent: value } } } } },
  });
  assert.equal(detectTranscriptCard(prose, source(card)).id, card.id);
  assert.deepEqual(readCardEnvelope({ part: { type: "tool-result", result: { structuredContent: card } } }), card);
  for (const schema of ["t3.card.v2", "t3.envelope.v1", "t3.envelope.v3"]) {
    const unsupported = { ...card, schema };
    for (const input of [source(unsupported), { toolResult: { content: [{ metadata: unsupported }] } }]) {
      assert.equal(readCardEnvelope(input), null);
      assert.equal(detectTranscriptCard(prose, { toolName: card.toolName, ...input }), null);
    }
  }
});
