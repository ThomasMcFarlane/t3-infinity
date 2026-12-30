// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { createResourceSliderController, pruneApprovalReasonDrafts, QuestionDetail } from "./QuestionDetail";

const getQuestion = vi.hoisted(() => vi.fn());
const answerQuestion = vi.hoisted(() => vi.fn());
const saveQuestionDraft = vi.hoisted(() => vi.fn());
const kvStore = vi.hoisted(() => new Map<string, string>());
vi.mock("./useMomento", () => ({ client: { getQuestion, answerQuestion, saveQuestionDraft } }));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItemSync: (key: string) => kvStore.get(key) ?? null,
    setItemSync: (key: string, value: string) => {
      kvStore.set(key, value);
    },
    removeItemSync: (key: string) => {
      kvStore.delete(key);
    },
    getAllKeysSync: () => Array.from(kvStore.keys()),
  },
}));
vi.mock("react-native", () => ({
  View: "div",
  PanResponder: {
    create: (config: Record<string, unknown>) => ({ panHandlers: config }),
  },
  Platform: { OS: "android" },
  StatusBar: { currentHeight: 0 },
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
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    value,
    onChangeText,
    placeholder,
    onBlur,
    accessibilityLabel,
  }: {
    value?: string;
    onChangeText?: (text: string) => void;
    placeholder?: string;
    onBlur?: () => void;
    accessibilityLabel?: string;
  }) => (
    <input
      aria-label={accessibilityLabel}
      placeholder={placeholder}
      value={value ?? ""}
      onChange={(e) => onChangeText?.(e.target.value)}
      onBlur={() => onBlur?.()}
    />
  ),
}));
vi.mock("../../lib/composerImages", () => ({}));
vi.mock("../../lib/uuid", () => ({}));
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-file-system", () => ({}));
const mockLocale = vi.hoisted(() => ({ value: "en-GB" }));
vi.mock("../../i18n/formattingLocale", () => ({ useFormattingLocale: () => mockLocale.value }));
vi.mock("./QuestionMedia", () => ({
  QuestionMedia: () => null,
  ImageGalleryLightbox: () => null,
  OptionImagePreviewThumb: () => null,
}));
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
  answerQuestion.mockReset();
  saveQuestionDraft.mockReset();
  kvStore.clear();
  mockLocale.value = "en-GB";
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
  answerQuestion.mockResolvedValue({});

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

it("renders all duration shortcuts (>6 stops) and Thai copy when locale is th", async () => {
  mockLocale.value = "th";
  const q = {
    id: "dur-th-1",
    title: "Temporary SSH lease",
    approval: {
      action: "ssh_lease",
      title: "Temporary SSH lease",
      controls: [
        {
          type: "duration_select",
          id: "duration",
          label: "Duration",
          options_secs: [60, 300, 900, 1800, 3600, 14400, 28800, 86400],
          requested_secs: 900,
          min_secs: 60,
          max_secs: 86400,
          allow_custom: true,
        },
        {
          type: "grant_scope_select",
          id: "grant_scope",
          label: "Grant scope",
          options: ["one_shot", "same_thread", "thread_tree"],
          default_scope: "thread_tree",
        },
      ],
    },
  };
  const container = await renderDetail({ question: q }, q);
  for (const label of ["1m", "5m", "15m", "30m", "1h", "4h", "8h", "1d"]) {
    expect(container.textContent).toContain(label);
  }
  expect(container.textContent).toContain("ขอบเขตสิทธิ์");
  expect(container.textContent).toContain("ครั้งเดียว");
  expect(container.textContent).toContain("เธรดนี้และเธรดลูก (ถาวร)");
});

