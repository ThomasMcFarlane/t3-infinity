import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  buildQuestionAttentionItems,
} from "../src/native-bottom-pill.mjs";
import {
  createTrialPendingAtom,
  pendingFallbackRow,
  selectPendingThread,
} from "../src/pending-requests.js";
import { createWidgetAttentionStore } from "../src/widget-attention.mjs";
import {
  buildTranscriptCardElement,
  cancelTranscriptJump,
  consumeTranscriptJump,
  detectTranscriptCard,
  enhanceTranscriptContainer,
  findMatchingTranscriptCard,
  formatCardLabel,
  getPendingTranscriptJump,
  highlightAndScrollCard,
  matchesJumpThread,
  notifyTranscriptCardsLiveStateChanged,
  requestOpenPillItem,
  requestTranscriptJump,
  resolveCardChatKey,
  resolveCardStatus,
  startTranscriptCardObserver,
  startTranscriptJumpObserver,
  subscribeOpenPillItem,
  subscribeTranscriptJump,
  updateTranscriptCardStatus,
} from "../src/transcript-cards.mjs";
import { setHostOpenThreadHandler } from "../src/t3-composer-bridge.mjs";
import { buildProjectLookup, buildThreadLookup, registerInboxCatalogue } from "../src/t3-transcript-rail.mjs";
import { normaliseQuestionBlockMetadata } from "../src/question-block-links.mjs";
import { readPartialAnswer, validateCardEnvelope, validateEventEnvelope } from "../src/structured-envelopes.mjs";

function makeFakeDoc() {
  function createEl(tag, ns = null) {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      namespaceURI: ns,
      parentNode: null,
      children,
      _textContent: "",
      get textContent() {
        if (children.length === 0) return this._textContent;
        return this._textContent + children.map((c) => c.textContent).join("");
      },
      set textContent(v) {
        this._textContent = String(v ?? "");
      },
      get className() {
        return [...classes].join(" ");
      },
      set className(v) {
        classes.clear();
        for (const part of String(v ?? "").split(/\s+/).filter(Boolean)) classes.add(part);
      },
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        contains(c) { return classes.has(c); },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(child) {
        child.parentNode = el;
        children.push(child);
        return child;
      },
      insertBefore(node, ref) {
        node.parentNode = el;
        const idx = children.indexOf(ref);
        if (idx >= 0) children.splice(idx, 0, node);
        else children.push(node);
        return node;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event = {}) {
        for (const fn of listeners.get(type) ?? []) fn(event);
      },
      remove() {
        if (!el.parentNode?.children) return;
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
        el.parentNode = null;
      },
      contains(target) {
        if (target === el) return true;
        return children.some((c) => c.contains?.(target));
      },
      click() {
        el.dispatch("click", { preventDefault() {}, stopPropagation() {} });
      },
      scrollIntoView(opts) {
        el._scrolledIntoView = opts;
      },
      closest(selector) {
        const attrMatch = /^\[([a-z0-9-]+)\]$/i.exec(selector);
        let cur = el;
        while (cur) {
          if (attrMatch && cur.getAttribute(attrMatch[1]) !== null) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      matches(selector) {
        return selector.split(",").some((raw) => {
          const part = raw.trim();
          const tagAndAttrVal = /^([a-z0-9-]+)\[([a-z0-9-]+)=['"]?([^'"\]]+)['"]?\]$/i.exec(part);
          if (tagAndAttrVal) {
            return el.tagName === tagAndAttrVal[1].toUpperCase() && el.getAttribute(tagAndAttrVal[2]) === tagAndAttrVal[3];
          }
          const tagAndAttrOnly = /^([a-z0-9-]+)\[([a-z0-9-]+)\]$/i.exec(part);
          if (tagAndAttrOnly) {
            return el.tagName === tagAndAttrOnly[1].toUpperCase() && el.getAttribute(tagAndAttrOnly[2]) !== null;
          }
          const attrValAndAttrOnly = /^\[([a-z0-9-]+)=['"]?([^'"\]]+)['"]?\]\[([a-z0-9-]+)\]$/i.exec(part);
          if (attrValAndAttrOnly) {
            return el.getAttribute(attrValAndAttrOnly[1]) === attrValAndAttrOnly[2] && el.getAttribute(attrValAndAttrOnly[3]) !== null;
          }
          const attrVal = /^\[([a-z0-9-]+)=['"]?([^'"\]]+)['"]?\]$/i.exec(part);
          if (attrVal) return el.getAttribute(attrVal[1]) === attrVal[2];
          const attrOnly = /^\[([a-z0-9-]+)\]$/i.exec(part);
          if (attrOnly) return el.getAttribute(attrOnly[1]) !== null;
          if (part.startsWith(".")) return classes.has(part.slice(1));
          return el.tagName === part.toUpperCase();
        });
      },
      querySelectorAll(selector) {
        const out = [];
        const walk = (node) => {
          for (const child of node.children) {
            if (child.matches(selector)) out.push(child);
            walk(child);
          }
        };
        walk(el);
        return out;
      },
      querySelector(selector) {
        return el.querySelectorAll(selector)[0] ?? null;
      },
    };
    return el;
  }

  return {
    createElement: (tag) => createEl(tag, null),
    createElementNS: (ns, tag) => createEl(tag, ns),
  };
}

test("mo-b2gpks: React tool envelopes mount, refresh and open without reading raw DOM text", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const node = doc.createElement("pre");
  node.setAttribute("data-tool-name", "momento__ask_user_question");
  node.setAttribute("data-question-id", "moq-misleading");
  Object.defineProperty(node, "textContent", { get() { assert.fail("read raw tool text"); } });
  const result = { structuredContent: {
    schema: "t3.card.v1", kind: "approval", id: "moa-original", status: "open",
    title: "Approve change", toolName: "request_approval",
  } };
  node.__reactFiber$test = {
    memoizedProps: { entry: { workEntry: { toolCall: { result } } } },
  };
  root.appendChild(node);
  const opened = [];
  const options = { doc, onOpenItem: item => opened.push(item) };
  assert.equal(enhanceTranscriptContainer(root, options), 1);
  const find = () => root.querySelector("[data-t3-transcript-card]");
  assert.equal(find().getAttribute("data-t3-transcript-card"), "approval");
  assert.equal(find().getAttribute("data-t3-card-id"), "moa-original");
  assert.equal(enhanceTranscriptContainer(root, options), 0);
  result.structuredContent.id = "moa-new";
  find().click();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].id, "moa-new");
  assert.equal(opened[0].entryKey, "momento:moa-new");
  result.structuredContent.status = "approved";
  enhanceTranscriptContainer(root, options);
  assert.equal(find().getAttribute("data-t3-card-status"), "Approved");
  find().click();
  assert.equal(opened.length, 1);
  result.structuredContent.title = "<script>bad</script>";
  enhanceTranscriptContainer(root, options);
  assert.equal(find(), null);
});

test("detectTranscriptCard recognises Momento questions by tool name and moq id", () => {
  const card = detectTranscriptCard(JSON.stringify({
    question_id: "moq-abc123",
    title: "Choose database region",
    status: "open",
  }), { toolName: "momento__ask_user_question" });

  assert.ok(card);
  assert.equal(card.kind, "question");
  assert.equal(card.id, "moq-abc123");
  assert.equal(card.title, "Choose database region");
  assert.equal(card.status, "Open");
  assert.equal(formatCardLabel(card), "Momento question: Choose database region");
});

test("detectTranscriptCard recognises approval requests and statuses", () => {
  const approval = detectTranscriptCard(JSON.stringify({
    request_id: "moa-sec999",
    reason: "Rotate staging API key",
    decision: "approved",
  }), { toolName: "secret_request" });

  assert.ok(approval);
  assert.equal(approval.kind, "approval");
  assert.equal(approval.id, "moa-sec999");
  assert.equal(approval.status, "Approved");
  assert.equal(approval.entryKey, "momento:moa-sec999");
  assert.equal(formatCardLabel(approval), "Approval requested: Rotate staging API key");

  const denied = detectTranscriptCard(
    "Approval denied for agent-resource raise to 16GiB",
    { toolName: "agent-resource raise", explicitId: "req_deny1" },
  );
  assert.ok(denied);
  assert.equal(denied.kind, "approval");
  assert.equal(denied.id, "req_deny1");
  assert.equal(denied.status, "Declined");

  assert.equal(detectTranscriptCard("Approval denied for agent-resource raise to 16GiB"), null);
  assert.equal(detectTranscriptCard("Normal shell command ls -la"), null);
});

test("buildTranscriptCardElement creates XSS-safe question and approval cards with explicit status badges", () => {
  const doc = makeFakeDoc();
  const opened = [];
  const xssTitle = '<img src=x onerror="alert(1)"> Deploy?';
  const qEl = buildTranscriptCardElement(doc, {
    kind: "question",
    id: "moq-xss1",
    title: xssTitle,
    status: "Open",
  }, { onOpenItem: (p) => opened.push(p) });

  assert.equal(qEl.getAttribute("data-t3-transcript-card"), "question");
  assert.equal(qEl.getAttribute("data-t3-card-status"), "Open");
  assert.equal(qEl.querySelector("[data-t3-card-icon]").getAttribute("data-t3-card-icon"), "question");
  assert.equal(qEl.querySelector("[data-t3-card-status-badge]").textContent, "Open");
  assert.ok(qEl.querySelector(".t3-transcript-card-title").textContent.includes(xssTitle));
  assert.equal(qEl.querySelector("img"), null);

  qEl.dispatch("click");
  assert.equal(opened.length, 1);
  assert.equal(opened[0].kind, "question");
  assert.equal(opened[0].id, "moq-xss1");

  const aEl = buildTranscriptCardElement(doc, {
    kind: "approval",
    id: "req_1234",
    entryKey: "host:req_1234",
    title: "Allow restart",
    status: "Expired",
  });
  assert.equal(aEl.getAttribute("data-t3-transcript-card"), "approval");
  assert.equal(aEl.querySelector("[data-t3-card-icon]").getAttribute("data-t3-card-icon"), "approval");
  assert.equal(aEl.querySelector("[data-t3-card-status-badge]").textContent, "Expired");

  updateTranscriptCardStatus(aEl, "Approved");
  assert.equal(aEl.getAttribute("data-t3-card-status"), "Approved");
  assert.equal(aEl.querySelector("[data-t3-card-status-badge]").textContent, "Approved");
});

const questionCatalogue = { momentoOrigin: "https://momento.example.test" };

test("mo-b872l4: open question cards render project fallback, distinct thread links, and safe Momento link", () => {
  const doc = makeFakeDoc();
  const card = buildTranscriptCardElement(doc, {
    kind: "question",
    id: "moq-open",
    title: "Choose a region",
    status: "Open",
    envelope: {
      project: { id: "p-1", name: "Infinity" },
      environmentId: "hq0",
      orchestrator_thread_id: "orch-1",
      thread_id: "child-1",
      question_url: "https://momento.example.test/questions/moq-open",
    },
  }, { catalogue: questionCatalogue });
  assert.ok(card.querySelector(".t3-question-block-project-fallback"));
  assert.equal(card.querySelector(".t3-question-block-project-name").textContent, "Infinity");
  const links = card.querySelectorAll(".t3-question-block-link");
  assert.equal(links.length, 3);
  assert.equal(links[0].getAttribute("href"), "t3-thread://v2/hq0/orch-1");
  assert.equal(links[1].getAttribute("href"), "t3-thread://v2/hq0/child-1");
  assert.equal(links[2].getAttribute("href"), "https://momento.example.test/questions/moq-open");
  assert.equal(links[2].getAttribute("rel"), "noopener noreferrer");
});

test("mo-b872l4: actual card observer hydrates the project cache and routes links without opening the pill", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const node = doc.createElement("div");
  node.setAttribute("data-v2-item-type", "dynamic_tool");
  const structuredContent = {
    schema: "t3.card.v1", kind: "question", status: "open", toolName: "momento__ask_user_question",
    id: "moq-linked", title: "Choose", project_id: "p1", environmentId: "east",
    parent_thread_id: "controller", subthread_id: "thread:child%3A1", subthread_environment_id: "west",
  };
  node.__reactFiber$test = { memoizedProps: { workEntry: { projectedItem: { item: { output: { structuredContent } } } } } };
  root.appendChild(node);
  const opened = [];
  const stop = startTranscriptCardObserver({ doc, root, onOpenItem: () => assert.fail("opened pill") });
  const reset = setHostOpenThreadHandler(target => opened.push(target));
  const projectLookup = buildProjectLookup([{ id: "p1", title: "Infinity", environmentId: "east", workspaceRoot: "/repo" }]);
  const release = registerInboxCatalogue({
    ...questionCatalogue,
    projectLookup,
    faviconCache: { peek: ({ cwd }) => cwd === "/repo" ? "https://example.org/logo.png" : null },
  });
  try {
    assert.equal(root.querySelector(".t3-question-block-project-name").textContent, "Infinity");
    assert.equal(root.querySelector("img").getAttribute("src"), "https://example.org/logo.png");
    assert.equal(root.querySelector(".t3-transcript-question-action").querySelector("a"), null);
    const [parent, child, question] = root.querySelectorAll(".t3-question-block-link");
    for (const link of [parent, child]) {
      let prevented = false;
      link.dispatch("click", { preventDefault() { prevented = true; }, stopPropagation() {} });
      assert.ok(prevented);
    }
    assert.deepEqual(opened, [
      { environmentId: "east", threadId: "controller" },
      { environmentId: "west", threadId: "thread:child%3A1" },
    ]);
    assert.equal(question.getAttribute("href"), "https://momento.example.test/questions/moq-linked");
  } finally {
    stop();
    release();
    reset();
  }
});

test("mo-b872l4: only the exact live Momento ID may supply missing project and thread metadata", () => {
  const doc = makeFakeDoc();
  const card = buildTranscriptCardElement(doc, { kind: "question", title: "Choose", id: "moq-live" }, {
    liveState: { regularQuestions: [
      { id: "moq-wrong", title: "Choose", project: "Wrong" },
      { id: "moq-live", project: "Org/Repo", environment_id: "east", orchestrator_thread_id: "parent" },
    ] },
  });
  assert.equal(card.querySelector(".t3-question-block-project-name").textContent, "Org/Repo");
  const anchors = card.querySelectorAll(".t3-question-block-link");
  assert.equal(anchors.length, 2);
  assert.equal(anchors[0].getAttribute("title"), "Orchestrator");
  assert.equal(anchors[1].getAttribute("target"), "_blank");
});

test("mo-b872l4: same orchestrator and child thread deduplicate, unsafe Momento URLs are rejected", () => {
  const metadata = normaliseQuestionBlockMetadata({
    project: { name: "Infinity" },
    environmentId: "hq0",
    orchestrator_thread_id: "same",
    thread_id: "same",
    url: "javascript:alert(1)",
  });
  assert.equal(metadata.links.length, 1);
  assert.equal(metadata.links[0].label, "Orchestrator");
  assert.equal(metadata.questionUrl, null);
  const unsafe = normaliseQuestionBlockMetadata({ url: "data:text/html,alert(1)" });
  assert.equal(unsafe.links.length, 0);
});

test("mo-b872l4 R1: Momento links require the configured origin and exact question path", () => {
  const valid = normaliseQuestionBlockMetadata({ question_url: "https://momento.example.test/questions/moq-valid" }, questionCatalogue);
  assert.equal(valid.questionUrl, "https://momento.example.test/questions/moq-valid");
  for (const question_url of [
    "https://evil.example/questions/moq-evil",
    "https://momento.example.test/threads/moq-wrong",
    "https://momento.example.test/questions/moq-extra/child",
    "data:text/html,alert(1)",
  ]) {
    assert.equal(normaliseQuestionBlockMetadata({ question_url }, questionCatalogue).questionUrl, null, question_url);
  }
});

test("mo-b872l4 R2: Momento links use the configured Inbox origin for explicit and ID-derived URLs", () => {
  const catalogue = { momentoOrigin: "https://review.momento.example.test" };
  const explicit = normaliseQuestionBlockMetadata({
    question_url: "https://review.momento.example.test/questions/moq-custom",
  }, catalogue);
  assert.equal(explicit.questionUrl, "https://review.momento.example.test/questions/moq-custom");
  assert.equal(normaliseQuestionBlockMetadata({
    question_url: "https://momento.example.test/questions/moq-foreign",
  }, catalogue).questionUrl, null);
  assert.equal(normaliseQuestionBlockMetadata({ question_id: "moq-derived" }, catalogue).questionUrl,
    "https://review.momento.example.test/questions/moq-derived");
});

test("mo-b872l4 R1: catalogue lineage resolves an orchestrator and child subthread without explicit parent fields", () => {
  const catalogue = {
    threadLookup: buildThreadLookup([
      { id: "orch-1", environmentId: "east", title: "Inbox Orchestrator" },
      { id: "child-1", environmentId: "west", title: "Worker", lineage: {
        parentThreadId: "orch-1", parentEnvironmentId: "east",
      } },
    ]),
  };
  const metadata = normaliseQuestionBlockMetadata({ environmentId: "west", thread_id: "child-1" }, catalogue);
  assert.deepEqual(metadata.links.map(link => link.label), ["Orchestrator", "Subthread"]);
  assert.equal(metadata.links[0].href, "t3-thread://v2/east/orch-1");
  assert.equal(metadata.links[1].href, "t3-thread://v2/west/child-1");
});

test("mo-b872l4 R2: child lineage keeps the child label when the parent shell is not catalogued", () => {
  const catalogue = {
    threadLookup: buildThreadLookup([
      { id: "child-1", environmentId: "west", title: "Worker", lineage: {
        parentThreadId: "orch-1", parentEnvironmentId: "east",
      } },
    ]),
  };
  const metadata = normaliseQuestionBlockMetadata({ environmentId: "west", thread_id: "child-1" }, catalogue);
  assert.deepEqual(metadata.links.map(link => link.label), ["Orchestrator", "Subthread"]);
  assert.equal(metadata.links[0].href, "t3-thread://v2/east/orch-1");
  assert.equal(metadata.links[1].href, "t3-thread://v2/west/child-1");
});

test("mo-b872l4 R3: root-only and missing intermediate lineage distinguish the child on both cards", () => {
  for (const parentThreadId of [null, "uncatalogued-worker"]) {
    const catalogue = {
      threadLookup: buildThreadLookup([
        { id: "child-1", environmentId: "west", lineage: {
          parentThreadId, rootThreadId: "orch-1", relationshipToParent: "subagent",
        } },
      ]),
    };
    for (const source of [
      { kind: "question", environmentId: "west", thread_id: "child-1" },
      { source: { environmentId: "west", threadId: "child-1" }, fields: { question_id: "moq-answered" } },
      { environmentId: "west", thread_id: "child-1", parent_thread_id: "child-1" },
    ]) {
      const metadata = normaliseQuestionBlockMetadata(source, catalogue);
      assert.deepEqual(metadata.links.filter(link => link.kind === "thread").map(link => [link.label, link.href]), [
        ["Orchestrator", "t3-thread://v2/west/orch-1"],
        ["Subthread", "t3-thread://v2/west/child-1"],
      ]);
    }
  }
});

test("mo-b872l4 R4 foreign-shell: each lineage step stays in its declared environment", () => {
  const foreign = { id: "work", environmentId: "east", lineage: { rootThreadId: "task-2" } };
  const source = { environmentId: "east", thread_environment_id: "west", thread_id: "work" };
  for (const record of [source, { source: { environmentId: "east", threadId: "work" }, fields: source }]) {
    const catalogue = { threadLookup: buildThreadLookup([foreign]) };
    const { links } = normaliseQuestionBlockMetadata(record, catalogue);
    assert.deepEqual(links.map(link => link.href), ["t3-thread://v2/west/work"]);
  }

  const catalogue = { threadLookup: buildThreadLookup([
    { id: "work", environmentId: "west", lineage: { parentThreadId: "middle" } },
    { id: "middle", environmentId: "east", lineage: { rootThreadId: "foreign-root" } },
  ]) };
  const { links } = normaliseQuestionBlockMetadata(source, catalogue);
  assert.deepEqual(links.map(link => link.href), ["t3-thread://v2/west/middle", "t3-thread://v2/west/work"]);
});

test("mo-b872l4 R4 explicit-parent: the root outranks an intermediate parent on both cards", () => {
  const work = { id: "work", environmentId: "west", lineage: { parentThreadId: "task-3", rootThreadId: "task-2" } };
  const middle = { id: "task-3", environmentId: "west", lineage: { parentThreadId: "task-2", rootThreadId: "task-2" } };
  const fields = { environmentId: "west", thread_id: "work", parent_thread_id: "task-3" };
  for (const shells of [[work, middle], [work], [middle]]) {
    const catalogue = { threadLookup: buildThreadLookup(shells) };
    for (const source of [fields, { fields, source: { environmentId: "west", threadId: "work" } }]) {
      const { links } = normaliseQuestionBlockMetadata(source, catalogue);
      assert.deepEqual(links.map(link => [link.label, link.href]), [
        ["Orchestrator", "t3-thread://v2/west/task-2"],
        ["Subthread", "t3-thread://v2/west/work"],
      ]);
    }
  }
  const explicit = normaliseQuestionBlockMetadata({
    ...fields, parent_thread_url: "t3-thread://v2/east/task-3",
    orchestrator_thread_id: "controller", orchestrator_environment_id: "hq0",
  }, { threadLookup: buildThreadLookup([work, middle]) });
  assert.equal(explicit.links[0].href, "t3-thread://v2/hq0/controller");
});

test("mo-b872l4 R5 host_context.environment_id scopes both card routes", () => {
  const catalogue = { threadLookup: buildThreadLookup([
    { id: "work", environmentId: "east", lineage: { rootThreadId: "east-root" } },
    { id: "work", environmentId: "west", lineage: { rootThreadId: "west-root" } },
    { id: "east-root", environmentId: "east" },
    { id: "west-root", environmentId: "west" },
  ]) };
  const open = {
    host_context: { environment_id: "west", thread_id: "work" },
    thread_key: "work",
  };
  const answered = { source: open.host_context, fields: { thread_id: "work" } };
  for (const source of [open, answered]) {
    assert.deepEqual(normaliseQuestionBlockMetadata(source, catalogue).links.map(link => link.href), [
      "t3-thread://v2/west/west-root",
      "t3-thread://v2/west/work",
    ]);
  }
});

test("mo-b872l4 R6: host and event source routes stay paired on open and answered cards", () => {
  const source = { environmentId: "east", threadId: "inbox" };
  const host_context = { environment_id: "west", thread_id: "work" };
  const catalogue = { threadLookup: buildThreadLookup([
    { id: "work", environmentId: "east" },
    { id: "inbox", environmentId: "west" },
  ]) };
  for (const record of [
    { host_context },
    { source, fields: { host_context } },
    { source, fields: { host_context, thread_key: "work" } },
    { source, fields: { host_context, environment_id: "north" } },
  ]) {
    assert.deepEqual(normaliseQuestionBlockMetadata(record, catalogue).links.map(link => link.href),
      ["t3-thread://v2/west/work"]);
  }
  const incomplete = { source, fields: { host_context: { environment_id: "west" } } };
  assert.deepEqual(normaliseQuestionBlockMetadata(incomplete, catalogue).links.map(link => link.href),
    ["t3-thread://v2/east/inbox"]);
});

test("mo-b872l4 R6: an open envelope cannot change the environment of a live thread", () => {
  const card = buildTranscriptCardElement(makeFakeDoc(), {
    kind: "question", id: "moq-live", title: "Choose", envelope: { environmentId: "east" },
  }, {
    liveState: { regularQuestions: [{ id: "moq-live", environmentId: "west", threadId: "work" }] },
  });
  assert.equal(card.querySelector(".t3-question-block-link--thread").getAttribute("href"),
    "t3-thread://v2/west/work");
});

test("mo-b872l4 R6: nested bare host keys resolve on live questions and partial and full answers", () => {
  const catalogue = { threadLookup: buildThreadLookup([
    { id: "work", environmentId: "east" }, { id: "work", environmentId: "west" },
  ]) };
  for (const host_context of [
    { environment_id: "west", thread_key: "work" },
    { environmentId: "west", threadKey: "work" },
  ]) {
    const fields = { host_context };
    for (const record of [fields, { fields }, { fields, source: { environmentId: "east", threadId: "inbox" } }]) {
      assert.deepEqual(normaliseQuestionBlockMetadata(record, catalogue).links.map(link => link.href),
        ["t3-thread://v2/west/work"]);
    }
  }
});

test("mo-b872l4 R6: the card scopes a parent ID supplied by the catalogue on both cards", () => {
  const fields = { environment_id: "east", thread_id: "work", parent_environment_id: "west" };
  for (const shell of [
    { lineage: { parentThreadId: "task-3", rootThreadId: "task-3" } },
    { lineage: { parentThreadId: "task-3" } },
    { parent_thread_id: "task-3" },
  ]) {
    const catalogue = { threadLookup: buildThreadLookup([
      { id: "work", environmentId: "east", ...shell },
      { id: "task-3", environmentId: "east", lineage: { rootThreadId: "task-2" } },
      { id: "task-3", environmentId: "west" },
    ]) };
    for (const record of [fields, { fields, source: { environmentId: "east", threadId: "inbox" } }]) {
      assert.deepEqual(normaliseQuestionBlockMetadata(record, catalogue).links.map(link => [link.label, link.href]), [
        ["Orchestrator", "t3-thread://v2/west/task-3"],
        ["Subthread", "t3-thread://v2/east/work"],
      ]);
    }
  }
});

function assertQuestionRoutes(fields, shells, expected) {
  const open = validateCardEnvelope({
    schema: "t3.card.v1", kind: "question", id: "moq-route", status: "open",
    toolName: "momento__ask_user_question", title: "Choose",
  });
  const answer = {
    schema: "t3.event.v1", eventType: "question.answered", answers: { item: "Yes" },
    fields: { question_id: open.id, ...fields },
  };
  const catalogue = { ...questionCatalogue, threadLookup: buildThreadLookup(shells) };
  const check = (record, liveQuestion) => {
    assert.ok(record);
    const { links } = normaliseQuestionBlockMetadata(record, catalogue, { liveQuestion });
    assert.deepEqual(links.filter(link => link.kind === "thread").map(link => link.target), expected);
  };
  // The card schema accepts thread fields directly. Only live records and answers carry host_context.
  if (!fields.host_context) check(validateCardEnvelope({ ...open, ...fields }));
  check(open, { id: open.id, ...fields });
  check(readPartialAnswer({ envelope: answer }));
  check(validateEventEnvelope({
    ...answer, kind: "momento.question.answered", badge: "Momento", summary: open.title,
    source: { environmentId: "east", threadId: "inbox", projectId: "sample" },
  }));
}

