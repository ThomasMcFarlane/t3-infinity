// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { QuestionDetail } from "./QuestionDetail";

const getQuestion = vi.hoisted(() => vi.fn());
vi.mock("./useMomento", () => ({ client: { getQuestion } }));
vi.mock("react-native", () => ({
  View: "div",
  Pressable: ({
    children,
    disabled,
    onPress,
  }: {
    children: ReactNode;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AppTextInput: () => <input />,
}));
vi.mock("../../lib/composerImages", () => ({}));
vi.mock("../../lib/uuid", () => ({}));
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-file-system", () => ({}));
vi.mock("../../i18n/formattingLocale", () => ({ useFormattingLocale: () => "en-GB" }));
vi.mock("./QuestionMedia", () => ({ QuestionMedia: () => null }));
vi.mock("./QuestionText", () => ({ QuestionText: "span" }));

const summary = { id: "one", title: "Choose" };
let root: ReturnType<typeof createRoot>;

async function renderDetail(response: unknown, question = summary) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  getQuestion.mockResolvedValue(response);
  const container = document.createElement("div");
  root = createRoot(container);
  await act(async () => root.render(<QuestionDetail question={question} onResolved={vi.fn()} />));
  return container;
}

function expectRetryOnly(container: HTMLElement) {
  const buttons = Array.from(container.querySelectorAll("button"));
  expect(buttons.map((button) => button.textContent)).toEqual(["Could not load question · Retry"]);
  expect(buttons[0]?.disabled).toBe(false);
  expect(container.querySelector("input")).toBeNull();
}

afterEach(() => {
  act(() => root.unmount());
  getQuestion.mockReset();
  vi.unstubAllGlobals();
});

it.each([
  { prompts: [null] },
  { prompts: [{ id: "p", options: [null] }] },
  { approval: { controls: [null] } },
  { approval: { controls: [{ type: "duration_select", allow_custom: "false" }] } },
])("offers Retry for malformed matching detail %j", async (fields) => {
  const container = await renderDetail({ question: { ...summary, ...fields } });
  expectRetryOnly(container);
});

const approval = { ...summary, approval: { title: "Lease" } };
const prompt = { ...summary, prompts: [{ id: "p", prompt: "Optional note?", required: false }] };
it.each([
  { partial: true },
  { truncated: true },
  { errors: [{ message: "incomplete" }] },
  { error: "" },
  { error: null },
])("blocks approval and text actions for a failed envelope %j until Retry", async (failure) => {
  const responses = [
    { ...failure, question: approval },
    { ...failure, question: prompt },
    { question: { ...approval, ...failure } },
    { ...prompt, ...failure },
  ];
  for (const response of responses) getQuestion.mockResolvedValueOnce(response);
  const container = await renderDetail({ question: prompt });
  for (let attempt = 0; attempt < responses.length; attempt++) {
    expectRetryOnly(container);
    await act(async () => container.querySelector("button")?.click());
  }
  expect(container.textContent).toContain("Send answer");
});

for (const source of ["inline", "fetched"]) {
  it.each([
    { type: "memory_slider", requested_bytes: {} },
    { type: "cpu_slider", requested_milli: [] },
    { type: "duration_select", requested_minutes: {} },
    { type: "memory_slider ", requested_bytes: {} },
    { type: "invalid_control" },
    { type: "duration_select", requested_secs: 90, min_secs: 120, max_secs: 60 },
    { type: "duration_select", requested_secs: 90, min_minutes: 2, max_secs: 60 },
    { type: "memory_slider", requested_bytes: 90, min_bytes: 120, max_bytes: 60 },
    { type: "cpu_slider", requested_milli: 90, min_milli: 120, max_milli: 60 },
  ])(`blocks malformed ${source} controls %j`, async (control) => {
    const question = { ...summary, approval: { controls: [control] } };
    const container = await renderDetail({ question }, source === "inline" ? question : summary);
    expect(getQuestion).toHaveBeenCalledTimes(1);
    expectRetryOnly(container);
  });
}

it("renders grant_scope_select inline segmented bar, switches scope, and submits selected scope on Approve", async () => {
  const answerQuestion = vi.fn().mockResolvedValue({});
  const mod = await import("./useMomento");
  (mod.client as { answerQuestion?: typeof answerQuestion }).answerQuestion = answerQuestion;

  const gwsQuestion = {
    id: "gws-1",
    title: "Allow Google Workspace Gmail read access?",
    approval: {
      action: "gws_token",
      title: "Allow Google Workspace Gmail read access?",
      controls: [
        {
          type: "grant_scope_select",
          id: "grant_scope",
          label: "Grant scope",
          options: ["one_shot", "same_thread", "thread_tree"],
          default_scope: "same_thread",
        },
      ],
    },
  };

  const container = await renderDetail(
    { question: gwsQuestion },
    { id: "gws-1", title: "Allow Google Workspace Gmail read access?" },
  );

  expect(container.textContent).toContain("Grant scope");
  expect(container.textContent).toContain("One-shot");
  expect(container.textContent).toContain("This thread");
  expect(container.textContent).toContain("Thread & children");

  const oneShotBtn = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent === "One-shot",
  );
  expect(oneShotBtn).toBeDefined();
  await act(async () => oneShotBtn?.click());
  expect(container.textContent).toContain("one_shot");

  const approveBtn = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent === "Approve",
  );
  expect(approveBtn).toBeDefined();
  await act(async () => approveBtn?.click());
  expect(answerQuestion).toHaveBeenCalledTimes(1);
  expect(answerQuestion).toHaveBeenCalledWith(
    "gws-1",
    expect.objectContaining({
      approval_decision: expect.objectContaining({
        decision: "approved",
        granted: { grant_scope: "one_shot" },
      }),
    }),
  );
});

it.each(["HTTP 206", "error envelope"])("retries %s before enabling Approve", async (failure) => {
  const question = { ...summary, approval: { title: "Lease" } };
  if (failure === "HTTP 206") getQuestion.mockRejectedValueOnce(new Error("HTTP 206"));
  else getQuestion.mockResolvedValueOnce({ error: { message: "partial read" }, question });
  const container = await renderDetail({ question });
  const retry = container.querySelector("button");
  expect(retry?.textContent).toContain("Retry");
  expect(container.textContent).not.toContain("Approve");
  await act(async () => retry?.click());
  expect(getQuestion).toHaveBeenCalledTimes(2);
  expect(container.textContent).not.toContain("Retry");
  const approve = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === "Approve",
  );
  expect(approve?.disabled).toBe(false);
});

it.each([
  { approval: { expires_at: 0 }, disabled: true },
  { approval: { expires_at: Date.now() - 60000 }, disabled: true },
  { approval: { expires_at: Date.now() + 60000 }, disabled: false },
  { approval: {}, expiresAt: Date.now() - 60000, disabled: true },
  { approval: {}, expiresAt: Date.now() + 60000, disabled: false },
])(
  "checks the numeric deadline before enabling Approve for %j",
  async ({ disabled, ...fields }) => {
    const container = await renderDetail({ ...summary, ...fields });
    const approve = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Approve",
    );
    expect(approve?.disabled).toBe(disabled);
  },
);
