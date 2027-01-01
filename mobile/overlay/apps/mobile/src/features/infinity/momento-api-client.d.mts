// Native boundary for the byte-identical modules copied from src/.
export interface Prompt {
  id: string;
  prompt?: string;
  header?: string;
  multi_select?: boolean;
  allow_free_text?: boolean;
  media?: Array<{
    kind: "image" | "video" | "audio";
    url: string;
    poster_url?: string;
    caption?: string;
    alt?: string;
    label?: string;
    duration_seconds?: number;
    aspect_ratio?: string;
  }>;
  options?: Array<{
    id: string;
    label: string;
    description?: string;
    warning?: string;
    recommended?: boolean;
    preview?: {
      image_url?: string;
      video_url?: string;
      audio_url?: string;
      poster_url?: string;
      html?: string;
      label?: string;
      duration_seconds?: number;
      caption?: string;
      alt?: string;
      aspect_ratio?: string;
    };
  }>;
  markdown_review?: {
    title?: string;
    filename?: string;
    content_type?: string;
    content: string;
    allow_edit?: boolean;
    allow_comments?: boolean;
  };
}
export interface Draft {
  selectedOptionIds: string[];
  freeText: string;
  markdownReview?: {
    editedContent?: string;
    comments?: Array<{ id: string; quote: string; comment: string }>;
  };
}
export type Drafts = Record<string, Draft>;
export interface Task {
  id: string;
  title: string;
  status?: string;
  project?: string;
  project_key?: string;
  project_name?: string;
  project_icon_url?: string;
  icon_url?: string;
  thread_key?: string;
  leaseThreadLink?: string;
  activityLabel?: string;
  thread_link?: string;
  environment_id?: string;
  agent_status?: string;
  created_at?: string;
  updated_at?: string;
  lease?: { t3_thread_link?: string };
  priority?: number;
  description?: string;
}
export type Media = { url: string; kind: "image" | "video" | "audio" };
export type AudioPreview = {
  url: string;
  needsAuth: boolean;
  sourceKind: "attachment" | "external";
  label: string | null;
  durationSeconds: number | null;
  caption: string | null;
};
export type AudioPlaybackCoordinator = {
  requestPlay(id: string, pauseFn: () => void): void;
  notifyStopped(id: string, pauseFn?: (() => void) | null): void;
  pauseAll(): void;
  getActiveId(): string | null;
};
export const ALLOWED_AUDIO_MIME_TYPES: ReadonlySet<string>;
export const ALLOWED_MDX_MIME_TYPES: ReadonlySet<string>;
export const ALLOWED_MARKDOWN_MIME_TYPES: ReadonlySet<string>;
export function isMdxAttachment(item: {
  content_type?: string | null;
  mime_type?: string | null;
  type?: string | null;
  filename?: string | null;
  name?: string | null;
  url?: string | null;
} | null | undefined): boolean;
export function isMarkdownOrMdxAttachment(item: {
  content_type?: string | null;
  mime_type?: string | null;
  type?: string | null;
  filename?: string | null;
  name?: string | null;
  url?: string | null;
} | null | undefined): boolean;
export const MAX_AUDIO_LABEL_CHARS: number;
export const MAX_AUDIO_CAPTION_CHARS: number;
export const MIN_AUDIO_DURATION_SECONDS: number;
export const MAX_AUDIO_DURATION_SECONDS: number;
export function sanitizeAudioUrl(
  value: string,
  allowedOrigin?: string | string[] | Set<string> | null,
): { url: string; needsAuth: boolean; kind: "attachment" | "external" } | null;
export function normalizeAudioDurationSeconds(value: unknown): number | null;
export function extractOptionAudioPreview(
  option: NonNullable<Prompt["options"]>[number] | null | undefined,
  allowedOrigin?: string | string[] | Set<string> | null,
): AudioPreview | null;
export function extractPromptAudioMedia(
  item: NonNullable<Prompt["media"]>[number] | null | undefined,
  allowedOrigin?: string | string[] | Set<string> | null,
): AudioPreview | null;
export function formatAudioTimestamp(seconds: number): string;
export function createAudioPlaybackCoordinator(): AudioPlaybackCoordinator;
export type Uploaded = {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  url?: string;
};
export type QuestionAttachment = {
  id?: string | null;
  attachment_id?: string | null;
  attachmentId?: string | null;
  url?: string | null;
  filename?: string | null;
  name?: string | null;
  content_type?: string | null;
  contentType?: string | null;
  size_bytes?: number | null;
};
export type UploadProgress = {
  loaded: number;
  total: number;
  percent: number;
};
export type ReactNativeUploadFile = {
  uri: string;
  name: string;
  type: string;
  size?: number;
};
export type UploadQuestionAttachmentOptions = {
  onProgress?: (progress: UploadProgress) => void;
  timeoutMs?: number;
};
export function collectAuthorizedMediaEntries(
  q: Question,
  origin: string,
  options: { promptIndex: number },
): Media[];
export type OrderedPromptMediaItem = {
  kind: "image" | "video" | "audio";
  url: string;
  poster_url: string | null;
  caption: string;
  alt: string;
  label: string;
  aspect_ratio: string | null;
  duration_seconds?: number;
  raw: Record<string, unknown>;
};
export type OptionImagePreviewEntry = {
  optionId: string;
  optionIndex: number;
  url: string;
  needsAuth: boolean;
  canonicalKey: string;
  label: string;
  caption: string;
  alt: string;
  aspectRatio: string | null;
};
export function canonicalizeMediaComparisonKey(
  rawUrl: string,
  allowedOrigin?: string | string[] | Set<string> | null,
): string | null;
export function collectOptionImagePreviewEntries(
  prompt: Prompt | null | undefined,
  allowedOrigin?: string | string[] | Set<string> | null,
  options?: { allowExternalImages?: boolean },
): OptionImagePreviewEntry[];
export function collectOptionImagePreviewCanonicalKeys(
  prompt: Prompt | null | undefined,
  allowedOrigin?: string | string[] | Set<string> | null,
  options?: { allowExternalImages?: boolean },
): Set<string>;
export function collectOrderedPromptMediaItems(
  q: Question,
  origin: string,
  options?: {
    promptIndex?: number | null;
    allowExternalImages?: boolean;
    excludeCanonicalKeys?: Set<string> | string[] | null;
    dedupOptionPreviews?: boolean;
  },
): OrderedPromptMediaItem[];
interface Expiry {
  expiresAt?: string | number;
  expires_at?: string | number;
  expiry?: string | number;
}
export interface Question extends Task, Expiry {
  prompts?: Prompt[];
  draft_answers?: Record<string, { selected_option_ids?: string[]; selected_labels?: string[]; free_text?: string } | null> | null;
  draft_updated_at?: string | number | null;
  draftUpdatedAt?: string | number | null;
  host_context?: {
    kind?: string;
    type?: string;
    action?: string;
    approval_kind?: string;
    source?: string;
    chat_key?: string;
    environment_id?: string;
    environmentId?: string;
  };
  approval_kind?: string;
  approval?: Expiry & {
    controls?: Array<{ type: string }>;
    action?: string;
    requested?: Record<string, unknown>;
  };
  severity?: string;
  context?: string;
}
export function isQuestionDetail(row: unknown, id: string): boolean;
export function isFailedQuestionEnvelope(value: unknown): boolean;
export function isQuestionExpired(question: Question, now?: number): boolean;
export interface Feed {
  project?: string | null;
  unavailable?: number;
  allItems?: Task[];
  scopedItems?: Task[];
  waitingTasks: Task[];
  activeTasks: Task[];
  treeIssueIds?: string[];
  treeThreadKeys: string[];
  activeTreeIssueIds?: string[];
  projectIconUrls?: Record<string, string>;
}
export const RUNNING_TASK_STATUSES: ReadonlySet<string>;
export function selectFeedTasks(items?: ReadonlyArray<Task>): Task[];
export function scopeItemsToThreadTree(
  items?: ReadonlyArray<Task>,
  options?: {
    threadId?: string | null;
    chatKey?: string | null;
    environmentId?: string | null;
    subtaskThreadKeys?: ReadonlyArray<string>;
  },
): {
  items: Task[];
  treeIssueIds: string[];
  activeTreeIssueIds: string[];
  treeThreadKeys: string[];
};
export interface WatchedIssueLease {
  outcome?: string | null;
  state?: string | null;
  expires_at?: string | null;
  holder?: string | null;
  agent?: string | null;
  t3_thread_link?: string | null;
}
export interface WatchedIssue {
  issue_id: string;
  id?: string;
  ref: string | null;
  project: string | null;
  title: string;
  kind: string;
  status: string;
  priority: string | null;
  parent_id?: string | null;
  parent_ref: string | null;
  parent_title?: string | null;
  updated_at: string | null;
  finished_at: string | null;
  watched_at: string | null;
  note: string | null;
  open_question_count: number;
  progress?: number | null;
  progress_pct?: number | null;
  eta?: string | null;
  lease_expired?: boolean | null;
  lease_expires_at?: string | null;
  lease_state?: string | null;
  last_lease_outcome?: "completed" | "released" | "expired" | "reclaimed" | string | null;
  last_lease_ended_at?: string | null;
  lease?: WatchedIssueLease | null;
  url: string | null;
}
export const WATCHED_ISSUES_DEFAULT_LIMIT: number;
export const MAX_WATCHED_ISSUES_CACHE_ENTRIES: number;
export function isWatchedIssueIgnoredEvent(evt: unknown, eventName?: string | null): boolean;
export function isWatchedIssueRefreshEvent(evt: unknown, eventName?: string | null): boolean;
export function isWatchedIssueCompleted(item: WatchedIssue | { status?: string } | null | undefined): boolean;
export function partitionWatchedIssues(items: WatchedIssue[]): { active: WatchedIssue[]; completed: WatchedIssue[] };
export function sanitizeWatchedIssueUrl(rawUrl: string | null | undefined, allowedOrigin?: string | null): string | null;
export interface Context {
  scope: "inbox" | "project" | "thread";
  environmentId?: string;
  threadId?: string;
  workspacePath?: string | null;
  chatKey?: string;
  projectKey?: string | null;
  projectAliases?: string[];
  subtaskThreadKeys?: string[];
}
export type AdrStatus =
  | "proposed"
  | "approved"
  | "changes_requested"
  | "rejected"
  | "deprecated"
  | "superseded";
