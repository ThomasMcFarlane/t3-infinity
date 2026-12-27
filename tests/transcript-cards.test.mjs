import test from "node:test";
import assert from "node:assert/strict";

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

  const denied = detectTranscriptCard("Approval denied for agent-resource raise to 16GiB");
  assert.ok(denied);
  assert.equal(denied.kind, "approval");
  assert.equal(denied.status, "Declined");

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
  observerCb();

  assert.equal(foundEl, card);
  assert.equal(disconnected, true);
  assert.equal(clearedTimeout, true);
  assert.equal(card.getAttribute("data-t3-card-highlighted"), "true");
  assert.equal(card.classList.contains("t3-transcript-card--highlight"), true);
  assert.deepEqual(card._scrolledIntoView, { behavior: "smooth", block: "center" });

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
  assert.equal(requests[0].id, "widget-attention:momento-feed");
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
    assert.notEqual(jumps[0].id, "widget-attention:momento-feed");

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
