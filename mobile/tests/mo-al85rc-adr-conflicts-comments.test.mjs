import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { getPillCopy } from "../overlay/apps/mobile/src/features/infinity/pillI18n.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const infinityDir = path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity");

test("mo-al85rc Mobile: pillI18n includes ADR Q&A copy in en-GB and th", () => {
  const en = getPillCopy("en-GB");
  const th = getPillCopy("th");
  for (const key of [
    "adrCommentsTitle",
    "adrCommentsEmpty",
    "adrCommentKindQuestion",
    "adrCommentKindReply",
    "adrCommentKindComment",
    "adrCommentHumanRole",
    "adrCommentAgentRole",
    "adrAskPlaceholder",
    "adrAskSubmit",
    "adrAskSubmitting",
    "adrAskError",
    "adrCommentsRefresh",
    "adrJustNow",
  ]) {
    assert.ok(typeof en[key] === "string" && en[key].length > 0, `en-GB missing ${key}`);
    assert.ok(typeof th[key] === "string" && th[key].length > 0, `th missing ${key}`);
  }
  assert.equal(en.adrMinutesAgo(3), "3m ago");
  assert.equal(en.adrHoursAgo(4), "4h ago");
  assert.equal(th.adrMinutesAgo(3), "3 นาทีที่แล้ว");
  assert.equal(th.adrHoursAgo(4), "4 ชั่วโมงที่แล้ว");
});

