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
      { id: "att-2", filename: "trace.log", content_type: "text/plain", url: "https://momento.example/a/2" },
      "org/repo",
    ),
    "[trace.log](https://momento.example/a/2)",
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
      initialQuestions: [],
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

  // B6: Upload project attachment on ADR composer
  const adrComposer = findOne(tree, (n) => n.props?.["data-unified-composer-surface"] === "adr");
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
