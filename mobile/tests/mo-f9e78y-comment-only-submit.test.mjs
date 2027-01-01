import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  buildPromptDraftPayload,
  buildStructuredAnswers,
  hydrateDraftsFromQuestion,
  validateQuestionDrafts,
} from "../../src/momento-api-client.mjs";
import { getPromptPaginationState } from "../overlay/apps/mobile/src/features/infinity/pagination.ts";

const QUESTION_DETAIL_PATH =
  "mobile/overlay/apps/mobile/src/features/infinity/QuestionDetail.tsx";

test("mo-f9e78y mobile: comment-only and attachment-only answers validate for allow_free_text false on single and multi-prompt questions", () => {
  const single = {
    id: "moq-m-single",
    title: "Single",
    prompts: [
      {
        id: "p1",
        prompt: "Choose",
        allow_free_text: false,
        options: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
      },
    ],
  };

  const multi = {
    id: "moq-m-multi",
    title: "Multi",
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

  // Single-prompt comment-only
  const singleDrafts = { p1: { selectedOptionIds: [], freeText: "Use blue theme" } };
  assert.equal(validateQuestionDrafts(single, singleDrafts).valid, true);
  assert.deepEqual(buildStructuredAnswers(single, singleDrafts), {
    p1: {
      selected_option_ids: [],
      selected_labels: [],
      free_text: "Use blue theme",
    },
  });
  assert.deepEqual(buildPromptDraftPayload(single.prompts[0], singleDrafts.p1), {
    selected_option_ids: [],
    selected_labels: [],
    free_text: "Use blue theme",
  });
  assert.deepEqual(
    hydrateDraftsFromQuestion({
      ...single,
      draft_answers: { p1: { selected_option_ids: [], free_text: "Use blue theme" } },
    }),
    singleDrafts,
  );

  // Multi-prompt comment-only + pagination answeredSteps
  const multiDrafts = {
    p1: { selectedOptionIds: [], freeText: "Comment step 1" },
    p2: { selectedOptionIds: [], freeText: "Comment step 2" },
  };
  assert.equal(validateQuestionDrafts(multi, multiDrafts).valid, true);
  const pageState = getPromptPaginationState(multi.prompts, 0, multiDrafts);
  assert.deepEqual(pageState.answeredSteps, [true, true]);

  // Attachment-only single and multi
  assert.equal(validateQuestionDrafts(single, {}, { hasAttachments: true }).valid, true);
  assert.equal(validateQuestionDrafts(multi, {}, { hasAttachments: true }).valid, true);

  // Empty selection + empty comment + no attachment stays invalid
  assert.equal(validateQuestionDrafts(single, { p1: { selectedOptionIds: [], freeText: "  " } }).valid, false);
  assert.equal(validateQuestionDrafts(multi, { p1: { selectedOptionIds: [], freeText: "" } }).valid, false);
});

test("mo-f9e78y mobile: QuestionDetail passes hasAttachments to validateQuestionDrafts and does not gate on allow_free_text", () => {
  const source = readFileSync(QUESTION_DETAIL_PATH, "utf8");
  assert.match(
    source,
    /validateQuestionDrafts\(q,\s*drafts,\s*\{\s*hasAttachments:\s*readyAttachments\.length\s*>\s*0,?\s*\}\)/,
  );
  assert.doesNotMatch(
    source,
    /attachmentOnly\s*=/,
    "mobile must not retain the old single-prompt allow_free_text attachmentOnly gate",
  );
  assert.match(
    source,
    /placeholder=\{options\.length\s*\?\s*"Add a note or custom answer…"\s*:\s*"Your reply"\}/,
  );
});