it("renders CPU and memory stepper controls and submits stepped values on Approve", async () => {
  answerQuestion.mockResolvedValue({});
  const q = {
    id: "res-1",
    title: "Raise pod resources",
    approval: {
      action: "pod_raise",
      title: "Raise pod resources",
      controls: [
        {
          type: "memory_slider",
          id: "mem",
          label: "Memory",
          requested_bytes: 2 * 1024 ** 3,
          min_bytes: 1 * 1024 ** 3,
          max_bytes: 4 * 1024 ** 3,
          options_bytes: [1 * 1024 ** 3, 2 * 1024 ** 3, 4 * 1024 ** 3],
        },
        {
          type: "cpu_slider",
          id: "cpu",
          label: "CPU",
          requested_milli: 1000,
          min_milli: 500,
          max_milli: 2000,
          options_milli: [500, 1000, 2000],
        },
      ],
    },
  };
  const container = await renderDetail({ question: q }, q);
  const buttons = Array.from(container.querySelectorAll("button"));
  const plusButtons = buttons.filter((b) => b.textContent === "+");
  expect(plusButtons.length).toBe(2);
  await act(async () => plusButtons[0]?.click());
  await act(async () => plusButtons[1]?.click());

  const approveBtn = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent === "Approve",
  );
  await act(async () => approveBtn?.click());
  expect(answerQuestion).toHaveBeenCalledWith(
    "res-1",
    expect.objectContaining({
      approval_decision: expect.objectContaining({
        decision: "approved",
        granted: {
          memory_bytes: 4 * 1024 ** 3,
          cpu_millis: 2000,
        },
      }),
    }),
  );
});

it("persists optional approval note across remount and clears on Approve", async () => {
  answerQuestion.mockResolvedValue({});
  saveQuestionDraft.mockResolvedValue({});
  const q = {
    id: "ap-note-1",
    title: "Approve pod raise",
    approval: {
      action: "pod_raise",
      title: "Approve pod raise",
      controls: [],
    },
  };

  const first = await renderDetail({ question: q }, q);
  const input = first.querySelector("input")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, "Temporary compile boost");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(kvStore.get("infinity.approvalReasonDraft.v1:ap-note-1")).toBe("Temporary compile boost");
  expect(saveQuestionDraft).not.toHaveBeenCalled();

  // Unmount and remount -> note is restored automatically.
  act(() => root.unmount());
  const second = await renderDetail({ question: q }, q);
  expect(second.querySelector("input")?.value).toBe("Temporary compile boost");

  // Approve clears the draft and submits the saved reason.
  const approveBtn = Array.from(second.querySelectorAll("button")).find(
    (b) => b.textContent === "Approve",
  );
  await act(async () => approveBtn?.click());
  expect(answerQuestion).toHaveBeenCalledWith(
    "ap-note-1",
    expect.objectContaining({
      approval_decision: expect.objectContaining({
        decision: "approved",
        reason: "Temporary compile boost",
      }),
    }),
  );
  expect(kvStore.has("infinity.approvalReasonDraft.v1:ap-note-1")).toBe(false);

  // Remount after submit -> stays empty.
  act(() => root.unmount());
  const third = await renderDetail({ question: q }, q);
  expect(third.querySelector("input")?.value).toBe("");
});

it("clears approval note draft on 409 already-answered error", async () => {
  answerQuestion.mockRejectedValue(
    Object.assign(new Error("Question has already been answered"), { status: 409 }),
  );
  const q = {
    id: "ap-note-409",
    title: "Approve pod raise",
    approval: {
      action: "pod_raise",
      title: "Approve pod raise",
      controls: [],
    },
  };

  const view = await renderDetail({ question: q }, q);
  const input = view.querySelector("input")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, "Stale note before 409");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(kvStore.get("infinity.approvalReasonDraft.v1:ap-note-409")).toBe("Stale note before 409");

  const approveBtn = Array.from(view.querySelectorAll("button")).find(
    (b) => b.textContent === "Approve",
  );
  await act(async () => approveBtn?.click());
  expect(kvStore.has("infinity.approvalReasonDraft.v1:ap-note-409")).toBe(false);
});

