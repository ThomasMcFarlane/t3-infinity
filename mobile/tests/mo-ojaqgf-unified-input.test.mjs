import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { getPillCopy } from "../overlay/apps/mobile/src/features/infinity/pillI18n.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const infinityDir = path.resolve(__dirname, "../overlay/apps/mobile/src/features/infinity");

/**
 * Minimal behavioural replica of upstream `VoiceInputSession` + `createVoiceInputTarget`
 * matching `pingdotgg/t3code` (`apps/mobile/src/features/voice-input/voiceInputSession.ts`).
 */
function createUpstreamVoiceSessionHarness() {
  let snapshot = {
    state: { phase: "idle", error: null, errorCode: null, errorAction: null },
    ownerKey: null,
    label: null,
    focusedOwners: new Set(),
  };
  let activeTarget = null;
  let startRevision = null;
  const events = [];

  const session = {
    getSnapshot: () => snapshot,
    setOwnerFocused(ownerKey, focused) {
      events.push({ type: "focus", ownerKey, focused });
      const next = new Set(snapshot.focusedOwners);
      if (focused) next.add(ownerKey);
      else next.delete(ownerKey);
      snapshot = { ...snapshot, focusedOwners: next };
    },
    async start(target) {
      events.push({ type: "start", ownerKey: target.ownerKey, label: target.label });
      activeTarget = target;
      const initialDraft = target.readDraft();
      startRevision = target.readResetGeneration?.() ?? initialDraft?.text ?? null;
      snapshot = {
        ...snapshot,
        ownerKey: target.ownerKey,
        label: target.label ?? null,
        state: { ...snapshot.state, phase: "recording" },
      };
    },
    cancel(ownerKey) {
      events.push({ type: "cancel", ownerKey });
      if (!ownerKey || snapshot.ownerKey === ownerKey) {
        activeTarget = null;
        startRevision = null;
        snapshot = {
          ...snapshot,
          ownerKey: null,
          label: null,
          state: { ...snapshot.state, phase: "idle" },
        };
      }
    },
    stop() {
      events.push({ type: "stop", ownerKey: snapshot.ownerKey });
      snapshot = {
        ...snapshot,
        state: { ...snapshot.state, phase: "transcribing" },
      };
    },
    deliverTranscript(spoken) {
      if (!activeTarget) return false;
      const draft = activeTarget.readDraft();
      const revision = activeTarget.readResetGeneration?.() ?? draft?.text ?? null;
      if (!draft || revision !== startRevision) return false;
      const cur = draft.text;
      const sep = cur && !/\s$/.test(cur) ? " " : "";
      const next = `${cur}${sep}${spoken}`;
      activeTarget.commitDraft(next, { start: next.length, end: next.length });
      activeTarget = null;
      startRevision = null;
      snapshot = {
        ...snapshot,
        ownerKey: null,
        label: null,
        state: { ...snapshot.state, phase: "idle" },
      };
      return true;
    },
  };

  return { session, events };
}

test("CI TS + N4: pillI18n.ts defines mdrInlineCommentLabel and unified composer keys in en-GB and th", () => {
  const en = getPillCopy("en-GB");
  const th = getPillCopy("th");
  const keys = [
    "mdrInlineCommentLabel",
    "composerAttachFiles",
    "composerAttachmentsUnsupported",
    "composerDictateReply",
    "composerStopDictation",
    "composerRetryUpload",
    "composerRemoveAttachment",
    "composerWaitUploads",
    "composerDictationActive",
  ];
  for (const key of keys) {
    assert.equal(typeof en[key], "string", `en-GB missing ${key}`);
    assert.equal(typeof th[key], "string", `th missing ${key}`);
    assert.ok(en[key].length > 0 && th[key].length > 0, `${key} must be non-empty`);
    assert.notEqual(en[key], th[key], `th must be translated for ${key}`);
  }
  assert.equal(en.composerRetryUploadFor("a.png"), "Retry upload a.png");
  assert.equal(en.composerRemoveAttachmentFor("a.png"), "Remove a.png");
  assert.match(th.composerRetryUploadFor("a.png"), /a\.png/);
  assert.match(th.composerRemoveAttachmentFor("a.png"), /a\.png/);
});