test("mo-b872l4 R7: a split host key outranks the catalogue and the answering Inbox", () => {
  const east = { id: "work", environmentId: "east" };
  const west = { id: "work", environmentId: "west" };
  const expected = [{ environmentId: "west", threadId: "work" }];
  for (const shells of [[], [east], [east, west]]) {
    for (const fields of [
      { thread_key: "work", host_context: { environment_id: "west" } },
      { threadKey: "work", host_context: { environmentId: "west" } },
    ]) {
      assertQuestionRoutes(fields, shells, expected);
    }
  }
  const host_context = { environment_id: "west", thread_id: "work" };
  assertQuestionRoutes({ thread_key: "other", host_context }, [east], expected);
  assertQuestionRoutes({ thread_key: "west:work", host_context: { environment_id: "east" } }, [east], expected);
});

test("mo-b872l4 R7: a bare delegated parent uses the card's parent environment", () => {
  const parent = "mcp:launch:aaaa1111";
  const fields = { thread_id: "work", environment_id: "east", parent_environment_id: "west" };
  const expected = [{ environmentId: "west", threadId: parent }, { environmentId: "east", threadId: "work" }];
  for (const delegation of [
    { delegatedFrom: parent },
    { delegatedFrom: { threadId: parent } },
    { lineage: { delegatedFrom: parent } },
    { delegatedFrom: parent, lineage: { rootThreadId: parent } },
    { source: { metadata: { delegatedFrom: { thread_key: parent } } } },
  ]) {
    const shells = [
      { id: "work", environmentId: "east", ...delegation },
      { id: parent, environmentId: "east" }, { id: parent, environmentId: "west" },
    ];
    assertQuestionRoutes(fields, shells, expected);
  }
});

test("mo-b872l4 R7: a scoped delegation keeps its environment through the next parent", () => {
  const fields = { thread_id: "work", environment_id: "east", parent_environment_id: "west" };
  for (const delegatedFrom of ["north:middle", { threadId: "middle", environmentId: "north" }]) {
    assertQuestionRoutes(fields, [
      { id: "work", environmentId: "east", delegatedFrom },
      { id: "middle", environmentId: "north", delegatedFrom: "root" },
    ], [{ environmentId: "north", threadId: "root" }, { environmentId: "east", threadId: "work" }]);
  }
});

test("mo-b872l4 R8: delivery to east/inbox keeps a bare parent on the scoped question's route", () => {
  const fields = { thread_key: "west:work", parent_thread_id: "middle" };
  const child = { environmentId: "west", threadId: "work" };
  for (const parentEnvironmentId of ["west", "north"]) {
    const shells = [
      { id: "work", environmentId: "west", lineage: { parentThreadId: "middle", parentEnvironmentId } },
      { id: "middle", environmentId: parentEnvironmentId, lineage: { rootThreadId: "west-root" } },
      { id: "middle", environmentId: "east", lineage: { rootThreadId: "east-root" } },
    ];
    const expected = [{ environmentId: parentEnvironmentId, threadId: "west-root" }, child];
    assertQuestionRoutes(fields, shells, expected);
    assertQuestionRoutes({ thread_key: "west:work", orchestrator_thread_id: "west-root" }, shells, expected);
    assertQuestionRoutes({ ...fields, environment_id: "east" }, shells,
      [{ environmentId: "east", threadId: "east-root" }, child]);
  }
});

test("mo-b872l4 R8: delivery to east/inbox cannot scope a bare orchestrator on west:work", () => {
  const fields = { thread_key: "west:work", orchestrator_thread_id: "west-root" };
  const child = { environmentId: "west", threadId: "work" };
  assertQuestionRoutes(fields, [], [{ environmentId: "west", threadId: "west-root" }, child]);
  const shells = [
    { id: "work", environmentId: "west", lineage: { rootThreadId: "west-root", rootEnvironmentId: "north" } },
  ];
  assertQuestionRoutes(fields, shells, [{ environmentId: "north", threadId: "west-root" }, child]);
  assertQuestionRoutes({ ...fields, orchestrator_environment_id: "south" }, shells,
    [{ environmentId: "south", threadId: "west-root" }, child]);
});

test("mo-b872l4 R5 explicit parent environment scopes a matching root", () => {
  const catalogue = { threadLookup: buildThreadLookup([
    { id: "work", environmentId: "east", lineage: { rootThreadId: "task-3", parentThreadId: "task-3" } },
    { id: "task-3", environmentId: "east", lineage: { rootThreadId: "east-root" } },
    { id: "task-3", environmentId: "west", lineage: { rootThreadId: "west-root" } },
    { id: "west-root", environmentId: "west" },
  ]) };
  const metadata = normaliseQuestionBlockMetadata({
    environment_id: "east", thread_id: "work", parent_thread_id: "task-3", parent_environment_id: "west",
  }, catalogue);
  assert.deepEqual(metadata.links.map(link => link.href), [
    "t3-thread://v2/west/west-root",
    "t3-thread://v2/east/work",
  ]);
});

test("mo-b872l4 R5 bare thread_key pairs with explicit environment", () => {
  const catalogue = { threadLookup: buildThreadLookup([
    { id: "work", environmentId: "east", lineage: { rootThreadId: "east-root" } },
    { id: "work", environmentId: "west", lineage: { rootThreadId: "west-root" } },
    { id: "west-root", environmentId: "west" },
  ]) };
  const metadata = normaliseQuestionBlockMetadata({
    environment_id: "west", thread_key: "work",
  }, catalogue);
  assert.deepEqual(metadata.links.map(link => link.href), [
    "t3-thread://v2/west/west-root",
    "t3-thread://v2/west/work",
  ]);
});

test("mo-b872l4 R4 open-id: displayed structured ID wins over a conflicting alias and URL", () => {
  const origin = "https://review.momento.example.test";
  const catalogue = { momentoOrigin: origin };
  const envelope = {
    schema: "t3.card.v1", kind: "question", status: "open", toolName: "momento__ask_user_question",
    id: "moq-open", question_id: "moq-other", title: "Choose", question_url: origin + "/questions/moq-other",
  };
  const expected = origin + "/questions/moq-open";
  const detected = detectTranscriptCard("", { envelope });
  const card = buildTranscriptCardElement(makeFakeDoc(), detected, { catalogue });
  assert.equal(card.querySelector(".t3-transcript-card-id").textContent, "moq-open");
  assert.equal(card.querySelector(".t3-question-block-link--momento")?.getAttribute("href"), expected);
  assert.equal(normaliseQuestionBlockMetadata(envelope, catalogue).questionUrl, expected);
  const foreign = { ...envelope, question_url: "https://foreign.example.test/questions/moq-open" };
  assert.equal(normaliseQuestionBlockMetadata(foreign, catalogue).questionUrl, null);
  const live = buildTranscriptCardElement(makeFakeDoc(), { kind: "question", title: "Choose", id: "moq-open" }, {
    catalogue, liveState: { regularQuestions: [{ id: "moq-open", question_id: "moq-other" }] },
  });
  assert.equal(live.querySelector(".t3-question-block-link--momento")?.getAttribute("href"), expected);
});

test("mo-b872l4 R1: partial answer fields provide the shared question ID", () => {
  const metadata = normaliseQuestionBlockMetadata({
    id: "moq-partial",
    fields: { decision: "approve", id: "answer-field-id" },
  }, questionCatalogue);
  assert.equal(metadata.questionUrl, "https://momento.example.test/questions/answer-field-id");
});

test("mo-b872l4 R2: partial answer ID precedence keeps the displayed and linked IDs aligned", () => {
  const metadata = normaliseQuestionBlockMetadata({
    question_id: "moq-report",
    fields: { question_id: "moq-older", decision: "approve" },
  }, questionCatalogue);
  assert.equal(metadata.questionUrl, "https://momento.example.test/questions/moq-older");
});

test("mo-b872l4 R3: conflicting URLs cannot bypass origin, ID or legacy checks", () => {
  const question_url = "https://momento.example.test/questions/moq-report";
  const fields = { question_id: "moq-older", question_url };
  for (const question_id of [".", "..", "two/parts", "\ud800"]) {
    assert.equal(normaliseQuestionBlockMetadata({ ...fields, question_id }, questionCatalogue).questionUrl, null);
  }
  assert.equal(normaliseQuestionBlockMetadata(fields, questionCatalogue, { allowQuestionId: false }).questionUrl, null);
  assert.equal(normaliseQuestionBlockMetadata({ question_url }, questionCatalogue, { displayedQuestionId: "moq-older" }).questionUrl, null);
  assert.equal(normaliseQuestionBlockMetadata({ ...fields, question_url: "https://other.example/questions/moq-report" }, questionCatalogue).questionUrl, null);
  const encoded = "https://momento.example.test/questions/moq-%6Flder";
  assert.equal(normaliseQuestionBlockMetadata({ ...fields, question_url: encoded }, questionCatalogue).questionUrl, encoded);
});

test("mo-b872l4 R2: project icons allow safe cached PNG and favicon URLs while rejecting unsafe schemes", () => {
  const cached = normaliseQuestionBlockMetadata({ project: { name: "Infinity", iconUrl: "data:image/png;base64,AAAA" } });
  assert.equal(cached.projectIconUrl, "data:image/png;base64,AAAA");
  const blob = normaliseQuestionBlockMetadata({ project: { name: "Infinity", iconUrl: "blob:https://review.momento.example.test/icon" } });
  assert.equal(blob.projectIconUrl, "blob:https://review.momento.example.test/icon");
  assert.equal(normaliseQuestionBlockMetadata({ project: { name: "Infinity", iconUrl: "blob:javascript:alert(1)" } }).projectIconUrl, null);
  const unsafe = normaliseQuestionBlockMetadata({ project: { name: "Infinity", iconUrl: "javascript:alert(1)" } });
  assert.equal(unsafe.projectIconUrl, null);
  const safe = normaliseQuestionBlockMetadata({ project: { name: "Infinity", iconUrl: "/api/project-favicon/infinity.svg" } });
  assert.equal(safe.projectIconUrl, "/api/project-favicon/infinity.svg");
});

test("mo-b872l4 R1: legacy prose IDs never create Momento links without a live record", () => {
  const doc = makeFakeDoc();
  const legacy = buildTranscriptCardElement(doc, {
    kind: "question", id: "moq-prose", title: "Legacy", status: "Open",
  });
  assert.equal(legacy.querySelectorAll(".t3-question-block-link").length, 0);
  const live = buildTranscriptCardElement(doc, {
    kind: "question", id: "moq-live", title: "Live", status: "Open",
  }, { catalogue: questionCatalogue, liveState: { regularQuestions: [{ id: "moq-live" }] } });
  assert.equal(live.querySelector(".t3-question-block-link--momento").getAttribute("href"),
    "https://momento.example.test/questions/moq-live");
});

test("mo-b872l4 R1: long project names wrap in transcript card links", () => {
  const css = readFileSync(new URL("../src/transcript-cards.css", import.meta.url), "utf8");
  const projectNameRule = css.match(/\.t3-question-block-project-name\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(projectNameRule, /overflow-wrap:\s*anywhere/);
  assert.match(projectNameRule, /white-space:\s*normal/);
  assert.doesNotMatch(projectNameRule, /text-overflow:\s*ellipsis/);
  assert.doesNotMatch(projectNameRule, /white-space:\s*nowrap/);
});

test("requestOpenPillItem delivers direct-open payload to subscribers", () => {
  const received = [];
  const unsub = subscribeOpenPillItem((payload) => received.push(payload));
  try {
    const ok = requestOpenPillItem({
      kind: "approval",
      id: "req_42",
      entryKey: "host:req_42",
      title: "Run deploy",
    });
    assert.equal(ok, true);
    assert.equal(received.length, 1);
    assert.deepEqual(received[0], {
      kind: "approval",
      id: "req_42",
      entryKey: "host:req_42",
      chatKey: null,
      title: "Run deploy",
    });
  } finally {
    unsub();
  }
});

test("resolveCardStatus reconciles live questions, approvals, and settled sets", () => {
  const qCard = { kind: "question", id: "moq-live1", status: "Answered" };
  assert.equal(resolveCardStatus(qCard, { regularQuestions: [{ id: "moq-live1" }] }), "Open");
  assert.equal(resolveCardStatus(qCard, { settledQuestionIds: new Set(["moq-live1"]) }), "Answered");

  const aCard = { kind: "approval", id: "req_exp", entryKey: "host:req_exp", status: "Open" };
  assert.equal(resolveCardStatus(aCard, { hostApprovals: [{ requestId: "req_exp", expired: true }] }), "Expired");
});

test("enhanceTranscriptContainer is idempotent and updates existing card status badges", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const toolNode = doc.createElement("pre");
  toolNode.setAttribute("data-tool-name", "momento__ask_user_question");
  toolNode.textContent = JSON.stringify({ question_id: "moq-idem1", title: "Pick theme", status: "open" });
  root.appendChild(toolNode);

  const first = enhanceTranscriptContainer(root, { doc });
  assert.equal(first, 1);
  assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 1);

  const second = enhanceTranscriptContainer(root, { doc });
  assert.equal(second, 0);
  assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 1);

  enhanceTranscriptContainer(root, {
    doc,
    liveState: { settledQuestionIds: new Set(["moq-idem1"]) },
  });
  assert.equal(root.querySelector("[data-t3-card-status-badge]").textContent, "Answered");
});

test("sidebar jump request, thread match, consume, and TTL expiry work correctly", () => {
  cancelTranscriptJump();
  const jump = requestTranscriptJump({
    environmentId: "hq0",
    threadId: "thr-1",
    kind: "approval",
    id: "req_9",
  }, { now: 1000, ttlMs: 5000 });

  assert.ok(jump);
  assert.equal(matchesJumpThread(jump, { chatKey: "hq0:thr-1" }), true);
  assert.equal(matchesJumpThread(jump, { chatKey: "hq0:thr-2" }), false);
  assert.equal(consumeTranscriptJump({ chatKey: "hq0:thr-2" }, { now: 2000 }), null);
  assert.ok(getPendingTranscriptJump(2000));
  assert.equal(consumeTranscriptJump({ chatKey: "hq0:thr-1" }, { now: 2000 }).id, "req_9");
  assert.equal(getPendingTranscriptJump(2000), null);

  requestTranscriptJump({ environmentId: "hq0", threadId: "thr-1" }, { now: 1000, ttlMs: 100 });
  assert.equal(getPendingTranscriptJump(1200), null);
});

test("startTranscriptJumpObserver waits for async card mount, scrolls, highlights, and cancels cleanly", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  let observerCb = null;
  let disconnected = false;
  let clearedTimeout = false;
  let foundEl = null;

  class FakeMutationObserver {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() { disconnected = true; }
  }

  let lastTimerFn = null;
  const cancel = startTranscriptJumpObserver({
    root,
    target: { kind: "question", id: "moq-async1" },
    MutationObserverImpl: FakeMutationObserver,
    setTimeoutImpl: (fn) => {
      lastTimerFn = fn;
      return 42;
    },
    clearTimeoutImpl: () => { clearedTimeout = true; },
    onFound: (el) => { foundEl = el; },
  });
  assert.equal(typeof lastTimerFn, "function");

  assert.equal(foundEl, null);
  const card = buildTranscriptCardElement(doc, {
    kind: "question",
    id: "moq-async1",
    title: "Late card",
    status: "Open",
  });
  root.appendChild(card);
  observerCb([{ type: "childList", addedNodes: [{ nodeType: 3 }] }]);
  assert.equal(foundEl, null, "ordinary text must not run a card lookup");
  observerCb([{ type: "childList", addedNodes: [card] }]);

  assert.equal(foundEl, card);
  assert.equal(disconnected, true);
  assert.equal(clearedTimeout, true);
  assert.equal(card.getAttribute("data-t3-card-highlighted"), "true");
  assert.equal(card.classList.contains("t3-transcript-card--highlight"), true);
  assert.deepEqual(card._scrolledIntoView, { behavior: "smooth", block: "start", inline: "nearest" });

  cancel();
  assert.equal(card.getAttribute("data-t3-card-highlighted"), null);

  // Explicit helper checks
  assert.equal(findMatchingTranscriptCard(root, { kind: "question", id: "moq-async1" }), card);
  const stopHighlight = highlightAndScrollCard(card, { setTimeoutImpl: () => 99, clearTimeoutImpl: () => {} });
  assert.equal(card.classList.contains("t3-transcript-card--highlight"), true);
  stopHighlight();
  assert.equal(card.classList.contains("t3-transcript-card--highlight"), false);
});

test("mo-ehbysv R1: collapsed tool rows show card with raw JSON hidden behind toggle, including inside details", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  const toolPre = doc.createElement("pre");
  toolPre.setAttribute("data-tool-name", "momento__ask_user_question");
  toolPre.textContent = JSON.stringify({
    question_id: "moq-raw1",
    title: "Choose deployment target",
    status: "open",
  });
  root.appendChild(toolPre);

  const details = doc.createElement("details");
  const summary = doc.createElement("summary");
  summary.textContent = "momento__ask_user_question";
  const innerPre = doc.createElement("pre");
  innerPre.setAttribute("data-tool-result", "true");
  innerPre.textContent = JSON.stringify({
    question_id: "moq-det1",
    title: "Inside collapsed details",
    status: "open",
  });
  details.appendChild(summary);
  details.appendChild(innerPre);
  root.appendChild(details);

  const count = enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-raw" });
  assert.equal(count, 2);

  // Raw JSON node is hidden by default and toggle reveals/hides it cleanly.
  assert.equal(toolPre.hidden, true);
  assert.equal(toolPre.getAttribute("data-t3-card-raw-hidden"), "true");
  const toggleBtn = root.querySelector("[data-t3-card-raw-toggle]");
  assert.ok(toggleBtn);
  assert.equal(toggleBtn.textContent, "Show raw JSON");
  assert.equal(toggleBtn.getAttribute("aria-expanded"), "false");
  toggleBtn.dispatch("click");
  assert.equal(toolPre.hidden, false);
  assert.equal(toolPre.getAttribute("data-t3-card-raw-hidden"), "false");
  assert.equal(toggleBtn.textContent, "Hide raw JSON");
  assert.equal(toggleBtn.getAttribute("aria-expanded"), "true");
  toggleBtn.dispatch("click");
  assert.equal(toolPre.hidden, true);

  // Card for inner <pre> inside <details> is mounted OUTSIDE <details> so it stays visible while collapsed.
  const detailsCardHost = root.children.find(
    (c) => c.getAttribute("data-t3-card-host") === "true" && c.querySelector("[data-t3-card-id='moq-det1']"),
  );
  assert.ok(detailsCardHost, "card host should be hoisted before collapsed <details>");
  assert.equal(detailsCardHost.parentNode, root);
  assert.equal(innerPre.hidden, true);
});

test("mo-ehbysv R1: findMatchingTranscriptCard matches strictly by exact ID and waits for late mount", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  const wrongCard = buildTranscriptCardElement(doc, {
    kind: "question",
    id: "moq-wrong",
    title: "Other open question",
    status: "Open",
  });
  root.appendChild(wrongCard);

  // Must NOT highlight wrongCard while waiting for moq-target.
  assert.equal(findMatchingTranscriptCard(root, { kind: "question", id: "moq-target" }), null);

  let found = null;
  let observerCb = null;
  class FakeMO {
    constructor(cb) { observerCb = cb; }
    observe() {}
    disconnect() {}
  }
  const cancel = startTranscriptJumpObserver({
    root,
    target: { kind: "question", id: "moq-target" },
    MutationObserverImpl: FakeMO,
    setTimeoutImpl: () => 1,
    clearTimeoutImpl: () => {},
    onFound: (el) => { found = el; },
  });
  assert.equal(found, null);
  assert.equal(wrongCard.getAttribute("data-t3-card-highlighted"), null);

  const targetCard = buildTranscriptCardElement(doc, {
    kind: "question",
    id: "moq-target",
    title: "Target question",
    status: "Open",
  });
  root.appendChild(targetCard);
  observerCb();
  assert.equal(found, targetCard);
  assert.equal(targetCard.getAttribute("data-t3-card-highlighted"), "true");
  assert.equal(wrongCard.getAttribute("data-t3-card-highlighted"), null);
  cancel();
});

test("mo-ehbysv R1: card clicks include owning pane chatKey from DOM or option", () => {
  const doc = makeFakeDoc();
  const pane = doc.createElement("div");
  pane.setAttribute("data-t3-chat-key", "hq0:pane-right");

  const cardEl = buildTranscriptCardElement(doc, {
    kind: "question",
    id: "moq-pane1",
    title: "Scoped question",
    status: "Open",
  });
  pane.appendChild(cardEl);

  const received = [];
  const unsub = subscribeOpenPillItem((p) => received.push(p));
  try {
    cardEl.dispatch("click");
    assert.equal(received.length, 1);
    assert.equal(received[0].chatKey, "hq0:pane-right");
    assert.equal(resolveCardChatKey(cardEl), "hq0:pane-right");
  } finally {
    unsub();
  }
});

test("mo-ehbysv R1: Momento approvals with moq- ID classify as approval tab", () => {
  const byKind = detectTranscriptCard(JSON.stringify({
    id: "moq-appr1",
    kind: "approval",
    title: "Approve production deploy",
    status: "open",
  }));
  assert.ok(byKind);
  assert.equal(byKind.kind, "approval");
  assert.equal(byKind.id, "moq-appr1");
  assert.equal(byKind.entryKey, "momento:moq-appr1");

  const byPayload = detectTranscriptCard(JSON.stringify({
    question_id: "moq-appr2",
    approval: { action: "grant_secret", duration_select: { requested_seconds: 3600 } },
    title: "Grant token",
    status: "open",
  }));
  assert.ok(byPayload);
  assert.equal(byPayload.kind, "approval");
  assert.equal(byPayload.id, "moq-appr2");
  assert.equal(byPayload.entryKey, "momento:moq-appr2");
});

test("mo-ehbysv R1: answered/resolved event IDs do not corrupt and reconcile earlier Open badges", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // Open question card rendered first.
  const openNode = doc.createElement("pre");
  openNode.setAttribute("data-tool-name", "momento__ask_user_question");
  openNode.textContent = JSON.stringify({
    question_id: "moq-clean1",
    title: "Pick region",
    status: "open",
  });
  root.appendChild(openNode);

  // Adjacent sibling spans without whitespace between them (previously concatenated to moq-clean1answered).
  const answeredNode = doc.createElement("div");
  answeredNode.setAttribute("data-t3-system-event", "question.answered");
  const idSpan = doc.createElement("span");
  idSpan.textContent = "moq-clean1";
  const statusSpan = doc.createElement("span");
  statusSpan.textContent = "answered";
  answeredNode.appendChild(idSpan);
  answeredNode.appendChild(statusSpan);
  root.appendChild(answeredNode);

  enhanceTranscriptContainer(root, { doc });
  const cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 2);
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-clean1");
  assert.equal(cards[0].getAttribute("data-t3-card-status"), "Answered");
  assert.equal(cards[1].getAttribute("data-t3-card-id"), "moq-clean1");
  assert.equal(cards[1].getAttribute("data-t3-card-status"), "Answered");

  // Approval resolved status reconciliation via resolvedStatuses Map & entryKey.
  const approvalCard = {
    kind: "approval",
    id: "moq-appr-done",
    entryKey: "momento:moq-appr-done",
    status: "Open",
  };
  assert.equal(
    resolveCardStatus(approvalCard, { resolvedStatuses: new Map([["momento:moq-appr-done", "Approved"]]) }),
    "Approved",
  );
  assert.equal(
    resolveCardStatus(approvalCard, { resolvedStatuses: new Map([["moq-appr-done", "Denied"]]) }),
    "Declined",
  );
  assert.equal(
    resolveCardStatus(approvalCard, { settledQuestionIds: new Set(["moq-appr-done"]) }),
    "Closed",
  );
});

test("mo-ehbysv R1: subscribeTranscriptJump notifies listeners immediately on requestTranscriptJump", () => {
  cancelTranscriptJump();
  const seen = [];
  const unsub = subscribeTranscriptJump((j) => seen.push(j));
  try {
    requestTranscriptJump({
      environmentId: "hq0",
      threadId: "thr-current",
      kind: "approval",
      id: "moq-jump-appr",
    });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].threadId, "thr-current");
    assert.equal(seen[0].kind, "approval");
    assert.equal(seen[0].id, "moq-jump-appr");
  } finally {
    unsub();
    cancelTranscriptJump();
  }
});

test("mo-ehbysv R2: collapsed native tool row mounts card immediately and expanding hides raw JSON behind toggle", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // Simulate a native collapsed tool row (`data-timeline-row-id` + `button[aria-expanded="false"]`)
  // without any expanded <pre> raw JSON yet.
  const timelineRow = doc.createElement("div");
  timelineRow.setAttribute("data-timeline-row-id", "row-tool-1");
  const collapsedBtn = doc.createElement("button");
  collapsedBtn.setAttribute("aria-expanded", "false");
  collapsedBtn.textContent = "momento__ask_user_question · Choose deployment region";
  timelineRow.appendChild(collapsedBtn);
  root.appendChild(timelineRow);

  const firstCount = enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-collapsed" });
  assert.equal(firstCount, 1);
  const cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 1, "collapsed native tool row must render a compact card before expanding");
  assert.equal(cards[0].getAttribute("data-t3-transcript-card"), "question");

  // User expands the native tool row -> raw JSON <pre> mounts inside the same timeline row.
  collapsedBtn.setAttribute("aria-expanded", "true");
  const rawPre = doc.createElement("pre");
  rawPre.textContent = JSON.stringify({
    question_id: "moq-exp99",
    title: "Choose deployment region",
    status: "open",
  });
  timelineRow.appendChild(rawPre);

  const secondCount = enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-collapsed" });
  assert.equal(secondCount, 1);
  // Still only ONE card (enriched with moq-exp99), and raw JSON is hidden by default behind "Show raw JSON".
  const cardsAfter = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cardsAfter.length, 1);
  assert.equal(cardsAfter[0].getAttribute("data-t3-card-id"), "moq-exp99");
  assert.equal(rawPre.hidden, true);
  assert.equal(rawPre.getAttribute("data-t3-card-raw-hidden"), "true");
  const toggleBtn = timelineRow.querySelector("[data-t3-card-raw-toggle]");
  assert.ok(toggleBtn);
  assert.equal(toggleBtn.textContent, "Show raw JSON");
  toggleBtn.dispatch("click");
  assert.equal(rawPre.hidden, false);
  assert.equal(toggleBtn.textContent, "Hide raw JSON");
});

