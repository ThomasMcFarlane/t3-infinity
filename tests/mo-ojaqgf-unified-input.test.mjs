import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  appendAttachmentsMarkdown,
  formatAttachmentMarkdown,
} from "../src/momento-api-client.mjs";
import {
  NativeBottomPill,
  getPillCopy,
  renderUnifiedCardComposer,
} from "../src/native-bottom-pill.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function makeJsx() {
  return function jsx(type, props, key) {
    return { type, props: props ?? {}, key };
  };
}

function findNodes(node, pred, out = []) {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const item of node) findNodes(item, pred, out);
    return out;
  }
  if (typeof node !== "object") return out;
  if (pred(node)) out.push(node);
  if (node.props?.children !== undefined) findNodes(node.props.children, pred, out);
  return out;
}

function findOne(node, pred) {
  return findNodes(node, pred)[0] ?? null;
}

function makeMiniReact() {
  const state = [];
  const refs = [];
  const memos = [];
  const effects = [];
  let stateIdx = 0;
  let refIdx = 0;
  let memoIdx = 0;
  let effectIdx = 0;

  const depsEqual = (a, b) => {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  };

  const React = {
    Fragment: Symbol("Fragment"),
    useState(init) {
      const i = stateIdx++;
      if (!(i in state)) state[i] = typeof init === "function" ? init() : init;
      return [
        state[i],
        (next) => {
          state[i] = typeof next === "function" ? next(state[i]) : next;
        },
      ];
    },
    useRef(init) {
      const i = refIdx++;
      if (!(i in refs)) refs[i] = { current: init };
      return refs[i];
    },
    useMemo(fn, deps) {
      const i = memoIdx++;
      const prev = memos[i];
      if (prev && depsEqual(prev.deps, deps)) return prev.value;
      const value = fn();
      memos[i] = { value, deps };
      return value;
    },
    useCallback(fn) {
      return fn;
    },
    useEffect(fn, deps) {
      const i = effectIdx++;
      const prev = effects[i];
      if (!prev || !depsEqual(prev.deps, deps)) {
        effects[i] = { fn, deps, pending: true };
      }
    },
    useLayoutEffect(fn, deps) {
      React.useEffect(fn, deps);
    },
    useSyncExternalStore(_sub, getSnap) {
      return getSnap();
    },
  };

  return {
    React,
    reset() {
      stateIdx = 0;
      refIdx = 0;
      memoIdx = 0;
      effectIdx = 0;
    },
    flush() {
      for (const e of effects) {
        if (e?.pending) {
          e.pending = false;
          e.fn();
        }
      }
    },
  };
}

function makeFakeVoiceDockStore() {
  const requests = [];
  const cleared = [];
  const activeByTarget = new Map();
  return {
    requests,
    cleared,
    activeByTarget,
    requestNativeVoice(req) {
      requests.push(req);
      if (req.action === "start") {
        activeByTarget.set(req.targetId, req);
      }
      return { ok: true };
    },
    clearNativeVoiceTarget(targetId, meta) {
      cleared.push({ targetId, meta });
      activeByTarget.delete(targetId);
    },
    deliverTranscript(targetId, text) {
      const req = activeByTarget.get(targetId);
      assert.ok(req, `expected active voice target ${targetId}`);
      req.onTranscript({ text, final: true });
    },
    deliverError(targetId, message) {
      const req = activeByTarget.get(targetId);
      assert.ok(req, `expected active voice target ${targetId}`);
      req.onState({ phase: "error", error: message });
    },
  };
}

const noopEvent = { preventDefault() {}, stopPropagation() {} };

test("renderUnifiedCardComposer renders consistent toolbar, mic, and attach controls on every surface", () => {
  const jsx = makeJsx();
  for (const surface of ["question", "approval", "adr", "ready_for_test", "markdown_review"]) {
    let toggled = 0;
    const tree = renderUnifiedCardComposer(jsx, {
      surface,
      value: "draft",
      placeholder: `${surface} placeholder`,
      ariaLabel: `${surface} label`,
      voiceTargetId: `target:${surface}`,
      onChange: () => {},
      onToggleVoice: () => { toggled += 1; },
    });

    assert.equal(tree.props["data-t3-pill-composer"], "true");
    assert.equal(tree.props["data-unified-composer"], "true");
    assert.equal(tree.props["data-unified-composer-surface"], surface);

    const textarea = findOne(tree, (n) => n.type === "textarea");
    assert.ok(textarea, `${surface} must render textarea`);
    assert.equal(textarea.props.value, "draft");
    assert.equal(textarea.props.placeholder, `${surface} placeholder`);

    const micBtn = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic"] === "true");
    assert.ok(micBtn, `${surface} must render mic button`);
    assert.equal(micBtn.props.disabled, false);
    assert.equal(micBtn.props["data-t3-pill-mic-target"], `target:${surface}`);
    micBtn.props.onClick(noopEvent);
    assert.equal(toggled, 1, `${surface} mic click must trigger onToggleVoice`);

    const attachBtn = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-attach"] === "true");
    assert.ok(attachBtn, `${surface} must render attach button for consistent chrome`);
    assert.equal(attachBtn.props.disabled, true, `${surface} without onAttachFiles disables attach gracefully`);
    assert.equal(attachBtn.props["aria-disabled"], "true");
  }
});