export type AdrImplementationStatus =
  | "not_started"
  | "in_progress"
  | "partial"
  | "implemented"
  | "verified"
  | "not_applicable";
export type AdrDecision = "approve" | "request_changes" | "reject" | "deprecate" | "supersede";
export interface AdrInlineComment {
  id: string;
  quote: string;
  comment: string;
  prefix?: string;
  suffix?: string;
  start_offset?: number;
  end_offset?: number;
  author?: string;
  created_at?: string;
}
export interface AdrSource {
  path?: string | null;
  [key: string]: unknown;
}
export interface AdrConflictDetail {
  adr_id: string;
  adr_number: number | null;
  title: string;
  status: AdrStatus | string | null;
  project: string;
  reason: string;
}
export interface NormalizedAdrConflict extends AdrConflictDetail {
  label: string;
  cross_project: boolean;
}
export type AdrCommentKind = "question" | "reply" | "comment";
export interface AdrComment {
  id: number;
  adr_id: string;
  author: string;
  author_kind: string;
  author_is_human: boolean;
  kind: AdrCommentKind | string;
  reply_to: number | null;
  body: string;
  created_at: string;
}
export interface AdrCommentsResponse {
  comments: AdrComment[];
  next_cursor: string | null;
}
export interface AdrSummary {
  id: string;
  project: string;
  issue_id: string | null;
  issue_ids: string[];
  adr_number: string | null;
  title: string;
  status: AdrStatus | string;
  revision: number;
  summary: string;
  source: AdrSource | null;
  implementation_status: AdrImplementationStatus | string;
  implementation_progress: number | null;
  implementation_notes: string;
  implemented?: boolean;
  verified?: boolean;
  decision?: string | null;
  closed_at?: string | null;
  approved_at?: string | null;
  signed_off_at?: string | null;
  supersedes: string[];
  superseded_by: string | null;
  conflicts_with: Array<string | Record<string, unknown>>;
  conflict_details?: AdrConflictDetail[];
  comment_count?: number;
  inline_comments_count: number;
  created_at: string | null;
  updated_at: string | null;
}
export interface AdrDetail extends AdrSummary {
  body_markdown: string;
  body_sha256: string | null;
  size_bytes: number;
  inline_comments: AdrInlineComment[];
  comments?: AdrComment[];
}
export interface AdrListResponse {
  adrs: AdrSummary[];
  next_cursor: string | null;
  counts_by_status: Record<AdrStatus, number>;
  unsupported?: boolean;
}
export const ADR_STATUSES: readonly AdrStatus[];
export const ADR_IMPLEMENTATION_STATUSES: readonly AdrImplementationStatus[];
export const ADR_DECISIONS: readonly AdrDecision[];
export const MAX_ADR_CONTENT_BYTES: number;
export const GENERAL_COMMENT_QUOTE: string;
export function createEmptyAdrCounts(): Record<AdrStatus, number>;
export function isAdrRefreshEvent(evt: unknown, eventName?: string | null): boolean;
export function buildAdrIdempotencyKey(prefix?: string): string;
export function normalizeAdrConflictDetail(raw: unknown): AdrConflictDetail | null;
export function formatAdrConflictLabel(conflict: Partial<AdrConflictDetail>): string;
export function normalizeAdrConflicts(adr: Pick<AdrSummary, "project" | "conflicts_with" | "conflict_details"> | null | undefined): NormalizedAdrConflict[];
export function normalizeAdrComment(raw: unknown): AdrComment | null;
export function normalizeAdrSummary(raw: unknown): AdrSummary | null;
export function normalizeAdrDetail(raw: unknown): AdrDetail | null;
export function validateAdrDecisionPayload(payload: unknown): { valid: boolean; code?: string; error?: string };
export function isPendingAdrSignOff(adr: unknown): boolean;
export function filterAdrsByScope(
  adrs: AdrSummary[],
  options?: {
    scope?: "inbox" | "project" | "thread";
    projectKey?: string | null;
    projectAliases?: string[] | Set<string> | null;
    inboxProjectFilter?: string | string[] | Set<string> | null;
  },
): AdrSummary[];
export function createMomentoApiClient(options: { origin: string; fetchImpl: unknown }): {
  origin: string;
  fetchProjectIconDataUri(rawUrl: string, signal?: AbortSignal): Promise<string | null>;
  fetchAttachmentBlob(
    url: string,
    options: { kind: Media["kind"]; signal: AbortSignal },
  ): Promise<Blob | null>;
  uploadProjectAttachment(
    project: string,
    file: Blob | ReactNativeUploadFile,
    name?: string,
    signal?: AbortSignal,
  ): Promise<Partial<Uploaded> & { attachment_id?: string; url?: string }>;
  uploadQuestionAttachment(
    id: string,
    file: Blob | ReactNativeUploadFile,
    name?: string,
    signal?: AbortSignal,
    options?: UploadQuestionAttachmentOptions | ((progress: UploadProgress) => void),
  ): Promise<Partial<Uploaded> & { attachment_id?: string; url?: string }>;
  deleteQuestionAttachment(id: string, attachment: string): Promise<void>;
  listQuestions(
    options: { status: "open" },
    signal: AbortSignal,
  ): Promise<Question[] & { __fetchMeta?: { complete: boolean; truncated: boolean; failedCount: number } }>;
  getQuestion(id: string, signal: AbortSignal): Promise<Question | { question: Question }>;
  loadPinnedFeedData(context: Context, signal: AbortSignal): Promise<Feed>;
  fetchWatchedIssues(
    options: { threadKey: string; includeCompleted?: boolean; limit?: number },
    signal?: AbortSignal,
  ): Promise<WatchedIssue[]>;
  watchIssue(
    options: { issueId: string; threadKey: string; threadLink?: string | null; note?: string | null },
    signal?: AbortSignal,
  ): Promise<unknown>;
  unwatchIssue(
    options: { issueId: string; threadKey: string },
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; status: number }>;
  getCachedWatchedIssues(threadKey: string): WatchedIssue[] | null;
  startLiveUpdates(options: {
    eventTypes?: string[] | string | null;
    intervalMs?: number;
    onEvent?(event: unknown, id?: string | null, eventName?: string | null): boolean | void;
    onRefresh(source?: "poll"): void;
    onOpen(): void;
    onError(error: { status?: number }): void;
  }): () => void;
  answerQuestion(id: string, body: unknown): Promise<unknown>;
  dismissQuestion(id: string): Promise<unknown>;
  saveQuestionDraft(id: string, body: unknown): Promise<unknown>;
  listAdrs(
    options?: {
      project?: string | null;
      status?: string | null;
      issueId?: string | null;
      q?: string | null;
      cursor?: string | null;
      limit?: number | null;
      implementationStatus?: string | null;
      hasConflicts?: boolean | null;
    },
    signal?: AbortSignal,
  ): Promise<AdrListResponse>;
  getAdr(id: string, signal?: AbortSignal): Promise<AdrDetail>;
  decideAdr(
    id: string,
    body: {
      decision: AdrDecision;
      comment?: string;
      edited_markdown?: string;
      inline_comments?: AdrInlineComment[];
      expected_revision?: number;
      superseded_by?: string;
    },
    options?: { idempotencyKey?: string | null; signal?: AbortSignal },
  ): Promise<unknown>;
  patchAdr(
    id: string,
    body: { body_markdown: string; expected_revision?: number },
    options?: { idempotencyKey?: string | null; signal?: AbortSignal },
  ): Promise<unknown>;
  listAdrComments(
    adrId: string,
    options?: { limit?: number | null; cursor?: string | null },
    signal?: AbortSignal,
  ): Promise<AdrCommentsResponse>;
  addAdrComment(
    adrId: string,
    body: { body: string; kind?: AdrCommentKind; reply_to?: number },
    options?: { idempotencyKey?: string | null; signal?: AbortSignal },
  ): Promise<{ comment: AdrComment }>;
  resetAuthBackoff(): void;
};
export function resolveProjectKey(context: Context): string | null;
export function extractQuestionThreadCandidates(question: Question): string[];
export function parseThreadRef(
  value?: string,
  env?: string,
): { env: string | null; bare: string } | null;
export function extractThreadIdFromLink(link: string): string | null;
export function filterQuestionsByScope(
  questions: Question[],
  options: Context & { subtaskThreadKeys?: string[]; issueIds?: string[]; requireValidRows?: boolean },
): Question[];
export function isApprovalQuestion(question: Question): boolean;
export function resolveEffectiveApprovalControls(question: Question): Array<{
  type: string;
  id?: string;
  label?: string;
  [key: string]: unknown;
}>;
export function isReadyForTestQuestion(question: Question): boolean;
export function groupReadyForTestPrompts(question: Question): Prompt[];
export function hasConflictingQuestionEnvs(question: Question): boolean;
export function isTransientMomentoSyncError(error: unknown): boolean;
export function isMomentoAuthError(error: unknown): boolean;
export function pickHighestSeverityMomentoError(errors: unknown[]): unknown;
export function hydrateDraftsFromQuestion(question: Question): Drafts;
export function validateQuestionDrafts(
  question: Question,
  drafts: Drafts,
  options?: { hasAttachments?: boolean },
): { valid: boolean; error?: string };
export function buildPromptDraftPayload(prompt: Prompt, draft: Draft): unknown;
export function buildStructuredAnswers(question: Question, drafts: Drafts): unknown;
export function resolveDurationControlSpec(control: unknown): {
  label: string;
  requestedSecs: number;
  minSecs: number;
  maxSecs: number | null;
  allowCustom: boolean;
  stops: number[];
} | null;
export function resolveMemoryControlSpec(control: unknown): {
  label: string;
  allowCustom: boolean;
  requestedBytes: number;
  minBytes: number;
  maxBytes: number;
  stepBytes: number;
  hasOptions: boolean;
  stops: number[];
  sliderMinBytes: number;
  sliderMaxBytes: number;
} | null;
export function resolveCpuControlSpec(control: unknown): {
  label: string;
  allowCustom: boolean;
  requestedMilli: number;
  minMilli: number;
  maxMilli: number;
  stepMilli: number;
  hasOptions: boolean;
  stops: number[];
  sliderMinMilli: number;
  sliderMaxMilli: number;
} | null;
export type ApprovalGrantScope =
  | "one_shot"
  | "same_thread"
  | "thread_tree"
  | "thread_and_children"
  | "this_thread_and_children"
  | "thread_lineage"
  | "permanent";