test("mo-ehbysv R2: split-pane data-t3-split-chat attribution overrides fallback and targets right pane", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  const leftPane = doc.createElement("section");
  leftPane.setAttribute("data-t3-split-chat", "hq0:left-thread");
  const rightPane = doc.createElement("section");
  rightPane.setAttribute("data-t3-split-chat", "hq0:right-thread");

  const rightPre = doc.createElement("pre");
  rightPre.setAttribute("data-tool-name", "momento__ask_user_question");
  rightPre.textContent = JSON.stringify({
    question_id: "moq-right1",
    title: "Right pane question",
    status: "open",
  });
  rightPane.appendChild(rightPre);
  root.appendChild(leftPane);
  root.appendChild(rightPane);

  // Even if an observer passes a left-pane fallback chatKey, data-t3-split-chat on rightPane must win.
  enhanceTranscriptContainer(root, { doc, chatKey: "hq0:left-thread" });
  const rightCard = rightPane.querySelector("[data-t3-transcript-card]");
  assert.ok(rightCard);
  assert.equal(resolveCardChatKey(rightCard, "hq0:left-thread"), "hq0:right-thread");

  const opened = [];
  const unsub = subscribeOpenPillItem((p) => opened.push(p));
  try {
    rightCard.dispatch("click");
    assert.equal(opened.length, 1);
    assert.equal(opened[0].chatKey, "hq0:right-thread");
    assert.equal(opened[0].id, "moq-right1");
  } finally {
    unsub();
  }
});

test("mo-ehbysv R2: live status reconciliation updates immediately without DOM mutations and distinguishes Approved vs Declined vs Answered", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  const apprPre = doc.createElement("pre");
  apprPre.setAttribute("data-tool-name", "secret_request");
  apprPre.textContent = JSON.stringify({
    question_id: "moq-appr-live",
    kind: "approval",
    title: "Grant prod key",
    status: "open",
  });
  const declPre = doc.createElement("pre");
  declPre.setAttribute("data-tool-name", "secret_request");
  declPre.textContent = JSON.stringify({
    question_id: "moq-decl-live",
    kind: "approval",
    title: "Grant staging key",
    status: "open",
  });
  root.appendChild(apprPre);
  root.appendChild(declPre);

  // System events with decision: approved vs decision: declined must NOT both say Answered.
  const approvedSys = detectTranscriptCard(
    "[momento-bridge] question.answered\nquestion_id: moq-sys-appr\ndecision: approved\ntitle: Approve prod",
    { eventType: "momento-question-answered" },
  );
  assert.equal(approvedSys.status, "Approved");

  const declinedSys = detectTranscriptCard(
    "[momento-bridge] question.answered\nquestion_id: moq-sys-decl\ndecision: declined\ntitle: Decline staging",
    { eventType: "momento-question-answered" },
  );
  assert.equal(declinedSys.status, "Declined");

  const answeredSys = detectTranscriptCard(
    "[momento-bridge] question.answered\nquestion_id: moq-sys-ans\ntitle: Pick region",
    { eventType: "momento-question-answered" },
  );
  assert.equal(answeredSys.status, "Answered");

  const resolvedStatuses = new Map();
  const stop = startTranscriptCardObserver({
    root,
    doc,
    getLiveState: () => ({ resolvedStatuses }),
    MutationObserverImpl: null,
  });
  try {
    const cards = root.querySelectorAll("[data-t3-transcript-card]");
    assert.equal(cards.length, 2);
    assert.equal(cards[0].getAttribute("data-t3-card-status"), "Open");
    assert.equal(cards[1].getAttribute("data-t3-card-status"), "Open");

    // Trigger live state notification with NO DOM mutation -> badges must update immediately.
    resolvedStatuses.set("moq-appr-live", "Approved");
    resolvedStatuses.set("moq-decl-live", "declined");
    notifyTranscriptCardsLiveStateChanged();

    assert.equal(cards[0].getAttribute("data-t3-card-status"), "Approved");
    assert.equal(cards[0].querySelector("[data-t3-card-status-badge]").textContent, "Approved");
    assert.equal(cards[1].getAttribute("data-t3-card-status"), "Declined");
    assert.equal(cards[1].querySelector("[data-t3-card-status-badge]").textContent, "Declined");
  } finally {
    stop();
  }
});

test("mo-ehbysv R2: sidebar handlers forward real questionId/approvalId instead of widget-attention:momento-feed", () => {
  cancelTranscriptJump();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const items = buildQuestionAttentionItems([
    {
      id: "moq-real-777",
      status: "open",
      title: "Approve release window",
      chat_key: "hq0:thr-sidebar",
      thread_key: "hq0:thr-sidebar",
      approval: { action: "deploy_prod" },
      prompts: [],
    },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].approvalId, "moq-real-777");
  assert.equal(items[0].itemKind, "approval");

  attentionStore.applyMessage("momento-feed", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items,
  });

  // Minimal Jotai-like atom factory to evaluate createTrialPendingAtom.
  const atomValues = new Map();
  const makeAtom = (initial) => {
    const a = typeof initial === "function" ? { read: initial } : { _initial: initial };
    if (typeof initial !== "function") atomValues.set(a, initial);
    return a;
  };
  const registry = {
    get: (a) => (typeof a.read === "function" ? a.read((x) => registry.get(x)) : atomValues.get(a)),
    set: (a, v) => atomValues.set(a, v),
  };
  const shellsAtom = makeAtom([
    {
      id: "thr-sidebar",
      environmentId: "hq0",
      title: "Release thread",
      updatedAt: 1000,
    },
  ]);
  const connectedIdsAtom = makeAtom(new Set(["hq0"]));
  const detailAtom = makeAtom(new Map());
  const knownIdsAtom = makeAtom(new Set(["hq0"]));
  const pendingAtom = createTrialPendingAtom(
    makeAtom,
    registry,
    shellsAtom,
    connectedIdsAtom,
    detailAtom,
    knownIdsAtom,
    attentionStore,
  );
  const requests = registry.get(pendingAtom);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].id, "widget-approval:momento-feed");
  assert.equal(requests[0].approvalId, "moq-real-777");
  assert.equal(requests[0].itemId, "moq-real-777");

  const jumps = [];
  const unsub = subscribeTranscriptJump((j) => jumps.push(j));
  try {
    // 1. Regular sidebar thread click (`selectPendingThread`)
    selectPendingThread({ environmentId: "hq0", id: "thr-sidebar" });
    assert.equal(jumps.length, 1);
    assert.equal(jumps[0].id, "moq-real-777");
    assert.equal(jumps[0].kind, "approval");
    assert.notEqual(jumps[0].id, "widget-approval:momento-feed");

    // 2. Fallback pending row click (`pendingFallbackRow`)
    const rowEl = pendingFallbackRow({
      jsx: {
        jsx: (type, props, key) => ({ type, props, key }),
        jsxs: (type, props, key) => ({ type, props, key }),
      },
      group: {
        ref: { environmentId: "hq0", threadId: "thr-sidebar" },
        title: "Release thread",
        requests,
      },
      labelsById: new Map([["hq0", "hq0"]]),
      navigate: () => {},
      current: true,
    });
    rowEl.props.children.props.onClick();
    assert.equal(jumps.length, 2);
    assert.equal(jumps[1].id, "moq-real-777");
    assert.equal(jumps[1].kind, "approval");
    assert.notEqual(jumps[1].id, "widget-attention:momento-feed");

    // 3. Even when an attention item has NO questionId/approvalId, never leak widget-attention:<feedId>
    const bareRowEl = pendingFallbackRow({
      jsx: {
        jsx: (type, props, key) => ({ type, props, key }),
        jsxs: (type, props, key) => ({ type, props, key }),
      },
      group: {
        ref: { environmentId: "hq0", threadId: "thr-sidebar" },
        title: "Release thread",
        requests: [{
          id: "widget-attention:momento-feed",
          kind: "widget_attention",
          threadKey: "hq0:thr-sidebar",
          ref: { environmentId: "hq0", threadId: "thr-sidebar" },
          label: "Legacy attention",
        }],
      },
      labelsById: new Map([["hq0", "hq0"]]),
      navigate: () => {},
      current: true,
    });
    bareRowEl.props.children.props.onClick();
    assert.equal(jumps.length, 3);
    assert.equal(jumps[2].id, null, "must never forward synthetic widget-attention: feed ID");
  } finally {
    unsub();
    pendingAtom.dispose?.();
    cancelTranscriptJump();
  }
});

test("mo-ehbysv R3 #2: grouped tools inside one timeline row keep distinct cards, titles, and raw JSON toggles", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  const timelineRow = doc.createElement("div");
  timelineRow.setAttribute("data-timeline-row-id", "row-grouped-tools");

  const item1 = doc.createElement("div");
  item1.setAttribute("data-tool-item", "1");
  const btn1 = doc.createElement("button");
  btn1.setAttribute("aria-expanded", "false");
  btn1.textContent = "momento__ask_user_question · First question title";
  item1.appendChild(btn1);

  const item2 = doc.createElement("div");
  item2.setAttribute("data-tool-item", "2");
  const btn2 = doc.createElement("button");
  btn2.setAttribute("aria-expanded", "false");
  btn2.textContent = "momento__ask_user_question · Second question title";
  item2.appendChild(btn2);

  timelineRow.appendChild(item1);
  timelineRow.appendChild(item2);
  root.appendChild(timelineRow);

  // Initial scan mounts two separate collapsed cards.
  enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-grouped" });
  let cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 2);
  assert.match(cards[0].querySelector(".t3-transcript-card-title").textContent, /First question title/);
  assert.match(cards[1].querySelector(".t3-transcript-card-title").textContent, /Second question title/);

  // Expand both tools so their raw JSON <pre> nodes mount inside their respective items.
  const pre1 = doc.createElement("pre");
  pre1.textContent = JSON.stringify({ question_id: "moq-grp-1", title: "First question title", status: "open" });
  item1.appendChild(pre1);

  const pre2 = doc.createElement("pre");
  pre2.textContent = JSON.stringify({ question_id: "moq-grp-2", title: "Second question title", status: "open" });
  item2.appendChild(pre2);

  enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-grouped" });

  cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 2, "must still have 2 distinct cards, never merged into first");
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-grp-1");
  assert.match(cards[0].querySelector(".t3-transcript-card-title").textContent, /First question title/);
  assert.equal(cards[1].getAttribute("data-t3-card-id"), "moq-grp-2");
  assert.match(cards[1].querySelector(".t3-transcript-card-title").textContent, /Second question title/);

  const toggle1 = item1.querySelector("[data-t3-card-raw-toggle]");
  const toggle2 = item2.querySelector("[data-t3-card-raw-toggle]");
  assert.ok(toggle1);
  assert.ok(toggle2);
  assert.notEqual(toggle1, toggle2);

  // Toggling item 2 must only reveal pre2, leaving pre1 hidden.
  toggle2.dispatch("click");
  assert.equal(pre2.hidden, false);
  assert.equal(pre1.hidden, true);
  toggle1.dispatch("click");
  assert.equal(pre1.hidden, false);
  assert.equal(pre2.hidden, false);
});

test("mo-ehbysv R3 #3: re-expanding a tool re-binds raw JSON toggle to the newly mounted live <pre> node", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  const timelineRow = doc.createElement("div");
  timelineRow.setAttribute("data-timeline-row-id", "row-reexpand");
  const collapsedBtn = doc.createElement("button");
  collapsedBtn.setAttribute("aria-expanded", "false");
  collapsedBtn.textContent = "momento__ask_user_question · Re-expand test";
  timelineRow.appendChild(collapsedBtn);
  root.appendChild(timelineRow);

  enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-reexp" });

  // First expand: mount preA.
  const preA = doc.createElement("pre");
  preA.textContent = JSON.stringify({ question_id: "moq-reexp-1", title: "Re-expand test", status: "open" });
  timelineRow.appendChild(preA);
  enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-reexp" });

  const toggle = timelineRow.querySelector("[data-t3-card-raw-toggle]");
  assert.ok(toggle);
  assert.equal(preA.hidden, true);
  toggle.dispatch("click");
  assert.equal(preA.hidden, false);
  assert.equal(toggle.textContent, "Hide raw JSON");

  // User collapses and re-expands: React unmounts preA and mounts a brand-new preB.
  const idxA = timelineRow.children.indexOf(preA);
  if (idxA >= 0) timelineRow.children.splice(idxA, 1);
  preA.parentNode = null;
  preA.isConnected = false;

  // Also collapse toggle back to closed state before re-expanding.
  toggle.dispatch("click");
  assert.equal(toggle.textContent, "Show raw JSON");

  const preB = doc.createElement("pre");
  preB.textContent = JSON.stringify({ question_id: "moq-reexp-1", title: "Re-expand test", status: "open" });
  timelineRow.appendChild(preB);
  enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-reexp" });

  assert.equal(preB.hidden, true, "re-mounted raw JSON node must start hidden when toggle is collapsed");
  toggle.dispatch("click");
  assert.equal(preB.hidden, false, "clicking Show raw JSON must toggle the newly mounted live <pre> node");
  assert.equal(preB.getAttribute("data-t3-card-raw-hidden"), "false");
  assert.equal(toggle.textContent, "Hide raw JSON");
  toggle.dispatch("click");
  assert.equal(preB.hidden, true);
  assert.equal(toggle.textContent, "Show raw JSON");
});

test("mo-ehbysv R3 #5: widget-attention clears stale approvalId when updated as a question (and vice versa)", () => {
  const store = createWidgetAttentionStore({ storage: null });

  // First record an approval on thread-switch.
  store.applyMessage("momento-feed", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "patch",
    items: [{
      chatKey: "hq0:thr-switch",
      state: "needs_input",
      count: 1,
      label: "Approve prod deploy",
      approvalId: "moq-appr-1",
      questionId: "moq-appr-1",
      itemKind: "approval",
    }],
  });
  let snap = store.getSnapshot();
  assert.equal(snap.length, 1);
  assert.equal(snap[0].itemKind, "approval");
  assert.equal(snap[0].approvalId, "moq-appr-1");

  // Approval resolves and a regular question remains -> patch updates the same thread as a question.
  store.applyMessage("momento-feed", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "patch",
    items: [{
      chatKey: "hq0:thr-switch",
      state: "needs_input",
      count: 1,
      label: "Choose colour",
      questionId: "moq-q-2",
      itemKind: "question",
    }],
  });
  snap = store.getSnapshot();
  assert.equal(snap.length, 1);
  assert.equal(snap[0].itemKind, "question");
  assert.equal(snap[0].questionId, "moq-q-2");
  assert.equal(snap[0].approvalId, null, "stale approvalId must be cleared when updated as a question");
  assert.equal(snap[0].itemId, "moq-q-2");
});

test("mo-ehbysv R3 #6: expired approvals reconcile to Expired status badge via expiredApprovals live state", () => {
  const card = {
    kind: "approval",
    id: "moq-exp-1",
    entryKey: "momento:moq-exp-1",
    status: "Open",
  };
  assert.equal(
    resolveCardStatus(card, { expiredApprovals: new Set(["moq-exp-1", "momento:moq-exp-1"]) }),
    "Expired",
  );
  const hostCard = {
    kind: "approval",
    id: "req_exp_9",
    entryKey: "host:req_exp_9",
    status: "Open",
  };
  assert.equal(
    resolveCardStatus(hostCard, { expiredApprovals: new Set(["req_exp_9", "host:req_exp_9"]) }),
    "Expired",
  );
});

test("mo-ehbysv R3 #8: updateTranscriptCardStatus updates aria-label alongside the visible status badge", () => {
  const doc = makeFakeDoc();
  const cardEl = buildTranscriptCardElement(doc, {
    kind: "question",
    id: "moq-aria-1",
    title: "Confirm migration window",
    status: "Open",
  });
  assert.equal(cardEl.getAttribute("aria-label"), "Momento question: Confirm migration window (Open)");

  updateTranscriptCardStatus(cardEl, "Answered");
  assert.equal(cardEl.getAttribute("data-t3-card-status"), "Answered");
  assert.equal(cardEl.querySelector("[data-t3-card-status-badge]").textContent, "Answered");
  assert.equal(
    cardEl.getAttribute("aria-label"),
    "Momento question: Confirm migration window (Answered)",
    "aria-label must update when status badge transitions",
  );

  updateTranscriptCardStatus(cardEl, "Expired");
  assert.equal(
    cardEl.getAttribute("aria-label"),
    "Momento question: Confirm migration window (Expired)",
  );
});

test("mo-ehbysv R3 #1 / mo-v9mt61 R10: collapsed ID-less card never binds to liveState purely by title", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  const timelineRow = doc.createElement("div");
  timelineRow.setAttribute("data-timeline-row-id", "row-collapsed-live");
  const collapsedBtn = doc.createElement("button");
  collapsedBtn.setAttribute("aria-expanded", "false");
  collapsedBtn.textContent = "momento__ask_user_question · Pick release channel";
  timelineRow.appendChild(collapsedBtn);
  root.appendChild(timelineRow);

  enhanceTranscriptContainer(root, {
    doc,
    chatKey: "hq0:thr-live-id",
    liveState: {
      regularQuestions: [
        { id: "moq-exact-42", title: "Pick release channel", status: "open" },
      ],
      momentoApprovals: [
        { id: "moq-unrelated-appr", title: "Approve prod deploy", status: "open" },
      ],
    },
  });

  const card = root.querySelector("[data-t3-transcript-card]");
  assert.ok(card);
  assert.equal(card.getAttribute("data-t3-card-id"), null);
  assert.equal(card.getAttribute("data-t3-card-openable"), "false");
  assert.equal(card.getAttribute("data-t3-transcript-card"), "question");
});

test("mo-ehbysv R4 #1: collapsed question row extracts real ID from React Fiber and never cross-matches an unrelated approval by title", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // 1. Collapsed native question row with real question_id in React Fiber props.
  const rowFiber = doc.createElement("div");
  rowFiber.setAttribute("data-timeline-row-id", "row-fiber-q");
  const fiberBtn = doc.createElement("button");
  fiberBtn.setAttribute("aria-expanded", "false");
  fiberBtn.textContent = "momento__ask_user_question · Approve deploy window";
  fiberBtn.__reactFiber$test = {
    memoizedProps: {
      toolCall: {
        name: "momento__ask_user_question",
        output: JSON.stringify({ question_id: "moq-fiber-901", title: "Approve deploy window", status: "open" }),
      },
    },
    return: null,
  };
  rowFiber.appendChild(fiberBtn);
  root.appendChild(rowFiber);

  // 2. Collapsed native question row sharing an exact title with an approval in liveState,
  //    while regularQuestions ALSO has a matching question -> must resolve question ID, never approval!
  const rowSharedBoth = doc.createElement("div");
  rowSharedBoth.setAttribute("data-timeline-row-id", "row-shared-both");
  const sharedBothBtn = doc.createElement("button");
  sharedBothBtn.setAttribute("aria-expanded", "false");
  sharedBothBtn.textContent = "momento__ask_user_question · Production cutover";
  rowSharedBoth.appendChild(sharedBothBtn);
  root.appendChild(rowSharedBoth);

  // 3. Collapsed native question row sharing an exact title ONLY with an unrelated approval
  //    (no matching question in regularQuestions) -> must keep kind="question" and NEVER open the approval!
  const rowSharedApprovalOnly = doc.createElement("div");
  rowSharedApprovalOnly.setAttribute("data-timeline-row-id", "row-shared-appr-only");
  const sharedApprOnlyBtn = doc.createElement("button");
  sharedApprOnlyBtn.setAttribute("aria-expanded", "false");
  sharedApprOnlyBtn.textContent = "momento__ask_user_question · Rotate signing key";
  rowSharedApprovalOnly.appendChild(sharedApprOnlyBtn);
  root.appendChild(rowSharedApprovalOnly);

  // 4. Collapsed native approval row sharing a title ONLY with a regular question -> never cross-matches question!
  const rowApprSharedQOnly = doc.createElement("div");
  rowApprSharedQOnly.setAttribute("data-timeline-row-id", "row-appr-shared-q");
  const apprSharedQBtn = doc.createElement("button");
  apprSharedQBtn.setAttribute("aria-expanded", "false");
  apprSharedQBtn.textContent = "secret_request · Choose environment";
  rowApprSharedQOnly.appendChild(apprSharedQBtn);
  root.appendChild(rowApprSharedQOnly);

  const opened = [];
  enhanceTranscriptContainer(root, {
    doc,
    chatKey: "hq0:thr-r4-id",
    onOpenItem: (payload) => opened.push(payload),
    liveState: {
      regularQuestions: [
        { id: "moq-q-cutover", title: "Production cutover", status: "open" },
        { id: "moq-q-env", title: "Choose environment", status: "open" },
      ],
      momentoApprovals: [
        { id: "moq-appr-cutover", title: "Production cutover", status: "open" },
        { id: "moq-appr-rotate", title: "Rotate signing key", status: "open" },
      ],
      hostApprovals: [
        { requestId: "req_rotate_99", title: "Rotate signing key", status: "open" },
      ],
    },
  });

  const card1 = rowFiber.querySelector("[data-t3-transcript-card]");
  assert.ok(card1);
  assert.equal(card1.getAttribute("data-t3-transcript-card"), "question");
  assert.equal(card1.getAttribute("data-t3-card-id"), "moq-fiber-901");
  card1.dispatch("click");
  assert.equal(opened[0].kind, "question");
  assert.equal(opened[0].id, "moq-fiber-901");

  const card2 = rowSharedBoth.querySelector("[data-t3-transcript-card]");
  assert.ok(card2);
  assert.equal(card2.getAttribute("data-t3-transcript-card"), "question");
  assert.equal(card2.getAttribute("data-t3-card-id"), null, "ID-less card must never bind to a live question by title alone");
  assert.equal(card2.getAttribute("data-t3-card-openable"), "false");
  card2.dispatch("click");
  assert.equal(opened.length, 1);

  const card3 = rowSharedApprovalOnly.querySelector("[data-t3-transcript-card]");
  assert.ok(card3);
  assert.equal(card3.getAttribute("data-t3-transcript-card"), "question");
  assert.equal(card3.getAttribute("data-t3-card-id"), null);
  assert.equal(card3.getAttribute("data-t3-card-openable"), "false", "ID-less question card must not be openable");
  card3.dispatch("click");
  assert.equal(opened.length, 1, "clicking ID-less question card must not dispatch a null target or open an unrelated list");

  const card4 = rowApprSharedQOnly.querySelector("[data-t3-transcript-card]");
  assert.ok(card4);
  assert.equal(card4.getAttribute("data-t3-transcript-card"), "approval");
  assert.equal(card4.getAttribute("data-t3-card-id"), null, "approval must never cross-match regular question ID");
});

