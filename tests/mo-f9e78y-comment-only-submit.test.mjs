import test from "node:test";
import assert from "node:assert/strict";

import {
  buildPromptDraftPayload,
  buildStructuredAnswers,
  hydrateDraftsFromQuestion,
  validateQuestionDrafts,
} from "../src/momento-api-client.mjs";
import { NativeBottomPill } from "../src/native-bottom-pill.mjs";

const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

function makeStatefulReact() {
  const slots = [];
  const effects = [];
  let idx = 0;
  let effectIdx = 0;

  const React = {
    useState(init) {
      const i = idx++;
      if (!(i in slots)) {
        slots[i] = typeof init === "function" ? init() : init;
      }
      const setter = (next) => {
        slots[i] = typeof next === "function" ? next(slots[i]) : next;
      };
      return [slots[i], setter];
    },
    useRef(init) {
      const i = idx++;
      if (!(i in slots)) {
        slots[i] = { current: init };
      }
      return slots[i];
    },
    useCallback(fn) {
      return fn;
    },
    useMemo(fn) {
      return fn();
    },
    useEffect(fn, deps) {
      const i = effectIdx++;
      const prev = effects[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) {
        effects[i] = { fn, deps, cleanup: prev?.cleanup ?? null, dirty: true };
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
      idx = 0;
      effectIdx = 0;
    },
    flush() {
      for (const e of effects) {
        if (e && e.dirty) {
          e.cleanup?.();
          e.dirty = false;
          const cleanup = e.fn();
          e.cleanup = typeof cleanup === "function" ? cleanup : null;
        }
      }
    },
    cleanup() {
      for (const e of effects) {
        e?.cleanup?.();
      }
    },
  };
}

function findNodes(tree, predicate, out = []) {
  if (!tree || typeof tree !== "object") return out;
  if (Array.isArray(tree)) {
    for (const child of tree) findNodes(child, predicate, out);
    return out;
  }
  if (predicate(tree)) out.push(tree);
  if (tree.props?.children !== undefined) {
    findNodes(tree.props.children, predicate, out);
  }
  return out;
}

function findOne(tree, predicate) {
  return findNodes(tree, predicate)[0] ?? null;
}

function openQuestionRow(tree, renderFn, id) {
  const row = findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === id);
  assert.ok(row, `expected question row ${id}`);
  row.props.onClick({ preventDefault() {}, stopPropagation() {} });
  return renderFn();
}

function makeFakeClient({ submitted, uploaded } = {}) {
  return {
    async listQuestions() { return []; },
    async listIssues() { return []; },
    startLiveUpdates() { return () => {}; },
    async saveQuestionDraft(_id, draftAnswers) {
      return { id: _id, draft_answers: draftAnswers };
    },
    async uploadQuestionAttachment(_questionId, file, filename) {
      const meta = {
        id: `att-${uploaded ? uploaded.length + 1 : 1}`,
        filename: filename ?? file?.name ?? "note.png",
        content_type: file?.type ?? "image/png",
        size_bytes: file?.size ?? 128,
      };
      if (uploaded) uploaded.push(meta);
      return meta;
    },
    async answerQuestion(id, body) {
      if (submitted) submitted.push({ id, body });
      return { ok: true };
    },
    async dismissQuestion() { return { ok: true }; },
  };
}

function makeRenderer(host, client, questions) {
  return () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread" },
      initialExpanded: true,
      initialTab: "input",
      initialQuestions: questions,
      disableLiveUpdates: true,
    });
    host.flush();
    return tree;
  };
}