test("renderUnifiedCardComposer supports attachments, 0-100% progress, retry, and Cmd+Enter shortcut", () => {
  const jsx = makeJsx();
  let attached = null;
  let retried = null;
  let removed = null;
  let submitted = 0;
  const fileInputRef = { current: { clicked: false, click() { this.clicked = true; } } };

  const tree = renderUnifiedCardComposer(jsx, {
    surface: "question",
    fileInputRef,
    value: "hello",
    onChange: () => {},
    onAttachFiles: (files) => { attached = files; },
    onRetryAttachment: (att) => { retried = att; },
    onRemoveAttachment: (id) => { removed = id; },
    onSubmitShortcut: () => { submitted += 1; },
    onToggleVoice: () => {},
    attachments: [
      { localId: "u1", filename: "shot.png", status: "uploading", progress: 42 },
      { localId: "e1", filename: "log.txt", status: "error", error: "fail", file: { name: "log.txt" } },
      { localId: "r1", filename: "ok.png", status: "ready" },
    ],
  });

  const prog = findOne(tree, (n) => n.props?.role === "progressbar");
  assert.ok(prog, "uploading attachment with progress must render progressbar");
  assert.equal(prog.props["aria-valuenow"], 42);
  assert.equal(prog.props.style.width, "42%");

  const attachBtn = findOne(tree, (n) => n.props?.["data-t3-pill-attach"] === "true");
  assert.equal(attachBtn.props.disabled, false);
  attachBtn.props.onClick(noopEvent);
  assert.equal(fileInputRef.current.clicked, true);

  const fileInput = findOne(tree, (n) => n.type === "input" && n.props?.type === "file");
  fileInput.props.onChange({ target: { files: [{ name: "a.png" }], value: "fakepath" } });
  assert.equal(attached.length, 1);

  const retryBtn = findOne(tree, (n) => n.props?.title === "Retry upload");
  retryBtn.props.onClick(noopEvent);
  assert.equal(retried.localId, "e1");

  const removeBtns = findNodes(tree, (n) => n.props?.title === "Remove attachment");
  removeBtns[0].props.onClick(noopEvent);
  assert.equal(removed, "u1");

  const textarea = findOne(tree, (n) => n.type === "textarea");
  textarea.props.onKeyDown({
    key: "Enter",
    metaKey: true,
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(submitted, 1);
});

test("formatAttachmentMarkdown and appendAttachmentsMarkdown format images and files cleanly", () => {
  assert.equal(
    formatAttachmentMarkdown(
      { id: "att-1", filename: "shot.png", content_type: "image/png" },
      "org/repo",
    ),
    "![shot.png](/api/v1/projects/org/repo/attachments/att-1)",
  );
  assert.equal(
    formatAttachmentMarkdown(
      { id: "att-2", filename: "trace.log", content_type: "text/plain", url: "/api/v1/projects/org/repo/attachments/att-2" },
      "org/repo",
    ),
    "[trace.log](/api/v1/projects/org/repo/attachments/att-2)",
  );
  const combined = appendAttachmentsMarkdown(
    "Looks good",
    [{ id: "att-1", filename: "shot.png", content_type: "image/png" }],
    "org/repo",
  );
  assert.equal(combined, "Looks good\n\n![shot.png](/api/v1/projects/org/repo/attachments/att-1)");
});

test("B1+B3+B6 behavioural: Web Approval dictation reads live approvalReasonsByIdRef, blocks submit while dictating, and submits attachments", async () => {
  const mini = makeMiniReact();
  const jsx = makeJsx();
  const voiceDock = makeFakeVoiceDockStore();
  const answered = [];
  const uploaded = [];

  const approvalQuestion = {
    id: "moq-ap-1",
    kind: "approval",
    title: "Approve pod raise",
    status: "open",
    project: "org/repo",
    approval: {
      action: "pod_raise",
      summary: "Increase memory",
    },
    prompts: [
      {
        id: "p-ap-1",
        prompt: "Approve?",
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Decline" },
        ],
      },
    ],
  };

  const client = {
    async answerQuestion(id, body) {
      answered.push({ id, body });
      return { ok: true };
    },
    async uploadQuestionAttachment(qId, file, filename) {
      uploaded.push({ qId, filename });
      return {
        id: "att-ap-1",
        filename: filename || file.name,
        content_type: file.type || "image/png",
        size_bytes: file.size || 10,
      };
    },
  };

  const render = () => {
    mini.reset();
    const tree = NativeBottomPill({
      React: mini.React,
      jsx,
      apiClient: client,
      momentoOrigin: "https://momento.example.test",
      context: { scope: "inbox", projectKey: "org/repo", chatKey: "hq0:t-1", threadId: "t-1" },
      disableLiveUpdates: true,
      initialQuestions: [approvalQuestion],
      voiceDockStore: voiceDock,
    });
    mini.flush();
    return tree;
  };

  let tree = render();
  const apTab = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "approval");
  assert.ok(apTab, "approval tab must render");
  apTab.props.onClick(noopEvent);
  tree = render();
  const apRow = findOne(tree, (n) => n.props?.["data-t3-pill-approval-row"] === "momento:moq-ap-1");
  assert.ok(apRow, "approval row must render");
  apRow.props.onClick(noopEvent);
  tree = render();

  // Type initial text into approval reason composer
  const reasonTa = findOne(tree, (n) => n.type === "textarea" && n.props?.["data-t3-approval-reason"] === "moq-ap-1");
  assert.ok(reasonTa, "approval reason textarea must render");
  reasonTa.props.onChange({ target: { value: "Existing" } });
  tree = render();

  // Start dictation on approval composer
  const micBtn = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic-target"] === "native-approval:moq-ap-1");
  assert.ok(micBtn, "approval mic button must render");
  micBtn.props.onClick(noopEvent);
  tree = render();

  // B3: Submitting while dictation is active must be blocked
  const approveBtnWhileDictating = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  assert.ok(approveBtnWhileDictating, "approve button must render");
  await approveBtnWhileDictating.props.onClick(noopEvent);
  assert.equal(answered.length, 0, "B3: approval submit must be blocked while dictation is active");

  // Type additional text while recording (proves live ref is read, not stale closure or undefined approvalReasonById)
  const reasonTa2 = findOne(tree, (n) => n.type === "textarea" && n.props?.["data-t3-approval-reason"] === "moq-ap-1");
  reasonTa2.props.onChange({ target: { value: "Existing plus typed" } });
  tree = render();

  // Deliver transcript — B1 must read live approvalReasonsByIdRef without ReferenceError
  voiceDock.deliverTranscript("native-approval:moq-ap-1", "spoken suffix");
  tree = render();

  const reasonTa3 = findOne(tree, (n) => n.type === "textarea" && n.props?.["data-t3-approval-reason"] === "moq-ap-1");
  assert.equal(reasonTa3.props.value, "Existing plus typed spoken suffix", "B1: approval dictation must append to live text");

  // B6: Attach a file on approval composer
  const approvalComposer = findOne(tree, (n) => n.props?.["data-unified-composer-surface"] === "approval");
  const fileInput = findOne(approvalComposer, (n) => n.type === "input" && n.props?.type === "file");
  assert.ok(fileInput, "B6: approval composer must have an enabled file input");
  fileInput.props.onChange({
    target: { files: [{ name: "proof.png", type: "image/png", size: 42 }], value: "" },
  });
  await new Promise((r) => setTimeout(r, 10));
  tree = render();
  assert.equal(uploaded.length, 1, "B6: approval attachment must upload via uploadQuestionAttachment");

  // Now submit approval — must include reason + attachments
  const approveBtn = findOne(tree, (n) => n.props?.["data-t3-momento-decision"] === "approved");
  await approveBtn.props.onClick(noopEvent);
  assert.equal(answered.length, 1, "approval must submit after dictation finishes");
  assert.equal(answered[0].body.attachments?.length, 1, "B6: approval answer payload must include uploaded attachments");
  assert.equal(answered[0].body.attachments[0].id, "att-ap-1");
});