test("mo-ehbysv R4 #7 / R5: final transcript card at bottom of mobile 360x760 scroll container gets bottom clearance strictly above expanded .ast-shell overlay and clears on collapse or highlight end", () => {
  const doc = makeFakeDoc();
  const pane = doc.createElement("div");
  pane.setAttribute("data-t3-split-chat", "hq0:thr-mobile");

  // Simulate a real 360x760 mobile layout where the scroll container ends above the
  // thin 52px `.t3-native-bottom-pill` anchor wrapper (`bottom: 680`), already scrolled to bottom.
  const scrollContainer = doc.createElement("div");
  scrollContainer.setAttribute("data-t3-scroll-container", "true");
  scrollContainer.style = { overflowY: "auto", paddingBottom: "" };
  const baseContentHeight = 1200;
  const viewportHeight = 680;
  scrollContainer.clientHeight = viewportHeight;
  scrollContainer.scrollTop = baseContentHeight - viewportHeight; // 520 (at bottom)
  Object.defineProperty(scrollContainer, "scrollHeight", {
    get() {
      const pad = Number.parseFloat(scrollContainer.style.paddingBottom) || 0;
      return baseContentHeight + pad;
    },
  });
  scrollContainer.getBoundingClientRect = () => ({
    top: 0,
    bottom: viewportHeight,
    left: 0,
    right: 360,
    width: 360,
    height: viewportHeight,
  });

  // Final card sits near the bottom of the transcript content (bottom = 676.13px when at bottom).
  const finalCard = buildTranscriptCardElement(doc, {
    kind: "question",
    id: "moq-bottom-1",
    title: "Final mobile question",
    status: "Open",
  });
  finalCard.getBoundingClientRect = () => {
    const top = 1140.13 - scrollContainer.scrollTop;
    const bottom = 1196.13 - scrollContainer.scrollTop;
    return { top, bottom, left: 12, right: 348, width: 336, height: 56 };
  };
  scrollContainer.appendChild(finalCard);
  pane.appendChild(scrollContainer);

  // Real DOM structure: `.t3-native-bottom-pill` wrapper stays a thin 52px strip BELOW
  // the scroll container (`top: 680, bottom: 732`, zero overlap with `scrollContainer`),
  // while the absolutely-positioned `.ast-shell` + `.ast-panel` expand upward over the
  // scroll container (`top: 376.65, bottom: 724`).
  let pillExpanded = true;
  const pill = doc.createElement("div");
  pill.setAttribute("data-t3-native-bottom-pill", "true");
  pill.setAttribute("data-expanded", "true");
  pill.className = "t3-native-bottom-pill is-expanded";
  pill.getBoundingClientRect = () => ({
    top: 680,
    bottom: 732,
    left: 0,
    right: 360,
    width: 360,
    height: 52,
  });

  const astShell = doc.createElement("div");
  astShell.className = "ast-shell";
  astShell.getBoundingClientRect = () => (pillExpanded
    ? { top: 376.65, bottom: 724, left: 8, right: 352, width: 344, height: 347.35 }
    : { top: 686, bottom: 724, left: 80, right: 280, width: 200, height: 38 });

  const astPanel = doc.createElement("div");
  astPanel.className = "ast-panel is-fixed-h";
  astPanel.setAttribute("data-t3-pill-popover", "true");
  astPanel.getBoundingClientRect = () => (pillExpanded
    ? { top: 377.65, bottom: 685, left: 9, right: 351, width: 342, height: 307.35 }
    : { top: 686, bottom: 686, left: 80, right: 80, width: 0, height: 0 });

  astShell.appendChild(astPanel);
  pill.appendChild(astShell);
  pane.appendChild(pill);

  // Before highlight: wrapper does NOT overlap scrollContainer, but `.ast-shell` DOES obscure finalCard.
  assert.equal(Math.max(0, scrollContainer.getBoundingClientRect().bottom - pill.getBoundingClientRect().top), 0);
  assert.ok(finalCard.getBoundingClientRect().bottom > astShell.getBoundingClientRect().top);

  let pillObserverCb = null;
  let pillObserverDisconnected = false;
  class FakePillMO {
    constructor(cb) { pillObserverCb = cb; }
    observe() {}
    disconnect() { pillObserverDisconnected = true; }
  }

  let timerCb = null;
  const stopHighlight = highlightAndScrollCard(finalCard, {
    durationMs: 2400,
    setTimeoutImpl: (fn) => {
      timerCb = fn;
      return 77;
    },
    clearTimeoutImpl: () => {},
    requestAnimationFrameImpl: null,
    MutationObserverImpl: FakePillMO,
  });

  const cardRectAfter = finalCard.getBoundingClientRect();
  const shellRect = astShell.getBoundingClientRect();
  // Obscured bottom = 680 - 376.65 = 303.35px; + 16px margin => ceil(319.35) = 320px.
  assert.ok(
    Number.parseFloat(scrollContainer.style.paddingBottom) >= 320,
    `expected bottom clearance >= 320px from expanded .ast-shell, got ${scrollContainer.style.paddingBottom}`,
  );
  assert.equal(
    scrollContainer.getAttribute("data-t3-highlight-clearance"),
    String(Math.ceil(680 - 376.65 + 16)),
  );
  assert.ok(
    cardRectAfter.bottom <= shellRect.top,
    `final card bottom (${cardRectAfter.bottom}) must sit strictly above expanded .ast-shell top (${shellRect.top})`,
  );
  assert.ok(
    cardRectAfter.top >= scrollContainer.getBoundingClientRect().top,
    `final card top (${cardRectAfter.top}) must remain inside scroll container viewport`,
  );

  // Collapsing the pill while highlight is still active clears bottom clearance immediately.
  assert.equal(typeof pillObserverCb, "function");
  pillExpanded = false;
  pill.setAttribute("data-expanded", "false");
  astShell.className = "ast-shell is-closed";
  astPanel.setAttribute("hidden", "");
  pillObserverCb();
  assert.equal(scrollContainer.style.paddingBottom, "");
  assert.equal(scrollContainer.getAttribute("data-t3-highlight-clearance"), null);

  // Re-expanding the pill while highlight is still active re-acquires clearance.
  pillExpanded = true;
  pill.setAttribute("data-expanded", "true");
  astShell.className = "ast-shell";
  astPanel.removeAttribute("hidden");
  pillObserverCb();
  assert.ok(Number.parseFloat(scrollContainer.style.paddingBottom) >= 320);
  assert.equal(
    scrollContainer.getAttribute("data-t3-highlight-clearance"),
    String(Math.ceil(680 - 376.65 + 16)),
  );

  // Highlight cleanup restores original paddingBottom, removes attribute, and disconnects observer.
  assert.equal(typeof timerCb, "function");
  timerCb();
  assert.equal(scrollContainer.style.paddingBottom, "");
  assert.equal(scrollContainer.getAttribute("data-t3-highlight-clearance"), null);
  assert.equal(pillObserverDisconnected, true);
  stopHighlight();
});

test("mo-ehbysv R4 #2: two expanded grouped tools with nested body wrappers and multiple pre nodes render strictly 2 cards (never 4)", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // Case A: grouped timeline row with per-tool header/body wrappers and input+output <pre> nodes.
  const timelineRow = doc.createElement("div");
  timelineRow.setAttribute("data-timeline-row-id", "row-r4-grouped");

  const makeWrappedTool = (idx, title, id) => {
    const item = doc.createElement("div");
    item.setAttribute("data-tool-item", String(idx));
    const header = doc.createElement("div");
    header.className = "tool-header";
    const btn = doc.createElement("button");
    btn.setAttribute("aria-expanded", "false");
    btn.textContent = `momento__ask_user_question · ${title}`;
    header.appendChild(btn);
    item.appendChild(header);
    return { item, header, btn, id, title };
  };

  const t1 = makeWrappedTool(1, "Alpha deployment choice", "moq-r4-alpha");
  const t2 = makeWrappedTool(2, "Beta rollback policy", "moq-r4-beta");
  timelineRow.appendChild(t1.item);
  timelineRow.appendChild(t2.item);
  root.appendChild(timelineRow);

  // Initial scan mounts 2 collapsed cards.
  enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-r4-grouped" });
  assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 2);

  // Expand both tools: each mounts a nested `.tool-body` containing BOTH input and output <pre> blocks.
  for (const t of [t1, t2]) {
    t.btn.setAttribute("aria-expanded", "true");
    const body = doc.createElement("div");
    body.className = "tool-body";
    const inputPre = doc.createElement("pre");
    inputPre.textContent = JSON.stringify({
      tool: "momento__ask_user_question",
      title: t.title,
      prompts: [{ question: t.title }],
    });
    const outputPre = doc.createElement("pre");
    outputPre.textContent = JSON.stringify({
      question_id: t.id,
      title: t.title,
      status: "open",
    });
    body.appendChild(inputPre);
    body.appendChild(outputPre);
    t.item.appendChild(body);
    t.inputPre = inputPre;
    t.outputPre = outputPre;
  }

  enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-r4-grouped" });

  const cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 2, "2 expanded grouped tools must render strictly 2 cards, never 4");
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-r4-alpha");
  assert.match(cards[0].querySelector(".t3-transcript-card-title").textContent, /Alpha deployment choice/);
  assert.equal(cards[1].getAttribute("data-t3-card-id"), "moq-r4-beta");
  assert.match(cards[1].querySelector(".t3-transcript-card-title").textContent, /Beta rollback policy/);

  // Both input and output <pre> nodes start hidden, and each tool's raw toggle operates independently.
  assert.equal(t1.inputPre.hidden, true);
  assert.equal(t1.outputPre.hidden, true);
  assert.equal(t2.inputPre.hidden, true);
  assert.equal(t2.outputPre.hidden, true);

  const toggle1 = t1.item.querySelector("[data-t3-card-raw-toggle]");
  const toggle2 = t2.item.querySelector("[data-t3-card-raw-toggle]");
  assert.ok(toggle1);
  assert.ok(toggle2);
  assert.notEqual(toggle1, toggle2);

  toggle2.dispatch("click");
  assert.equal(t2.inputPre.hidden, false);
  assert.equal(t2.outputPre.hidden, false);
  assert.equal(t1.inputPre.hidden, true);
  assert.equal(t1.outputPre.hidden, true);

  toggle1.dispatch("click");
  assert.equal(t1.inputPre.hidden, false);
  assert.equal(t1.outputPre.hidden, false);

  // Case B: two expanded grouped tools inside a flat timelineRow (no per-tool wrapper div)
  // AND two expanded tools wrapped in [data-tool-row] with inner toggle + <pre>.
  const flatRoot = doc.createElement("div");
  const flatRow = doc.createElement("div");
  flatRow.setAttribute("data-timeline-row-id", "row-r4-flat");

  const flatBtn1 = doc.createElement("button");
  flatBtn1.setAttribute("aria-expanded", "true");
  flatBtn1.textContent = "momento__ask_user_question · Flat one";
  const flatBody1 = doc.createElement("div");
  const flatPre1 = doc.createElement("pre");
  flatPre1.textContent = JSON.stringify({ question_id: "moq-flat-1", title: "Flat one", status: "open" });
  flatBody1.appendChild(flatPre1);

  const flatBtn2 = doc.createElement("button");
  flatBtn2.setAttribute("aria-expanded", "true");
  flatBtn2.textContent = "momento__ask_user_question · Flat two";
  const flatBody2 = doc.createElement("div");
  const flatPre2 = doc.createElement("pre");
  flatPre2.textContent = JSON.stringify({ question_id: "moq-flat-2", title: "Flat two", status: "open" });
  flatBody2.appendChild(flatPre2);

  flatRow.appendChild(flatBtn1);
  flatRow.appendChild(flatBody1);
  flatRow.appendChild(flatBtn2);
  flatRow.appendChild(flatBody2);
  flatRoot.appendChild(flatRow);

  enhanceTranscriptContainer(flatRoot, { doc, chatKey: "hq0:thr-r4-flat" });
  const flatCards = flatRoot.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(flatCards.length, 2, "two flat expanded grouped tools must render strictly 2 cards, never 4");
  assert.equal(flatCards[0].getAttribute("data-t3-card-id"), "moq-flat-1");
  assert.equal(flatCards[1].getAttribute("data-t3-card-id"), "moq-flat-2");
});

test("mo-ehbysv R6: collapsing .ast-shell from 265px to 52px shrinks or releases clearance against baseline padding", () => {
  const doc = makeFakeDoc();
  const pane = doc.createElement("div");
  pane.setAttribute("data-t3-split-chat", "hq0:thr-r6");

  // Full-height 360x760 scroll container overlapping the bottom pill overlay.
  const scrollContainer = doc.createElement("div");
  scrollContainer.setAttribute("data-t3-scroll-container", "true");
  scrollContainer.style = { overflowY: "auto", paddingBottom: "" };
  const baseContentHeight = 1200;
  const containerBottom = 752;
  scrollContainer.clientHeight = containerBottom;
  scrollContainer.scrollTop = baseContentHeight - containerBottom;
  Object.defineProperty(scrollContainer, "scrollHeight", {
    get() {
      const pad = Number.parseFloat(scrollContainer.style.paddingBottom) || 0;
      return baseContentHeight + pad;
    },
  });
  scrollContainer.getBoundingClientRect = () => ({
    top: 0,
    bottom: containerBottom,
    left: 0,
    right: 360,
    width: 360,
    height: containerBottom,
  });

  const finalCard = buildTranscriptCardElement(doc, {
    kind: "question",
    id: "moq-r6-1",
    title: "R6 collapse shrink test",
    status: "Open",
  });
  finalCard.getBoundingClientRect = () => ({
    top: 1120 - scrollContainer.scrollTop,
    bottom: 1184 - scrollContainer.scrollTop,
    left: 12,
    right: 348,
    width: 336,
    height: 64,
  });
  scrollContainer.appendChild(finalCard);
  pane.appendChild(scrollContainer);

  let shellExpanded = true;
  let shellVisible = true;
  const pill = doc.createElement("div");
  pill.setAttribute("data-t3-native-bottom-pill", "true");
  pill.setAttribute("data-expanded", "true");
  pill.className = "t3-native-bottom-pill";
  pill.getBoundingClientRect = () => ({
    top: 702,
    bottom: 754,
    left: 6,
    right: 354,
    width: 348,
    height: 52,
  });

  const astShell = doc.createElement("div");
  astShell.className = "ast-shell";
  astShell.getBoundingClientRect = () => {
    if (!shellVisible) return { top: 754, bottom: 754, left: 6, right: 354, width: 348, height: 0 };
    return shellExpanded
      ? { top: 489, bottom: 754, left: 6, right: 354, width: 348, height: 265 }
      : { top: 702, bottom: 754, left: 6, right: 354, width: 348, height: 52 };
  };
  pill.appendChild(astShell);
  pane.appendChild(pill);

  let pillObserverCb = null;
  class FakePillMO {
    constructor(cb) { pillObserverCb = cb; }
    observe() {}
    disconnect() {}
  }

  let timerCb = null;
  const stopHighlight = highlightAndScrollCard(finalCard, {
    durationMs: 2400,
    setTimeoutImpl: (fn) => {
      timerCb = fn;
      return 88;
    },
    clearTimeoutImpl: () => {},
    requestAnimationFrameImpl: null,
    MutationObserverImpl: FakePillMO,
  });

  // 1. Expanded .ast-shell (265px, top 489): obscured = 752 - 489 = 263; + 16px margin = 279px.
  assert.equal(scrollContainer.style.paddingBottom, "279px");
  assert.equal(scrollContainer.getAttribute("data-t3-highlight-clearance"), "279");

  // 2. Collapse .ast-shell from 265px to 52px (top 702): obscured = 752 - 702 = 50; + 16px margin = 66px.
  //    Must shrink immediately from 279px down to 66px (never stay stuck at 279px).
  shellExpanded = false;
  pill.setAttribute("data-expanded", "false");
  pillObserverCb();
  assert.equal(scrollContainer.style.paddingBottom, "66px");
  assert.equal(scrollContainer.getAttribute("data-t3-highlight-clearance"), "66");

  // 3. When overlay no longer obscures container, release clearance immediately while highlight is active.
  shellVisible = false;
  pill.getBoundingClientRect = () => ({ top: 752, bottom: 804, left: 6, right: 354, width: 348, height: 52 });
  pillObserverCb();
  assert.equal(scrollContainer.style.paddingBottom, "");
  assert.equal(scrollContainer.getAttribute("data-t3-highlight-clearance"), null);

  // 4. Re-expand then test highlight cleanup restores original inline paddingBottom and removes marker.
  shellVisible = true;
  shellExpanded = true;
  pillObserverCb();
  assert.equal(scrollContainer.style.paddingBottom, "279px");
  assert.equal(scrollContainer.getAttribute("data-t3-highlight-clearance"), "279");

  timerCb();
  assert.equal(scrollContainer.style.paddingBottom, "");
  assert.equal(scrollContainer.getAttribute("data-t3-highlight-clearance"), null);
  stopHighlight();
});

test("mo-ehbysv R6: collapsing to a requirement within baseline CSS paddingBottom releases clearance", () => {
  const doc = makeFakeDoc();
  let cssBaselinePad = "80px";
  const fakeWin = {
    getComputedStyle: (node) => ({
      paddingBottom: node === scrollContainer ? (scrollContainer.style.paddingBottom || cssBaselinePad) : "0px",
    }),
  };
  doc.defaultView = fakeWin;

  const pane = doc.createElement("div");
  pane.setAttribute("data-t3-split-chat", "hq0:thr-r6-baseline");
  pane.ownerDocument = doc;

  const scrollContainer = doc.createElement("div");
  scrollContainer.setAttribute("data-t3-scroll-container", "true");
  scrollContainer.style = { overflowY: "auto", paddingBottom: "" };
  scrollContainer.ownerDocument = doc;
  scrollContainer.clientHeight = 752;
  scrollContainer.scrollTop = 448;
  scrollContainer.scrollHeight = 1200;
  scrollContainer.getBoundingClientRect = () => ({ top: 0, bottom: 752, left: 0, right: 360, width: 360, height: 752 });

  const card = buildTranscriptCardElement(doc, {
    kind: "question",
    id: "moq-r6-baseline",
    title: "Baseline padding test",
    status: "Open",
  });
  card.ownerDocument = doc;
  card.getBoundingClientRect = () => ({ top: 600, bottom: 656, left: 12, right: 348, width: 336, height: 56 });
  scrollContainer.appendChild(card);
  pane.appendChild(scrollContainer);

  let shellExpanded = true;
  const pill = doc.createElement("div");
  pill.setAttribute("data-t3-native-bottom-pill", "true");
  pill.ownerDocument = doc;
  pill.getBoundingClientRect = () => ({ top: 702, bottom: 754, left: 6, right: 354, width: 348, height: 52 });
  const astShell = doc.createElement("div");
  astShell.className = "ast-shell";
  astShell.ownerDocument = doc;
  astShell.getBoundingClientRect = () => (shellExpanded
    ? { top: 489, bottom: 754, left: 6, right: 354, width: 348, height: 265 }
    : { top: 702, bottom: 754, left: 6, right: 354, width: 348, height: 52 });
  pill.appendChild(astShell);
  pane.appendChild(pill);

  let pillObserverCb = null;
  class FakePillMO {
    constructor(cb) { pillObserverCb = cb; }
    observe() {}
    disconnect() {}
  }

  const stopHighlight = highlightAndScrollCard(card, {
    durationMs: 2400,
    setTimeoutImpl: () => 89,
    clearTimeoutImpl: () => {},
    requestAnimationFrameImpl: null,
    MutationObserverImpl: FakePillMO,
  });

  // Expanded: needed = 279 > baseline 80 -> applies 279px.
  assert.equal(scrollContainer.style.paddingBottom, "279px");
  assert.equal(scrollContainer.getAttribute("data-t3-highlight-clearance"), "279");

  // Collapsed: needed = 66 <= baseline 80 -> releases clearance and restores original "".
  shellExpanded = false;
  pillObserverCb();
  assert.equal(scrollContainer.style.paddingBottom, "");
  assert.equal(scrollContainer.getAttribute("data-t3-highlight-clearance"), null);

  stopHighlight();
  assert.equal(scrollContainer.style.paddingBottom, "");
  assert.equal(scrollContainer.getAttribute("data-t3-highlight-clearance"), null);
});

test("mo-v9mt61: ordinary assistant prose mentioning agent-resource-broker, approval, secret_request, T3 Code, mo-xxxxxx produces zero banners", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // Exact shape of the owner screenshot message.
  const assistantRow = doc.createElement("div");
  assistantRow.setAttribute("data-timeline-row-id", "row-assistant-1");
  assistantRow.setAttribute("data-message-role", "assistant");
  assistantRow.setAttribute("aria-label", "T3 Code");
  const p = doc.createElement("p");
  p.textContent = "blacksky Orchestrator dispatched both UE 5.9 Shipping releases on the new 16 CPU / 48Gi runners: Windows x64 (mo-lqxlu0) and macOS Apple Silicon (mo-knw2db). .cluster Orchestrator also dispatched mo-usyjhk to emit human-readable project, thread, lineage links, and 4 GiB -> 16 GiB labels from agent-resource-broker.";
  assistantRow.appendChild(p);
  root.appendChild(assistantRow);

  // Assistant prose mentioning approval requested, secret_request, and T3 Code.
  const assistantRow2 = doc.createElement("div");
  assistantRow2.setAttribute("data-message-role", "assistant");
  const p2 = doc.createElement("p");
  p2.textContent = "That approval requested in T3 Code uses secret_request and agent-resource-broker to track mo-abc123.";
  assistantRow2.appendChild(p2);
  root.appendChild(assistantRow2);

  // Code block inside assistant message containing prose (not a JSON approval payload).
  const codePre = doc.createElement("pre");
  codePre.textContent = "agent-resource-broker status --task mo-usyjhk # approval requested";
  assistantRow2.appendChild(codePre);

  const count = enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-prose" });
  assert.equal(count, 0);
  assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 0);

  // Direct detectTranscriptCard checks on prose strings.
  assert.equal(detectTranscriptCard(p.textContent), null);
  assert.equal(detectTranscriptCard(p2.textContent), null);
  assert.equal(detectTranscriptCard("Approval requested: T3 Code blacksky Orchestrator dispatched"), null);
});

test("mo-v9mt61: steer and peer-agent message rows produce zero inline approval/question banners", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // Steer row with collapsible toggle button mentioning agent-resource-broker.
  const steerRow = doc.createElement("div");
  steerRow.setAttribute("data-timeline-row-id", "row-steer-1");
  const steerBtn = doc.createElement("button");
  steerBtn.setAttribute("aria-expanded", "false");
  steerBtn.textContent = ".cluster Orchestrator [P0 Update — mo-usyjhk (agent-resource-broker human-readable labels)]";
  steerRow.appendChild(steerBtn);
  root.appendChild(steerRow);

  // Peer-agent message prefixed with [T3 Code: ...]
  const peerRow = doc.createElement("div");
  peerRow.setAttribute("data-steer-row", "true");
  const peerBtn = doc.createElement("button");
  peerBtn.setAttribute("aria-expanded", "false");
  peerBtn.textContent = "[T3 Code: the agent in T3 thread \"mcp:launch:abc\" sent this message] Approval requested via secret_request";
  peerRow.appendChild(peerBtn);
  root.appendChild(peerRow);

  const count = enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-steer" });
  assert.equal(count, 0);
  assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 0);

  assert.equal(
    detectTranscriptCard("[T3 Code: peer agent] approval requested for secret_request mo-usyjhk"),
    null,
  );
});

test("mo-v9mt61: legitimate Momento ask_user_question and secret_request tool rows with real IDs still render and open exact item", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  const qPre = doc.createElement("pre");
  qPre.setAttribute("data-tool-name", "momento__ask_user_question");
  qPre.textContent = JSON.stringify({
    question_id: "moq-valid1",
    title: "Choose build target",
    status: "open",
  });
  root.appendChild(qPre);

  const aPre = doc.createElement("pre");
  aPre.setAttribute("data-tool-name", "secret_request");
  aPre.textContent = JSON.stringify({
    request_id: "req_valid2",
    reason: "Rotate staging token",
    status: "open",
  });
  root.appendChild(aPre);

  const opened = [];
  const count = enhanceTranscriptContainer(root, {
    doc,
    chatKey: "hq0:thr-legit",
    onOpenItem: (p) => opened.push(p),
  });
  assert.equal(count, 2);

  const cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 2);
  assert.equal(cards[0].getAttribute("data-t3-transcript-card"), "question");
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-valid1");
  assert.equal(cards[0].getAttribute("data-t3-card-openable"), "true");
  assert.equal(cards[1].getAttribute("data-t3-transcript-card"), "approval");
  assert.equal(cards[1].getAttribute("data-t3-card-id"), "req_valid2");
  assert.equal(cards[1].getAttribute("data-t3-card-openable"), "true");

  cards[0].dispatch("click");
  cards[1].dispatch("click");
  assert.equal(opened.length, 2);
  assert.equal(opened[0].kind, "question");
  assert.equal(opened[0].id, "moq-valid1");
  assert.equal(opened[1].kind, "approval");
  assert.equal(opened[1].id, "req_valid2");
  assert.equal(opened[1].entryKey, "host:req_valid2");
});

test("mo-v9mt61: clicking an ID-less approval card does not dispatch open event", () => {
  const doc = makeFakeDoc();
  const opened = [];
  const unsub = subscribeOpenPillItem((p) => opened.push(p));
  try {
    const el = buildTranscriptCardElement(doc, {
      kind: "approval",
      id: null,
      entryKey: null,
      title: "Phantom approval",
      status: "Open",
    });
    assert.equal(el.getAttribute("data-t3-card-openable"), "false");
    el.dispatch("click");
    assert.equal(opened.length, 0);
  } finally {
    unsub();
  }
});

test("mo-v9mt61 R1 #1: hyphenated agent-resource approvals stay classified as approval and ID-less/expired rows are non-openable", () => {
  const raiseCard = detectTranscriptCard("agent-resource raise · Increase memory to 16 GiB");
  assert.ok(raiseCard);
  assert.equal(raiseCard.kind, "approval");

  const bareResourceCard = detectTranscriptCard("agent-resource: Increase memory to 16 GiB");
  assert.ok(bareResourceCard);
  assert.equal(bareResourceCard.kind, "approval");

  const underscoreCard = detectTranscriptCard("agent_resource raise: Increase memory to 16 GiB");
  assert.ok(underscoreCard);
  assert.equal(underscoreCard.kind, "approval");

  assert.equal(detectTranscriptCard("agent-resource-broker: emit human-readable labels"), null);

  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const opened = [];

  // ID-less native agent-resource approval toggle row must render as approval with openable=false.
  const idlessRow = doc.createElement("div");
  idlessRow.setAttribute("data-timeline-row-id", "row-r1-idless");
  const idlessBtn = doc.createElement("button");
  idlessBtn.setAttribute("aria-expanded", "false");
  idlessBtn.textContent = "agent-resource raise · Request 16 GiB RAM";
  idlessRow.appendChild(idlessBtn);
  root.appendChild(idlessRow);

  // Expired native approval card with real ID must render non-openable and never dispatch.
  const expiredRow = doc.createElement("div");
  expiredRow.setAttribute("data-timeline-row-id", "row-r1-expired");
  const expiredPre = doc.createElement("pre");
  expiredPre.setAttribute("data-tool-name", "agent-resource raise");
  expiredPre.textContent = JSON.stringify({
    request_id: "req_expired_r1",
    reason: "Old memory raise",
    status: "expired",
  });
  expiredRow.appendChild(expiredPre);
  root.appendChild(expiredRow);

  const count = enhanceTranscriptContainer(root, {
    doc,
    chatKey: "hq0:thr-r1-resource",
    onOpenItem: (p) => opened.push(p),
  });
  assert.equal(count, 2);

  const cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 2);

  assert.equal(cards[0].getAttribute("data-t3-transcript-card"), "approval");
  assert.equal(cards[0].getAttribute("data-t3-card-openable"), "false");
  cards[0].dispatch("click");

  assert.equal(cards[1].getAttribute("data-t3-transcript-card"), "approval");
  assert.equal(cards[1].getAttribute("data-t3-card-id"), "req_expired_r1");
  assert.equal(cards[1].getAttribute("data-t3-card-status"), "Expired");
  assert.equal(cards[1].getAttribute("data-t3-card-openable"), "false");
  cards[1].dispatch("click");

  assert.equal(opened.length, 0);

  // Transitioning a live open approval card to Expired must disable openability.
  const liveExpiredEl = buildTranscriptCardElement(doc, {
    kind: "approval",
    id: "req_live_then_exp",
    entryKey: "host:req_live_then_exp",
    title: "Live approval",
    status: "Open",
  }, { onOpenItem: (p) => opened.push(p) });
  assert.equal(liveExpiredEl.getAttribute("data-t3-card-openable"), "true");
  updateTranscriptCardStatus(liveExpiredEl, "Expired");
  assert.equal(liveExpiredEl.getAttribute("data-t3-card-openable"), "false");
  liveExpiredEl.dispatch("click");
  assert.equal(opened.length, 0);
});