test("mo-f9e78y: single-prompt option question allows comment-only submit for allow_free_text false and true", async () => {
  for (const allowFreeText of [false, true]) {
    const question = {
      id: `moq-f9e78y-single-${allowFreeText}`,
      title: "Pick target",
      status: "open",
      thread_key: "hq0:t-1",
      prompts: [
        {
          id: "p1",
          prompt: "Which environment?",
          multi_select: false,
          allow_free_text: allowFreeText,
          options: [
            { id: "staging", label: "Staging" },
            { id: "prod", label: "Production" },
          ],
        },
      ],
    };

    const commentOnlyDrafts = { p1: { selectedOptionIds: [], freeText: "Wait for QA sign-off" } };
    assert.equal(validateQuestionDrafts(question, commentOnlyDrafts).valid, true);
    assert.deepEqual(buildStructuredAnswers(question, commentOnlyDrafts), {
      p1: {
        selected_option_ids: [],
        selected_labels: [],
        free_text: "Wait for QA sign-off",
      },
    });
    assert.deepEqual(buildPromptDraftPayload(question.prompts[0], commentOnlyDrafts.p1), {
      selected_option_ids: [],
      selected_labels: [],
      free_text: "Wait for QA sign-off",
    });
    assert.deepEqual(
      hydrateDraftsFromQuestion({
        ...question,
        draft_answers: { p1: { selected_option_ids: [], free_text: "Wait for QA sign-off" } },
      }),
      commentOnlyDrafts,
    );

    const submitted = [];
    const host = makeStatefulReact();
    const client = makeFakeClient({ submitted });
    const render = makeRenderer(host, client, [question]);

    let tree = openQuestionRow(render(), render, question.id);
    let submitBtn = findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit");
    assert.equal(submitBtn.props.disabled, true, "blank form must remain disabled");

    const textarea = findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true");
    assert.ok(textarea, "note composer must render");
    assert.equal(textarea.props.placeholder, "Add a note or custom answer…");

    textarea.props.onChange({ target: { value: "Wait for QA sign-off" } });
    tree = render();
    submitBtn = findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit");
    assert.equal(submitBtn.props.disabled, false, `submit must be enabled when allow_free_text=${allowFreeText}`);

    const form = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === question.id);
    form.props.onSubmit({ preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 0));

    assert.equal(submitted.length, 1);
    assert.deepEqual(submitted[0], {
      id: question.id,
      body: {
        answers: {
          p1: {
            selected_option_ids: [],
            selected_labels: [],
            free_text: "Wait for QA sign-off",
          },
        },
        answer_source: null,
      },
    });
    host.cleanup();
  }
});

test("mo-f9e78y: multi-prompt option question enables Next and Submit for comment-only answers with allow_free_text false", async () => {
  const question = {
    id: "moq-f9e78y-multi",
    title: "Two-step decision",
    status: "open",
    thread_key: "hq0:t-1",
    prompts: [
      {
        id: "p1",
        prompt: "Step 1: Rollout window?",
        allow_free_text: false,
        options: [
          { id: "now", label: "Now" },
          { id: "tonight", label: "Tonight" },
        ],
      },
      {
        id: "p2",
        prompt: "Step 2: Notify channel?",
        allow_free_text: false,
        options: [
          { id: "ops", label: "Ops" },
          { id: "eng", label: "Engineering" },
        ],
      },
    ],
  };

  assert.equal(
    validateQuestionDrafts(question, {
      p1: { selectedOptionIds: [], freeText: "Tomorrow 09:00 ICT" },
      p2: { selectedOptionIds: [], freeText: "Email Thomas directly" },
    }).valid,
    true,
  );
  assert.equal(
    validateQuestionDrafts(question, {
      p1: { selectedOptionIds: [], freeText: "   " },
      p2: { selectedOptionIds: [], freeText: "" },
    }).valid,
    false,
  );

  const submitted = [];
  const host = makeStatefulReact();
  const client = makeFakeClient({ submitted });
  const render = makeRenderer(host, client, [question]);

  let tree = openQuestionRow(render(), render, question.id);
  let nextBtn = findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "next-step");
  assert.ok(nextBtn, "expected Next button on step 1");
  assert.equal(nextBtn.props.disabled, true, "blank step 1 must keep Next disabled");

  // Comment-only on step 1 enables Next
  let textarea = findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true");
  textarea.props.onChange({ target: { value: "Tomorrow 09:00 ICT" } });
  tree = render();
  nextBtn = findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "next-step");
  assert.equal(nextBtn.props.disabled, false, "comment-only step 1 must enable Next");

  nextBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
  tree = render();

  // Blank step 2 keeps Submit disabled
  let submitBtn = findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit");
  assert.ok(submitBtn, "expected Submit button on step 2");
  assert.equal(submitBtn.props.disabled, true, "blank step 2 must keep Submit disabled");

  // Comment-only on step 2 enables Submit and submits both comments with empty selections
  textarea = findOne(tree, (n) => n.props?.["data-t3-pill-free-text"] === "true");
  textarea.props.onChange({ target: { value: "Email Thomas directly" } });
  tree = render();
  submitBtn = findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit");
  assert.equal(submitBtn.props.disabled, false, "comment-only step 2 must enable Submit");

  const form = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === question.id);
  form.props.onSubmit({ preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(submitted.length, 1);
  assert.deepEqual(submitted[0], {
    id: question.id,
    body: {
      answers: {
        p1: {
          selected_option_ids: [],
          selected_labels: [],
          free_text: "Tomorrow 09:00 ICT",
        },
        p2: {
          selected_option_ids: [],
          selected_labels: [],
          free_text: "Email Thomas directly",
        },
      },
      answer_source: null,
    },
  });
  host.cleanup();
});