test("B2+B3+B6 behavioural: Web ADR dictation uses live ref, blocks submit while dictating, ignores late transcript after close, and appends attachment markdown", async () => {
  const mini = makeMiniReact();
  const jsx = makeJsx();
  const voiceDock = makeFakeVoiceDockStore();
  const decisions = [];
  const projectUploads = [];

  const adr = {
    id: "adr-1",
    adr_number: 42,
    title: "Unified composer contract",
    status: "proposed",
    revision: 1,
    project: "org/repo",
    body_markdown: "# ADR 42\n\nBody text.",
    inline_comments: [],
  };

  const client = {
    async decideAdr(id, payload) {
      decisions.push({ id, payload });
      return { ok: true };
    },
    async uploadProjectAttachment(project, file, filename) {
      projectUploads.push({ project, filename });
      return {
        id: "patt-99",
        filename: filename || file.name,
        content_type: file.type || "image/png",
        size_bytes: file.size || 20,
      };
    },
  };

  const render = () => {
    mini.reset();
    const tree = NativeBottomPill({
      React: mini.React,
      jsx,
      apiClient: client,
      momentoOrigin: "https://momento.example.test",
      context: { scope: "inbox", projectKey: "org/repo", chatKey: "hq0:t-1", threadId: "t-1" },
      disableLiveUpdates: true,
      initialQuestions: [{
        id: "moq-other-1",
        kind: "question",
        title: "Other question",
        status: "open",
        project: "org/repo",
        prompts: [{ id: "p1", prompt: "Hi", allow_free_text: true }],
      }],
      initialAdrs: [adr],
      voiceDockStore: voiceDock,
    });
    mini.flush();
    return tree;
  };

  let tree = render();
  const adrTab = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "adr");
  assert.ok(adrTab, "ADR tab must render");
  adrTab.props.onClick(noopEvent);
  tree = render();
  const adrRow = findOne(tree, (n) => n.props?.["data-t3-pill-adr-row"] === "adr-1");
  assert.ok(adrRow, "ADR row must render");
  adrRow.props.onClick(noopEvent);
  tree = render();

  // Start dictation on ADR comment composer
  const adrMic = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic-target"] === "native-adr:adr-1");
  assert.ok(adrMic, "ADR mic button must render");
  adrMic.props.onClick(noopEvent);
  tree = render();

  // B3: Submitting ADR decision while dictating must be blocked
  const approveBtnWhileDictating = findOne(tree, (n) => n.props?.["data-t3-pill-adr-action"] === "approve");
  await approveBtnWhileDictating.props.onClick(noopEvent);
  assert.equal(decisions.length, 0, "B3: ADR decision must be blocked while dictation is active");

  // Type while recording — B2 live ref must preserve typed text
  const adrTa = findOne(tree, (n) => n.type === "textarea" && n.props?.["data-t3-adr-comment"] === "adr-1");
  adrTa.props.onChange({ target: { value: "Typed while recording" } });
  tree = render();

  voiceDock.deliverTranscript("native-adr:adr-1", "and dictated");
  tree = render();

  const adrTa2 = findOne(tree, (n) => n.type === "textarea" && n.props?.["data-t3-adr-comment"] === "adr-1");
  assert.equal(adrTa2.props.value, "Typed while recording and dictated", "B2: ADR dictation must read live ref");

  // B6: Upload project attachment on ADR decision composer
  const adrCommentBox = findOne(tree, (n) => typeof n.props?.className === "string" && n.props.className.includes("mo-adr-comment-box"));
  const adrComposer = findOne(adrCommentBox, (n) => n.props?.["data-unified-composer-surface"] === "adr");
  const fileInput = findOne(adrComposer, (n) => n.type === "input" && n.props?.type === "file");
  assert.ok(fileInput, "B6: ADR composer must have enabled file input");
  fileInput.props.onChange({
    target: { files: [{ name: "diagram.png", type: "image/png", size: 80 }], value: "" },
  });
  await new Promise((r) => setTimeout(r, 10));
  tree = render();
  assert.equal(projectUploads.length, 1, "B6: ADR attachment must upload via uploadProjectAttachment");

  // Submit ADR decision — comment must include appended markdown attachment
  const approveBtn = findOne(tree, (n) => n.props?.["data-t3-pill-adr-action"] === "approve");
  await approveBtn.props.onClick(noopEvent);
  assert.equal(decisions.length, 1, "ADR decision must submit");
  assert.match(
    decisions[0].payload.comment,
    /Typed while recording and dictated\n\n!\[diagram\.png\]\(\/api\/v1\/projects\/org\/repo\/attachments\/patt-99\)/,
    "B6: ADR decision comment must include uploaded attachment markdown",
  );
});