test("mo-v9mt61 R1 #3: routine system events build.finished and issue.updated never create question cards", () => {
  assert.equal(detectTranscriptCard("Build succeeded for release 2.4", { eventType: "build.finished" }), null);
  assert.equal(detectTranscriptCard("Issue status moved to done", { eventType: "issue.updated" }), null);
  assert.equal(detectTranscriptCard("Worker heartbeat ok", { eventType: "worker.heartbeat" }), null);

  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  const buildRow = doc.createElement("div");
  buildRow.setAttribute("data-t3-system-event", "build.finished");
  buildRow.textContent = "build.finished: green CI";
  root.appendChild(buildRow);

  const issueRow = doc.createElement("div");
  issueRow.setAttribute("data-t3-system-event", "issue.updated");
  issueRow.textContent = "issue.updated: assigned to owner";
  root.appendChild(issueRow);

  const count = enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-r1-sys" });
  assert.equal(count, 0);
  assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 0);
});

test("mo-v9mt61 R3: structured JSON secret_request tool_name classifies as approval with or without ID", () => {
  const expiredWithMoqId = detectTranscriptCard(JSON.stringify({
    tool_name: "secret_request",
    request_id: "moq-json-approval",
    status: "expired",
  }));
  assert.ok(expiredWithMoqId);
  assert.equal(expiredWithMoqId.kind, "approval");
  assert.equal(expiredWithMoqId.id, "moq-json-approval");
  assert.equal(expiredWithMoqId.entryKey, "momento:moq-json-approval");
  assert.equal(expiredWithMoqId.status, "Expired");

  const idlessSecretRequest = detectTranscriptCard(JSON.stringify({
    tool_name: "secret_request",
    reason: "Rotate staging API key",
    status: "open",
  }));
  assert.ok(idlessSecretRequest);
  assert.equal(idlessSecretRequest.kind, "approval");
  assert.equal(idlessSecretRequest.id, null);
  assert.equal(idlessSecretRequest.entryKey, null);
  assert.equal(idlessSecretRequest.status, "Open");

  // Non-approval JSON tool names stay unaffected.
  assert.equal(detectTranscriptCard(JSON.stringify({
    tool_name: "shell_exec",
    reason: "Run ls",
    status: "open",
  })), null);

  const nonApprovalWithId = detectTranscriptCard(JSON.stringify({
    tool_name: "shell_exec",
    request_id: "moq-non-approval",
    status: "expired",
  }));
  assert.ok(nonApprovalWithId);
  assert.equal(nonApprovalWithId.kind, "question");

  const questionJsonWithDecision = detectTranscriptCard(JSON.stringify({
    tool_name: "momento__ask_user_question",
    question_id: "moq-q-dec",
    decision: "expired",
  }));
  assert.ok(questionJsonWithDecision);
  assert.equal(questionJsonWithDecision.kind, "question");

  // DOM card for expired moq-prefixed JSON secret_request must be non-openable approval.
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const opened = [];
  const row1 = doc.createElement("div");
  row1.setAttribute("data-timeline-row-id", "row-r3-expired");
  const pre = doc.createElement("pre");
  pre.textContent = JSON.stringify({
    tool_name: "secret_request",
    request_id: "moq-json-approval",
    status: "expired",
  });
  row1.appendChild(pre);
  root.appendChild(row1);

  const row2 = doc.createElement("div");
  row2.setAttribute("data-timeline-row-id", "row-r3-idless");
  const idlessPre = doc.createElement("pre");
  idlessPre.textContent = JSON.stringify({
    tool_name: "secret_request",
    reason: "Rotate staging API key",
    status: "open",
  });
  row2.appendChild(idlessPre);
  root.appendChild(row2);

  const count = enhanceTranscriptContainer(root, {
    doc,
    chatKey: "hq0:thr-r3-json",
    onOpenItem: (p) => opened.push(p),
  });
  assert.equal(count, 2);

  const cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 2);
  assert.equal(cards[0].getAttribute("data-t3-transcript-card"), "approval");
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-json-approval");
  assert.equal(cards[0].getAttribute("data-t3-card-status"), "Expired");
  assert.equal(cards[0].getAttribute("data-t3-card-openable"), "false");
  cards[0].dispatch("click");

  assert.equal(cards[1].getAttribute("data-t3-transcript-card"), "approval");
  assert.equal(cards[1].getAttribute("data-t3-card-openable"), "false");
  cards[1].dispatch("click");

  assert.equal(opened.length, 0);
});

test("mo-v9mt61 R4: collapsed secret_request timeline work rows preserve tool metadata and classify as approval, never question", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const opened = [];

  // 1. Collapsed button inside [data-tool-row][data-tool-name="secret_request"] wrapper
  //    whose own button text has no `secret_request` prefix.
  const row1 = doc.createElement("div");
  row1.setAttribute("data-timeline-row-id", "row-r4-wrapper");
  const wrap1 = doc.createElement("div");
  wrap1.setAttribute("data-tool-row", "true");
  wrap1.setAttribute("data-tool-name", "secret_request");
  const btn1 = doc.createElement("button");
  btn1.setAttribute("aria-expanded", "false");
  btn1.textContent = "Rotate staging API key";
  wrap1.appendChild(btn1);
  row1.appendChild(wrap1);
  root.appendChild(row1);

  // 2. Collapsed button with React Fiber toolCall.name = "secret_request" and moq-prefixed ID
  //    (plus status = "expired" -> non-openable approval, never opens Questions list).
  const row2 = doc.createElement("div");
  row2.setAttribute("data-timeline-row-id", "row-r4-fiber-expired");
  const btn2 = doc.createElement("button");
  btn2.setAttribute("aria-expanded", "false");
  btn2.textContent = "Rotate production token";
  btn2.__reactFiber$test = {
    memoizedProps: {
      toolCall: {
        name: "secret_request",
        output: JSON.stringify({ request_id: "moq-fiber-appr-exp", status: "expired" }),
      },
    },
    return: null,
  };
  row2.appendChild(btn2);
  root.appendChild(row2);

  // 3. Collapsed button whose own fiber only has output JSON with moq- ID,
  //    while the parent fiber frame holds tool_name = "secret_request".
  const row3 = doc.createElement("div");
  row3.setAttribute("data-timeline-row-id", "row-r4-fiber-parent-tool");
  const btn3 = doc.createElement("button");
  btn3.setAttribute("aria-expanded", "false");
  btn3.textContent = "Grant deploy secret";
  btn3.__reactFiber$test = {
    memoizedProps: {
      output: JSON.stringify({ request_id: "moq-fiber-appr-open", status: "open" }),
    },
    return: {
      memoizedProps: {
        tool_name: "secret_request",
      },
      return: null,
    },
  };
  row3.appendChild(btn3);
  root.appendChild(row3);

  const count = enhanceTranscriptContainer(root, {
    doc,
    chatKey: "hq0:thr-r4-collapsed",
    onOpenItem: (payload) => opened.push(payload),
  });
  assert.equal(count, 3);

  const card1 = row1.querySelector("[data-t3-transcript-card]");
  assert.ok(card1);
  assert.equal(card1.getAttribute("data-t3-transcript-card"), "approval");
  assert.equal(card1.getAttribute("data-t3-card-openable"), "false");
  card1.dispatch("click");

  const card2 = row2.querySelector("[data-t3-transcript-card]");
  assert.ok(card2);
  assert.equal(card2.getAttribute("data-t3-transcript-card"), "approval");
  assert.equal(card2.getAttribute("data-t3-card-id"), "moq-fiber-appr-exp");
  assert.equal(card2.getAttribute("data-t3-card-status"), "Expired");
  assert.equal(card2.getAttribute("data-t3-card-openable"), "false");
  card2.dispatch("click");

  const card3 = row3.querySelector("[data-t3-transcript-card]");
  assert.ok(card3);
  assert.equal(card3.getAttribute("data-t3-transcript-card"), "approval");
  assert.equal(card3.getAttribute("data-t3-card-id"), "moq-fiber-appr-open");
  assert.equal(card3.getAttribute("data-t3-card-entry-key"), "momento:moq-fiber-appr-open");
  assert.equal(card3.getAttribute("data-t3-card-openable"), "true");
  card3.dispatch("click");

  // Only the genuinely open, ID-backed approval emits an open event — strictly kind="approval",
  // never kind="question" / Questions list.
  assert.equal(opened.length, 1);
  assert.equal(opened[0].kind, "approval");
  assert.equal(opened[0].id, "moq-fiber-appr-open");
  assert.equal(opened[0].entryKey, "momento:moq-fiber-appr-open");
});

test("mo-v9mt61 R5: list_tools/tool_search describing secret_request never create phantom approval banners", () => {
  // 1. Direct detectTranscriptCard with discovery tool names.
  assert.equal(
    detectTranscriptCard('{"tool_name":"secret_request","description":"Request a secret"}', { toolName: "list_tools" }),
    null,
  );
  assert.equal(
    detectTranscriptCard('{"tool_name":"secret_request","description":"Request a secret"}', { toolName: "tool_search" }),
    null,
  );
  assert.equal(
    detectTranscriptCard(JSON.stringify({
      tool_name: "tool_search",
      result: { name: "secret_request", description: "Ask the user for a secret", inputSchema: { type: "object" } },
    })),
    null,
  );
  assert.equal(
    detectTranscriptCard(JSON.stringify({
      tool: "ais-mcp__list_tools",
      tools: [{ name: "secret_request", description: "Ask the user for a secret" }],
    })),
    null,
  );

  // 2. DOM enhancement: collapsed buttons with discovery tool fibers or schema descriptors,
  //    plus a <pre> block containing a tool_search JSON result mentioning secret_request.
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  const row1 = doc.createElement("div");
  row1.setAttribute("data-timeline-row-id", "row-r5-tool-search");
  const btn1 = doc.createElement("button");
  btn1.setAttribute("aria-expanded", "false");
  btn1.textContent = "Search tools: secret_request";
  btn1.__reactFiber$test = {
    memoizedProps: {
      toolCall: {
        name: "tool_search",
        result: {
          tool_name: "secret_request",
          description: "Request a secret from Cloudwarden",
          inputSchema: { type: "object", properties: {} },
        },
      },
    },
    return: null,
  };
  row1.appendChild(btn1);
  root.appendChild(row1);

  const row2 = doc.createElement("div");
  row2.setAttribute("data-timeline-row-id", "row-r5-list-tools");
  const btn2 = doc.createElement("button");
  btn2.setAttribute("aria-expanded", "false");
  btn2.textContent = "List tools";
  btn2.__reactFiber$test = {
    memoizedProps: {
      toolName: "list_tools",
      output: JSON.stringify({
        tools: [{ name: "secret_request", description: "Request a secret" }],
      }),
    },
    return: null,
  };
  row2.appendChild(btn2);
  root.appendChild(row2);

  const row3 = doc.createElement("div");
  row3.setAttribute("data-timeline-row-id", "row-r5-schema-descriptor");
  const btn3 = doc.createElement("button");
  btn3.setAttribute("aria-expanded", "false");
  btn3.textContent = "secret_request schema";
  btn3.__reactFiber$test = {
    memoizedProps: {
      result: {
        name: "secret_request",
        description: "Ask the user for a secret value",
        inputSchema: { type: "object" },
      },
    },
    return: null,
  };
  row3.appendChild(btn3);
  root.appendChild(row3);

  const row4 = doc.createElement("div");
  row4.setAttribute("data-timeline-row-id", "row-r5-pre-tool-search");
  const pre4 = doc.createElement("pre");
  pre4.textContent = JSON.stringify({
    tool_name: "tool_search",
    results: [{ name: "secret_request", description: "Ask the user for a secret" }],
  });
  row4.appendChild(pre4);
  root.appendChild(row4);

  const row5 = doc.createElement("div");
  row5.setAttribute("data-timeline-row-id", "row-r5-wrapper-list-tools");
  const wrap5 = doc.createElement("div");
  wrap5.setAttribute("data-tool-row", "true");
  wrap5.setAttribute("data-tool-name", "list_tools");
  const btn5 = doc.createElement("button");
  btn5.setAttribute("aria-expanded", "false");
  btn5.textContent = "secret_request description";
  wrap5.appendChild(btn5);
  row5.appendChild(wrap5);
  root.appendChild(row5);

  const count = enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-r5-discovery" });
  assert.equal(count, 0);
  assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 0);
});

test("mo-v9mt61 R5: request_approval · Deploy build classifies as approval and never opens Questions", () => {
  const detected = detectTranscriptCard("request_approval · Deploy build");
  assert.ok(detected);
  assert.equal(detected.kind, "approval");

  const detectedJson = detectTranscriptCard(JSON.stringify({
    tool_name: "request_approval",
    title: "Deploy build",
    status: "open",
  }));
  assert.ok(detectedJson);
  assert.equal(detectedJson.kind, "approval");

  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const opened = [];
  const row = doc.createElement("div");
  row.setAttribute("data-timeline-row-id", "row-r5-req-approval");
  const btn = doc.createElement("button");
  btn.setAttribute("aria-expanded", "false");
  btn.textContent = "request_approval · Deploy build";
  row.appendChild(btn);
  root.appendChild(row);

  const count = enhanceTranscriptContainer(root, {
    doc,
    chatKey: "hq0:thr-r5-req-approval",
    onOpenItem: (payload) => opened.push(payload),
  });
  assert.equal(count, 1);

  const card = row.querySelector("[data-t3-transcript-card]");
  assert.ok(card);
  assert.equal(card.getAttribute("data-t3-transcript-card"), "approval");
  assert.equal(card.getAttribute("data-t3-card-openable"), "false");
  card.dispatch("click");
  assert.equal(opened.length, 0);
});

test("mo-v9mt61 R5: routine build events and generic JSON with request_id job-123 never create false question cards", () => {
  assert.equal(
    detectTranscriptCard("build.finished request_id: job-123"),
    null,
  );
  assert.equal(
    detectTranscriptCard(JSON.stringify({
      event: "build.finished",
      request_id: "job-123",
      status: "completed",
    })),
    null,
  );
  assert.equal(
    detectTranscriptCard(JSON.stringify({
      request_id: "job-123",
      title: "Run CI pipeline",
      state: "pending",
    })),
    null,
  );

  // Genuine Momento IDs (moq-* / moa-*) still pass as before.
  const realQuestion = detectTranscriptCard(JSON.stringify({
    request_id: "moq-real-q1",
    question: "Deploy now?",
    status: "open",
  }));
  assert.ok(realQuestion);
  assert.equal(realQuestion.kind, "question");
  assert.equal(realQuestion.id, "moq-real-q1");

  const realApproval = detectTranscriptCard(JSON.stringify({
    request_id: "moa-real-a1",
    title: "Approve production deploy",
    status: "open",
  }));
  assert.ok(realApproval);
  assert.equal(realApproval.kind, "approval");
  assert.equal(realApproval.id, "moa-real-a1");

  // DOM check: neither <pre> JSON nor fiber metadata with generic request_id: "job-123" creates a card.
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  const row1 = doc.createElement("div");
  row1.setAttribute("data-timeline-row-id", "row-r5-build-json");
  const pre1 = doc.createElement("pre");
  pre1.textContent = JSON.stringify({
    event: "build.finished",
    request_id: "job-123",
    status: "completed",
  });
  row1.appendChild(pre1);
  root.appendChild(row1);

  const row2 = doc.createElement("div");
  row2.setAttribute("data-timeline-row-id", "row-r5-build-fiber");
  const btn2 = doc.createElement("button");
  btn2.setAttribute("aria-expanded", "false");
  btn2.textContent = "Build job finished";
  btn2.__reactFiber$test = {
    memoizedProps: {
      result: { request_id: "job-123", status: "completed" },
    },
    return: null,
  };
  row2.appendChild(btn2);
  root.appendChild(row2);

  const count = enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-r5-job-id" });
  assert.equal(count, 0);
  assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 0);
});

test("mo-v9mt61 R6 #1: nested tool metadata in list_files and list_events results never creates phantom cards", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // 1. list_files result containing nested object mentioning secret_request
  const row1 = doc.createElement("div");
  row1.setAttribute("data-timeline-row-id", "row-r6-list-files-secret");
  const btn1 = doc.createElement("button");
  btn1.setAttribute("aria-expanded", "false");
  btn1.textContent = "list_files · src/";
  btn1.__reactFiber$test = {
    memoizedProps: {
      toolCall: {
        name: "list_files",
        result: {
          files: [{ path: "src/secret_request.mjs", tool_name: "secret_request", kind: "approval" }],
        },
      },
    },
    return: null,
  };
  row1.appendChild(btn1);
  root.appendChild(row1);

  // 2. list_events result containing nested event referencing ask_user_question and request_approval
  const row2 = doc.createElement("div");
  row2.setAttribute("data-timeline-row-id", "row-r6-list-events");
  const btn2 = doc.createElement("button");
  btn2.setAttribute("aria-expanded", "false");
  btn2.textContent = "list_events";
  btn2.__reactFiber$test = {
    memoizedProps: {
      toolName: "list_events",
      events: [{ tool_name: "ask_user_question", question_id: "moq-nested-evt", status: "open" }],
      items: [{ tool_name: "request_approval", approval_id: "moa-nested-evt", status: "open" }],
    },
    return: null,
  };
  row2.appendChild(btn2);
  root.appendChild(row2);

  // 3. list_files with single-element result object (not even an array) containing tool_name: secret_request
  const row3 = doc.createElement("div");
  row3.setAttribute("data-timeline-row-id", "row-r6-list-files-obj");
  const btn3 = doc.createElement("button");
  btn3.setAttribute("aria-expanded", "false");
  btn3.textContent = "list_files";
  btn3.__reactFiber$test = {
    memoizedProps: {
      tool_name: "list_files",
      output: { tool_name: "secret_request", description: "Request a secret" },
    },
    return: null,
  };
  row3.appendChild(btn3);
  root.appendChild(row3);

  // 4. <pre> JSON from list_events with nested items mentioning request_approval / ask_user_question
  const row4 = doc.createElement("div");
  row4.setAttribute("data-timeline-row-id", "row-r6-pre-list-events");
  const pre4 = doc.createElement("pre");
  pre4.textContent = JSON.stringify({
    tool_name: "list_events",
    events: [{ tool_name: "request_approval", approval_id: "moa-pre-evt" }],
  });
  row4.appendChild(pre4);
  root.appendChild(row4);

  // 5. Genuine open secret_request and ask_user_question rows in the same container still work.
  const row5 = doc.createElement("div");
  row5.setAttribute("data-timeline-row-id", "row-r6-real-q");
  const btn5 = doc.createElement("button");
  btn5.setAttribute("aria-expanded", "false");
  btn5.textContent = "momento__ask_user_question · Ship release?";
  btn5.__reactFiber$test = {
    memoizedProps: {
      toolCall: {
        name: "momento__ask_user_question",
        output: JSON.stringify({ question_id: "moq-r6-real", status: "open" }),
      },
    },
    return: null,
  };
  row5.appendChild(btn5);
  root.appendChild(row5);

  const count = enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-r6-nested" });
  assert.equal(count, 1);
  const cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 1);
  assert.equal(cards[0].getAttribute("data-t3-transcript-card"), "question");
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-r6-real");
});

test("mo-v9mt61 R6 #2: collapsed shell_exec rows with request_id job-123 never create false question cards", () => {
  assert.equal(
    detectTranscriptCard("request_id: job-123", { toolName: "shell_exec", explicitId: "job-123" }),
    null,
  );
  assert.equal(
    detectTranscriptCard(JSON.stringify({ tool_name: "shell_exec", request_id: "job-123", status: "completed" })),
    null,
  );

  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // 1. Collapsed shell_exec button with request_id: "job-123" in React Fiber
  const row1 = doc.createElement("div");
  row1.setAttribute("data-timeline-row-id", "row-r6-shell-fiber");
  const btn1 = doc.createElement("button");
  btn1.setAttribute("aria-expanded", "false");
  btn1.textContent = "shell_exec · run build";
  btn1.__reactFiber$test = {
    memoizedProps: {
      toolCall: {
        name: "shell_exec",
        output: JSON.stringify({ request_id: "job-123", status: "completed" }),
      },
    },
    return: null,
  };
  row1.appendChild(btn1);
  root.appendChild(row1);

  // 2. Collapsed shell_exec with data-request-id="job-123" and data-tool-name="shell_exec"
  const row2 = doc.createElement("div");
  row2.setAttribute("data-timeline-row-id", "row-r6-shell-attr");
  const btn2 = doc.createElement("button");
  btn2.setAttribute("aria-expanded", "false");
  btn2.setAttribute("data-tool-name", "shell_exec");
  btn2.setAttribute("data-request-id", "job-123");
  btn2.textContent = "shell_exec · finished";
  row2.appendChild(btn2);
  root.appendChild(row2);

  // 3. Collapsed row with NO tool name and data-request-id="job-123"
  const row3 = doc.createElement("div");
  row3.setAttribute("data-timeline-row-id", "row-r6-generic-attr");
  const btn3 = doc.createElement("button");
  btn3.setAttribute("aria-expanded", "false");
  btn3.setAttribute("data-request-id", "job-123");
  btn3.textContent = "Request completed";
  row3.appendChild(btn3);
  root.appendChild(row3);

  const count = enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-r6-shell" });
  assert.equal(count, 0);
  assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 0);
});

test("mo-v9mt61 R6 #3: answered/resolved/closed/expired question cards are non-openable and never emit open events", () => {
  const doc = makeFakeDoc();
  const opened = [];

  for (const terminalStatus of ["Answered", "Closed", "Expired", "Approved", "Declined"]) {
    const el = buildTranscriptCardElement(doc, {
      kind: "question",
      id: `moq-term-${terminalStatus.toLowerCase()}`,
      title: `Question ${terminalStatus}`,
      status: terminalStatus,
    }, { onOpenItem: (p) => opened.push(p) });
    assert.equal(el.getAttribute("data-t3-card-openable"), "false", `${terminalStatus} question must be non-openable`);
    el.dispatch("click");
  }
  assert.equal(opened.length, 0);

  // Transitioning an initially open question card to Answered marks it non-openable and suppresses click.
  const liveQ = buildTranscriptCardElement(doc, {
    kind: "question",
    id: "moq-live-to-answered",
    title: "Live question",
    status: "Open",
  }, { onOpenItem: (p) => opened.push(p) });
  assert.equal(liveQ.getAttribute("data-t3-card-openable"), "true");
  updateTranscriptCardStatus(liveQ, "Answered");
  assert.equal(liveQ.getAttribute("data-t3-card-openable"), "false");
  liveQ.dispatch("click");
  assert.equal(opened.length, 0);

  // Genuine open question card still opens cleanly.
  const openQ = buildTranscriptCardElement(doc, {
    kind: "question",
    id: "moq-still-open",
    title: "Still open",
    status: "Open",
  }, { onOpenItem: (p) => opened.push(p) });
  assert.equal(openQ.getAttribute("data-t3-card-openable"), "true");
  openQ.dispatch("click");
  assert.equal(opened.length, 1);
  assert.equal(opened[0].kind, "question");
  assert.equal(opened[0].id, "moq-still-open");
});

test("mo-v9mt61 R7 #1 & #2: genuine structured tool results preserve IDs and terminal request status beats outer tool lifecycle status", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // 1. Genuine ask_user_question with structured object result + outer lifecycle status="completed"
  const qRow = doc.createElement("div");
  qRow.setAttribute("data-timeline-row-id", "row-r7-q-open");
  const qBtn = doc.createElement("button");
  qBtn.setAttribute("aria-expanded", "false");
  qBtn.textContent = "momento__ask_user_question · Choose deployment plan";
  qBtn.__reactProps$test = {
    item: {
      toolName: "momento__ask_user_question",
      status: "completed",
      result: { question_id: "moq-plans02", status: "open" },
    },
  };
  qRow.appendChild(qBtn);
  root.appendChild(qRow);

  // 2. Genuine secret_request with structured object output + outer status="completed"
  const sRow = doc.createElement("div");
  sRow.setAttribute("data-timeline-row-id", "row-r7-secret-open");
  const sBtn = doc.createElement("button");
  sBtn.setAttribute("aria-expanded", "false");
  sBtn.textContent = "secret_request · AWS_TOKEN";
  sBtn.__reactProps$test = {
    toolCall: {
      name: "secret_request",
      status: "completed",
      output: { approval_id: "apr-sec01", status: "open" },
    },
  };
  sRow.appendChild(sBtn);
  root.appendChild(sRow);

  // 3. Genuine request_approval with MCP content-block array result + outer status="completed" and inner status="expired"
  const aRow = doc.createElement("div");
  aRow.setAttribute("data-timeline-row-id", "row-r7-approval-expired");
  const aBtn = doc.createElement("button");
  aBtn.setAttribute("aria-expanded", "false");
  aBtn.textContent = "request_approval · Production deploy";
  aBtn.__reactProps$test = {
    toolCall: {
      name: "momento__request_approval",
      status: "completed",
      result: {
        content: [{ type: "text", text: JSON.stringify({ approval_id: "apr-exp09", status: "expired" }) }],
      },
    },
  };
  aRow.appendChild(aBtn);
  root.appendChild(aRow);

  // 4. Answered question with outer lifecycle status="completed" and serialised inner status="answered"
  const ansRow = doc.createElement("div");
  ansRow.setAttribute("data-timeline-row-id", "row-r7-q-answered");
  const ansBtn = doc.createElement("button");
  ansBtn.setAttribute("aria-expanded", "false");
  ansBtn.textContent = "momento__ask_user_question · Pick region";
  ansBtn.__reactProps$test = {
    item: {
      toolName: "momento__ask_user_question",
      status: "completed",
      output: JSON.stringify({ question_id: "moq-closed10", status: "answered" }),
    },
  };
  ansRow.appendChild(ansBtn);
  root.appendChild(ansRow);

  const count = enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-r7" });
  assert.equal(count, 4);

  const qCard = qRow.querySelector("[data-t3-transcript-card]");
  assert.ok(qCard, "expected question card");
  assert.equal(qCard.getAttribute("data-t3-transcript-card"), "question");
  assert.equal(qCard.getAttribute("data-t3-card-id"), "moq-plans02");
  assert.equal(qCard.getAttribute("data-t3-card-status"), "Open");
  assert.equal(qCard.getAttribute("data-t3-card-openable"), "true");

  const sCard = sRow.querySelector("[data-t3-transcript-card]");
  assert.ok(sCard, "expected secret_request approval card");
  assert.equal(sCard.getAttribute("data-t3-transcript-card"), "approval");
  assert.equal(sCard.getAttribute("data-t3-card-id"), "apr-sec01");
  assert.equal(sCard.getAttribute("data-t3-card-status"), "Open");
  assert.equal(sCard.getAttribute("data-t3-card-openable"), "true");

  const aCard = aRow.querySelector("[data-t3-transcript-card]");
  assert.ok(aCard, "expected expired approval card");
  assert.equal(aCard.getAttribute("data-t3-transcript-card"), "approval");
  assert.equal(aCard.getAttribute("data-t3-card-id"), "apr-exp09");
  assert.equal(aCard.getAttribute("data-t3-card-status"), "Expired");
  assert.equal(aCard.getAttribute("data-t3-card-openable"), "false");

  const ansCard = ansRow.querySelector("[data-t3-transcript-card]");
  assert.ok(ansCard, "expected answered question card");
  assert.equal(ansCard.getAttribute("data-t3-transcript-card"), "question");
  assert.equal(ansCard.getAttribute("data-t3-card-id"), "moq-closed10");
  assert.equal(ansCard.getAttribute("data-t3-card-status"), "Answered");
  assert.equal(ansCard.getAttribute("data-t3-card-openable"), "false");
});

