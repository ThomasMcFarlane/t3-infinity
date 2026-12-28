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
vi.mock("../../components/ui/AppText", () => ({ AppText: "span", AppTextInput: "input" }));
vi.mock("../../lib/composerImages", () => ({}));
vi.mock("../../lib/uuid", () => ({}));
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-file-system", () => ({}));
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
  expect(container.querySelector("button")?.textContent).toContain("Retry");
});

for (const source of ["inline", "fetched"]) {
  it.each([
    { type: "memory_slider", requested_bytes: {} },
    { type: "cpu_slider", requested_milli: [] },
    { type: "duration_select", requested_minutes: {} },
  ])(`blocks malformed ${source} controls %j`, async (control) => {
    const question = { ...summary, approval: { controls: [control] } };
    const container = await renderDetail({ question }, source === "inline" ? question : summary);
    expect(getQuestion).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Retry");
    expect(container.textContent).not.toContain("Approve");
  });
}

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