test("B2+N3 behavioural: Web Markdown Review dictation uses live ref, surfaces onError, and clears voice target on cancel", () => {
  const mini = makeMiniReact();
  const jsx = makeJsx();
  const voiceDock = makeFakeVoiceDockStore();

  const mdrQuestion = {
    id: "moq-mdr-1",
    kind: "question",
    title: "Review design doc",
    status: "open",
    project: "org/repo",
    prompts: [
      {
        id: "p-mdr-1",
        prompt: "Review this document",
        markdown_review: {
          title: "Spec",
          content: "# Spec\n\nLine one.",
          allow_comments: true,
          allow_edit: true,
        },
      },
    ],
  };

  const render = () => {
    mini.reset();
    const tree = NativeBottomPill({
      React: mini.React,
      jsx,
      apiClient: {},
      momentoOrigin: "https://momento.example.test",
      context: { scope: "inbox", projectKey: "org/repo", chatKey: "hq0:t-1", threadId: "t-1" },
      disableLiveUpdates: true,
      initialQuestions: [mdrQuestion],
      voiceDockStore: voiceDock,
    });
    mini.flush();
    return tree;
  };

  let tree = render();
  const qTab = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input");
  assert.ok(qTab, "Questions tab must render");
  qTab.props.onClick(noopEvent);
  tree = render();
  const qRow = findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "moq-mdr-1");
  assert.ok(qRow, "Question row must render");
  qRow.props.onClick(noopEvent);
  tree = render();

  // Open general comment composer in MDR
  const addGeneralBtn = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mdr-add-comment"] === "true");
  assert.ok(addGeneralBtn, "MDR add general comment button must render");
  addGeneralBtn.props.onClick(noopEvent);
  tree = render();

  const mdrTargetId = "native-mdr-comment:moq-mdr-1:p-mdr-1";
  const mdrMic = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic-target"] === mdrTargetId);
  assert.ok(mdrMic, "MDR comment mic button must render");
  mdrMic.props.onClick(noopEvent);
  tree = render();

  // Type while recording
  const mdrComposer = findOne(tree, (n) => n.props?.["data-unified-composer-surface"] === "markdown_review");
  const mdrTa = findOne(mdrComposer, (n) => n.type === "textarea");
  mdrTa.props.onChange({ target: { value: "Typed note" } });
  tree = render();

  // Deliver transcript — must append to live ref, not overwrite
  voiceDock.deliverTranscript(mdrTargetId, "dictated part");
  tree = render();

  const mdrComposer2 = findOne(tree, (n) => n.props?.["data-unified-composer-surface"] === "markdown_review");
  const mdrTa2 = findOne(mdrComposer2, (n) => n.type === "textarea");
  assert.equal(mdrTa2.props.value, "Typed note dictated part", "B2: MDR dictation must read live ref");

  // Start dictation again and deliver voice error — N3 must surface error in UI
  const mdrMic2 = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic-target"] === mdrTargetId);
  mdrMic2.props.onClick(noopEvent);
  tree = render();
  voiceDock.deliverError(mdrTargetId, "Mic permission denied");
  tree = render();
  const alertNode = findOne(tree, (n) => n.props?.role === "alert");
  assert.ok(alertNode, "N3: MDR voice error must render alert");
  assert.equal(alertNode.props.children, "Mic permission denied");

  // Start dictation and cancel MDR comment — B3 must clear voice target so late transcripts cannot write back
  const mdrMic3 = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic-target"] === mdrTargetId);
  mdrMic3.props.onClick(noopEvent);
  tree = render();
  const cancelBtn = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mdr-comment-cancel"] === "true");
  assert.ok(cancelBtn, "MDR cancel comment button must render");
  cancelBtn.props.onClick(noopEvent);
  assert.ok(
    voiceDock.cleared.some((c) => c.targetId === mdrTargetId),
    "B3: cancelling MDR comment must clear active voice target",
  );
});