test("mo-v9mt61 R8: result ID beats earlier input ID, 5-block MCP results preserve ID/status, and pending wrappers never mask nested answered/expired status", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // 1. Earlier ID in input/args must NOT beat the live request ID returned in result/output
  const r1 = doc.createElement("div");
  r1.setAttribute("data-timeline-row-id", "row-r8-input-vs-result");
  const b1 = doc.createElement("button");
  b1.setAttribute("aria-expanded", "false");
  b1.textContent = "momento__request_approval · Deploy release";
  b1.__reactProps$test = {
    toolCall: {
      name: "momento__request_approval",
      status: "completed",
      input: { parent_request_id: "apr-old001", note: "retrying apr-old001" },
      output: JSON.stringify({ approval_id: "apr-live999", status: "open" }),
    },
  };
  r1.appendChild(b1);
  root.appendChild(r1);

  // 2. Five-block MCP content array preserves answered question ID and terminal status
  const r2 = doc.createElement("div");
  r2.setAttribute("data-timeline-row-id", "row-r8-five-block");
  const b2 = doc.createElement("button");
  b2.setAttribute("aria-expanded", "false");
  b2.textContent = "momento__ask_user_question · Pick colour";
  b2.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      status: "completed",
      result: {
        content: [
          { type: "text", text: "Block 1" },
          { type: "text", text: "Block 2" },
          { type: "text", text: "Block 3" },
          { type: "text", text: "Block 4" },
          { type: "text", text: JSON.stringify({ question_id: "moq-five05", status: "answered" }) },
        ],
      },
    },
  };
  r2.appendChild(b2);
  root.appendChild(r2);

  // 3. Serialised pending wrapper around nested answered/expired status resolves to terminal status
  const r3 = doc.createElement("div");
  r3.setAttribute("data-timeline-row-id", "row-r8-pending-answered");
  const b3 = doc.createElement("button");
  b3.setAttribute("aria-expanded", "false");
  b3.textContent = "momento__ask_user_question · Confirm region";
  b3.__reactProps$test = {
    item: {
      toolName: "momento__ask_user_question",
      output: JSON.stringify({
        status: "pending",
        result: { question_id: "moq-wrap01", status: "answered" },
      }),
    },
  };
  r3.appendChild(b3);
  root.appendChild(r3);

  const r4 = doc.createElement("div");
  r4.setAttribute("data-timeline-row-id", "row-r8-pending-expired");
  const b4 = doc.createElement("button");
  b4.setAttribute("aria-expanded", "false");
  b4.textContent = "secret_request · PROD_KEY";
  b4.__reactProps$test = {
    item: {
      toolName: "secret_request",
      output: JSON.stringify({
        status: "pending",
        approval: { approval_id: "apr-wrap02", status: "expired" },
      }),
    },
  };
  r4.appendChild(b4);
  root.appendChild(r4);

  const count = enhanceTranscriptContainer(root, { doc, chatKey: "hq0:thr-r8" });
  assert.equal(count, 4);

  const c1 = r1.querySelector("[data-t3-transcript-card]");
  assert.equal(c1.getAttribute("data-t3-card-id"), "apr-live999");
  assert.equal(c1.getAttribute("data-t3-card-openable"), "true");

  const c2 = r2.querySelector("[data-t3-transcript-card]");
  assert.equal(c2.getAttribute("data-t3-card-id"), "moq-five05");
  assert.equal(c2.getAttribute("data-t3-card-status"), "Answered");
  assert.equal(c2.getAttribute("data-t3-card-openable"), "false");

  const c3 = r3.querySelector("[data-t3-transcript-card]");
  assert.equal(c3.getAttribute("data-t3-card-id"), "moq-wrap01");
  assert.equal(c3.getAttribute("data-t3-card-status"), "Answered");
  assert.equal(c3.getAttribute("data-t3-card-openable"), "false");

  const c4 = r4.querySelector("[data-t3-transcript-card]");
  assert.equal(c4.getAttribute("data-t3-card-id"), "apr-wrap02");
  assert.equal(c4.getAttribute("data-t3-card-status"), "Expired");
  assert.equal(c4.getAttribute("data-t3-card-openable"), "false");
});

test("mo-v9mt61 R9: ID-less questions, deferred missing approvals, terminal Approved/Declined approvals, and prose status guard", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const opened = [];

  // 1. ID-less question card must not be openable, must not dispatch null target, and becomes Closed once loaded
  const r1 = doc.createElement("div");
  r1.setAttribute("data-timeline-row-id", "row-r9-idless-q");
  const b1 = doc.createElement("button");
  b1.setAttribute("aria-expanded", "false");
  b1.textContent = "momento__ask_user_question · Unmatched prompt";
  r1.appendChild(b1);
  root.appendChild(r1);

  // 2. Missing approval transitions to Expired and non-openable after deferred questionsLoaded: true
  const r2 = doc.createElement("div");
  r2.setAttribute("data-timeline-row-id", "row-r9-missing-apr");
  const b2 = doc.createElement("button");
  b2.setAttribute("aria-expanded", "false");
  b2.textContent = "request_approval · Deploy release";
  b2.__reactProps$test = {
    item: {
      toolName: "request_approval",
      output: JSON.stringify({ approval_id: "apr-missing-99", status: "open" }),
    },
  };
  r2.appendChild(b2);
  root.appendChild(r2);

  // 3. Approved and Declined approvals are non-openable and never dispatch click events
  const r3 = doc.createElement("div");
  r3.setAttribute("data-timeline-row-id", "row-r9-approved");
  const b3 = doc.createElement("button");
  b3.setAttribute("aria-expanded", "false");
  b3.textContent = "request_approval · Approved deploy";
  b3.__reactProps$test = {
    item: {
      toolName: "request_approval",
      output: JSON.stringify({ approval_id: "apr-ok-1", status: "approved" }),
    },
  };
  r3.appendChild(b3);
  root.appendChild(r3);

  const r4 = doc.createElement("div");
  r4.setAttribute("data-timeline-row-id", "row-r9-declined");
  const b4 = doc.createElement("button");
  b4.setAttribute("aria-expanded", "false");
  b4.textContent = "request_approval · Declined deploy";
  b4.__reactProps$test = {
    item: {
      toolName: "request_approval",
      output: JSON.stringify({ approval_id: "apr-no-2", status: "declined" }),
    },
  };
  r4.appendChild(b4);
  root.appendChild(r4);

  // 4. Prose "Previous status: answered" in title or reason must not parse as terminal status
  const proseQ = detectTranscriptCard(
    'momento__ask_user_question {"question_id":"moq-prose1","title":"Previous status: answered — confirm retry","status":"open"}',
  );
  assert.ok(proseQ);
  assert.equal(proseQ.status, "Open");
  const prosePlain = detectTranscriptCard(
    "momento__ask_user_question\nquestion_id: moq-prose2\nreason: Previous status: answered during earlier run",
  );
  assert.ok(prosePlain);
  assert.equal(prosePlain.status, "Open");

  const count = enhanceTranscriptContainer(root, {
    doc,
    chatKey: "hq0:thr-r9",
    onOpenItem: (item) => opened.push(item),
    liveState: {
      regularQuestions: [],
      momentoApprovals: [],
      hostApprovals: [],
      questionsLoaded: true,
      hasLoadError: false,
    },
  });
  assert.equal(count, 4);

  const c1 = r1.querySelector("[data-t3-transcript-card]");
  assert.equal(c1.getAttribute("data-t3-card-status"), "Closed");
  assert.equal(c1.getAttribute("data-t3-card-openable"), "false");
  c1.dispatch("click");

  const c2 = r2.querySelector("[data-t3-transcript-card]");
  assert.equal(c2.getAttribute("data-t3-card-status"), "Expired");
  assert.equal(c2.getAttribute("data-t3-card-openable"), "false");
  c2.dispatch("click");

  const c3 = r3.querySelector("[data-t3-transcript-card]");
  assert.equal(c3.getAttribute("data-t3-card-status"), "Approved");
  assert.equal(c3.getAttribute("data-t3-card-openable"), "false");
  c3.dispatch("click");

  const c4 = r4.querySelector("[data-t3-transcript-card]");
  assert.equal(c4.getAttribute("data-t3-card-status"), "Declined");
  assert.equal(c4.getAttribute("data-t3-card-openable"), "false");
  c4.dispatch("click");

  assert.equal(opened.length, 0, "none of ID-less, missing, approved, or declined cards may dispatch open events");
});

test("mo-v9mt61 R10: structured results ignore prose IDs, no title fallback matching, missing questions close after load, and comma prose never triggers terminal status", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const opened = [];

  // 1. P0: Structured JSON result that intentionally omits ID must NOT pick up moq-/apr- from prose fields.
  const r1 = doc.createElement("div");
  r1.setAttribute("data-timeline-row-id", "row-r10-json-no-id");
  const b1 = doc.createElement("button");
  b1.setAttribute("aria-expanded", "false");
  b1.textContent = "momento__ask_user_question · Follow up";
  b1.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      output: JSON.stringify({
        title: "Follow up on moq-old123 and apr-old456, status: answered",
        status: "open",
      }),
    },
  };
  r1.appendChild(b1);
  root.appendChild(r1);

  // 2. P0: Companion prose MCP text block mentioning old ID must NOT override or supply ID when JSON block omits or has its own ID.
  const r2 = doc.createElement("div");
  r2.setAttribute("data-timeline-row-id", "row-r10-mcp-prose-before-json");
  const b2 = doc.createElement("button");
  b2.setAttribute("aria-expanded", "false");
  b2.textContent = "momento__request_approval · Deploy release";
  b2.__reactProps$test = {
    toolCall: {
      name: "momento__request_approval",
      result: {
        content: [
          { type: "text", text: "Retrying after apr-stale01 failed earlier" },
          { type: "text", text: JSON.stringify({ approval_id: "apr-real02", status: "open" }) },
        ],
      },
    },
  };
  r2.appendChild(b2);
  root.appendChild(r2);

  const r3 = doc.createElement("div");
  r3.setAttribute("data-timeline-row-id", "row-r10-mcp-prose-json-no-id");
  const b3 = doc.createElement("button");
  b3.setAttribute("aria-expanded", "false");
  b3.textContent = "momento__ask_user_question · Retry choice";
  b3.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      result: {
        content: [
          { type: "text", text: "Related to previous moq-stale99" },
          { type: "text", text: JSON.stringify({ title: "Pick option", status: "open" }) },
        ],
      },
    },
  };
  r3.appendChild(b3);
  root.appendChild(r3);

  // 3. P0: Historical card without matching ID must NOT bind to live question/approval sharing the exact same title.
  const r4 = doc.createElement("div");
  r4.setAttribute("data-timeline-row-id", "row-r10-title-collision");
  const b4 = doc.createElement("button");
  b4.setAttribute("aria-expanded", "false");
  b4.textContent = "momento__ask_user_question · Confirm production deploy";
  r4.appendChild(b4);
  root.appendChild(r4);

  // 4. P1: Missing question with a real ID stays Open while loading or on error, and closes once loaded without error.
  const r5 = doc.createElement("div");
  r5.setAttribute("data-timeline-row-id", "row-r10-missing-q");
  const b5 = doc.createElement("button");
  b5.setAttribute("aria-expanded", "false");
  b5.textContent = "momento__ask_user_question · Missing question";
  b5.__reactProps$test = {
    item: {
      toolName: "momento__ask_user_question",
      output: JSON.stringify({ question_id: "moq-missing-77", status: "open" }),
    },
  };
  r5.appendChild(b5);
  root.appendChild(r5);

  // Verify before questionsLoaded: missing question remains Open.
  assert.equal(
    resolveCardStatus(
      { kind: "question", id: "moq-missing-77", status: "Open" },
      { regularQuestions: [], questionsLoaded: false, hasLoadError: false },
    ),
    "Open",
  );
  assert.equal(
    resolveCardStatus(
      { kind: "question", id: "moq-missing-77", status: "Open" },
      { regularQuestions: [], questionsLoaded: true, hasLoadError: true },
    ),
    "Open",
  );
  assert.equal(
    resolveCardStatus(
      { kind: "question", id: "moq-missing-77", status: "Open" },
      { regularQuestions: [], questionsLoaded: true, hasLoadError: false },
    ),
    "Closed",
  );

  // 5. P1: Comma-delimited prose inside title/reason must NOT trigger terminal status.
  const commaQ = detectTranscriptCard(
    "momento__ask_user_question\nquestion_id: moq-comma-1\ntitle: Deploy service, status: answered",
  );
  assert.ok(commaQ);
  assert.equal(commaQ.status, "Open");

  const commaAppr = detectTranscriptCard(
    "request_approval\napproval_id: apr-comma-2\nreason: Check rollback, decision: approved",
  );
  assert.ok(commaAppr);
  assert.equal(commaAppr.status, "Open");

  const commaDecline = detectTranscriptCard(
    "request_approval\napproval_id: apr-comma-3\nreason: Review diff, decision: declined",
  );
  assert.ok(commaDecline);
  assert.equal(commaDecline.status, "Open");

  // Genuine start-of-line key-value field still triggers terminal status.
  const realLineStatus = detectTranscriptCard(
    "momento__ask_user_question\nquestion_id: moq-line-1\ntitle: Deploy service\nstatus: answered",
  );
  assert.ok(realLineStatus);
  assert.equal(realLineStatus.status, "Answered");

  const count = enhanceTranscriptContainer(root, {
    doc,
    chatKey: "hq0:thr-r10",
    onOpenItem: (item) => opened.push(item),
    liveState: {
      regularQuestions: [
        { id: "moq-unrelated-live", title: "Confirm production deploy", status: "open" },
      ],
      momentoApprovals: [
        { id: "apr-real02", title: "Deploy release", status: "open" },
      ],
      hostApprovals: [],
      questionsLoaded: true,
      hasLoadError: false,
    },
  });
  assert.equal(count, 5);

  const c1 = r1.querySelector("[data-t3-transcript-card]");
  assert.equal(c1.getAttribute("data-t3-card-id"), null);
  assert.equal(c1.getAttribute("data-t3-card-status"), "Closed");
  assert.equal(c1.getAttribute("data-t3-card-openable"), "false");

  const c2 = r2.querySelector("[data-t3-transcript-card]");
  assert.equal(c2.getAttribute("data-t3-card-id"), "apr-real02");
  assert.equal(c2.getAttribute("data-t3-card-status"), "Open");
  assert.equal(c2.getAttribute("data-t3-card-openable"), "true");

  const c3 = r3.querySelector("[data-t3-transcript-card]");
  assert.equal(c3.getAttribute("data-t3-card-id"), null);
  assert.equal(c3.getAttribute("data-t3-card-status"), "Closed");
  assert.equal(c3.getAttribute("data-t3-card-openable"), "false");

  const c4 = r4.querySelector("[data-t3-transcript-card]");
  assert.equal(c4.getAttribute("data-t3-card-id"), null);
  assert.equal(c4.getAttribute("data-t3-card-status"), "Closed");
  assert.equal(c4.getAttribute("data-t3-card-openable"), "false");

  const c5 = r5.querySelector("[data-t3-transcript-card]");
  assert.equal(c5.getAttribute("data-t3-card-id"), "moq-missing-77");
  assert.equal(c5.getAttribute("data-t3-card-status"), "Closed");
  assert.equal(c5.getAttribute("data-t3-card-openable"), "false");

  c1.dispatch("click");
  c3.dispatch("click");
  c4.dispatch("click");
  c5.dispatch("click");
  assert.equal(opened.length, 0);

  c2.dispatch("click");
  assert.equal(opened.length, 1);
  assert.equal(opened[0].id, "apr-real02");
});

test("mo-v9mt61 R11: title IDs never bind unrelated requests, serialised MCP envelopes unwrap nested JSON, and approval wording never flips questions into expired approvals", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const opened = [];

  // 1. P0: Question/approval JSON whose title/prompt/reason mentions unrelated moq-/apv-/moa-/apr- IDs
  //    keeps its own explicit ID (or null if ID-less) and NEVER opens the prose-referenced ID.
  const idlessWithRefs = detectTranscriptCard(
    JSON.stringify({
      title: "Follow up on moq-other123, apv-other456, moa-other789, apr-other000?",
      prompt: "Related to moq-prompt1 and moa-prompt2",
      reason: "Replacing apr-reason9",
      status: "open",
    }),
    { toolName: "momento__ask_user_question" },
  );
  assert.ok(idlessWithRefs);
  assert.equal(idlessWithRefs.kind, "question");
  assert.equal(idlessWithRefs.id, null, "ID-less JSON must never extract IDs from title/prompt/reason prose");

  const ownIdWithRefs = detectTranscriptCard(
    JSON.stringify({
      question_id: "moq-own001",
      title: "Approve moa-unrelated9 and apv-unrelated8?",
      reason: "References apr-unrelated7 in prose",
      status: "open",
    }),
    { toolName: "momento__ask_user_question" },
  );
  assert.ok(ownIdWithRefs);
  assert.equal(ownIdWithRefs.kind, "question");
  assert.equal(ownIdWithRefs.id, "moq-own001");

  const approvalWithSecretRequestId = detectTranscriptCard(
    JSON.stringify({
      secret_request_id: "apr-secret123",
      title: "Rotate key referenced by moq-other555",
      status: "open",
    }),
  );
  assert.ok(approvalWithSecretRequestId);
  assert.equal(approvalWithSecretRequestId.kind, "approval");
  assert.equal(approvalWithSecretRequestId.id, "apr-secret123");

  // 2. P1: Serialised MCP JSON envelope string (`JSON.stringify({ content: [{ type: "text", text: JSON.stringify(...) }] })`)
  //    and multi-block MCP envelope with companion prose preserve structured id, kind, title, and status.
  const mcpSingleSerialized = JSON.stringify({
    content: [
      {
        type: "text",
        text: JSON.stringify({
          question_id: "moq-mcp-ser-1",
          title: "Pick deployment target",
          status: "open",
        }),
      },
    ],
  });
  const mcpSingleCard = detectTranscriptCard(mcpSingleSerialized, { toolName: "momento__ask_user_question" });
  assert.ok(mcpSingleCard);
  assert.equal(mcpSingleCard.kind, "question");
  assert.equal(mcpSingleCard.id, "moq-mcp-ser-1");
  assert.equal(mcpSingleCard.title, "Pick deployment target");
  assert.equal(mcpSingleCard.status, "Open");

  const mcpMultiSerialized = JSON.stringify({
    content: [
      {
        type: "text",
        text: "Companion prose mentioning stale moq-stale99 and apr-stale88",
      },
      {
        type: "text",
        text: JSON.stringify({
          question_id: "moq-mcp-multi-2",
          title: "Confirm approval wording for apv-prose77 and moa-prose66",
          status: "answered",
        }),
      },
    ],
  });
  const mcpMultiCard = detectTranscriptCard(mcpMultiSerialized, { toolName: "momento__ask_user_question" });
  assert.ok(mcpMultiCard);
  assert.equal(mcpMultiCard.kind, "question");
  assert.equal(mcpMultiCard.id, "moq-mcp-multi-2");
  assert.equal(mcpMultiCard.title, "Confirm approval wording for apv-prose77 and moa-prose66");
  assert.equal(mcpMultiCard.status, "Answered");

  // Via React Fiber stringified MCP result (exercises inspectFiberStringForIdAndStatus).
  const rMcpFiber = doc.createElement("div");
  rMcpFiber.setAttribute("data-timeline-row-id", "row-r11-mcp-fiber");
  const bMcpFiber = doc.createElement("button");
  bMcpFiber.setAttribute("aria-expanded", "false");
  bMcpFiber.textContent = "momento__ask_user_question · Pick deployment target";
  bMcpFiber.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      result: mcpSingleSerialized,
    },
  };
  rMcpFiber.appendChild(bMcpFiber);
  root.appendChild(rMcpFiber);

  const rMcpMultiFiber = doc.createElement("div");
  rMcpMultiFiber.setAttribute("data-timeline-row-id", "row-r11-mcp-multi-fiber");
  const bMcpMultiFiber = doc.createElement("button");
  bMcpMultiFiber.setAttribute("aria-expanded", "false");
  bMcpMultiFiber.textContent = "momento__ask_user_question · Confirm approval wording";
  bMcpMultiFiber.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      output: mcpMultiSerialized,
    },
  };
  rMcpMultiFiber.appendChild(bMcpMultiFiber);
  root.appendChild(rMcpMultiFiber);

  // 3. P1: Valid ask_user_question mentioning apv-... / moa-... / "approval" in title/prompt
  //    stays kind="question" and NEVER becomes an Expired approval.
  const rQuestionWithApprovalProse = doc.createElement("div");
  rQuestionWithApprovalProse.setAttribute("data-timeline-row-id", "row-r11-q-approval-prose");
  const bQuestionWithApprovalProse = doc.createElement("button");
  bQuestionWithApprovalProse.setAttribute("aria-expanded", "false");
  bQuestionWithApprovalProse.textContent = "momento__ask_user_question · Approval check for apv-123";
  bQuestionWithApprovalProse.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      output: JSON.stringify({
        question_id: "moq-q-still-q",
        title: "Need your approval decision on apv-123 / moa-456 / apr-789?",
        status: "open",
      }),
    },
  };
  rQuestionWithApprovalProse.appendChild(bQuestionWithApprovalProse);
  root.appendChild(rQuestionWithApprovalProse);

  const count = enhanceTranscriptContainer(root, {
    doc,
    chatKey: "hq0:thr-r11",
    onOpenItem: (item) => opened.push(item),
    liveState: {
      regularQuestions: [
        { id: "moq-mcp-ser-1", title: "Pick deployment target", status: "open" },
        { id: "moq-q-still-q", title: "Need your approval decision on apv-123 / moa-456 / apr-789?", status: "open" },
      ],
      momentoApprovals: [],
      hostApprovals: [],
      questionsLoaded: true,
      hasLoadError: false,
    },
  });
  assert.equal(count, 3);

  const c1 = rMcpFiber.querySelector("[data-t3-transcript-card]");
  assert.equal(c1.getAttribute("data-t3-transcript-card"), "question");
  assert.equal(c1.getAttribute("data-t3-card-id"), "moq-mcp-ser-1");
  assert.equal(c1.getAttribute("data-t3-card-status"), "Open");
  assert.equal(c1.getAttribute("data-t3-card-openable"), "true");

  const c2 = rMcpMultiFiber.querySelector("[data-t3-transcript-card]");
  assert.equal(c2.getAttribute("data-t3-transcript-card"), "question");
  assert.equal(c2.getAttribute("data-t3-card-id"), "moq-mcp-multi-2");
  assert.equal(c2.getAttribute("data-t3-card-status"), "Answered");
  assert.equal(c2.getAttribute("data-t3-card-openable"), "false");

  const c3 = rQuestionWithApprovalProse.querySelector("[data-t3-transcript-card]");
  assert.equal(c3.getAttribute("data-t3-transcript-card"), "question");
  assert.equal(c3.getAttribute("data-t3-card-id"), "moq-q-still-q");
  assert.equal(c3.getAttribute("data-t3-card-status"), "Open");
  assert.equal(c3.getAttribute("data-t3-card-openable"), "true");

  c1.dispatch("click");
  c2.dispatch("click");
  c3.dispatch("click");
  assert.equal(opened.length, 2);
  assert.equal(opened[0].kind, "question");
  assert.equal(opened[0].id, "moq-mcp-ser-1");
  assert.equal(opened[1].kind, "question");
  assert.equal(opened[1].id, "moq-q-still-q");
});

