import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { Pressable, ScrollView, TextInput, View } from "react-native";
import { File } from "expo-file-system";
import { getDocumentAsync } from "expo-document-picker";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { removeDocumentPickerCacheFiles } from "../../lib/composerImages";
import { uuidv4 } from "../../lib/uuid";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import {
  GENERAL_COMMENT_QUOTE,
  appendAttachmentsMarkdown,
  normalizeAdrComment,
  normalizeAdrConflicts,
  normalizeAdrDetail,
  validateAdrDecisionPayload,
  type AdrComment,
  type AdrDecision,
  type AdrDetail as AdrDetailModel,
  type AdrInlineComment,
  type AdrSummary,
  type QuestionAttachment,
} from "./momento-api-client.mjs";
import { getPillCopy } from "./pillI18n";
import { isMdxDocument } from "./markdown";
import { QuestionText } from "./QuestionText";
import { UnifiedCardComposer, type UnifiedCardAttachment } from "./UnifiedCardComposer";
import { client, subscribeMomentoAdrRefresh } from "./useMomento";

type UploadedProjectAttachment = UnifiedCardAttachment & {
  meta?: QuestionAttachment;
};

function formatAdrStatus(status: string | undefined, copy: ReturnType<typeof getPillCopy>): string {
  switch (String(status ?? "").toLowerCase()) {
    case "proposed": return copy.adrStatusProposed;
    case "approved": return copy.adrStatusApproved;
    case "changes_requested": return copy.adrStatusChangesRequested;
    case "rejected": return copy.adrStatusRejected;
    case "deprecated": return copy.adrStatusDeprecated;
    case "superseded": return copy.adrStatusSuperseded;
    default: return String(status ?? "");
  }
}

function formatImplStatus(status: string | undefined, copy: ReturnType<typeof getPillCopy>): string {
  switch (String(status ?? "").toLowerCase()) {
    case "not_started": return copy.adrImplNotStarted;
    case "in_progress": return copy.adrImplInProgress;
    case "partial": return copy.adrImplPartial;
    case "implemented": return copy.adrImplImplemented;
    case "verified": return copy.adrImplVerified;
    case "not_applicable": return copy.adrImplNotApplicable;
    default: return String(status ?? "");
  }
}

function isConflictError(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && (err as { status?: unknown }).status === 409);
}

let inlineCommentSeq = 0;
function makeInlineCommentId(): string {
  inlineCommentSeq += 1;
  return `c-${Date.now().toString(36)}-${inlineCommentSeq}`;
}

function formatAdrCommentTime(iso: string, copy: ReturnType<typeof getPillCopy>): string {
  if (!iso.trim()) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return copy.adrJustNow;
  if (diffSec < 3600) return copy.adrMinutesAgo(Math.floor(diffSec / 60));
  if (diffSec < 86400) return copy.adrHoursAgo(Math.floor(diffSec / 3600));
  return new Date(ts).toISOString().slice(0, 10);
}

function formatAdrCommentKind(kind: string, copy: ReturnType<typeof getPillCopy>): string {
  switch (kind.toLowerCase()) {
    case "question": return copy.adrCommentKindQuestion;
    case "reply": return copy.adrCommentKindReply;
    default: return copy.adrCommentKindComment;
  }
}

async function submitAdrQuestionRequest(
  adrId: string,
  body: string,
  idempotencyKey?: string,
): Promise<{ ok: true; comment: AdrComment | null } | { ok: false; error: unknown }> {
  return client.addAdrComment(adrId, { body, kind: "question" }, idempotencyKey ? { idempotencyKey } : undefined).then(
    (res) => ({ ok: true as const, comment: normalizeAdrComment(res?.comment ?? res) }),
    (err) => ({ ok: false as const, error: err }),
  );
}

async function fetchAdrDetailRequest(
  adrId: string,
  signal?: AbortSignal,
): Promise<{ ok: true; detail: AdrDetailModel | null } | { ok: false; error: unknown }> {
  return client.getAdr(adrId, signal).then(
    (res) => ({ ok: true as const, detail: normalizeAdrDetail(res) }),
    (err) => ({ ok: false as const, error: err }),
  );
}