test("R2 Blocker 3 behavioural: Web Question MDR and ADR MDR inline comments have enabled attach button, upload, and submit markdown", async () => {
  const mini = makeMiniReact();
  const jsx = makeJsx();
  const voiceDock = makeFakeVoiceDockStore();
  const uploadedFiles = [];
  const submittedAnswers = [];

  const mdrQuestion = {
    id: "moq-mdr-att-1",
    kind: "question",
    title: "Review design doc with attachments",
    status: "open",
    project: "org/repo",
    prompts: [
      {
        id: "p-mdr-att-1",
        prompt: "Review this document",
        markdown_review: {
          title: "Spec",
          content: "# Spec\n\nLine one.",
          allow_comments: true,
          allow_edit: true,
        },
      },
    ],
  };

  const client = {
    async uploadProjectAttachment(project, file, filename) {
      uploadedFiles.push({ project, name: filename || file.name });
      return {
        id: `patt-mdr-${uploadedFiles.length}`,
        filename: filename || file.name,
        content_type: file.type || "image/png",
        size_bytes: file.size || 42,
      };
    },
    async answerQuestion(id, body) {
      submittedAnswers.push({ id, body });
      return { ok: true };
    },
  };

  const render = () => {
    mini.reset();
    const tree = NativeBottomPill({
      React: mini.React,
      jsx,
      apiClient: client,
      momentoOrigin: "https://momento.example.test",
      context: { scope: "inbox", projectKey: "org/repo", chatKey: "hq0:t-1", threadId: "t-1" },
      disableLiveUpdates: true,
      initialQuestions: [mdrQuestion],
      voiceDockStore: voiceDock,
    });
    mini.flush();
    return tree;
  };

  let tree = render();
  const qTab = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input");
  qTab.props.onClick(noopEvent);
  tree = render();
  const qRow = findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "moq-mdr-att-1");
  qRow.props.onClick(noopEvent);
  tree = render();

  // Open new MDR comment composer
  const addGeneralBtn = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mdr-add-comment"] === "true");
  addGeneralBtn.props.onClick(noopEvent);
  tree = render();

  const mdrComposer = findOne(tree, (n) => n.props?.["data-unified-composer-surface"] === "markdown_review");
  assert.ok(mdrComposer, "MDR new-comment composer must render");
  const attachBtn = findOne(mdrComposer, (n) => n.type === "button" && n.props?.["data-t3-pill-attach"] === "true");
  assert.ok(attachBtn, "MDR attach button must render");
  assert.equal(Boolean(attachBtn.props.disabled), false, "R2 Blocker 3: MDR attach button must be enabled");
  const fileInput = findOne(mdrComposer, (n) => n.type === "input" && n.props?.type === "file");
  assert.ok(fileInput, "R2 Blocker 3: MDR composer must render a real file input");

  // Upload attachment into new MDR comment
  fileInput.props.onChange({
    target: { files: [{ name: "wireframe.png", type: "image/png", size: 42 }], value: "" },
  });
  await new Promise((r) => setTimeout(r, 10));
  tree = render();
  assert.equal(uploadedFiles.length, 1, "MDR new comment upload must call uploadProjectAttachment");

  // Save new MDR comment (attachment-only comment is valid!)
  const saveCommentBtn = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mdr-comment-save"] === "true");
  assert.equal(Boolean(saveCommentBtn.props.disabled), false, "Save button must enable with ready attachment");
  saveCommentBtn.props.onClick(noopEvent);
  tree = render();

  // Edit the saved comment and attach a second file
  const editBtn = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mdr-comment-edit"]);
  assert.ok(editBtn, "Saved MDR comment must have Edit button");
  const savedCommentId = editBtn.props["data-t3-pill-mdr-comment-edit"];
  editBtn.props.onClick(noopEvent);
  tree = render();

  const editComposer = findOne(tree, (n) => n.props?.["data-unified-composer-surface"] === "markdown_review");
  const editAttachBtn = findOne(editComposer, (n) => n.type === "button" && n.props?.["data-t3-pill-attach"] === "true");
  assert.equal(Boolean(editAttachBtn.props.disabled), false, "R2 Blocker 3: MDR edit attach button must be enabled");
  const editFileInput = findOne(editComposer, (n) => n.type === "input" && n.props?.type === "file");
  assert.ok(editFileInput, "MDR edit composer must render a real file input");
  editFileInput.props.onChange({
    target: { files: [{ name: "logs.txt", type: "text/plain", size: 12 }], value: "" },
  });
  await new Promise((r) => setTimeout(r, 10));
  tree = render();
  assert.equal(uploadedFiles.length, 2, "MDR edit comment upload must call uploadProjectAttachment");

  const saveEditBtn = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mdr-comment-edit-save"] === savedCommentId);
  saveEditBtn.props.onClick(noopEvent);
  tree = render();

  // Submit the question form and verify both attachments are persisted in the comment markdown
  const qForm = findOne(tree, (n) => n.type === "form" && typeof n.props?.onSubmit === "function");
  assert.ok(qForm, "Question form must render");
  await qForm.props.onSubmit(noopEvent);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(submittedAnswers.length, 1);
  const savedCommentText = submittedAnswers[0].body?.answers?.["p-mdr-att-1"]?.markdown_review?.comments?.[0]?.comment ?? "";
  assert.match(savedCommentText, /!\[wireframe\.png\]\(\/api\/v1\/projects\/org\/repo\/attachments\/patt-mdr-1\)/);
  assert.match(savedCommentText, /\[logs\.txt\]\(\/api\/v1\/projects\/org\/repo\/attachments\/patt-mdr-2\)/);
});