test("R12 regression: companion prose with quoted JSON never overrides or supplies request IDs", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // 1a. Prose block quoting fake JSON BEFORE real JSON block (serialized + live object).
  const proseBeforeRealObj = {
    content: [
      { type: "text", text: 'Example payload: {"question_id":"moq-fake-1","status":"answered"}' },
      { type: "text", text: JSON.stringify({ question_id: "moq-real-1", title: "Real choice", status: "open" }) },
    ],
  };
  const proseBeforeRealStr = JSON.stringify(proseBeforeRealObj);

  const cardBefore = detectTranscriptCard(proseBeforeRealStr, { toolName: "momento__ask_user_question" });
  assert.ok(cardBefore);
  assert.equal(cardBefore.id, "moq-real-1");
  assert.equal(cardBefore.status, "Open");
  assert.equal(cardBefore.title, "Real choice");

  // 1b. Real JSON block BEFORE prose block quoting fake JSON.
  const realBeforeProseObj = {
    content: [
      { type: "text", text: JSON.stringify({ question_id: "moq-real-2", title: "Second real", status: "open" }) },
      { type: "text", text: 'See docs: {"question_id":"moq-fake-2","decision":"approved"}' },
    ],
  };
  const cardAfter = detectTranscriptCard(JSON.stringify(realBeforeProseObj), { toolName: "momento__ask_user_question" });
  assert.ok(cardAfter);
  assert.equal(cardAfter.id, "moq-real-2");
  assert.equal(cardAfter.kind, "question");
  assert.equal(cardAfter.status, "Open");

  // 1c. Prose block ONLY with quoted JSON returns id: null.
  const proseOnlyStr = JSON.stringify({
    content: [
      { type: "text", text: 'Example payload: {"question_id":"moq-only-fake","status":"open"}' },
    ],
  });
  const cardProseOnly = detectTranscriptCard(proseOnlyStr, { toolName: "momento__ask_user_question" });
  assert.ok(cardProseOnly);
  assert.equal(cardProseOnly.id, null);

  // Also test raw prose string directly with quoted JSON.
  const directProseCard = detectTranscriptCard(
    'Example payload: {"question_id":"moq-direct-fake","status":"open"}',
    { toolName: "momento__ask_user_question" },
  );
  assert.ok(directProseCard);
  assert.equal(directProseCard.id, null);

  // 1d. Via React Fiber live MCP array with prose-quoted fake JSON before real JSON.
  const rFiber = doc.createElement("div");
  rFiber.setAttribute("data-timeline-row-id", "row-r12-quoted-json");
  const bFiber = doc.createElement("button");
  bFiber.setAttribute("aria-expanded", "false");
  bFiber.textContent = "momento__ask_user_question · Real choice";
  bFiber.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      result: proseBeforeRealObj,
    },
  };
  rFiber.appendChild(bFiber);
  root.appendChild(rFiber);

  enhanceTranscriptContainer(root, {
    doc,
    chatKey: "hq0:thr-r12-quoted",
    liveState: {
      regularQuestions: [{ id: "moq-real-1", title: "Real choice", status: "open" }],
      momentoApprovals: [],
      hostApprovals: [],
      questionsLoaded: true,
      hasLoadError: false,
    },
  });
  const cFiber = rFiber.querySelector("[data-t3-transcript-card]");
  assert.ok(cFiber);
  assert.equal(cFiber.getAttribute("data-t3-card-id"), "moq-real-1");
  assert.equal(cFiber.getAttribute("data-t3-card-status"), "Open");
});

test("R12 regression: rendered event titles and ID-only input titles never bind unrelated requests", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // 2a. Recognized event with bare ID title or prose title containing ID must NOT bind it.
  const bareEvent = detectTranscriptCard("moq-unrelated", { eventType: "question.answered" });
  assert.ok(bareEvent);
  assert.equal(bareEvent.id, null);

  const proseEvent = detectTranscriptCard("Confirm moq-unrelated now", { eventType: "question.answered" });
  assert.ok(proseEvent);
  assert.equal(proseEvent.id, null);

  const titleLineEvent = detectTranscriptCard(
    "question.answered\ntitle: moq-unrelated\nstatus: answered",
    { eventType: "question.answered" },
  );
  assert.ok(titleLineEvent);
  assert.equal(titleLineEvent.id, null);

  // Explicit structured key-value line `id: moq-real-ev` MUST still bind.
  const explicitKvEvent = detectTranscriptCard(
    "question.answered\nid: moq-real-ev\ntitle: moq-unrelated\nstatus: answered",
    { eventType: "question.answered" },
  );
  assert.ok(explicitKvEvent);
  assert.equal(explicitKvEvent.id, "moq-real-ev");
  assert.equal(explicitKvEvent.status, "Answered");

  // 2b. Tool input whose `title` / `prompt` / `question` / `reason` / `summary` literally IS an ID.
  const rInputTitle = doc.createElement("div");
  rInputTitle.setAttribute("data-timeline-row-id", "row-r12-input-title");
  const bInputTitle = doc.createElement("button");
  bInputTitle.setAttribute("aria-expanded", "false");
  bInputTitle.textContent = "momento__ask_user_question · moq-unrelated";
  bInputTitle.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      title: "moq-unrelated",
      input: {
        title: "moq-unrelated",
        prompt: "moq-unrelated",
        question: "moq-unrelated",
        reason: "moa-unrelated",
        summary: "apr-unrelated",
      },
    },
  };
  rInputTitle.appendChild(bInputTitle);
  root.appendChild(rInputTitle);

  enhanceTranscriptContainer(root, {
    doc,
    chatKey: "hq0:thr-r12-titles",
    liveState: {
      regularQuestions: [{ id: "moq-unrelated", title: "Completely different question", status: "open" }],
      momentoApprovals: [{ id: "moa-unrelated", title: "Completely different approval", status: "open" }],
      hostApprovals: [],
      questionsLoaded: true,
      hasLoadError: false,
    },
  });
  const cInput = rInputTitle.querySelector("[data-t3-transcript-card]");
  assert.ok(cInput);
  assert.equal(cInput.getAttribute("data-t3-card-id"), null);
});

test("R12 regression: equivalent live JS objects and JSON.stringify forms extract identical metadata", () => {
  const shapes = [
    { name: "top-level", payload: { question_id: "moq-eq-top", title: "Top", status: "open" }, expectedId: "moq-eq-top", expectedKind: "question", expectedStatus: "Open" },
    { name: "result", payload: { result: { question_id: "moq-eq-res", title: "Res", status: "answered" } }, expectedId: "moq-eq-res", expectedKind: "question", expectedStatus: "Answered" },
    { name: "output", payload: { output: { secret_request_id: "moa-eq-out", reason: "Secret", decision: "approved" } }, expectedId: "moa-eq-out", expectedKind: "approval", expectedStatus: "Approved" },
    { name: "data", payload: { data: { request_id: "req_eq_data", reason: "Data", decision: "declined" } }, expectedId: "req_eq_data", expectedKind: "approval", expectedStatus: "Declined" },
    { name: "payload", payload: { payload: { question_id: "moq-eq-pay", title: "Pay", status: "open" } }, expectedId: "moq-eq-pay", expectedKind: "question", expectedStatus: "Open" },
    { name: "structuredContent", payload: { structuredContent: { approval_id: "moa-eq-sc", reason: "SC", status: "pending" } }, expectedId: "moa-eq-sc", expectedKind: "approval", expectedStatus: "Open" },
    { name: "content-array", payload: { content: [{ type: "text", text: JSON.stringify({ question_id: "moq-eq-cnt", title: "Cnt", status: "open" }) }] }, expectedId: "moq-eq-cnt", expectedKind: "question", expectedStatus: "Open" },
  ];

  for (const shape of shapes) {
    const doc = makeFakeDoc();
    const rootObj = doc.createElement("div");
    const rootStr = doc.createElement("div");

    const makeRow = (resultValue, rowId) => {
      const r = doc.createElement("div");
      r.setAttribute("data-timeline-row-id", rowId);
      const b = doc.createElement("button");
      b.setAttribute("aria-expanded", "false");
      b.textContent = shape.expectedKind === "approval"
        ? `secret_request · ${shape.name}`
        : `momento__ask_user_question · ${shape.name}`;
      b.__reactProps$test = {
        toolCall: {
          name: shape.expectedKind === "approval" ? "secret_request" : "momento__ask_user_question",
          result: resultValue,
        },
      };
      r.appendChild(b);
      return r;
    };

    rootObj.appendChild(makeRow(shape.payload, `row-obj-${shape.name}`));
    rootStr.appendChild(makeRow(JSON.stringify(shape.payload), `row-str-${shape.name}`));

    enhanceTranscriptContainer(rootObj, { doc });
    enhanceTranscriptContainer(rootStr, { doc });

    const cObj = rootObj.querySelector("[data-t3-transcript-card]");
    const cStr = rootStr.querySelector("[data-t3-transcript-card]");
    assert.ok(cObj, `object form should render card for ${shape.name}`);
    assert.ok(cStr, `string form should render card for ${shape.name}`);

    assert.equal(cObj.getAttribute("data-t3-card-id"), shape.expectedId, `object id for ${shape.name}`);
    assert.equal(cStr.getAttribute("data-t3-card-id"), shape.expectedId, `string id for ${shape.name}`);
    assert.equal(cObj.getAttribute("data-t3-transcript-card"), shape.expectedKind, `object kind for ${shape.name}`);
    assert.equal(cStr.getAttribute("data-t3-transcript-card"), shape.expectedKind, `string kind for ${shape.name}`);
    assert.equal(cObj.getAttribute("data-t3-card-status"), shape.expectedStatus, `object status for ${shape.name}`);
    assert.equal(cStr.getAttribute("data-t3-card-status"), shape.expectedStatus, `string status for ${shape.name}`);
  }
});

test("R13 regression: deep live JS MCP result object keeps verified ID while input prose IDs never override", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // 1. Live JS MCP result nested at Fiber depth 3+ alongside input containing earlier prose ID
  const row1 = doc.createElement("div");
  row1.setAttribute("data-timeline-row-id", "row-r13-live-mcp");
  const btn1 = doc.createElement("button");
  btn1.setAttribute("aria-expanded", "false");
  btn1.textContent = "momento__ask_user_question · Choose deployment plan";
  btn1.__reactFiber$test = {
    memoizedProps: {
      entry: {
        workEntry: {
          toolCall: {
            name: "momento__ask_user_question",
            input: {
              title: "Follow-up on previous plan",
              notes: "question_id: moq-plans01",
              question: { text: "question_id: moq-plans01" },
            },
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ question_id: "moq-plans02", status: "open" }),
                },
              ],
            },
          },
        },
      },
    },
    return: null,
  };
  row1.appendChild(btn1);
  root.appendChild(row1);

  // 2. Question object containing prose `question_id: moq-plans01` alongside real outer `question_id: moq-plans02`
  const row2 = doc.createElement("div");
  row2.setAttribute("data-timeline-row-id", "row-r13-question-obj");
  const btn2 = doc.createElement("button");
  btn2.setAttribute("aria-expanded", "false");
  btn2.textContent = "momento__ask_user_question · Confirm rollout";
  btn2.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      question: {
        text: "question_id: moq-plans01",
        body: "Earlier question_id: moq-plans01",
      },
      question_id: "moq-plans02",
      status: "open",
    },
  };
  row2.appendChild(btn2);
  root.appendChild(row2);

  // 3. Question object inside input with no outer ID must NOT extract moq-plans01 from prose
  const row3 = doc.createElement("div");
  row3.setAttribute("data-timeline-row-id", "row-r13-input-only-prose");
  const btn3 = doc.createElement("button");
  btn3.setAttribute("aria-expanded", "false");
  btn3.textContent = "momento__ask_user_question · Pending call";
  btn3.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      input: {
        question_id: "moq-plans01",
        text: "question_id: moq-plans01",
      },
    },
  };
  row3.appendChild(btn3);
  root.appendChild(row3);

  const opened = [];
  enhanceTranscriptContainer(root, {
    doc,
    chatKey: "hq0:thr-r13",
    onOpenItem: (p) => opened.push(p),
    liveState: {
      regularQuestions: [
        { id: "moq-plans01", title: "Old plan", status: "open" },
        { id: "moq-plans02", title: "Choose deployment plan", status: "open" },
      ],
      momentoApprovals: [],
      hostApprovals: [],
      questionsLoaded: true,
      hasLoadError: false,
    },
  });

  const c1 = row1.querySelector("[data-t3-transcript-card]");
  assert.ok(c1);
  assert.equal(c1.getAttribute("data-t3-card-id"), "moq-plans02", "live JS MCP result preserves moq-plans02");
  c1.dispatch("click");

  const c2 = row2.querySelector("[data-t3-transcript-card]");
  assert.ok(c2);
  assert.equal(c2.getAttribute("data-t3-card-id"), "moq-plans02", "question object prose never overrides outer moq-plans02");
  c2.dispatch("click");

  const c3 = row3.querySelector("[data-t3-transcript-card]");
  assert.ok(c3);
  assert.equal(c3.getAttribute("data-t3-card-id"), null, "input-only ID/prose never binds earlier question");

  assert.deepEqual(opened.map((o) => o.id), ["moq-plans02", "moq-plans02"]);
});

test("mo-io70lm: nested question payloads keep the complete ID, title and terminal decision", () => {
  const card = detectTranscriptCard(JSON.stringify({
    question: { id: "moq-qa-region-1", title: "Which region?", status: "answered" },
  }), { toolName: "ask_user_question" });
  assert.equal(card.id, "moq-qa-region-1");
  assert.equal(card.title, "Which region?");
  assert.equal(card.status, "Answered");
});

test("mo-io70lm R1: reusing a DOM row for a different question updates identity and click target on the first pass", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const opened = [];

  // 1. Non-button <pre> row enhanced for question 1.
  const pre = doc.createElement("pre");
  pre.setAttribute("data-tool-result", "true");
  pre.setAttribute("data-tool-name", "ask_user_question");
  pre.textContent = JSON.stringify({
    question: { id: "moq-reuse-1", title: "First question?", status: "open" },
  });
  root.appendChild(pre);

  enhanceTranscriptContainer(root, { doc, onOpenItem: (item) => opened.push(item) });
  let cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 1);
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-reuse-1");

  // React reuses the exact same <pre> node for question 2.
  pre.textContent = JSON.stringify({
    question: { id: "moq-reuse-2", title: "Second question?", status: "open" },
  });
  enhanceTranscriptContainer(root, { doc, onOpenItem: (item) => opened.push(item) });
  cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 1, "old card host is retired and replaced on the first pass");
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-reuse-2");
  cards[0].click();
  assert.equal(opened.at(-1)?.id, "moq-reuse-2", "click opens the new question, never the previous one");

  // 2. Button row keeps identical summary text while React changes its explicit ID attribute.
  const btn = doc.createElement("button");
  btn.setAttribute("data-tool-name", "ask_user_question");
  btn.setAttribute("data-question-id", "moq-btn-1");
  btn.textContent = "ask_user_question";
  root.appendChild(btn);

  enhanceTranscriptContainer(root, { doc, onOpenItem: (item) => opened.push(item) });
  let btnCard = root.querySelectorAll("[data-t3-transcript-card]").find((el) => el.getAttribute("data-t3-card-id") === "moq-btn-1");
  assert.ok(btnCard, "initial button card mounted for moq-btn-1");

  btn.setAttribute("data-question-id", "moq-btn-2");
  enhanceTranscriptContainer(root, { doc, onOpenItem: (item) => opened.push(item) });
  assert.equal(
    root.querySelectorAll("[data-t3-transcript-card]").some((el) => el.getAttribute("data-t3-card-id") === "moq-btn-1"),
    false,
    "stale moq-btn-1 card must be retired immediately",
  );
  btnCard = root.querySelectorAll("[data-t3-transcript-card]").find((el) => el.getAttribute("data-t3-card-id") === "moq-btn-2");
  assert.ok(btnCard, "new moq-btn-2 card mounted on the first pass");
  btnCard.click();
  assert.equal(opened.at(-1)?.id, "moq-btn-2", "click opens moq-btn-2, never moq-btn-1");
});

test("mo-io70lm R2: retiring a card on a reused row restores raw visibility for ordinary output", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // 1. Raw <pre> row initially renders an interactive question payload and is collapsed.
  const pre = doc.createElement("pre");
  pre.setAttribute("data-tool-result", "true");
  pre.setAttribute("data-tool-name", "ask_user_question");
  pre.textContent = JSON.stringify({
    question: { id: "moq-retire-vis-1", title: "Deploy now?", status: "open" },
  });
  root.appendChild(pre);

  enhanceTranscriptContainer(root, { doc });
  assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 1);
  assert.equal(pre.hidden, true, "raw JSON node is hidden while interactive card is mounted");
  assert.equal(pre.getAttribute("data-t3-card-raw-hidden"), "true");

  // 2. React reuses the exact same <pre> row for ordinary non-interactive tool output.
  pre.setAttribute("data-tool-name", "read_file");
  pre.textContent = "Ordinary file contents that must remain visible.";
  enhanceTranscriptContainer(root, { doc });

  assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 0, "interactive card host is retired");
  assert.equal(pre.hidden, false, "reused row must not remain hidden after card retirement");
  assert.equal(pre.getAttribute("data-t3-card-raw-hidden"), null, "data-t3-card-raw-hidden must be cleared");
  assert.equal(pre.getAttribute("data-t3-card-enhanced"), null, "data-t3-card-enhanced must be cleared");
});

test("mo-io70lm R3-2: changing a bound payload under an unchanged header retires the old question and keeps ordinary output visible", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const opened = [];

  const row = doc.createElement("div");
  row.setAttribute("data-timeline-row-id", "row-bound-1");
  const headerBtn = doc.createElement("button");
  headerBtn.setAttribute("aria-expanded", "true");
  headerBtn.setAttribute("data-tool-name", "ask_user_question");
  headerBtn.textContent = "ask_user_question";
  const pre = doc.createElement("pre");
  pre.setAttribute("data-tool-result", "true");
  pre.setAttribute("data-tool-name", "ask_user_question");
  pre.textContent = JSON.stringify({
    question: { id: "moq-bound-1", title: "Old bound question?", status: "open" },
  });
  row.appendChild(headerBtn);
  row.appendChild(pre);
  root.appendChild(row);

  enhanceTranscriptContainer(root, { doc, onOpenItem: (item) => opened.push(item) });
  let cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 1);
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-bound-1");
  assert.equal(pre.hidden, true, "bound raw payload is hidden initially");

  // React replaces the bound payload with a different question while header text stays unchanged.
  pre.textContent = JSON.stringify({
    question: { id: "moq-bound-2", title: "New bound question?", status: "open" },
  });
  enhanceTranscriptContainer(root, { doc, onOpenItem: (item) => opened.push(item) });
  cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 1);
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-bound-2");
  cards[0].click();
  assert.equal(opened.at(-1)?.id, "moq-bound-2", "click opens the updated bound question");

  // React replaces the bound payload with ordinary non-interactive output while header text stays unchanged.
  pre.setAttribute("data-tool-name", "read_file");
  pre.textContent = "Ordinary replacement output that must stay visible.";
  enhanceTranscriptContainer(root, { doc, onOpenItem: (item) => opened.push(item) });
  assert.equal(
    root.querySelectorAll("[data-t3-card-id='moq-bound-2']").length,
    0,
    "old bound question card must be retired",
  );
  assert.equal(pre.hidden, false, "ordinary replacement output must be visible");
  assert.equal(pre.getAttribute("data-t3-card-raw-hidden"), null, "raw-hidden attr must be cleared");
});

test("mo-io70lm R3-3: retiring a card preserves original host-hidden state on raw nodes", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // Host originally hid this <pre> before enhancement.
  const pre = doc.createElement("pre");
  pre.setAttribute("data-tool-result", "true");
  pre.setAttribute("data-tool-name", "ask_user_question");
  pre.hidden = true;
  pre.setAttribute("hidden", "");
  pre.textContent = JSON.stringify({
    question: { id: "moq-host-hidden-1", title: "Hidden source?", status: "open" },
  });
  root.appendChild(pre);

  enhanceTranscriptContainer(root, { doc });
  assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 1);
  assert.equal(pre.hidden, true);
  assert.equal(pre.getAttribute("data-t3-card-raw-hidden"), "true");

  // Reuse as ordinary output: card retires, but host-hidden state MUST be preserved.
  pre.setAttribute("data-tool-name", "read_file");
  pre.textContent = "Host-hidden ordinary output.";
  enhanceTranscriptContainer(root, { doc });

  assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 0);
  assert.equal(pre.hidden, true, "must not unhide a row that the host originally hid");
  assert.equal(pre.getAttribute("hidden"), "", "must restore original hidden attribute");
  assert.equal(pre.getAttribute("data-t3-card-raw-hidden"), null, "must clear our own marker attr");
});

test("mo-io70lm R3-4: startTranscriptCardObserver observes identity-only attribute changes", async () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const opened = [];
  let observedOptions = null;
  let observerCb = null;

  class AttrFakeMO {
    constructor(cb) {
      observerCb = cb;
    }
    observe(_target, options) {
      observedOptions = options;
    }
    disconnect() {}
  }

  const btn = doc.createElement("button");
  btn.setAttribute("data-tool-name", "ask_user_question");
  btn.setAttribute("data-question-id", "moq-attr-1");
  btn.textContent = "ask_user_question";
  root.appendChild(btn);

  const stop = startTranscriptCardObserver({
    root,
    doc,
    onOpenItem: (item) => opened.push(item),
    MutationObserverImpl: AttrFakeMO,
  });

  assert.equal(observedOptions?.attributes, true, "observer must watch attribute mutations");
  assert.ok(observedOptions?.attributeFilter?.includes("data-question-id"));
  assert.ok(observedOptions?.attributeFilter?.includes("data-approval-id"));
  assert.ok(observedOptions?.attributeFilter?.includes("data-request-id"));
  assert.ok(observedOptions?.attributeFilter?.includes("data-tool-name"));

  // Mutate only data-question-id (no childList or characterData change).
  btn.setAttribute("data-question-id", "moq-attr-2");
  observerCb([{ type: "attributes", target: btn, attributeName: "data-question-id" }]);
  await new Promise((r) => queueMicrotask(r));

  const cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 1);
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-attr-2");
  cards[0].click();
  assert.equal(opened.at(-1)?.id, "moq-attr-2", "click must target the updated identity");

  stop();
});

test("mo-io70lm R4-1: replacing a bound payload node under an unchanged header retires moq-old-1 and mounts a single card for moq-new-2", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const opened = [];

  const row = doc.createElement("div");
  row.setAttribute("data-timeline-row-id", "row-replace-bound");
  const headerBtn = doc.createElement("button");
  headerBtn.setAttribute("aria-expanded", "true");
  headerBtn.setAttribute("data-tool-name", "ask_user_question");
  headerBtn.textContent = "ask_user_question";
  const preOld = doc.createElement("pre");
  preOld.setAttribute("data-tool-result", "true");
  preOld.setAttribute("data-tool-name", "ask_user_question");
  preOld.textContent = JSON.stringify({
    question: { id: "moq-old-1", title: "Old question?", status: "open" },
  });
  row.appendChild(headerBtn);
  row.appendChild(preOld);
  root.appendChild(row);

  enhanceTranscriptContainer(root, { doc, onOpenItem: (item) => opened.push(item) });
  let cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 1);
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-old-1");
  const staleCard = cards[0];

  // Replace the bound payload DOM node completely under the unchanged header.
  preOld.remove();
  preOld.isConnected = false;
  const preNew = doc.createElement("pre");
  preNew.setAttribute("data-tool-result", "true");
  preNew.setAttribute("data-tool-name", "ask_user_question");
  preNew.textContent = JSON.stringify({
    question: { id: "moq-new-2", title: "New question?", status: "open" },
  });
  row.appendChild(preNew);

  enhanceTranscriptContainer(root, { doc, onOpenItem: (item) => opened.push(item) });
  cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 1, "must retire moq-old-1 and mount exactly one card for moq-new-2");
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-new-2");
  assert.equal(root.querySelectorAll("[data-t3-card-id='moq-old-1']").length, 0);

  cards[0].click();
  assert.equal(opened.at(-1)?.id, "moq-new-2", "clicking the fresh card must open moq-new-2");

  // Even if a click handler fires on the retired stale card, it must never open moq-old-1.
  staleCard.click();
  assert.equal(
    opened.some((item) => item?.id === "moq-old-1"),
    false,
    "retired stale card must never dispatch moq-old-1",
  );
  assert.equal(opened.at(-1)?.id, "moq-new-2", "retired stale card redirects to the live moq-new-2 card");
});

test("mo-io70lm R4-2: React-only __reactProps$/__reactFiber$ identity change updates card display and click target", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const opened = [];

  const row = doc.createElement("div");
  row.setAttribute("data-timeline-row-id", "row-react-only");
  const btn = doc.createElement("button");
  btn.setAttribute("aria-expanded", "false");
  btn.textContent = "momento__ask_user_question · Confirm action";
  btn.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      output: JSON.stringify({ question_id: "moq-old-1", title: "Confirm action", status: "open" }),
    },
  };
  btn.__reactFiber$test = {
    memoizedProps: btn.__reactProps$test,
    return: null,
  };
  row.appendChild(btn);
  root.appendChild(row);

  class InertFakeMO {
    observe() {}
    disconnect() {}
  }

  const stop = startTranscriptCardObserver({
    root,
    doc,
    onOpenItem: (item) => opened.push(item),
    MutationObserverImpl: InertFakeMO,
  });

  let cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 1);
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-old-1");
  const oldCard = cards[0];

  // Mutate ONLY React props/fiber (no DOM attribute, childList, or text mutation).
  btn.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      output: JSON.stringify({ question_id: "moq-new-2", title: "Confirm action", status: "open" }),
    },
  };
  btn.__reactFiber$test = {
    memoizedProps: btn.__reactProps$test,
    return: null,
  };

  // Clicking the old card directly (even before any MutationObserver fires) must
  // reconcile the React-only change, retire moq-old-1, mount moq-new-2, and open moq-new-2.
  oldCard.click();
  cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 1, "must keep exactly one card after React-only identity update");
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-new-2", "displayed card id must update to moq-new-2");
  assert.equal(opened.at(-1)?.id, "moq-new-2", "click must open moq-new-2, never moq-old-1");

  // Also verify capture-phase root interaction (pointerdown/focusin/click) reconciles React-only fiber updates.
  btn.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      output: JSON.stringify({ question_id: "moq-new-3", title: "Confirm action", status: "open" }),
    },
  };
  btn.__reactFiber$test = {
    memoizedProps: btn.__reactProps$test,
    return: null,
  };
  root.dispatch("pointerdown", {});
  cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(cards.length, 1);
  assert.equal(cards[0].getAttribute("data-t3-card-id"), "moq-new-3", "pointerdown capture must retire stale card before click");
  cards[0].click();
  assert.equal(opened.at(-1)?.id, "moq-new-3");

  stop();
});