export const APPROVAL_GRANT_SCOPES: readonly ApprovalGrantScope[];
export function resolveGrantScopeLocale(locale?: string | null): "en-GB" | "th";
export function getGrantScopeHeading(locale?: string | null): string;
export function getGrantScopeOptionLabel(scope: string, locale?: string | null): string;
export function getGrantScopeHelper(
  scope: string,
  locale?: string | null,
  options?: { hasDuration?: boolean },
): { title: string; description: string };
export function resolveGrantScopeControlSpec(control: unknown): {
  id: string;
  label: string;
  options: ApprovalGrantScope[];
  defaultScope: ApprovalGrantScope;
} | null;
export function buildApprovalAnswerBody(
  question: Question,
  options: {
    decision: "approved" | "denied";
    reason: string;
    grantedOverrides?: {
      duration_seconds?: number;
      memory_bytes?: number;
      cpu_millis?: number;
      grant_scope?: ApprovalGrantScope;
      secret_receipt_id?: string;
    };
  },
): Record<string, unknown>;
export const DEFAULT_DRAFT_SAVE_DEBOUNCE_MS: number;
export function canSyncApprovalReasonDraftToServer(question: Question): boolean;
export function resolveApprovalOptions(
  question: Question,
): {
  promptId: string;
  approveOption: NonNullable<Prompt["options"]>[number];
  denyOption: NonNullable<Prompt["options"]>[number];
} | null;
export function extractQuestionDeclaredEnvs(question: Question): Set<string>;
export interface ApprovalThreadLineageNode {
  id: string;
  title: string;
  link: string | null;
  environmentId: string | null;
  threadId: string | null;
  isCurrent: boolean;
}
export interface ApprovalThreadLookupEntry {
  id?: string | null;
  threadId?: string | null;
  thread_id?: string | null;
  chatKey?: string | null;
  chat_key?: string | null;
  environmentId?: string | null;
  environment_id?: string | null;
  title?: string | null;
  link?: string | null;
  thread_link?: string | null;
  parentThreadId?: string | null;
  parent_thread_id?: string | null;
  parentEnvironmentId?: string | null;
  lineage?: {
    parentThreadId?: string | null;
    parent_thread_id?: string | null;
    parentEnvironmentId?: string | null;
    parent_environment_id?: string | null;
  } | null;
  delegatedFrom?:
    | string
    | {
        threadId?: string | null;
        parentThreadId?: string | null;
        id?: string | null;
        environmentId?: string | null;
        parentEnvironmentId?: string | null;
      }
    | null;
}
export type ApprovalThreadLookup =
  | ReadonlyMap<string, ApprovalThreadLookupEntry>
  | Record<string, ApprovalThreadLookupEntry | undefined>
  | ((id: string, envId?: string | null) => ApprovalThreadLookupEntry | null | undefined)
  | ReadonlyArray<ApprovalThreadLookupEntry>;
export function formatAttachmentMarkdown(
  attachment: QuestionAttachment | null | undefined,
  project?: string | null,
): string;
export function appendAttachmentsMarkdown(
  body: string | null | undefined,
  attachments: ReadonlyArray<QuestionAttachment> | null | undefined,
  project?: string | null,
): string;
export function resolveApprovalThreadLineage(
  question: Question | Record<string, unknown> | null | undefined,
  threadLookup?: ApprovalThreadLookup | null,
): ApprovalThreadLineageNode[];
export function deepEqualJson(a: unknown, b: unknown, depth?: number): boolean;