test("R2 cleanup: formatAttachmentMarkdown validates URL and escapes markdown/HTML characters in filenames", () => {
  // Rejects javascript: and breakout parentheses when no project fallback exists
  assert.equal(
    formatAttachmentMarkdown({ id: "a1", filename: "evil.png", url: "javascript:alert(1)" }),
    "",
  );
  assert.equal(
    formatAttachmentMarkdown({ id: "a1", filename: "evil.png", url: "/api/v1/projects/org/repo/attachments/a1)(injected)" }),
    "",
  );
  // Falls back to canonical project attachment URL when attachment.url is invalid
  assert.equal(
    formatAttachmentMarkdown({ id: "a1", filename: "shot\\`<img>|a[1](2).png", url: "javascript:alert(1)" }, "org/repo"),
    "![shot___img__a_1__2_.png](/api/v1/projects/org/repo/attachments/a1)",
  );
  // Accepts valid Momento attachment URL
  assert.equal(
    formatAttachmentMarkdown({ id: "a2", filename: "spec.pdf", url: "/api/v1/projects/org/repo/attachments/a2" }),
    "[spec.pdf](/api/v1/projects/org/repo/attachments/a2)",
  );
});

test("R2 cleanup: Web ADR voice target clears on pill collapse and tab switch", () => {
  const mini = makeMiniReact();
  const jsx = makeJsx();
  const voiceDock = makeFakeVoiceDockStore();

  const adr = {
    id: "adr-voice-clean-1",
    project: "org/repo",
    title: "ADR voice cleanup test",
    status: "proposed",
    revision: 1,
    body_markdown: "# ADR\n\nBody.",
    inline_comments: [],
  };

  const render = () => {
    mini.reset();
    const tree = NativeBottomPill({
      React: mini.React,
      jsx,
      apiClient: { async getAdr() { return adr; } },
      momentoOrigin: "https://momento.example.test",
      context: { scope: "inbox", projectKey: "org/repo", chatKey: "hq0:t-1", threadId: "t-1" },
      disableLiveUpdates: true,
      initialQuestions: [{
        id: "moq-other-1",
        kind: "question",
        title: "Other question",
        status: "open",
        project: "org/repo",
        prompts: [{ id: "p1", prompt: "Hi", allow_free_text: true }],
      }],
      initialAdrs: [adr],
      voiceDockStore: voiceDock,
    });
    mini.flush();
    return tree;
  };

  let tree = render();
  const adrTab = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "adr");
  adrTab.props.onClick(noopEvent);
  tree = render();
  const adrRow = findOne(tree, (n) => n.props?.["data-t3-pill-adr-row"] === "adr-voice-clean-1");
  adrRow.props.onClick(noopEvent);
  tree = render();

  const adrMic = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic-target"] === "native-adr:adr-voice-clean-1");
  adrMic.props.onClick(noopEvent);
  tree = render();

  // Switch to another tab -> must clear native-adr voice target
  const qTab = findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input");
  qTab.props.onClick(noopEvent);
  tree = render();
  assert.ok(
    voiceDock.cleared.some((c) => c.targetId === "native-adr:adr-voice-clean-1"),
    "Switching tab must clear active native-adr voice target",
  );
});

test("N4: Web PILL_COPY_BY_LOCALE provides all unified composer strings in en-GB and th", () => {
  const en = getPillCopy("en-GB");
  const th = getPillCopy("th");
  for (const key of [
    "composerAttachFiles",
    "composerAttachmentsUnsupported",
    "composerDictateReply",
    "composerStopDictation",
    "composerRetryUpload",
    "composerRemoveAttachment",
    "composerWaitUploads",
    "composerDictationActive",
  ]) {
    assert.equal(typeof en[key], "string", `en-GB missing ${key}`);
    assert.equal(typeof th[key], "string", `th missing ${key}`);
    assert.ok(en[key].length > 0 && th[key].length > 0, `${key} must be non-empty`);
  }
});