it("prunes approval note drafts removed from open questions list", async () => {
  kvStore.set("infinity.approvalReasonDraft.v1:ap-keep", "Still open");
  kvStore.set("infinity.approvalReasonDraft.v1:ap-removed", "Resolved elsewhere");
  pruneApprovalReasonDrafts(["ap-keep"]);
  expect(kvStore.get("infinity.approvalReasonDraft.v1:ap-keep")).toBe("Still open");
  expect(kvStore.has("infinity.approvalReasonDraft.v1:ap-removed")).toBe(false);
});

it("flushes cleared server-synced approval note on unmount and lets newer server state win after sync", async () => {
  saveQuestionDraft.mockResolvedValue({});
  const qWithServerNote = {
    id: "ap-sync-1",
    title: "Approve deploy?",
    host_context: { kind: "permission" },
    prompts: [
      {
        id: "approval",
        prompt: "Approve deploy?",
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Deny" },
        ],
      },
    ],
    draft_answers: {
      approval: { selected_option_ids: [], selected_labels: [], free_text: "Initial server note" },
    },
  };

  const view = await renderDetail({ question: qWithServerNote }, qWithServerNote);
  const input = view.querySelector("input")!;
  expect(input.value).toBe("Initial server note");

  // Clear the note and immediately unmount before the 400ms debounce timer fires.
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {
    root.unmount();
  });

  expect(saveQuestionDraft).toHaveBeenCalledWith("ap-sync-1", { approval: null });

  // Once the server confirms, reopening reflects fresh server state (e.g. another device updated it).
  const qUpdatedByOtherDevice = {
    ...qWithServerNote,
    draft_answers: {
      approval: { selected_option_ids: [], selected_labels: [], free_text: "Updated elsewhere" },
    },
  };
  const reopened = await renderDetail(
    { question: qUpdatedByOtherDevice },
    qUpdatedByOtherDevice,
  );
  expect(reopened.querySelector("input")?.value).toBe("Updated elsewhere");
});

it.each([
  { label: "edit", nextValue: "new note", expectedReopen: "new note" },
  { label: "clear", nextValue: "", expectedReopen: "" },
])(
  "keeps confirmed approval note $label when closing and reopening from the same stale inbox snapshot",
  async ({ label, nextValue, expectedReopen }) => {
    saveQuestionDraft.mockResolvedValue({});
    const staleSnapshot = {
      id: `ap-reopen-${label}`,
      title: "Approve deploy?",
      host_context: { kind: "permission" },
      prompts: [
        {
          id: "approval",
          prompt: "Approve deploy?",
          options: [
            { id: "approve", label: "Approve" },
            { id: "deny", label: "Deny" },
          ],
        },
      ],
      draft_answers: {
        approval: { selected_option_ids: [], selected_labels: [], free_text: "old note" },
      },
    };

    const view = await renderDetail({ question: staleSnapshot }, staleSnapshot);
    const input = view.querySelector("input")!;
    expect(input.value).toBe("old note");

    // Change (or clear) the note, unmount to trigger flush, and wait for the save promise to resolve.
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, nextValue);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(saveQuestionDraft).toHaveBeenCalledWith(
      staleSnapshot.id,
      {
        approval: nextValue
          ? { selected_option_ids: [], selected_labels: [], free_text: nextValue }
          : null,
      },
    );

    // Immediately reopen from the exact same stale snapshot (before the next inbox poll).
    const reopened = await renderDetail({ question: staleSnapshot }, staleSnapshot);
    expect(reopened.querySelector("input")?.value).toBe(expectedReopen);

    // When a fresh snapshot arrives later with another device's change, it wins.
    const fresherSnapshot = {
      ...staleSnapshot,
      draft_answers: {
        approval: { selected_option_ids: [], selected_labels: [], free_text: "From desktop" },
      },
    };
    await act(async () => {
      root.unmount();
    });
    const reopenedFresh = await renderDetail({ question: fresherSnapshot }, fresherSnapshot);
    expect(reopenedFresh.querySelector("input")?.value).toBe("From desktop");
  },
);

