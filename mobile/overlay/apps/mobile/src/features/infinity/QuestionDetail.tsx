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
  formatDurationShort,
  formatExpiryCountdown,
  parseApprovalCard,
  parseDurationString,
} from "./approvalCard";
import { ReadyForTestIcon } from "./PillBar";
import { getPromptPaginationState, stepNext, stepPrev } from "./pagination";
import {
  DEFAULT_DRAFT_SAVE_DEBOUNCE_MS,
  buildApprovalAnswerBody,
  buildPromptDraftPayload,
  buildStructuredAnswers,
  groupReadyForTestPrompts,
  hydrateDraftsFromQuestion,
  isApprovalQuestion,
  isFailedQuestionEnvelope,
  isQuestionDetail,
  isQuestionExpired as expired,
  isReadyForTestQuestion,
  resolveApprovalOptions,
  resolveCpuControlSpec,
  resolveDurationControlSpec,
  resolveGrantScopeControlSpec,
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
      className={`min-h-10 min-w-0 max-w-full justify-center rounded-xl px-3 py-2 active:opacity-70 ${selected ? "bg-primary" : "bg-subtle"}`}
      style={{ opacity: disabled ? 0.5 : 1 }}
    >
      <Text
        className={`text-center text-sm font-t3-medium ${selected ? "text-primary-foreground" : "text-foreground"}`}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export { expired };

function ExpiryBadge({
  expiresAt,
  now,
}: {
  expiresAt: string | number | null;
  now: number;
}) {
  const info = formatExpiryCountdown(expiresAt, now);
  if (!info) return null;
  const toneClass = info.expired
    ? "bg-red-500/15 text-red-400"
    : info.urgent
      ? "bg-amber-500/20 text-amber-400"
      : "bg-subtle text-foreground-muted";
  return (
    <View className={`rounded-full px-2 py-0.5 ${toneClass}`}>
      <Text className={`text-[11px] font-t3-medium ${info.expired ? "text-red-400" : info.urgent ? "text-amber-400" : "text-foreground-muted"}`}>
        {info.label}
      </Text>
    </View>
  );
}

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
  const headerText =
    prompt.header && prompt.header.trim() && prompt.header.trim() !== prompt.prompt?.trim()
      ? prompt.header.trim()
      : null;

  return (
    <View className="min-w-0 gap-2.5">
      {headerText && (
        <Text className="text-xs font-t3-bold uppercase tracking-wide text-foreground-muted">
          {headerText}
        </Text>
      )}
      {prompt.prompt && (
        <QuestionText className="text-sm leading-5 text-foreground">{prompt.prompt}</QuestionText>
      )}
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
      {options.length > 0 && (
        <View className="min-w-0 gap-1.5">
          {options.map((option) => {
            const isSelected = selected.includes(option.id);
            return (
              <Pressable
                key={option.id}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                onPress={() => {
                  const ids = isSelected
                    ? selected.filter((id) => id !== option.id)
                    : prompt.multi_select
                      ? [...selected, option.id]
                      : [option.id];
                  update({ ...draft, selectedOptionIds: ids });
                }}
                className={`min-w-0 rounded-xl border px-3 py-2.5 active:opacity-75 ${
                  isSelected
                    ? "border-primary bg-primary/10"
                    : "border-input-border/70 bg-subtle/70"
                }`}
              >
                <View className="min-w-0 flex-row items-center gap-2">
                  <View
                    className={`size-4 shrink-0 items-center justify-center ${
                      prompt.multi_select ? "rounded" : "rounded-full"
                    } border ${
                      isSelected ? "border-primary bg-primary" : "border-foreground-muted/60"
                    }`}
                  >
                    {isSelected && <View className="size-1.5 rounded-full bg-primary-foreground" />}
                  </View>
                  <Text
                    className={`min-w-0 flex-1 text-sm ${
                      isSelected ? "font-t3-bold text-foreground" : "font-t3-medium text-foreground"
                    }`}
                  >
                    {option.label}
                  </Text>
                  {option.recommended && (
                    <View className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5">
                      <Text className="text-[11px] font-t3-medium text-primary-text">
                        Recommended
                      </Text>
                    </View>
                  )}
                </View>
                {option.description && (
                  <View className="mt-1 pl-6">
                    <QuestionText inline className="text-xs leading-4 text-foreground-muted">
                      {option.description}
                    </QuestionText>
                  </View>
                )}
                {option.warning && (
                  <View className="mt-1 pl-6">
                    <QuestionText inline className="text-xs font-t3-medium leading-4 text-amber-400">
                      {option.warning}
                    </QuestionText>
                  </View>
                )}
              </Pressable>
            );
          })}
        </View>
      )}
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
  const [stepIndex, setStepIndex] = useState(0);
  const [showTechDetails, setShowTechDetails] = useState(false);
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
  const parsedApproval = approval ? parseApprovalCard(q) : null;
  const labels = resolveApprovalOptions(q);
  const controls = q.approval?.controls;
  const effectiveExpiresAt = parsedApproval?.expiresAt ?? null;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!approval || effectiveExpiresAt === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [approval, effectiveExpiresAt]);
  const isExpired =
    expired(q, now) || Boolean(formatExpiryCountdown(effectiveExpiresAt, now)?.expired);
  const spec = resolveDurationControlSpec(
    controls?.find((c) => c?.type === "duration_select"),
  );
  const memSpec = resolveMemoryControlSpec(
    controls?.find((c) => c?.type === "memory_slider"),
  );
  const cpuSpec = resolveCpuControlSpec(
    controls?.find((c) => c?.type === "cpu_slider"),
  );
  const scopeSpec = resolveGrantScopeControlSpec(
    controls?.find((c) => c?.type === "grant_scope_select"),
  );
  const [durationText, setDurationText] = useState(
    spec ? formatDurationShort(spec.requestedSecs) : "",
  );
  const [durationSecs, setDurationSecs] = useState<number>(spec?.requestedSecs ?? 0);
  const [memory, setMemory] = useState(String(memSpec?.requestedBytes ?? ""));
  const [cpu, setCpu] = useState(String(cpuSpec?.requestedMilli ?? ""));
  const [grantScope, setGrantScope] = useState(scopeSpec?.requestedScope ?? "");
  const durationParsed = spec
    ? parseDurationString(durationText, {
        minSecs: spec.minSecs,
        maxSecs: spec.maxSecs,
        allowCustom: spec.allowCustom,
        allowedSecs: spec.stops,
      })
    : null;
  const seconds = durationParsed?.ok ? durationParsed.secs : durationSecs;
  const memoryBytes = Number(memory);
  const cpuMillis = Number(cpu);
  const invalid =
    (spec && !durationParsed?.ok) ||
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
    if (action === "approved") {
      const expiredNow =
        expired(q) || Boolean(formatExpiryCountdown(effectiveExpiresAt)?.expired);
      if (invalid || expiredNow) {
        throw new Error("Check the grant controls and expiry.");
      }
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
          grant_scope?: string;
        } = {};
        if (action === "approved") {
          if (spec) grantedOverrides.duration_seconds = seconds;
          if (memSpec) grantedOverrides.memory_bytes = memoryBytes;
          if (cpuSpec) grantedOverrides.cpu_millis = cpuMillis;
          if (scopeSpec && grantScope) grantedOverrides.grant_scope = grantScope;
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

  const isRft = !approval && isReadyForTestQuestion(q);
  const effectivePrompts = !approval ? groupReadyForTestPrompts(q) : [];
  const pagination = !approval ? getPromptPaginationState(effectivePrompts, stepIndex, drafts) : null;

  return (
    <View className="min-w-0 gap-2.5" pointerEvents={busy ? "none" : "auto"}>
      {approval && parsedApproval ? (
        <>
          <View className="min-w-0 flex-row flex-wrap items-center gap-1.5">
            <View className="rounded-full bg-amber-500/20 px-2 py-0.5">
              <Text className="text-[11px] font-t3-bold text-amber-400">
                {parsedApproval.actionBadge}
              </Text>
            </View>
            {parsedApproval.scopeBadge && (
              <View className="rounded-full bg-subtle px-2 py-0.5">
                <Text className="text-[11px] font-t3-medium text-foreground-muted">
                  {parsedApproval.scopeBadge}
                </Text>
              </View>
            )}
            <ExpiryBadge expiresAt={effectiveExpiresAt} now={now} />
          </View>

          {!!parsedApproval.summary && (
            <QuestionText className="text-sm leading-5 text-foreground">
              {parsedApproval.summary}
            </QuestionText>
          )}
          {!!parsedApproval.reason && (
            <QuestionText className="text-xs leading-4 text-foreground-muted">
              {parsedApproval.reason}
            </QuestionText>
          )}
          {!!parsedApproval.promptText && (
            <QuestionText className="text-sm leading-5 text-foreground">
              {parsedApproval.promptText}
            </QuestionText>
          )}
          {q.prompts?.map((p, index) => (
            <QuestionMedia key={p.id} question={q} index={index} />
          ))}

          {parsedApproval.metadataRows.length > 0 && (
            <View className="min-w-0 gap-1.5 rounded-xl border border-input-border/60 bg-subtle/50 px-3 py-2">
              {parsedApproval.metadataRows.map((row, idx) => (
                <View key={`${row.label}-${idx}`} className="min-w-0 flex-row items-start gap-2">
                  <Text className="w-20 shrink-0 text-xs font-t3-medium text-foreground-muted">
                    {row.label}
                  </Text>
                  <Text selectable className="min-w-0 flex-1 text-xs text-foreground">
                    {row.value}
                  </Text>
                </View>
              ))}
            </View>
          )}

          {parsedApproval.readOnlyControlRows.length > 0 && (
            <View className="min-w-0 gap-1 rounded-xl border border-input-border/60 bg-subtle/40 px-3 py-2">
              <Text className="text-[11px] font-t3-medium text-foreground-muted">
                Requested limits (read-only)
              </Text>
              {parsedApproval.readOnlyControlRows.map((row, idx) => (
                <View key={`${row.label}-${idx}`} className="min-w-0 flex-row items-start gap-2">
                  <Text className="w-20 shrink-0 text-xs font-t3-medium text-foreground-muted">
                    {row.label}
                  </Text>
                  <Text selectable className="min-w-0 flex-1 text-xs text-foreground">
                    {row.value}
                  </Text>
                </View>
              ))}
            </View>
          )}

          {scopeSpec && (
            <View className="min-w-0 gap-1.5 border-b border-input-border/60 pb-2.5">
              <Text className="text-xs font-t3-medium text-foreground-muted">
                {scopeSpec.label}
              </Text>
              <View className="min-w-0 flex-row flex-wrap gap-3 border-b border-input-border/40 pb-1.5">
                {scopeSpec.options.map((opt) => {
                  const active = opt.value === grantScope;
                  return (
                    <Pressable
                      key={opt.value}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: active }}
                      onPress={() => setGrantScope(opt.value)}
                      className={`min-w-0 pb-1 ${active ? "border-b-2 border-primary" : "border-b-2 border-transparent"}`}
                    >
                      <Text
                        className={`text-xs font-t3-bold ${active ? "text-foreground" : "text-foreground-muted"}`}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {(() => {
                const activeOpt = scopeSpec.options.find((opt) => opt.value === grantScope);
                return activeOpt?.description ? (
                  <Text className="min-w-0 text-xs text-foreground-muted">
                    {activeOpt.description}
                  </Text>
                ) : null;
              })()}
            </View>
          )}
          {spec && (
            <View className="min-w-0 gap-1.5 border-b border-input-border/60 pb-2.5">
              <View className="min-w-0 flex-row items-center justify-between gap-2">
                <Text className="min-w-0 shrink text-xs font-t3-medium text-foreground-muted">
                  {spec.label}
                </Text>
                <Text className="font-mono text-xs font-t3-bold text-foreground">
                  {formatDurationShort(seconds)}
                </Text>
              </View>
              <View className="min-w-0 flex-row flex-wrap items-center gap-1.5">
                {spec.stops.slice(0, 6).map((stop) => {
                  const active = stop === seconds;
                  return (
                    <Pressable
                      key={stop}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => {
                        setDurationSecs(stop);
                        setDurationText(formatDurationShort(stop));
                      }}
                      className={`rounded-full border px-2.5 py-1 active:opacity-70 ${
                        active
                          ? "border-amber-500/60 bg-subtle"
                          : "border-input-border/60 bg-transparent"
                      }`}
                    >
                      <Text
                        className={`font-mono text-[11px] ${
                          active ? "font-t3-bold text-foreground" : "text-foreground-muted"
                        }`}
                      >
                        {formatDurationShort(stop)}
                      </Text>
                    </Pressable>
                  );
                })}
                {spec.allowCustom && (
                  <Input
                    accessibilityLabel="Custom duration"
                    placeholder="e.g. 45m"
                    value={durationText}
                    onChangeText={(text) => {
                      setDurationText(text);
                      const parsed = parseDurationString(text, {
                        minSecs: spec.minSecs,
                        maxSecs: spec.maxSecs,
                        allowCustom: spec.allowCustom,
                        allowedSecs: spec.stops,
                      });
                      if (parsed.ok) setDurationSecs(parsed.secs);
                    }}
                    autoCapitalize="none"
                    autoCorrect={false}
                    className="min-w-[76px] max-w-[110px] shrink border-b border-input-border px-2 py-1 font-mono text-xs text-foreground"
                  />
                )}
              </View>
              {durationParsed && !durationParsed.ok && (
                <Text className="text-xs text-red-400">
                  {durationParsed.error}
                </Text>
              )}
            </View>
          )}
          {memSpec && (
            <View className="min-w-0 gap-1.5 border-b border-input-border/60 pb-2.5">
              <View className="min-w-0 flex-row items-center justify-between gap-2">
                <Text className="min-w-0 shrink text-xs font-t3-medium text-foreground-muted">
                  {memSpec.label} · memory
                </Text>
                <Text className="font-mono text-xs font-t3-bold text-foreground">
                  {memoryBytes >= 1024 ** 3
                    ? `${(memoryBytes / 1024 ** 3).toFixed(memoryBytes % 1024 ** 3 === 0 ? 0 : 1)} GiB`
                    : `${Math.round(memoryBytes / 1024 ** 2)} MiB`}
                </Text>
              </View>
              <View className="flex-row flex-wrap gap-1.5">
                {memSpec.stops.slice(0, 6).map((stop) => (
                  <Choice
                    key={stop}
                    label={
                      stop >= 1024 ** 3
                        ? `${(stop / 1024 ** 3).toFixed(stop % 1024 ** 3 === 0 ? 0 : 1)} GiB`
                        : `${Math.round(stop / (1024 ** 2))} MiB`
                    }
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
            </View>
          )}
          {cpuSpec && (
            <View className="min-w-0 gap-1.5 border-b border-input-border/60 pb-2.5">
              <View className="min-w-0 flex-row items-center justify-between gap-2">
                <Text className="min-w-0 shrink text-xs font-t3-medium text-foreground-muted">
                  {cpuSpec.label} · CPU
                </Text>
                <Text className="font-mono text-xs font-t3-bold text-foreground">
                  {`${(cpuMillis / 1000).toFixed(2).replace(/\.?0+$/, "")} CPU`}
                </Text>
              </View>
              <View className="flex-row flex-wrap gap-1.5">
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
            </View>
          )}

          {(parsedApproval.technicalRows.length > 0 || parsedApproval.rawJson) && (
            <View className="min-w-0 gap-1.5">
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showTechDetails }}
                onPress={() => setShowTechDetails((prev) => !prev)}
                className="self-start rounded-lg px-1 py-0.5 active:opacity-70"
              >
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  {showTechDetails ? "▾ Hide details" : "▸ Details"}
                </Text>
              </Pressable>
              {showTechDetails && (
                <View className="min-w-0 gap-1.5 rounded-xl border border-input-border/60 bg-subtle/40 px-2.5 py-2">
                  {parsedApproval.technicalRows.map((row, idx) => (
                    <View key={`${row.label}-${idx}`} className="min-w-0 flex-row items-start gap-2">
                      <Text className="w-24 shrink-0 text-[11px] text-foreground-muted">
                        {row.label}
                      </Text>
                      <Text selectable className="min-w-0 flex-1 font-mono text-[11px] text-foreground-muted">
                        {row.value}
                      </Text>
                    </View>
                  ))}
                  {parsedApproval.rawJson && (
                    <Text selectable className="mt-1 font-mono text-[10px] leading-4 text-foreground-muted">
                      {parsedApproval.rawJson}
                    </Text>
                  )}
                </View>
              )}
            </View>
          )}

          {labels &&
            [labels.approveOption, labels.denyOption].map((option) => (
              <View key={option.id} className="min-w-0 gap-1">
                {!!option.description && (
                  <QuestionText inline className="text-xs leading-4 text-foreground-muted">
                    {`${option.label}: ${option.description}`}
                  </QuestionText>
                )}
                {!!option.warning && (
                  <View
                    accessibilityRole="text"
                    className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5"
                  >
                    <QuestionText
                      inline
                      className="text-xs font-t3-medium leading-4 text-amber-400"
                    >
                      {`${option.label}: ${option.warning}`}
                    </QuestionText>
                  </View>
                )}
              </View>
            ))}

          <Input
            multiline
            placeholder="Reason (optional)"
            value={reason}
            onChangeText={setReason}
          />
          <View className="flex-row gap-2">
            <View className="min-w-0 flex-1">
              <Choice
                label={labels?.denyOption.label ?? "Deny"}
                onPress={() => void submit("denied")}
              />
            </View>
            <View className="min-w-0 flex-1">
              <Choice
                label={labels?.approveOption.label ?? "Approve"}
                disabled={Boolean(invalid || isExpired)}
                selected
                onPress={() => void submit("approved")}
              />
            </View>
          </View>
        </>
      ) : (
        <>
          {isRft && (
            <View className="min-w-0 flex-row items-center gap-1.5 border-b border-input-border/60 pb-2">
              <ReadyForTestIcon size={13} />
              <Text className="min-w-0 shrink text-xs font-t3-bold text-foreground-muted">
                Ready for test
              </Text>
            </View>
          )}
          {q.context && <QuestionText>{q.context}</QuestionText>}
          {pagination?.isMulti && (
            <View className="min-w-0 flex-row items-center justify-between gap-2 border-b border-input-border/60 pb-2">
              <Text className="text-xs font-t3-medium text-foreground-muted">
                {isRft ? `${pagination.index + 1} / ${pagination.total}` : `Question ${pagination.index + 1} of ${pagination.total}`}
              </Text>
              <View className="flex-row flex-wrap items-center gap-1">
                {pagination.answeredSteps.map((answered, idx) => {
                  const isCurrent = idx === pagination.index;
                  return (
                    <Pressable
                      key={idx}
                      accessibilityRole="button"
                      accessibilityLabel={`Question ${idx + 1}`}
                      accessibilityState={{ selected: isCurrent }}
                      onPress={() => {
                        flush();
                        setStepIndex(idx);
                      }}
                      className={`min-h-6 min-w-6 items-center justify-center rounded-full px-1.5 ${
                        isCurrent
                          ? "bg-primary"
                          : answered
                            ? "bg-primary/20"
                            : "bg-subtle"
                      }`}
                    >
                      <Text
                        className={`text-[11px] font-t3-bold ${
                          isCurrent
                            ? "text-primary-foreground"
                            : answered
                              ? "text-primary-text"
                              : "text-foreground-muted"
                        }`}
                      >
                        {idx + 1}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}
          {pagination?.currentPrompt && (
            <View key={pagination.currentPrompt.id} className="min-w-0 gap-2">
              <QuestionMedia question={q} index={pagination.index} />
              <PromptEditor
                prompt={pagination.currentPrompt}
                draft={drafts[pagination.currentPrompt.id] ?? { selectedOptionIds: [], freeText: "" }}
                update={(next) => {
                  const prompt = pagination.currentPrompt!;
                  const changed = { ...drafts, [prompt.id]: next };
                  edited.set(q.id, changed);
                  setDrafts(changed);
                  pending.current[prompt.id] = buildPromptDraftPayload(prompt, next);
                  clearTimeout(timer.current);
                  timer.current = setTimeout(flush, DEFAULT_DRAFT_SAVE_DEBOUNCE_MS);
                }}
              />
            </View>
          )}
          {files.map((file) => (
            <Choice
              key={file.id}
              label={"Remove " + file.filename}
              onPress={() => void changeFiles(file)}
            />
          ))}
          <Choice label="Attach file" onPress={() => void changeFiles()} />
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <Choice
              label="Dismiss"
              onPress={() =>
                Alert.alert("Dismiss this question?", q.title, [
                  { text: "Cancel", style: "cancel" },
                  { text: "Dismiss", style: "destructive", onPress: () => void submit("dismiss") },
                ])
              }
            />
            <View className="flex-row items-center gap-2">
              {pagination?.isMulti && !pagination.isFirst && (
                <Choice
                  label="Prev"
                  onPress={() => {
                    flush();
                    setStepIndex((prev) => stepPrev(prev, pagination.total));
                  }}
                />
              )}
              {pagination?.isMulti && !pagination.isLast ? (
                <Choice
                  label="Next"
                  selected
                  onPress={() => {
                    flush();
                    setStepIndex((prev) => stepNext(prev, pagination.total));
                  }}
                />
              ) : (
                <Choice label="Send answer" selected onPress={() => void submit("answer")} />
              )}
            </View>
          </View>
        </>
      )}
      {busy && <Text className="text-xs text-foreground-muted">Working…</Text>}
      {!!error && (
        <Text accessibilityRole="alert" className="text-xs text-red-400">
          {error}
        </Text>
      )}
    </View>
  );
}