test("mo-al85rc Mobile: AdrDetail renders enriched conflicts, Q&A thread, composer, and live SSE refresh without thick left borders", () => {
  const src = fs.readFileSync(path.join(infinityDir, "AdrDetail.tsx"), "utf8");
  assert.match(src, /normalizeAdrConflicts\(active\)/);
  assert.match(src, /cf\.cross_project && cf\.project/);
  assert.match(src, /onSelectAdr\(cf\.adr_id\)/);
  assert.match(src, /submitAdrQuestionRequest/);
  assert.match(src, /client\.addAdrComment\(adrId, \{ body, kind: "question" \}, idempotencyKey \? \{ idempotencyKey \} : undefined\)/);
  assert.match(src, /subscribeMomentoAdrRefresh\(/);
  assert.match(src, /copy\.adrCommentsTitle/);
  assert.match(src, /copy\.adrAskSubmit/);
  assert.match(src, /copy\.adrJustNow/);
  assert.match(src, /copy\.adrMinutesAgo/);
  assert.match(src, /copy\.adrHoursAgo/);
  assert.match(src, /revisionChanged/);
  assert.match(src, /setRefreshError\(/);
  assert.match(src, /questionIdempotencyRef/);
  assert.doesNotMatch(src, /borderLeftWidth\s*:\s*[34]/);
  assert.doesNotMatch(src, /border-left\s*:\s*[34]px/);

  // Flattened ADR detail: Q&A comments render formatted markdown and use hairline dividers instead of stacked boxes.
  assert.match(src, /<QuestionText>\{item\.body\}<\/QuestionText>/);
  assert.doesNotMatch(src, /backgroundColor:\s*item\.author_is_human/);
  assert.match(src, /borderTopWidth:\s*idx > 0 \? 1 : 0/);
});

test("mo-al85rc Mobile: momento-api-client.d.mts declares enriched conflict and comment types", () => {
  const dts = fs.readFileSync(path.join(infinityDir, "momento-api-client.d.mts"), "utf8");
  assert.match(dts, /export interface AdrConflictDetail/);
  assert.match(dts, /export interface NormalizedAdrConflict/);
  assert.match(dts, /export interface AdrComment/);
  assert.match(dts, /export function normalizeAdrConflicts/);
  assert.match(dts, /export function normalizeAdrComment/);
  assert.match(dts, /listAdrComments\(/);
  assert.match(dts, /addAdrComment\(/);
});

function walkRn(node, pred, out = []) {
  if (!node) return out;
  if (Array.isArray(node)) { for (const c of node) walkRn(c, pred, out); return out; }
  if (typeof node === "object") {
    if (pred(node)) out.push(node);
    if (node.props?.children) walkRn(node.props.children, pred, out);
  }
  return out;
}

function rnText(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(rnText).join(" ");
  if (typeof node === "object" && node.props?.children) return rnText(node.props.children);
  return "";
}

test("mo-al85rc Mobile behaviour: silent refresh preserves draft & inline comments on same revision, resets on new revision, reuses idempotencyKey, and surfaces manual refresh error", async () => {
  const srcPath = path.join(infinityDir, "AdrDetail.tsx");
  const raw = fs.readFileSync(srcPath, "utf8");
  // Check if typescript compiler is available for full JSX rendering; otherwise extract the real handler/logic with Node's native stripTypeScriptTypes.
  let ts;
  try {
    ts = await import("typescript");
  } catch {
    const altPath = path.join(repoRoot, "node_modules/typescript/lib/typescript.js");
    if (fs.existsSync(altPath)) ts = await import(pathToFileURL(altPath).href);
  }
  if (!ts) {
    const { stripTypeScriptTypes } = await import("node:module");
    assert.equal(typeof stripTypeScriptTypes, "function");
    // Strip the JSX return block so Node can execute the REAL AdrDetail hooks, fetchDetail, handleAskQuestion, handleSaveEdit, and handleDecision directly.
    const returnIdx = raw.indexOf("\n  return (\n    <ScrollView");
    assert.ok(returnIdx > 0, "Could not locate AdrDetail return block");
    const lastCloseIdx = raw.lastIndexOf("\n}");
    assert.ok(lastCloseIdx > returnIdx, "Could not locate AdrDetail closing brace");
    const logicOnly = `${raw.slice(0, returnIdx)}\n  return { detail, loading, loadError, editing, setEditing, editedMarkdown, setEditedMarkdown, inlineComments, setInlineComments, actionNotice, actionError, questionDraft, setQuestionDraft, questionError, refreshError, comments, fetchDetail, handleAskQuestion, handleDecision, handleSaveEdit };${raw.slice(lastCloseIdx)}`;
    const stripped = stripTypeScriptTypes(logicOnly, { mode: "strip" });
    const reactState = [];
    const reactRefs = [];
    const effects = [];
    let sIdx = 0; let rIdx = 0; let eIdx = 0;
    const depsEqual = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
    const listeners = new Set();
    let currentServerAdr = {
      id: "moadr-mob-1",
      adr_number: 11,
      title: "Mobile ADR",
      project: "DynacomSolutions/Momento",
      status: "proposed",
      revision: 2,
      body_markdown: "# Rev 2 original",
      inline_comments: [{ id: "srv-1", quote: "Rev 2", comment: "Server comment" }],
      comments: [],
      comment_count: 0,
    };
    let failGetAdr = false;
    let failAddComment = true;
    const addCalls = [];
    const decideCalls = [];

    globalThis.__adrMobReact = {
      useState(init) {
        const i = sIdx++;
        if (!(i in reactState)) reactState[i] = typeof init === "function" ? init() : init;
        return [reactState[i], (next) => { reactState[i] = typeof next === "function" ? next(reactState[i]) : next; }];
      },
      useRef(init) {
        const i = rIdx++;
        if (!(i in reactRefs)) reactRefs[i] = { current: init };
        return reactRefs[i];
      },
      useCallback(fn) {
        return fn;
      },
      useEffect(fn, deps) {
        const i = eIdx++;
        const prev = effects[i];
        if (!prev || !depsEqual(prev.deps, deps)) {
          effects[i] = { fn, deps, pending: true };
        }
      },
    };
    globalThis.__adrMobClient = {
      getAdr: async () => {
        if (failGetAdr) throw new Error("Refresh failed 503");
        return { ...currentServerAdr };
      },
      addAdrComment: async (adrId, body, opts) => {
        addCalls.push({ adrId, body, idempotencyKey: opts?.idempotencyKey });
        if (failAddComment) throw new Error("Q&A timeout");
        return {
          comment: {
            id: 501,
            adr_id: adrId,
            author: "Thomas",
            author_kind: "human",
            author_is_human: true,
            kind: body.kind,
            reply_to: null,
            body: body.body,
            created_at: new Date().toISOString(),
          },
        };
      },
      patchAdr: async () => { throw new Error("not used"); },
      decideAdr: async (id, payload) => { decideCalls.push({ id, payload }); return { ...currentServerAdr, status: "approved" }; },
    };
    globalThis.__adrMobSubscribe = (cb) => { listeners.add(cb); return () => listeners.delete(cb); };

    const momentoUrl = pathToFileURL(path.join(repoRoot, "src/momento-api-client.mjs")).href;
    const pillI18nUrl = pathToFileURL(path.join(infinityDir, "pillI18n.ts")).href;
    const code = stripped
      .replace(/import\s*\{[^}]*\}\s*from\s*["']react["'];?/, "const { useCallback, useEffect, useRef, useState } = globalThis.__adrMobReact;")
      .replace(/import\s*\{[^}]*\}\s*from\s*["']react-native["'];?/, "")
      .replace(/import\s*\{[^}]*\}\s*from\s*["']expo-file-system["'];?/, "class File { constructor() { this.type = ''; this.size = 0; } }")
      .replace(/import\s*\{[^}]*\}\s*from\s*["']expo-document-picker["'];?/, "const getDocumentAsync = async () => ({ canceled: true, assets: [] });")
      .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\.\/\.\.\/components\/ui\/AppText["'];?/, "")
      .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\.\/\.\.\/components\/ui\/useControlTheme["'];?/, "const useControlTheme=()=>({colors:{'--color-foreground':'#111','--color-card':'#fff'},colorScheme:'light'});")
      .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\.\/\.\.\/i18n\/formattingLocale["'];?/, "const useFormattingLocale=()=>'en-GB';")
      .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\.\/\.\.\/lib\/composerImages["'];?/, "const removeDocumentPickerCacheFiles = async () => {};")
      .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\.\/\.\.\/lib\/uuid["'];?/, "const uuidv4 = () => '00000000-0000-4000-8000-000000000000';")
      .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\.\/voice-input\/VoiceInputProvider["'];?/, "const useGlobalVoiceInput = () => ({ isBusy: false, session: { getSnapshot: () => ({ ownerKey: null, state: { phase: 'idle' } }), cancel() {} } });")
      .replace(/from\s*["']\.\/momento-api-client\.mjs["'];?/g, `from "${momentoUrl}";`)
      .replace(/from\s*["']\.\/pillI18n["'];?/g, `from "${pillI18nUrl}";`)
      .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\/QuestionText["'];?/, "")
      .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\/markdown["'];?/, "const isMdxDocument = () => false;")
      .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\/UnifiedCardComposer["'];?/, "const UnifiedCardComposer = () => null;")
      .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\/useMomento["'];?/, "const client=globalThis.__adrMobClient, subscribeMomentoAdrRefresh=globalThis.__adrMobSubscribe;");

    const tmpDir = path.join(repoRoot, "mobile/tests/.tmp-adr-mob-strip");
    fs.mkdirSync(tmpDir, { recursive: true });
    const outFile = path.join(tmpDir, "AdrDetail.mjs");
    fs.writeFileSync(outFile, code, "utf8");
    try {
      const { AdrDetail } = await import(`${pathToFileURL(outFile).href}?t=${Date.now()}`);
      const render = () => {
        sIdx = 0; rIdx = 0; eIdx = 0;
        const api = AdrDetail({ adr: currentServerAdr });
        for (const e of effects) {
          if (e?.pending) { e.pending = false; e.fn(); }
        }
        return api;
      };

      let api = render();
      // 1. User edits markdown and adds an unsaved inline comment on rev 2.
      api.setEditing(true);
      api.setEditedMarkdown("# Local rev 2 edit");
      api.setInlineComments((prev) => [...prev, { id: "local-1", quote: "q", comment: "Unsaved inline note" }]);
      api = render();

      // 2. Silent refresh at SAME revision (2): must preserve editedMarkdown AND unsaved inline comment.
      for (const cb of listeners) cb();
      await new Promise((r) => setTimeout(r, 20));
      api = render();
      assert.equal(api.editedMarkdown, "# Local rev 2 edit");
      assert.ok(api.inlineComments.some((c) => c.comment === "Unsaved inline note"));

      // 3. Manual refresh failure surfaces refreshError.
      failGetAdr = true;
      await api.fetchDetail(currentServerAdr.id, undefined, { silent: true, manual: true });
      api = render();
      assert.equal(api.refreshError, "Refresh failed 503");
      failGetAdr = false;

      // 4. Q&A retry reuses idempotencyKey and rotates on draft change.
      api.setQuestionDraft("First Q?");
      api = render();
      await api.handleAskQuestion();
      api = render();
      assert.equal(addCalls.length, 1);
      const key1 = addCalls[0].idempotencyKey;
      assert.ok(typeof key1 === "string" && key1.length > 0);
      assert.equal(api.questionError, "Q&A timeout");

      failAddComment = false;
      await api.handleAskQuestion();
      api = render();
      assert.equal(addCalls.length, 2);
      assert.equal(addCalls[1].idempotencyKey, key1, "Retry must reuse identical idempotencyKey");
      assert.equal(api.comments.length, 1);
      assert.equal(api.comments[0].body, "First Q?");

      api.setQuestionDraft("Second Q?");
      api = render();
      await api.handleAskQuestion();
      api = render();
      assert.equal(addCalls.length, 3);
      assert.notEqual(addCalls[2].idempotencyKey, key1, "New draft must rotate idempotencyKey");

      // 5. Silent refresh at NEW revision (3): resets editedMarkdown, exits edit mode, shows adrUpdatedRemotely, never sends stale rev 2 draft.
      currentServerAdr = {
        ...currentServerAdr,
        revision: 3,
        body_markdown: "# Rev 3 remote body",
        inline_comments: [{ id: "srv-3", quote: "Rev 3", comment: "Remote rev 3 note" }],
      };
      for (const cb of listeners) cb();
      await new Promise((r) => setTimeout(r, 20));
      api = render();
      assert.equal(api.editing, false, "Must exit edit mode on remote revision bump");
      assert.equal(api.editedMarkdown, "# Rev 3 remote body");
      assert.match(api.actionNotice ?? "", /updated remotely/i);
      assert.deepEqual(api.inlineComments, currentServerAdr.inline_comments);

      await api.handleDecision("approve");
      assert.equal(decideCalls.length, 1);
      assert.equal(decideCalls[0].payload.expected_revision, 3);
      assert.equal(decideCalls[0].payload.edited_markdown, undefined, "Must never send stale rev 2 edited_markdown with expected_revision 3");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      delete globalThis.__adrMobReact;
      delete globalThis.__adrMobClient;
      delete globalThis.__adrMobSubscribe;
    }
    return;
  }
  const tsMod = ts.default ?? ts;
  const transpiled = tsMod.transpileModule(raw, {
    compilerOptions: {
      module: tsMod.ModuleKind.ESNext,
      target: tsMod.ScriptTarget.ES2022,
      jsx: tsMod.JsxEmit.React,
      jsxFactory: "__h",
      jsxFragmentFactory: "__Frag",
    },
  }).outputText;

  const reactState = [];
  const reactRefs = [];
  const effects = [];
  let sIdx = 0; let rIdx = 0; let eIdx = 0;
  const depsEqual = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const listeners = new Set();

  let currentServerAdr = {
    id: "moadr-mob-1",
    adr_number: 11,
    title: "Mobile ADR",
    project: "DynacomSolutions/Momento",
    status: "proposed",
    revision: 2,
    body_markdown: "# Rev 2 original",
    inline_comments: [{ id: "srv-1", quote: "Rev 2", comment: "Server comment" }],
    comments: [],
    comment_count: 0,
  };
  let failGetAdr = false;
  let failAddComment = true;
  const addCalls = [];
  const decideCalls = [];

  globalThis.__adrMobReact = {
    useState(init) {
      const i = sIdx++;
      if (!(i in reactState)) reactState[i] = typeof init === "function" ? init() : init;
      return [reactState[i], (next) => { reactState[i] = typeof next === "function" ? next(reactState[i]) : next; }];
    },
    useRef(init) {
      const i = rIdx++;
      if (!(i in reactRefs)) reactRefs[i] = { current: init };
      return reactRefs[i];
    },
    useEffect(fn, deps) {
      const i = eIdx++;
      const prev = effects[i];
      if (!prev || !depsEqual(prev.deps, deps)) {
        effects[i] = { fn, deps, pending: true };
      }
    },
  };
  globalThis.__h = (type, props = {}, ...children) => ({
    type,
    props: { ...props, children: children.length === 1 ? children[0] : children },
  });
  globalThis.__Frag = Symbol("Frag");
  globalThis.__adrMobClient = {
    getAdr: async () => {
      if (failGetAdr) throw new Error("Refresh failed 503");
      return { ...currentServerAdr };
    },
    addAdrComment: async (adrId, body, opts) => {
      addCalls.push({ adrId, body, idempotencyKey: opts?.idempotencyKey });
      if (failAddComment) throw new Error("Q&A timeout");
      return {
        comment: {
          id: 501,
          adr_id: adrId,
          author: "Thomas",
          author_kind: "human",
          author_is_human: true,
          kind: body.kind,
          reply_to: null,
          body: body.body,
          created_at: new Date().toISOString(),
        },
      };
    },
    patchAdr: async () => { throw new Error("not used"); },
    decideAdr: async (id, payload) => { decideCalls.push({ id, payload }); return { ...currentServerAdr, status: "approved" }; },
  };
  globalThis.__adrMobSubscribe = (cb) => { listeners.add(cb); return () => listeners.delete(cb); };

  const momentoUrl = pathToFileURL(path.join(repoRoot, "src/momento-api-client.mjs")).href;
  const pillI18nUrl = pathToFileURL(path.join(infinityDir, "pillI18n.ts")).href;
  const code = transpiled
    .replace(/import\s*\{[^}]*\}\s*from\s*["']react["'];?/, "const { useEffect, useRef, useState } = globalThis.__adrMobReact;")
    .replace(/import\s*\{[^}]*\}\s*from\s*["']react-native["'];?/, "const Pressable='Pressable', ScrollView='ScrollView', TextInput='TextInput', View='View';")
    .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\.\/\.\.\/components\/ui\/AppText["'];?/, "const Text='Text';")
    .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\.\/\.\.\/components\/ui\/useControlTheme["'];?/, "const useControlTheme=()=>({colors:{'--color-foreground':'#111','--color-card':'#fff'},colorScheme:'light'});")
    .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\.\/\.\.\/i18n\/formattingLocale["'];?/, "const useFormattingLocale=()=>'en-GB';")
    .replace(/from\s*["']\.\/momento-api-client\.mjs["'];?/g, `from "${momentoUrl}";`)
    .replace(/from\s*["']\.\/pillI18n["'];?/g, `from "${pillI18nUrl}";`)
    .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\/QuestionText["'];?/, "const QuestionText='QuestionText';")
    .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\/markdown["'];?/, "const isMdxDocument = () => false;")
    .replace(/import\s*\{[^}]*\}\s*from\s*["']\.\/useMomento["'];?/, "const client=globalThis.__adrMobClient, subscribeMomentoAdrRefresh=globalThis.__adrMobSubscribe;");

  const tmpDir = path.join(repoRoot, "mobile/tests/.tmp-adr-mob");
  fs.mkdirSync(tmpDir, { recursive: true });
  const outFile = path.join(tmpDir, "AdrDetail.mjs");
  fs.writeFileSync(outFile, code, "utf8");
  try {
    const { AdrDetail } = await import(`${pathToFileURL(outFile).href}?t=${Date.now()}`);
    const render = () => {
      sIdx = 0; rIdx = 0; eIdx = 0;
      const tree = AdrDetail({ adr: currentServerAdr });
      for (const e of effects) {
        if (e?.pending) { e.pending = false; e.fn(); }
      }
      return tree;
    };

    let tree = render();
    // 1. User edits markdown and adds an unsaved inline comment on rev 2.
    walkRn(tree, (n) => n.type === "Pressable" && rnText(n).trim() === "Edit")[0].props.onPress();
    tree = render();
    walkRn(tree, (n) => n.type === "TextInput" && n.props.accessibilityLabel?.startsWith("Edit "))[0].props.onChangeText("# Local rev 2 edit");
    tree = render();
    walkRn(tree, (n) => n.type === "TextInput" && n.props.placeholder === "Comment")[0].props.onChangeText("Unsaved inline note");
    tree = render();
    walkRn(tree, (n) => n.type === "Pressable" && rnText(n).trim() === "Add comment")[0].props.onPress();
    tree = render();

    // 2. Silent refresh at SAME revision (2): must preserve editedMarkdown AND unsaved inline comment!
    for (const cb of listeners) cb();
    await new Promise((r) => setTimeout(r, 20));
    tree = render();
    assert.equal(walkRn(tree, (n) => n.type === "TextInput" && n.props.accessibilityLabel?.startsWith("Edit "))[0].props.value, "# Local rev 2 edit");
    assert.match(rnText(tree), /Unsaved inline note/);

    // 3. Manual refresh failure surfaces refreshError!
    failGetAdr = true;
    walkRn(tree, (n) => n.type === "Pressable" && rnText(n).trim() === "Refresh")[0].props.onPress();
    await new Promise((r) => setTimeout(r, 20));
    tree = render();
    assert.match(rnText(tree), /Refresh failed 503/);
    failGetAdr = false;

    // 4. Q&A question retry reuses idempotencyKey and rotates on draft change.
    walkRn(tree, (n) => n.type === "TextInput" && n.props.placeholder?.startsWith("Ask a question"))[0].props.onChangeText("First Q?");
    tree = render();
    walkRn(tree, (n) => n.type === "Pressable" && rnText(n).trim() === "Ask question")[0].props.onPress();
    await new Promise((r) => setTimeout(r, 20));
    tree = render();
    assert.equal(addCalls.length, 1);
    const key1 = addCalls[0].idempotencyKey;
    assert.ok(typeof key1 === "string" && key1.length > 0);
    assert.match(rnText(tree), /Q&A timeout/);

    failAddComment = false;
    walkRn(tree, (n) => n.type === "Pressable" && rnText(n).trim() === "Ask question")[0].props.onPress();
    await new Promise((r) => setTimeout(r, 20));
    tree = render();
    assert.equal(addCalls.length, 2);
    assert.equal(addCalls[1].idempotencyKey, key1, "Retry must reuse identical idempotencyKey");
    assert.match(rnText(tree), /First Q\?/);

    walkRn(tree, (n) => n.type === "TextInput" && n.props.placeholder?.startsWith("Ask a question"))[0].props.onChangeText("Second Q?");
    tree = render();
    walkRn(tree, (n) => n.type === "Pressable" && rnText(n).trim() === "Ask question")[0].props.onPress();
    await new Promise((r) => setTimeout(r, 20));
    tree = render();
    assert.equal(addCalls.length, 3);
    assert.notEqual(addCalls[2].idempotencyKey, key1, "New draft must rotate idempotencyKey");

    // 5. Silent refresh at NEW revision (3): resets editedMarkdown, exits edit mode, shows adrUpdatedRemotely, never sends stale rev 2 draft!
    currentServerAdr = {
      ...currentServerAdr,
      revision: 3,
      body_markdown: "# Rev 3 remote body",
      inline_comments: [{ id: "srv-3", quote: "Rev 3", comment: "Remote rev 3 note" }],
    };
    for (const cb of listeners) cb();
    await new Promise((r) => setTimeout(r, 20));
    tree = render();
    assert.equal(walkRn(tree, (n) => n.type === "TextInput" && n.props.accessibilityLabel?.startsWith("Edit ")).length, 0, "Must exit edit mode on remote revision bump");
    assert.match(rnText(tree), /updated remotely/i);
    assert.match(rnText(tree), /Remote rev 3 note/);
    assert.doesNotMatch(rnText(tree), /Unsaved inline note/);

    walkRn(tree, (n) => n.type === "Pressable" && rnText(n).trim() === "Approve")[0].props.onPress();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(decideCalls.length, 1);
    assert.equal(decideCalls[0].payload.expected_revision, 3);
    assert.equal(decideCalls[0].payload.edited_markdown, undefined, "Must never send stale rev 2 edited_markdown with expected_revision 3");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete globalThis.__adrMobReact;
    delete globalThis.__h;
    delete globalThis.__Frag;
    delete globalThis.__adrMobClient;
    delete globalThis.__adrMobSubscribe;
  }
});
