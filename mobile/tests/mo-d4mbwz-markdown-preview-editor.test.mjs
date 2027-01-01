import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const INFINITY_DIR = new URL(
  "../overlay/apps/mobile/src/features/infinity/",
  import.meta.url,
);

test("Android QuestionDetail renders read-only markdown preview + Edit button by default (no inline TextInput)", () => {
  const src = readFileSync(new URL("QuestionDetail.tsx", INFINITY_DIR), "utf8");

  // Must not mount the legacy inline editable Input labelled "Review document".
  assert.doesNotMatch(src, /accessibilityLabel="Review document"/);
  assert.doesNotMatch(src, /editable=\{review\.allow_edit !== false\}/);

  // Must render read-only formatted markdown preview via QuestionText.
  assert.match(src, /\{currentContent\.trim\(\) \? \(/);
  assert.match(src, /<QuestionText[^>]*className="text-sm leading-5 text-foreground"[^>]*>\s*\{currentContent\}\s*<\/QuestionText>/);
  assert.match(src, /\{pillCopy\.mdrEmptyPreview\}/);

  // Must show Edited badge only when modified from original content.
  assert.match(src, /isEdited && \(/);
  assert.match(src, /\{pillCopy\.mdrEdited\}/);

  // Must show explicit Edit button gated on allowEdit.
  assert.match(src, /accessibilityLabel=\{pillCopy\.mdrEdit\}/);
  assert.match(src, /onPress=\{openMdrEditor\}/);
});

test("Android QuestionDetail opens a dedicated Modal editor with Done (commit) and Cancel (discard)", () => {
  const src = readFileSync(new URL("QuestionDetail.tsx", INFINITY_DIR), "utf8");

  // Modal editor uses pageSheet presentation and KeyboardAvoidingView with multiline scrollable TextInput.
  assert.match(src, /<Modal[\s\S]*?visible=\{mdrModalOpen\}[\s\S]*?presentationStyle="pageSheet"/);
  assert.match(src, /onRequestClose=\{cancelMdrEditor\}/);
  assert.match(src, /<KeyboardAvoidingView/);
  assert.match(src, /textAlignVertical="top"/);
  assert.match(src, /scrollEnabled/);

  // Explicit session buffer state prevents mutating draft until Done.
  assert.match(src, /const \[mdrModalOpen, setMdrModalOpen\] = useState\(false\);/);
  assert.match(src, /const \[mdrSessionText, setMdrSessionText\] = useState\(""\);/);

  // Cancel discards session text and closes modal without calling update().
  assert.match(
    src,
    /const cancelMdrEditor = \(\) => \{\s*setMdrModalOpen\(false\);\s*(?:setMdrEditViewMode\("source"\);\s*)?setMdrSessionText\(""\);\s*\};/,
  );

  // Done commits session text back to draft (clearing editedContent when identical to original) and closes modal.
  assert.match(src, /const nextEdited = mdrSessionText === review\.content \? undefined : mdrSessionText;/);
  assert.match(src, /onPress=\{commitMdrEditor\}/);
  assert.match(src, /onPress=\{cancelMdrEditor\}/);
  assert.match(src, /\{pillCopy\.mdrDone\}/);
  assert.match(src, /\{pillCopy\.mdrCancel\}/);

  // React Compiler cleanliness: no throw inside try blocks added in PromptEditor.
  assert.doesNotMatch(src, /try\s*\{[^}]*setMdrModalOpen/);
});

test("Android QuestionDetail applies safe-area insets inside the markdown editor Modal", () => {
  const src = readFileSync(new URL("QuestionDetail.tsx", INFINITY_DIR), "utf8");

  assert.match(src, /import\s*\{[^}]*\bStatusBar\b[^}]*\}\s*from\s*"react-native";/);
  assert.match(src, /import\s*\{\s*useSafeAreaInsets\s*\}\s*from\s*"react-native-safe-area-context";/);
  assert.match(src, /const insets = useSafeAreaInsets\(\);/);
  assert.match(
    src,
    /const mdrModalTopInset = Math\.max\(\s*insets\.top,\s*Platform\.OS === "android" \? \(StatusBar\.currentHeight \?\? 0\) : 0,\s*\);/,
  );
  assert.match(src, /const mdrModalBottomInset = insets\.bottom;/);
  assert.match(
    src,
    /paddingTop:\s*mdrModalTopInset,\s*paddingBottom:\s*mdrModalBottomInset,\s*paddingLeft:\s*insets\.left,\s*paddingRight:\s*insets\.right,/,
  );
});

test("Android pillI18n provides en-GB and th strings for Edit, Done, Cancel, Edited, and empty preview", () => {
  const src = readFileSync(new URL("pillI18n.ts", INFINITY_DIR), "utf8");

  // en-GB strings
  assert.match(src, /mdrEdit:\s*"Edit"/);
  assert.match(src, /mdrEdited:\s*"Edited"/);
  assert.match(src, /mdrDone:\s*"Done"/);
  assert.match(src, /mdrCancel:\s*"Cancel"/);
  assert.match(src, /mdrEmptyPreview:\s*"No content yet\. Tap Edit to add text\."/);

  // th strings
  assert.match(src, /mdrEdit:\s*"แก้ไข"/);
  assert.match(src, /mdrEdited:\s*"แก้ไขแล้ว"/);
  assert.match(src, /mdrDone:\s*"เสร็จสิ้น"/);
  assert.match(src, /mdrCancel:\s*"ยกเลิก"/);
  assert.match(src, /mdrEmptyPreview:\s*"ยังไม่มีเนื้อหา แตะแก้ไขเพื่อเพิ่มข้อความ"/);
});

test("Android QuestionDetail localises markdown comment controls via pillCopy (en-GB and th)", () => {
  const detailSrc = readFileSync(new URL("QuestionDetail.tsx", INFINITY_DIR), "utf8");
  const i18nSrc = readFileSync(new URL("pillI18n.ts", INFINITY_DIR), "utf8");

  // No hardcoded English comment control strings remain in QuestionDetail.tsx.
  assert.doesNotMatch(detailSrc, /placeholder="Quoted text"/);
  assert.doesNotMatch(detailSrc, /placeholder="Comment"/);
  assert.doesNotMatch(detailSrc, /label="Remove comment"/);
  assert.doesNotMatch(detailSrc, /label="Add comment"/);

  // All 4 controls bind to pillCopy fields.
  assert.match(detailSrc, /placeholder=\{pillCopy\.mdrQuotedTextPlaceholder\}/);
  assert.match(detailSrc, /placeholder=\{pillCopy\.mdrCommentPlaceholder\}/);
  assert.match(detailSrc, /label=\{pillCopy\.mdrRemoveComment\}/);
  assert.match(detailSrc, /label=\{pillCopy\.mdrAddComment\}/);

  // PromptEditor receives both pillCopy and locale.
  assert.match(detailSrc, /<PromptEditor[\s\S]*?pillCopy=\{pillCopy\}[\s\S]*?locale=\{uiLocale\}/);

  // en-GB comment control strings.
  assert.match(i18nSrc, /mdrQuotedTextPlaceholder:\s*"Quoted text"/);
  assert.match(i18nSrc, /mdrCommentPlaceholder:\s*"Comment"/);
  assert.match(i18nSrc, /mdrRemoveComment:\s*"Remove comment"/);
  assert.match(i18nSrc, /mdrAddComment:\s*"Add comment"/);

  // th comment control strings.
  assert.match(i18nSrc, /mdrQuotedTextPlaceholder:\s*"ข้อความที่อ้างอิง"/);
  assert.match(i18nSrc, /mdrCommentPlaceholder:\s*"ความคิดเห็น"/);
  assert.match(i18nSrc, /mdrRemoveComment:\s*"ลบความคิดเห็น"/);
  assert.match(i18nSrc, /mdrAddComment:\s*"เพิ่มความคิดเห็น"/);
});