test("mo-f9e78y: attachment-only submit works on single-prompt and multi-prompt option questions with allow_free_text false", async () => {
  const singleQuestion = {
    id: "moq-f9e78y-att-single",
    title: "Attach screenshot",
    status: "open",
    thread_key: "hq0:t-1",
    prompts: [
      {
        id: "p1",
        prompt: "Looks good?",
        allow_free_text: false,
        options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }],
      },
    ],
  };
  const multiQuestion = {
    id: "moq-f9e78y-att-multi",
    title: "Attach evidence for two prompts",
    status: "open",
    thread_key: "hq0:t-1",
    prompts: [
      {
        id: "p1",
        prompt: "Step 1",
        allow_free_text: false,
        options: [{ id: "a", label: "A" }],
      },
      {
        id: "p2",
        prompt: "Step 2",
        allow_free_text: false,
        options: [{ id: "b", label: "B" }],
      },
    ],
  };

  assert.equal(validateQuestionDrafts(singleQuestion, {}, { hasAttachments: false }).valid, false);
  assert.equal(validateQuestionDrafts(singleQuestion, {}, { hasAttachments: true }).valid, true);
  assert.equal(validateQuestionDrafts(multiQuestion, {}, { hasAttachments: false }).valid, false);
  assert.equal(validateQuestionDrafts(multiQuestion, {}, { hasAttachments: true }).valid, true);

  for (const question of [singleQuestion, multiQuestion]) {
    const submitted = [];
    const uploaded = [];
    const host = makeStatefulReact();
    const client = makeFakeClient({ submitted, uploaded });
    const render = makeRenderer(host, client, [question]);

    let tree = openQuestionRow(render(), render, question.id);
    const fileInput = findOne(tree, (n) => n.type === "input" && n.props?.type === "file");
    assert.ok(fileInput, "expected hidden file input");
    fileInput.props.onChange({
      target: {
        files: [{ name: "proof.png", type: "image/png", size: 256 }],
        value: "proof.png",
      },
    });
    await new Promise((r) => setTimeout(r, 10));
    tree = render();

    if (question.prompts.length > 1) {
      const nextBtn = findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "next-step");
      assert.equal(nextBtn.props.disabled, false, "attachment-only must enable Next on multi-prompt");
      nextBtn.props.onClick({ preventDefault() {}, stopPropagation() {} });
      tree = render();
    }

    const submitBtn = findOne(tree, (n) => n.props?.["data-t3-pill-action"] === "submit");
    assert.equal(submitBtn.props.disabled, false, `attachment-only must enable Submit for ${question.id}`);

    const form = findOne(tree, (n) => n.props?.["data-t3-pill-question-id"] === question.id);
    form.props.onSubmit({ preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 0));

    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].id, question.id);
    assert.equal(submitted[0].body.attachments.length, 1);
    assert.equal(submitted[0].body.attachments[0].filename, "proof.png");
    host.cleanup();
  }
});

test("mo-f9e78y: empty selection, empty comment, and no attachment remains invalid", () => {
  const question = {
    id: "moq-f9e78y-blank",
    title: "Required question",
    prompts: [
      {
        id: "p1",
        prompt: "Choose one",
        required: true,
        allow_free_text: false,
        options: [{ id: "yes", label: "Yes" }],
      },
    ],
  };

  assert.equal(validateQuestionDrafts(question, {}).valid, false);
  assert.equal(validateQuestionDrafts(question, { p1: { selectedOptionIds: [], freeText: "" } }).valid, false);
  assert.equal(validateQuestionDrafts(question, { p1: { selectedOptionIds: [], freeText: "   \n\t " } }).valid, false);
  assert.equal(
    validateQuestionDrafts(question, { p1: { selectedOptionIds: [], freeText: "" } }, { hasAttachments: false }).valid,
    false,
  );
});
