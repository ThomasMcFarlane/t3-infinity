import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { AppText as Text, AppTextInput as Input } from "../../components/ui/AppText";
import { uuidv4 } from "../../lib/uuid";
import { File } from "expo-file-system";
import { getDocumentAsync } from "expo-document-picker";
import { removeDocumentPickerCacheFiles } from "../../lib/composerImages";
import { QuestionText } from "./QuestionText";
import { QuestionMedia } from "./QuestionMedia";
import {
  DEFAULT_DRAFT_SAVE_DEBOUNCE_MS,
  buildApprovalAnswerBody,
  buildPromptDraftPayload,
  buildStructuredAnswers,
  hydrateDraftsFromQuestion,
  isApprovalQuestion,
  isFailedQuestionEnvelope,
  isQuestionDetail,
  isQuestionExpired as expired,
  resolveApprovalOptions,
  resolveCpuControlSpec,
  resolveDurationControlSpec,
  resolveMemoryControlSpec,
  validateQuestionDrafts,
  type Draft,
  type Uploaded,
  type Drafts,
  type Prompt,
  type Question,
} from "./momento-api-client.mjs";
import { client } from "./useMomento";

export function Choice({
  label,
  selected,
  disabled,
  onPress,
}: {
  label: string;
  selected?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      className={`min-h-11 min-w-0 max-w-full justify-center rounded-2xl px-3 py-2 active:opacity-70 ${selected ? "bg-primary" : "bg-subtle"}`}
      style={{ opacity: disabled ? 0.5 : 1 }}
    >
      <Text className={selected ? "text-primary-foreground" : undefined}>{label}</Text>
    </Pressable>
  );
}

export { expired };

function PromptEditor({
  prompt,
  draft,
  update,
}: {
  prompt: Prompt;
  draft: Draft;
  update: (next: Draft) => void;
}) {
  const review = prompt.markdown_review;
  const comments = draft.markdownReview?.comments ?? [];
  const options = prompt.options ?? [];
  const selected = draft.selectedOptionIds;
  return (
    <View className="gap-2">
      <QuestionText className="font-t3-bold">{prompt.prompt ?? prompt.header}</QuestionText>
      {review && (
        <>
          <Input
            accessibilityLabel="Review document"
            multiline
            editable={review.allow_edit !== false}
            value={draft.markdownReview?.editedContent ?? review.content}
            onChangeText={(editedContent) =>
              update({ ...draft, markdownReview: { ...draft.markdownReview, editedContent } })
            }
          />
          {review.allow_comments !== false && (
            <>
              {comments.map((comment) => {
                const edit = (change: Partial<typeof comment>) =>
                  update({
                    ...draft,
                    markdownReview: {
                      ...draft.markdownReview,
                      comments: comments.map((c) =>
                        c.id === comment.id ? { ...c, ...change } : c,
                      ),
                    },
                  });
                return (
                  <View key={comment.id} className="gap-1">
                    <Input
                      multiline
                      placeholder="Quoted text"
                      value={comment.quote}
                      onChangeText={(quote) => edit({ quote })}
                    />
                    <Input
                      multiline
                      placeholder="Comment"
                      value={comment.comment}
                      onChangeText={(value) => edit({ comment: value })}
                    />
                    <Choice
                      label="Remove comment"
                      onPress={() =>
                        update({
                          ...draft,
                          markdownReview: {
                            ...draft.markdownReview,
                            comments: comments.filter((c) => c.id !== comment.id),
                          },
                        })
                      }
                    />
                  </View>
                );
              })}
              <Choice
                label="Add comment"
                onPress={() =>
                  update({
                    ...draft,
                    markdownReview: {
                      ...draft.markdownReview,
                      comments: [...comments, { id: uuidv4(), quote: "", comment: "" }],
                    },
                  })
                }
              />
            </>
          )}
        </>
      )}
      {options.map((option) => (
        <View key={option.id} className="gap-1">
          <Choice
            label={option.label + (option.recommended ? " · Recommended" : "")}
            selected={selected.includes(option.id)}
            onPress={() => {
              const ids = selected.includes(option.id)
                ? selected.filter((id) => id !== option.id)
                : prompt.multi_select
                  ? [...selected, option.id]
                  : [option.id];
              update({ ...draft, selectedOptionIds: ids });
            }}
          />
          {option.description && <QuestionText>{option.description}</QuestionText>}
          {option.warning && <QuestionText className="font-t3-bold">{option.warning}</QuestionText>}
        </View>
      ))}
      {(prompt.allow_free_text !== false || options.length > 0) && (
        <Input
          multiline
          placeholder={options.length ? "Add a note" : "Your reply"}
          value={draft.freeText}
          onChangeText={(freeText) => update({ ...draft, freeText })}
        />
      )}
    </View>
  );
}

