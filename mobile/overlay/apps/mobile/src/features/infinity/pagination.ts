import type { Draft, Drafts, Prompt } from "./momento-api-client.mjs";

export function clampStepIndex(step: number, total: number): number {
  if (total <= 1) return 0;
  if (!Number.isFinite(step) || step < 0) return 0;
  return Math.min(total - 1, Math.floor(step));
}

export function isPromptAnswered(prompt: Prompt | undefined, draft: Draft | undefined): boolean {
  if (!prompt || !draft) return false;
  if (draft.selectedOptionIds.length > 0) return true;
  if (draft.freeText.trim().length > 0) return true;
  if (draft.markdownReview) {
    if (
      typeof draft.markdownReview.editedContent === "string" &&
      prompt.markdown_review &&
      draft.markdownReview.editedContent !== prompt.markdown_review.content
    ) {
      return true;
    }
    if ((draft.markdownReview.comments?.length ?? 0) > 0) return true;
  }
  return false;
}

export type PromptPaginationState = {
  total: number;
  index: number;
  isMulti: boolean;
  isFirst: boolean;
  isLast: boolean;
  stepLabel: string;
  currentPrompt: Prompt | null;
  answeredSteps: boolean[];
};

export function getPromptPaginationState(
  prompts: readonly Prompt[] | undefined,
  rawStep: number,
  drafts: Drafts,
): PromptPaginationState {
  const list = Array.isArray(prompts) ? prompts : [];
  const total = list.length;
  const index = clampStepIndex(rawStep, total);
  const isMulti = total > 1;
  const isFirst = index === 0;
  const isLast = total <= 1 || index >= total - 1;
  return {
    total,
    index,
    isMulti,
    isFirst,
    isLast,
    stepLabel: total > 0 ? `${index + 1} / ${total}` : "",
    currentPrompt: list[index] ?? null,
    answeredSteps: list.map((prompt) =>
      isPromptAnswered(prompt, Object.hasOwn(drafts, prompt.id) ? drafts[prompt.id] : undefined),
    ),
  };
}

export function stepNext(current: number, total: number): number {
  return clampStepIndex(current + 1, total);
}

export function stepPrev(current: number, total: number): number {
  return clampStepIndex(current - 1, total);
}