test("mo-io70lm R5-1: pointerdown and focusin on a card with React-only identity change keep the card attached so the FIRST click opens moq-new-2", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const opened = [];

  const row = doc.createElement("div");
  row.setAttribute("data-timeline-row-id", "row-r5-pointer");
  const btn = doc.createElement("button");
  btn.setAttribute("aria-expanded", "false");
  btn.textContent = "momento__ask_user_question · Confirm action";
  btn.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      output: JSON.stringify({ question_id: "moq-old-1", title: "Confirm action", status: "open" }),
    },
  };
  btn.__reactFiber$test = {
    memoizedProps: btn.__reactProps$test,
    return: null,
  };
  row.appendChild(btn);
  root.appendChild(row);

  class InertFakeMO {
    observe() {}
    disconnect() {}
  }

  const stop = startTranscriptCardObserver({
    root,
    doc,
    onOpenItem: (item) => opened.push(item),
    MutationObserverImpl: InertFakeMO,
  });

  const oldCard = root.querySelector("[data-t3-transcript-card]");
  assert.ok(oldCard);
  assert.equal(oldCard.getAttribute("data-t3-card-id"), "moq-old-1");

  // Mutate ONLY React fiber/props.
  btn.__reactProps$test = {
    toolCall: {
      name: "momento__ask_user_question",
      output: JSON.stringify({ question_id: "moq-new-2", title: "Confirm action", status: "open" }),
    },
  };
  btn.__reactFiber$test = {
    memoizedProps: btn.__reactProps$test,
    return: null,
  };

  // Simulate real pointer interaction sequence: pointerdown -> focusin -> capture click -> card click.
  root.dispatch("pointerdown", { target: oldCard });
  assert.equal(root.contains(oldCard), true, "pointerdown on card must NOT detach it before mouseup/click");
  root.dispatch("focusin", { target: oldCard });
  assert.equal(root.contains(oldCard), true, "focusin on card must NOT detach it and drop keyboard focus");
  root.dispatch("click", { target: oldCard });
  assert.equal(root.contains(oldCard), true, "capture-phase click on card must NOT detach it before bubble click");
  oldCard.click();

  assert.equal(opened.length, 1, "first pointer click must dispatch exactly once");
  assert.equal(opened[0]?.id, "moq-new-2", "first click must open moq-new-2");
  const currentCards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.equal(currentCards.length, 1);
  assert.equal(currentCards[0].getAttribute("data-t3-card-id"), "moq-new-2");

  stop();
});

test("mo-io70lm R5-3: status-only change from Open to Approved updates badge and marks card non-openable", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  // Case A: React fiber status-only change (same id and text).
  const rowA = doc.createElement("div");
  rowA.setAttribute("data-timeline-row-id", "row-r5-status-fiber");
  const btnA = doc.createElement("button");
  btnA.setAttribute("aria-expanded", "false");
  btnA.setAttribute("data-tool-name", "approval_request");
  btnA.textContent = "approval_request · Deploy production";
  btnA.__reactProps$test = {
    toolCall: {
      name: "approval_request",
      output: JSON.stringify({ approval_id: "moa-status-1", title: "Deploy production", status: "open" }),
    },
  };
  btnA.__reactFiber$test = { memoizedProps: btnA.__reactProps$test, return: null };
  rowA.appendChild(btnA);
  root.appendChild(rowA);

  enhanceTranscriptContainer(root, { doc });
  let cardA = rowA.querySelector("[data-t3-transcript-card]");
  assert.equal(cardA.getAttribute("data-t3-card-status"), "Open");

  btnA.__reactProps$test = {
    toolCall: {
      name: "approval_request",
      output: JSON.stringify({ approval_id: "moa-status-1", title: "Deploy production", status: "approved" }),
    },
  };
  btnA.__reactFiber$test = { memoizedProps: btnA.__reactProps$test, return: null };

  enhanceTranscriptContainer(root, { doc });
  cardA = rowA.querySelector("[data-t3-transcript-card]");
  assert.equal(cardA.getAttribute("data-t3-card-status"), "Approved");
  assert.equal(cardA.getAttribute("data-t3-card-openable"), "false");
  assert.equal(cardA.querySelector("[data-t3-card-status-badge]").textContent, "Approved");

  // Case B: liveState status-only change on an unchanged-key card marks it non-openable.
  const cardB = root.querySelector("[data-t3-transcript-card]");
  enhanceTranscriptContainer(root, {
    doc,
    liveState: { resolvedStatuses: new Map([["moa-status-1", "Declined"]]) },
  });
  assert.equal(cardB.getAttribute("data-t3-card-status"), "Declined");
  assert.equal(cardB.getAttribute("data-t3-card-openable"), "false");

  // Case C: Bound payload node data-decision attribute change updates status badge.
  const rowC = doc.createElement("div");
  rowC.setAttribute("data-timeline-row-id", "row-r5-status-attr");
  const headerC = doc.createElement("button");
  headerC.setAttribute("aria-expanded", "true");
  headerC.setAttribute("data-tool-name", "approval_request");
  headerC.textContent = "approval_request";
  const preC = doc.createElement("pre");
  preC.setAttribute("data-tool-result", "true");
  preC.setAttribute("data-approval-id", "moa-attr-2");
  preC.setAttribute("data-decision", "open");
  preC.textContent = JSON.stringify({ approval_id: "moa-attr-2", title: "Scale cluster" });
  rowC.appendChild(headerC);
  rowC.appendChild(preC);
  root.appendChild(rowC);

  enhanceTranscriptContainer(root, { doc });
  let cardC = rowC.querySelector("[data-t3-transcript-card]");
  assert.equal(cardC.getAttribute("data-t3-card-status"), "Open");

  preC.setAttribute("data-decision", "approved");
  enhanceTranscriptContainer(root, { doc });
  cardC = rowC.querySelector("[data-t3-transcript-card]");
  assert.equal(cardC.getAttribute("data-t3-card-status"), "Approved");
  assert.equal(cardC.getAttribute("data-t3-card-openable"), "false");
  assert.equal(cardC.querySelector("[data-t3-card-status-badge]").textContent, "Approved");
});

test("mo-io70lm R5-4: ordinary output under an unchanged question header retires card and restores raw visibility without mounting ID-less Open card", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");

  const row = doc.createElement("div");
  row.setAttribute("data-timeline-row-id", "row-r5-ordinary");
  const headerBtn = doc.createElement("button");
  headerBtn.setAttribute("aria-expanded", "true");
  headerBtn.setAttribute("data-tool-name", "ask_user_question");
  headerBtn.textContent = "ask_user_question";
  const preOld = doc.createElement("pre");
  preOld.setAttribute("data-tool-result", "true");
  preOld.setAttribute("data-tool-name", "ask_user_question");
  preOld.textContent = JSON.stringify({
    question: { id: "moq-old-1", title: "Old question?", status: "open" },
  });
  row.appendChild(headerBtn);
  row.appendChild(preOld);
  root.appendChild(row);

  enhanceTranscriptContainer(root, { doc });
  assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 1);
  assert.equal(preOld.getAttribute("data-t3-card-raw-hidden"), "true");
  assert.equal(preOld.hidden, true);

  // Replace the bound payload with ordinary non-card output under the unchanged header.
  preOld.remove();
  preOld.isConnected = false;
  const preOrdinary = doc.createElement("pre");
  preOrdinary.setAttribute("data-tool-result", "true");
  preOrdinary.textContent = JSON.stringify({ result: "ok", count: 3 });
  row.appendChild(preOrdinary);

  enhanceTranscriptContainer(root, { doc });
  assert.equal(
    root.querySelectorAll("[data-t3-transcript-card]").length,
    0,
    "must NOT mount an actionable ID-less Open card when bound payload is replaced by ordinary output",
  );
  assert.equal(preOld.getAttribute("data-t3-card-raw-hidden"), null);
  assert.equal(preOld.hidden, false);
  assert.equal(Boolean(preOrdinary.hidden), false);
  assert.equal(preOrdinary.getAttribute("data-t3-card-raw-hidden"), null);
});

test("mo-io70lm R6: terminal cards (Approved/Declined/Answered) never dispatch open payloads on click or React-only transition", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const opened = [];

  // Case 1: Card mounted directly as Approved must not dispatch on click.
  const rowA = doc.createElement("div");
  const preA = doc.createElement("pre");
  preA.setAttribute("data-tool-result", "true");
  preA.setAttribute("data-tool-name", "request_approval");
  preA.textContent = JSON.stringify({ approval_id: "moa-term-1", title: "Deploy prod", status: "approved" });
  rowA.appendChild(preA);
  root.appendChild(rowA);

  enhanceTranscriptContainer(root, { doc, onOpenItem: (p) => opened.push(p) });
  const cardA = rowA.querySelector("[data-t3-transcript-card]");
  assert.equal(cardA.getAttribute("data-t3-card-status"), "Approved");
  assert.equal(cardA.getAttribute("data-t3-card-openable"), "false");
  cardA.click();
  assert.equal(opened.length, 0, "directly-mounted Approved card must not dispatch on click");

  // Case 2: Card updated via updateTranscriptCardStatus to Approved must not dispatch on click.
  const rowB = doc.createElement("div");
  const preB = doc.createElement("pre");
  preB.setAttribute("data-tool-result", "true");
  preB.setAttribute("data-tool-name", "request_approval");
  preB.textContent = JSON.stringify({ approval_id: "moa-term-2", title: "Scale nodes", status: "pending" });
  rowB.appendChild(preB);
  root.appendChild(rowB);

  enhanceTranscriptContainer(root, { doc, onOpenItem: (p) => opened.push(p) });
  const cardB = rowB.querySelector("[data-t3-transcript-card]");
  assert.equal(cardB.getAttribute("data-t3-card-status"), "Open");
  updateTranscriptCardStatus(cardB, "Approved");
  assert.equal(cardB.getAttribute("data-t3-card-openable"), "false");
  cardB.click();
  assert.equal(opened.length, 0, "status-updated Approved card must not dispatch on click");

  // Case 3: Card transitioning from Open -> Approved via React-only fiber change must not dispatch on first click.
  const rowC = doc.createElement("div");
  const preC = doc.createElement("pre");
  preC.setAttribute("data-tool-result", "true");
  preC.setAttribute("data-tool-name", "request_approval");
  preC.__reactProps$r6 = {
    toolName: "request_approval",
    result: { approval_id: "moa-term-3", title: "Rotate secret", status: "pending" },
  };
  preC.textContent = "approval";
  rowC.appendChild(preC);
  root.appendChild(rowC);

  enhanceTranscriptContainer(root, { doc, onOpenItem: (p) => opened.push(p) });
  const cardC = rowC.querySelector("[data-t3-transcript-card]");
  assert.equal(cardC.getAttribute("data-t3-card-status"), "Open");
  preC.__reactProps$r6 = {
    toolName: "request_approval",
    result: { approval_id: "moa-term-3", title: "Rotate secret", status: "approved" },
  };
  cardC.click();
  assert.equal(opened.length, 0, "React-only transition to Approved must not dispatch on click");
  const updatedCardC = rowC.querySelector("[data-t3-transcript-card]");
  assert.equal(updatedCardC.getAttribute("data-t3-card-status"), "Approved");
  assert.equal(updatedCardC.getAttribute("data-t3-card-openable"), "false");
});

test("R14: unchanged collapsed row without data-tool-name does not replace card on repeated scans", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const row = doc.createElement("div");
  const toggle = doc.createElement("button");
  toggle.setAttribute("aria-expanded", "false");
  toggle.textContent = "Tool call";
  toggle.__reactFiber$r14 = {
    memoizedProps: {
      toolCall: {
        name: "ask_user_question",
        result: { question_id: "moq-plans02", title: "Pick rollout plan", status: "open" },
      },
    },
    return: null,
  };
  row.appendChild(toggle);
  root.appendChild(row);

  const firstCount = enhanceTranscriptContainer(root, { doc });
  assert.equal(firstCount, 1);
  const firstCard = row.querySelector("[data-t3-transcript-card]");
  assert.ok(firstCard);
  assert.equal(firstCard.getAttribute("data-t3-card-id"), "moq-plans02");

  // Subsequent scans on the unchanged row must NOT retire/recreate the card.
  for (let i = 0; i < 5; i += 1) {
    const count = enhanceTranscriptContainer(root, { doc });
    assert.equal(count, 0, `scan ${i + 1} must not replace unchanged Fiber-only collapsed card`);
    assert.strictEqual(row.querySelector("[data-t3-transcript-card]"), firstCard);
  }
});

test("R14: singleton array inside args/input preserves allowIdAndStatus=false and never extracts input IDs", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const row = doc.createElement("div");
  const pre = doc.createElement("pre");
  pre.setAttribute("data-tool-result", "true");
  pre.textContent = "Approval request";
  pre.__reactFiber$r14 = {
    memoizedProps: {
      toolCall: {
        name: "request_approval",
        args: {
          questions: [{ approval_id: "moa-review01", status: "open" }],
        },
        result: { status: "open" },
      },
    },
    return: null,
  };
  row.appendChild(pre);
  root.appendChild(row);

  const opened = [];
  enhanceTranscriptContainer(root, { doc, onOpenItem: (p) => opened.push(p) });
  const card = row.querySelector("[data-t3-transcript-card]");
  if (card) {
    assert.notEqual(
      card.getAttribute("data-t3-card-id"),
      "moa-review01",
      "singleton array inside args must not leak input approval_id",
    );
    card.click();
    assert.equal(opened.length, 0, "ID-less card must not dispatch an unrelated approval open");
  }
});

test("R15: quoted JSON inside question string never overrides outer request ID or supplies missing ID", () => {
  const quoted = JSON.stringify({ question_id: "moq-plans01", status: "open" });

  // 1. Serialized JSON with explicit outer question_id + quoted JSON in `question` string
  const cardWithOuter = detectTranscriptCard(JSON.stringify({
    question_id: "moq-plans02",
    status: "open",
    question: quoted,
  }));
  assert.ok(cardWithOuter);
  assert.equal(cardWithOuter.id, "moq-plans02", "quoted JSON in question string must not override outer question_id");

  // 2. Serialized ID-less outer payload with quoted JSON in `question` string
  const cardIdless = detectTranscriptCard(JSON.stringify({
    status: "open",
    question: quoted,
  }), { toolName: "momento__ask_user_question" });
  assert.ok(cardIdless);
  assert.equal(cardIdless.id, null, "quoted JSON in question string must not fabricate ID on ID-less payload");

  // 3. Real nested `question` plain object still extracts its structured ID
  const cardNestedObj = detectTranscriptCard(JSON.stringify({
    question: { id: "moq-plans02", title: "Pick rollout plan", status: "open" },
  }));
  assert.ok(cardNestedObj);
  assert.equal(cardNestedObj.id, "moq-plans02");

  // 4. Live React Fiber object with quoted JSON in `question` string
  const doc = makeFakeDoc();
  const root = doc.createElement("div");
  const row1 = doc.createElement("div");
  const btn1 = doc.createElement("button");
  btn1.setAttribute("aria-expanded", "false");
  btn1.textContent = "momento__ask_user_question · Compare plans";
  btn1.__reactFiber$r15a = {
    memoizedProps: {
      toolCall: {
        name: "momento__ask_user_question",
        result: { question_id: "moq-plans02", status: "open", question: quoted },
      },
    },
    return: null,
  };
  row1.appendChild(btn1);
  root.appendChild(row1);

  const row2 = doc.createElement("div");
  const btn2 = doc.createElement("button");
  btn2.setAttribute("aria-expanded", "false");
  btn2.textContent = "momento__ask_user_question · ID-less quoted";
  btn2.__reactFiber$r15b = {
    memoizedProps: {
      toolCall: {
        name: "momento__ask_user_question",
        result: { status: "open", question: quoted },
      },
    },
    return: null,
  };
  row2.appendChild(btn2);
  root.appendChild(row2);

  enhanceTranscriptContainer(root, { doc });
  const c1 = row1.querySelector("[data-t3-transcript-card]");
  const c2 = row2.querySelector("[data-t3-transcript-card]");
  assert.ok(c1);
  assert.equal(c1.getAttribute("data-t3-card-id"), "moq-plans02");
  assert.ok(c2);
  assert.equal(c2.getAttribute("data-t3-card-id") || null, null);
});

const r1Question = {
  schema: "t3.card.v1", kind: "question", title: "Choose region", status: "pending",
  id: "moq-east", toolName: "momento__ask_user_question",
};

test("R1: an injected raw toggle never changes the observer's wrapper lookup", async () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("section");
  const row = root.appendChild(doc.createElement("div"));
  row.setAttribute("data-timeline-row-id", "expanded");
  row.__reactProps$test = { workEntry: {
    projectedItem: { item: { type: "dynamic_tool", output: { structuredContent: r1Question } } },
  } };
  const button = row.appendChild(doc.createElement("button"));
  button.setAttribute("aria-expanded", "true");
  const raw = row.appendChild(doc.createElement("pre"));
  raw.textContent = "Tool result";
  let rescan;
  class Observer {
    constructor(callback) { rescan = callback; }
    observe() {}
    disconnect() {}
  }
  const stop = startTranscriptCardObserver({ root, doc, MutationObserverImpl: Observer });
  try {
    const first = root.querySelector("[data-t3-transcript-card]");
    assert.equal(first.getAttribute("data-t3-card-id"), r1Question.id);
    const toggle = root.querySelector("[data-t3-card-raw-toggle]");
    assert.ok(toggle);
    for (const action of [() => {}, () => toggle.click(), () => toggle.click()]) {
      action();
      rescan([{ type: "attributes", target: button, attributeName: "aria-expanded" }]);
      await Promise.resolve();
      assert.equal(root.querySelector("[data-t3-transcript-card]") === first, true);
      assert.equal(root.querySelectorAll("[data-t3-card-host]").length, 1);
      assert.equal(root.querySelector("[data-t3-card-raw-toggle]") === toggle, true);
    }
  } finally {
    stop();
  }
});

test("R1: prose and two sibling parts never share a card or an open action", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("section");
  const row = root.appendChild(doc.createElement("div"));
  row.setAttribute("data-message-role", "assistant");
  const parts = [
    { type: "text", text: "A normal code sample." },
    { type: "momento_card", data: r1Question },
    { type: "momento_card", data: { ...r1Question, id: "moq-west" } },
  ];
  const parent = { memoizedProps: { message: { parts } } };
  const boxes = parts.map(part => {
    const box = row.appendChild(doc.createElement("div"));
    const node = box.appendChild(doc.createElement(part.type === "text" ? "pre" : "button"));
    if (part.data) node.setAttribute("aria-expanded", "false");
    node.textContent = part.text ?? part.data.title;
    node.__reactFiber$test = { memoizedProps: { part }, return: parent };
    return box;
  });
  const opened = [];
  enhanceTranscriptContainer(root, { doc, onOpenItem: item => opened.push(item.id) });
  assert.equal(boxes[0].querySelector("pre").hidden, undefined);
  assert.equal(boxes[0].querySelector("[data-t3-card-host]") === null, true);
  for (const box of boxes.slice(1)) box.querySelector("[data-t3-transcript-card]").click();
  assert.deepEqual(opened, ["moq-east", "moq-west"]);
});

test("R1: terminal envelopes resist stale pending questions and approvals across scans", () => {
  for (const [kind, status, expected] of [
    ["question", "answered", "Answered"], ["approval", "approved", "Approved"],
    ["approval", "denied", "Declined"], ["approval", "expired", "Expired"],
    ["question", "cancelled", "Closed"],
  ]) {
    const doc = makeFakeDoc();
    const root = doc.createElement("section");
    const node = root.appendChild(doc.createElement("pre"));
    const id = kind === "approval" ? "moa-east" : r1Question.id;
    const data = { ...r1Question, id, kind, status };
    node.__reactProps$test = { structuredContent: data };
    const liveState = { regularQuestions: [{ id }], momentoApprovals: [{ id, status: "pending" }] };
    const options = { doc, liveState, onOpenItem: () => assert.fail("opened terminal card") };
    assert.equal(resolveCardStatus(detectTranscriptCard("", node.__reactProps$test), liveState), expected);
    enhanceTranscriptContainer(root, options);
    const button = root.querySelector("[data-t3-transcript-card]");
    for (const stale of [liveState, { resolvedStatuses: new Map([[id, "open"]]) }]) {
      enhanceTranscriptContainer(root, { ...options, liveState: stale });
      assert.equal(button.getAttribute("data-t3-card-status"), expected);
      assert.equal(button.getAttribute("data-t3-card-openable"), "false");
      button.click();
    }
  }
});

test("mo-t4owa4: stream prose is inert and one frame processes all changed tool rows", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("section");
  const frames = new Map();
  let id = 0;
  doc.defaultView = {
    requestAnimationFrame(cb) { frames.set(++id, cb); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  let deliver;
  let disconnected = false;
  class Observer {
    constructor(cb) { deliver = cb; }
    observe() {}
    disconnect() { disconnected = true; }
  }
  const rows = ["stable", "one", "two"].map(key => {
    const row = root.appendChild(doc.createElement("article"));
    row.setAttribute("data-timeline-row-id", key);
    return row.appendChild(doc.createElement("pre"));
  });
  const prose = root.appendChild(doc.createElement("p"));
  let reads = 0;
  Object.defineProperty(rows[0], "__reactFiber$stable", {
    enumerable: true, get() { reads++; return { memoizedProps: {} }; },
  });
  const stop = startTranscriptCardObserver({ root, doc, MutationObserverImpl: Observer });
  assert.ok(reads > 0);
  reads = 0;
  const text = parentNode => ({ type: "characterData", target: { parentNode } });
  deliver([text(prose), { type: "childList", target: prose, addedNodes: [{ nodeType: 3 }], removedNodes: [] }]);
  assert.equal(frames.size, 0);
  for (const pre of rows.slice(1)) {
    const key = pre.parentNode.getAttribute("data-timeline-row-id");
    pre.textContent = JSON.stringify({ question_id: "moq-" + key, title: "Choose " + key });
    deliver([text(pre)]);
    deliver([{ type: "attributes", target: pre, attributeName: "data-tool-name" }]);
  }
  assert.equal(id, 1);
  const flush = frames.get(1);
  frames.clear();
  flush();
  assert.equal(reads, 0, "unchanged row Fiber must not be traversed");
  const cards = root.querySelectorAll("[data-t3-transcript-card]");
  assert.deepEqual(cards.map(card => card.getAttribute("data-t3-card-id")), ["moq-one", "moq-two"]);
  deliver([text(cards[0]), { type: "childList", target: rows[1].parentNode,
    addedNodes: [cards[0].closest("[data-t3-card-host]")], removedNodes: [] }]);
  assert.equal(frames.size, 0, "own writes do not trigger another frame");
  deliver([text(rows[0])]);
  const late = frames.get(2);
  stop();
  assert.equal(disconnected, true);
  assert.equal(frames.size, 0);
  late();
  notifyTranscriptCardsLiveStateChanged();
  assert.equal(reads, 0);
});

for (const mutation of ["childList", "characterData", "attributes"]) {
  test(`mo-t4owa4: ${mutation} on a sibling reveals a reused tool button's new Fiber`, () => {
    const doc = makeFakeDoc();
    const root = doc.createElement("section");
    const frames = [];
    doc.defaultView = { requestAnimationFrame(cb) { return frames.push(cb); } };
    let deliver;
    class Observer {
      constructor(cb) { deliver = cb; }
      observe(_root, options) { assert.ok(options.attributeFilter.includes("aria-label")); }
      disconnect() {}
    }
    const row = root.appendChild(doc.createElement("div"));
    row.setAttribute("data-timeline-row-id", "collapse0");
    const button = row.appendChild(doc.createElement("button"));
    button.setAttribute("aria-expanded", "false");
    button.textContent = "Tool details";
    const label = row.appendChild(doc.createElement("span"));
    label.textContent = "Reading file";
    const fiber = toolCall => ({ memoizedProps: {}, return: { memoizedProps: { toolCall } } });
    button.__reactFiber$reuse = fiber({ name: "read_file", output: "read" });
    const other = root.appendChild(doc.createElement("div"));
    other.setAttribute("data-timeline-row-id", "untouched");
    let reads = 0;
    Object.defineProperty(other.appendChild(doc.createElement("pre")), "__reactFiber$stable", {
      enumerable: true, get() { reads++; return { memoizedProps: {} }; },
    });
    const stop = startTranscriptCardObserver({ root, doc, MutationObserverImpl: Observer });
    try {
      assert.equal(root.querySelector("[data-t3-transcript-card]"), null);
      assert.ok(reads > 0);
      reads = 0;
      button.__reactFiber$reuse = fiber({
        name: "momento__ask_user_question",
        output: JSON.stringify({ question_id: "moq-reuse99", question: "Continue the review?" }),
      });
      if (mutation === "childList") {
        label.remove();
        const next = row.appendChild(doc.createElement("span"));
        next.textContent = "Waiting for an answer";
        deliver([
          { type: mutation, target: row, removedNodes: [label], addedNodes: [] },
          { type: mutation, target: row, removedNodes: [], addedNodes: [next] },
        ]);
      } else if (mutation === "characterData") {
        label.textContent = "Waiting for an answer";
        deliver([{ type: mutation, target: { parentNode: label } }]);
      } else {
        label.setAttribute("aria-label", "Waiting for an answer");
        deliver([{ type: mutation, target: label, attributeName: "aria-label" }]);
      }
      assert.equal(frames.length, 1);
      frames.shift()();
      assert.equal(row.querySelector("button[aria-expanded]"), button);
      assert.deepEqual(row.querySelectorAll("[data-t3-transcript-card]").map(
        card => card.getAttribute("data-t3-card-id"),
      ), ["moq-reuse99"]);
      assert.equal(reads, 0, "unrelated rows must not be rescanned");
    } finally {
      stop();
    }
  });
}

test("mo-t4owa4: a pane live-state change stays local and a global resolution still reaches both panes", () => {
  const doc = makeFakeDoc();
  const reads = [];
  const stops = ["env:a", "env:b"].map(chatKey => startTranscriptCardObserver({
    root: doc.createElement("section"), doc, chatKey, MutationObserverImpl: null,
    getLiveState() { reads.push(chatKey); return null; },
  }));
  try {
    reads.length = 0;
    notifyTranscriptCardsLiveStateChanged("env:a");
    assert.deepEqual(reads, ["env:a"]);
    notifyTranscriptCardsLiveStateChanged();
    assert.deepEqual(reads, ["env:a", "env:a", "env:b"]);
  } finally {
    stops.forEach(stop => stop());
  }
});

test("mo-b872l4: canonical scoped keys deduplicate encoded T3 links and preserve cross-environment children", () => {
  const parent = { parent_thread_key: "east:main", thread_link: "t3-thread://v2/east/%6Dain" };
  assert.deepEqual(normaliseQuestionBlockMetadata(parent).links.map(link => link.label), ["Orchestrator"]);
  const child = { ...parent, thread_link: "t3-thread://v2/west/main" };
  assert.deepEqual(normaliseQuestionBlockMetadata(child).links.map(link => link.label), ["Orchestrator", "Subthread"]);
});