test("B4+B5+N1+N2: UnifiedCardComposer.tsx imports useGlobalVoiceInput from VoiceInputProvider, isolates ownerKey, and follows React Compiler rules", () => {
  const src = fs.readFileSync(path.join(infinityDir, "UnifiedCardComposer.tsx"), "utf8");

  // B4 + CI TS2459: direct import from VoiceInputProvider (NOT GlobalVoiceInputControl)
  assert.match(src, /import \{ useGlobalVoiceInput \} from "\.\.\/voice-input\/VoiceInputProvider";/);
  assert.match(src, /import \{ createVoiceInputTarget \} from "\.\.\/voice-input\/voiceInputSession";/);
  assert.doesNotMatch(src, /GlobalVoiceInputControl/);

  // N1: no hook inside try/catch, no render-time ref write
  assert.doesNotMatch(src, /useSafeGlobalVoice/);
  assert.doesNotMatch(src, /try\s*\{\s*return useGlobalVoiceInput/);
  assert.match(src, /useEffect\(\(\) => \{[\s\S]*?valueRef\.current = value;[\s\S]*?\}, \[value\]\);/);
  assert.match(src, /useEffect\(\(\) => \{\s*onChangeTextRef\.current = onChangeText;\s*\}, \[onChangeText\]\);/);

  // N2: reads theme via useControlTheme so light mode borders are visible when isDark is omitted
  assert.match(src, /useControlTheme/);
  assert.match(src, /const resolvedDark = isDark \?\? \(colorScheme === "dark"\);/);

  // B5: compares voice.ownerKey === ownerKey, uses voice.stop()/voice.cancel(), cleans up on unmount & ownerKey change,
  // and passes readResetGeneration so typing while dictating appends instead of returning stale
  assert.match(src, /const isOwningVoice = voice\.ownerKey === ownerKey;/);
  assert.match(src, /voice\.stop\(\)/);
  assert.match(src, /voice\.cancel\(\)/);
  assert.match(src, /sessionRef\.current\.cancel\(key\)/);
  assert.match(src, /if \(!mountedRef\.current\) return;/);
  assert.match(src, /readResetGeneration:\s*\(\)\s*=>\s*resetGenerationRef\.current/);

  // Accessibility + no thick left borders
  assert.match(src, /testID="unified-composer-mic"/);
  assert.match(src, /testID="unified-composer-attach"/);
  assert.match(src, /accessibilityRole="progressbar"/);
  assert.doesNotMatch(src, /borderLeftWidth:\s*[34]/);
});

test("B5 behavioural: ownerKey isolation and unmount cleanup prevent transcript leaks across mobile prompts", async () => {
  const { session, events } = createUpstreamVoiceSessionHarness();
  let promptADraft = "Initial A";
  let promptBDraft = "Initial B";
  let promptAMounted = true;
  let resetGenA = 0;

  const targetA = {
    ownerKey: "question-prompt:p1",
    label: "Prompt 1",
    readDraft: () => (promptAMounted ? { ownerKey: "question-prompt:p1", text: promptADraft, selection: { start: promptADraft.length, end: promptADraft.length } } : null),
    readResetGeneration: () => resetGenA,
    commitDraft: (next) => {
      if (promptAMounted) promptADraft = next;
    },
  };

  await session.start(targetA);
  assert.equal(session.getSnapshot().ownerKey, "question-prompt:p1");
  // Prompt B checks voice.ownerKey === ownerKey -> false, so it is NOT listening and cannot stop Prompt A
  assert.equal(session.getSnapshot().ownerKey === "question-prompt:p2", false);

  // Typing in Prompt A while recording is preserved when transcript commits (readResetGeneration prevents stale drop)
  promptADraft = "Initial A + typed";
  assert.equal(session.deliverTranscript("spoken"), true);
  assert.equal(promptADraft, "Initial A + typed spoken");
  assert.equal(promptBDraft, "Initial B");

  // Programmatic reset increments resetGenA, invalidating an in-flight dictation
  await session.start(targetA);
  promptADraft = "";
  resetGenA += 1;
  assert.equal(session.deliverTranscript("stale after reset"), false);
  assert.equal(promptADraft, "");

  // Unmounting Prompt A while recording cancels its session and blocks late commits
  await session.start(targetA);
  promptAMounted = false;
  session.cancel("question-prompt:p1");
  assert.equal(session.deliverTranscript("late leak"), false);
  assert.equal(promptADraft, "");
  assert.ok(events.some((e) => e.type === "cancel" && e.ownerKey === "question-prompt:p1"));
});

test("B5+B6: QuestionDetail.tsx keys PromptEditor by prompt.id, uses functional draft updates, and wires attachments into Question/RFT, Approval, and MDR composers", () => {
  const src = fs.readFileSync(path.join(infinityDir, "QuestionDetail.tsx"), "utf8");
  assert.match(src, /import \{ UnifiedCardComposer, type UnifiedCardAttachment \} from "\.\/UnifiedCardComposer";/);
  assert.match(src, /import \{ useGlobalVoiceInput \} from "\.\.\/voice-input\/VoiceInputProvider";/);
  assert.match(src, /<PromptEditor\s+key=\{pagination\.currentPrompt\.id\}/);
  assert.match(src, /const prev = draftsRef\.current;/);
  assert.match(src, /draftsRef\.current = changed;/);
  assert.match(src, /setDrafts\(changed\);/);
  // R4: draftsRef must not be overwritten back by a useEffect on drafts, and cancelledMdrAttachmentsRef lives in Editor across step changes
  assert.doesNotMatch(src, /useEffect\(\(\) => \{\s*draftsRef\.current = drafts;\s*\}, \[drafts\]\);/);
  assert.match(src, /cancelledMdrAttachmentsRef=\{cancelledMdrAttachmentsRef\}/);
  assert.match(src, /if \(cancelledMdrAttachmentsRef\.current\.delete\(localId\)\)/);
  assert.match(src, /onChangeText=\{\(freeText\) => update\(\(prev\) => \(\{ \.\.\.prev, freeText \}\)\)\}/);

  // B6 + R2: Question/RFT, Approval, and MDR composers all wire onAttachFiles, retry, and MDR submit guards
  assert.match(src, /surface=\{isRft \? "ready_for_test" : "question"\}/);
  assert.match(src, /surface="approval"[\s\S]*?onAttachFiles=\{\(\) => void handlePickAttachments\(\)\}/);
  assert.match(src, /surface="approval"[\s\S]*?onRetryAttachment=\{\(att\) => handleRetryAttachment\(att\.id\)\}/);
  assert.match(src, /surface="markdown_review"[\s\S]*?onAttachFiles=\{\(\) => void attachToMdrComment\(comment\.id\)\}/);
  assert.match(src, /hasMdrUploadingAttachment/);
  assert.match(src, /hasMdrErroredAttachment/);
  assert.match(src, /\.\.\.buildApprovalAnswerBody\([\s\S]*?\.\.\.attachments,/);
  assert.doesNotMatch(src, /<Choice label="Attach file"/);
});

test("B6 + R2 Blocker 6: AdrDetail.tsx wires project attachments and guards handleAddInlineComment against active voice", () => {
  const src = fs.readFileSync(path.join(infinityDir, "AdrDetail.tsx"), "utf8");
  assert.match(src, /import \{ UnifiedCardComposer, type UnifiedCardAttachment \} from "\.\/UnifiedCardComposer";/);
  assert.match(src, /appendAttachmentsMarkdown/);
  assert.match(src, /client\.uploadProjectAttachment/);
  assert.match(src, /surface="markdown_review"[\s\S]*?onAttachFiles=\{\(\) => void pickAndUploadProjectAttachment\(setInlineAttachments\)\}/);
  assert.match(src, /surface="adr"[\s\S]*?onAttachFiles=\{\(\) => void pickAndUploadProjectAttachment\(setDecisionAttachments\)\}/);
  assert.match(src, /voiceTargetId=\{`adr-decision:\$\{active\.id\}`\}/);
  assert.match(src, /voiceTargetId=\{`adr-inline:\$\{active\.id\}`\}/);
  assert.match(src, /const handleAddInlineComment = \(\) => \{[\s\S]*?if \(voice\.isBusy\)/);
  assert.match(src, /voice\.session\.cancel\(inlineVoiceOwnerKey\)/);
});