it("allows vertical scroll without claiming slider PanResponder and claims horizontal drag", () => {
  const onChange = vi.fn();
  const controller = createResourceSliderController();
  controller.update({
    trackWidth: 200,
    stops: [1024 ** 3, 2 * 1024 ** 3, 4 * 1024 ** 3],
    min: 1024 ** 3,
    max: 4 * 1024 ** 3,
    disabled: false,
    onChange,
  });
  const h = controller.panHandlers as unknown as Record<string, (...args: unknown[]) => unknown>;

  // Touch-down never claims responder so parent ScrollView receives vertical gestures
  expect(h.onStartShouldSetPanResponder?.({}, { dx: 0, dy: 0 })).toBe(false);
  expect(h.onPanResponderTerminationRequest?.({}, { dx: 0, dy: 0 })).toBe(true);
  expect(h.onShouldBlockNativeResponder?.({}, { dx: 0, dy: 0 })).toBe(false);

  // Vertical swipe starting on the slider does NOT claim responder
  expect(h.onMoveShouldSetPanResponder?.({}, { dx: 2, dy: 24 })).toBe(false);
  expect(h.onPanResponderTerminationRequest?.({}, { dx: 2, dy: 24 })).toBe(true);
  expect(onChange).not.toHaveBeenCalled();

  // Horizontal drag claims responder, blocks termination while dragging, and updates value
  expect(h.onMoveShouldSetPanResponder?.({}, { dx: 24, dy: 2 })).toBe(true);
  h.onPanResponderGrant?.({ nativeEvent: { pageX: 40, locationX: 20 } }, { dx: 0, dy: 0 });
  expect(h.onPanResponderTerminationRequest?.({}, { dx: 24, dy: 2 })).toBe(false);
  expect(h.onShouldBlockNativeResponder?.({}, { dx: 24, dy: 2 })).toBe(true);
  h.onPanResponderMove?.({ nativeEvent: { pageX: 211 } }, { dx: 171, dy: 0 });
  expect(onChange).toHaveBeenCalledWith(4 * 1024 ** 3);

  // Releasing resets drag state so future vertical scrolls are never blocked
  h.onPanResponderRelease?.({}, { dx: 0, dy: 0 });
  expect(h.onPanResponderTerminationRequest?.({}, { dx: 0, dy: 0 })).toBe(true);
  expect(h.onShouldBlockNativeResponder?.({}, { dx: 0, dy: 0 })).toBe(false);

  // Tap-to-seek updates value directly via Pressable without PanResponder claiming
  onChange.mockClear();
  controller.applyTap(100);
  expect(onChange).toHaveBeenCalledWith(2 * 1024 ** 3);
});

it("snaps unsnapped draft on first Approve tap with notice before submitting on second tap", async () => {
  answerQuestion.mockResolvedValue({});
  const GIB = 1024 ** 3;
  const q = {
    id: "res-snap-confirm",
    title: "Raise memory",
    approval: {
      action: "pod_raise",
      title: "Raise memory",
      controls: [
        {
          type: "memory_slider",
          id: "mem",
          label: "Memory",
          requested_bytes: 8 * GIB,
          min_bytes: 1 * GIB,
          max_bytes: 16 * GIB,
          step_bytes: 1 * GIB,
        },
      ],
    },
  };
  const container = await renderDetail({ question: q }, q);
  const input = container.querySelector('input[aria-label="Memory (GiB)"]') as HTMLInputElement;
  expect(input).toBeTruthy();

  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, "12.6");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });

  const approveBtn = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent === "Approve",
  );
  // First Approve tap snaps display to 13, shows notice, and does NOT submit
  await act(async () => approveBtn?.click());
  expect(answerQuestion).not.toHaveBeenCalled();
  expect(input.value).toBe("13");
  expect(container.textContent).toContain("13 GiB");

  // Second Approve tap submits the exact displayed snapped value (13 GiB)
  await act(async () => approveBtn?.click());
  expect(answerQuestion).toHaveBeenCalledWith(
    "res-snap-confirm",
    expect.objectContaining({
      approval_decision: expect.objectContaining({
        decision: "approved",
        granted: { memory_bytes: 13 * GIB },
      }),
    }),
  );
});