async function updateFiles(questionId: string, files: Uploaded[], remove?: Uploaded) {
  if (remove) {
    await client.deleteQuestionAttachment(questionId, remove.id);
    return files.filter((f) => f.id !== remove.id);
  }
  const picked = await getDocumentAsync({ copyToCacheDirectory: true });
  const asset = picked.assets?.[0];
  if (!asset) return files;
  try {
    const file = new File(asset.uri);
    const result = await client.uploadQuestionAttachment(questionId, file, asset.name);
    const id = result.id ?? result.attachment_id;
    if (!id) throw new Error("The server did not return an attachment ID.");
    return [
      ...files,
      {
        id,
        filename: result.filename ?? asset.name,
        content_type: result.content_type ?? asset.mimeType ?? file.type,
        size_bytes: result.size_bytes ?? file.size,
      },
    ];
  } finally {
    await removeDocumentPickerCacheFiles([asset.uri]);
  }
}

// Serialise writes across a close and reopen. Only edited prompts are merged into a draft.
const saves = new Map<string, Promise<unknown>>();
const edited = new Map<string, Drafts>();
const uploads = new Map<string, Uploaded[]>();
type DetailProps = { question: Question; onResolved: () => void };

export function QuestionDetail(props: DetailProps) {
  const { question } = props;
  if (isQuestionDetail(question, question.id)) return <Editor key={question.id} {...props} />;
  return <LoadQuestion key={question.id} {...props} />;
}

function LoadQuestion({ question, onResolved }: DetailProps) {
  const [loaded, setLoaded] = useState<Question>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void client
      .getQuestion(question.id, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        if (isFailedQuestionEnvelope(data)) {
          setFailed(true);
          return;
        }
        const item = data && typeof data === "object" && "question" in data ? data.question : data;
        if (!isQuestionDetail(item, question.id) || (expired(item) && !isApprovalQuestion(item)))
          setFailed(true);
        else setLoaded(item);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [question.id, attempt]);
  // Recheck the combined props before any editor hooks or nested render paths run.
  const detail = loaded && { ...question, ...loaded };
  if (detail && isQuestionDetail(detail, question.id))
    return <Editor question={detail} onResolved={onResolved} />;
  if (failed || loaded)
    return (
      <Choice
        label="Could not load question · Retry"
        onPress={() => {
          setLoaded(undefined);
          setFailed(false);
          setAttempt(attempt + 1);
        }}
      />
    );
  return <Text>Loading question…</Text>;
}