async function pickAndUploadProjectAttachmentFile(
  projectSlug: string | undefined,
  setter: Dispatch<SetStateAction<UploadedProjectAttachment[]>>,
  setActionError: Dispatch<SetStateAction<string | null>>,
): Promise<void> {
  if (!projectSlug) {
    setActionError("Project slug is required to upload attachments.");
    return;
  }
  const picked = await getDocumentAsync({ copyToCacheDirectory: true });
  const asset = picked.assets?.[0];
  if (!asset) return;
  const localId = `adr-att-${uuidv4()}`;
  setActionError(null);
  setter((prev) => [
    ...prev,
    { id: localId, filename: asset.name, status: "uploading", progress: 15 },
  ]);
  try {
    const file = new File(asset.uri);
    const uploaded = await client.uploadProjectAttachment(projectSlug, file, asset.name);
    const id = uploaded?.id ?? uploaded?.attachment_id ?? localId;
    const meta: QuestionAttachment = {
      id,
      filename: uploaded?.filename ?? asset.name,
      content_type: uploaded?.content_type ?? asset.mimeType ?? file.type,
      size_bytes: uploaded?.size_bytes ?? file.size,
      url: uploaded?.url,
    };
    setter((prev) =>
      prev.map((item) =>
        item.id === localId
          ? { id, filename: meta.filename ?? asset.name ?? undefined, status: "ready", progress: 100, meta }
          : item,
      ),
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Could not upload attachment.";
    setActionError(msg);
    setter((prev) =>
      prev.map((item) =>
        item.id === localId ? { ...item, status: "error", progress: undefined, error: msg } : item,
      ),
    );
  } finally {
    await removeDocumentPickerCacheFiles([asset.uri]);
  }
}

export type AdrDetailProps = {
  adr: AdrSummary | AdrDetailModel;
  onSelectAdr?: (adrId: string) => void;
  onDone?: () => void;
};

export function AdrDetail({ adr: initialAdr, onSelectAdr, onDone }: AdrDetailProps) {
  const { colors, colorScheme } = useControlTheme();
  const dark = colorScheme === "dark";
  const locale = useFormattingLocale();
  const copy = getPillCopy(locale);
  const voice = useGlobalVoiceInput();

  const [detail, setDetail] = useState<AdrDetailModel | null>(() =>
    "body_markdown" in initialAdr && typeof initialAdr.body_markdown === "string"
      ? (normalizeAdrDetail(initialAdr) as AdrDetailModel)
      : null,
  );
  const [loading, setLoading] = useState<boolean>(!detail);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editedMarkdown, setEditedMarkdown] = useState<string>(detail?.body_markdown ?? "");
  const [inlineComments, setInlineComments] = useState<AdrInlineComment[]>(detail?.inline_comments ?? []);
  const [quoteDraft, setQuoteDraft] = useState("");
  const [inlineCommentDraft, setInlineCommentDraft] = useState("");
  const [inlineAttachments, setInlineAttachments] = useState<UploadedProjectAttachment[]>([]);
  const [comment, setComment] = useState("");
  const [decisionAttachments, setDecisionAttachments] = useState<UploadedProjectAttachment[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [questionDraft, setQuestionDraft] = useState("");
  const [questionAttachments, setQuestionAttachments] = useState<UploadedProjectAttachment[]>([]);
  const [questionSubmitting, setQuestionSubmitting] = useState(false);
  const [questionError, setQuestionError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const detailRef = useRef<AdrDetailModel | null>(detail);
  const questionIdempotencyRef = useRef<{ adrId: string; text: string; key: string } | null>(null);

  const fetchDetail = async (adrId: string, signal?: AbortSignal, options?: { notifyRevisionReset?: boolean; previousRevision?: number; silent?: boolean; manual?: boolean }) => {
    if (!options?.silent) {
      setLoading(true);
      setLoadError(null);
    }
    if (options?.manual) {
      setRefreshError(null);
    }
    const result = await fetchAdrDetailRequest(adrId, signal);
    if (signal?.aborted) return;
    if (result.ok) {
      const norm = result.detail;
      if (norm) {
        const prev = detailRef.current;
        const previousRevision = options?.previousRevision ?? prev?.revision;
        const isStaleRefresh =
          (options?.silent || options?.manual) &&
          previousRevision !== undefined &&
          norm.revision < previousRevision;
        if (!isStaleRefresh) {
          const revisionChanged = previousRevision !== undefined && norm.revision !== previousRevision;
          detailRef.current = norm;
          setDetail(norm);
          setLoadError(null);
          if (!options?.silent || revisionChanged || !prev) {
            setEditedMarkdown(norm.body_markdown);
            setInlineComments(norm.inline_comments ?? []);
          }
          if (revisionChanged && (options?.silent || options?.notifyRevisionReset)) {
            setEditing(false);
            setActionNotice(copy.adrUpdatedRemotely);
          }
        }
        if (options?.manual) {
          setRefreshError(null);
        }
      }
    } else if (options?.manual) {
      setRefreshError(result.error instanceof Error ? result.error.message : copy.adrLoadError);
    } else if (!options?.silent) {
      setLoadError(result.error instanceof Error ? result.error.message : copy.adrLoadError);
    }
    if (!options?.silent) {
      setLoading(false);
    }
  };

  useEffect(() => {
    setQuestionDraft("");
    setQuestionAttachments([]);
    setQuestionError(null);
    setRefreshError(null);
    questionIdempotencyRef.current = null;
    if ("body_markdown" in initialAdr && typeof initialAdr.body_markdown === "string") {
      const norm = normalizeAdrDetail(initialAdr);
      if (norm) {
        detailRef.current = norm;
        setDetail(norm);
        setEditedMarkdown(norm.body_markdown);
        setInlineComments(norm.inline_comments ?? []);
        setLoading(false);
        return;
      }
    }
    const ac = new AbortController();
    void fetchDetail(initialAdr.id, ac.signal);
    return () => ac.abort();
  }, [initialAdr.id]);

  useEffect(() => {
    const ac = new AbortController();
    const unsubscribe = subscribeMomentoAdrRefresh(() => {
      void fetchDetail(initialAdr.id, ac.signal, { silent: true });
    });
    return () => {
      ac.abort();
      unsubscribe();
    };
  }, [initialAdr.id]);

  const active = detail ?? initialAdr;
  const bodyMarkdown = detail?.body_markdown ?? "";
  const detailLoaded = Boolean(detail) && !loading && !loadError;
  const isProposed = String(active.status ?? "").toLowerCase() === "proposed";
  const isModified = Boolean(detail && editedMarkdown !== bodyMarkdown);
  const actionsDisabled = submitting || !detailLoaded;
  const normalizedConflicts = normalizeAdrConflicts(active);
  const comments: AdrComment[] = Array.isArray((active as AdrDetailModel).comments)
    ? ((active as AdrDetailModel).comments as AdrComment[])
    : [];
  const supersedesList = Array.isArray(active.supersedes) ? active.supersedes : [];

  const pickAndUploadProjectAttachment = useCallback(
    (setter: Dispatch<SetStateAction<UploadedProjectAttachment[]>>) =>
      pickAndUploadProjectAttachmentFile(active.project, setter, setActionError),
    [active.project],
  );

  const handleAskQuestion = async () => {
    const qaVoiceOwnerKey = `adr-qa:${active.id}`;
    if (voice.isBusy) {
      setQuestionError(copy.composerDictationActive);
      return;
    }
    if (questionAttachments.some((a) => a.status === "uploading")) {
      setQuestionError(copy.composerWaitUploads);
      return;
    }
    if (questionAttachments.some((a) => a.status === "error")) {
      setQuestionError("Remove failed attachments before submitting.");
      return;
    }
    const readyQuestionAttachments = questionAttachments
      .filter((a) => a.status === "ready" && a.meta)
      .map((a) => a.meta!);
    const text = appendAttachmentsMarkdown(
      questionDraft.trim(),
      readyQuestionAttachments,
      active.project ?? null,
    ).trim();
    if (!text || questionSubmitting) return;
    if (voice.session.getSnapshot().ownerKey === qaVoiceOwnerKey) {
      voice.session.cancel(qaVoiceOwnerKey);
    }
    const existing = questionIdempotencyRef.current;
    const idempotencyKey = existing && existing.adrId === active.id && existing.text === text
      ? existing.key
      : `adr-comment-${active.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    questionIdempotencyRef.current = { adrId: active.id, text, key: idempotencyKey };
    setQuestionSubmitting(true);
    setQuestionError(null);
    const result = await submitAdrQuestionRequest(active.id, text, idempotencyKey);
    if (result.ok) {
      questionIdempotencyRef.current = null;
      const created = result.comment;
      if (created) {
        setDetail((prev) => {
          if (!prev) return prev;
          const prevComments = Array.isArray(prev.comments) ? prev.comments : [];
          if (prevComments.some((c) => c.id === created.id)) return prev;
          const nextComments = [...prevComments, created];
          return {
            ...prev,
            comments: nextComments,
            comment_count: nextComments.length,
          };
        });
      }
      setQuestionDraft("");
      setQuestionAttachments([]);
    } else {
      setQuestionError(result.error instanceof Error ? result.error.message : copy.adrAskError);
    }
    setQuestionSubmitting(false);
  };

  const handleAddInlineComment = () => {
    const inlineVoiceOwnerKey = `adr-inline:${active.id}`;
    if (voice.isBusy) {
      setActionError(copy.composerDictationActive);
      return;
    }
    if (inlineAttachments.some((a) => a.status === "uploading")) {
      setActionError(copy.composerWaitUploads);
      return;
    }
    if (inlineAttachments.some((a) => a.status === "error")) {
      setActionError("Remove failed attachments before adding this comment.");
      return;
    }
    const readyInline = inlineAttachments
      .filter((a) => a.status === "ready" && a.meta)
      .map((a) => a.meta!);
    const c = appendAttachmentsMarkdown(inlineCommentDraft.trim(), readyInline, active.project ?? null).trim();
    if (!c) return;
    if (voice.session.getSnapshot().ownerKey === inlineVoiceOwnerKey) {
      voice.session.cancel(inlineVoiceOwnerKey);
    }
    const q = quoteDraft.trim();
    const id = makeInlineCommentId();
    setInlineComments((prev) => [
      ...prev,
      { id, quote: q || GENERAL_COMMENT_QUOTE, comment: c },
    ]);
    setQuoteDraft("");
    setInlineCommentDraft("");
    setInlineAttachments([]);
    setActionError(null);
  };

  const handleRemoveInlineComment = (id: string) => {
    setInlineComments((prev) => prev.filter((item) => item.id !== id));
  };

  const handleSaveEdit = async () => {
    if (!detail || submitting) return;
    const prevRevision = detail.revision;
    const markdownToSave = editedMarkdown;
    setSubmitting(true);
    setActionError(null);
    setActionNotice(null);
    const result = await client.patchAdr(detail.id, {
      body_markdown: markdownToSave,
      expected_revision: prevRevision,
    }).then(
      (res) => ({ ok: true as const, res }),
      (err) => ({ ok: false as const, err }),
    );
    if (result.ok) {
      const norm = normalizeAdrDetail(result.res) ?? { ...detail, body_markdown: markdownToSave, revision: prevRevision + 1 };
      detailRef.current = norm;
      setDetail(norm);
      setEditedMarkdown(norm.body_markdown);
      setEditing(false);
      setActionNotice(copy.adrEditSaved);
    } else {
      setActionError(result.err instanceof Error ? result.err.message : copy.adrEditSaveError);
      if (isConflictError(result.err)) {
        void fetchDetail(detail.id, undefined, { notifyRevisionReset: true, previousRevision: prevRevision });
      }
    }
    setSubmitting(false);
  };

  const handleDecision = async (decision: AdrDecision) => {
    if (!detail || loading || loadError || submitting) return;
    if (voice.isBusy) {
      setActionError(copy.composerDictationActive);
      return;
    }
    if (decisionAttachments.some((a) => a.status === "uploading")) {
      setActionError(copy.composerWaitUploads);
      return;
    }
    if (decisionAttachments.some((a) => a.status === "error")) {
      setActionError("Remove failed attachments before submitting.");
      return;
    }
    const readyDecisionAttachments = decisionAttachments
      .filter((a) => a.status === "ready" && a.meta)
      .map((a) => a.meta!);
    const combinedComment = appendAttachmentsMarkdown(
      comment.trim(),
      readyDecisionAttachments,
      active.project ?? null,
    ).trim();
    const prevRevision = detail.revision;
    const sanitizedInlineComments = inlineComments.map((item) => ({
      ...item,
      quote: (typeof item.quote === "string" && item.quote.trim()) ? item.quote.trim() : GENERAL_COMMENT_QUOTE,
    }));
    const payload = {
      decision,
      comment: combinedComment || undefined,
      inline_comments: sanitizedInlineComments,
      expected_revision: prevRevision,
      ...(isModified ? { edited_markdown: editedMarkdown } : {}),
    };
    const validation = validateAdrDecisionPayload(payload);
    if (!validation.valid) {
      setActionError(validation.code === "ADR_COMMENT_REQUIRED" ? copy.adrCommentRequired : (validation.error ?? copy.adrInvalidDecision));
      return;
    }
    setSubmitting(true);
    setActionError(null);
    setActionNotice(null);
    const result = await client.decideAdr(detail.id, payload).then(
      () => ({ ok: true as const }),
      (err) => ({ ok: false as const, err }),
    );
    if (result.ok) {
      setDecisionAttachments([]);
      setActionNotice(copy.adrDecisionSuccess);
      onDone?.();
    } else {
      setActionError(result.err instanceof Error ? result.err.message : copy.adrDecisionError);
      if (isConflictError(result.err)) {
        void fetchDetail(detail.id, undefined, { notifyRevisionReset: true, previousRevision: prevRevision });
      }
    }
    setSubmitting(false);
  };

  const mutedBorder = dark ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.16)";
  const chipBg = dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)";
  const warnBorder = dark ? "rgba(251,191,36,0.45)" : "rgba(217,119,6,0.4)";
  const warnBg = dark ? "rgba(251,191,36,0.1)" : "rgba(217,119,6,0.08)";
  const warnText = dark ? "#fcd34d" : "#92400e";
  const primaryBg = colors["--color-foreground"] ?? (dark ? "#fafafa" : "#18181b");
  const primaryFg = colors["--color-card"] ?? (dark ? "#18181b" : "#fafafa");

  return (
    <ScrollView
      className="min-w-0 flex-1"
      contentContainerStyle={{ padding: 12, gap: 10 }}
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
    >
      <View className="min-w-0 gap-1.5">
        <Text className="text-sm font-t3-bold text-foreground">
          {active.adr_number ? `ADR-${active.adr_number}: ` : ""}
          {active.title || active.id}
        </Text>
        <View className="flex-row flex-wrap gap-1.5">
          {active.project ? (
            <View style={{ backgroundColor: chipBg, borderColor: mutedBorder, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
              <Text className="text-[11px] text-foreground-muted">{active.project}</Text>
            </View>
          ) : null}
          <View style={{ backgroundColor: chipBg, borderColor: mutedBorder, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
            <Text className="text-[11px] text-foreground-muted">{formatAdrStatus(active.status, copy)}</Text>
          </View>
          <View style={{ backgroundColor: chipBg, borderColor: mutedBorder, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
            <Text className="text-[11px] text-foreground-muted">{copy.adrRevision(active.revision)}</Text>
          </View>
          {active.implementation_status ? (
            <View style={{ backgroundColor: chipBg, borderColor: mutedBorder, borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
              <Text className="text-[11px] text-foreground-muted">
                {`${copy.adrImplementation}: ${formatImplStatus(active.implementation_status, copy)}`}
                {active.implementation_progress !== null && active.implementation_progress !== undefined
                  ? ` (${active.implementation_progress}%)`
                  : ""}
              </Text>
            </View>
          ) : null}
        </View>
        {active.source?.path ? (
          <Text className="text-xs text-foreground-muted">{`${copy.adrSourcePath}: ${active.source.path}`}</Text>
        ) : null}
        {active.implementation_notes ? (
          <Text className="text-xs text-foreground-muted">{active.implementation_notes}</Text>
        ) : null}
        {supersedesList.length > 0 ? (
          <View className="flex-row flex-wrap items-center gap-1">
            <Text className="text-xs text-foreground-muted">{`${copy.adrSupersedes}:`}</Text>
            {supersedesList.map((sid) => (
              <Pressable key={sid} onPress={() => onSelectAdr?.(sid)}>
                <Text className="text-xs text-foreground underline">{sid}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {active.superseded_by ? (
          <View className="flex-row flex-wrap items-center gap-1">
            <Text className="text-xs text-foreground-muted">{`${copy.adrSupersededBy}:`}</Text>
            <Pressable onPress={() => onSelectAdr?.(active.superseded_by!)}>
              <Text className="text-xs text-foreground underline">{active.superseded_by}</Text>
            </Pressable>
          </View>
        ) : null}
        {normalizedConflicts.length > 0 ? (
          <View
            accessibilityRole="alert"
            style={{
              borderWidth: 1,
              borderColor: warnBorder,
              backgroundColor: warnBg,
              borderRadius: 8,
              padding: 8,
              gap: 6,
            }}
          >
            <Text style={{ color: warnText, fontSize: 12, fontWeight: "600" }}>
              {`${copy.adrConflictsTitle} (${normalizedConflicts.length})`}
            </Text>
            {normalizedConflicts.map((cf, idx) => (
              <View
                key={cf.adr_id || `cf-${idx}`}
                style={{
                  borderTopWidth: idx > 0 ? 1 : 0,
                  borderColor: warnBorder,
                  paddingTop: idx > 0 ? 6 : 0,
                  gap: 3,
                }}
              >
                <View className="flex-row flex-wrap items-center gap-1.5">
                  {cf.adr_id && onSelectAdr ? (
                    <Pressable onPress={() => onSelectAdr(cf.adr_id)}>
                      <Text style={{ color: warnText, fontSize: 12, fontWeight: "600", textDecorationLine: "underline" }}>
                        {cf.label || cf.adr_id}
                      </Text>
                    </Pressable>
                  ) : (
                    <Text style={{ color: warnText, fontSize: 12, fontWeight: "600" }}>
                      {cf.label || cf.adr_id || String(idx + 1)}
                    </Text>
                  )}
                  {cf.status ? (
                    <View style={{ backgroundColor: chipBg, borderColor: mutedBorder, borderWidth: 1, borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1 }}>
                      <Text className="text-[10px] text-foreground-muted">{formatAdrStatus(cf.status, copy)}</Text>
                    </View>
                  ) : null}
                  {cf.cross_project && cf.project ? (
                    <View style={{ backgroundColor: chipBg, borderColor: mutedBorder, borderWidth: 1, borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1 }}>
                      <Text className="text-[10px] text-foreground-muted">{cf.project}</Text>
                    </View>
                  ) : null}
                </View>
                {cf.reason ? (
                  <Text className="text-xs text-foreground">{cf.reason}</Text>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
      </View>

      {loading ? (
        <Text className="py-4 text-center text-xs text-foreground-muted">{copy.adrLoading}</Text>
      ) : loadError && !detail ? (
        <View className="items-center gap-2 py-4">
          <Text className="text-xs text-foreground-muted">{loadError}</Text>
          <Pressable
            onPress={() => void fetchDetail(active.id)}
            style={{ borderWidth: 1, borderColor: mutedBorder, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6 }}
          >
            <Text className="text-xs text-foreground">{copy.adrRetry}</Text>
          </Pressable>
        </View>
      ) : (
        <View className="min-w-0 gap-2">
          <View className="flex-row items-center justify-between">
            <Text className="text-xs font-t3-bold text-foreground-muted">{copy.mdrDefaultTitle}</Text>
            {isProposed ? (
              <Pressable
                onPress={() => setEditing((v) => !v)}
                style={{ borderWidth: 1, borderColor: mutedBorder, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 }}
              >
                <Text className="text-xs text-foreground">{editing ? copy.mdrDone : copy.mdrEdit}</Text>
              </Pressable>
            ) : null}
          </View>
          {editing && isProposed ? (
            <TextInput
              value={editedMarkdown}
              onChangeText={setEditedMarkdown}
              multiline
              accessibilityLabel={copy.mdrEditorLabel(active.title || active.id)}
              style={{
                minHeight: 160,
                borderWidth: 1,
                borderColor: mutedBorder,
                borderRadius: 8,
                padding: 8,
                color: dark ? "#f4f4f5" : "#18181b",
                backgroundColor: chipBg,
                textAlignVertical: "top",
                fontSize: 12,
              }}
            />
          ) : (
            <View className="min-w-0" style={{ borderTopWidth: 1, borderColor: mutedBorder, paddingTop: 8 }}>
              <QuestionText mdx={isMdxDocument(editedMarkdown || active.summary || "")}>
                {editedMarkdown || active.summary || copy.mdrEmptyPreview}
              </QuestionText>
            </View>
          )}

          <View className="min-w-0 gap-1.5">
            {inlineComments.map((ic, idx) => (
              <View
                key={ic.id}
                style={{
                  borderTopWidth: idx > 0 ? 1 : 0,
                  borderColor: mutedBorder,
                  paddingTop: idx > 0 ? 6 : 2,
                  gap: 2,
                }}
              >
                {ic.quote ? <Text className="text-[11px] italic text-foreground-muted">{`"${ic.quote}"`}</Text> : null}
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="min-w-0 flex-1 text-xs text-foreground">{ic.comment}</Text>
                  {isProposed ? (
                    <Pressable onPress={() => handleRemoveInlineComment(ic.id)}>
                      <Text className="text-[11px] text-foreground-muted">{copy.mdrRemoveComment}</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            ))}
            {isProposed ? (
              <View className="gap-1">
                <TextInput
                  value={quoteDraft}
                  onChangeText={setQuoteDraft}
                  placeholder={copy.mdrQuotedTextPlaceholder}
                  placeholderTextColor={dark ? "#71717a" : "#a1a1aa"}
                  style={{
                    borderWidth: 1,
                    borderColor: mutedBorder,
                    borderRadius: 8,
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    fontSize: 12,
                    color: dark ? "#f4f4f5" : "#18181b",
                  }}
                />
                <View className="gap-1.5">
                  <UnifiedCardComposer
                    surface="markdown_review"
                    value={inlineCommentDraft}
                    onChangeText={setInlineCommentDraft}
                    placeholder={copy.mdrCommentPlaceholder}
                    accessibilityLabel={copy.mdrInlineCommentLabel}
                    editable={isProposed && !actionsDisabled}
                    isDark={dark}
                    attachments={inlineAttachments}
                    onAttachFiles={() => void pickAndUploadProjectAttachment(setInlineAttachments)}
                    onRemoveAttachment={(id) =>
                      setInlineAttachments((prev) => prev.filter((item) => item.id !== id))
                    }
                    voiceTargetId={`adr-inline:${active.id}`}
                    onSubmitShortcut={handleAddInlineComment}
                    minHeight={36}
                  />
                  <View className="flex-row justify-end">
                    <Pressable
                      onPress={handleAddInlineComment}
                      style={{ borderWidth: 1, borderColor: mutedBorder, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 }}
                    >
                      <Text className="text-xs text-foreground">{copy.mdrAddComment}</Text>
                    </Pressable>
                  </View>
                </View>
              </View>
            ) : null}
          </View>
        </View>
      )}

      <View
        className="min-w-0"
        style={{
          borderTopWidth: 1,
          borderColor: mutedBorder,
          paddingTop: 10,
          gap: 8,
        }}
      >
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-xs font-t3-bold text-foreground">
            {`${copy.adrCommentsTitle} (${comments.length})`}
          </Text>
          <Pressable
            disabled={loading}
            onPress={() => void fetchDetail(active.id, undefined, { silent: true, manual: true })}
            style={{ paddingHorizontal: 6, paddingVertical: 2, opacity: loading ? 0.5 : 1 }}
          >
            <Text className="text-[11px] text-foreground-muted">{copy.adrCommentsRefresh}</Text>
          </Pressable>
        </View>
        {refreshError ? <Text className="text-xs text-red-500">{refreshError}</Text> : null}
        {comments.length === 0 ? (
          <Text className="text-xs text-foreground-muted">{copy.adrCommentsEmpty}</Text>
        ) : (
          <View className="min-w-0">
            {comments.map((item, idx) => (
              <View
                key={item.id || `c-${idx}`}
                className="min-w-0"
                style={{
                  borderTopWidth: idx > 0 ? 1 : 0,
                  borderColor: mutedBorder,
                  paddingTop: idx > 0 ? 8 : 2,
                  paddingBottom: 6,
                  gap: 4,
                }}
              >
                <View className="flex-row flex-wrap items-center gap-1.5">
                  <Text
                    className="text-[11px] font-t3-bold"
                    style={{ color: item.author_is_human ? (dark ? "#93c5fd" : "#2563eb") : (colors["--color-foreground"] ?? (dark ? "#fafafa" : "#18181b")) }}
                  >
                    {item.author || (item.author_is_human ? copy.adrCommentHumanRole : copy.adrCommentAgentRole)}
                  </Text>
                  <View style={{ backgroundColor: chipBg, borderColor: mutedBorder, borderWidth: 1, borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1 }}>
                    <Text className="text-[10px] text-foreground-muted">{formatAdrCommentKind(item.kind, copy)}</Text>
                  </View>
                  {item.created_at ? (
                    <Text className="ml-auto text-[11px] text-foreground-muted">{formatAdrCommentTime(item.created_at, copy)}</Text>
                  ) : null}
                </View>
                <View className="min-w-0">
                  <QuestionText>{item.body}</QuestionText>
                </View>
              </View>
            ))}
          </View>
        )}
        <View className="gap-1.5">
          <UnifiedCardComposer
            surface="adr"
            value={questionDraft}
            onChangeText={(val) => {
              if (questionIdempotencyRef.current && questionIdempotencyRef.current.text !== val.trim()) {
                questionIdempotencyRef.current = null;
              }
              setQuestionDraft(val);
              if (questionError) setQuestionError(null);
            }}
            editable={!questionSubmitting}
            multiline
            minHeight={48}
            placeholder={copy.adrAskPlaceholder}
            accessibilityLabel={copy.adrAskPlaceholder}
            isDark={dark}
            attachments={questionAttachments}
            onAttachFiles={() => void pickAndUploadProjectAttachment(setQuestionAttachments)}
            onRemoveAttachment={(id) =>
              setQuestionAttachments((prev) => prev.filter((item) => item.id !== id))
            }
            voiceTargetId={`adr-qa:${active.id}`}
            onSubmitShortcut={() => void handleAskQuestion()}
          />
          {questionError ? <Text className="text-xs text-red-500">{questionError}</Text> : null}
          <View className="flex-row justify-end">
            <Pressable
              disabled={
                questionSubmitting
                || voice.isBusy
                || questionAttachments.some((a) => a.status === "uploading")
                || (!questionDraft.trim() && !questionAttachments.some((a) => a.status === "ready"))
              }
              onPress={() => void handleAskQuestion()}
              style={{
                backgroundColor: primaryBg,
                borderRadius: 8,
                paddingHorizontal: 12,
                paddingVertical: 6,
                opacity:
                  questionSubmitting
                  || voice.isBusy
                  || questionAttachments.some((a) => a.status === "uploading")
                  || (!questionDraft.trim() && !questionAttachments.some((a) => a.status === "ready"))
                    ? 0.45
                    : 1,
              }}
            >
              <Text style={{ color: primaryFg, fontSize: 12, fontWeight: "600" }}>
                {questionSubmitting ? copy.adrAskSubmitting : copy.adrAskSubmit}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>

      {isProposed ? (
        <>
          <View className="min-w-0 gap-1.5" style={{ borderTopWidth: 1, borderColor: mutedBorder, paddingTop: 10 }}>
            <Text className="text-xs font-t3-bold text-foreground-muted">{copy.adrCommentLabel}</Text>
            <UnifiedCardComposer
              surface="adr"
              value={comment}
              onChangeText={(val) => {
                setComment(val);
                setActionError(null);
              }}
              editable={!actionsDisabled}
              multiline
              minHeight={56}
              placeholder={copy.adrCommentPlaceholder}
              accessibilityLabel={copy.adrCommentLabel}
              isDark={dark}
              attachments={decisionAttachments}
              onAttachFiles={() => void pickAndUploadProjectAttachment(setDecisionAttachments)}
              onRemoveAttachment={(id) =>
                setDecisionAttachments((prev) => prev.filter((item) => item.id !== id))
              }
              voiceTargetId={`adr-decision:${active.id}`}
            />
          </View>

          {actionError ? <Text className="text-xs text-red-500">{actionError}</Text> : null}
          {actionNotice ? <Text className="text-xs text-foreground-muted">{actionNotice}</Text> : null}

          <View className="flex-row flex-wrap items-center justify-end gap-2 pb-2">
            {isModified ? (
              <Pressable
                disabled={actionsDisabled}
                onPress={() => void handleSaveEdit()}
                style={{ borderWidth: 1, borderColor: mutedBorder, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, opacity: actionsDisabled ? 0.45 : 1 }}
              >
                <Text className="text-xs text-foreground">{submitting ? copy.adrSaving : copy.adrSaveEdit}</Text>
              </Pressable>
            ) : null}
            <Pressable
              disabled={actionsDisabled}
              onPress={() => void handleDecision("reject")}
              style={{ borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, opacity: actionsDisabled ? 0.45 : 1 }}
            >
              <Text className="text-xs text-foreground-muted">{copy.adrReject}</Text>
            </Pressable>
            <Pressable
              disabled={actionsDisabled}
              onPress={() => void handleDecision("request_changes")}
              style={{ borderWidth: 1, borderColor: mutedBorder, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, opacity: actionsDisabled ? 0.45 : 1 }}
            >
              <Text className="text-xs text-foreground">{copy.adrRequestChanges}</Text>
            </Pressable>
            <Pressable
              disabled={actionsDisabled}
              onPress={() => void handleDecision("approve")}
              style={{ backgroundColor: primaryBg, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 7, opacity: actionsDisabled ? 0.45 : 1 }}
            >
              <Text style={{ color: primaryFg, fontSize: 12, fontWeight: "600" }}>
                {submitting ? copy.adrSubmitting : copy.adrApprove}
              </Text>
            </Pressable>
          </View>
        </>
      ) : (
        <>
          {actionError ? <Text className="text-xs text-red-500">{actionError}</Text> : null}
          {actionNotice ? <Text className="text-xs text-foreground-muted">{actionNotice}</Text> : null}
        </>
      )}
    </ScrollView>
  );
}