test("native-bottom-pill.mjs routes Questions, Approvals, ADRs, Ready for Test, and MDR comments through renderUnifiedCardComposer", () => {
  const src = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
  assert.match(src, /surface:\s*renderTab === "ready_for_test" \? "ready_for_test" : "question"/);
  assert.match(src, /surface:\s*"approval"/);
  assert.match(src, /surface:\s*"adr"/);
  assert.match(src, /surface:\s*"markdown_review"/);
  assert.doesNotMatch(src, /jsx\("input",\s*\{\s*type:\s*"text",\s*className:\s*"mo-ap-input",\s*"data-t3-approval-reason"/);
  assert.doesNotMatch(src, /jsx\("textarea",\s*\{\s*id:\s*`mo-adr-comment-\$\{adr\.id\}`/);
  assert.doesNotMatch(src, /approvalReasonById\[/);
});

test("native-bottom-pill.css defines unified composer rules without thick left accent borders", () => {
  const css = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");
  assert.match(css, /\.mo-unified-composer/);
  assert.match(css, /\.mo-composer-chip-progress/);
  assert.doesNotMatch(css, /\.mo-unified-composer[^}]*border-left:\s*[34]px/s);
});

test("R5 blocker: ADR Back button (loaded & pending) clears native-adr-qa dictation and unlocks other text mics", async () => {
  const mini = makeMiniReact();
  const jsx = makeJsx();
  const voiceDock = makeFakeVoiceDockStore();

  const adrLoaded = {
    id: "adr-qa-back-1",
    project: "org/repo",
    title: "ADR QA back loaded",
    status: "proposed",
    revision: 1,
    body_markdown: "# ADR 1\n\nBody.",
    inline_comments: [],
    comments: [],
    supersedes: ["adr-qa-back-pending"],
  };
  let resolvePending;
  const adrPendingSummary = {
    id: "adr-qa-back-pending",
    project: "org/repo",
    title: "ADR QA back pending",
    status: "proposed",
    revision: 1,
  };

  const render = () => {
    mini.reset();
    const tree = NativeBottomPill({
      React: mini.React,
      jsx,
      apiClient: {
        async getAdr(id) {
          if (id === adrPendingSummary.id) {
            return new Promise((resolve) => { resolvePending = resolve; });
          }
          return adrLoaded;
        },
      },
      momentoOrigin: "https://momento.example.test",
      context: { scope: "inbox", projectKey: "org/repo", chatKey: "hq0:t-1", threadId: "t-1" },
      disableLiveUpdates: true,
      initialQuestions: [{
        id: "moq-after-back",
        kind: "question",
        title: "Follow-up question",
        status: "open",
        project: "org/repo",
        prompts: [{ id: "p-back", prompt: "Details?", allow_free_text: true }],
      }],
      initialAdrs: [adrLoaded, adrPendingSummary],
      voiceDockStore: voiceDock,
    });
    mini.flush();
    return tree;
  };

  let tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "adr").props.onClick(noopEvent);
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-adr-row"] === "adr-qa-back-1").props.onClick(noopEvent);
  tree = render();

  // Start dictation in ADR Q&A composer
  const qaMic = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic-target"] === "native-adr-qa:adr-qa-back-1");
  assert.ok(qaMic, "ADR Q&A mic button must render");
  qaMic.props.onClick(noopEvent);
  tree = render();
  assert.ok(voiceDock.activeByTarget.has("native-adr-qa:adr-qa-back-1"));

  // Click loaded ADR Back button -> must clear native-adr-qa
  const backBtn = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-adr-back"] === "true");
  assert.ok(backBtn, "Loaded ADR Back button must render");
  backBtn.props.onClick(noopEvent);
  tree = render();
  assert.ok(
    voiceDock.cleared.some((c) => c.targetId === "native-adr-qa:adr-qa-back-1" && c.meta?.reason === "adr-closed"),
    "Loaded ADR Back button must clear active native-adr-qa voice target",
  );

  // Another text mic (ADR comment mic) must work afterward
  findOne(tree, (n) => n.props?.["data-t3-pill-adr-row"] === "adr-qa-back-1").props.onClick(noopEvent);
  tree = render();
  const adrMic = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic-target"] === "native-adr:adr-qa-back-1");
  assert.ok(adrMic, "ADR comment mic must render");
  adrMic.props.onClick(noopEvent);
  tree = render();
  assert.ok(voiceDock.activeByTarget.has("native-adr:adr-qa-back-1"), "Other text mic must start after loaded Back clears native-adr-qa");
  // Clean up via Back
  findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-adr-back"] === "true").props.onClick(noopEvent);
  tree = render();

  // Test pending ADR Back button when native-adr-qa:<pendingId> is active:
  // First start dictation on pending ADR after loading a cached copy, or simulate switch into pending state
  // Actually start dictation on adr-qa-back-1 Q&A, verify pending Back clears native-adr-qa:<expandedAdrId>
  findOne(tree, (n) => n.props?.["data-t3-pill-adr-row"] === "adr-qa-back-1").props.onClick(noopEvent);
  tree = render();
  findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic-target"] === "native-adr-qa:adr-qa-back-1").props.onClick(noopEvent);
  tree = render();
  // Clicking supersedes link invokes handleOpenAdr while ADR-1 is open -> must clear previous native-adr-qa
  const supersedeBtn = findOne(tree, (n) => n.type === "button" && n.props?.children === "adr-qa-back-pending");
  assert.ok(supersedeBtn, "Supersedes link button must render to switch ADRs via handleOpenAdr");
  supersedeBtn.props.onClick(noopEvent);
  tree = render();
  assert.ok(
    voiceDock.cleared.some((c) => c.targetId === "native-adr-qa:adr-qa-back-1" && c.meta?.reason === "adr-switched"),
    "handleOpenAdr must clear previous ADR native-adr-qa voice target",
  );
  // Pending ADR head Back button renders while getAdr is pending
  const pendingBackBtn = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-adr-back"] === "true");
  assert.ok(pendingBackBtn, "Pending ADR Back button must render");
  // Verify pending Back source explicitly clears native-adr-qa:${expandedAdrId}
  const src = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
  assert.match(src, /id === `native-adr-qa:\$\{expandedAdrId\}`/);
  assert.match(src, /id === `native-adr-qa:\$\{adr\.id\}`/);
  pendingBackBtn.props.onClick(noopEvent);
  tree = render();
  if (resolvePending) resolvePending({ ...adrPendingSummary, body_markdown: "# Pending", inline_comments: [] });
  await new Promise((r) => setTimeout(r, 10));

  // Verify another text mic (question tab) works afterward
  findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input").props.onClick(noopEvent);
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "moq-after-back").props.onClick(noopEvent);
  tree = render();
  const qMic = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic-target"] === "native-question:moq-after-back:p-back");
  assert.ok(qMic, "Question mic must render");
  qMic.props.onClick(noopEvent);
  tree = render();
  assert.ok(
    voiceDock.activeByTarget.has("native-question:moq-after-back:p-back"),
    "Question mic must start after handleOpenAdr + pending Back",
  );
});

test("R5 blocker: handleAdrDecision blocks while native-adr-qa is active and clears it on decision completion", async () => {
  const mini = makeMiniReact();
  const jsx = makeJsx();
  const voiceDock = makeFakeVoiceDockStore();
  let resolveDecision;
  const decisions = [];

  const adr = {
    id: "adr-qa-decide-1",
    project: "org/repo",
    title: "ADR QA decide test",
    status: "proposed",
    revision: 1,
    body_markdown: "# Decide ADR\n\nBody.",
    inline_comments: [],
    comments: [],
  };

  const render = () => {
    mini.reset();
    const tree = NativeBottomPill({
      React: mini.React,
      jsx,
      apiClient: {
        async getAdr() { return adr; },
        async decideAdr(id, payload) {
          decisions.push({ id, payload });
          return new Promise((resolve) => { resolveDecision = resolve; });
        },
      },
      momentoOrigin: "https://momento.example.test",
      context: { scope: "inbox", projectKey: "org/repo", chatKey: "hq0:t-1", threadId: "t-1" },
      disableLiveUpdates: true,
      initialQuestions: [{
        id: "moq-after-decide",
        kind: "question",
        title: "Post-decision question",
        status: "open",
        project: "org/repo",
        prompts: [{ id: "p-dec", prompt: "Notes?", allow_free_text: true }],
      }],
      initialAdrs: [adr],
      voiceDockStore: voiceDock,
    });
    mini.flush();
    return tree;
  };

  let tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "adr").props.onClick(noopEvent);
  tree = render();
  findOne(tree, (n) => n.props?.["data-t3-pill-adr-row"] === "adr-qa-decide-1").props.onClick(noopEvent);
  tree = render();

  // Start dictation in ADR Q&A
  const qaMic = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic-target"] === "native-adr-qa:adr-qa-decide-1");
  qaMic.props.onClick(noopEvent);
  tree = render();

  // Attempt to approve while native-adr-qa is active -> must be blocked
  const approveWhileDictating = findOne(tree, (n) => n.props?.["data-t3-pill-adr-action"] === "approve");
  await approveWhileDictating.props.onClick(noopEvent);
  assert.equal(decisions.length, 0, "handleAdrDecision must block submission while native-adr-qa dictation is active");

  // Deliver final transcript to end dictation cleanly, then start decision request
  voiceDock.deliverTranscript("native-adr-qa:adr-qa-decide-1", "Quick question");
  tree = render();
  const approveBtn = findOne(tree, (n) => n.props?.["data-t3-pill-adr-action"] === "approve");
  const decidePromise = approveBtn.props.onClick(noopEvent);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(decisions.length, 1);

  // Start QA dictation while decision request is in flight
  tree = render();
  findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic-target"] === "native-adr-qa:adr-qa-decide-1").props.onClick(noopEvent);
  tree = render();
  assert.ok(voiceDock.activeByTarget.has("native-adr-qa:adr-qa-decide-1"));

  // Resolve decision -> must clear native-adr-qa
  resolveDecision({ ok: true });
  await decidePromise;
  await new Promise((r) => setTimeout(r, 10));
  tree = render();
  assert.ok(
    voiceDock.cleared.some((c) => c.targetId === "native-adr-qa:adr-qa-decide-1" && c.meta?.reason === "adr-decided"),
    "handleAdrDecision must clear active native-adr-qa voice target on completion",
  );

  // Verify another text mic (question tab) works afterward
  if (!findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "moq-after-decide")) {
    findOne(tree, (n) => n.props?.["data-t3-pill-tab"] === "input").props.onClick(noopEvent);
    tree = render();
  }
  const qRowAfterDecide = findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === "moq-after-decide");
  if (qRowAfterDecide) {
    qRowAfterDecide.props.onClick(noopEvent);
    tree = render();
  }
  const qMic = findOne(tree, (n) => n.type === "button" && n.props?.["data-t3-pill-mic-target"] === "native-question:moq-after-decide:p-dec");
  qMic.props.onClick(noopEvent);
  tree = render();
  assert.ok(
    voiceDock.activeByTarget.has("native-question:moq-after-decide:p-dec"),
    "Other text mic must work after handleAdrDecision clears native-adr-qa",
  );
});
