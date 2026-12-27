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

test("mo-ehbysv R3 #1: collapsed card resolves exact ID from liveState when title uniquely matches", () => {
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
  assert.equal(card.getAttribute("data-t3-card-id"), "moq-exact-42");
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
  assert.equal(card2.getAttribute("data-t3-card-id"), "moq-q-cutover");
  card2.dispatch("click");
  assert.equal(opened[1].kind, "question");
  assert.equal(opened[1].id, "moq-q-cutover");

  const card3 = rowSharedApprovalOnly.querySelector("[data-t3-transcript-card]");
  assert.ok(card3);
  assert.equal(card3.getAttribute("data-t3-transcript-card"), "question");
  assert.equal(card3.getAttribute("data-t3-card-id"), null);
  card3.dispatch("click");
  assert.equal(opened[2].kind, "question");
  assert.equal(opened[2].id, null, "must never adopt unrelated approval ID");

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