function Editor({ question: q, onResolved }: { question: Question; onResolved: () => void }) {
  const [drafts, setDrafts] = useState<Drafts>(
    () => edited.get(q.id) ?? hydrateDraftsFromQuestion(q),
  );
  const pending = useRef<Record<string, unknown>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [files, setFiles] = useState<Uploaded[]>(() => uploads.get(q.id) ?? []);
  async function changeFiles(remove?: Uploaded) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const next = await updateFiles(q.id, files, remove);
      uploads.set(q.id, next);
      setFiles(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update attachments.");
    }
    lock.current = false;
    setBusy(false);
  }
  const approval = isApprovalQuestion(q);
  const labels = resolveApprovalOptions(q);
  const spec = resolveDurationControlSpec(
    q.approval?.controls?.find((c) => c?.type === "duration_select"),
  );
  const memSpec = resolveMemoryControlSpec(
    q.approval?.controls?.find((c) => c?.type === "memory_slider"),
  );
  const cpuSpec = resolveCpuControlSpec(
    q.approval?.controls?.find((c) => c?.type === "cpu_slider"),
  );
  const [duration, setDuration] = useState(String(spec?.requestedSecs ?? ""));
  const [memory, setMemory] = useState(String(memSpec?.requestedBytes ?? ""));
  const [cpu, setCpu] = useState(String(cpuSpec?.requestedMilli ?? ""));
  const seconds = Number(duration);
  const memoryBytes = Number(memory);
  const cpuMillis = Number(cpu);
  const invalid =
    (spec &&
      (!Number.isSafeInteger(seconds) ||
        seconds < spec.minSecs ||
        (spec.maxSecs !== null && seconds > spec.maxSecs) ||
        (!spec.allowCustom && !spec.stops.includes(seconds)))) ||
    (memSpec &&
      (!Number.isSafeInteger(memoryBytes) ||
        memoryBytes <= 0 ||
        memoryBytes < memSpec.minBytes ||
        memoryBytes > memSpec.maxBytes)) ||
    (cpuSpec &&
      (!Number.isSafeInteger(cpuMillis) ||
        cpuMillis <= 0 ||
        cpuMillis < cpuSpec.minMilli ||
        cpuMillis > cpuSpec.maxMilli));
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const changes = pending.current;
    if (!Object.keys(changes).length) return;
    pending.current = {};
    const save = (saves.get(q.id) ?? Promise.resolve())
      .then(() => client.saveQuestionDraft(q.id, changes))
      .catch(() => {
        setError("Draft did not sync. Your edits are still here.");
      })
      .finally(() => {
        if (saves.get(q.id) === save) saves.delete(q.id);
      });
    saves.set(q.id, save);
  }, [q.id]);
  useEffect(() => flush, [flush]);
  function checkAnswer(action: string) {
    if (action === "answer") {
      const validation = validateQuestionDrafts(q, drafts);
      const attachmentOnly =
        files.length > 0 && q.prompts?.length === 1 && q.prompts[0]?.allow_free_text !== false;
      if (!validation.valid && !attachmentOnly) throw new Error(validation.error);
    }
    if (action === "approved" && (invalid || expired(q))) {
      throw new Error("Check the grant controls and expiry.");
    }
  }
  async function submit(action: "answer" | "dismiss" | "approved" | "denied") {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      flush();
      await saves.get(q.id);
      checkAnswer(action);
      if (action === "dismiss") await client.dismissQuestion(q.id);
      else if (action === "answer") {
        await client.answerQuestion(q.id, {
          answers: buildStructuredAnswers(q, drafts),
          answer_source: null,
          ...(files.length ? { attachments: files } : {}),
        });
      } else {
        const grantedOverrides: {
          duration_seconds?: number;
          memory_bytes?: number;
          cpu_millis?: number;
        } = {};
        if (action === "approved") {
          if (spec) grantedOverrides.duration_seconds = seconds;
          if (memSpec) grantedOverrides.memory_bytes = memoryBytes;
          if (cpuSpec) grantedOverrides.cpu_millis = cpuMillis;
        }
        await client.answerQuestion(
          q.id,
          buildApprovalAnswerBody(q, {
            reason,
            decision: action,
            ...(Object.keys(grantedOverrides).length > 0 ? { grantedOverrides } : {}),
          }),
        );
      }
      uploads.delete(q.id);
      edited.delete(q.id);
      onResolved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Reply failed. Try again.");
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <View className="gap-3" pointerEvents={busy ? "none" : "auto"}>
      {q.context && <QuestionText>{q.context}</QuestionText>}
      {approval ? (
        <>
          {q.prompts?.map((p, index) => (
            <View key={p.id}>
              <QuestionText>{p.prompt}</QuestionText>
              <QuestionMedia question={q} index={index} />
              {p.options?.map((o) => (
                <QuestionText key={o.id}>
                  {[o.label, o.description, o.warning].filter(Boolean).join(" · ")}
                </QuestionText>
              ))}
            </View>
          ))}
          {q.approval && (
            <Text selectable className="text-sm">
              {JSON.stringify(q.approval, null, 2)}
            </Text>
          )}
          {spec && (
            <>
              <Text>{spec.label} · seconds</Text>
              <View className="flex-row flex-wrap gap-2">
                {spec.stops.map((stop) => (
                  <Choice
                    key={stop}
                    label={String(stop)}
                    selected={stop === seconds}
                    onPress={() => setDuration(String(stop))}
                  />
                ))}
              </View>
              {spec.allowCustom && (
                <Input
                  accessibilityLabel="Duration in seconds"
                  keyboardType="number-pad"
                  value={duration}
                  onChangeText={setDuration}
                />
              )}
              {invalid && <Text>Enter a valid duration before approval.</Text>}
            </>
          )}
          {memSpec && (
            <>
              <Text>{memSpec.label} · bytes</Text>
              <View className="flex-row flex-wrap gap-2">
                {memSpec.stops.slice(0, 6).map((stop) => (
                  <Choice
                    key={stop}
                    label={`${Math.round(stop / (1024 ** 2))} MiB`}
                    selected={stop === memoryBytes}
                    onPress={() => setMemory(String(stop))}
                  />
                ))}
              </View>
              <Input
                accessibilityLabel="Memory in bytes"
                keyboardType="number-pad"
                value={memory}
                onChangeText={setMemory}
              />
            </>
          )}
          {cpuSpec && (
            <>
              <Text>{cpuSpec.label} · millicores</Text>
              <View className="flex-row flex-wrap gap-2">
                {cpuSpec.stops.slice(0, 6).map((stop) => (
                  <Choice
                    key={stop}
                    label={`${(stop / 1000).toFixed(2).replace(/\.?0+$/, "")} cores`}
                    selected={stop === cpuMillis}
                    onPress={() => setCpu(String(stop))}
                  />
                ))}
              </View>
              <Input
                accessibilityLabel="CPU in millicores"
                keyboardType="number-pad"
                value={cpu}
                onChangeText={setCpu}
              />
            </>
          )}
          <Input
            multiline
            placeholder="Reason (optional)"
            value={reason}
            onChangeText={setReason}
          />
          <View className="flex-row flex-wrap gap-2">
            <Choice
              label={labels?.denyOption.label ?? "Deny"}
              onPress={() => void submit("denied")}
            />
            <Choice
              label={labels?.approveOption.label ?? "Approve"}
              disabled={Boolean(invalid || expired(q))}
              selected
              onPress={() => void submit("approved")}
            />
          </View>
        </>
      ) : (
        <>
          {q.prompts?.map((p, index) => (
            <View key={p.id} className="gap-2">
              <QuestionMedia question={q} index={index} />
              <PromptEditor
                prompt={p}
                draft={drafts[p.id] ?? { selectedOptionIds: [], freeText: "" }}
                update={(next) => {
                  const changed = { ...drafts, [p.id]: next };
                  edited.set(q.id, changed);
                  setDrafts(changed);
                  pending.current[p.id] = buildPromptDraftPayload(p, next);
                  clearTimeout(timer.current);
                  timer.current = setTimeout(flush, DEFAULT_DRAFT_SAVE_DEBOUNCE_MS);
                }}
              />
            </View>
          ))}
          {files.map((file) => (
            <Choice
              key={file.id}
              label={"Remove " + file.filename}
              onPress={() => void changeFiles(file)}
            />
          ))}
          <Choice label="Attach file" onPress={() => void changeFiles()} />
          <View className="flex-row flex-wrap gap-2">
            <Choice
              label="Dismiss"
              onPress={() =>
                Alert.alert("Dismiss this question?", q.title, [
                  { text: "Cancel", style: "cancel" },
                  { text: "Dismiss", style: "destructive", onPress: () => void submit("dismiss") },
                ])
              }
            />
            <Choice label="Send answer" selected onPress={() => void submit("answer")} />
          </View>
        </>
      )}
      {busy && <Text>Working…</Text>}
      {!!error && <Text accessibilityRole="alert">{error}</Text>}
    </View>
  );
}
