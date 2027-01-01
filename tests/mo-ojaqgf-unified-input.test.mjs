import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { renderUnifiedCardComposer } from "../src/native-bottom-pill.mjs";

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
    micBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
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
  attachBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(fileInputRef.current.clicked, true);

  const fileInput = findOne(tree, (n) => n.type === "input" && n.props?.type === "file");
  fileInput.props.onChange({ target: { files: [{ name: "a.png" }], value: "fakepath" } });
  assert.equal(attached.length, 1);

  const retryBtn = findOne(tree, (n) => n.props?.title === "Retry upload");
  retryBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  assert.equal(retried.localId, "e1");

  const removeBtns = findNodes(tree, (n) => n.props?.title === "Remove attachment");
  removeBtns[0].props.onClick({ preventDefault() {}, stopPropagation() {} });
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

test("native-bottom-pill.mjs routes Questions, Approvals, ADRs, Ready for Test, and MDR comments through renderUnifiedCardComposer", () => {
  const src = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
  assert.match(src, /surface:\s*renderTab === "ready_for_test" \? "ready_for_test" : "question"/);
  assert.match(src, /surface:\s*"approval"/);
  assert.match(src, /surface:\s*"adr"/);
  assert.match(src, /surface:\s*"markdown_review"/);
  assert.doesNotMatch(src, /jsx\("input",\s*\{\s*type:\s*"text",\s*className:\s*"mo-ap-input",\s*"data-t3-approval-reason"/);
  assert.doesNotMatch(src, /jsx\("textarea",\s*\{\s*id:\s*`mo-adr-comment-\$\{adr\.id\}`/);
});

test("native-bottom-pill.css defines unified composer rules without thick left accent borders", () => {
  const css = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");
  assert.match(css, /\.mo-unified-composer/);
  assert.match(css, /\.mo-composer-chip-progress/);
  assert.doesNotMatch(css, /\.mo-unified-composer[^}]*border-left:\s*[34]px/s);
});
