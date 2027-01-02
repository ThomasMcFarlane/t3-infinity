/**
 * Direct Momento REST & Fetch-SSE API client for the native T3 bottom pill.
 *
 * Security & auth invariants:
 * - Reuses `fetchTailscaleWidgetToken` from `./momento-bridge.mjs`.
 * - Holds the bearer token strictly in memory (NEVER writes to sessionStorage or localStorage).
 * - Validates Momento origin strictly (https:, or http: only on loopback / private LAN / .local / .ts.net).
 * - Enforces fail-closed scoping for `inbox`, `project`, and `thread` views.
 * - Never sends duplicate user chat messages when answering a question (Momento's bridge delivers it).
 */

import {
  DEFAULT_AUTO_TOKEN_TTL_SECONDS,
  TOKEN_REFRESH_LEAD_MS,
  fetchTailscaleWidgetToken,
} from "./momento-bridge.mjs";
import {
  normalizeSecretIntakeControl,
  validateSecretReceiptId,
} from "./secret-intake.mjs";

export const DEFAULT_POLL_INTERVAL_MS = 15_000;
export const DEFAULT_SSE_DEBOUNCE_MS = 150;
export const DEFAULT_DRAFT_SAVE_DEBOUNCE_MS = 400;

export function isMomentoAuthError(err) {
  const status = typeof err?.status === "number" ? err.status : null;
  return err?.code === "auth_backoff" || status === 401 || status === 403;
}

class InvalidQuestionPageError extends Error {
  constructor() {
    super("Invalid Momento questions page");
  }
}

export function isTransientMomentoSyncError(err) {
  if (err instanceof InvalidQuestionPageError) return false;
  if (!err || isMomentoAuthError(err) || err?.name === "AbortError") return false;
  const status = typeof err?.status === "number" ? err.status : null;
  if (status === null) return true;
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function getMomentoSyncErrorSeverity(err) {
  if (!err) return 0;
  if (isMomentoAuthError(err)) return 3;
  if (!isTransientMomentoSyncError(err)) return 2;
  return 1;
}

export function pickHighestSeverityMomentoError(errors) {
  let chosen = null;
  let chosenSeverity = 0;
  for (const err of errors) {
    if (!err) continue;
    const severity = getMomentoSyncErrorSeverity(err);
    if (severity > chosenSeverity) {
      chosen = err;
      chosenSeverity = severity;
      if (chosenSeverity === 3) break;
    }
  }
  return chosen;
}
export const HOST_QUESTION_SYNC_CHANNEL = "t3-momento-question-sync";
export const MOMENTO_QUESTION_SYNC_CHANNEL = "momento-question-sync";
export const RETRY_BASE_MS = 2_000;
export const RETRY_MAX_MS = 60_000;
export const SSE_RETRY_BASE_MS = 250;
export const SSE_RETRY_MAX_MS = 30_000;
export const SSE_RETRY_JITTER_MS = 250;
export const SSE_MIN_HEALTHY_MS = 5_000;
export const MIN_TOKEN_REFRESH_MS = 15_000;
export const DEFAULT_TOKEN_REFRESH_MS = 20 * 60_000;
export const DEFAULT_TOKEN_EXCHANGE_TIMEOUT_MS = 15_000;
export const ACTIVE_AND_WAITING_QUERY_STATUSES = Object.freeze([
  "in_progress",
  "in_review",
  "blocked",
  "blocked_on_owner",
]);
export const RUNNING_TASK_STATUSES = new Set(["in_progress", "running", "working"]);
export const INACTIVE_TASK_STATUSES = new Set(["done", "dropped", "superseded", "deferred", "parked"]);
export const INBOX_PROJECT_CONCURRENCY = 4;
export const ISSUE_LIST_LIMIT = 200;

const ALLOWED_ICON_MEDIA_TYPES = new Set([
  "image/png",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/svg+xml",
  "image/webp",
  "image/jpeg",
  "image/gif",
  "image/avif",
]);
const DOWNSCALABLE_RASTER_ICON_MEDIA_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml|x-icon|vnd\.microsoft\.icon|avif);base64,[A-Za-z0-9+/=]+$/i;

export const MAX_MEDIA_DATA_URI_BYTES = 256 * 1024;
export const MAX_PROMPT_MEDIA_ITEMS = 8;
export const MAX_QUESTION_MEDIA_ITEMS = 16;

export const ALLOWED_IMAGE_MIME_TYPES = Object.freeze(new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]));
export const ALLOWED_VIDEO_MIME_TYPES = Object.freeze(new Set([
  "video/mp4",
  "video/webm",
]));
export const ALLOWED_AUDIO_MIME_TYPES = Object.freeze(new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/ogg",
  "audio/webm",
  "audio/aac",
  "audio/flac",
]));

export const MAX_AUDIO_LABEL_CHARS = 200;
export const MAX_AUDIO_CAPTION_CHARS = 500;
export const MIN_AUDIO_DURATION_SECONDS = 1;
export const MAX_AUDIO_DURATION_SECONDS = 86400;

export const ALLOWED_MDX_MIME_TYPES = Object.freeze(new Set([
  "text/mdx",
  "application/mdx",
  "text/x-mdx",
]));
export const ALLOWED_MARKDOWN_MIME_TYPES = Object.freeze(new Set([
  "text/markdown",
  "text/x-markdown",
  "text/mdx",
  "application/mdx",
  "text/x-mdx",
]));

/**
 * True when a MIME type or filename identifies an MDX document (`.mdx`, `text/mdx`, `application/mdx`, `text/x-mdx`).
 */
export function isMdxAttachment(item) {
  if (!item || typeof item !== "object") return false;
  const rawMime = typeof item.content_type === "string"
    ? item.content_type
    : (typeof item.mime_type === "string" ? item.mime_type : (typeof item.type === "string" ? item.type : ""));
  const normalizedMime = normalizeMimeType(rawMime);
  if (normalizedMime && ALLOWED_MDX_MIME_TYPES.has(normalizedMime)) return true;
  const candidates = [item.filename, item.name, item.url];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const clean = candidate.split("?")[0].split("#")[0].trim().toLowerCase();
    if (clean.endsWith(".mdx")) return true;
  }
  return false;
}

/**
 * True when a MIME type or filename identifies a Markdown or MDX document.
 */
export function isMarkdownOrMdxAttachment(item) {
  if (!item || typeof item !== "object") return false;
  if (isMdxAttachment(item)) return true;
  const rawMime = typeof item.content_type === "string"
    ? item.content_type
    : (typeof item.mime_type === "string" ? item.mime_type : (typeof item.type === "string" ? item.type : ""));
  const normalizedMime = normalizeMimeType(rawMime);
  if (normalizedMime && ALLOWED_MARKDOWN_MIME_TYPES.has(normalizedMime)) return true;
  const candidates = [item.filename, item.name, item.url];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const clean = candidate.split("?")[0].split("#")[0].trim().toLowerCase();
    if (clean.endsWith(".md") || clean.endsWith(".markdown")) return true;
  }
  return false;
}

const SAFE_RASTER_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
function isProjectAttachmentPath(path) {
  const match = /^\/api\/v1\/projects\/([^/]+\/[^/]+)\/attachments\/[^/]+$/.exec(path);
  return Boolean(match && isOwnerRepo(match[1]));
}
const FORBIDDEN_ENCODED_PATH_CHARS_RE = /%(?:2e|2f|5c)/i;
const ASPECT_RATIO_RE = /^(\d{1,2})\s*\/\s*(\d{1,2})$/;
const GENERIC_AGENT_SESSION_RE = /^momento[\s_-]+agent[\s_-]+session$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPAQUE_HEX_RE = /^[0-9a-f]{16,}$/i;
const OPAQUE_MCP_OR_THREAD_RE = /^(?:mcp|thread):[a-z0-9:%._-]+$/i;
const OPAQUE_PREFIXED_ID_RE = /^(?:t3|thread|session|run|task)-[0-9a-f]{8,}(?:-[0-9a-f]{4,})*$/i;
const OPAQUE_DASH_HEX_RE = /^[a-z0-9]+-[0-9a-f]{12,}$/i;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function normalizeApprovalToken(value) {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase().replace(/-/g, "_");
}

const APPROVAL_HOST_CONTEXT_KINDS = new Set([
  "approval",
  "approval_request",
  "permission",
  "permission_request",
  "secret_request",
  "access",
  "access_approval",
  "access_request",
  "access_grant",
  "command_approval",
  "host_approval",
  "host_ssh",
  "host_ssh_approval",
  "host_raise",
  "mcp_approval",
  "mcp_permission",
  "pod_exec",
  "pod_raise",
  "lan_egress",
  "resource",
  "resource_raise",
  "db_read",
  "ssh",
  "ssh_approval",
  "ssh_extend",
  "ssh_lease",
  "ssh_request",
  "keywarden",
  "keywarden_approval",
  "gws_token",
]);

const EXPLICIT_APPROVAL_KINDS = new Set([
  "ssh",
  "host_ssh",
  "host_ssh_approval",
  "ssh_approval",
  "ssh_extend",
  "ssh_lease",
  "ssh_request",
  "pod_exec",
  "pod_raise",
  "host_raise",
  "lan_egress",
  "resource_raise",
  "db_read",
  "secret_request",
  "access_approval",
  "command_approval",
  "host_approval",
  "keywarden_approval",
  "gws_token",
]);

const APPROVAL_SOURCES = new Set([
  "cloudwarden",
  "keywarden",
  "keywarden_ssh",
  "keywarden_approval",
  "agent_resource",
  "agent_resource_broker",
  "agent_ssh",
  "agent_access",
  "host_ssh",
  "host_ssh_approval",
  "ssh",
  "ssh_approval",
  "ssh_extend",
  "ssh_lease",
  "ssh_request",
  "access_approval",
  "command_approval",
  "secret_request",
  "pod_exec",
  "pod_raise",
  "host_raise",
  "lan_egress",
  "resource_raise",
  "db_read",
  "gws_token",
]);

const APPROVAL_TITLE_SIGNAL_RE =
  /^\s*(?!.*\?\s*$)(?:(?:keywarden(?:\s+t3)?[_\s-]+ssh|keywarden|cloudwarden|agent[-_]resource|host[_\s-]?ssh|ssh|command|host|access|pod[_\s-]?raise|host[_\s-]?raise|resource[_\s-]?raise|db[_\s-]?read)[_\s-]+(?:approval|lease|request|grant)|cloudwarden[_\s-]+secret[_\s-]?request|secret[_\s-]?request|db[_\s-]?read|allow[_\s-]+access|permission[_\s-]+(?:request|prompt|approval)|approval[_\s-]+request)(?:\s+v\d+)?(?:\s*[:—–-].*|\s+(?:for|to|on)\b.*)?\s*$/i;

const APPROVAL_PROMPT_ID_RE =
  /^(?:ssh[_\s-]?(?:approval|lease|request)|host[_\s-]?ssh(?:[_\s-]?(?:approval|lease|request))?|keywarden[_\s-]?(?:approval|lease|request)|cloudwarden[_\s-]?(?:approval|request)|agent[-_]resource(?:[_\s-]?(?:approval|raise|request))?|command[_\s-]?approval|host[_\s-]?approval|access[_\s-]?(?:approval|request|grant)|secret[_\s-]?request|pod[_\s-]?raise|host[_\s-]?raise|resource[_\s-]?raise|db[_\s-]?read|gws[_\s-]?token|permission[_\s-]?(?:request|approval)|approval[_\s-]?request)$/i;

const APPROVE_LABEL_RE = /^\s*(?:always\s+)?(?:approve|allow|grant|permit|accept|yes)\b/i;
const DENY_LABEL_RE = /^\s*(?:deny|refuse|decline|reject|block|cancel)\b|^\s*no(?:\s*$|[.,!?:;]|(?:\s+(?:thanks|way|don'?t|do\s+not|cancel|deny|refuse|reject|block|stop|keep|abort|skip))\b)/i;
const EXPLICIT_APPROVE_LABEL_RE = /^\s*(?:always\s+)?(?:approve|allow|grant|permit|accept)\b/i;
const EXPLICIT_DENY_LABEL_RE = /^\s*(?:deny|refuse|decline|reject|block)\b/i;

const ACTIVE_ISSUE_STATUSES = new Set([
  "in_progress",
  "in-progress",
  "in_review",
  "in-review",
  "active",
  "working",
]);

const WAITING_ISSUE_STATUSES = new Set([
  "blocked",
  "waiting",
  "blocked_on_owner",
  "on_hold",
  "on-hold",
  "pending",
]);

/**
 * Bounded exponential backoff delay in ms for consecutive failure count `failures` (0-indexed).
 */
export function retryDelayMs(failures) {
  const safeFailures = Math.max(0, Math.min(Number.isFinite(failures) ? Math.floor(failures) : 0, 16));
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * (2 ** safeFailures));
}

/**
 * Fast bounded exponential backoff with jitter for SSE reconnects during rolling
 * pod handoffs and transient stream drops.
 */
export function sseRetryDelayMs(failures, { random = Math.random } = {}) {
  const safeFailures = Math.max(0, Math.min(Number.isFinite(failures) ? Math.floor(failures) : 0, 16));
  const base = Math.min(SSE_RETRY_MAX_MS, SSE_RETRY_BASE_MS * (2 ** safeFailures));
  const r = typeof random === "function" ? random() : 0;
  const clampedRandom = Number.isFinite(r) ? Math.max(0, Math.min(1, r)) : 0;
  return Math.min(SSE_RETRY_MAX_MS, Math.round(base + clampedRandom * SSE_RETRY_JITTER_MS));
}

function isPrivateLanIpv4(hostname) {
  const match = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const octets = match.slice(1).map((part) => Number(part));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = octets;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // Tailscale CGNAT 100.64.0.0/10
  return false;
}

/**
 * Validate a Momento origin URL.
 * Allows `https:` for any valid host, and `http:` strictly for localhost / loopback / private LAN / `.local` / `.ts.net`.
 * Rejects unsafe schemes, credentials in URL, and non-local plaintext HTTP.
 */
export function validateMomentoOrigin(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (parsed.protocol === "https:") {
    return parsed.origin;
  }
  if (parsed.protocol === "http:") {
    const host = parsed.hostname.toLowerCase();
    if (
      LOOPBACK_HOSTS.has(host)
      || host.endsWith(".local")
      || host.endsWith(".ts.net")
      || isPrivateLanIpv4(host)
    ) {
      return parsed.origin;
    }
    return null;
  }
  return null;
}

/**
 * Returns true when a configured default widget represents Momento's bottom pill
 * (`momento-dock` or a URL whose pathname contains `/embed/pinned-feed`).
 * Non-Momento pinned/default widgets return false and continue using EmbedWidgetFrame untouched.
 */
export function isMomentoBottomPillWidget(widget) {
  if (!widget || typeof widget !== "object") return false;
  if (!widget.isDefault || widget.kind !== "url") return false;
  const id = typeof widget.widgetId === "string"
    ? widget.widgetId.trim()
    : (typeof widget.id === "string" ? widget.id.trim() : "");
  if (id === "momento-dock") {
    return validateMomentoOrigin(widget.url ?? widget.origin ?? "") !== null;
  }
  const rawUrl = typeof widget.url === "string" ? widget.url.trim() : "";
  if (!rawUrl) return false;
  if (validateMomentoOrigin(rawUrl) === null) return false;
  try {
    const parsed = new URL(rawUrl);
    return /(?:^|\/)embed\/(?:[^/]+\/)?pinned-feed(?:\/|$)/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

/**
 * Derive a validated Momento origin from a default widget descriptor.
 */
export function extractMomentoOriginFromWidget(widget) {
  if (!widget || typeof widget !== "object") return null;
  return validateMomentoOrigin(widget.url ?? widget.origin ?? "");
}

function isTruthyFlagOrPayload(value) {
  return value === true
    || (typeof value === "object" && value !== null && !Array.isArray(value))
    || (typeof value === "string" && value.trim() !== "" && value.trim().toLowerCase() !== "false");
}

/**
 * Resolve an unambiguous binary Approve/Deny option pair on a non-structured
 * Momento question.
 *
 * Security invariant: ONLY returns a match when the question has a single
 * prompt with exactly two options: one clear positive option and one clear
 * negative option. Multi-scope or ambiguous option sets (e.g.
 * `["Always allow", "Allow once", "Deny"]`, `["Allow for 30 days", "Allow 15 minutes", "Deny"]`,
 * or non-approval pairs like `["Continue", "Stop"]`) return `null` so they are
 * routed to the normal Question view where every option label is explicitly
 * visible and selectable.
 */
export function resolveApprovalOptions(question, { requireExplicitVerbs = false } = {}) {
  if (!question || typeof question !== "object") return null;
  if (question.approval != null) return null;
  const prompts = Array.isArray(question.prompts) ? question.prompts : [];
  if (prompts.length !== 1) return null;
  const prompt = prompts[0];
  if (!prompt || typeof prompt.id !== "string" || !prompt.id.trim()) return null;
  if (prompt.multi_select) return null;
  const options = Array.isArray(prompt.options) ? prompt.options : [];
  if (options.length !== 2) return null;

  const approveRe = requireExplicitVerbs ? EXPLICIT_APPROVE_LABEL_RE : APPROVE_LABEL_RE;
  const denyRe = requireExplicitVerbs ? EXPLICIT_DENY_LABEL_RE : DENY_LABEL_RE;
  const positives = [];
  const negatives = [];
  for (const opt of options) {
    if (!opt || typeof opt !== "object" || typeof opt.id !== "string" || !opt.id.trim()) {
      return null;
    }
    const label = typeof opt.label === "string" ? opt.label.trim() : "";
    if (!label) return null;
    const isPos = approveRe.test(label);
    const isNeg = denyRe.test(label);
    if (isPos && isNeg) return null;
    if (isPos) positives.push(opt);
    else if (isNeg) negatives.push(opt);
    else return null;
  }

  if (positives.length !== 1 || negatives.length !== 1) return null;
  if (positives[0].id === negatives[0].id) return null;
  return {
    promptId: prompt.id,
    approveOption: positives[0],
    denyOption: negatives[0],
  };
}

function collectApprovalTokenCandidates(question) {
  const ctx = question?.host_context && typeof question.host_context === "object" && !Array.isArray(question.host_context)
    ? question.host_context
    : null;
  const meta = question?.metadata && typeof question.metadata === "object" && !Array.isArray(question.metadata)
    ? question.metadata
    : null;
  const approvalObj = question?.approval && typeof question.approval === "object" && !Array.isArray(question.approval)
    ? question.approval
    : null;
  return {
    kinds: [
      question?.kind,
      question?.type,
      question?.question_kind,
      question?.approval_kind,
      question?.approvalKind,
      ctx?.kind,
      ctx?.type,
      ctx?.action,
      ctx?.approval_kind,
      ctx?.approvalKind,
      ctx?.request_kind,
      ctx?.requestKind,
      ctx?.approval_action,
      ctx?.approvalAction,
      ctx?.category,
      meta?.kind,
      meta?.type,
      meta?.approval_kind,
      meta?.approvalKind,
      approvalObj?.action,
      approvalObj?.kind,
    ].map(normalizeApprovalToken).filter(Boolean),
    sources: [
      question?.asked_by,
      question?.source,
      ctx?.source,
      ctx?.tool,
      ctx?.provider,
      meta?.source,
      meta?.tool,
      meta?.provider,
    ].map(normalizeApprovalToken).filter(Boolean),
    ctx,
    meta,
  };
}

function hasExplicitApprovalFlags(ctx) {
  if (!ctx) return false;
  return (
    ctx.approval === true
    || isTruthyFlagOrPayload(ctx.secret_request)
    || isTruthyFlagOrPayload(ctx.access_approval)
    || isTruthyFlagOrPayload(ctx.ssh_approval)
    || isTruthyFlagOrPayload(ctx.host_ssh_approval)
    || isTruthyFlagOrPayload(ctx.ssh_lease)
    || isTruthyFlagOrPayload(ctx.ssh_request)
    || isTruthyFlagOrPayload(ctx.keywarden_approval)
    || isTruthyFlagOrPayload(ctx.command_approval)
    || isTruthyFlagOrPayload(ctx.pod_raise)
    || isTruthyFlagOrPayload(ctx.host_raise)
    || isTruthyFlagOrPayload(ctx.resource_raise)
    || isTruthyFlagOrPayload(ctx.db_read)
    || ctx.mcp_approval === true
  );
}

function hasExplicitStructuredApprovalKind(question) {
  const { kinds, sources, ctx } = collectApprovalTokenCandidates(question);
  if (kinds.some((k) => EXPLICIT_APPROVAL_KINDS.has(k))) return true;
  if (sources.some((s) => EXPLICIT_APPROVAL_KINDS.has(s))) return true;
  if (hasExplicitApprovalFlags(ctx)) return true;
  return false;
}

function hasApprovalHostContext(question) {
  const { kinds, sources, ctx } = collectApprovalTokenCandidates(question);
  if (kinds.some((k) => APPROVAL_HOST_CONTEXT_KINDS.has(k))) return true;
  if (sources.some((s) => APPROVAL_SOURCES.has(s))) return true;
  if (!ctx) return false;
  if (ctx.approval === true || ctx.permission === true) return true;
  if (hasExplicitApprovalFlags(ctx)) return true;
  if (isTruthyFlagOrPayload(ctx.access_request)) return true;
  if (ctx.mcp_permission === true) return true;
  return false;
}

function hasApprovalPromptSignal(question) {
  if (!question || typeof question !== "object") return false;
  if (typeof question.title === "string" && APPROVAL_TITLE_SIGNAL_RE.test(question.title)) {
    return true;
  }
  const prompts = Array.isArray(question.prompts) ? question.prompts : [];
  if (prompts.length !== 1) return false;
  const prompt = prompts[0];
  if (!prompt || typeof prompt !== "object") return false;
  if (typeof prompt.id === "string" && APPROVAL_PROMPT_ID_RE.test(prompt.id.trim())) {
    return true;
  }
  return false;
}

/**
 * Whether a Momento question should be routed to the Approvals tab (and never Questions).
 * Structured approvals (`question.approval != null`) always route to Approvals.
 * All other candidates (including legacy typed records and `host_context` markers)
 * require an unambiguous binary Approve/Deny option pair so non-binary questions stay
 * answerable in Questions.
 * Unstructured title/`prompt.id` approval signals require explicit approval verbs.
 */
export function isApprovalQuestion(question) {
  if (!question || typeof question !== "object") return false;
  if (question.approval != null) return true;
  if (isReadyForTestQuestion(question)) return false;
  const kind = normalizeApprovalToken(question.kind);
  const hasStructuredMark =
    hasExplicitStructuredApprovalKind(question)
    || APPROVAL_HOST_CONTEXT_KINDS.has(kind)
    || hasApprovalHostContext(question);
  if (hasStructuredMark) {
    return resolveApprovalOptions(question) !== null;
  }
  if (hasApprovalPromptSignal(question)) {
    return resolveApprovalOptions(question, { requireExplicitVerbs: true }) !== null;
  }
  return false;
}

/**
 * Extract a host chatKey (`envId:threadId` or `threadId`) from `question.host_context`.
 */
export function extractHostChatKey(question) {
  const ctx = question?.host_context;
  if (!ctx || typeof ctx !== "object" || Array.isArray(ctx)) return null;
  const hostEnvs = new Set();
  const addEnv = (val) => {
    if (typeof val === "string" && val.trim()) hostEnvs.add(val.trim());
  };
  addEnv(ctx.environment_id);
  addEnv(ctx.environmentId);
  addEnv(ctx.env_id);
  addEnv(ctx.envId);
  for (const key of ["chat_key", "chatKey", "thread_key", "threadKey", "thread_id", "threadId", "thread", "thread_link", "threadLink"]) {
    const val = ctx[key];
    if (typeof val !== "string" || !val.trim()) continue;
    const parsed = parseScopedThreadId(val);
    if (parsed?.envId) hostEnvs.add(parsed.envId);
  }
  if (hostEnvs.size > 1) return null;
  for (const key of ["chat_key", "chatKey", "thread_key", "threadKey"]) {
    const val = ctx[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  const envId = typeof ctx.environment_id === "string"
    ? ctx.environment_id.trim()
    : (typeof ctx.environmentId === "string" ? ctx.environmentId.trim() : "");
  const threadId = typeof ctx.thread_id === "string"
    ? ctx.thread_id.trim()
    : (typeof ctx.threadId === "string" ? ctx.threadId.trim() : "");
  if (envId && threadId) return `${envId}:${threadId}`;
  if (threadId) return threadId;
  return null;
}

const OPAQUE_THREAD_ID_PREFIX_RE = /^(mcp|thread|node|subagent|session|t3):/i;
const SCOPED_MULTI_COLON_THREAD_PREFIX_RE = /^(mcp|thread|node|subagent|session|t3|draft):/i;

const RESERVED_HTTPS_ENV_SEGMENTS = new Set([
  "v2",
  "app",
  "t3",
  "threads",
  "thread",
  "t",
  "settings",
  "login",
  "auth",
  "api",
  "assets",
  "oauth",
  "callback",
  "health",
  "embed",
  "p",
  "issues",
  "mcp",
  "draft",
]);

function decodeLinkThreadSegment(rawSegment) {
  if (typeof rawSegment !== "string") return "";
  // Opaque delegated thread IDs literally embed "%3A" alongside raw colons
  // (e.g. "thread:delegated-task:command%3Amcp%3A..."). Decoding such a segment
  // corrupts "%3A" into ":" and breaks active-thread matching.
  if (rawSegment.includes(":")) return rawSegment.trim();
  try {
    return decodeURIComponent(rawSegment).trim();
  } catch {
    return rawSegment.trim();
  }
}

function extractEnvFromHttpsHostname(hostname) {
  if (typeof hostname !== "string") return null;
  const match = /^t3\.([a-z0-9][a-z0-9-]*)\.dynacom\.dev$/i.exec(hostname.trim());
  return match?.[1] ? match[1].trim() : null;
}

/**
 * Safely decode URL percent-encoding once (handles `%3A` in thread IDs).
 */
export function safeDecodeThreadId(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || !trimmed.includes("%")) return trimmed;
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

const NON_ENV_THREAD_PREFIXES = ["mcp:", "thread:", "node:", "subagent:", "session:", "t3:", "t3-thread:", "http:", "https:"];

function hasNonEnvThreadPrefix(value) {
  return NON_ENV_THREAD_PREFIXES.some((prefix) => value.startsWith(prefix));
}

/**
 * Parse a thread identifier or link into `{ env, bare, full }` while preserving
 * explicit environment IDs (e.g. `envA:thread1` -> `{ env: "envA", bare: "thread1", full: "envA:thread1" }`).
 */
function parseRelativeThreadPath(trimmed) {
  if (typeof trimmed !== "string" || !trimmed.startsWith("/")) return null;
  const pathOnly = trimmed.split(/[?#]/)[0];
  const segments = pathOnly.split("/").filter(Boolean).map(decodeLinkThreadSegment).filter(Boolean);
  if (segments.length === 0) return null;

  const threadsIdx = segments.findIndex((seg) => seg === "threads" || seg === "thread" || seg === "t");
  if (threadsIdx >= 0 && threadsIdx + 1 < segments.length) {
    let afterThreadsIdx = threadsIdx + 1;
    if (
      afterThreadsIdx + 2 < segments.length
      && segments[afterThreadsIdx].toLowerCase() === "v2"
    ) {
      afterThreadsIdx += 1;
    }
    if (afterThreadsIdx + 1 < segments.length) {
      const envSeg = segments[afterThreadsIdx].trim();
      const tidSeg = segments.slice(afterThreadsIdx + 1).join("/").trim();
      if (envSeg && tidSeg && !RESERVED_HTTPS_ENV_SEGMENTS.has(envSeg.toLowerCase()) && !envSeg.includes(":")) {
        return { envId: envSeg, threadId: tidSeg };
      }
    }
    const tid = segments.slice(threadsIdx + 1).join("/").trim();
    const maybeEnv = threadsIdx > 0 ? segments[threadsIdx - 1].trim() : "";
    const pathEnv = (maybeEnv && !RESERVED_HTTPS_ENV_SEGMENTS.has(maybeEnv.toLowerCase()) && !maybeEnv.includes(":"))
      ? maybeEnv
      : null;
    return tid ? { envId: pathEnv, threadId: tid } : null;
  }

  let startIdx = 0;
  while (
    startIdx < segments.length
    && (segments[startIdx] === "t3" || segments[startIdx] === "v2" || segments[startIdx] === "app")
  ) {
    startIdx += 1;
  }
  const rest = segments.slice(startIdx);
  if (rest.length >= 2) {
    const first = rest[0].trim();
    if (
      first
      && !RESERVED_HTTPS_ENV_SEGMENTS.has(first.toLowerCase())
      && !OPAQUE_THREAD_ID_PREFIX_RE.test(first)
      && !first.includes(":")
    ) {
      const threadId = rest.slice(1).join("/").trim();
      return threadId ? { envId: first, threadId } : null;
    }
  }
  return null;
}

export function parseThreadRef(raw, defaultEnv = null) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const cleanDefaultEnv = typeof defaultEnv === "string" && defaultEnv.trim() ? defaultEnv.trim() : null;

  if (trimmed.startsWith("/")) {
    const rel = parseRelativeThreadPath(trimmed);
    if (!rel?.threadId) return null;
    if (rel.envId) {
      return { env: rel.envId, bare: rel.threadId, full: `${rel.envId}:${rel.threadId}` };
    }
    return parseThreadRef(rel.threadId, cleanDefaultEnv);
  }

  const decoded = decodeLinkThreadSegment(trimmed) || trimmed;

  if (decoded.includes("://")) {
    if (/^<?(?:t3-thread:|https?:\/\/)/i.test(decoded)) {
      const scopedLink = parseScopedThreadId(decoded);
      if (scopedLink?.threadId && scopedLink.threadId !== decoded) {
        if (scopedLink.envId) {
          return {
            env: scopedLink.envId,
            bare: scopedLink.threadId,
            full: `${scopedLink.envId}:${scopedLink.threadId}`,
          };
        }
        if (!scopedLink.threadId.includes("://")) {
          return parseThreadRef(scopedLink.threadId, cleanDefaultEnv);
        }
      }
    }
    const linkExtracted = extractThreadIdFromLink(decoded);
    if (
      linkExtracted
      && linkExtracted !== decoded
      && linkExtracted !== trimmed
      && !linkExtracted.includes("://")
    ) {
      return parseThreadRef(linkExtracted, cleanDefaultEnv);
    }
    const pathMatch = decoded.match(/\/threads\/([^/?#]+)/);
    if (pathMatch) {
      const seg = decodeLinkThreadSegment(pathMatch[1]);
      if (seg && seg !== decoded && seg !== trimmed && !seg.includes("://")) {
        return parseThreadRef(seg, cleanDefaultEnv);
      }
    }
    return null;
  }

  const colonIdx = decoded.indexOf(":");
  if (colonIdx > 0 && colonIdx < decoded.length - 1 && !hasNonEnvThreadPrefix(decoded)) {
    const env = decoded.slice(0, colonIdx).trim();
    const bare = decoded.slice(colonIdx + 1).trim();
    // Custom multi-colon logical thread_keys (e.g. "project:signoff:consolidated-20270101")
    // are not envId:threadId pairs unless the threadId part starts with a known T3 prefix.
    if (env && bare && !env.includes("/") && (!bare.includes(":") || SCOPED_MULTI_COLON_THREAD_PREFIX_RE.test(bare))) {
      return { env, bare, full: `${env}:${bare}` };
    }
  }

  return {
    env: cleanDefaultEnv,
    bare: decoded,
    full: cleanDefaultEnv ? `${cleanDefaultEnv}:${decoded}` : decoded,
  };
}

/**
 * Compare two parsed thread refs with environment isolation:
 * - Matching bare IDs with identical explicit environments match.
 * - If at least one side lacks an explicit environment, bare IDs match.
 * - If BOTH sides have explicit environments and they differ, NEVER match.
 */
export function threadRefsMatch(a, b) {
  if (!a || !b || !a.bare || !b.bare) return false;
  if (a.bare !== b.bare) return false;
  if (a.env && b.env && a.env !== b.env) return false;
  return true;
}

export function collectParsedThreadRefs(rawValues, defaultEnv = null) {
  const refs = [];
  const seen = new Set();
  const push = (val) => {
    const ref = parseThreadRef(val, defaultEnv);
    if (!ref) return;
    const key = `${ref.env ?? ""}\0${ref.bare}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push(ref);
  };
  if (Array.isArray(rawValues) || rawValues instanceof Set) {
    for (const val of rawValues) push(val);
  } else if (typeof rawValues === "string") {
    push(rawValues);
  }
  return refs;
}

export function anyThreadRefsMatch(targetRefs, candidateRefs) {
  if (!Array.isArray(targetRefs) || targetRefs.length === 0) return false;
  if (!Array.isArray(candidateRefs) || candidateRefs.length === 0) return false;
  for (const target of targetRefs) {
    for (const cand of candidateRefs) {
      if (threadRefsMatch(target, cand)) return true;
    }
  }
  return false;
}

/**
 * Collect canonical thread identifiers for the active thread context while
 * preserving explicit environment prefixes so `envA:tid` never collapses into
 * bare `tid` and collides with `envB:tid`.
 */
export function expandThreadCandidate(raw, out) {
  if (typeof raw !== "string") return;
  const trimmed = raw.trim();
  if (!trimmed) return;
  out.add(trimmed);
  const decoded = safeDecodeThreadId(trimmed);
  if (decoded && decoded !== trimmed) {
    out.add(decoded);
  }
  const targets = decoded && decoded !== trimmed ? [trimmed, decoded] : [trimmed];
  for (const target of targets) {
    if (target.includes("://")) {
      const linkExtracted = extractThreadIdFromLink(target);
      if (linkExtracted) {
        out.add(linkExtracted);
      }
      const pathMatch = target.match(/\/threads\/([^/?#]+)/);
      if (pathMatch) {
        const seg = safeDecodeThreadId(pathMatch[1]);
        if (seg) out.add(seg);
      }
    }
  }
}

/**
 * Extract all thread/lineage candidate strings from a question or approval record,
 * including `approval.subject.thread`, `approval.subject.lineage`, `thread_key`,
 * `thread_id`, `thread_link`, and `host_context` (`chatKey`, `threadId`,
 * `parentThreadId`, `lineage`).
 */
export function extractQuestionThreadCandidates(question) {
  const candidates = new Set();
  if (!question || typeof question !== "object") return [];
  const push = (val) => {
    if (typeof val === "string" && val.trim()) {
      expandThreadCandidate(val, candidates);
    }
  };
  const pushArray = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (typeof item === "string") push(item);
      else if (item && typeof item === "object") {
        push(item.thread_key);
        push(item.threadKey);
        push(item.thread_id);
        push(item.threadId);
        push(item.chat_key);
        push(item.chatKey);
        push(item.thread);
        push(item.thread_link);
        push(item.threadLink);
        push(item.parent_thread_key);
        push(item.parentThreadKey);
        push(item.parent_chat_key);
        push(item.parentChatKey);
        push(item.parent_thread_id);
        push(item.parentThreadId);
      }
    }
  };
  const pushLineage = (lineage) => {
    if (Array.isArray(lineage)) {
      pushArray(lineage);
    } else if (lineage && typeof lineage === "object") {
      push(lineage.parentThreadId);
      push(lineage.parent_thread_id);
      push(lineage.parent_thread_key);
      push(lineage.parentThreadKey);
      push(lineage.parent_chat_key);
      push(lineage.parentChatKey);
      push(lineage.threadId);
      push(lineage.thread_id);
      push(lineage.thread_key);
      push(lineage.threadKey);
      push(lineage.chat_key);
      push(lineage.chatKey);
      push(lineage.thread);
      push(lineage.thread_link);
      push(lineage.threadLink);
      pushArray(lineage.ancestors);
    }
  };

  push(question.thread_key);
  push(question.threadKey);
  push(question.thread_id);
  push(question.threadId);
  push(question.chat_key);
  push(question.chatKey);
  push(question.thread_link);
  push(question.threadLink);
  push(extractHostChatKey(question));

  const ctx = question.host_context;
  if (ctx && typeof ctx === "object" && !Array.isArray(ctx)) {
    push(ctx.chat_key);
    push(ctx.chatKey);
    push(ctx.thread_key);
    push(ctx.threadKey);
    push(ctx.thread_id);
    push(ctx.threadId);
    push(ctx.thread);
    push(ctx.parent_thread_id);
    push(ctx.parentThreadId);
    push(ctx.parent_thread_key);
    push(ctx.parentThreadKey);
    push(ctx.parent_chat_key);
    push(ctx.parentChatKey);
    push(ctx.thread_link);
    push(ctx.threadLink);
    pushLineage(ctx.lineage);
  }

  const pushSubject = (subject) => {
    if (!subject || typeof subject !== "object" || Array.isArray(subject)) return;
    push(subject.thread);
    push(subject.thread_key);
    push(subject.threadKey);
    push(subject.thread_id);
    push(subject.threadId);
    push(subject.chat_key);
    push(subject.chatKey);
    push(subject.thread_link);
    push(subject.threadLink);
    pushLineage(subject.lineage);
  };
  pushSubject(question.approval?.subject);
  if (question.subject && question.subject !== question.approval?.subject) {
    pushSubject(question.subject);
  }

  return [...candidates];
}

const MAX_APPROVAL_LINEAGE_DEPTH = 16;
const SAFE_APPROVAL_THREAD_SCHEME_RE = /^(?:t3-thread|https?):\/\//i;

function sanitizeApprovalThreadLink(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\s]/.test(trimmed)) return null;
  if (!SAFE_APPROVAL_THREAD_SCHEME_RE.test(trimmed)) return null;
  return trimmed;
}

function asTrimmedNonEmpty(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function asHumanLineageTitle(value) {
  const clean = asTrimmedNonEmpty(value);
  if (!clean || isOpaqueThreadId(clean)) return null;
  return clean;
}

function formatLineageFallbackLabel(rawId) {
  const clean = asTrimmedNonEmpty(rawId);
  if (!clean) return "Thread";
  const parsed = parseThreadRef(clean);
  const bare = parsed?.bare ?? clean;
  if (!isOpaqueThreadId(bare) && bare.length <= 40) return bare;
  const mcpMatch = bare.match(/^((?:mcp|t3-h|sub|run)[-:][a-z]+[-:])([a-f0-9]{8,})$/i);
  if (mcpMatch) return `${mcpMatch[1]}${mcpMatch[2].slice(0, 8)}…`;
  if (/^[a-f0-9-]{12,}$/i.test(bare)) return `${bare.slice(0, 8)}…`;
  return bare.length > 28 ? `${bare.slice(0, 27)}…` : bare;
}

function lineageRefsMatch(aId, aEnv, bId, bEnv) {
  const refA = parseThreadRef(aId, aEnv);
  const refB = parseThreadRef(bId, bEnv);
  if (!refA?.bare || !refB?.bare) return false;
  return threadRefsMatch(refA, refB);
}

function extractParentRefsFromThreadEntry(entry, defaultEnv) {
  if (!entry || typeof entry !== "object") return [];
  const refs = [];
  const push = (rawId, envHint) => {
    const clean = asTrimmedNonEmpty(rawId);
    if (!clean) return;
    const parsed = parseThreadRef(clean, envHint ?? defaultEnv);
    if (!parsed?.bare) return;
    refs.push({ id: parsed.full || parsed.bare, bare: parsed.bare, envId: parsed.env ?? envHint ?? defaultEnv ?? null });
  };
  const delCandidates = [
    entry.delegatedFrom,
    entry.source?.delegatedFrom,
    entry.metadata?.delegatedFrom,
  ];
  for (const del of delCandidates) {
    if (typeof del === "string") {
      push(del, defaultEnv);
    } else if (del && typeof del === "object") {
      const pEnv = asTrimmedNonEmpty(del.environmentId ?? del.parentEnvironmentId ?? del.environment_id) ?? defaultEnv;
      const pId = del.threadId ?? del.parentThreadId ?? del.thread_id ?? del.parent_thread_id ?? del.id;
      push(pId, pEnv);
    }
  }
  push(entry.parentThreadId ?? entry.parent_thread_id, entry.parentEnvironmentId ?? entry.parent_environment_id ?? defaultEnv);
  push(entry.parentThreadKey ?? entry.parent_thread_key, defaultEnv);
  const linCandidates = [entry.lineage, entry.source?.lineage, entry.metadata?.lineage];
  for (const lin of linCandidates) {
    if (!lin || typeof lin !== "object" || Array.isArray(lin)) continue;
    const pEnv = asTrimmedNonEmpty(lin.parentEnvironmentId ?? lin.parent_environment_id) ?? defaultEnv;
    push(lin.parentThreadId ?? lin.parent_thread_id, pEnv);
    push(lin.parentThreadKey ?? lin.parent_thread_key, pEnv);
  }
  return refs;
}

function createThreadLookupReader(threadLookup) {
  if (!threadLookup) return () => null;
  if (typeof threadLookup === "function") {
    return (rawId, envId = null) => {
      if (!rawId) return null;
      const hit = threadLookup(rawId, envId ?? null);
      if (hit && typeof hit === "object") return hit;
      const parsed = parseThreadRef(rawId, envId);
      if (parsed?.bare && parsed.bare !== rawId) {
        const bareHit = threadLookup(parsed.bare, parsed.env ?? envId ?? null);
        if (bareHit && typeof bareHit === "object") return bareHit;
      }
      return null;
    };
  }
  if (Array.isArray(threadLookup)) {
    const byScoped = new Map();
    const byBare = new Map();
    const bareCounts = new Map();
    for (const item of threadLookup) {
      if (!item || typeof item !== "object") continue;
      const env = asTrimmedNonEmpty(item.environmentId ?? item.environment_id ?? item.env);
      const rawKey = asTrimmedNonEmpty(item.chatKey ?? item.chat_key ?? item.threadId ?? item.thread_id ?? item.id);
      if (!rawKey) continue;
      const parsed = parseThreadRef(rawKey, env);
      if (!parsed?.bare) continue;
      const effectiveEnv = parsed.env ?? env;
      if (effectiveEnv) {
        byScoped.set(`${effectiveEnv}:${parsed.bare}`, item);
      }
      if (rawKey !== parsed.bare) {
        byScoped.set(rawKey, item);
      }
      const count = (bareCounts.get(parsed.bare) ?? 0) + 1;
      bareCounts.set(parsed.bare, count);
      if (count === 1) {
        byBare.set(parsed.bare, item);
      } else {
        byBare.delete(parsed.bare);
      }
    }
    return (rawId, envId = null) => {
      const parsed = parseThreadRef(rawId, envId);
      if (!parsed?.bare) return null;
      const requiredEnv = parsed.env ?? asTrimmedNonEmpty(envId);
      if (requiredEnv) {
        const scoped = byScoped.get(`${requiredEnv}:${parsed.bare}`);
        if (scoped) return scoped;
      }
      const direct = byScoped.get(rawId);
      if (direct) {
        const dEnv = asTrimmedNonEmpty(direct.environmentId ?? direct.environment_id ?? direct.env);
        if (!requiredEnv || !dEnv || dEnv === requiredEnv) return direct;
      }
      const bareHit = byBare.get(parsed.bare);
      if (bareHit) {
        const bEnv = asTrimmedNonEmpty(bareHit.environmentId ?? bareHit.environment_id ?? bareHit.env);
        if (!requiredEnv || !bEnv || bEnv === requiredEnv) return bareHit;
      }
      return null;
    };
  }
  const isMap = threadLookup instanceof Map;
  const getKey = (k) => (isMap ? threadLookup.get(k) : (Object.prototype.hasOwnProperty.call(threadLookup, k) ? threadLookup[k] : undefined));
  if (isMap || typeof threadLookup === "object") {
    return (rawId, envId = null) => {
      const parsed = parseThreadRef(rawId, envId);
      if (!parsed?.bare) return null;
      const requiredEnv = parsed.env ?? asTrimmedNonEmpty(envId);
      const candidates = [];
      if (requiredEnv) candidates.push(`${requiredEnv}:${parsed.bare}`);
      candidates.push(rawId);
      if (!requiredEnv && parsed.bare !== rawId) candidates.push(parsed.bare);
      for (const candidate of candidates) {
        const hit = getKey(candidate);
        if (!hit || typeof hit !== "object") continue;
        const hEnv = asTrimmedNonEmpty(hit.environmentId ?? hit.environment_id ?? hit.env);
        if (requiredEnv && hEnv && hEnv !== requiredEnv) continue;
        return hit;
      }
      if (requiredEnv) {
        const bareHit = getKey(parsed.bare);
        if (bareHit && typeof bareHit === "object") {
          const bEnv = asTrimmedNonEmpty(bareHit.environmentId ?? bareHit.environment_id ?? bareHit.env);
          if (!bEnv || bEnv === requiredEnv) return bareHit;
        }
      }
      return null;
    };
  }
  return () => null;
}

function resolveLookupMapValue(mapOrArray, rawId, index) {
  if (!mapOrArray) return null;
  if (Array.isArray(mapOrArray)) {
    return asTrimmedNonEmpty(mapOrArray[index]);
  }
  if (typeof mapOrArray === "object") {
    const direct = asTrimmedNonEmpty(mapOrArray[rawId]);
    if (direct) return direct;
    const parsed = parseThreadRef(rawId);
    if (parsed?.bare) {
      const bareVal = asTrimmedNonEmpty(mapOrArray[parsed.bare]);
      if (bareVal) return bareVal;
    }
  }
  return null;
}

/**
 * Resolve the full ordered thread lineage chain for an approval/question card:
 * Root -> ... -> Parent -> Requesting Thread.
 *
 * Supports:
 * - Source 1: canonical `approval.subject.lineage_links` (array of `{ id, title?, link? }`)
 * - Source 2: `approval.subject.lineage` / `host_context.lineage` / `lineage_entries`
 * - Source 3: requesting thread (`subject.thread`, `subject.thread_id`, `question.thread_key`,
 *   `host_context.threadId`) + upward parent walk via `threadLookup`.
 *
 * Normalises `agent-resource`'s leaf-first order (`[requesting, parent, ..., root]`) to
 * Root -> Parent -> Requesting Thread, deduplicates, guards against cycles, caps at 16 nodes,
 * and rejects unsafe URL schemes (allowing only `t3-thread://`, `https://`, and `http://`).
 */
export function resolveApprovalThreadLineage(question, threadLookup = null) {
  if (!question || typeof question !== "object") return [];
  const approval = question.approval && typeof question.approval === "object" ? question.approval : null;
  const subject = approval?.subject && typeof approval.subject === "object" ? approval.subject : null;
  const hostContext = question.host_context && typeof question.host_context === "object" && !Array.isArray(question.host_context)
    ? question.host_context
    : null;
  const readStore = createThreadLookupReader(threadLookup);

  const defaultEnvId =
    asTrimmedNonEmpty(subject?.environment_id ?? subject?.environmentId ?? subject?.env)
    ?? asTrimmedNonEmpty(approval?.environment_id ?? approval?.environmentId ?? approval?.env)
    ?? asTrimmedNonEmpty(question.environment_id ?? question.environmentId ?? question.env)
    ?? asTrimmedNonEmpty(hostContext?.environmentId ?? hostContext?.environment_id ?? hostContext?.env)
    ?? null;

  const rawLeafLink =
    asTrimmedNonEmpty(subject?.thread_link ?? subject?.threadLink)
    ?? asTrimmedNonEmpty(approval?.thread_link ?? approval?.threadLink)
    ?? asTrimmedNonEmpty(question.thread_link ?? question.threadLink)
    ?? asTrimmedNonEmpty(hostContext?.threadLink ?? hostContext?.thread_link)
    ?? null;
  const safeLeafLink = sanitizeApprovalThreadLink(rawLeafLink);
  const leafLinkRef = safeLeafLink ? parseThreadRef(safeLeafLink, defaultEnvId) : null;

  const leafId =
    asTrimmedNonEmpty(subject?.thread ?? subject?.thread_id ?? subject?.thread_key ?? subject?.chat_key)
    ?? asTrimmedNonEmpty(approval?.thread ?? approval?.thread_id ?? approval?.thread_key ?? approval?.chat_key)
    ?? asTrimmedNonEmpty(question.thread_key ?? question.thread_id ?? question.thread ?? question.chat_key)
    ?? asTrimmedNonEmpty(hostContext?.threadId ?? hostContext?.thread_id ?? hostContext?.chatKey ?? hostContext?.chat_key)
    ?? (leafLinkRef?.full || leafLinkRef?.bare || null);

  const leafRef = leafId ? parseThreadRef(leafId, defaultEnvId ?? leafLinkRef?.env ?? null) : leafLinkRef;
  const leafEnvId = leafRef?.env ?? defaultEnvId ?? leafLinkRef?.env ?? null;
  const leafTitle =
    asHumanLineageTitle(subject?.thread_title ?? subject?.threadTitle)
    ?? asHumanLineageTitle(approval?.thread_title ?? approval?.threadTitle)
    ?? asHumanLineageTitle(question.thread_title ?? question.threadTitle)
    ?? null;

  const lineageTitlesMap =
    subject?.lineage_titles ?? approval?.lineage_titles ?? question.lineage_titles ?? hostContext?.lineage_titles ?? null;
  const lineageLinksMap =
    subject?.lineage_links ?? approval?.lineage_links ?? question.lineage_links ?? hostContext?.lineage_links ?? null;

  // Pick raw source array: Source 1 (lineage_links array) > Source 2 (lineage_entries array > lineage array)
  // Align broker-order rule with Desktop: lineage_links is leaf-first; lineage_entries is root-first;
  // lineage is leaf-first only when every entry is a string.
  let rawEntries = null;
  let sourceIsBrokerOrder = false;
  for (const candidate of [
    subject?.lineage_links,
    approval?.lineage_links,
    question.lineage_links,
    hostContext?.lineage_links,
  ]) {
    if (Array.isArray(candidate) && candidate.length > 0) {
      rawEntries = candidate;
      sourceIsBrokerOrder = true;
      break;
    }
  }
  if (!rawEntries) {
    for (const candidate of [
      subject?.lineage_entries,
      approval?.lineage_entries,
      question.lineage_entries,
      hostContext?.lineage_entries,
    ]) {
      if (Array.isArray(candidate) && candidate.length > 0) {
        rawEntries = candidate;
        sourceIsBrokerOrder = false;
        break;
      }
    }
  }
  if (!rawEntries) {
    for (const candidate of [
      subject?.lineage,
      approval?.lineage,
      question.lineage,
      hostContext?.lineage,
    ]) {
      if (Array.isArray(candidate) && candidate.length > 0) {
        rawEntries = candidate;
        sourceIsBrokerOrder = candidate.every((item) => typeof item === "string");
        break;
      }
    }
  }

  const validateCandidateLink = (candidateLink, id, envId) => {
    const rawSafe = sanitizeApprovalThreadLink(candidateLink);
    if (!rawSafe) return null;
    const rawLinkRef = parseThreadRef(rawSafe, envId ?? defaultEnvId);
    const rawIdRef = id ? parseThreadRef(id, envId ?? defaultEnvId) : null;
    const explicitNodeEnv = rawIdRef?.env ?? asTrimmedNonEmpty(envId) ?? defaultEnvId ?? null;
    const isThreadScopedLink = Boolean(
      rawSafe.toLowerCase().startsWith("t3-thread://") || parseScopedThreadId(rawSafe),
    );
    const isLinkEnvConflict = Boolean(
      isThreadScopedLink && explicitNodeEnv && rawLinkRef?.env && rawLinkRef.env !== explicitNodeEnv,
    );
    const isLinkIdConflict = Boolean(
      isThreadScopedLink && rawIdRef?.bare && rawLinkRef?.bare && rawLinkRef.bare !== rawIdRef.bare,
    );
    return (isLinkEnvConflict || isLinkIdConflict) ? null : rawSafe;
  };

  const buildNode = ({ id, title, link, envId, index = -1 }) => {
    const rawLink = asTrimmedNonEmpty(link) ?? (index >= 0 ? resolveLookupMapValue(lineageLinksMap, id ?? "", index) : null);
    const safeLink = validateCandidateLink(rawLink, id, envId);
    const linkRef = safeLink ? parseThreadRef(safeLink, envId ?? defaultEnvId) : null;
    const rawRef = id ? parseThreadRef(id, envId ?? linkRef?.env ?? defaultEnvId) : linkRef;
    const resolvedEnv = rawRef?.env ?? linkRef?.env ?? envId ?? defaultEnvId ?? null;
    const resolvedThreadId = rawRef?.bare ?? linkRef?.bare ?? null;
    const canonicalId = asTrimmedNonEmpty(id)
      ?? (resolvedEnv && resolvedThreadId ? `${resolvedEnv}:${resolvedThreadId}` : resolvedThreadId);
    if (!canonicalId && !title && !safeLink) return null;

    const storeHit = canonicalId ? readStore(canonicalId, resolvedEnv) : null;
    const storeTitle = storeHit ? asHumanLineageTitle(storeHit.title ?? storeHit.thread_title ?? storeHit.threadTitle ?? storeHit.label) : null;
    const storeLink = storeHit
      ? validateCandidateLink(
        storeHit.link ?? storeHit.thread_link ?? storeHit.threadLink ?? storeHit.href ?? storeHit.url,
        canonicalId,
        resolvedEnv,
      )
      : null;
    const storeEnv = storeHit ? asTrimmedNonEmpty(storeHit.environmentId ?? storeHit.environment_id ?? storeHit.env) : null;

    const isLeafMatch = Boolean(leafId && canonicalId && lineageRefsMatch(canonicalId, resolvedEnv, leafId, leafEnvId));
    const mappedTitle = index >= 0 ? asHumanLineageTitle(resolveLookupMapValue(lineageTitlesMap, canonicalId ?? "", index)) : null;

    const effectiveTitle =
      asHumanLineageTitle(title)
      ?? mappedTitle
      ?? storeTitle
      ?? (isLeafMatch ? leafTitle : null)
      ?? formatLineageFallbackLabel(canonicalId ?? resolvedThreadId ?? "Thread");

    const checkedLeafLink = isLeafMatch ? validateCandidateLink(safeLeafLink, canonicalId, resolvedEnv) : null;
    const effectiveLink = safeLink ?? storeLink ?? checkedLeafLink ?? null;
    const effectiveEnv = resolvedEnv ?? storeEnv ?? (isLeafMatch ? leafEnvId : null);

    return {
      id: canonicalId ?? effectiveTitle,
      title: effectiveTitle,
      link: effectiveLink,
      environmentId: effectiveEnv,
      threadId: resolvedThreadId,
      isCurrent: isLeafMatch,
      _hasRealTitle: Boolean(asHumanLineageTitle(title) ?? mappedTitle ?? storeTitle ?? (isLeafMatch ? leafTitle : null)),
    };
  };

  let nodes = [];
  if (rawEntries) {
    rawEntries.forEach((entry, idx) => {
      let id = null;
      let title = null;
      let link = null;
      let envId = null;
      if (typeof entry === "string") {
        id = asTrimmedNonEmpty(entry);
      } else if (entry && typeof entry === "object") {
        id = asTrimmedNonEmpty(entry.id ?? entry.thread_id ?? entry.threadId ?? entry.thread_key ?? entry.threadKey ?? entry.chat_key ?? entry.chatKey ?? entry.thread);
        title = asTrimmedNonEmpty(entry.title ?? entry.thread_title ?? entry.threadTitle ?? entry.label);
        link = asTrimmedNonEmpty(entry.link ?? entry.thread_link ?? entry.threadLink ?? entry.href ?? entry.url);
        envId = asTrimmedNonEmpty(entry.environment_id ?? entry.environmentId ?? entry.env);
      }
      const node = buildNode({ id, title, link, envId, index: idx });
      if (node) nodes.push(node);
    });

    // Normalise to Root -> Parent -> Requesting Thread
    if (nodes.length > 1) {
      const firstIsLeaf = Boolean(leafId && lineageRefsMatch(nodes[0].id, nodes[0].environmentId, leafId, leafEnvId));
      const lastIsLeaf = Boolean(leafId && lineageRefsMatch(nodes[nodes.length - 1].id, nodes[nodes.length - 1].environmentId, leafId, leafEnvId));
      if (firstIsLeaf && !lastIsLeaf) {
        nodes.reverse();
      } else if (lastIsLeaf) {
        // Already Root -> ... -> Requesting Thread
      } else if (sourceIsBrokerOrder) {
        // agent-resource emits leaf-first ([requesting, parent, ..., root])
        nodes.reverse();
      }
    }
  }

  // Source 3: seed from requesting thread if no lineage array was provided
  if (nodes.length === 0 && (leafId || leafTitle || safeLeafLink)) {
    const leafNode = buildNode({
      id: leafId,
      title: leafTitle,
      link: safeLeafLink,
      envId: leafEnvId,
    });
    if (leafNode) nodes.push(leafNode);
  }

  // Deduplicate existing nodes while keeping order and preferring richer metadata
  const dedupeNodes = (list) => {
    const out = [];
    const idxByKey = new Map();
    for (const node of list) {
      const ref = parseThreadRef(node.id, node.environmentId);
      const key = ref?.bare
        ? (node.environmentId ? `${node.environmentId}:${ref.bare}` : ref.bare)
        : `title:${node.title}`;
      const existingIdx = idxByKey.get(key);
      if (existingIdx !== undefined) {
        const prev = out[existingIdx];
        const merged = {
          ...prev,
          title: (!prev._hasRealTitle && node._hasRealTitle) ? node.title : prev.title,
          link: prev.link ?? node.link,
          environmentId: prev.environmentId ?? node.environmentId,
          threadId: prev.threadId ?? node.threadId,
          isCurrent: prev.isCurrent || node.isCurrent,
          _hasRealTitle: prev._hasRealTitle || node._hasRealTitle,
        };
        out[existingIdx] = merged;
        continue;
      }
      idxByKey.set(key, out.length);
      out.push(node);
    }
    return out;
  };

  nodes = dedupeNodes(nodes);

  // Walk parent threads upward from the current root candidate via threadLookup (cycle-safe, max 16 hops)
  if (nodes.length > 0 && threadLookup) {
    const seen = new Set();
    for (const n of nodes) {
      const r = parseThreadRef(n.id, n.environmentId);
      if (r?.bare) {
        seen.add(n.environmentId ? `${n.environmentId}:${r.bare}` : r.bare);
        seen.add(r.bare);
      }
    }
    const ancestors = [];
    let cursor = nodes[0];
    for (let depth = 0; depth < MAX_APPROVAL_LINEAGE_DEPTH && nodes.length + ancestors.length < MAX_APPROVAL_LINEAGE_DEPTH; depth += 1) {
      const storeHit = cursor?.id ? readStore(cursor.id, cursor.environmentId) : null;
      if (!storeHit) break;
      const parentRefs = extractParentRefsFromThreadEntry(storeHit, cursor.environmentId);
      const nextParent = parentRefs.find((p) => {
        const scopedKey = p.envId ? `${p.envId}:${p.bare}` : p.bare;
        return !seen.has(scopedKey) && !seen.has(p.bare);
      });
      if (!nextParent) break;
      seen.add(nextParent.envId ? `${nextParent.envId}:${nextParent.bare}` : nextParent.bare);
      seen.add(nextParent.bare);
      const parentNode = buildNode({
        id: nextParent.id,
        title: null,
        link: null,
        envId: nextParent.envId,
      });
      if (!parentNode) break;
      ancestors.unshift(parentNode);
      cursor = parentNode;
    }
    if (ancestors.length > 0) {
      nodes = [...ancestors, ...nodes];
    }
  }

  // Ensure requesting thread node is appended at the end if known and absent from payload ancestors
  if (leafId && nodes.length > 0) {
    const hasLeaf = nodes.some((n) => lineageRefsMatch(n.id, n.environmentId, leafId, leafEnvId));
    if (!hasLeaf) {
      const leafNode = buildNode({
        id: leafId,
        title: leafTitle,
        link: safeLeafLink,
        envId: leafEnvId,
      });
      if (leafNode) nodes.push({ ...leafNode, isCurrent: true });
    }
  }

  nodes = dedupeNodes(nodes);
  if (nodes.length > MAX_APPROVAL_LINEAGE_DEPTH) {
    nodes = nodes.slice(nodes.length - MAX_APPROVAL_LINEAGE_DEPTH);
  }

  const anyMarkedCurrent = nodes.some((n) => n.isCurrent);
  return nodes.map((node, idx) => ({
    id: node.id,
    title: node.title,
    link: node.link,
    environmentId: node.environmentId,
    threadId: node.threadId,
    isCurrent: anyMarkedCurrent ? Boolean(node.isCurrent) : idx === nodes.length - 1,
  }));
}

/**
 * Extract a thread identifier from a `thread_link` (`t3-thread://v2/...` or `https://.../{env}/{tid}`).
 */
export function extractThreadIdFromLink(threadLink) {
  if (typeof threadLink !== "string") return null;
  const trimmed = threadLink.trim();
  if (!trimmed) return null;
  const scoped = parseScopedThreadId(trimmed);
  if (scoped?.threadId) {
    return scoped.envId ? `${scoped.envId}:${scoped.threadId}` : scoped.threadId;
  }
  try {
    const parsed = new URL(trimmed);
    const segments = parsed.pathname.split("/").filter(Boolean).map(decodeLinkThreadSegment).filter(Boolean);
    if (segments.length > 0) {
      return segments[segments.length - 1];
    }
  } catch {
    // Fallback for bare strings
  }
  return null;
}

export function parseScopedThreadId(raw) {
  if (typeof raw !== "string") return null;
  const rawTrimmed = raw.trim();
  if (!rawTrimmed) return null;
  const trimmed = /^<(?:t3-thread|https?):\/\/.*>$/i.test(rawTrimmed)
    ? rawTrimmed.slice(1, -1).trim()
    : rawTrimmed;
  if (!trimmed) return null;

  if (/^t3-thread:/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const segments = parsed.pathname.split("/").filter(Boolean).map(decodeLinkThreadSegment).filter(Boolean);
      const hostPart = parsed.hostname ? decodeLinkThreadSegment(parsed.hostname) : "";
      const parts = [hostPart, ...segments].filter(Boolean);
      const startIdx = parts[0] === "v2" ? 1 : 0;
      const rest = parts.slice(startIdx);
      if (rest.length >= 2) {
        const envId = rest[0].trim() || null;
        const threadId = rest.slice(1).join("/").trim();
        return threadId ? { envId, threadId } : null;
      }
      if (rest.length === 1) {
        const only = rest[0].trim();
        return only ? { envId: null, threadId: only } : null;
      }
    } catch {
      return null;
    }
    return null;
  }

  if (trimmed.startsWith("/")) {
    return parseRelativeThreadPath(trimmed);
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const segments = parsed.pathname.split("/").filter(Boolean).map(decodeLinkThreadSegment).filter(Boolean);
      const hostEnv = extractEnvFromHttpsHostname(parsed.hostname);

      const threadsIdx = segments.findIndex((seg) => seg === "threads" || seg === "thread" || seg === "t");
      if (threadsIdx >= 0 && threadsIdx + 1 < segments.length) {
        let afterThreadsIdx = threadsIdx + 1;
        if (
          afterThreadsIdx + 2 < segments.length
          && segments[afterThreadsIdx].toLowerCase() === "v2"
        ) {
          afterThreadsIdx += 1;
        }
        if (afterThreadsIdx + 1 < segments.length) {
          const envSeg = segments[afterThreadsIdx].trim();
          const tidSeg = segments[afterThreadsIdx + 1].trim();
          if (envSeg && tidSeg && !RESERVED_HTTPS_ENV_SEGMENTS.has(envSeg.toLowerCase())) {
            return { envId: envSeg, threadId: tidSeg };
          }
        }
        const tid = segments[threadsIdx + 1].trim();
        const maybeEnv = threadsIdx > 0 ? segments[threadsIdx - 1].trim() : "";
        const pathEnv = (maybeEnv && !RESERVED_HTTPS_ENV_SEGMENTS.has(maybeEnv.toLowerCase())) ? maybeEnv : null;
        const envId = pathEnv ?? hostEnv;
        return tid ? { envId, threadId: tid } : null;
      }

      // Supported HTTPS paths without a literal `/threads/` segment:
      // - https://t3.dynacom.dev/t3/<envId>/<threadId>
      // - https://t3.dynacom.dev/v2/<envId>/<threadId>
      // - https://t3.dynacom.dev/<envId>/<threadId>
      // - https://t3.<envId>.dynacom.dev/<threadId> (or /v2/<threadId>, /t3/<threadId>)
      let startIdx = 0;
      while (
        startIdx < segments.length
        && (segments[startIdx] === "t3" || segments[startIdx] === "v2" || segments[startIdx] === "app")
      ) {
        startIdx += 1;
      }
      const rest = segments.slice(startIdx);
      if (rest.length >= 2) {
        const first = rest[0].trim();
        if (first && !RESERVED_HTTPS_ENV_SEGMENTS.has(first.toLowerCase()) && !OPAQUE_THREAD_ID_PREFIX_RE.test(first)) {
          const threadId = rest.slice(1).join("/").trim();
          return threadId ? { envId: first, threadId } : null;
        }
      } else if (rest.length === 1 && (hostEnv || startIdx > 0)) {
        const only = rest[0].trim();
        if (only && !RESERVED_HTTPS_ENV_SEGMENTS.has(only.toLowerCase())) {
          return { envId: hostEnv, threadId: only };
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  if (OPAQUE_THREAD_ID_PREFIX_RE.test(trimmed)) {
    return { envId: null, threadId: trimmed };
  }

  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0 && colonIdx < trimmed.length - 1) {
    const envId = trimmed.slice(0, colonIdx).trim();
    const threadId = trimmed.slice(colonIdx + 1).trim();
    // Custom multi-colon logical thread_keys (e.g. "project:signoff:consolidated-20270101")
    // are not envId:threadId pairs unless the threadId part starts with a known T3 prefix.
    if (envId && threadId && (!threadId.includes(":") || SCOPED_MULTI_COLON_THREAD_PREFIX_RE.test(threadId))) {
      return { envId, threadId };
    }
  }

  return { envId: null, threadId: trimmed };
}

/**
 * Collect all canonical thread identifiers for the active thread context so
 * `env:tid` and bare `tid` match cleanly.
 */
export function collectThreadIdentifiers({ threadId = null, chatKey = null, environmentId = null } = {}) {
  const ids = new Set();
  const cleanThread = typeof threadId === "string" ? threadId.trim() : "";
  const cleanChat = typeof chatKey === "string" ? chatKey.trim() : "";
  const cleanEnv = typeof environmentId === "string" ? environmentId.trim() : "";

  expandThreadCandidate(cleanThread, ids);
  expandThreadCandidate(cleanChat, ids);
  if (cleanEnv && cleanThread) {
    const decodedThread = safeDecodeThreadId(cleanThread);
    ids.add(`${cleanEnv}:${cleanThread}`);
    if (decodedThread && decodedThread !== cleanThread) {
      ids.add(`${cleanEnv}:${decodedThread}`);
    }
  }
  return ids;
}

/**
 * Extract all explicit environment identifiers declared on a question/approval record
 * and its parsed thread references.
 */
export function extractQuestionDeclaredEnvs(q, candRefs = null) {
  const envs = new Set();
  const add = (val) => {
    if (typeof val === "string" && val.trim()) envs.add(val.trim());
  };
  const addFromObj = (obj) => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;
    add(obj.environment_id);
    add(obj.environmentId);
    add(obj.env_id);
    add(obj.envId);
  };
  const addEnvFromThreadValue = (val) => {
    if (typeof val !== "string" || !val.trim()) return;
    const parsed = parseScopedThreadId(val);
    if (parsed?.envId) envs.add(parsed.envId);
  };
  const addFromLineageItem = (item) => {
    if (typeof item === "string") {
      addEnvFromThreadValue(item);
      return;
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) return;
    addFromObj(item);
    addEnvFromThreadValue(item.thread_key);
    addEnvFromThreadValue(item.threadKey);
    addEnvFromThreadValue(item.thread_id);
    addEnvFromThreadValue(item.threadId);
    addEnvFromThreadValue(item.chat_key);
    addEnvFromThreadValue(item.chatKey);
    addEnvFromThreadValue(item.thread);
    addEnvFromThreadValue(item.thread_link);
    addEnvFromThreadValue(item.threadLink);
    addEnvFromThreadValue(item.parent_thread_key);
    addEnvFromThreadValue(item.parentThreadKey);
    addEnvFromThreadValue(item.parent_chat_key);
    addEnvFromThreadValue(item.parentChatKey);
    addEnvFromThreadValue(item.parent_thread_id);
    addEnvFromThreadValue(item.parentThreadId);
  };
  const addFromLineage = (lineage) => {
    if (Array.isArray(lineage)) {
      for (const item of lineage) addFromLineageItem(item);
    } else if (lineage && typeof lineage === "object") {
      addFromLineageItem(lineage);
      if (Array.isArray(lineage.ancestors)) {
        for (const item of lineage.ancestors) addFromLineageItem(item);
      }
    }
  };
  addFromObj(q);
  addFromObj(q?.host_context);
  addFromLineage(q?.host_context?.lineage);
  addFromObj(q?.approval);
  addFromObj(q?.approval?.subject);
  addFromLineage(q?.approval?.subject?.lineage);
  addFromObj(q?.subject);
  addFromLineage(q?.subject?.lineage);
  const refs = Array.isArray(candRefs)
    ? candRefs
    : collectParsedThreadRefs(extractQuestionThreadCandidates(q));
  for (const ref of refs) {
    if (ref?.env) envs.add(ref.env);
  }
  return envs;
}

export function hasConflictingQuestionEnvs(q, candRefs = null) {
  if (!q || typeof q !== "object") return false;
  return extractQuestionDeclaredEnvs(q, candRefs).size > 1;
}

// Compact list rows may omit detail fields. Validate supplied values before
// scoping so that a broken row cannot disappear as if it had been answered.
const QUESTION_STATUSES = new Set(["open", "answered", "cancelled_by_agent", "dismissed_by_user", "expired"]);
const nonBlank = (value) => typeof value === "string" && value.trim().length > 0;
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const optionalText = (value) => value == null || typeof value === "string";
const optionalBoolean = (value) => value === undefined || typeof value === "boolean";
const optionalList = (value, valid) => value === undefined || (Array.isArray(value) && value.every(valid));

// Check the envelope before unwrapping it, even when the HTTP status is 200.
export function isFailedQuestionEnvelope(value) {
  return value != null && typeof value === "object"
    && (value.partial === true || value.truncated === true || "error" in value
      || (Array.isArray(value.errors) && value.errors.length > 0));
}

function expiryMs(value) {
  return typeof value === "string" ? Date.parse(value) : value;
}

function validExpiryFields(value) {
  return [value.expires_at, value.expiresAt, value.expiry]
    .every((field) => field == null || Number.isFinite(expiryMs(field)));
}

export function isQuestionExpired(question, now = Date.now()) {
  const approval = question.approval;
  const expiry = approval?.expires_at ?? approval?.expiresAt ?? approval?.expiry
    ?? question.expires_at ?? question.expiresAt ?? question.expiry;
  return expiry != null && expiryMs(expiry) <= now;
}

function validQuestionOption(option) {
  return isRecord(option) && nonBlank(option.id) && nonBlank(option.label)
    && optionalText(option.description) && optionalText(option.warning)
    && optionalBoolean(option.recommended);
}

function validQuestionPrompt(prompt) {
  if (!isRecord(prompt)) return false;
  const review = prompt.markdown_review;
  return nonBlank(prompt.id)
    && (prompt.prompt === undefined || nonBlank(prompt.prompt))
    && optionalText(prompt.header)
    && optionalBoolean(prompt.multi_select) && optionalBoolean(prompt.allow_free_text)
    && (review == null || (isRecord(review) && nonBlank(review.content)
      && optionalBoolean(review.allow_edit) && optionalBoolean(review.allow_comments)))
    && optionalList(prompt.options, validQuestionOption);
}

const positiveSafeInt = (value) => Number.isSafeInteger(value) && value > 0;
const validMinutes = (value) => positiveSafeInt(value) && Number.isSafeInteger(value * 60);

function validLegacyDurationItem(item) {
  if (positiveSafeInt(item)) return true;
  if (!isRecord(item)) return false;
  const seconds = [item.secs, item.seconds, item.value];
  return (seconds.some(positiveSafeInt) || validMinutes(item.minutes))
    && seconds.every((value) => value === undefined || positiveSafeInt(value))
    && (item.minutes === undefined || validMinutes(item.minutes));
}

function validResourceRequest(requested, min, max) {
  // Resource sliders can start at zero. Older questions can omit the bounds.
  return positiveSafeInt(requested)
    && (min === undefined || (Number.isSafeInteger(min) && min >= 0 && min <= requested))
    && (max === undefined || (Number.isSafeInteger(max) && requested <= max));
}

const READY_FOR_TEST_KINDS = new Set([
  "ready_for_test",
  "ready-for-test",
  "sign_off",
  "sign-off",
  "signoff",
  "test_sign_off",
  "rft",
]);

/**
 * Return true when a Momento question represents a Ready-for-Test / sign-off review item.
 * Keeps RFT distinct from generic questions and security/resource approvals.
 */
export function isReadyForTestQuestion(question) {
  if (!question || typeof question !== "object") return false;
  const check = (val) => typeof val === "string" && READY_FOR_TEST_KINDS.has(val.trim().toLowerCase());
  return (
    check(question.kind)
    || check(question.type)
    || check(question.question_kind)
    || check(question.category)
    || check(question.host_context?.kind)
    || check(question.host_context?.type)
    || check(question.metadata?.kind)
    || check(question.metadata?.type)
    || question.ready_for_test === true
    || question.host_context?.ready_for_test === true
  );
}

/**
 * Return the real prompts array for a Ready-for-Test or regular Momento question.
 * Momento's schema uses `question.prompts` directly (no synthetic `items`/`test_items` fallback).
 */
export function groupReadyForTestPrompts(question) {
  return Array.isArray(question?.prompts) ? question.prompts.filter(Boolean) : [];
}

function validApprovalControl(control) {
  if (control?.type === "duration_select") return resolveDurationControlSpec(control) !== null;
  if (control?.type === "memory_slider") return resolveMemoryControlSpec(control) !== null;
  if (control?.type === "cpu_slider") return resolveCpuControlSpec(control) !== null;
  if (control?.type === "grant_scope_select") return resolveGrantScopeControlSpec(control) !== null;
  if (control?.type === "secret_intake") return normalizeSecretIntakeControl(control) !== null;
  return false;
}

function validDurationFields(control) {
  return isRecord(control) && optionalText(control.id) && optionalText(control.label)
    && optionalBoolean(control.allow_custom)
    && optionalList(control.options_secs, positiveSafeInt)
    && [control.requested_secs, control.default_secs, control.min_secs, control.max_secs]
      .every((value) => value == null || positiveSafeInt(value))
    && [control.requested_minutes, control.default_minutes, control.duration_minutes,
      control.min_minutes, control.max_minutes].every((value) => value === undefined || validMinutes(value))
    && optionalList(control.options, validLegacyDurationItem)
    && optionalList(control.presets, validLegacyDurationItem);
}

function validQuestionApproval(approval) {
  return isRecord(approval)
    && [approval.action, approval.title, approval.summary].every(optionalText)
    && validExpiryFields(approval)
    && (approval.requested == null || isRecord(approval.requested))
    && optionalList(approval.controls, validApprovalControl);
}

function validQuestionRow(row) {
  return isRecord(row) && !isFailedQuestionEnvelope(row) && nonBlank(row.id)
    && (row.status === undefined || QUESTION_STATUSES.has(row.status))
    && (row.title === undefined || nonBlank(row.title))
    && [row.project, row.issue_id, row.thread_key, row.thread_link, row.environment_id,
      row.created_at, row.updated_at, row.context, row.severity, row.kind].every(optionalText)
    && validExpiryFields(row)
    && optionalList(row.prompts, validQuestionPrompt)
    && (row.host_context == null || (isRecord(row.host_context)
      && optionalText(row.host_context.chat_key) && optionalText(row.host_context.kind)))
    && (row.approval == null || validQuestionApproval(row.approval));
}

export function isQuestionDetail(row, id) {
  return validQuestionRow(row) && row.id === id && (row.status === undefined || row.status === "open")
    && (row.approval != null || Boolean(row.prompts?.length));
}

function validateQuestionRows(items) {
  if (!Array.isArray(items) || isFailedQuestionEnvelope(items)
    || isFailedQuestionEnvelope(items.__fetchMeta) || !items.every(validQuestionRow)) {
    throw new InvalidQuestionPageError();
  }
}

/**
 * Fail-closed question scoping matching Momento's `filterQuestionsByScope`.
 * - `inbox` / `all`: returns all questions.
 * - `project`: requires non-empty `projectKey`; returns `[]` if unresolved; strictly matches `q.project`.
 *   (`project: null` Inbox questions NEVER leak into a project scope.)
 * - `thread`: requires non-empty thread identifier; returns `[]` if unresolved; strictly matches thread identifiers.
 */
export function filterQuestionsByScope(questions, {
  scope = "thread",
  requireValidRows = false,
  projectKey = null,
  projectAliases = [],
  routedProjects = [],
  routedTargets = [],
  threadId = null,
  chatKey = null,
  environmentId = null,
  subtaskThreadKeys = [],
  issueIds = undefined,
} = {}) {
  if (requireValidRows) validateQuestionRows(questions);
  if (!Array.isArray(questions) || questions.length === 0) return [];
  const normScope = typeof scope === "string" ? scope.trim().toLowerCase() : "thread";
  if (normScope === "inbox" || normScope === "all") {
    return questions.filter((q) => {
      if (!q || typeof q !== "object") return false;
      return !hasConflictingQuestionEnvs(q);
    });
  }
  const collectProjectKeys = (values) => {
    const out = new Set();
    const iter = Array.isArray(values) || values instanceof Set ? values : [values];
    for (const val of iter) {
      if (typeof val !== "string") continue;
      const clean = val.trim().toLowerCase();
      if (clean) out.add(clean);
    }
    return out;
  };
  const extractOrg = (slug) => {
    const idx = slug.indexOf("/");
    return idx > 0 ? slug.slice(0, idx) : null;
  };
  const extractTail = (slug) => {
    const idx = slug.lastIndexOf("/");
    return idx >= 0 ? slug.slice(idx + 1) : slug;
  };
  const projectMatchesSet = (qProj, targetSet) => {
    if (!qProj || targetSet.size === 0) return false;
    if (targetSet.has(qProj)) return true;
    const qOrg = extractOrg(qProj);
    const qTail = extractTail(qProj);
    const targetOrgs = new Set();
    for (const target of targetSet) {
      const tOrg = extractOrg(target);
      if (tOrg) targetOrgs.add(tOrg);
    }
    // When the current project has an explicit org/owner, NEVER match a bare
    // repo-name alias against a question whose project specifies a different org.
    if (qOrg && targetOrgs.size > 0 && !targetOrgs.has(qOrg)) {
      return false;
    }
    for (const target of targetSet) {
      const targetOrg = extractOrg(target);
      if (qOrg && targetOrg) continue;
      // Bare aliases may only match when the question has no org prefix OR shares
      // an explicit org/owner with targetSet (exact owner/repo aliases already matched above).
      if (qOrg && !targetOrg && targetOrgs.size === 0) continue;
      const targetTail = extractTail(target);
      if (qTail && targetTail && qTail === targetTail) return true;
    }
    return false;
  };
  const routedProjectSet = collectProjectKeys(routedProjects);
  const normalizedRoutedTargets = [];
  if (Array.isArray(routedTargets) || routedTargets instanceof Set) {
    for (const rt of routedTargets) {
      if (!rt || typeof rt !== "object") continue;
      const rtProj = typeof rt.project === "string" && rt.project.trim() ? rt.project.trim().toLowerCase() : null;
      const rtRefs = collectParsedThreadRefs([rt.chatKey, rt.threadId], rt.environmentId ?? null);
      const rtEnv = (typeof rt.environmentId === "string" && rt.environmentId.trim() ? rt.environmentId.trim() : null)
        ?? rtRefs.find((r) => r.env)?.env
        ?? null;
      if (!rtProj && rtRefs.length === 0) continue;
      normalizedRoutedTargets.push({
        projectSet: rtProj ? new Set([rtProj]) : null,
        refs: rtRefs,
        env: rtEnv,
      });
    }
  }
  if (normScope === "project") {
    const targetProjects = collectProjectKeys([projectKey, ...(Array.isArray(projectAliases) || projectAliases instanceof Set ? [...projectAliases] : []), ...routedProjectSet]);
    const directRefs = collectParsedThreadRefs([threadId, chatKey], environmentId);
    const directEnv = (typeof environmentId === "string" && environmentId.trim() ? environmentId.trim() : null)
      ?? directRefs.find((r) => r.env)?.env
      ?? null;
    const descendantRefs = collectParsedThreadRefs(subtaskThreadKeys, environmentId);
    if (
      targetProjects.size === 0
      && directRefs.length === 0
      && descendantRefs.length === 0
      && normalizedRoutedTargets.length === 0
    ) {
      return [];
    }
    const hasThreadContext = directRefs.length > 0 || descendantRefs.length > 0;
    return questions.filter((q) => {
      if (!q || typeof q !== "object") return false;
      const candRefs = collectParsedThreadRefs(extractQuestionThreadCandidates(q));
      const qEnvs = extractQuestionDeclaredEnvs(q, candRefs);
      if (qEnvs.size > 1) return false;
      const qProj = typeof q.project === "string" ? q.project.trim().toLowerCase() : "";
      const hasEnvConflict = Boolean(
        directEnv && qEnvs.size > 0 && ![...qEnvs].every((e) => e === directEnv),
      );
      if (normalizedRoutedTargets.length > 0) {
        for (const rt of normalizedRoutedTargets) {
          if (rt.projectSet && !projectMatchesSet(qProj, rt.projectSet)) continue;
          const rtEnvConflict = Boolean(
            rt.env && qEnvs.size > 0 && ![...qEnvs].every((e) => e === rt.env),
          );
          if (rt.refs.length > 0) {
            if (!rtEnvConflict && (rt.env || !hasEnvConflict) && anyThreadRefsMatch(rt.refs, candRefs)) return true;
          } else if (candRefs.length === 0 && !rtEnvConflict && !hasEnvConflict) {
            return true;
          }
        }
      }
      if (hasEnvConflict) return false;
      if (projectMatchesSet(qProj, targetProjects)) {
        return true;
      }
      if (hasThreadContext && (anyThreadRefsMatch(directRefs, candRefs) || anyThreadRefsMatch(descendantRefs, candRefs))) {
        return true;
      }
      return false;
    });
  }
  // Thread scope (fail closed, environment-isolated)
  const directRefs = collectParsedThreadRefs([threadId, chatKey], environmentId);
  const directEnv = (typeof environmentId === "string" && environmentId.trim() ? environmentId.trim() : null)
    ?? directRefs.find((r) => r.env)?.env
    ?? null;
  const descendantRefs = [];
  if (Array.isArray(subtaskThreadKeys) || subtaskThreadKeys instanceof Set) {
    const rawDescRefs = collectParsedThreadRefs(subtaskThreadKeys, environmentId);
    for (const ref of rawDescRefs) {
      if (!directRefs.some((d) => d.env === ref.env && d.bare === ref.bare)) {
        descendantRefs.push(ref);
      }
    }
  }
  const allowedIssues = new Set();
  if (Array.isArray(issueIds) || issueIds instanceof Set) {
    for (const id of issueIds) {
      if (typeof id === "string" && id.trim()) allowedIssues.add(id.trim());
    }
  }
  if (
    directRefs.length === 0
    && descendantRefs.length === 0
    && allowedIssues.size === 0
    && routedProjectSet.size === 0
    && normalizedRoutedTargets.length === 0
  ) {
    return [];
  }
  return questions.filter((q) => {
    if (!q || typeof q !== "object") return false;
    const candRefs = collectParsedThreadRefs(extractQuestionThreadCandidates(q));
    const qEnvs = extractQuestionDeclaredEnvs(q, candRefs);
    if (qEnvs.size > 1) return false;
    const hasConflictingEnv = Boolean(
      directEnv && qEnvs.size > 0 && ![...qEnvs].every((e) => e === directEnv),
    );
    if (!hasConflictingEnv && anyThreadRefsMatch(directRefs, candRefs)) return true;
    const qIssueId = typeof q.issue_id === "string" ? q.issue_id.trim() : "";
    if (!hasConflictingEnv && qIssueId && allowedIssues.has(qIssueId)) {
      return true;
    }
    if (!hasConflictingEnv && anyThreadRefsMatch(descendantRefs, candRefs)) {
      return true;
    }
    const qProj = typeof q.project === "string" ? q.project.trim().toLowerCase() : "";
    const isUnattachedToThread = candRefs.length === 0 && !hasConflictingEnv;
    if (normalizedRoutedTargets.length > 0) {
      for (const rt of normalizedRoutedTargets) {
        if (rt.projectSet && !projectMatchesSet(qProj, rt.projectSet)) continue;
        const rtEnvConflict = Boolean(
          qEnvs.size > 1 || (rt.env && qEnvs.size > 0 && ![...qEnvs].every((e) => e === rt.env)),
        );
        if (rt.refs.length > 0) {
          if (!rtEnvConflict && (rt.env || !hasConflictingEnv) && anyThreadRefsMatch(rt.refs, candRefs)) return true;
        } else if (candRefs.length === 0 && !rtEnvConflict && !hasConflictingEnv) {
          return true;
        }
      }
    }
    if (routedProjectSet.size > 0 && projectMatchesSet(qProj, routedProjectSet)) {
      // Only include questions from routedProjects that are project-level / unattached
      // (no conflicting thread_id / environment_id). Direct & lineage matches were already handled above.
      if (isUnattachedToThread) {
        return true;
      }
    }
    return false;
  });
}

/**
 * Fail-closed issue scoping for Active (`own`) and Waiting (`waiting`) task tabs.
 */
export function filterIssuesByScope(issues, {
  scope = "thread",
  projectKey = null,
  threadId = null,
  chatKey = null,
  environmentId = null,
  subtaskThreadKeys = [],
} = {}) {
  if (!Array.isArray(issues) || issues.length === 0) return [];
  const normScope = typeof scope === "string" ? scope.trim().toLowerCase() : "thread";
  if (normScope === "inbox" || normScope === "all") {
    return [...issues];
  }
  if (normScope === "project") {
    const targetProject = typeof projectKey === "string" ? projectKey.trim().toLowerCase() : "";
    if (!targetProject) return [];
    return issues.filter((issue) => {
      const rawProj = issue?.project_key ?? issue?.project ?? issue?.project_slug ?? "";
      const normProj = typeof rawProj === "string" ? rawProj.trim().toLowerCase() : "";
      return Boolean(normProj) && normProj === targetProject;
    });
  }
  // Thread scope (fail closed, environment-isolated)
  const chainRefs = collectParsedThreadRefs([
    threadId,
    chatKey,
    ...(Array.isArray(subtaskThreadKeys) || subtaskThreadKeys instanceof Set ? [...subtaskThreadKeys] : []),
  ], environmentId);
  const targetProject = typeof projectKey === "string" ? projectKey.trim().toLowerCase() : "";
  if (chainRefs.length === 0) return [];
  return issues.filter((issue) => {
    if (!issue || typeof issue !== "object") return false;
    const rawFields = [
      issue.thread_key,
      issue.thread_id,
      issue.t3_thread_id,
      issue.chat_key,
      issue.thread_link,
      issue.lease_thread_link,
      issue.leaseThreadLink,
      issue.agentSessionId,
      issue.agent_session_id,
      issue.host_context?.chat_key,
      issue.host_context?.thread_key,
      issue.host_context?.thread_id,
      issue.host_context?.parent_thread_id,
      issue.host_context?.parentThreadId,
    ];
    if (Array.isArray(issue.host_context?.lineage)) {
      for (const item of issue.host_context.lineage) {
        if (typeof item === "string" && item.trim()) rawFields.push(item);
      }
    }
    const candRefs = collectParsedThreadRefs(rawFields);
    if (candRefs.length > 0) {
      return anyThreadRefsMatch(chainRefs, candRefs);
    }
    if (targetProject) {
      const rawProj = issue.project_key ?? issue.project ?? issue.project_slug ?? "";
      const normProj = typeof rawProj === "string" ? rawProj.trim().toLowerCase() : "";
      return Boolean(normProj) && normProj === targetProject;
    }
    return false;
  });
}

/**
 * Partition issues into `{ active, waiting }` buckets.
 */
export function partitionScopedIssues(issues) {
  const active = [];
  const waiting = [];
  if (!Array.isArray(issues)) return { active, waiting };
  for (const issue of issues) {
    if (!issue || typeof issue !== "object") continue;
    const status = typeof issue.status === "string" ? issue.status.trim().toLowerCase() : "";
    if (ACTIVE_ISSUE_STATUSES.has(status)) {
      active.push(issue);
    } else if (WAITING_ISSUE_STATUSES.has(status)) {
      waiting.push(issue);
    }
  }
  return { active, waiting };
}

/** Encode a Momento project key as a single path segment (matching Momento's `projectSegment`). */
export function projectSegment(key) {
  const str = String(key ?? "");
  return str === "." || str === ".." ? `~${str}` : encodeURIComponent(str);
}

/** Encode a Momento `owner/repo` project path with a literal slash (matching Momento's `attachmentProjectPath`). */
export function attachmentProjectPath(project) {
  const str = String(project ?? "");
  const slash = str.indexOf("/");
  if (slash === -1) return encodeURIComponent(str);
  return `${encodeURIComponent(str.slice(0, slash))}/${encodeURIComponent(str.slice(slash + 1))}`;
}

export function isGenericAgentSessionLabel(value) {
  if (typeof value !== "string") return false;
  return GENERIC_AGENT_SESSION_RE.test(value.trim());
}

export function isOpaqueThreadId(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (
    OPAQUE_MCP_OR_THREAD_RE.test(trimmed)
    || UUID_RE.test(trimmed)
    || OPAQUE_HEX_RE.test(trimmed)
    || OPAQUE_PREFIXED_ID_RE.test(trimmed)
    || OPAQUE_DASH_HEX_RE.test(trimmed)
  ) {
    return true;
  }
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0 && colonIdx < trimmed.length - 1) {
    const afterColon = trimmed.slice(colonIdx + 1).trim();
    if (
      OPAQUE_MCP_OR_THREAD_RE.test(afterColon)
      || UUID_RE.test(afterColon)
      || OPAQUE_HEX_RE.test(afterColon)
      || OPAQUE_PREFIXED_ID_RE.test(afterColon)
    ) {
      return true;
    }
  }
  return false;
}

export function sanitizeAgentLabel(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || isGenericAgentSessionLabel(trimmed) || isOpaqueThreadId(trimmed)) return null;
  return trimmed;
}

export function resolveAgentDisplayLabel(...candidates) {
  for (const candidate of candidates) {
    const clean = sanitizeAgentLabel(candidate);
    if (clean) return clean;
  }
  return null;
}

export function formatProjectShortName(projectKey) {
  if (typeof projectKey !== "string") return null;
  const trimmed = projectKey.trim();
  if (!trimmed) return null;
  const slash = trimmed.lastIndexOf("/");
  if (slash >= 0 && slash < trimmed.length - 1) {
    return trimmed.slice(slash + 1);
  }
  return trimmed;
}

function hasControlOrBackslash(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x5c) return true;
  }
  return false;
}

function matchesAllowedOrigin(candidateOrigin, allowedOrigin) {
  if (!candidateOrigin || !allowedOrigin) return false;
  if (typeof allowedOrigin === "string") {
    return candidateOrigin === allowedOrigin;
  }
  if (Array.isArray(allowedOrigin) || allowedOrigin instanceof Set) {
    for (const origin of allowedOrigin) {
      if (typeof origin === "string" && origin && candidateOrigin === origin) {
        return true;
      }
    }
  }
  return false;
}

function isValidProjectIconPath(path) {
  if (!path.startsWith("/api/v1/projects/")) return true;
  // Icons can carry the project as one encoded segment or two literal ones.
  const match = /^\/api\/v1\/projects\/([^/]+(?:\/[^/]+)?)\/icon$/.exec(path);
  return Boolean(match && isOwnerRepo(match[1].replace(/%2f/ig, "/")));
}

/**
 * Strictly validate a project icon URL or data URI.
 * Allows relative `/...` paths (excluding `//...`), safe base64 `data:image/...` URIs,
 * and optional same-origin HTTP(S) URLs when `allowedOrigin` (string or iterable of origins) is provided.
 */
export function sanitizeProjectIconUrl(value, allowedOrigin = null) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || hasControlOrBackslash(trimmed)) return null;

  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || /\s/.test(trimmed)) return null;
    return isValidProjectIconPath(new URL(trimmed, "https://momento.invalid").pathname) ? trimmed : null;
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith("data:")) {
    return SAFE_DATA_IMAGE_RE.test(trimmed) ? trimmed : null;
  }

  if (allowedOrigin && (lower.startsWith("https://") || lower.startsWith("http://"))) {
    try {
      const parsed = new URL(trimmed);
      if (matchesAllowedOrigin(parsed.origin, allowedOrigin) && !parsed.username && !parsed.password) {
        return isValidProjectIconPath(parsed.pathname) ? parsed.href : null;
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Estimate decoded byte size of a base64 `data:` URI payload.
 */
function estimateBase64DecodedBytes(dataUri) {
  const commaIdx = dataUri.indexOf(",");
  if (commaIdx < 0) return Number.POSITIVE_INFINITY;
  const payload = dataUri.slice(commaIdx + 1);
  if (!payload) return 0;
  let padding = 0;
  if (payload.endsWith("==")) padding = 2;
  else if (payload.endsWith("=")) padding = 1;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}

/**
 * Strip MIME parameters (`; charset=...`) and lowercase a Content-Type or Blob type string.
 */
export function normalizeMimeType(raw) {
  if (typeof raw !== "string") return "";
  return raw.split(";")[0].trim().toLowerCase();
}

function isLoopbackOrPrivateHost(hostname) {
  if (typeof hostname !== "string") return true;
  let host = hostname.trim().toLowerCase();
  if (!host) return true;
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  host = host.replace(/\.+$/, "");
  if (!host) return true;
  if (LOOPBACK_HOSTS.has(host)) return true;
  if (host.endsWith(".local") || host.endsWith(".localhost") || host.endsWith(".internal")) return true;
  if (host === "::" || host === "0:0:0:0:0:0:0:0" || host === "0:0:0:0:0:0:0:1") return true;
  if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe8") || host.startsWith("fe9") || host.startsWith("fea") || host.startsWith("feb")) {
    if (host.includes(":")) return true;
  }
  if (host.startsWith("::ffff:")) {
    const mapped = host.slice(7);
    if (isLoopbackOrPrivateHost(mapped)) return true;
    const hexParts = mapped.split(":");
    if (hexParts.length === 2 && /^[0-9a-f]{1,4}$/.test(hexParts[0]) && /^[0-9a-f]{1,4}$/.test(hexParts[1])) {
      const hi = Number.parseInt(hexParts[0], 16);
      const lo = Number.parseInt(hexParts[1], 16);
      const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isLoopbackOrPrivateHost(ipv4);
    }
  }
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const octets = match.slice(1).map((part) => Number(part));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/**
 * Strictly validate an attachment MIME type for the expected media kind (`"image"`, `"video"`, `"audio"`, `"markdown"`, or `"mdx"`).
 */
export function isAllowedAttachmentMimeType(mimeType, kind) {
  const normalized = normalizeMimeType(mimeType);
  if (!normalized) return false;
  if (kind === "image") return ALLOWED_IMAGE_MIME_TYPES.has(normalized);
  if (kind === "video") return ALLOWED_VIDEO_MIME_TYPES.has(normalized);
  if (kind === "audio") return ALLOWED_AUDIO_MIME_TYPES.has(normalized);
  if (kind === "mdx") return ALLOWED_MDX_MIME_TYPES.has(normalized);
  if (kind === "markdown") return ALLOWED_MARKDOWN_MIME_TYPES.has(normalized);
  return false;
}

function hasDotOrEncodedTraversalSegment(rawPath) {
  if (typeof rawPath !== "string" || !rawPath) return true;
  if (FORBIDDEN_ENCODED_PATH_CHARS_RE.test(rawPath)) return true;
  const segments = rawPath.split("/");
  for (const seg of segments) {
    if (seg === "." || seg === "..") return true;
  }
  return false;
}

function extractRawUrlPath(trimmedAbsoluteUrl) {
  const schemeEnd = trimmedAbsoluteUrl.indexOf("://");
  if (schemeEnd < 0) return "";
  const pathStart = trimmedAbsoluteUrl.indexOf("/", schemeEnd + 3);
  if (pathStart < 0) return "/";
  let pathEnd = trimmedAbsoluteUrl.length;
  const qIdx = trimmedAbsoluteUrl.indexOf("?", pathStart);
  const hIdx = trimmedAbsoluteUrl.indexOf("#", pathStart);
  if (qIdx >= 0 && qIdx < pathEnd) pathEnd = qIdx;
  if (hIdx >= 0 && hIdx < pathEnd) pathEnd = hIdx;
  return trimmedAbsoluteUrl.slice(pathStart, pathEnd);
}

function firstAllowedOrigin(allowedOrigin) {
  if (typeof allowedOrigin === "string" && allowedOrigin) return allowedOrigin;
  if (Array.isArray(allowedOrigin) || allowedOrigin instanceof Set) {
    for (const origin of allowedOrigin) {
      if (typeof origin === "string" && origin) return origin;
    }
  }
  return null;
}

/**
 * Validate a CSS aspect ratio string matching Momento's contract: integer values in `1..32`.
 * Returns a normalized `"w / h"` string or `null` if invalid or out of range.
 */
export function sanitizeAspectRatio(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || hasControlOrBackslash(trimmed)) return null;
  const match = ASPECT_RATIO_RE.exec(trimmed);
  if (!match) return null;
  const w = Number(match[1]);
  const h = Number(match[2]);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || w > 32 || h < 1 || h > 32) {
    return null;
  }
  return `${w} / ${h}`;
}

function resolveValidatedAttachmentUrl(trimmed, allowedOrigin = null) {
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || /\s/.test(trimmed)) return null;
    const rawPathOnly = trimmed.split("?")[0].split("#")[0];
    if (hasDotOrEncodedTraversalSegment(rawPathOnly)) return null;
    const baseOrigin = firstAllowedOrigin(allowedOrigin) ?? "https://momento.invalid";
    let resolved;
    try {
      resolved = new URL(trimmed, baseOrigin);
    } catch {
      return null;
    }
    if (allowedOrigin && !matchesAllowedOrigin(resolved.origin, allowedOrigin)) return null;
    if (!allowedOrigin && resolved.origin !== "https://momento.invalid") return null;
    if (resolved.search !== "" || resolved.hash !== "") return null;
    if (hasDotOrEncodedTraversalSegment(resolved.pathname)) return null;
    if (!isProjectAttachmentPath(resolved.pathname)) return null;
    return resolved.pathname;
  }

  const lower = trimmed.toLowerCase();
  if (!allowedOrigin || (!lower.startsWith("https://") && !lower.startsWith("http://"))) {
    return null;
  }
  const rawPathOnly = extractRawUrlPath(trimmed);
  if (hasDotOrEncodedTraversalSegment(rawPathOnly)) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (!matchesAllowedOrigin(parsed.origin, allowedOrigin)) return null;
  if (parsed.search !== "" || parsed.hash !== "") return null;
  if (hasDotOrEncodedTraversalSegment(parsed.pathname)) return null;
  if (!isProjectAttachmentPath(parsed.pathname)) return null;
  return parsed.href;
}

/**
 * Check whether a URL points to a same-origin Momento project attachment endpoint:
 * `/api/v1/projects/{org}/{repo}/attachments/{attachment_id}`
 * or `https://<momento-origin>/api/v1/projects/{org}/{repo}/attachments/{attachment_id}`.
 */
export function isMomentoAttachmentUrl(value, allowedOrigin = null) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || hasControlOrBackslash(trimmed) || /\s/.test(trimmed)) return false;
  return resolveValidatedAttachmentUrl(trimmed, allowedOrigin) !== null;
}

/**
 * Strictly validate an inline media URL for Momento question prompts and option previews.
 * - Accepts same-origin Momento project attachment URLs (relative or matching `allowedOrigin`).
 * - When `allowDataImage` is true (images/posters only), also accepts raster base64
 *   `data:image/{png,jpeg,webp,gif};base64,...` URIs up to 256 KiB decoded.
 * - Rejects `javascript:`, `vbscript:`, `data:text/html`, `data:image/svg+xml`,
 *   protocol-relative `//...`, credentialed URLs, path traversal, query/hash params,
 *   and cross-origin URLs.
 */
export function sanitizeMediaUrl(value, { allowedOrigin = null, allowDataImage = false } = {}) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || hasControlOrBackslash(trimmed)) return null;

  const lower = trimmed.toLowerCase();
  if (lower.startsWith("javascript:") || lower.startsWith("vbscript:") || lower.startsWith("blob:")) {
    return null;
  }

  if (lower.startsWith("data:")) {
    if (!allowDataImage) return null;
    if (!SAFE_RASTER_DATA_IMAGE_RE.test(trimmed)) return null;
    if (estimateBase64DecodedBytes(trimmed) > MAX_MEDIA_DATA_URI_BYTES) return null;
    return trimmed;
  }

  return resolveValidatedAttachmentUrl(trimmed, allowedOrigin);
}

export function sanitizeAudioUrl(value, allowedOrigin = null) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || hasControlOrBackslash(trimmed) || /\s/.test(trimmed)) return null;
  if (trimmed.startsWith("//")) return null;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("javascript:")
    || lower.startsWith("vbscript:")
    || lower.startsWith("data:")
    || lower.startsWith("blob:")
  ) {
    return null;
  }

  const attachmentUrl = resolveValidatedAttachmentUrl(trimmed, allowedOrigin);
  if (attachmentUrl) {
    return { url: attachmentUrl, needsAuth: true, kind: "attachment" };
  }

  if (!lower.startsWith("https://")) return null;
  const rawPathOnly = extractRawUrlPath(trimmed);
  if (hasDotOrEncodedTraversalSegment(rawPathOnly)) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password || !parsed.hostname) return null;
  if (allowedOrigin && matchesAllowedOrigin(parsed.origin, allowedOrigin)) return null;
  if (hasDotOrEncodedTraversalSegment(parsed.pathname)) return null;
  if (isLoopbackOrPrivateHost(parsed.hostname)) return null;
  return { url: parsed.href, needsAuth: false, kind: "external" };
}

function normalizeAudioText(value, maxChars) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || hasControlOrBackslash(trimmed)) return null;
  return trimmed.length > maxChars ? trimmed.slice(0, maxChars) : trimmed;
}

export function normalizeAudioDurationSeconds(value) {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < MIN_AUDIO_DURATION_SECONDS || value > MAX_AUDIO_DURATION_SECONDS) return null;
  return value;
}

export function extractOptionAudioPreview(option, allowedOrigin = null) {
  if (!option || typeof option !== "object") return null;
  const preview = option.preview && typeof option.preview === "object" ? option.preview : null;
  if (!preview) return null;
  const hasOtherPreview = (typeof preview.video_url === "string" && preview.video_url.trim())
    || (typeof preview.image_url === "string" && preview.image_url.trim())
    || (typeof preview.html === "string" && preview.html.trim());
  if (hasOtherPreview) return null;
  const safe = sanitizeAudioUrl(preview.audio_url, allowedOrigin);
  if (!safe) return null;
  return {
    url: safe.url,
    needsAuth: safe.needsAuth,
    sourceKind: safe.kind,
    label: normalizeAudioText(preview.label, MAX_AUDIO_LABEL_CHARS),
    durationSeconds: normalizeAudioDurationSeconds(preview.duration_seconds),
    caption: normalizeAudioText(preview.caption, MAX_AUDIO_CAPTION_CHARS),
  };
}

export function extractPromptAudioMedia(item, allowedOrigin = null) {
  if (!item || typeof item !== "object" || item.kind !== "audio") return null;
  const safe = sanitizeAudioUrl(item.url, allowedOrigin);
  if (!safe) return null;
  return {
    url: safe.url,
    needsAuth: safe.needsAuth,
    sourceKind: safe.kind,
    label: normalizeAudioText(item.label, MAX_AUDIO_LABEL_CHARS),
    durationSeconds: normalizeAudioDurationSeconds(item.duration_seconds),
    caption: normalizeAudioText(item.caption, MAX_AUDIO_CAPTION_CHARS),
  };
}

export function formatAudioTimestamp(seconds) {
  const safe = typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
    ? Math.floor(seconds)
    : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function createAudioPlaybackCoordinator() {
  let activeId = null;
  let activePause = null;
  return {
    requestPlay(id, pauseFn) {
      if (activeId !== null && activeId !== id && typeof activePause === "function") {
        const prevPause = activePause;
        activeId = null;
        activePause = null;
        try {
          prevPause();
        } catch {
          // Ignore pause errors from stale/unmounted players.
        }
      }
      activeId = id;
      activePause = typeof pauseFn === "function" ? pauseFn : null;
    },
    notifyStopped(id, pauseFn = null) {
      if (activeId === id && (pauseFn === null || activePause === pauseFn)) {
        activeId = null;
        activePause = null;
      }
    },
    pauseAll() {
      if (typeof activePause === "function") {
        const prevPause = activePause;
        activeId = null;
        activePause = null;
        try {
          prevPause();
        } catch {
          // Ignore pause errors from stale/unmounted players.
        }
      } else {
        activeId = null;
        activePause = null;
      }
    },
    getActiveId() {
      return activeId;
    },
  };
}

/**
 * Canonicalise an image URL or attachment reference strictly for deduplication comparison.
 * Does NOT replace `sanitizeMediaUrl` / `resolveValidatedAttachmentUrl` for rendering or fetching.
 *
 * - Relative `/api/v1/projects/{org}/{repo}/attachments/{id}` (ignoring trailing query/hash)
 *   and matching same-origin absolute URLs collapse to `attachment:/api/v1/projects/{org}/{repo}/attachments/{id}` (lowercased).
 * - Safe raster `data:image/...` URIs compare by exact trimmed URI.
 * - Safe external `https:` URLs collapse by lowercased origin + pathname + search (fragment stripped).
 * - Unsafe, credentialed, malformed, or cross-origin attachment URLs return `null` (or non-colliding origin-scoped key).
 */
export function canonicalizeMediaComparisonKey(rawUrl, allowedOrigin = null) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || hasControlOrBackslash(trimmed)) return null;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("javascript:") || lower.startsWith("vbscript:") || lower.startsWith("blob:")) {
    return null;
  }
  if (lower.startsWith("data:")) {
    if (!SAFE_RASTER_DATA_IMAGE_RE.test(trimmed)) return null;
    if (estimateBase64DecodedBytes(trimmed) > MAX_MEDIA_DATA_URI_BYTES) return null;
    return `data:${trimmed}`;
  }
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || /\s/.test(trimmed)) return null;
    const pathOnly = trimmed.split("?")[0].split("#")[0];
    if (hasDotOrEncodedTraversalSegment(pathOnly)) return null;
    const baseOrigin = firstAllowedOrigin(allowedOrigin) ?? "https://momento.invalid";
    let resolved;
    try {
      resolved = new URL(pathOnly, baseOrigin);
    } catch {
      return null;
    }
    if (hasDotOrEncodedTraversalSegment(resolved.pathname)) return null;
    if (!isProjectAttachmentPath(resolved.pathname)) return null;
    return `attachment:${resolved.pathname.toLowerCase()}`;
  }
  if (!lower.startsWith("https://") && !lower.startsWith("http://")) return null;
  const rawPathOnly = extractRawUrlPath(trimmed);
  if (hasDotOrEncodedTraversalSegment(rawPathOnly)) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  if (hasDotOrEncodedTraversalSegment(parsed.pathname)) return null;
  if (isProjectAttachmentPath(parsed.pathname) && allowedOrigin && matchesAllowedOrigin(parsed.origin, allowedOrigin)) {
    return `attachment:${parsed.pathname.toLowerCase()}`;
  }
  if (parsed.protocol !== "https:") return null;
  return `url:${parsed.origin.toLowerCase()}${parsed.pathname}${parsed.search}`;
}

/**
 * Collect ordered image preview descriptors across `prompt.options[]`.
 * Skips options without a valid image preview (or where `preview.video_url` takes precedence).
 */
export function collectOptionImagePreviewEntries(prompt, allowedOrigin = null, { allowExternalImages = false } = {}) {
  if (!prompt || typeof prompt !== "object") return [];
  const options = Array.isArray(prompt.options) ? prompt.options : [];
  const entries = [];
  for (let optionIndex = 0; optionIndex < options.length; optionIndex += 1) {
    const opt = options[optionIndex];
    if (!opt || typeof opt !== "object") continue;
    const preview = opt.preview && typeof opt.preview === "object" ? opt.preview : null;
    if (typeof preview?.video_url === "string" && preview.video_url.trim()) {
      const safeVideoUrl = sanitizeMediaUrl(preview.video_url, { allowedOrigin, allowDataImage: false });
      if (safeVideoUrl) continue;
    }
    const rawImageUrl = (typeof preview?.image_url === "string" && preview.image_url.trim())
      || (typeof opt.image_url === "string" && opt.image_url.trim())
      || null;
    if (!rawImageUrl) continue;
    let url = sanitizeMediaUrl(rawImageUrl, { allowedOrigin, allowDataImage: true });
    let needsAuth = Boolean(url && !url.toLowerCase().startsWith("data:"));
    if (!url && allowExternalImages) {
      const trimmed = rawImageUrl.trim();
      if (trimmed && !trimmed.startsWith("//") && !hasControlOrBackslash(trimmed) && /^https:\/\//i.test(trimmed)) {
        try {
          const parsed = new URL(trimmed);
          if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
            url = parsed.toString();
            needsAuth = false;
          }
        } catch {
          url = null;
        }
      }
    }
    if (!url) continue;
    const label = typeof opt.label === "string" && opt.label.trim() ? opt.label.trim() : "";
    const caption = (typeof preview?.caption === "string" && preview.caption.trim())
      || (typeof opt.caption === "string" && opt.caption.trim())
      || "";
    const alt = (typeof preview?.alt === "string" && preview.alt.trim())
      || (typeof opt.alt === "string" && opt.alt.trim())
      || label;
    const aspectRatio = sanitizeAspectRatio(preview?.aspect_ratio) ?? null;
    const canonicalKey = canonicalizeMediaComparisonKey(url, allowedOrigin) ?? url;
    entries.push({
      optionId: typeof opt.id === "string" ? opt.id : String(optionIndex),
      optionIndex,
      url,
      needsAuth,
      canonicalKey,
      label,
      caption,
      alt,
      aspectRatio,
    });
  }
  return entries;
}

/**
 * Build a Set of canonical image comparison keys present in `prompt.options[].preview`.
 */
export function collectOptionImagePreviewCanonicalKeys(
  prompt,
  allowedOrigin = null,
  { allowExternalImages = false } = {},
) {
  const keys = new Set();
  const entries = collectOptionImagePreviewEntries(prompt, allowedOrigin, { allowExternalImages });
  for (const entry of entries) {
    if (entry.canonicalKey) keys.add(entry.canonicalKey);
  }
  return keys;
}

/**
 * Collect ordered media items for a prompt (active prompt `media[]` first, then
 * question-level `media[]`, then question-level image `attachments[]` when
 * `promptIndex` is `null` or `0`), capped consistently at `MAX_PROMPT_MEDIA_ITEMS`
 * per prompt and `MAX_QUESTION_MEDIA_ITEMS` across the question.
 *
 * When `allowExternalImages` is `true`, safe external `https:` image URLs are also
 * preserved with `needsAuth: false` (so Desktop renders external HTTPS prompt media
 * without attaching Bearer auth).
 *
 * When `dedupOptionPreviews` is `true` (default), images whose canonical key matches
 * an option preview image in the active prompt are suppressed so they only render once
 * on the selectable option. Duplicate URLs (including relative vs absolute attachment
 * forms) within prompt/question media are also deduplicated.
 */
export function collectOrderedPromptMediaItems(
  question,
  allowedOrigin = null,
  {
    promptIndex = 0,
    allowExternalImages = false,
    excludeCanonicalKeys = null,
    dedupOptionPreviews = true,
  } = {},
) {
  if (!question || typeof question !== "object") return [];
  const prompts = Array.isArray(question.prompts) ? question.prompts : [];
  const items = [];
  const seen = new Set();
  const excludedKeys = new Set();
  if (excludeCanonicalKeys instanceof Set || Array.isArray(excludeCanonicalKeys)) {
    for (const k of excludeCanonicalKeys) {
      if (typeof k === "string" && k) excludedKeys.add(k);
    }
  }
  if (dedupOptionPreviews) {
    const startIdx = promptIndex === null ? 0 : promptIndex;
    const endIdx = promptIndex === null ? prompts.length : promptIndex + 1;
    for (let pIdx = startIdx; pIdx < endIdx; pIdx += 1) {
      const targetPrompt = prompts[pIdx];
      if (!targetPrompt || typeof targetPrompt !== "object") continue;
      for (const k of collectOptionImagePreviewCanonicalKeys(targetPrompt, allowedOrigin, { allowExternalImages })) {
        excludedKeys.add(k);
      }
    }
  }

  const resolveItemUrl = (rawUrl, itemKind) => {
    const allowDataImage = itemKind === "image";
    const safeUrl = sanitizeMediaUrl(rawUrl, { allowedOrigin, allowDataImage });
    if (safeUrl) return { url: safeUrl, needsAuth: !safeUrl.toLowerCase().startsWith("data:") };
    if (allowExternalImages && itemKind === "image" && typeof rawUrl === "string") {
      const trimmed = rawUrl.trim();
      if (trimmed && !trimmed.startsWith("//") && /^https:\/\//i.test(trimmed)) {
        try {
          const parsed = new URL(trimmed);
          if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
            return { url: parsed.toString(), needsAuth: false };
          }
        } catch {
          return null;
        }
      }
    }
    return null;
  };

  let promptMediaCount = 0;
  for (let pIdx = 0; pIdx < prompts.length; pIdx += 1) {
    const prompt = prompts[pIdx];
    if (!prompt || typeof prompt !== "object") continue;
    const isTarget = promptIndex === null || pIdx === promptIndex;
    if (Array.isArray(prompt.media) && promptMediaCount < MAX_QUESTION_MEDIA_ITEMS) {
      const perPromptLimit = Math.min(MAX_PROMPT_MEDIA_ITEMS, MAX_QUESTION_MEDIA_ITEMS - promptMediaCount);
      let usedInPrompt = 0;
      for (const item of prompt.media) {
        if (usedInPrompt >= perPromptLimit || promptMediaCount >= MAX_QUESTION_MEDIA_ITEMS) break;
        if (!item || typeof item !== "object") continue;
        const itemKind = typeof item.kind === "string" ? item.kind.trim().toLowerCase() : "";
        if (itemKind !== "image" && itemKind !== "video" && itemKind !== "audio") continue;
        const resolved = resolveItemUrl(item.url, itemKind);
        usedInPrompt += 1;
        promptMediaCount += 1;
        if (!isTarget || !resolved) continue;
        const canonicalKey = canonicalizeMediaComparisonKey(resolved.url, allowedOrigin) ?? resolved.url;
        if (itemKind === "image" && excludedKeys.has(canonicalKey)) continue;
        const key = `${itemKind}:${canonicalKey}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const caption = typeof item.caption === "string" && item.caption.trim() ? item.caption.trim() : "";
        const alt = typeof item.alt === "string" ? item.alt.trim() : caption;
        const label = typeof item.label === "string" && item.label.trim() ? item.label.trim() : "";
        items.push({
          kind: itemKind,
          url: resolved.url,
          needsAuth: resolved.needsAuth,
          poster_url: typeof item.poster_url === "string" ? item.poster_url : null,
          caption,
          alt,
          label,
          aspect_ratio: typeof item.aspect_ratio === "string" ? item.aspect_ratio : null,
          duration_seconds: item.duration_seconds,
          raw: item,
        });
      }
    }
  }

  // Question-level media[] then image attachments[] (when promptIndex is null or 0).
  if (promptIndex === null || promptIndex === 0) {
    const questionLevelMedia = [
      ...(Array.isArray(question.media) ? question.media : []),
      ...(Array.isArray(question.attachments) ? question.attachments : []),
    ];
    for (const item of questionLevelMedia) {
      if (promptMediaCount >= MAX_QUESTION_MEDIA_ITEMS) break;
      if (!item || typeof item !== "object") continue;
      let itemKind = typeof item.kind === "string" ? item.kind.trim().toLowerCase() : "";
      if (itemKind !== "image" && itemKind !== "video" && itemKind !== "audio") {
        if (typeof item.content_type === "string" && item.url) {
          const mime = item.content_type.trim().toLowerCase();
          if (mime.startsWith("image/")) itemKind = "image";
        }
      }
      if (itemKind !== "image" && itemKind !== "video" && itemKind !== "audio") continue;
      const resolved = resolveItemUrl(item.url, itemKind);
      promptMediaCount += 1;
      if (!resolved) continue;
      const canonicalKey = canonicalizeMediaComparisonKey(resolved.url, allowedOrigin) ?? resolved.url;
      if (itemKind === "image" && excludedKeys.has(canonicalKey)) continue;
      const key = `${itemKind}:${canonicalKey}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const caption = typeof item.caption === "string" && item.caption.trim() ? item.caption.trim() : "";
      const alt = typeof item.alt === "string" ? item.alt.trim() : caption;
      const label = typeof item.label === "string" && item.label.trim() ? item.label.trim() : "";
      items.push({
        kind: itemKind,
        url: resolved.url,
        needsAuth: resolved.needsAuth,
        poster_url: typeof item.poster_url === "string" ? item.poster_url : null,
        caption,
        alt,
        label,
        aspect_ratio: typeof item.aspect_ratio === "string" ? item.aspect_ratio : null,
        duration_seconds: item.duration_seconds,
        raw: item,
      });
    }
  }

  return items;
}

/**
 * Collect unique authenticated Momento attachment URLs with expected media kind
 * (`"image"` | `"video"` | `"audio"`) referenced by a question's prompt-level `media` arrays
 * (max 8/prompt, 16/question), question-level `media`/`attachments`, and option `preview` objects.
 *
 * Prioritises active prompt `media[]` first, then question-level `media[]`, then question-level
 * image `attachments[]`, matching `collectOrderedPromptMediaItems`.
 *
 * When `promptIndex` is provided, only entries belonging to that prompt are returned
 * (while still honoring the question-wide `MAX_QUESTION_MEDIA_ITEMS` budget consumed
 * by earlier prompts).
 */
export function collectAuthorizedMediaEntries(question, allowedOrigin = null, { promptIndex = null } = {}) {
  if (!question || typeof question !== "object") return [];
  const prompts = Array.isArray(question.prompts) ? question.prompts : [];
  const entries = [];
  const seen = new Set();
  const pushIfAuthed = (raw, kind, allowDataImage, emit) => {
    if (!emit) return;
    const safe = sanitizeMediaUrl(raw, { allowedOrigin, allowDataImage });
    if (!safe || safe.toLowerCase().startsWith("data:")) return;
    const key = `${kind}:${safe}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ url: safe, kind });
  };

  let promptMediaCount = 0;
  for (let pIdx = 0; pIdx < prompts.length; pIdx += 1) {
    const prompt = prompts[pIdx];
    if (!prompt || typeof prompt !== "object") continue;
    const emit = promptIndex === null || pIdx === promptIndex;
    if (Array.isArray(prompt.media) && promptMediaCount < MAX_QUESTION_MEDIA_ITEMS) {
      const perPromptLimit = Math.min(MAX_PROMPT_MEDIA_ITEMS, MAX_QUESTION_MEDIA_ITEMS - promptMediaCount);
      let usedInPrompt = 0;
      for (const item of prompt.media) {
        if (usedInPrompt >= perPromptLimit || promptMediaCount >= MAX_QUESTION_MEDIA_ITEMS) break;
        if (!item || typeof item !== "object") continue;
        if (item.kind === "image") {
          pushIfAuthed(item.url, "image", true, emit);
          usedInPrompt += 1;
          promptMediaCount += 1;
        } else if (item.kind === "video") {
          pushIfAuthed(item.url, "video", false, emit);
          if (item.poster_url) pushIfAuthed(item.poster_url, "image", true, emit);
          usedInPrompt += 1;
          promptMediaCount += 1;
        } else if (item.kind === "audio") {
          pushIfAuthed(item.url, "audio", false, emit);
          usedInPrompt += 1;
          promptMediaCount += 1;
        }
      }
    }
    const options = Array.isArray(prompt.options) ? prompt.options : [];
    for (const opt of options) {
      const preview = opt?.preview;
      if (!preview || typeof preview !== "object") continue;
      if (preview.video_url) {
        pushIfAuthed(preview.video_url, "video", false, emit);
        if (preview.poster_url) pushIfAuthed(preview.poster_url, "image", true, emit);
      } else if (preview.image_url) {
        pushIfAuthed(preview.image_url, "image", true, emit);
      } else if (!preview.html && preview.audio_url) {
        pushIfAuthed(preview.audio_url, "audio", false, emit);
      }
    }
  }

  // Question-level media/attachments arrays (when promptIndex is null or 0).
  const questionLevelMedia = [
    ...(Array.isArray(question.media) ? question.media : []),
    ...(Array.isArray(question.attachments) ? question.attachments : []),
  ];
  if (questionLevelMedia.length > 0 && (promptIndex === null || promptIndex === 0)) {
    for (const item of questionLevelMedia) {
      if (promptMediaCount >= MAX_QUESTION_MEDIA_ITEMS) break;
      if (!item || typeof item !== "object") continue;
      const itemKind = typeof item.kind === "string" ? item.kind.trim().toLowerCase() : "";
      if (itemKind === "image") {
        pushIfAuthed(item.url, "image", true, true);
        promptMediaCount += 1;
      } else if (itemKind === "video") {
        pushIfAuthed(item.url, "video", false, true);
        if (item.poster_url) pushIfAuthed(item.poster_url, "image", true, true);
        promptMediaCount += 1;
      } else if (itemKind === "audio") {
        pushIfAuthed(item.url, "audio", false, true);
        promptMediaCount += 1;
      } else if (typeof item.content_type === "string" && item.url) {
        const mime = item.content_type.trim().toLowerCase();
        if (mime.startsWith("image/")) {
          pushIfAuthed(item.url, "image", true, true);
          promptMediaCount += 1;
        }
      }
    }
  }
  return entries;
}

/**
 * Collect unique authenticated Momento attachment URLs referenced by a question's
 * prompt-level `media` arrays (max 8/prompt, 16/question) and option `preview` objects.
 */
export function collectAuthorizedMediaUrls(question, allowedOrigin = null, options = undefined) {
  return collectAuthorizedMediaEntries(question, allowedOrigin, options).map((entry) => entry.url);
}

/**
 * Resolve the best validated project icon URL for a given project key, matching
 * Momento's `resolveContextProjectIconUrl` (checking server icons, `context.projectIcons`,
 * legacy `context.projectIconUrls`, and `context.projectIconUrl`).
 *
 * Canonical `owner/repo` keys always match strictly. Bare basename keys only
 * resolve when there is unambiguously a single repo with that basename across
 * all available icon maps (never when multiple orgs share a repo name such as
 * `DynacomSolutions/.cluster` and `ThomasMcFarlane/.cluster`).
 */
const KNOWN_PROJECT_SLUG_ALIASES = Object.freeze({
  "t3-custom-frontend": "t3-infinity",
});

export function canonicalizeKnownSlugAlias(slugLower) {
  if (typeof slugLower !== "string" || !slugLower) return slugLower;
  const slashIdx = slugLower.lastIndexOf("/");
  if (slashIdx <= 0 || slashIdx >= slugLower.length - 1) return slugLower;
  const owner = slugLower.slice(0, slashIdx);
  const repo = slugLower.slice(slashIdx + 1);
  const mappedRepo = KNOWN_PROJECT_SLUG_ALIASES[repo];
  return mappedRepo ? `${owner}/${mappedRepo}` : slugLower;
}

export function resolveContextProjectIconUrl(
  projectKey,
  context,
  serverIconUrl = null,
  allowedOrigin = null,
  serverProjectIcons = null,
) {
  const safeServer = sanitizeProjectIconUrl(serverIconUrl, allowedOrigin);
  if (safeServer) return safeServer;

  const ctx = context && typeof context === "object" ? context : {};
  const trimmedKey = typeof projectKey === "string" && projectKey.trim() ? projectKey.trim() : null;
  const iconMaps = [serverProjectIcons, ctx.projectIcons, ctx.projectIconUrls].filter(
    (m) => m && typeof m === "object" && !Array.isArray(m),
  );

  // Index all owner/repo keys across all icon maps so basename ambiguity is
  // detected globally (even if a bare key lives in a different map than the
  // conflicting owner/repo entries). Also include requested/context keys so a
  // bare fallback can never cross org boundaries.
  const canonicalsByBasename = new Map();
  const addCanonical = (rawKey) => {
    if (typeof rawKey !== "string") return;
    const slashIdx = rawKey.lastIndexOf("/");
    if (slashIdx <= 0 || slashIdx >= rawKey.length - 1) return;
    const baseLower = rawKey.slice(slashIdx + 1).toLowerCase();
    let set = canonicalsByBasename.get(baseLower);
    if (!set) {
      set = new Set();
      canonicalsByBasename.set(baseLower, set);
    }
    set.add(rawKey.toLowerCase());
  };
  for (const icons of iconMaps) {
    for (const k of Object.keys(icons)) {
      addCanonical(k);
    }
  }
  const knownSlugs = ctx.knownProjectSlugs ?? ctx.knownSlugs ?? null;
  if (knownSlugs && typeof knownSlugs !== "string" && typeof knownSlugs[Symbol.iterator] === "function") {
    for (const slug of knownSlugs) {
      if (typeof slug === "string" && slug.trim()) addCanonical(slug.trim());
    }
  }
  const ambiguousNames = new Set();
  const rawAmbiguous = ctx.ambiguousProjectNames;
  if (rawAmbiguous && typeof rawAmbiguous !== "string" && typeof rawAmbiguous[Symbol.iterator] === "function") {
    for (const name of rawAmbiguous) {
      if (typeof name === "string" && name.trim()) ambiguousNames.add(name.trim().toLowerCase());
    }
  }
  const bareOwners = ctx.bareNameOwners && typeof ctx.bareNameOwners === "object" && !Array.isArray(ctx.bareNameOwners)
    ? ctx.bareNameOwners
    : null;
  const ctxKeyTrimmed = typeof ctx.projectKey === "string" && ctx.projectKey.trim() ? ctx.projectKey.trim() : null;
  const ownerKeyTrimmed = typeof ctx.ownerProjectKey === "string" && ctx.ownerProjectKey.trim() ? ctx.ownerProjectKey.trim() : null;
  if (trimmedKey) addCanonical(trimmedKey);
  if (ctxKeyTrimmed) addCanonical(ctxKeyTrimmed);
  if (ownerKeyTrimmed) addCanonical(ownerKeyTrimmed);

  const slugMatchesBareOwner = (slugLower, bareLower) => {
    const slugCanon = canonicalizeKnownSlugAlias(slugLower);
    const matching = canonicalsByBasename.get(bareLower);
    if (matching) {
      for (const c of matching) {
        if (canonicalizeKnownSlugAlias(c) !== slugCanon) {
          return false;
        }
      }
    }
    if (bareOwners && Object.prototype.hasOwnProperty.call(bareOwners, bareLower)) {
      const recordedOwner = typeof bareOwners[bareLower] === "string"
        ? bareOwners[bareLower].trim().toLowerCase()
        : "";
      if (recordedOwner && canonicalizeKnownSlugAlias(recordedOwner) !== slugCanon) {
        return false;
      }
    }
    return true;
  };

  const lookupExactOrCI = (icons, key) => {
    const exact = sanitizeProjectIconUrl(icons[key], allowedOrigin);
    if (exact) return exact;
    const lower = key.toLowerCase();
    for (const [k, v] of Object.entries(icons)) {
      if (k.toLowerCase() === lower) {
        const safe = sanitizeProjectIconUrl(v, allowedOrigin);
        if (safe) return safe;
      }
    }
    return null;
  };

  if (trimmedKey) {
    const lower = trimmedKey.toLowerCase();
    const isSlug = trimmedKey.includes("/");
    const reqBasename = isSlug
      ? trimmedKey.slice(trimmedKey.lastIndexOf("/") + 1).toLowerCase()
      : lower;
    const matchingCanonicals = canonicalsByBasename.get(reqBasename) ?? null;

    if (!isSlug && (ambiguousNames.has(lower) || (matchingCanonicals && matchingCanonicals.size > 1))) {
      return null;
    }
    if (!isSlug && ownerKeyTrimmed?.includes("/") && !slugMatchesBareOwner(ownerKeyTrimmed.toLowerCase(), lower)) {
      return null;
    }

    // Pass 1: exact or case-insensitive canonical key match across maps.
    for (const icons of iconMaps) {
      const matched = lookupExactOrCI(icons, trimmedKey);
      if (matched) return matched;
    }

    // Pass 2: unambiguous basename fallback.
    if (isSlug) {
      // Never fall back to a bare basename if any owner/repo entry or recorded
      // bare-name owner belongs to a different owner/repo (allowing known aliases).
      if (!ambiguousNames.has(reqBasename) && slugMatchesBareOwner(lower, reqBasename)) {
        for (const icons of iconMaps) {
          const matched = lookupExactOrCI(icons, reqBasename);
          if (matched) return matched;
        }
      }
    } else if (matchingCanonicals && matchingCanonicals.size === 1) {
      const [onlyCanonical] = matchingCanonicals;
      for (const icons of iconMaps) {
        const matched = lookupExactOrCI(icons, onlyCanonical);
        if (matched) return matched;
      }
    }
  }

  if (ctx.projectName && typeof ctx.projectName === "string") {
    const ctxNameLower = ctx.projectName.trim().toLowerCase();
    const ctxNameAmbiguous = !ctxNameLower.includes("/")
      && (ambiguousNames.has(ctxNameLower) || (canonicalsByBasename.get(ctxNameLower)?.size ?? 0) > 1);
    if (
      !ctxNameAmbiguous
      && (!trimmedKey || trimmedKey === ctx.projectKey || trimmedKey === ctx.projectName)
    ) {
      for (const icons of iconMaps) {
        const byContextName = sanitizeProjectIconUrl(icons[ctx.projectName], allowedOrigin);
        if (byContextName) return byContextName;
      }
    }
  }

  const single = sanitizeProjectIconUrl(ctx.projectIconUrl, allowedOrigin);
  if (single) {
    const ctxKeyLower = ctx.projectKey ? String(ctx.projectKey).toLowerCase() : null;
    const ctxNameLower = ctx.projectName ? String(ctx.projectName).toLowerCase() : null;
    const trimmedLower = trimmedKey ? trimmedKey.toLowerCase() : null;
    const ctxNameAmbiguous = Boolean(
      ctxNameLower
      && !ctxNameLower.includes("/")
      && (ambiguousNames.has(ctxNameLower) || (canonicalsByBasename.get(ctxNameLower)?.size ?? 0) > 1),
    );
    const reqAmbiguous = Boolean(
      trimmedLower
      && !trimmedLower.includes("/")
      && (ambiguousNames.has(trimmedLower) || (canonicalsByBasename.get(trimmedLower)?.size ?? 0) > 1),
    );
    if (
      !trimmedLower
      || (ctxKeyLower && trimmedLower === ctxKeyLower)
      || (ctxNameLower && !ctxNameAmbiguous && !reqAmbiguous && trimmedLower === ctxNameLower)
    ) {
      return single;
    }
  }

  return null;
}

/** Extract `<org>/<repo>` from `.worktrees/<org>/<task>/<repo>` or `repositories/<org>/<repo>`. */
export function extractProjectFromWorkspace(workspacePath) {
  if (typeof workspacePath !== "string") return null;
  const normalised = workspacePath.trim().replaceAll("\\", "/");
  if (!normalised) return null;

  const worktreeMatch = /(?:^|\/)\.worktrees\/([^/]+)\/[^/]+\/([^/]+)(?:\/|$)/.exec(normalised);
  if (worktreeMatch?.[1] && worktreeMatch[2]) {
    const org = worktreeMatch[1];
    const repo = worktreeMatch[2].replace(/\.git$/i, "");
    if (!org.startsWith(".") && repo) return `${org}/${repo}`;
  }

  const repoMatch = /(?:^|\/)repositories\/([^/]+)\/([^/]+)(?:\/|$)/.exec(normalised);
  if (repoMatch?.[1] && repoMatch[2]) {
    const org = repoMatch[1];
    const repo = repoMatch[2].replace(/\.git$/i, "");
    if (!org.startsWith(".") && repo) return `${org}/${repo}`;
  }

  return null;
}

function isOwnerRepo(value) {
  if (typeof value !== "string") return false;
  const parts = value.trim().split("/");
  return parts.length === 2 && parts.every((part) =>
    /^[a-zA-Z0-9_.-]+$/.test(part) && part !== "." && part !== "..",
  );
}

/** Resolve the Momento project key from host context and optional project list. */
export function resolveProjectKey(context = {}, knownProjects = null) {
  const candidates = [
    context.projectKey,
    isOwnerRepo(context.projectName) ? context.projectName : null,
    extractProjectFromWorkspace(context.workspacePath),
    context.projectName,
  ].filter((v) => typeof v === "string" && v.trim()).map((v) => v.trim());

  if (Array.isArray(knownProjects)) {
    knownProjects = knownProjects.filter((p) => isOwnerRepo(p?.key ?? p?.slug));
    const projectAliasList = (p) => {
      if (!p || typeof p !== "object") return [];
      const out = [];
      for (const field of [p.key, p.slug, p.repo, p.name, p.title, p.repository, p.github_repo]) {
        if (typeof field === "string" && field.trim()) out.push(field.trim());
      }
      if (Array.isArray(p.aliases)) {
        for (const a of p.aliases) {
          if (typeof a === "string" && a.trim()) out.push(a.trim());
        }
      }
      if (Array.isArray(p.repos)) {
        for (const r of p.repos) {
          if (typeof r === "string" && r.trim()) out.push(r.trim());
          else if (r && typeof r === "object") {
            if (typeof r.repo === "string" && r.repo.trim()) out.push(r.repo.trim());
            if (typeof r.slug === "string" && r.slug.trim()) out.push(r.slug.trim());
          }
        }
      }
      return out;
    };
    const canonicalKey = (p) => (
      typeof p?.key === "string" && p.key.trim()
        ? p.key.trim()
        : (typeof p?.slug === "string" && p.slug.trim() ? p.slug.trim() : null)
    );
    const extractOrgLower = (value) => {
      if (typeof value !== "string") return null;
      const idx = value.indexOf("/");
      return idx > 0 ? value.slice(0, idx).toLowerCase() : null;
    };
    const explicitOrgs = new Set();
    for (const c of candidates) {
      const org = extractOrgLower(c);
      if (org) explicitOrgs.add(org);
    }
    const pickUniqueKey = (matches) => {
      const keys = new Map();
      for (const p of matches) {
        const k = canonicalKey(p);
        if (k) keys.set(k.toLowerCase(), k);
      }
      return keys.size === 1 ? [...keys.values()][0] : null;
    };
    const allowsOrgForBare = (p) => {
      if (explicitOrgs.size === 0) return true;
      const k = canonicalKey(p);
      const pOrg = extractOrgLower(k);
      return !pOrg || explicitOrgs.has(pOrg);
    };
    for (const candidate of candidates) {
      const exact = knownProjects.find((p) => canonicalKey(p) === candidate);
      if (exact) return canonicalKey(exact);

      const lower = candidate.toLowerCase();
      const ci = knownProjects.find((p) => {
        const k = canonicalKey(p);
        return typeof k === "string" && k.toLowerCase() === lower;
      });
      if (ci) return canonicalKey(ci);

      const isBare = !candidate.includes("/");
      const aliasMatches = knownProjects.filter((p) =>
        (!isBare || allowsOrgForBare(p))
        && projectAliasList(p).some((alias) => alias.toLowerCase() === lower),
      );
      const uniqueAliasKey = pickUniqueKey(aliasMatches);
      if (uniqueAliasKey) return uniqueAliasKey;

      if (isBare) {
        const suffix = `/${lower}`;
        const repoMatches = knownProjects.filter((p) => {
          if (!allowsOrgForBare(p)) return false;
          const k = canonicalKey(p);
          return (typeof k === "string" && k.toLowerCase().endsWith(suffix))
            || projectAliasList(p).some((alias) => alias.toLowerCase().endsWith(suffix));
        });
        const uniqueRepoKey = pickUniqueKey(repoMatches);
        if (uniqueRepoKey) return uniqueRepoKey;
      }
    }
    return null;
  }

  if (isOwnerRepo(context.projectKey)) return context.projectKey.trim();
  if (isOwnerRepo(context.projectName)) return context.projectName.trim();
  const fromWorkspace = extractProjectFromWorkspace(context.workspacePath);
  if (isOwnerRepo(fromWorkspace)) return fromWorkspace;
  return null;
}

function safeThreadUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const trimmed = value.trim();
    const target = trimmed.startsWith("<t3-thread://") && trimmed.endsWith(">")
      ? trimmed.slice(1, -1)
      : trimmed;
    const url = new URL(target);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
    if (url.protocol !== "t3-thread:" || url.host !== "v2" || url.username || url.password) return null;
    return /^\/[^/]+\/[^/]+$/.test(url.pathname) ? url.href : null;
  } catch {
    return null;
  }
}

export function resolveProjectThreadLink({ projectLinks = null, workers = null, contextThreadLink = null } = {}) {
  if (Array.isArray(projectLinks) && projectLinks.length > 0) {
    const threadLinks = projectLinks.filter((l) => l && l.kind === "t3_thread");
    for (const link of threadLinks) {
      if (link.label && /orchestrator|coordinator/i.test(link.label)) {
        const href = safeThreadUrl(link.url) ?? safeThreadUrl(link.ref);
        if (href) return href;
      }
    }
    for (const link of threadLinks) {
      const href = safeThreadUrl(link.url) ?? safeThreadUrl(link.ref);
      if (href) return href;
    }
  }
  for (const worker of Array.isArray(workers) ? workers : []) {
    if (worker?.issue_id) continue;
    const href = safeThreadUrl(worker?.t3_thread_link);
    if (href) return href;
  }
  return safeThreadUrl(contextThreadLink);
}

function priorityRank(priority) {
  if (typeof priority === "number" && Number.isFinite(priority)) return priority;
  const raw = typeof priority === "string" ? priority.trim() : "";
  const match = /^p(\d)$/i.exec(raw);
  if (match?.[1]) return Number(match[1]);
  switch (raw.toLowerCase()) {
    case "critical":
    case "urgent":
      return 0;
    case "high":
      return 1;
    case "medium":
    case "normal":
      return 2;
    case "low":
      return 3;
    default:
      return 4;
  }
}

/** True only for genuinely running tasks or active agent leases (matching Momento's `isRunningTask`). */
export function isRunningTask(item) {
  if (!item || typeof item !== "object") return false;
  const status = typeof item.status === "string" ? item.status.trim().toLowerCase() : "";
  if (INACTIVE_TASK_STATUSES.has(status)) return false;
  return RUNNING_TASK_STATUSES.has(status) || item.hasActiveLease === true;
}

function extractLiveActivityFields(primary, secondary, worker, lease) {
  const sources = [lease, worker, primary, secondary];
  const get = (...keys) => {
    for (const src of sources) {
      if (!src || typeof src !== "object") continue;
      for (const key of keys) {
        const val = src[key];
        if (typeof val === "string" && val.trim().length > 0) {
          return val.trim();
        }
      }
    }
    return null;
  };
  return {
    activityKind: get("activityKind", "activity_kind"),
    toolName: get("toolName", "tool_name"),
    tool: get("tool"),
    command: get("command", "cmd"),
    activity: get("activity"),
    currentActivity: get("currentActivity", "current_activity"),
    statusDetail: get("statusDetail", "status_detail"),
    action: get("action"),
    category: get("category"),
    kind: get("kind"),
    phase: get("phase"),
    activityLabel: get("activityLabel", "activity_label"),
  };
}

/**
 * Merge orchestrator issues, optional full issue records, and workers into normalised
 * TaskFeedItems matching Momento's `buildFeedItems` 1:1.
 */
export function buildFeedItems(orchestratorIssues = [], fullIssues = undefined, workers = undefined, project = null) {
  const byId = new Map();
  for (const issue of Array.isArray(fullIssues) ? fullIssues : []) {
    if (issue?.id) byId.set(issue.id, issue);
  }

  const workerByIssueId = new Map();
  const workersByIssueId = new Map();
  for (const worker of Array.isArray(workers) ? workers : []) {
    if (worker?.issue_id) {
      if (!workerByIssueId.has(worker.issue_id)) {
        workerByIssueId.set(worker.issue_id, worker);
      }
      let list = workersByIssueId.get(worker.issue_id);
      if (!list) {
        list = [];
        workersByIssueId.set(worker.issue_id, list);
      }
      list.push(worker);
    }
  }

  const seen = new Set();
  const items = [];

  const collectDeclaredEnvs = (...sources) => {
    const envs = new Set();
    const addEnv = (val) => {
      if (typeof val === "string" && val.trim()) {
        envs.add(val.trim());
      }
    };
    const addFromScoped = (val) => {
      const parsed = parseScopedThreadId(val);
      if (parsed?.envId) envs.add(parsed.envId);
    };
    const inspect = (src) => {
      if (!src || typeof src !== "object") return;
      addEnv(src.environment_id);
      addEnv(src.environmentId);
      addEnv(src.host_context?.environment_id);
      addEnv(src.host_context?.environmentId);
      if (Array.isArray(src.declaredEnvs)) {
        for (const env of src.declaredEnvs) addEnv(env);
      }
      if (Array.isArray(src.declared_envs)) {
        for (const env of src.declared_envs) addEnv(env);
      }
      for (const scoped of [
        src.chat_key,
        src.chatKey,
        src.thread_key,
        src.threadKey,
        src.t3_thread_link,
        src.thread_link,
        src.threadLink,
        src.lease_thread_link,
        src.leaseThreadLink,
        src.agent_session_id,
        src.agentSessionId,
        src.host_context?.chat_key,
        src.host_context?.chatKey,
        src.host_context?.thread_key,
        src.host_context?.threadKey,
        src.host_context?.t3_thread_link,
        src.host_context?.thread_link,
        src.host_context?.agent_session_id,
        src.host_context?.agentSessionId,
      ]) {
        addFromScoped(scoped);
      }
    };
    for (const src of sources) {
      inspect(src);
      if (src?.lease && typeof src.lease === "object") {
        inspect(src.lease);
      }
    }
    return Array.from(envs);
  };
  const pickScopedField = (fieldNames, ...sources) => {
    for (const src of sources) {
      if (!src || typeof src !== "object") continue;
      for (const name of fieldNames) {
        const val = src[name] ?? src.host_context?.[name];
        if (typeof val === "string" && val.trim()) return val.trim();
      }
    }
    return null;
  };

  for (const item of Array.isArray(orchestratorIssues) ? orchestratorIssues : []) {
    if (!item?.issue_id) continue;
    const full = byId.get(item.issue_id);
    const worker = workerByIssueId.get(item.issue_id);
    const issueWorkers = workersByIssueId.get(item.issue_id) ?? [];
    seen.add(item.issue_id);
    const workerActive = Boolean(worker && !worker.staleness?.is_stale);
    const declaredEnvs = collectDeclaredEnvs(item.lease, ...issueWorkers, item, full);
    const hasConflictingEnvs = declaredEnvs.length > 1;
    const environmentId = declaredEnvs.length === 1 ? declaredEnvs[0] : null;
    const chatKey = pickScopedField(["chat_key", "chatKey"], item.lease, worker, item, full);
    const threadKey = pickScopedField(["thread_key", "threadKey"], item.lease, worker, item, full);
    items.push({
      id: item.issue_id,
      ref: item.ref ?? full?.ref ?? item.issue_id,
      parentId: item.parent_id ?? full?.parent_id ?? null,
      title: item.title ?? full?.title ?? item.issue_id,
      status: item.status ?? full?.status ?? "open",
      priority: item.priority ?? full?.priority ?? "p2",
      updatedAt: item.updated_at ?? full?.updated_at ?? "",
      startedAt: full?.started_at ?? null,
      finishedAt: full?.finished_at ?? full?.closed_at ?? null,
      eta: item.eta ?? full?.eta ?? null,
      owner: item.owner ?? full?.owner ?? null,
      assignee: item.assignee ?? full?.assignee ?? null,
      blockedReason: full?.blocked_reason ?? null,
      branch: full?.branch ?? null,
      description: full?.description || null,
      leasePrincipal: item.lease?.principal ?? worker?.principal ?? null,
      leaseThreadLink: item.lease?.t3_thread_link ?? worker?.t3_thread_link ?? null,
      leaseId: item.lease?.lease_id ?? null,
      environmentId,
      environment_id: environmentId,
      declaredEnvs,
      hasConflictingEnvs,
      ...(chatKey ? { chatKey, chat_key: chatKey } : {}),
      ...(threadKey ? { threadKey, thread_key: threadKey } : {}),
      progress: item.progress ?? worker?.progress ?? null,
      project: full?.project ?? project ?? null,
      project_key: full?.project ?? project ?? null,
      model: worker?.model ?? null,
      provider: worker?.provider ?? null,
      runtimeLabel: worker?.runtime_label ?? null,
      hasActiveLease: Boolean(item.lease) || workerActive,
      leaseHeartbeatAt: item.lease?.heartbeat_at ?? worker?.last_heartbeat_at ?? null,
      agentSessionId: item.lease?.agent_session_id ?? worker?.agent_session_id ?? null,
      started_at: full?.started_at ?? item.started_at ?? null,
      updated_at: item.updated_at ?? full?.updated_at ?? "",
      ...extractLiveActivityFields(item, full, worker, item.lease),
    });
  }

  for (const full of Array.isArray(fullIssues) ? fullIssues : []) {
    if (!full?.id || seen.has(full.id)) continue;
    seen.add(full.id);
    const worker = workerByIssueId.get(full.id);
    const issueWorkers = workersByIssueId.get(full.id) ?? [];
    const workerActive = Boolean(worker && !worker.staleness?.is_stale);
    const declaredEnvs = collectDeclaredEnvs(...issueWorkers, full);
    const hasConflictingEnvs = declaredEnvs.length > 1;
    const environmentId = declaredEnvs.length === 1 ? declaredEnvs[0] : null;
    const chatKey = pickScopedField(["chat_key", "chatKey"], worker, full);
    const threadKey = pickScopedField(["thread_key", "threadKey"], worker, full);
    items.push({
      id: full.id,
      ref: full.ref ?? full.id,
      parentId: full.parent_id ?? null,
      title: full.title ?? full.id,
      status: full.status ?? "open",
      priority: full.priority ?? "p2",
      updatedAt: full.updated_at ?? "",
      startedAt: full.started_at ?? null,
      finishedAt: full.finished_at ?? full.closed_at ?? null,
      eta: full.eta ?? null,
      owner: full.owner ?? null,
      assignee: full.assignee ?? null,
      blockedReason: full.blocked_reason ?? null,
      branch: full.branch ?? null,
      description: full.description || null,
      leasePrincipal: worker?.principal ?? null,
      leaseThreadLink: worker?.t3_thread_link ?? null,
      leaseId: null,
      environmentId,
      environment_id: environmentId,
      declaredEnvs,
      hasConflictingEnvs,
      ...(chatKey ? { chatKey, chat_key: chatKey } : {}),
      ...(threadKey ? { threadKey, thread_key: threadKey } : {}),
      progress: full.progress ?? worker?.progress ?? null,
      project: full.project || project || null,
      project_key: full.project || project || null,
      model: worker?.model ?? null,
      provider: worker?.provider ?? null,
      runtimeLabel: worker?.runtime_label ?? null,
      hasActiveLease: workerActive,
      leaseHeartbeatAt: worker?.last_heartbeat_at ?? null,
      agentSessionId: worker?.agent_session_id ?? null,
      started_at: full.started_at ?? null,
      updated_at: full.updated_at ?? "",
      ...extractLiveActivityFields(full, null, worker, null),
    });
  }

  for (const worker of Array.isArray(workers) ? workers : []) {
    if (!worker || worker.staleness?.is_stale) continue;
    if (worker.issue_id && seen.has(worker.issue_id)) continue;
    const workerId = worker.issue_id ?? `worker-${worker.agent_session_id ?? worker.principal}`;
    if (seen.has(workerId)) continue;
    seen.add(workerId);
    const cleanSessionRef =
      worker.agent_session_id && !isOpaqueThreadId(worker.agent_session_id)
        ? worker.agent_session_id
        : null;
    const cleanWorkerRef =
      worker.issue_ref
      ?? sanitizeAgentLabel(worker.principal)
      ?? cleanSessionRef
      ?? (!workerId.startsWith("worker-") && !isOpaqueThreadId(workerId) ? workerId : "");
    const declaredEnvs = collectDeclaredEnvs(worker);
    const hasConflictingEnvs = declaredEnvs.length > 1;
    const environmentId = declaredEnvs.length === 1 ? declaredEnvs[0] : null;
    const chatKey = pickScopedField(["chat_key", "chatKey"], worker);
    const threadKey = pickScopedField(["thread_key", "threadKey"], worker);
    items.push({
      id: workerId,
      ref: cleanWorkerRef,
      parentId: null,
      title:
        worker.issue_title?.trim()
        || resolveAgentDisplayLabel(worker.runtime_label, worker.principal, worker.model, worker.provider)
        || project
        || "Running session",
      status: worker.issue_status ?? "in_progress",
      priority: "p1",
      updatedAt: "",
      startedAt: null,
      finishedAt: null,
      eta: null,
      owner: worker.principal ?? null,
      assignee: worker.principal ?? null,
      blockedReason: null,
      branch: null,
      description: null,
      leasePrincipal: worker.principal ?? null,
      leaseThreadLink: worker.t3_thread_link ?? null,
      leaseId: null,
      environmentId,
      environment_id: environmentId,
      declaredEnvs,
      hasConflictingEnvs,
      ...(chatKey ? { chatKey, chat_key: chatKey } : {}),
      ...(threadKey ? { threadKey, thread_key: threadKey } : {}),
      progress: worker.progress ?? null,
      project: project ?? null,
      project_key: project ?? null,
      model: worker.model ?? null,
      provider: worker.provider ?? null,
      runtimeLabel: worker.runtime_label ?? null,
      hasActiveLease: true,
      leaseHeartbeatAt: worker.last_heartbeat_at ?? null,
      agentSessionId: worker.agent_session_id ?? null,
      started_at: null,
      updated_at: "",
      ...extractLiveActivityFields(null, null, worker, null),
    });
  }

  return items;
}

/**
 * Select only genuinely running tasks or active agent leases, sorted identically
 * to Momento's `selectFeedTasks`.
 */
export function selectFeedTasks(items = []) {
  const running = (Array.isArray(items) ? items : []).filter((item) => isRunningTask(item));
  return [...running].sort((a, b) => {
    const aRunning = RUNNING_TASK_STATUSES.has(String(a.status ?? "").toLowerCase()) ? 0 : 1;
    const bRunning = RUNNING_TASK_STATUSES.has(String(b.status ?? "").toLowerCase()) ? 0 : 1;
    if (aRunning !== bRunning) return aRunning - bRunning;
    const prioDiff = priorityRank(a.priority) - priorityRank(b.priority);
    if (prioDiff !== 0) return prioDiff;
    const updatedDiff = String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? ""));
    if (updatedDiff !== 0) return updatedDiff;
    const sessionDiff = String(a.agentSessionId ?? a.id ?? "").localeCompare(String(b.agentSessionId ?? b.id ?? ""));
    if (sessionDiff !== 0) return sessionDiff;
    return String(a.id ?? "").localeCompare(String(b.id ?? ""));
  });
}

function extractCanonicalThreadIdFromLink(href) {
  const safe = safeThreadUrl(href);
  if (!safe) return null;
  const scoped = parseScopedThreadId(safe);
  if (scoped?.threadId) {
    return scoped.envId ? `${scoped.envId}:${scoped.threadId}` : scoped.threadId;
  }
  return null;
}

/**
 * Filter project items strictly to the current thread and its descendant task tree,
 * matching Momento's `scopeItemsToThreadTree`.
 */
export function scopeItemsToThreadTree(items = [], {
  threadId = null,
  chatKey = null,
  environmentId = null,
  subtaskThreadKeys = [],
} = {}) {
  const seedRaw = [
    threadId,
    chatKey,
    ...(Array.isArray(subtaskThreadKeys) || subtaskThreadKeys instanceof Set ? [...subtaskThreadKeys] : []),
  ];
  const seedRefs = collectParsedThreadRefs(seedRaw, environmentId);
  if (seedRefs.length === 0) {
    return { items: [], treeIssueIds: [], activeTreeIssueIds: [], treeThreadKeys: [] };
  }

  const matchedIds = new Set();
  const matchedProjectsById = new Map();
  const matchedRefsByProject = new Map();
  const treeThreads = new Set();
  for (const ref of seedRefs) {
    treeThreads.add(ref.full);
  }

  const normProj = (p) => (typeof p === "string" ? p.trim().toLowerCase() : "");

  const cleanEnv = typeof environmentId === "string" && environmentId.trim() ? environmentId.trim() : null;
  const parsedCtxChat = parseScopedThreadId(chatKey);
  const parsedCtxThread = parseScopedThreadId(threadId);
  const ctxEnv = cleanEnv ?? parsedCtxChat?.envId ?? parsedCtxThread?.envId ?? null;

  const isItemEnvAllowed = (item) => {
    if (!item || typeof item !== "object") return false;
    if (item.hasConflictingEnvs === true || item.environmentConflict === true) return false;
    const itemEnvs = new Set();
    const addEnv = (val) => {
      if (typeof val === "string" && val.trim()) {
        itemEnvs.add(val.trim());
      }
    };
    if (Array.isArray(item.declaredEnvs)) {
      for (const envVal of item.declaredEnvs) addEnv(envVal);
    }
    if (Array.isArray(item.declared_envs)) {
      for (const envVal of item.declared_envs) addEnv(envVal);
    }
    for (const envVal of [
      item.environmentId,
      item.environment_id,
      item.host_context?.environment_id,
      item.host_context?.environmentId,
      item.lease?.environment_id,
      item.lease?.environmentId,
    ]) {
      addEnv(envVal);
    }
    for (const scoped of [
      item.leaseThreadLink,
      item.lease_thread_link,
      item.thread_link,
      item.threadLink,
      item.lease?.t3_thread_link,
      item.lease?.thread_link,
      item.agentSessionId,
      item.agent_session_id,
      item.lease?.agent_session_id,
      item.chatKey,
      item.chat_key,
      item.threadKey,
      item.thread_key,
      item.host_context?.chat_key,
      item.host_context?.chatKey,
      item.host_context?.thread_key,
      item.host_context?.threadKey,
    ]) {
      const parsed = parseScopedThreadId(scoped);
      if (parsed?.envId) itemEnvs.add(parsed.envId);
    }
    // Reject items with conflicting environment identifiers or a foreign environment.
    if (itemEnvs.size > 1) return false;
    if (ctxEnv && itemEnvs.size === 1 && !itemEnvs.has(ctxEnv)) return false;
    return true;
  };

  const addItem = (item) => {
    if (!isItemEnvAllowed(item)) return false;
    if (matchedIds.has(item.id)) return false;
    matchedIds.add(item.id);
    const pKey = normProj(item.project ?? item.project_key);
    matchedProjectsById.set(item.id, pKey);
    const trimmedRef = typeof item.ref === "string" ? item.ref.trim() : "";
    if (trimmedRef) {
      let refs = matchedRefsByProject.get(pKey);
      if (!refs) {
        refs = new Set();
        matchedRefsByProject.set(pKey, refs);
      }
      refs.add(trimmedRef);
    }
    const linkThreadId = extractCanonicalThreadIdFromLink(item.leaseThreadLink);
    if (linkThreadId) expandThreadCandidate(linkThreadId, treeThreads);
    const safeLink = safeThreadUrl(item.leaseThreadLink);
    if (safeLink) expandThreadCandidate(safeLink, treeThreads);
    if (typeof item.agentSessionId === "string" && item.agentSessionId.trim()) {
      expandThreadCandidate(item.agentSessionId.trim(), treeThreads);
    }
    return true;
  };

  for (const item of items) {
    if (!item?.id) continue;
    if (!isItemEnvAllowed(item)) continue;

    const rawItemThreads = [];
    const linkThreadId = extractCanonicalThreadIdFromLink(item.leaseThreadLink);
    if (linkThreadId) rawItemThreads.push(linkThreadId);
    const safeLink = safeThreadUrl(item.leaseThreadLink);
    if (safeLink) rawItemThreads.push(safeLink);
    if (typeof item.agentSessionId === "string" && item.agentSessionId.trim()) {
      rawItemThreads.push(item.agentSessionId.trim());
    }
    const chatKeyVal = item.chatKey ?? item.chat_key;
    if (typeof chatKeyVal === "string" && chatKeyVal.trim()) {
      rawItemThreads.push(chatKeyVal.trim());
    }
    const threadKeyVal = item.threadKey ?? item.thread_key;
    if (typeof threadKeyVal === "string" && threadKeyVal.trim()) {
      rawItemThreads.push(threadKeyVal.trim());
    }
    const explicitItemEnv =
      (typeof item.environmentId === "string" && item.environmentId.trim())
      || (typeof item.environment_id === "string" && item.environment_id.trim())
      || collectParsedThreadRefs(rawItemThreads).find((ref) => ref.env)?.env
      || null;
    const itemRefs = collectParsedThreadRefs(rawItemThreads, explicitItemEnv);
    if (anyThreadRefsMatch(seedRefs, itemRefs)) {
      addItem(item);
    }
  }

  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const item of items) {
      if (!item?.id || matchedIds.has(item.id)) continue;
      if (!isItemEnvAllowed(item)) continue;
      const itemProject = normProj(item.project ?? item.project_key);
      let matchesParentId = false;
      if (item.parentId && matchedIds.has(item.parentId)) {
        const parentProject = matchedProjectsById.get(item.parentId) ?? "";
        matchesParentId = !itemProject || !parentProject || itemProject === parentProject;
      }
      let matchesParentRef = false;
      const ref = typeof item.ref === "string" ? item.ref.trim() : "";
      if (!matchesParentId && ref) {
        const projectRefs = matchedRefsByProject.get(itemProject);
        if (projectRefs) {
          for (const parentRef of projectRefs) {
            if (ref.startsWith(`${parentRef}.`)) {
              matchesParentRef = true;
              break;
            }
          }
        }
      }
      if (matchesParentId || matchesParentRef) {
        if (addItem(item)) expanded = true;
      }
    }
  }

  const scoped = items.filter((item) => item?.id && matchedIds.has(item.id));
  const activeTreeIssueIds = scoped
    .filter((item) => !INACTIVE_TASK_STATUSES.has(String(item.status ?? "").toLowerCase()))
    .map((item) => item.id);

  return {
    items: scoped,
    treeIssueIds: Array.from(matchedIds),
    activeTreeIssueIds,
    treeThreadKeys: Array.from(treeThreads),
  };
}

/**
 * Compute task duration in milliseconds without falling back to `updated_at`
 * (matching Momento's `computeTaskDurationMs` so non-started/inbox items omit elapsed time).
 */
export function computeTaskDurationMs(item, nowMs = Date.now()) {
  if (!item || typeof item !== "object") return null;
  const status = typeof item.status === "string" ? item.status.trim().toLowerCase() : "";
  const startRaw = item.startedAt ?? item.started_at ?? null;
  const finishRaw = item.finishedAt ?? item.finished_at ?? item.closed_at ?? null;
  const parseTs = (ts) => {
    if (typeof ts !== "string" || !ts.trim()) return null;
    const ms = Date.parse(ts);
    return Number.isFinite(ms) ? ms : null;
  };
  if (INACTIVE_TASK_STATUSES.has(status)) {
    const startMs = parseTs(startRaw);
    const finishMs = parseTs(finishRaw);
    if (startMs === null || finishMs === null || finishMs < startMs) return null;
    return finishMs - startMs;
  }
  if (RUNNING_TASK_STATUSES.has(status)) {
    const startMs = parseTs(startRaw);
    if (startMs === null) return null;
    return Math.max(0, nowMs - startMs);
  }
  return null;
}

/** Format a duration in milliseconds using Momento's compact 1 to 2 unit notation. */
export function formatElapsedDurationMs(spanMs) {
  if (!Number.isFinite(spanMs) || spanMs < 0) return null;
  const totalSeconds = Math.floor(spanMs / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  if (totalSeconds < 3_600) {
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }
  if (totalSeconds < 86_400) {
    const h = Math.floor(totalSeconds / 3_600);
    const m = Math.floor((totalSeconds % 3_600) / 60);
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  if (totalSeconds < 604_800) {
    const d = Math.floor(totalSeconds / 86_400);
    const h = Math.floor((totalSeconds % 86_400) / 3_600);
    return h > 0 ? `${d}d ${h}h` : `${d}d`;
  }
  if (totalSeconds < 2_592_000) {
    const w = Math.floor(totalSeconds / 604_800);
    const d = Math.floor((totalSeconds % 604_800) / 86_400);
    return d > 0 ? `${w}w ${d}d` : `${w}w`;
  }
  if (totalSeconds < 31_536_000) {
    const rawMonths = Math.floor(totalSeconds / 2_592_000);
    if (rawMonths >= 12) return "11mo 4w";
    const w = Math.floor((totalSeconds % 2_592_000) / 604_800);
    return w > 0 ? `${rawMonths}mo ${w}w` : `${rawMonths}mo`;
  }
  const y = Math.floor(totalSeconds / 31_536_000);
  const mo = Math.min(11, Math.floor((totalSeconds % 31_536_000) / 2_592_000));
  return mo > 0 ? `${y}y ${mo}mo` : `${y}y`;
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

export const MAX_ANSWERS_BYTES_DEFAULT = 32768;
export const MAX_ANSWERS_BYTES_MARKDOWN_REVIEW = 196608;
export const MAX_MARKDOWN_REVIEW_CONTENT_BYTES = 65536;
export const MAX_ADR_CONTENT_BYTES = 131072;
export const FETCH_KEEPALIVE_MAX_BYTES = 65536;
export const MAX_MARKDOWN_REVIEW_COMMENTS = 100;
export const MAX_MARKDOWN_REVIEW_QUOTE_CHARS = 2000;
export const MAX_MARKDOWN_REVIEW_COMMENT_CHARS = 4000;
export const MAX_MARKDOWN_REVIEW_CONTEXT_CHARS = 120;
export const MAX_MARKDOWN_REVIEW_ID_CHARS = 64;
export const GENERAL_COMMENT_QUOTE = "General comment";

/**
 * Keep Momento question records as structured data while normalising the
 * container object. In particular, `created_at` must survive REST pagination,
 * cache reads, and callers that add their own fields to a question record.
 */
export function normalizeMomentoQuestion(question) {
  if (!question || typeof question !== "object" || Array.isArray(question)) return question;
  return { ...question };
}

const SHARED_TEXT_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;

/**
 * Count UTF-8 encoded byte length of a string.
 */
export function utf8ByteLength(value) {
  const str = typeof value === "string" ? value : String(value ?? "");
  if (SHARED_TEXT_ENCODER) return SHARED_TEXT_ENCODER.encode(str).length;
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.codePointAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code <= 0xffff) bytes += 3;
    else {
      bytes += 4;
      i += 1;
    }
  }
  return bytes;
}

/**
 * Count Unicode scalar values (code points), matching Rust `str::chars().count()`.
 */
export function unicodeCharCount(value) {
  return Array.from(typeof value === "string" ? value : String(value ?? "")).length;
}

/**
 * Clamp a string to at most `maxChars` Unicode scalar values without splitting surrogate pairs.
 */
export function sliceUnicodeChars(value, maxChars) {
  const str = typeof value === "string" ? value : String(value ?? "");
  const limit = Math.max(0, typeof maxChars === "number" && Number.isFinite(maxChars) ? Math.floor(maxChars) : 0);
  if (limit === 0 || !str) return "";
  const chars = Array.from(str);
  return chars.length <= limit ? str : chars.slice(0, limit).join("");
}

function isValidMarkdownReviewOffsetPair(startOffset, endOffset, maxOffset) {
  const hasStart = typeof startOffset === "number";
  const hasEnd = typeof endOffset === "number";
  if (hasStart && (!Number.isFinite(startOffset) || startOffset < 0 || startOffset > maxOffset)) {
    return false;
  }
  if (hasEnd && (!Number.isFinite(endOffset) || endOffset < 0 || endOffset > maxOffset)) {
    return false;
  }
  if (hasStart && hasEnd && startOffset > endOffset) {
    return false;
  }
  return true;
}

/**
 * Strip invalid or out-of-bounds UTF-16 offsets from markdown review comments while
 * preserving quote, comment body, and surrounding context (ADR 0041).
 */
export function sanitizeMarkdownReviewCommentOffsets(comments, maxOffset) {
  if (!Array.isArray(comments) || comments.length === 0) return [];
  const limit = Math.max(0, typeof maxOffset === "number" && Number.isFinite(maxOffset) ? maxOffset : 0);
  let changed = false;
  const next = [];
  for (const item of comments) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (typeof item.id !== "string" || typeof item.quote !== "string" || typeof item.comment !== "string") continue;
    const hasStart = item.start_offset !== undefined && item.start_offset !== null;
    const hasEnd = item.end_offset !== undefined && item.end_offset !== null;
    if ((!hasStart && !hasEnd) || isValidMarkdownReviewOffsetPair(item.start_offset, item.end_offset, limit)) {
      next.push(item);
      continue;
    }
    changed = true;
    const cleaned = {
      id: item.id,
      quote: item.quote,
      comment: item.comment,
    };
    if (typeof item.prefix === "string") cleaned.prefix = item.prefix;
    if (typeof item.suffix === "string") cleaned.suffix = item.suffix;
    next.push(cleaned);
  }
  return changed ? next : comments;
}

function parseSavedMarkdownReview(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const editedContent = typeof raw.edited_content === "string" ? raw.edited_content : undefined;
  const comments = [];
  if (Array.isArray(raw.comments)) {
    for (const item of raw.comments) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      if (typeof item.id !== "string" || typeof item.quote !== "string" || typeof item.comment !== "string") continue;
      const entry = {
        id: item.id,
        quote: item.quote,
        comment: item.comment,
      };
      if (typeof item.prefix === "string") entry.prefix = item.prefix;
      if (typeof item.suffix === "string") entry.suffix = item.suffix;
      if (typeof item.start_offset === "number" && Number.isFinite(item.start_offset)) {
        entry.start_offset = item.start_offset;
      }
      if (typeof item.end_offset === "number" && Number.isFinite(item.end_offset)) {
        entry.end_offset = item.end_offset;
      }
      comments.push(entry);
    }
  }
  if (editedContent === undefined && comments.length === 0) return undefined;
  const result = { comments };
  if (editedContent !== undefined) result.editedContent = editedContent;
  return result;
}

/**
 * True when a prompt defines a valid `markdown_review` specification (ADR 0041).
 */
export function promptHasMarkdownReview(prompt) {
  return Boolean(
    prompt
    && typeof prompt === "object"
    && prompt.markdown_review
    && typeof prompt.markdown_review === "object"
    && !Array.isArray(prompt.markdown_review)
    && typeof prompt.markdown_review.content === "string",
  );
}

/**
 * True when any prompt in a question defines a `markdown_review` specification (ADR 0041).
 */
export function questionHasMarkdownReview(question) {
  const prompts = Array.isArray(question?.prompts) ? question.prompts : [];
  return prompts.some(promptHasMarkdownReview);
}

/**
 * Build the wire `markdown_review` answer/draft payload for a single prompt (ADR 0041).
 * Returns `undefined` when there are no edits and no inline comments.
 */
export function buildMarkdownReviewPayload(prompt, promptDraft) {
  if (!promptHasMarkdownReview(prompt)) return undefined;
  const spec = prompt.markdown_review;
  const review = promptDraft?.markdownReview;
  if (!review || typeof review !== "object" || Array.isArray(review)) return undefined;
  const allowEdit = spec.allow_edit !== false;
  const allowComments = spec.allow_comments !== false;
  const isModified = allowEdit && typeof review.editedContent === "string" && review.editedContent !== spec.content;
  const maxOffset = Math.max(
    spec.content.length,
    isModified ? review.editedContent.length : 0,
  );
  const rawComments = allowComments && Array.isArray(review.comments) ? review.comments : [];
  const comments = rawComments.length > 0
    ? sanitizeMarkdownReviewCommentOffsets(rawComments, maxOffset)
    : [];
  if (!isModified && comments.length === 0) return undefined;
  const payload = {};
  if (isModified) payload.edited_content = review.editedContent;
  if (comments.length > 0) payload.comments = comments;
  return payload;
}

/**
 * True when a prompt draft has modified markdown content or at least one inline comment.
 */
export function hasMarkdownReviewDraftContent(prompt, promptDraft) {
  return buildMarkdownReviewPayload(prompt, promptDraft) !== undefined;
}

/**
 * Build structured `{ answers }` payload for `POST /api/v1/questions/{id}/answer`
 * matching Momento's `buildStructuredAnswers` (including ADR 0041 `markdown_review`).
 */
export function buildStructuredAnswers(question, drafts = {}) {
  const answers = {};
  const prompts = Array.isArray(question?.prompts) ? question.prompts : [];
  for (const prompt of prompts) {
    if (!prompt || typeof prompt.id !== "string") continue;
    const draft = drafts[prompt.id] ?? { selectedOptionIds: [], freeText: "" };
    const selectedIds = Array.isArray(draft.selectedOptionIds)
      ? draft.selectedOptionIds.filter((id) => typeof id === "string" && id.trim())
      : [];
    const optionsById = new Map(
      (Array.isArray(prompt.options) ? prompt.options : []).map((opt) => [opt.id, opt.label]),
    );
    const entry = {
      selected_option_ids: [...selectedIds],
      selected_labels: selectedIds.map((id) => optionsById.get(id) ?? id),
    };
    const allowFreeText = prompt.allow_free_text !== false;
    const hasOptions = Array.isArray(prompt.options) && prompt.options.length > 0;
    const allowNote = allowFreeText || hasOptions;
    const trimmedText = allowNote && typeof draft.freeText === "string" ? draft.freeText.trim() : "";
    if (trimmedText) {
      entry.free_text = trimmedText;
    }
    const markdownReview = buildMarkdownReviewPayload(prompt, draft);
    if (markdownReview) {
      entry.markdown_review = markdownReview;
    }
    answers[prompt.id] = entry;
  }
  return answers;
}

/**
 * Build a single prompt's server-side draft payload for `PUT /api/v1/questions/{id}/draft`.
 * Returns `null` when the prompt has no selected options, no non-empty free text, and no
 * markdown review edits or comments so `merge: true` deletes that prompt's draft on the server.
 */
export function buildPromptDraftPayload(prompt, promptDraft) {
  if (!prompt || typeof prompt.id !== "string") return null;
  const rawSelected = Array.isArray(promptDraft?.selectedOptionIds)
    ? promptDraft.selectedOptionIds
    : [];
  const seen = new Set();
  const selectedIds = [];
  for (const id of rawSelected) {
    if (typeof id === "string" && id.trim() && !seen.has(id)) {
      seen.add(id);
      selectedIds.push(id);
    }
  }
  const allowFreeText = prompt.allow_free_text !== false;
  const hasOptions = Array.isArray(prompt.options) && prompt.options.length > 0;
  const allowNote = allowFreeText || hasOptions;
  const trimmedText = allowNote && typeof promptDraft?.freeText === "string"
    ? promptDraft.freeText.trim()
    : "";
  const markdownReview = buildMarkdownReviewPayload(prompt, promptDraft);
  if (selectedIds.length === 0 && !trimmedText && !markdownReview) {
    return null;
  }
  const optionsById = new Map(
    (Array.isArray(prompt.options) ? prompt.options : []).map((opt) => [opt.id, opt.label]),
  );
  const payload = {
    selected_option_ids: selectedIds,
    selected_labels: selectedIds.map((id) => optionsById.get(id) ?? id),
  };
  if (trimmedText) {
    payload.free_text = trimmedText;
  }
  if (markdownReview) {
    payload.markdown_review = markdownReview;
  }
  return payload;
}

/**
 * Hydrate local per-prompt draft state from a Momento question's `draft_answers` map.
 * Unknown/stale option IDs are filtered out when `prompt.options` is provided, and
 * single-select prompts are clamped to at most one selected option.
 */
export function hydrateDraftsFromQuestion(question) {
  const drafts = {};
  const prompts = Array.isArray(question?.prompts) ? question.prompts : [];
  const serverDrafts = (
    question?.draft_answers
    && typeof question.draft_answers === "object"
    && !Array.isArray(question.draft_answers)
  )
    ? question.draft_answers
    : null;

  for (const prompt of prompts) {
    if (!prompt || typeof prompt.id !== "string") continue;
    const raw = serverDrafts ? serverDrafts[prompt.id] : null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      drafts[prompt.id] = { selectedOptionIds: [], freeText: "" };
      continue;
    }
    const rawIds = Array.isArray(raw.selected_option_ids)
      ? raw.selected_option_ids
      : (Array.isArray(raw.selectedOptionIds) ? raw.selectedOptionIds : []);
    const options = Array.isArray(prompt.options) ? prompt.options : [];
    const validOptionIds = options.length > 0
      ? new Set(options.map((opt) => opt?.id).filter((id) => typeof id === "string"))
      : null;
    const seen = new Set();
    let selectedOptionIds = [];
    for (const id of rawIds) {
      if (typeof id !== "string" || !id.trim() || seen.has(id)) continue;
      if (validOptionIds && !validOptionIds.has(id)) continue;
      seen.add(id);
      selectedOptionIds.push(id);
    }
    if (!prompt.multi_select && selectedOptionIds.length > 1) {
      selectedOptionIds = selectedOptionIds.slice(0, 1);
    }
    const allowFreeText = prompt.allow_free_text !== false;
    const hasOptions = options.length > 0;
    const allowNote = allowFreeText || hasOptions;
    const rawFreeText = typeof raw.free_text === "string"
      ? raw.free_text
      : (typeof raw.freeText === "string" ? raw.freeText : "");
    const markdownReview = parseSavedMarkdownReview(raw.markdown_review);
    const entry = {
      selectedOptionIds,
      freeText: allowNote ? rawFreeText : "",
    };
    if (markdownReview) {
      entry.markdownReview = markdownReview;
    }
    drafts[prompt.id] = entry;
  }
  return drafts;
}

function validateMarkdownReviewEditedContent(prompt, promptDraft) {
  if (!promptHasMarkdownReview(prompt)) return null;
  const spec = prompt.markdown_review;
  const allowEdit = spec.allow_edit !== false;
  if (allowEdit) {
    const editedContent = promptDraft?.markdownReview?.editedContent;
    if (typeof editedContent === "string" && editedContent !== spec.content) {
      const maxBytes = typeof spec.max_content_bytes === "number" && Number.isFinite(spec.max_content_bytes) && spec.max_content_bytes > 0
        ? Math.floor(spec.max_content_bytes)
        : MAX_MARKDOWN_REVIEW_CONTENT_BYTES;
      const actualBytes = utf8ByteLength(editedContent);
      if (actualBytes > maxBytes) {
        return `Edited markdown exceeds the ${maxBytes.toLocaleString("en-US")}-byte limit (${actualBytes.toLocaleString("en-US")} bytes). Shorten the document before saving or submitting.`;
      }
    }
  }
  const comments = Array.isArray(promptDraft?.markdownReview?.comments) ? promptDraft.markdownReview.comments : [];
  for (const item of comments) {
    if (typeof item?.comment !== "string") continue;
    const charCount = unicodeCharCount(item.comment);
    if (charCount > MAX_MARKDOWN_REVIEW_COMMENT_CHARS) {
      return `Comment exceeds the ${MAX_MARKDOWN_REVIEW_COMMENT_CHARS.toLocaleString("en-US")}-character limit (${charCount.toLocaleString("en-US")} characters). Shorten the comment before submitting.`;
    }
  }
  return null;
}

/**
 * Validate that every prompt in a question has at least one option selected,
 * non-empty free text, a markdown review edit / inline comment (ADR 0041),
 * or (when `options.hasAttachments` is true) a ready attachment on the question,
 * and that edited markdown content does not exceed the UTF-8 byte limit.
 */
export function validateQuestionDrafts(question, drafts = {}, options = {}) {
  const prompts = Array.isArray(question?.prompts) ? question.prompts : [];
  if (prompts.length === 0) {
    return { valid: false, error: "Question has no prompts to answer." };
  }
  const hasAttachments = Boolean(options?.hasAttachments);
  for (const prompt of prompts) {
    const draft = drafts[prompt.id];
    const sizeError = validateMarkdownReviewEditedContent(prompt, draft);
    if (sizeError) {
      return { valid: false, error: sizeError };
    }
    const hasSelection = Array.isArray(draft?.selectedOptionIds) && draft.selectedOptionIds.length > 0;
    const hasFreeText = typeof draft?.freeText === "string" && draft.freeText.trim().length > 0;
    const hasReview = hasMarkdownReviewDraftContent(prompt, draft);
    if (prompt.required !== false && !hasSelection && !hasFreeText && !hasReview && !hasAttachments) {
      return {
        valid: false,
        error: "Select an option or enter a reply for each prompt before submitting.",
      };
    }
  }
  return { valid: true };
}

export const DEFAULT_DURATION_STOPS_SECS = Object.freeze([
  300, 600, 900, 1200, 1800, 2700, 3600,
  5400, 7200, 10800, 14400, 21600, 28800, 43200, 86400,
]);

function toPositiveSafeInt(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const rounded = Math.round(value);
  return Number.isSafeInteger(rounded) && rounded > 0 ? rounded : null;
}

/**
 * Resolve a Momento `duration_select` approval control against the real contract:
 * `{ id, type: "duration_select", label, options_secs[], requested_secs, min_secs, max_secs, allow_custom = false }`.
 *
 * When `allow_custom !== true`, slider stops are strictly `options_secs` (filtered to bounds).
 * When `allow_custom === true`, `options_secs` are merged with `DEFAULT_DURATION_STOPS_SECS` and `requested_secs`.
 */
export function resolveDurationControlSpec(control) {
  if (control?.type !== "duration_select" || !validDurationFields(control)) return null;

  const allowCustom = control.allow_custom === true;
  const label = typeof control.label === "string" && control.label.trim()
    ? control.label.trim()
    : "Time limit";

  const requestedSecs = toPositiveSafeInt(control.requested_secs)
    ?? toPositiveSafeInt(control.default_secs)
    ?? (toPositiveSafeInt(control.requested_minutes) ? toPositiveSafeInt(control.requested_minutes * 60) : null)
    ?? (toPositiveSafeInt(control.default_minutes) ? toPositiveSafeInt(control.default_minutes * 60) : null)
    ?? (toPositiveSafeInt(control.duration_minutes) ? toPositiveSafeInt(control.duration_minutes * 60) : null)
    ?? 900;

  const explicitMinSecs = toPositiveSafeInt(control.min_secs)
    ?? (typeof control.min_minutes === "number" && Number.isFinite(control.min_minutes) && control.min_minutes > 0
      ? toPositiveSafeInt(control.min_minutes * 60) : null);

  const explicitMaxSecs = toPositiveSafeInt(control.max_secs)
    ?? (typeof control.max_minutes === "number" && Number.isFinite(control.max_minutes) && control.max_minutes > 0
      ? toPositiveSafeInt(control.max_minutes * 60) : null);

  const optionStops = [];
  if (Array.isArray(control.options_secs)) {
    for (const item of control.options_secs) {
      const s = toPositiveSafeInt(item);
      if (s !== null) optionStops.push(s);
    }
  } else {
    const legacyLists = [control.options, control.presets];
    for (const list of legacyLists) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (typeof item === "number") {
          const s = toPositiveSafeInt(item);
          if (s !== null) optionStops.push(s);
        } else if (item && typeof item === "object") {
          const s = toPositiveSafeInt(item.secs)
            ?? toPositiveSafeInt(item.seconds)
            ?? toPositiveSafeInt(item.value)
            ?? (typeof item.minutes === "number" && Number.isFinite(item.minutes) && item.minutes > 0
              ? toPositiveSafeInt(item.minutes * 60) : null);
          if (s !== null) optionStops.push(s);
        }
      }
    }
  }

  let rawStops;
  if (allowCustom) {
    rawStops = [...DEFAULT_DURATION_STOPS_SECS, requestedSecs, ...optionStops];
    if (explicitMinSecs != null) rawStops.push(explicitMinSecs);
    if (explicitMaxSecs != null) rawStops.push(explicitMaxSecs);
  } else {
    rawStops = optionStops.length > 0 ? [...optionStops] : [requestedSecs];
  }

  const filtered = rawStops.filter((s) => {
    if (explicitMinSecs != null && s < explicitMinSecs) return false;
    if (explicitMaxSecs != null && s > explicitMaxSecs) return false;
    return true;
  });

  const uniqueSorted = [...new Set(filtered.length > 0 ? filtered : (allowCustom ? [requestedSecs] : optionStops.length > 0 ? optionStops : [requestedSecs]))].sort((a, b) => a - b);
  const sliderMinSecs = uniqueSorted[0];
  const sliderMaxSecs = uniqueSorted[uniqueSorted.length - 1];
  const minSecs = explicitMinSecs ?? (allowCustom ? Math.min(60, sliderMinSecs) : sliderMinSecs);
  const maxSecs = explicitMaxSecs ?? (allowCustom ? null : sliderMaxSecs);
  if (maxSecs !== null && minSecs > maxSecs) return null;

  return {
    label,
    allowCustom,
    requestedSecs,
    stops: uniqueSorted,
    sliderMinSecs,
    sliderMaxSecs,
    minSecs,
    maxSecs,
  };
}

function deriveMemoryStepBytes(rangeBytes) {
  const mib = 1024 ** 2;
  const gib = 1024 ** 3;
  if (rangeBytes >= 64 * gib) return gib;
  if (rangeBytes >= 16 * gib) return 512 * mib;
  if (rangeBytes >= 4 * gib) return 256 * mib;
  if (rangeBytes >= 2 * gib) return 128 * mib;
  if (rangeBytes >= 512 * mib) return 64 * mib;
  if (rangeBytes >= 64 * mib) return 16 * mib;
  if (rangeBytes >= mib) return mib;
  if (rangeBytes >= 1024) return 1024;
  return 1;
}

function deriveCpuStepMilli(rangeMilli) {
  if (rangeMilli >= 8000) return 500;
  if (rangeMilli >= 2000) return 250;
  if (rangeMilli >= 500) return 100;
  if (rangeMilli >= 100) return 50;
  return 1;
}

function buildLinearRangeStops(minVal, maxVal, stepVal, requestedVal, maxStops = 512) {
  const positiveMin = Math.max(1, minVal);
  const stops = new Set();
  if (requestedVal >= positiveMin && requestedVal <= maxVal) stops.add(requestedVal);
  if (maxVal >= positiveMin) stops.add(maxVal);
  if (minVal > 0 && minVal <= maxVal) stops.add(minVal);
  const effectiveStep = stepVal > 0 ? stepVal : 1;
  const span = Math.max(0, maxVal - positiveMin);
  const count = span > 0 ? Math.ceil(span / effectiveStep) : 0;
  const stride = count > maxStops ? Math.ceil(count / maxStops) : 1;
  const actualStep = effectiveStep * stride;
  if (span > 0) {
    const origin = Math.max(0, minVal);
    for (let v = origin + actualStep; v < maxVal; v += actualStep) {
      if (v >= positiveMin && v > 0) stops.add(v);
      if (stops.size > maxStops + 4) break;
    }
  }
  const sorted = [...stops].filter((v) => Number.isSafeInteger(v) && v > 0 && v <= maxVal).sort((a, b) => a - b);
  return sorted.length > 0 ? sorted : [requestedVal];
}

function parsePositiveOverrideInBounds(value, min, max) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const rounded = Math.round(value);
  if (!Number.isSafeInteger(rounded) || rounded <= 0) return null;
  if (min != null && rounded < min) return null;
  if (max != null && rounded > max) return null;
  return rounded;
}

function validOptionalPositiveInt(value) {
  return value === undefined || value === null || positiveSafeInt(value);
}

/**
 * Resolve a Momento `memory_slider` approval control.
 * Supports `{ id, type: "memory_slider", label, requested_bytes, min_bytes, max_bytes, step_bytes, options_bytes[], allow_custom }`.
 */
export function resolveMemoryControlSpec(control) {
  if (control?.type !== "memory_slider" || !isRecord(control)) return null;
  if (!optionalText(control.id) || !optionalText(control.label)) return null;
  if (!optionalBoolean(control.allow_custom)) return null;
  if (!validResourceRequest(control.requested_bytes, control.min_bytes, control.max_bytes)) return null;
  if (!validOptionalPositiveInt(control.step_bytes)) return null;
  if (!optionalList(control.options_bytes, positiveSafeInt)) return null;

  const requestedBytes = control.requested_bytes;
  const allowCustom = control.allow_custom === true;
  const label = typeof control.label === "string" && control.label.trim()
    ? control.label.trim()
    : "Memory limit";

  const rawOptionList = Array.isArray(control.options_bytes) ? control.options_bytes : [];
  const optionMin = rawOptionList.length > 0 ? Math.min(...rawOptionList) : requestedBytes;
  const optionMax = rawOptionList.length > 0 ? Math.max(...rawOptionList) : requestedBytes;
  const hasExplicitMin = control.min_bytes !== undefined;
  const hasExplicitMax = control.max_bytes !== undefined;
  const minBytes = hasExplicitMin
    ? control.min_bytes
    : Math.max(1, Math.min(requestedBytes, optionMin, Math.floor(requestedBytes / 2)));
  const maxBytes = hasExplicitMax
    ? control.max_bytes
    : Math.max(
      optionMax,
      Number.isSafeInteger(requestedBytes * 2) ? requestedBytes * 2 : Number.MAX_SAFE_INTEGER,
    );
  if (minBytes > maxBytes) return null;

  const optionStops = rawOptionList.length > 0
    ? [...new Set(rawOptionList.filter((v) => v >= minBytes && v <= maxBytes && v > 0))].sort((a, b) => a - b)
    : [];

  let stops;
  let stepBytes;
  if (optionStops.length > 0) {
    const merged = allowCustom ? [...optionStops, requestedBytes] : optionStops;
    stops = [...new Set(merged.filter((v) => v >= minBytes && v <= maxBytes && v > 0))].sort((a, b) => a - b);
    stepBytes = control.step_bytes ?? deriveMemoryStepBytes(Math.max(0, maxBytes - minBytes));
  } else {
    stepBytes = control.step_bytes ?? deriveMemoryStepBytes(Math.max(0, maxBytes - minBytes));
    stops = buildLinearRangeStops(minBytes, maxBytes, stepBytes, requestedBytes);
  }
  if (!stops.includes(requestedBytes) && optionStops.length === 0) {
    stops = [...stops, requestedBytes].sort((a, b) => a - b);
  }

  return {
    label,
    allowCustom,
    requestedBytes,
    minBytes,
    maxBytes,
    stepBytes,
    hasOptions: optionStops.length > 0,
    stops,
    sliderMinBytes: stops[0],
    sliderMaxBytes: stops[stops.length - 1],
  };
}

/**
 * Resolve a Momento `cpu_slider` approval control.
 * Supports `{ id, type: "cpu_slider", label, requested_milli, min_milli, max_milli, step_milli, options_milli[], allow_custom }`
 * as well as legacy `requested_millis` / `min_millis` / `max_millis` / `step_millis` / `options_millis` aliases when consistent.
 */
export function resolveCpuControlSpec(control) {
  if (control?.type !== "cpu_slider" || !isRecord(control)) return null;
  if (!optionalText(control.id) || !optionalText(control.label)) return null;
  if (!optionalBoolean(control.allow_custom)) return null;

  const { min_milli: min = control.min_millis, max_milli: max = control.max_millis } = control;
  if (control.requested_millis !== undefined && control.requested_millis !== control.requested_milli) return null;
  if (control.min_millis !== undefined && control.min_millis !== min) return null;
  if (control.max_millis !== undefined && control.max_millis !== max) return null;
  if (!validResourceRequest(control.requested_milli, min, max)) return null;

  const stepRaw = control.step_milli !== undefined ? control.step_milli : control.step_millis;
  if (control.step_milli !== undefined && control.step_millis !== undefined && control.step_milli !== control.step_millis) {
    return null;
  }
  if (!validOptionalPositiveInt(stepRaw)) return null;

  const optsRaw = control.options_milli !== undefined ? control.options_milli : control.options_millis;
  if (!optionalList(control.options_milli, positiveSafeInt) || !optionalList(control.options_millis, positiveSafeInt)) {
    return null;
  }

  const requestedMilli = control.requested_milli;
  const allowCustom = control.allow_custom === true;
  const label = typeof control.label === "string" && control.label.trim()
    ? control.label.trim()
    : "CPU limit";

  const rawOptionList = Array.isArray(optsRaw) ? optsRaw : [];
  const optionMin = rawOptionList.length > 0 ? Math.min(...rawOptionList) : requestedMilli;
  const optionMax = rawOptionList.length > 0 ? Math.max(...rawOptionList) : requestedMilli;
  const hasExplicitMin = min !== undefined;
  const hasExplicitMax = max !== undefined;
  const minMilli = hasExplicitMin
    ? min
    : Math.max(1, Math.min(requestedMilli, optionMin, Math.floor(requestedMilli / 2)));
  const maxMilli = hasExplicitMax
    ? max
    : Math.max(
      optionMax,
      Number.isSafeInteger(requestedMilli * 2) ? requestedMilli * 2 : Number.MAX_SAFE_INTEGER,
    );
  if (minMilli > maxMilli) return null;

  const optionStops = rawOptionList.length > 0
    ? [...new Set(rawOptionList.filter((v) => v >= minMilli && v <= maxMilli && v > 0))].sort((a, b) => a - b)
    : [];

  let stops;
  let stepMilli;
  if (optionStops.length > 0) {
    const merged = allowCustom ? [...optionStops, requestedMilli] : optionStops;
    stops = [...new Set(merged.filter((v) => v >= minMilli && v <= maxMilli && v > 0))].sort((a, b) => a - b);
    stepMilli = stepRaw ?? deriveCpuStepMilli(Math.max(0, maxMilli - minMilli));
  } else {
    stepMilli = stepRaw ?? deriveCpuStepMilli(Math.max(0, maxMilli - minMilli));
    stops = buildLinearRangeStops(minMilli, maxMilli, stepMilli, requestedMilli);
  }
  if (!stops.includes(requestedMilli) && optionStops.length === 0) {
    stops = [...stops, requestedMilli].sort((a, b) => a - b);
  }

  return {
    label,
    allowCustom,
    requestedMilli,
    minMilli,
    maxMilli,
    stepMilli,
    hasOptions: optionStops.length > 0,
    stops,
    sliderMinMilli: stops[0],
    sliderMaxMilli: stops[stops.length - 1],
  };
}

export const APPROVAL_GRANT_SCOPES = Object.freeze([
  "one_shot",
  "same_thread",
  "thread_tree",
  "thread_and_children",
  "this_thread_and_children",
  "thread_lineage",
  "permanent",
]);

const APPROVAL_GRANT_SCOPE_SET = new Set(APPROVAL_GRANT_SCOPES);

const GRANT_SCOPE_COPY = Object.freeze({
  "en-GB": Object.freeze({
    heading: "Grant scope",
    options: Object.freeze({
      one_shot: Object.freeze({
        label: "One-shot",
        helperTitle: "One-shot",
        helperDesc: "allows this single request only.",
      }),
      same_thread: Object.freeze({
        label: "This thread",
        helperTitle: "This thread",
        helperDesc: "allows access in this thread for the selected time limit.",
        helperDescNoDuration: "allows access in this thread.",
      }),
      thread_tree: Object.freeze({
        label: "This thread & children",
        helperTitle: "This thread & children",
        helperDesc: "allows access in this thread and child threads for the selected time limit.",
        helperDescNoDuration: "allows access in this thread and child threads.",
      }),
      thread_and_children: Object.freeze({
        label: "This thread & children",
        helperTitle: "This thread & children",
        helperDesc: "allows access in this thread and child threads for the selected time limit.",
        helperDescNoDuration: "allows access in this thread and child threads.",
      }),
      this_thread_and_children: Object.freeze({
        label: "This thread & children",
        helperTitle: "This thread & children",
        helperDesc: "allows access in this thread and child threads for the selected time limit.",
        helperDescNoDuration: "allows access in this thread and child threads.",
      }),
      thread_lineage: Object.freeze({
        label: "This thread & children",
        helperTitle: "This thread & children",
        helperDesc: "allows access in this thread and child threads for the selected time limit.",
        helperDescNoDuration: "allows access in this thread and child threads.",
      }),
      permanent: Object.freeze({
        label: "Permanent",
        helperTitle: "Permanent",
        helperDesc: "allows access until explicitly revoked.",
      }),
    }),
  }),
  th: Object.freeze({
    heading: "ขอบเขตสิทธิ์",
    options: Object.freeze({
      one_shot: Object.freeze({
        label: "ครั้งเดียว",
        helperTitle: "ครั้งเดียว",
        helperDesc: "อนุญาตเฉพาะคำขอนี้ครั้งเดียว",
      }),
      same_thread: Object.freeze({
        label: "เธรดนี้",
        helperTitle: "เธรดนี้",
        helperDesc: "อนุญาตในเธรดนี้ตามระยะเวลาที่เลือก",
        helperDescNoDuration: "อนุญาตในเธรดนี้",
      }),
      thread_tree: Object.freeze({
        label: "เธรดนี้และเธรดลูก",
        helperTitle: "เธรดนี้และเธรดลูก",
        helperDesc: "อนุญาตในเธรดนี้และเธรดลูกตามระยะเวลาที่เลือก",
        helperDescNoDuration: "อนุญาตในเธรดนี้และเธรดลูก",
      }),
      thread_and_children: Object.freeze({
        label: "เธรดนี้และเธรดลูก",
        helperTitle: "เธรดนี้และเธรดลูก",
        helperDesc: "อนุญาตในเธรดนี้และเธรดลูกตามระยะเวลาที่เลือก",
        helperDescNoDuration: "อนุญาตในเธรดนี้และเธรดลูก",
      }),
      this_thread_and_children: Object.freeze({
        label: "เธรดนี้และเธรดลูก",
        helperTitle: "เธรดนี้และเธรดลูก",
        helperDesc: "อนุญาตในเธรดนี้และเธรดลูกตามระยะเวลาที่เลือก",
        helperDescNoDuration: "อนุญาตในเธรดนี้และเธรดลูก",
      }),
      thread_lineage: Object.freeze({
        label: "เธรดนี้และเธรดลูก",
        helperTitle: "เธรดนี้และเธรดลูก",
        helperDesc: "อนุญาตในเธรดนี้และเธรดลูกตามระยะเวลาที่เลือก",
        helperDescNoDuration: "อนุญาตในเธรดนี้และเธรดลูก",
      }),
      permanent: Object.freeze({
        label: "ถาวร",
        helperTitle: "ถาวร",
        helperDesc: "อนุญาตจนกว่าจะมีการเพิกถอนสิทธิ์",
      }),
    }),
  }),
});

export function resolveGrantScopeLocale(locale) {
  if (typeof locale !== "string") return "en-GB";
  const normalized = locale.trim().toLowerCase().replaceAll("_", "-");
  if (normalized === "th" || normalized.startsWith("th-")) return "th";
  return "en-GB";
}

export function getGrantScopeHeading(locale) {
  return GRANT_SCOPE_COPY[resolveGrantScopeLocale(locale)].heading;
}

export function getGrantScopeOptionLabel(scope, locale) {
  const copy = GRANT_SCOPE_COPY[resolveGrantScopeLocale(locale)].options;
  if (Object.hasOwn(copy, scope)) return copy[scope].label;
  return String(scope ?? "");
}

export function getGrantScopeHelper(scope, locale, options) {
  const copy = GRANT_SCOPE_COPY[resolveGrantScopeLocale(locale)].options;
  const hasDuration = options?.hasDuration !== false;
  if (Object.hasOwn(copy, scope)) {
    const entry = copy[scope];
    return {
      title: entry.helperTitle,
      description: !hasDuration && entry.helperDescNoDuration
        ? entry.helperDescNoDuration
        : entry.helperDesc,
    };
  }
  return {
    title: String(scope ?? ""),
    description: "",
  };
}

/**
 * Resolve a Momento `grant_scope_select` approval control against the real ADR 0031 contract:
 * `{ id, type: "grant_scope_select", label, options[], default_scope }`.
 */
export function resolveGrantScopeControlSpec(control) {
  if (control?.type !== "grant_scope_select" || !isRecord(control)) return null;
  if (!optionalText(control.id) || !optionalText(control.label)) return null;
  if (!Array.isArray(control.options) || control.options.length === 0) return null;

  const options = [];
  const seen = new Set();
  for (const item of control.options) {
    if (typeof item !== "string" || !APPROVAL_GRANT_SCOPE_SET.has(item)) return null;
    if (!seen.has(item)) {
      seen.add(item);
      options.push(item);
    }
  }
  if (options.length === 0) return null;

  const defaultRaw = control.default_scope;
  if (defaultRaw !== undefined && (typeof defaultRaw !== "string" || !seen.has(defaultRaw))) {
    return null;
  }

  const id = typeof control.id === "string" && control.id.trim()
    ? control.id.trim()
    : "grant_scope";
  const label = typeof control.label === "string" && control.label.trim()
    ? control.label.trim()
    : GRANT_SCOPE_COPY["en-GB"].heading;
  const defaultScope = defaultRaw
    ?? (seen.has("one_shot") ? "one_shot" : options.find((opt) => opt !== "permanent") ?? options[0]);

  return {
    id,
    label,
    options,
    defaultScope,
  };
}

/**
 * Resolve effective approval controls for a structured approval question.
 *
 * ADR 0031 (Momento strict contract): Momento rejects any `approval_decision.granted.*`
 * field whose corresponding control (`duration_select`, `grant_scope_select`,
 * `memory_slider`, `cpu_slider`) was NOT present on `question.approval.controls`.
 * Therefore this helper returns ONLY the server-declared controls verbatim and never
 * synthesizes unrequested controls.
 */
export function resolveEffectiveApprovalControls(question) {
  if (!question || typeof question !== "object" || question.approval == null) return [];
  return Array.isArray(question.approval.controls)
    ? question.approval.controls.filter(Boolean)
    : [];
}

/**
 * True when an approval question is eligible for server-side draft sync via
 * `PUT /api/v1/questions/{id}/draft`. Momento rejects drafts (HTTP 400
 * `invalid_argument`) for structured approvals (`question.approval != null`)
 * and `host_context.kind === "approval"`. Unstructured option-based approval
 * questions remain regular questions on the server and accept `free_text` drafts.
 */
export function canSyncApprovalReasonDraftToServer(question) {
  if (!question || typeof question !== "object") return false;
  if (question.approval != null) return false;
  if (question.host_context?.kind === "approval") return false;
  return resolveApprovalOptions(question) !== null;
}

/**
 * Build the `POST /api/v1/questions/{id}/answer` body for a Momento approval question.
 * Supports structured `question.approval` requests (`approval_decision`, never `decision`)
 * and unambiguous two-option host-marked approval questions (`resolveApprovalOptions`).
 * Throws if an option-based question has ambiguous or unmatched options so we never
 * silently grant a broader scope or submit an empty answer.
 */
export function buildApprovalAnswerBody(question, { decision = "approved", reason = "", grantedOverrides = null } = {}) {
  if (isFailedQuestionEnvelope(question)) throw new Error("Invalid Momento question detail.");
  const normDecision = decision === "approved" || decision === "accept" ? "approved" : "declined";
  const trimmedReason = typeof reason === "string" ? reason.trim() : "";

  if (question?.approval != null) {
    if (!optionalList(question.approval.controls, validApprovalControl)) {
      throw new Error("Invalid Momento approval controls.");
    }
    const granted = {};
    if (normDecision === "approved") {
      const effectiveControls = resolveEffectiveApprovalControls(question);
      for (const control of effectiveControls) {
        if (control.type === "duration_select") {
          const spec = resolveDurationControlSpec(control);
          if (spec) {
            const overrideSecs = grantedOverrides
              && typeof grantedOverrides.duration_seconds === "number"
              && Number.isFinite(grantedOverrides.duration_seconds)
              && grantedOverrides.duration_seconds > 0
              && Number.isSafeInteger(Math.round(grantedOverrides.duration_seconds))
              ? Math.round(grantedOverrides.duration_seconds)
              : null;
            granted.duration_seconds = overrideSecs ?? spec.requestedSecs;
          }
        } else if (control.type === "memory_slider") {
          const spec = resolveMemoryControlSpec(control);
          if (spec) {
            const overrideBytes = parsePositiveOverrideInBounds(
              grantedOverrides?.memory_bytes,
              spec.minBytes,
              spec.maxBytes,
            );
            granted.memory_bytes = overrideBytes ?? spec.requestedBytes;
          }
        } else if (control.type === "cpu_slider") {
          const spec = resolveCpuControlSpec(control);
          if (spec) {
            const overrideMillis = parsePositiveOverrideInBounds(
              grantedOverrides?.cpu_millis,
              spec.minMilli,
              spec.maxMilli,
            );
            granted.cpu_millis = overrideMillis ?? spec.requestedMilli;
          }
        } else if (control.type === "grant_scope_select") {
          const spec = resolveGrantScopeControlSpec(control);
          if (spec) {
            const overrideScope = typeof grantedOverrides?.grant_scope === "string"
              && spec.options.includes(grantedOverrides.grant_scope)
              ? grantedOverrides.grant_scope
              : null;
            granted.grant_scope = overrideScope ?? spec.defaultScope;
          }
        } else if (control.type === "secret_intake") {
          const receiptId = validateSecretReceiptId(grantedOverrides?.secret_receipt_id);
          if (receiptId) {
            granted.secret_receipt_id = receiptId;
          }
        }
      }
    }
    const decisionPayload = {
      decision: normDecision,
      granted,
      ...(trimmedReason ? { reason: trimmedReason } : {}),
    };
    return {
      approval_decision: decisionPayload,
      answer_source: null,
    };
  }

  // Option-based host-marked approval question: require unambiguous two-option match.
  const resolved = resolveApprovalOptions(question);
  if (!resolved) {
    throw new Error(
      "Approval options are ambiguous or unsupported; answer this question in the Questions tab so every option is explicit.",
    );
  }
  const matched = normDecision === "approved" ? resolved.approveOption : resolved.denyOption;
  const drafts = {
    [resolved.promptId]: {
      selectedOptionIds: [matched.id],
      freeText: trimmedReason,
    },
  };
  return {
    answers: buildStructuredAnswers(question, drafts),
    answer_source: null,
  };
}

export const WATCHED_ISSUES_DEFAULT_LIMIT = 100;
export const MAX_WATCHED_ISSUES_CACHE_ENTRIES = 64;
export const WATCHED_ISSUE_COMPLETED_STATUSES = Object.freeze(new Set(["done", "closed", "cancelled", "dropped", "superseded"]));
export const WATCHED_ISSUE_REFRESH_EVENTS = Object.freeze(new Set([
  "issue_watch_added",
  "issue_watch_removed",
  "issue.watch.added",
  "issue.watch.removed",
  "watch_added",
  "watch_removed",
  "issue_updated",
  "issue.updated",
  "fields_updated",
  "issue.fields_updated",
  "transitioned",
  "issue_transitioned",
  "issue.transitioned",
  "issue_status_changed",
  "issue.status_changed",
  "issue_priority_changed",
  "issue.priority_changed",
  "issue_created",
  "issue.created",
  "comment_added",
  "issue.comment_added",
  "question_opened",
  "question.opened",
  "question_created",
  "question.created",
  "question_answered",
  "question.answered",
  "question_dismissed",
  "question.dismissed",
  "question_expired",
  "question.expired",
  "question_cancelled",
  "question.cancelled",
]));

export const WATCHED_ISSUE_IGNORED_EVENTS = Object.freeze(new Set([
  "lease.heartbeat",
  "question.draft_updated",
  "question_draft_updated",
  "approval.expired",
  "approval_expired",
]));

/**
 * Return true if an SSE event frame is handled/ignored by watched-issues without
 * triggering a refresh (so shared live-update streams do not force a pill refresh).
 */
export function isWatchedIssueIgnoredEvent(evt, eventName = null) {
  const kind = String(evt?.kind || evt?.type || eventName || "").trim().toLowerCase();
  if (!kind) return false;
  return WATCHED_ISSUE_IGNORED_EVENTS.has(kind);
}

/**
 * Return true if an SSE event frame should trigger a watched-issues refresh.
 */
export function isWatchedIssueRefreshEvent(evt, eventName = null) {
  const kind = String(evt?.kind || evt?.type || eventName || "").trim().toLowerCase();
  if (!kind) return false;
  if (kind === "lease.heartbeat") return false;
  return WATCHED_ISSUE_REFRESH_EVENTS.has(kind);
}

/**
 * Return true when a watched issue is in a completed terminal state.
 */
export function isWatchedIssueCompleted(item) {
  if (!item || typeof item !== "object") return false;
  const status = String(item.status ?? "").trim().toLowerCase();
  return WATCHED_ISSUE_COMPLETED_STATUSES.has(status);
}

// ============================================================================
// ADR 0048 REST + SSE helpers (mo-5423ni / mo-0o66q4)
// ============================================================================

export const ADR_STATUSES = Object.freeze([
  "proposed",
  "approved",
  "changes_requested",
  "rejected",
  "deprecated",
  "superseded",
]);

export const ADR_IMPLEMENTATION_STATUSES = Object.freeze([
  "not_started",
  "in_progress",
  "partial",
  "implemented",
  "verified",
  "not_applicable",
]);

export const ADR_DECISIONS = Object.freeze([
  "approve",
  "request_changes",
  "reject",
  "deprecate",
  "supersede",
]);

const ADR_STATUS_SET = new Set(ADR_STATUSES);
const ADR_IMPLEMENTATION_STATUS_SET = new Set(ADR_IMPLEMENTATION_STATUSES);
const ADR_DECISION_SET = new Set(ADR_DECISIONS);

const ADR_PENDING_STATUS_SET = new Set([
  "proposed",
  "draft",
  "pending",
  "under_review",
  "open",
]);

const ADR_FINISHED_STATUS_SET = new Set([
  "approved",
  "accepted",
  "implemented",
  "verified",
  "done",
  "closed",
  "superseded",
  "deprecated",
  "rejected",
  "changes_requested",
]);

const ADR_FINISHED_IMPL_STATUS_SET = new Set([
  "implemented",
  "verified",
  "done",
  "completed",
  "complete",
  "closed",
]);

/**
 * Determine whether an ADR genuinely requires owner sign-off.
 * Excludes finished, accepted, approved, implemented, verified, done, closed,
 * superseded, deprecated, rejected, or 100%-complete ADRs across desktop, web,
 * Android, and iOS.
 */
export function isPendingAdrSignOff(adr) {
  if (!adr || typeof adr !== "object" || Array.isArray(adr)) return false;

  const status = String(adr.status ?? adr.state ?? adr.lifecycle ?? "").trim().toLowerCase();
  if (status) {
    if (ADR_FINISHED_STATUS_SET.has(status)) return false;
    if (!ADR_PENDING_STATUS_SET.has(status)) return false;
  }

  const decision = String(adr.decision ?? "").trim().toLowerCase();
  if (decision && ADR_FINISHED_STATUS_SET.has(decision)) return false;

  const implStatus = String(adr.implementation_status ?? "").trim().toLowerCase();
  if (implStatus && ADR_FINISHED_IMPL_STATUS_SET.has(implStatus)) return false;

  if (adr.implemented === true || adr.verified === true) return false;
  if (adr.closed_at || adr.approved_at || adr.signed_off_at) return false;
  if (adr.superseded_by && String(adr.superseded_by).trim()) return false;

  const rawProgress = adr.implementation_progress ?? adr.progress;
  if (typeof rawProgress === "number" && Number.isFinite(rawProgress) && rawProgress >= 100) {
    return false;
  }

  return true;
}

export function createEmptyAdrCounts() {
  return {
    proposed: 0,
    approved: 0,
    changes_requested: 0,
    rejected: 0,
    deprecated: 0,
    superseded: 0,
  };
}

/**
 * Return true if an SSE event frame relates to ADRs (`adr.*`).
 */
export function isAdrRefreshEvent(evt, eventName = null) {
  const kind = String(evt?.kind || evt?.type || eventName || "").trim().toLowerCase();
  return kind.startsWith("adr.");
}

export function normalizeAdrConflictDetail(raw) {
  if (typeof raw === "string") {
    const adrId = raw.trim();
    if (!adrId) return null;
    return {
      adr_id: adrId,
      adr_number: null,
      title: "",
      status: null,
      project: "",
      reason: "",
    };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const adrId = typeof raw.adr_id === "string" && raw.adr_id.trim()
    ? raw.adr_id.trim()
    : (typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : "");
  const rawNum = raw.adr_number;
  let adrNumber = null;
  if (typeof rawNum === "number" && Number.isFinite(rawNum) && rawNum >= 0) {
    adrNumber = Math.floor(rawNum);
  } else if (typeof rawNum === "string" && rawNum.trim() && /^\d+$/.test(rawNum.trim())) {
    adrNumber = Number.parseInt(rawNum.trim(), 10);
  }
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const rawStatus = typeof raw.status === "string" ? raw.status.trim().toLowerCase() : "";
  const status = rawStatus || null;
  const project = typeof raw.project === "string" ? raw.project.trim() : "";
  const reason = typeof raw.reason === "string" && raw.reason.trim()
    ? raw.reason.trim()
    : (typeof raw.message === "string" && raw.message.trim() ? raw.message.trim() : "");
  if (!adrId && !title && !reason && adrNumber === null) return null;
  return {
    adr_id: adrId,
    adr_number: adrNumber,
    title,
    status,
    project,
    reason,
  };
}

export function formatAdrConflictLabel(conflict) {
  if (!conflict || typeof conflict !== "object") return "";
  const title = typeof conflict.title === "string" ? conflict.title.trim() : "";
  const hasNumber = typeof conflict.adr_number === "number" && Number.isFinite(conflict.adr_number);
  const padded = hasNumber ? String(Math.floor(conflict.adr_number)).padStart(4, "0") : null;
  if (padded && title) {
    const startsWithNumRe = new RegExp(`^(?:ADR[-\\s]*)?0*${Math.floor(conflict.adr_number)}(?:[.:—–\\-\\s]|$)`, "i");
    if (startsWithNumRe.test(title)) {
      return title;
    }
    return `ADR ${padded} — ${title}`;
  }
  if (padded) return `ADR ${padded}`;
  if (title) return title;
  if (typeof conflict.adr_id === "string" && conflict.adr_id.trim()) return conflict.adr_id.trim();
  return "";
}

export function normalizeAdrConflicts(adr) {
  if (!adr || typeof adr !== "object") return [];
  const currentProject = typeof adr.project === "string" ? adr.project.trim().toLowerCase() : "";
  const detailsRaw = Array.isArray(adr.conflict_details) ? adr.conflict_details : [];
  const fallbackRaw = Array.isArray(adr.conflicts_with) ? adr.conflicts_with : [];
  const sourceList = detailsRaw.length > 0 ? detailsRaw : fallbackRaw;
  const out = [];
  for (const item of sourceList) {
    const norm = normalizeAdrConflictDetail(item);
    if (!norm) continue;
    const isCrossProject = Boolean(
      norm.project && (!currentProject || norm.project.toLowerCase() !== currentProject),
    );
    out.push({
      ...norm,
      label: formatAdrConflictLabel(norm),
      cross_project: isCrossProject,
    });
  }
  return out;
}

export function normalizeAdrComment(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = typeof raw.id === "number" && Number.isFinite(raw.id)
    ? Math.floor(raw.id)
    : (typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : null);
  const body = typeof raw.body === "string" ? raw.body : "";
  if (id === null && !body.trim()) return null;
  const rawKind = typeof raw.kind === "string" && raw.kind.trim() ? raw.kind.trim().toLowerCase() : "comment";
  const replyTo = typeof raw.reply_to === "number" && Number.isFinite(raw.reply_to)
    ? Math.floor(raw.reply_to)
    : null;
  const author = typeof raw.author === "string" && raw.author.trim() ? raw.author.trim() : "";
  const authorKind = typeof raw.author_kind === "string" && raw.author_kind.trim()
    ? raw.author_kind.trim().toLowerCase()
    : (raw.author_is_human ? "human" : "agent");
  const authorIsHuman = Boolean(raw.author_is_human);
  return {
    id: id ?? 0,
    adr_id: typeof raw.adr_id === "string" ? raw.adr_id.trim() : "",
    author,
    author_kind: authorKind,
    author_is_human: authorIsHuman,
    kind: rawKind,
    reply_to: replyTo,
    body,
    created_at: typeof raw.created_at === "string" ? raw.created_at : "",
  };
}

export function buildAdrIdempotencyKey(prefix = "adr") {
  const cleanPrefix = typeof prefix === "string" && prefix.trim() ? prefix.trim() : "adr";
  const randomUuid = globalThis.crypto?.randomUUID?.();
  if (typeof randomUuid === "string" && randomUuid) {
    return `${cleanPrefix}-${randomUuid}`;
  }
  return `${cleanPrefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeAdrInlineComment(raw, idx = 0) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const quote = typeof raw.quote === "string" ? raw.quote : "";
  const comment = typeof raw.comment === "string" ? raw.comment : "";
  if (!quote && !comment) return null;
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `c-${idx + 1}`;
  const out = { id, quote, comment };
  if (typeof raw.prefix === "string") out.prefix = raw.prefix;
  if (typeof raw.suffix === "string") out.suffix = raw.suffix;
  if (Number.isInteger(raw.start_offset) && raw.start_offset >= 0) out.start_offset = raw.start_offset;
  if (Number.isInteger(raw.end_offset) && raw.end_offset >= 0) out.end_offset = raw.end_offset;
  if (typeof raw.author === "string" && raw.author.trim()) out.author = raw.author.trim();
  if (typeof raw.created_at === "string" && raw.created_at.trim()) out.created_at = raw.created_at.trim();
  return out;
}

export function normalizeAdrSummary(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id) return null;
  const rawStatus = typeof raw.status === "string" ? raw.status.trim().toLowerCase() : "proposed";
  const status = ADR_STATUS_SET.has(rawStatus) ? rawStatus : rawStatus || "proposed";
  const rawImpl = typeof raw.implementation_status === "string"
    ? raw.implementation_status.trim().toLowerCase()
    : null;
  const implementationStatus = rawImpl && ADR_IMPLEMENTATION_STATUS_SET.has(rawImpl)
    ? rawImpl
    : (rawImpl || "not_started");
  const rawProgress = raw.implementation_progress;
  const implementationProgress = typeof rawProgress === "number" && Number.isFinite(rawProgress)
    ? Math.max(0, Math.min(100, Math.round(rawProgress)))
    : null;
  const issueIds = Array.isArray(raw.issue_ids)
    ? raw.issue_ids.map((v) => String(v ?? "").trim()).filter(Boolean)
    : [];
  const issueId = typeof raw.issue_id === "string" && raw.issue_id.trim()
    ? raw.issue_id.trim()
    : (issueIds[0] ?? null);
  const supersedes = Array.isArray(raw.supersedes)
    ? raw.supersedes.map((v) => String(v ?? "").trim()).filter(Boolean)
    : (typeof raw.supersedes === "string" && raw.supersedes.trim() ? [raw.supersedes.trim()] : []);
  const conflictsWith = Array.isArray(raw.conflicts_with)
    ? raw.conflicts_with.filter((c) => c && (typeof c === "string" || typeof c === "object"))
    : [];
  const conflictDetails = Array.isArray(raw.conflict_details)
    ? raw.conflict_details.map(normalizeAdrConflictDetail).filter(Boolean)
    : [];
  const source = raw.source && typeof raw.source === "object" && !Array.isArray(raw.source)
    ? {
      ...raw.source,
      path: typeof raw.source.path === "string" && raw.source.path.trim() ? raw.source.path.trim() : null,
    }
    : null;
  const revision = Number.isInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 1;
  const inlineCommentsCount = typeof raw.inline_comments_count === "number" && Number.isFinite(raw.inline_comments_count) && raw.inline_comments_count >= 0
    ? Math.floor(raw.inline_comments_count)
    : (Array.isArray(raw.inline_comments) ? raw.inline_comments.length : 0);
  const commentCount = typeof raw.comment_count === "number" && Number.isFinite(raw.comment_count) && raw.comment_count >= 0
    ? Math.floor(raw.comment_count)
    : (Array.isArray(raw.comments) ? raw.comments.length : 0);

  return {
    id,
    project: typeof raw.project === "string" && raw.project.trim() ? raw.project.trim() : "",
    ...(typeof raw.project_key === "string" && raw.project_key.trim()
      ? { project_key: raw.project_key.trim() }
      : {}),
    ...(typeof raw.project_icon_url === "string" && raw.project_icon_url.trim()
      ? { project_icon_url: raw.project_icon_url.trim() }
      : {}),
    ...(typeof raw.icon_url === "string" && raw.icon_url.trim()
      ? { icon_url: raw.icon_url.trim() }
      : {}),
    issue_id: issueId,
    issue_ids: issueIds,
    adr_number: raw.adr_number !== undefined && raw.adr_number !== null ? String(raw.adr_number).trim() : null,
    title: typeof raw.title === "string" ? raw.title : "",
    status,
    revision,
    summary: typeof raw.summary === "string" ? raw.summary : "",
    source,
    implementation_status: implementationStatus,
    implementation_progress: implementationProgress,
    implementation_notes: typeof raw.implementation_notes === "string" ? raw.implementation_notes : "",
    ...(raw.implemented === true ? { implemented: true } : {}),
    ...(raw.verified === true ? { verified: true } : {}),
    ...(typeof raw.decision === "string" && raw.decision.trim() ? { decision: raw.decision.trim().toLowerCase() } : {}),
    ...(typeof raw.closed_at === "string" && raw.closed_at.trim() ? { closed_at: raw.closed_at.trim() } : {}),
    ...(typeof raw.approved_at === "string" && raw.approved_at.trim() ? { approved_at: raw.approved_at.trim() } : {}),
    ...(typeof raw.signed_off_at === "string" && raw.signed_off_at.trim() ? { signed_off_at: raw.signed_off_at.trim() } : {}),
    supersedes,
    superseded_by: typeof raw.superseded_by === "string" && raw.superseded_by.trim() ? raw.superseded_by.trim() : null,
    conflicts_with: conflictsWith,
    conflict_details: conflictDetails,
    comment_count: commentCount,
    inline_comments_count: inlineCommentsCount,
    created_at: typeof raw.created_at === "string" ? raw.created_at : null,
    updated_at: typeof raw.updated_at === "string" ? raw.updated_at : null,
  };
}

export function normalizeAdrDetail(raw) {
  const source = raw && typeof raw === "object" && raw.adr && typeof raw.adr === "object"
    ? raw.adr
    : raw;
  const summary = normalizeAdrSummary(source);
  if (!summary) return null;
  const inlineComments = Array.isArray(source.inline_comments)
    ? source.inline_comments.map((c, idx) => normalizeAdrInlineComment(c, idx)).filter(Boolean)
    : [];
  const comments = Array.isArray(source.comments)
    ? source.comments.map(normalizeAdrComment).filter(Boolean)
    : [];
  return {
    ...summary,
    body_markdown: typeof source.body_markdown === "string" ? source.body_markdown : "",
    body_sha256: typeof source.body_sha256 === "string" ? source.body_sha256 : null,
    size_bytes: typeof source.size_bytes === "number" && Number.isFinite(source.size_bytes) && source.size_bytes >= 0
      ? Math.floor(source.size_bytes)
      : utf8ByteLength(typeof source.body_markdown === "string" ? source.body_markdown : ""),
    inline_comments: inlineComments,
    inline_comments_count: inlineComments.length,
    comments,
    comment_count: Array.isArray(source.comments) ? comments.length : summary.comment_count,
  };
}

export function validateAdrDecisionPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { valid: false, error: "ADR decision payload is required." };
  }
  const decision = typeof payload.decision === "string" ? payload.decision.trim().toLowerCase() : "";
  if (!ADR_DECISION_SET.has(decision)) {
    return { valid: false, error: `Invalid ADR decision: ${decision || "(empty)"}.` };
  }
  const comment = typeof payload.comment === "string" ? payload.comment.trim() : "";
  const inlineComments = Array.isArray(payload.inline_comments)
    ? payload.inline_comments.filter((c) => c && typeof c === "object" && typeof c.comment === "string" && c.comment.trim())
    : [];
  if (decision === "request_changes" && !comment && inlineComments.length === 0) {
    return {
      valid: false,
      code: "ADR_COMMENT_REQUIRED",
      error: "Add a review comment or at least one inline comment before requesting changes.",
    };
  }
  if (typeof payload.edited_markdown === "string") {
    const bytes = utf8ByteLength(payload.edited_markdown);
    if (bytes > MAX_ADR_CONTENT_BYTES) {
      return {
        valid: false,
        code: "MARKDOWN_REVIEW_CONTENT_TOO_LARGE",
        error: `Edited markdown exceeds the ${MAX_ADR_CONTENT_BYTES.toLocaleString("en-US")}-byte limit (${bytes.toLocaleString("en-US")} bytes).`,
      };
    }
  }
  return { valid: true };
}

export function filterAdrsByScope(adrs, {
  scope = "inbox",
  projectKey = null,
  projectAliases = null,
  inboxProjectFilter = null,
} = {}) {
  if (!Array.isArray(adrs) || adrs.length === 0) return [];
  const allowedLower = new Set();
  const addAllowed = (raw) => {
    if (typeof raw !== "string") return;
    const clean = raw.trim().toLowerCase();
    if (!clean) return;
    allowedLower.add(clean);
    const seg = projectSegment(clean).toLowerCase();
    if (seg) allowedLower.add(seg);
  };
  if (scope === "inbox") {
    if (Array.isArray(inboxProjectFilter) || inboxProjectFilter instanceof Set) {
      for (const p of inboxProjectFilter) addAllowed(p);
      if (allowedLower.size === 0) return [];
    } else if (typeof inboxProjectFilter === "string" && inboxProjectFilter.trim()) {
      addAllowed(inboxProjectFilter);
    } else {
      return adrs;
    }
  } else {
    addAllowed(projectKey);
    if (Array.isArray(projectAliases) || projectAliases instanceof Set) {
      for (const p of projectAliases) addAllowed(p);
    }
    if (allowedLower.size === 0) return [];
  }
  return adrs.filter((adr) => {
    if (!adr || typeof adr !== "object") return false;
    const p = typeof adr.project === "string" ? adr.project.trim().toLowerCase() : "";
    if (!p) return false;
    if (allowedLower.has(p)) return true;
    const seg = projectSegment(p).toLowerCase();
    return Boolean(seg && allowedLower.has(seg));
  });
}

/**
 * Partition watched issues into active (kept visible at top) and completed
 * (collapsed into Completed (N)).
 */
export function partitionWatchedIssues(items) {
  const active = [];
  const completed = [];
  if (!Array.isArray(items)) return { active, completed };
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    if (isWatchedIssueCompleted(item)) completed.push(item);
    else active.push(item);
  }
  return { active, completed };
}

/**
 * Validate a Momento watched issue URL so only safe https: URLs on the allowed origin (when given) are clickable.
 */
export function sanitizeWatchedIssueUrl(rawUrl, allowedOrigin = null) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (allowedOrigin) {
      const expected = new URL(String(allowedOrigin));
      if (parsed.origin !== expected.origin) return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function normalizeWatchedIssueLease(rawLease) {
  if (!rawLease || typeof rawLease !== "object" || Array.isArray(rawLease)) return null;
  const outcome = typeof rawLease.outcome === "string" && rawLease.outcome.trim() ? rawLease.outcome.trim() : null;
  const state = typeof rawLease.state === "string" && rawLease.state.trim() ? rawLease.state.trim() : null;
  const expiresAt = typeof rawLease.expires_at === "string" && rawLease.expires_at.trim() ? rawLease.expires_at.trim() : null;
  const holder = typeof rawLease.holder === "string" && rawLease.holder.trim() ? rawLease.holder.trim() : null;
  const agent = typeof rawLease.agent === "string" && rawLease.agent.trim() ? rawLease.agent.trim() : null;
  const threadLink = typeof rawLease.t3_thread_link === "string" && rawLease.t3_thread_link.trim()
    ? rawLease.t3_thread_link.trim()
    : null;
  if (!outcome && !state && !expiresAt && !holder && !agent && !threadLink) return null;
  return {
    outcome,
    state,
    expires_at: expiresAt,
    holder,
    agent,
    t3_thread_link: threadLink,
  };
}

function normalizeWatchedIssueProgress(rawProgress) {
  if (rawProgress === null || rawProgress === undefined || rawProgress === "") return null;
  const num = Number(rawProgress);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function normalizeWatchedIssueItem(raw, allowedOrigin) {
  if (!raw || typeof raw !== "object") return null;
  const issueId = typeof raw.issue_id === "string" && raw.issue_id.trim()
    ? raw.issue_id.trim()
    : (typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : "");
  if (!issueId) return null;
  const ref = typeof raw.ref === "string" && raw.ref.trim() ? raw.ref.trim() : null;
  const openCount = Number(raw.open_question_count);
  return {
    issue_id: issueId,
    id: issueId,
    ref,
    project: typeof raw.project === "string" && raw.project.trim() ? raw.project.trim() : null,
    title: typeof raw.title === "string" ? raw.title.trim() : "",
    kind: typeof raw.kind === "string" && raw.kind.trim() ? raw.kind.trim() : "task",
    status: typeof raw.status === "string" && raw.status.trim() ? raw.status.trim() : "unknown",
    priority: typeof raw.priority === "string" && raw.priority.trim()
      ? raw.priority.trim()
      : (typeof raw.priority === "number" && Number.isFinite(raw.priority) ? `P${raw.priority}` : null),
    parent_id: typeof raw.parent_id === "string" && raw.parent_id.trim() ? raw.parent_id.trim() : null,
    parent_ref: typeof raw.parent_ref === "string" && raw.parent_ref.trim() ? raw.parent_ref.trim() : null,
    parent_title: typeof raw.parent_title === "string" && raw.parent_title.trim() ? raw.parent_title.trim() : null,
    updated_at: typeof raw.updated_at === "string" ? raw.updated_at : null,
    finished_at: typeof raw.finished_at === "string" ? raw.finished_at : null,
    watched_at: typeof raw.watched_at === "string" ? raw.watched_at : null,
    note: typeof raw.note === "string" && raw.note.trim() ? raw.note.trim() : null,
    open_question_count: Number.isFinite(openCount) && openCount > 0 ? Math.floor(openCount) : 0,
    progress: normalizeWatchedIssueProgress(raw.progress ?? raw.progress_pct),
    eta: typeof raw.eta === "string" && raw.eta.trim() ? raw.eta.trim() : null,
    lease_expired: raw.lease_expired === true ? true : (raw.lease_expired === false ? false : null),
    lease_expires_at: typeof raw.lease_expires_at === "string" && raw.lease_expires_at.trim()
      ? raw.lease_expires_at.trim()
      : null,
    lease_state: typeof raw.lease_state === "string" && raw.lease_state.trim() ? raw.lease_state.trim() : null,
    last_lease_outcome: typeof raw.last_lease_outcome === "string" && raw.last_lease_outcome.trim()
      ? raw.last_lease_outcome.trim()
      : null,
    last_lease_ended_at: typeof raw.last_lease_ended_at === "string" && raw.last_lease_ended_at.trim()
      ? raw.last_lease_ended_at.trim()
      : null,
    lease: normalizeWatchedIssueLease(raw.lease),
    url: sanitizeWatchedIssueUrl(raw.url, allowedOrigin),
  };
}

export const GET_RETRY_MAX_ATTEMPTS = 2;
export const GET_RETRY_BASE_MS = 150;
export const GET_RETRY_BACKOFF_STEP_MS = 150;
const RETRYABLE_GET_STATUSES = new Set([502, 503, 504]);

function sleepWithSignal(ms, signal) {
  if (signal?.aborted) return Promise.reject(createAbortError(signal));
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    timer?.unref?.();
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

function isRetryableNetworkError(err, signal) {
  if (!err || signal?.aborted || err?.name === "AbortError") return false;
  if (typeof err?.status === "number" || err?.code === "auth_backoff" || err?.code === "token_backoff") {
    return false;
  }
  return true;
}

function isStatusFetchFailure(err) {
  return err?.name === "TypeError" && err.status == null && isRetryableNetworkError(err);
}

function isTerminalTokenAuthError(err) {
  const status = typeof err?.status === "number" ? err.status : null;
  return status === 401 || status === 403;
}

function createAbortError(signal) {
  if (signal?.reason !== undefined) return signal.reason;
  if (typeof DOMException === "function") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function raceWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function computeExpiryMs(expiresAt, ttlSeconds, nowMs) {
  if (typeof expiresAt === "string") {
    const parsed = Date.parse(expiresAt);
    if (!Number.isNaN(parsed)) return parsed;
  }
  const ttl = typeof ttlSeconds === "number" && Number.isFinite(ttlSeconds) && ttlSeconds > 0
    ? ttlSeconds
    : DEFAULT_AUTO_TOKEN_TTL_SECONDS;
  return nowMs + Math.floor(ttl * 1000);
}

/**
 * Parse SSE text chunks into JSON events.
 */
export function parseSseChunk(chunk, state, onEvent) {
  state.buffer += chunk;
  const lines = state.buffer.split(/\r?\n/);
  state.buffer = lines.pop() ?? "";
  for (const line of lines) {
    if (line === "") {
      const frameEvent = state.frameEvent ?? null;
      state.frameEvent = null;
      if (state.dataLines.length > 0) {
        const rawData = state.dataLines.join("\n").trim();
        state.dataLines = [];
        if (state.frameId !== null) {
          state.lastEventId = state.frameId;
          state.frameId = null;
        }
        if (rawData) {
          try {
            const parsed = JSON.parse(rawData);
            onEvent?.(parsed, state.lastEventId, frameEvent);
          } catch {
            // Ignore non-JSON keepalive or malformed event payloads.
          }
        }
      } else {
        state.frameId = null;
      }
      continue;
    }
    if (line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "id") {
      state.frameId = value || null;
    } else if (field === "event") {
      state.frameEvent = value || null;
    } else if (field === "data") {
      state.dataLines.push(value);
    }
  }
}

/**
 * Create a self-contained Momento data client.
 * Token is kept strictly in memory via `fetchTailscaleWidgetToken` from `momento-bridge.mjs`.
 */
export function createMomentoApiClient({
  origin,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  tokenExchangeImpl = fetchTailscaleWidgetToken,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  sseDebounceMs = DEFAULT_SSE_DEBOUNCE_MS,
  sseReconnectRandom = Math.random,
  sseMinHealthyMs = SSE_MIN_HEALTHY_MS,
  tokenExchangeTimeoutMs = DEFAULT_TOKEN_EXCHANGE_TIMEOUT_MS,
} = {}) {
  const validOrigin = validateMomentoOrigin(origin);
  if (!validOrigin) {
    throw new Error(`Invalid or unsafe Momento origin: ${String(origin)}`);
  }

  let cachedToken = null;
  let expiresAtMs = 0;
  let inFlightTokenPromise = null;
  let consecutiveTokenFailures = 0;
  let nextTokenRetryAtMs = 0;
  let lastTokenError = null;
  let lastTokenFailureWasAuth = false;

  // Split panes share a client. Share identical reads too, but abort the transport
  // only when the last subscriber leaves. Never cache question responses.
  const reads = new Map();
  const lastTasks = new Map();
  const watchedIssuesCache = new Map();
  const projectLinksCache = new Map();
  const scopedFeedCache = new Map();
  const PROJECT_LINKS_CACHE_TTL_MS = 60_000;
  const MAX_SCOPED_FEED_CACHE_ENTRIES = 32;
  let inboxSnapshot = null;
  let projectDirectory = null;
  function sharedRead(key, signal, read, onEarlyError = null) {
    if (signal?.aborted) return Promise.reject(createAbortError(signal));
    let entry = reads.get(key);
    if (!entry) {
      const controller = new AbortController();
      entry = { controller, readers: 0, earlyErrorListeners: new Set(), earlyError: null, startedAtMs: now() };
      reads.set(key, entry);
      const notifyEarlyError = (err) => {
        // Keep the first failure unless a more serious one supersedes it.
        // Every subscriber uses the same request start for the grace deadline.
        entry.earlyError = pickHighestSeverityMomentoError([entry.earlyError, err]);
        for (const listener of entry.earlyErrorListeners) {
          try { listener(err, entry.startedAtMs); } catch { /* ignore listener errors */ }
        }
      };
      entry.promise = read(controller.signal, notifyEarlyError).finally(() => {
        if (reads.get(key) === entry) reads.delete(key);
      });
    }
    entry.readers++;
    if (typeof onEarlyError === "function") {
      entry.earlyErrorListeners.add(onEarlyError);
    }
    return new Promise((resolve, reject) => {
      let active = true;
      const release = () => {
        if (!active) return;
        active = false;
        signal?.removeEventListener("abort", abort);
        if (typeof onEarlyError === "function") {
          entry.earlyErrorListeners.delete(onEarlyError);
        }
        if (--entry.readers === 0 && reads.get(key) === entry) {
          reads.delete(key);
          entry.controller.abort();
        }
      };
      const abort = () => { release(); reject(createAbortError(signal)); };
      signal?.addEventListener("abort", abort, { once: true });
      entry.promise.then(resolve, reject).finally(release);
      if (entry.earlyError && typeof onEarlyError === "function") {
        try { onEarlyError(entry.earlyError, entry.startedAtMs); } catch { /* ignore listener errors */ }
      }
    });
  }

  function invalidateToken(expectedToken) {
    if (expectedToken === undefined || cachedToken === expectedToken) {
      inboxSnapshot = null;
      projectDirectory = null;
      lastTasks.clear();
      watchedIssuesCache.clear();
      projectLinksCache.clear();
      scopedFeedCache.clear();
      cachedToken = null;
      expiresAtMs = 0;
    }
  }

  function resetAuthBackoff() {
    consecutiveTokenFailures = 0;
    nextTokenRetryAtMs = 0;
    lastTokenError = null;
    lastTokenFailureWasAuth = false;
  }

  function hasFreshToken() {
    if (!cachedToken) return false;
    const remaining = expiresAtMs - now();
    const lead = Math.min(TOKEN_REFRESH_LEAD_MS, Math.max(MIN_TOKEN_REFRESH_MS, Math.floor(DEFAULT_TOKEN_REFRESH_MS * 0.2)));
    return remaining > lead;
  }

  async function ensureToken({ forceRefresh = false, signal } = {}) {
    if (signal?.aborted) {
      throw createAbortError(signal);
    }
    if (!forceRefresh && hasFreshToken()) {
      return cachedToken;
    }
    const currentNow = now();
    if (!forceRefresh && nextTokenRetryAtMs > currentNow) {
      if (lastTokenFailureWasAuth) {
        const err = new Error("Momento authentication temporarily unavailable (backing off).");
        err.code = "auth_backoff";
        err.retryAfterMs = nextTokenRetryAtMs - currentNow;
        throw err;
      }
      const err = new Error("Momento token exchange temporarily unavailable (backing off).");
      err.code = "token_backoff";
      err.transient = true;
      err.retryAfterMs = nextTokenRetryAtMs - currentNow;
      throw err;
    }
    if (!inFlightTokenPromise) {
      inFlightTokenPromise = (async () => {
        // Isolate the shared token exchange from any individual caller's AbortSignal
        // so one aborted caller never kills an in-flight exchange for concurrent callers.
        const exchangeAc = typeof AbortController === "function" ? new AbortController() : null;
        let timeoutId = null;
        if (exchangeAc && typeof tokenExchangeTimeoutMs === "number" && Number.isFinite(tokenExchangeTimeoutMs) && tokenExchangeTimeoutMs > 0) {
          timeoutId = setTimeout(() => {
            exchangeAc.abort(new Error("Momento widget token exchange timed out."));
          }, tokenExchangeTimeoutMs);
          timeoutId?.unref?.();
        }
        try {
          const result = await tokenExchangeImpl({
            baseUrl: validOrigin,
            fetchImpl,
            signal: exchangeAc?.signal,
          });
          const token = typeof result?.token === "string" ? result.token.trim() : "";
          if (!token) {
            throw new Error("Widget token exchange returned an empty token.");
          }
          cachedToken = token;
          expiresAtMs = computeExpiryMs(result.expiresAt ?? result.expires_at ?? null, result.ttl_seconds ?? null, now());
          consecutiveTokenFailures = 0;
          nextTokenRetryAtMs = 0;
          lastTokenError = null;
          lastTokenFailureWasAuth = false;
          return token;
        } catch (err) {
          invalidateToken();
          const delay = retryDelayMs(consecutiveTokenFailures);
          consecutiveTokenFailures += 1;
          nextTokenRetryAtMs = now() + delay;
          lastTokenFailureWasAuth = isTerminalTokenAuthError(err);
          lastTokenError = err instanceof Error ? err.message : String(err);
          throw err;
        } finally {
          if (timeoutId !== null) clearTimeout(timeoutId);
          inFlightTokenPromise = null;
        }
      })();
      // Prevent unhandled rejection if all callers abort before the shared fetch settles.
      inFlightTokenPromise.catch(() => {});
    }
    return raceWithSignal(inFlightTokenPromise, signal);
  }

  async function authedFetch(path, { method = "GET", body, rawBody, signal, accept = "application/json", extraHeaders = {}, keepalive = false, onEarlyError = null } = {}) {
    if (typeof fetchImpl !== "function") {
      throw new Error("Fetch API is unavailable.");
    }
    const resolvedUrl = path.startsWith("http://") || path.startsWith("https://")
      ? path
      : `${validOrigin}${path}`;
    const normalizedMethod = String(method || "GET").toUpperCase();
    const isSseAccept = String(accept || "").toLowerCase().includes("text/event-stream");
    const canRetryIdempotentGet = (normalizedMethod === "GET" || normalizedMethod === "HEAD") && !isSseAccept;
    const execute = async (token) => {
      const headers = {
        Accept: accept,
        Authorization: `Bearer ${token}`,
        "X-Momento-Client": "t3-infinity-pill",
        ...extraHeaders,
      };
      const init = {
        method,
        mode: "cors",
        credentials: "omit",
        cache: "no-store",
        headers,
        signal,
        ...(keepalive ? { keepalive: true } : {}),
      };
      if (rawBody !== undefined) {
        init.body = rawBody;
      } else if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body);
      }
      if (!canRetryIdempotentGet) {
        return fetchImpl(resolvedUrl, init);
      }
      let attempt = 0;
      let reportedRetryError = false;
      for (;;) {
        try {
          const res = await fetchImpl(resolvedUrl, init);
          if (RETRYABLE_GET_STATUSES.has(res.status) && attempt < GET_RETRY_MAX_ATTEMPTS && !signal?.aborted) {
            if (!reportedRetryError && typeof onEarlyError === "function") {
              reportedRetryError = true;
              const retryErr = new Error(`HTTP ${res.status}`);
              retryErr.status = res.status;
              try { onEarlyError(retryErr); } catch { /* ignore listener errors */ }
            }
            try { await res.body?.cancel?.(); } catch { /* ignore body cancel errors */ }
            const delayMs = GET_RETRY_BASE_MS + attempt * GET_RETRY_BACKOFF_STEP_MS;
            attempt += 1;
            await sleepWithSignal(delayMs, signal);
            continue;
          }
          return res;
        } catch (err) {
          if (attempt < GET_RETRY_MAX_ATTEMPTS && isRetryableNetworkError(err, signal)) {
            if (!reportedRetryError && typeof onEarlyError === "function") {
              reportedRetryError = true;
              try { onEarlyError(err); } catch { /* ignore listener errors */ }
            }
            const delayMs = GET_RETRY_BASE_MS + attempt * GET_RETRY_BACKOFF_STEP_MS;
            attempt += 1;
            await sleepWithSignal(delayMs, signal);
            continue;
          }
          throw err;
        }
      }
    };

    let token = await ensureToken({ signal });
    let response = await execute(token);
    if (response.status === 401) {
      invalidateToken(token);
      token = await ensureToken({ forceRefresh: true, signal });
      response = await execute(token);
    }
    return response;
  }

  async function authedJson(path, options = {}) {
    return readJsonResponse(await authedFetch(path, options));
  }

  async function readJsonResponse(response, expectedStatus) {
    if (response.ok && expectedStatus !== undefined && response.status !== expectedStatus) {
      const err = new Error(`HTTP ${response.status}`);
      err.status = response.status;
      try { await response.body?.cancel?.(); } catch { /* no usable response */ }
      throw err;
    }
    const raw = await response.text();
    let parsed = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const message = parsed?.error?.message
        ?? (typeof parsed?.error === "string" ? parsed.error : null)
        ?? parsed?.message
        ?? `HTTP ${response.status}`;
      const err = new Error(message);
      err.status = response.status;
      throw err;
    }
    return parsed ?? {};
  }

  function questionPageItems(data) {
    if (isFailedQuestionEnvelope(data)) throw new InvalidQuestionPageError();
    const items = Array.isArray(data) ? data : data?.items;
    validateQuestionRows(items);
    if ([data.next_cursor, data.nextCursor].some((value) => value != null && !nonBlank(value))
      || ![data.has_more, data.hasMore].every(optionalBoolean)
      || (data.next_cursor !== undefined && data.nextCursor !== undefined && data.next_cursor !== data.nextCursor)
      || (data.has_more !== undefined && data.hasMore !== undefined && data.has_more !== data.hasMore)
      || (data.total !== undefined && (!Number.isSafeInteger(data.total) || data.total < 0))) {
      throw new InvalidQuestionPageError();
    }
    return items;
  }

  async function listQuestions({ status = "open", project = null, threadKey = null, limit = 100 } = {}, signal, onEarlyError = null) {
    const effectiveLimit = typeof limit === "number" && Number.isFinite(limit) && limit > 0
      ? Math.floor(limit)
      : 100;
    const baseParams = new URLSearchParams();
    if (status) baseParams.set("status", status);
    if (typeof project === "string" && project.trim()) baseParams.set("project", project.trim());
    if (typeof threadKey === "string" && threadKey.trim()) baseParams.set("thread_key", threadKey.trim());
    baseParams.set("limit", String(effectiveLimit));
    const baseQs = baseParams.toString();
    const path = `/api/v1/questions${baseQs ? `?${baseQs}` : ""}`;
    return sharedRead(path, signal, async (transport, notifyEarlyError) => {
      const seenIds = new Set();
      const seenCursors = new Set();
      const collected = [];
      let cursor = null;
      let total;
      let truncated = false;

      for (let page = 0; ; page += 1) {
        const params = new URLSearchParams(baseParams);
        if (cursor) params.set("cursor", cursor);
        const qs = params.toString();
        const response = await authedFetch(`/api/v1/questions${qs ? `?${qs}` : ""}`, {
          method: "GET",
          signal: transport,
          onEarlyError: notifyEarlyError,
        });
        // Only a valid empty page can remove cached questions. Reject the
        // whole read if even a later cursor returns a broken response.
        const data = await readJsonResponse(response, 200);
        const pageItems = questionPageItems(data);
        total ??= data.total;
        if (data.total !== undefined && data.total !== total) throw new InvalidQuestionPageError();
        let addedCount = 0;
        for (const item of pageItems) {
          if (seenIds.has(item.id)) continue;
          seenIds.add(item.id);
          collected.push(normalizeMomentoQuestion(item));
          addedCount += 1;
        }
        const nextCursor = (data.next_cursor ?? data.nextCursor)?.trim();
        const hasMore = data.has_more ?? data.hasMore;
        if ((nextCursor && hasMore === false)
          || (total !== undefined && (collected.length > total
            || (collected.length === total && (nextCursor || hasMore))))) {
          throw new InvalidQuestionPageError();
        }
        if (nextCursor) {
          if (seenCursors.has(nextCursor) || addedCount === 0) {
            truncated = true;
            break;
          }
          seenCursors.add(nextCursor);
          cursor = nextCursor;
          continue;
        }
        truncated = hasMore === true
          || (total === undefined && hasMore === undefined && page === 0 && pageItems.length >= effectiveLimit);
        break;
      }
      if (total !== undefined && collected.length !== total) throw new InvalidQuestionPageError();
      Object.defineProperty(collected, "__fetchMeta", {
        value: Object.freeze({
          complete: !truncated,
          truncated,
          failedCount: 0,
        }),
        enumerable: false,
        configurable: true,
      });
      return collected;
    }, onEarlyError);
  }

  async function listQuestionsForThread({
    status = "open",
    project = null,
    routedProjects = [],
    routedTargets = [],
    chatKey = null,
    threadId = null,
    environmentId = null,
    limit = 100,
    onEarlyError = null,
  } = {}, signal) {
    // Momento's `thread_key` filter is exact match and stores bare `threadId`
    // as well as `host_context.chat_key` (`<env>:<threadId>`). Match Momento's
    // `task-feed-embed.tsx` loadQuestions pattern: query each distinct key,
    // explicit routed projects/targets (so >100 global open questions never drop live
    // routed questions), and an unfiltered open questions fetch, deduplicating by `question.id`.
    const threadKeys = new Set();
    const cleanChatKey = typeof chatKey === "string" ? chatKey.trim() : "";
    const cleanThreadId = typeof threadId === "string" ? threadId.trim() : "";
    const cleanEnvId = typeof environmentId === "string" ? environmentId.trim() : "";
    if (cleanChatKey) threadKeys.add(cleanChatKey);
    if (cleanEnvId && cleanThreadId) threadKeys.add(`${cleanEnvId}:${cleanThreadId}`);
    if (cleanThreadId) threadKeys.add(cleanThreadId);
    if (Array.isArray(routedTargets) || routedTargets instanceof Set) {
      for (const rt of routedTargets) {
        if (!rt || typeof rt !== "object") continue;
        const rtChat = typeof rt.chatKey === "string" ? rt.chatKey.trim() : "";
        const rtThread = typeof rt.threadId === "string" ? rt.threadId.trim() : "";
        const rtEnv = typeof rt.environmentId === "string" ? rt.environmentId.trim() : "";
        if (rtChat) threadKeys.add(rtChat);
        if (rtEnv && rtThread) threadKeys.add(`${rtEnv}:${rtThread}`);
        if (rtThread) threadKeys.add(rtThread);
      }
    }

    const projectQueries = [];
    const seenProjects = new Set();
    const addProjectQuery = (raw) => {
      if (typeof raw !== "string") return;
      const clean = raw.trim();
      if (!clean) return;
      const lower = clean.toLowerCase();
      if (seenProjects.has(lower)) return;
      seenProjects.add(lower);
      projectQueries.push(clean);
    };
    addProjectQuery(project);
    if (Array.isArray(routedProjects) || routedProjects instanceof Set) {
      for (const p of routedProjects) addProjectQuery(p);
    }

    const descriptors = [
      ...[...threadKeys].map((key) => ({ kind: "direct", project: null, threadKey: key })),
      ...projectQueries.map((proj) => ({ kind: "project", project: proj, threadKey: null })),
      { kind: "global", project: null, threadKey: null },
    ];
    const subAc = typeof AbortController === "function" ? new AbortController() : null;
    const onOuterAbort = () => subAc?.abort(signal?.reason);
    if (subAc && signal) {
      if (signal.aborted) {
        subAc.abort(signal.reason);
      } else {
        signal.addEventListener("abort", onOuterAbort, { once: true });
      }
    }
    const subSignal = subAc?.signal ?? signal;
    let results;
    try {
      results = await Promise.allSettled(
        descriptors.map((desc) => {
          const p = listQuestions({
            status,
            project: desc.project,
            threadKey: desc.threadKey,
            limit,
          }, subSignal, onEarlyError);
          p.then(undefined, (err) => {
            if (err && err?.name !== "AbortError") {
              if (isMomentoAuthError(err)) {
                subAc?.abort(err);
              }
              if (typeof onEarlyError === "function") onEarlyError(err);
            }
          });
          return p;
        }),
      );
    } finally {
      if (subAc && signal) {
        signal.removeEventListener("abort", onOuterAbort);
      }
    }
    const seen = new Set();
    const merged = [];
    const errors = [];
    let succeeded = 0;
    let failedCount = 0;
    let globalComplete = false;
    let directComplete = true;
    let anyTruncated = false;
    const completedProjects = new Set();
    const completedThreadKeys = new Set();

    for (let i = 0; i < results.length; i += 1) {
      const res = results[i];
      const desc = descriptors[i];
      if (res.status === "fulfilled" && Array.isArray(res.value)) {
        succeeded += 1;
        const meta = res.value.__fetchMeta;
        const isTruncated = Boolean(meta ? meta.truncated : res.value.length >= limit);
        if (isTruncated) anyTruncated = true;
        if (desc.kind === "global") {
          globalComplete = !isTruncated;
        } else if (desc.kind === "direct") {
          if (isTruncated) {
            directComplete = false;
          } else if (desc.threadKey) {
            completedThreadKeys.add(desc.threadKey);
          }
        } else if (desc.kind === "project" && !isTruncated && desc.project) {
          completedProjects.add(desc.project.toLowerCase());
        }
        for (const item of res.value) {
          const id = item?.id;
          if (id && seen.has(id)) continue;
          if (id) seen.add(id);
          merged.push(item);
        }
      } else {
        failedCount += 1;
        if (desc.kind === "direct") directComplete = false;
        if (res.status === "rejected") {
          errors.push(res.reason);
        }
      }
    }
    const authErrors = errors.filter((err) => isMomentoAuthError(err));
    if (authErrors.length > 0) {
      throw pickHighestSeverityMomentoError(authErrors);
    }
    if (succeeded === 0 && errors.length > 0) {
      throw pickHighestSeverityMomentoError(errors);
    }
    Object.defineProperty(merged, "__fetchMeta", {
      value: Object.freeze({
        complete: failedCount === 0 && !anyTruncated,
        globalComplete: failedCount === 0 && globalComplete,
        directComplete: failedCount === 0 && directComplete,
        truncated: anyTruncated,
        completedProjects,
        completedThreadKeys,
        failedCount,
      }),
      enumerable: false,
      configurable: true,
    });
    return merged;
  }

function validateMarkdownReviewPayloadSize(answersMap) {
  if (!answersMap || typeof answersMap !== "object") return;
  for (const entry of Object.values(answersMap)) {
    const edited = entry?.markdown_review?.edited_content;
    if (typeof edited === "string") {
      const actualBytes = utf8ByteLength(edited);
      if (actualBytes > MAX_MARKDOWN_REVIEW_CONTENT_BYTES) {
        const err = new Error(
          `Edited markdown exceeds the ${MAX_MARKDOWN_REVIEW_CONTENT_BYTES.toLocaleString("en-US")}-byte limit (${actualBytes.toLocaleString("en-US")} bytes).`,
        );
        err.code = "MARKDOWN_REVIEW_CONTENT_TOO_LARGE";
        throw err;
      }
    }
    const comments = Array.isArray(entry?.markdown_review?.comments) ? entry.markdown_review.comments : [];
    for (const item of comments) {
      if (typeof item?.comment !== "string") continue;
      const charCount = unicodeCharCount(item.comment);
      if (charCount > MAX_MARKDOWN_REVIEW_COMMENT_CHARS) {
        const err = new Error(
          `Comment exceeds the ${MAX_MARKDOWN_REVIEW_COMMENT_CHARS.toLocaleString("en-US")}-character limit (${charCount.toLocaleString("en-US")} characters).`,
        );
        err.code = "MARKDOWN_REVIEW_COMMENT_TOO_LONG";
        throw err;
      }
    }
  }
}

  async function answerQuestion(id, body, signal) {
    if (typeof id !== "string" || !id.trim()) {
      throw new Error("Question ID is required.");
    }
    validateMarkdownReviewPayloadSize(body?.answers);
    return authedJson(`/api/v1/questions/${encodeURIComponent(id.trim())}/answer`, {
      method: "POST",
      body,
      signal,
    });
  }

  async function dismissQuestion(id, signal) {
    if (typeof id !== "string" || !id.trim()) {
      throw new Error("Question ID is required.");
    }
    return authedJson(`/api/v1/questions/${encodeURIComponent(id.trim())}/dismiss`, {
      method: "POST",
      signal,
    });
  }

  async function saveQuestionDraft(id, draftAnswers, { merge = true, keepalive = false, signal, clientId = null, clientSeq = null } = {}) {
    if (typeof id !== "string" || !id.trim()) {
      throw new Error("Question ID is required.");
    }
    validateMarkdownReviewPayloadSize(draftAnswers);
    const body = {
      draft_answers: draftAnswers,
      merge: Boolean(merge),
    };
    const validClientId = typeof clientId === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(clientId)
      ? clientId
      : null;
    const validClientSeq = Number.isSafeInteger(clientSeq) && clientSeq >= 1
      ? clientSeq
      : null;
    if (validClientId && validClientSeq !== null) {
      body.client_id = validClientId;
      body.client_seq = validClientSeq;
    }
    const serializedBody = JSON.stringify(body);
    const effectiveKeepalive = Boolean(keepalive) && utf8ByteLength(serializedBody) <= FETCH_KEEPALIVE_MAX_BYTES;
    const response = await authedFetch(`/api/v1/questions/${encodeURIComponent(id.trim())}/draft`, {
      method: "PUT",
      rawBody: serializedBody,
      extraHeaders: { "Content-Type": "application/json" },
      keepalive: effectiveKeepalive,
      signal,
    });
    if (response.status === 409) {
      return null;
    }
    const raw = await response.text();
    let parsed = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const message = parsed?.error?.message
        ?? (typeof parsed?.error === "string" ? parsed.error : null)
        ?? parsed?.message
        ?? `HTTP ${response.status}`;
      const err = new Error(message);
      err.status = response.status;
      throw err;
    }
    return parsed ?? {};
  }

  async function listIssues({ status = null, project = null, threadKey = null, limit = 100, sort = null } = {}, signal, onEarlyError = null) {
    const params = new URLSearchParams();
    if (typeof status === "string" && status.trim()) params.set("status", status.trim());
    if (typeof project === "string" && project.trim()) params.set("project", project.trim());
    if (typeof threadKey === "string" && threadKey.trim()) params.set("thread_key", threadKey.trim());
    if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) params.set("limit", String(Math.floor(limit)));
    if (sort) params.set("sort", sort);
    const qs = params.toString();
    const data = await authedJson(`/api/v1/issues${qs ? `?${qs}` : ""}`, {
      method: "GET",
      signal,
      onEarlyError,
    });
    return Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : []);
  }

  async function listActiveAndWaitingIssues({ project = null, threadKey = null, limit = 100 } = {}, signal, onEarlyError = null) {
    return listIssues({
      status: ACTIVE_AND_WAITING_QUERY_STATUSES.join(","),
      project,
      threadKey,
      limit,
    }, signal, onEarlyError);
  }

  function writeWatchedIssuesCache(threadKey, items) {
    if (watchedIssuesCache.has(threadKey)) {
      watchedIssuesCache.delete(threadKey);
    }
    watchedIssuesCache.set(threadKey, items);
    while (watchedIssuesCache.size > MAX_WATCHED_ISSUES_CACHE_ENTRIES) {
      const oldestKey = watchedIssuesCache.keys().next().value;
      if (oldestKey === undefined) break;
      watchedIssuesCache.delete(oldestKey);
    }
  }

  function getCachedWatchedIssues(threadKey) {
    const cleanKey = typeof threadKey === "string" ? threadKey.trim() : "";
    if (!cleanKey || !watchedIssuesCache.has(cleanKey)) return null;
    const cached = watchedIssuesCache.get(cleanKey);
    watchedIssuesCache.delete(cleanKey);
    watchedIssuesCache.set(cleanKey, cached);
    return cached;
  }

  async function fetchWatchedIssues({
    threadKey,
    includeCompleted = true,
    limit = WATCHED_ISSUES_DEFAULT_LIMIT,
  } = {}, signal = undefined, onEarlyError = null) {
    const cleanKey = typeof threadKey === "string" ? threadKey.trim() : "";
    if (!cleanKey) return [];
    const params = new URLSearchParams();
    params.set("thread_key", cleanKey);
    params.set("include_completed", includeCompleted ? "true" : "false");
    if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) {
      params.set("limit", String(Math.floor(limit)));
    }
    const response = await authedFetch(`/api/v1/watched-issues?${params.toString()}`, {
      method: "GET",
      signal,
      onEarlyError,
    });
    if (response.status === 401 || response.status === 403) {
      watchedIssuesCache.clear();
    }
    const data = await readJsonResponse(response);
    const rawItems = Array.isArray(data?.items)
      ? data.items
      : (Array.isArray(data) ? data : null);
    if (!rawItems) {
      throw Object.assign(new Error("Invalid Momento watched-issues response."), {
        code: "invalid_watched_issues_response",
      });
    }
    const normalized = rawItems
      .map((item) => normalizeWatchedIssueItem(item, validOrigin))
      .filter(Boolean);
    writeWatchedIssuesCache(cleanKey, normalized);
    return normalized;
  }

  async function watchIssue({
    issueId,
    threadKey,
    threadLink = null,
    note = null,
  } = {}, signal = undefined) {
    const cleanIssueId = typeof issueId === "string" ? issueId.trim() : "";
    const cleanThreadKey = typeof threadKey === "string" ? threadKey.trim() : "";
    if (!cleanIssueId || !cleanThreadKey) {
      throw new Error("issueId and threadKey are required.");
    }
    const body = {
      issue_id: cleanIssueId,
      thread_key: cleanThreadKey,
    };
    if (typeof threadLink === "string" && threadLink.trim()) {
      body.thread_link = threadLink.trim();
    }
    if (typeof note === "string" && note.trim()) {
      body.note = note.trim();
    }
    const data = await authedJson("/api/v1/watched-issues", {
      method: "POST",
      body,
      signal,
    });
    return data ?? {};
  }

  async function unwatchIssue({ issueId, threadKey } = {}, signal = undefined) {
    const cleanIssueId = typeof issueId === "string" ? issueId.trim() : "";
    const cleanThreadKey = typeof threadKey === "string" ? threadKey.trim() : "";
    if (!cleanIssueId || !cleanThreadKey) {
      throw new Error("issueId and threadKey are required.");
    }
    const params = new URLSearchParams();
    params.set("thread_key", cleanThreadKey);
    const response = await authedFetch(
      `/api/v1/watched-issues/${encodeURIComponent(cleanIssueId)}?${params.toString()}`,
      {
        method: "DELETE",
        accept: "application/json",
        signal,
      },
    );
    if (!response.ok && response.status !== 404) {
      const err = new Error(`Unwatch failed with status ${response.status}.`);
      err.status = response.status;
      throw err;
    }
    return { ok: true, status: response.status };
  }

  function listProjects(signal, onEarlyError = null) {
    return sharedRead("projects", signal, readProjects, onEarlyError);
  }

  const MAX_PROJECT_PAGES = 20;

  async function readProjects(signal, onEarlyError) {
    const invalid = () => Object.assign(new Error("Invalid Momento projects response."), {
      code: "invalid_projects_response",
    });
    const valid = [];
    const seenKeys = new Set();
    const seenCursors = new Set();
    let cursor = null;

    for (let page = 0; page < MAX_PROJECT_PAGES; page += 1) {
      const path = cursor
        ? `/api/v1/projects?cursor=${encodeURIComponent(cursor)}`
        : "/api/v1/projects";
      const response = await authedFetch(path, { method: "GET", signal, onEarlyError });
      if (response.status === 401 || response.status === 403) {
        projectDirectory = null;
        inboxSnapshot = null;
        lastTasks.clear();
        watchedIssuesCache.clear();
        projectLinksCache.clear();
        scopedFeedCache.clear();
      }
      const data = await readJsonResponse(response);
      const projects = Array.isArray(data) ? data : data?.items;
      // An empty list confirms removal only after a complete, valid response.
      if (response.status !== 200 || !Array.isArray(projects)) throw invalid();
      for (const project of projects) {
        // Keep structural errors distinct from labels that have no REST route.
        const rawKey = project?.key ?? project?.slug;
        if (typeof rawKey !== "string" || !rawKey.trim()) throw invalid();
        const trimmedKey = rawKey.trim();
        if (!isOwnerRepo(trimmedKey)) continue;
        const lowerKey = trimmedKey.toLowerCase();
        if (seenKeys.has(lowerKey)) continue;
        seenKeys.add(lowerKey);
        valid.push(trimmedKey === project.key ? project : { ...project, key: trimmedKey });
      }
      const nextCursor = !Array.isArray(data) && typeof data?.next_cursor === "string"
        ? data.next_cursor.trim()
        : "";
      if (!nextCursor || seenCursors.has(nextCursor)) break;
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    if (!signal.aborted) {
      projectDirectory = { projects: valid, keys: seenKeys, at: now() };
    }
    return valid;
  }

  async function getQuestion(id, signal) {
    if (typeof id !== "string") {
      throw new Error("Question ID is required.");
    }
    const cleanId = id.trim();
    if (!cleanId || cleanId === "." || cleanId === ".." || cleanId.includes("/") || cleanId.includes("\\") || cleanId.includes("\0")) {
      throw new Error("Question ID is required.");
    }
    const data = await readJsonResponse(
      await authedFetch(`/api/v1/questions/${encodeURIComponent(cleanId)}`, { method: "GET", signal }),
      200,
    );
    if (!isRecord(data) || isFailedQuestionEnvelope(data)
      || !validQuestionRow("question" in data ? data.question : data)) {
      throw new Error("Invalid Momento question detail.");
    }
    return normalizeMomentoQuestion(data);
  }

  const MIN_UPLOAD_TIMEOUT_MS = 120_000;
  // Match Momento's server-side attachment deadline (60s + size / 128 KiB/s) plus margin
  // so large mobile uploads (e.g. 100 MiB+ videos) do not hit a fixed 120s OkHttp callTimeout.
  const UPLOAD_MIN_THROUGHPUT_BYTES_PER_SEC = 128 * 1024;
  const UPLOAD_TIMEOUT_BASE_MS = 90_000;
  const MAX_UPLOAD_TIMEOUT_MS = 3_600_000;

  function computeUploadTimeoutMs(file, explicitTimeoutMs) {
    if (typeof explicitTimeoutMs === "number" && Number.isFinite(explicitTimeoutMs) && explicitTimeoutMs > 0) {
      return explicitTimeoutMs;
    }
    const sizeBytes = typeof file?.size === "number" && Number.isFinite(file.size) && file.size > 0
      ? file.size
      : 0;
    if (sizeBytes <= 0) {
      return MIN_UPLOAD_TIMEOUT_MS;
    }
    const scaledMs = UPLOAD_TIMEOUT_BASE_MS + Math.ceil((sizeBytes / UPLOAD_MIN_THROUGHPUT_BYTES_PER_SEC) * 1000);
    return Math.min(MAX_UPLOAD_TIMEOUT_MS, Math.max(MIN_UPLOAD_TIMEOUT_MS, scaledMs));
  }

  function isReactNativeFilePart(file) {
    return (
      Boolean(file) &&
      typeof file === "object" &&
      typeof file.uri === "string" &&
      file.uri.trim().length > 0 &&
      !(typeof Blob === "function" && file instanceof Blob)
    );
  }

  function appendUploadFile(form, file, filename) {
    const resolvedName = filename ?? file?.name ?? "attachment";
    if (isReactNativeFilePart(file)) {
      const part = {
        uri: file.uri,
        name: resolvedName,
        type: (typeof file.type === "string" && file.type.trim())
          ? file.type.trim()
          : "application/octet-stream",
      };
      form.append("file", part);
      return part;
    }
    form.append("file", file, resolvedName);
    return file;
  }

  function uploadFormWithXhr(url, form, token, { signal, onProgress, timeoutMs, XhrCtor }) {
    return new Promise((resolve, reject) => {
      const xhr = new XhrCtor();
      let settled = false;
      const cleanup = () => {
        if (signal && typeof signal.removeEventListener === "function") {
          signal.removeEventListener("abort", onAbort);
        }
      };
      const finishResolve = (res) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(res);
      };
      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };
      const onAbort = () => {
        try {
          xhr.abort();
        } catch {
          // Ignore abort errors.
        }
        const abortErr = typeof DOMException === "function"
          ? new DOMException("Upload aborted.", "AbortError")
          : Object.assign(new Error("Upload aborted."), { name: "AbortError" });
        finishReject(abortErr);
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      xhr.open("POST", url, true);
      xhr.withCredentials = false;
      const effectiveTimeoutMs =
        typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
          ? timeoutMs
          : MIN_UPLOAD_TIMEOUT_MS;
      xhr.timeout = effectiveTimeoutMs;
      xhr.setRequestHeader("Accept", "application/json");
      xhr.setRequestHeader("Authorization", `Bearer ${token}`);
      xhr.setRequestHeader("X-Momento-Client", "t3-infinity-pill");
      if (typeof onProgress === "function" && xhr.upload) {
        let lastEmittedPercent = -1;
        let lastEmittedAtMs = 0;
        const UPLOAD_PROGRESS_THROTTLE_MS = 100;
        xhr.upload.onprogress = (evt) => {
          if (!evt) return;
          const loaded = typeof evt.loaded === "number" && Number.isFinite(evt.loaded) ? Math.max(0, evt.loaded) : 0;
          const total = evt.lengthComputable && typeof evt.total === "number" && Number.isFinite(evt.total) && evt.total > 0
            ? evt.total
            : 0;
          const percent = total > 0 ? Math.max(0, Math.min(100, Math.round((loaded / total) * 100))) : 0;
          if (percent === lastEmittedPercent) return;
          const ts = now();
          const isTerminal = percent === 0 || percent === 100;
          const bigStep = lastEmittedPercent >= 0 && Math.abs(percent - lastEmittedPercent) >= 15;
          if (!isTerminal && !bigStep && lastEmittedAtMs > 0 && ts - lastEmittedAtMs < UPLOAD_PROGRESS_THROTTLE_MS) {
            return;
          }
          lastEmittedPercent = percent;
          lastEmittedAtMs = ts;
          try {
            onProgress({ loaded, total, percent });
          } catch {
            // Ignore listener errors.
          }
        };
      }
      xhr.onload = () => {
        const status = typeof xhr.status === "number" ? xhr.status : 0;
        const ok = status >= 200 && status < 300;
        const text = typeof xhr.responseText === "string" ? xhr.responseText : "";
        finishResolve({
          ok,
          status,
          text: async () => text,
        });
      };
      xhr.onerror = () => {
        finishReject(new TypeError("Network request failed."));
      };
      xhr.ontimeout = () => {
        const timeoutErr = Object.assign(
          new Error(`Upload timed out after ${Math.round(effectiveTimeoutMs / 1000)}s.`),
          { name: "TimeoutError", code: "ETIMEDOUT" },
        );
        finishReject(timeoutErr);
      };
      xhr.onabort = () => {
        const abortErr = typeof DOMException === "function"
          ? new DOMException("Upload aborted.", "AbortError")
          : Object.assign(new Error("Upload aborted."), { name: "AbortError" });
        finishReject(abortErr);
      };
      try {
        xhr.send(form);
      } catch (err) {
        finishReject(err);
      }
    });
  }

  async function uploadProjectAttachment(project, file, filename = undefined, signal = undefined) {
    if (typeof project !== "string" || !project.trim() || !/^[^/\s]+\/[^/\s]+$/.test(project.trim())) {
      throw new Error("Project slug (owner/repo) is required.");
    }
    if (!file) {
      throw new Error("Attachment file is required.");
    }
    const [owner, repo] = project.trim().split("/");
    const form = new FormData();
    appendUploadFile(form, file, filename);
    const response = await authedFetch(
      `/api/v1/projects/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/attachments`,
      {
        method: "POST",
        rawBody: form,
        accept: "application/json",
        signal,
      },
    );
    const raw = await response.text();
    let parsed = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const fallback = response.status === 503
        ? "Object storage is not configured on this server."
        : `Upload failed with status ${response.status}.`;
      const message = parsed?.error?.message
        ?? (typeof parsed?.error === "string" ? parsed.error : null)
        ?? parsed?.message
        ?? fallback;
      const err = new Error(message);
      err.status = response.status;
      throw err;
    }
    return parsed ?? {};
  }

  async function uploadQuestionAttachment(id, file, filename = undefined, signal = undefined, options = undefined) {
    if (typeof id !== "string" || !id.trim()) {
      throw new Error("Question ID is required.");
    }
    if (!file) {
      throw new Error("Attachment file is required.");
    }
    const onProgress = typeof options === "function"
      ? options
      : (typeof options?.onProgress === "function" ? options.onProgress : null);
    const explicitTimeoutMs = typeof options === "object" && options !== null ? options.timeoutMs : undefined;
    const timeoutMs = computeUploadTimeoutMs(file, explicitTimeoutMs);
    const form = new FormData();
    appendUploadFile(form, file, filename);
    const uploadPath = `/api/v1/questions/${encodeURIComponent(id.trim())}/attachments`;
    const XhrCtor = typeof globalThis.XMLHttpRequest === "function" ? globalThis.XMLHttpRequest : null;
    let response;
    if (onProgress && XhrCtor) {
      const resolvedUrl = uploadPath.startsWith("http://") || uploadPath.startsWith("https://")
        ? uploadPath
        : `${validOrigin}${uploadPath}`;
      let token = await ensureToken({ signal });
      response = await uploadFormWithXhr(resolvedUrl, form, token, { signal, onProgress, timeoutMs, XhrCtor });
      if (response.status === 401) {
        invalidateToken(token);
        token = await ensureToken({ forceRefresh: true, signal });
        const retryForm = new FormData();
        appendUploadFile(retryForm, file, filename);
        response = await uploadFormWithXhr(resolvedUrl, retryForm, token, { signal, onProgress, timeoutMs, XhrCtor });
      }
    } else {
      response = await authedFetch(uploadPath, {
        method: "POST",
        rawBody: form,
        accept: "application/json",
        signal,
      });
    }
    const raw = await response.text();
    let parsed = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const fallback = response.status === 503
        ? "Object storage is not configured on this server."
        : `Upload failed with status ${response.status}.`;
      const message = parsed?.error?.message
        ?? (typeof parsed?.error === "string" ? parsed.error : null)
        ?? parsed?.message
        ?? fallback;
      const err = new Error(message);
      err.status = response.status;
      throw err;
    }
    if (onProgress) {
      const size = typeof file?.size === "number" && Number.isFinite(file.size) && file.size > 0
        ? file.size
        : (typeof parsed?.size_bytes === "number" && Number.isFinite(parsed.size_bytes) && parsed.size_bytes > 0 ? parsed.size_bytes : 0);
      try {
        onProgress({ loaded: size, total: size, percent: 100 });
      } catch {
        // Ignore listener errors.
      }
    }
    return parsed ?? {};
  }

  async function deleteQuestionAttachment(id, attachmentId, signal = undefined) {
    if (typeof id !== "string" || !id.trim() || typeof attachmentId !== "string" || !attachmentId.trim()) {
      throw new Error("Question ID and attachment ID are required.");
    }
    const response = await authedFetch(
      `/api/v1/questions/${encodeURIComponent(id.trim())}/attachments/${encodeURIComponent(attachmentId.trim())}`,
      {
        method: "DELETE",
        accept: "application/json",
        signal,
      },
    );
    if (!response.ok && response.status !== 404) {
      const raw = await response.text().catch(() => "");
      let parsed = null;
      try {
        parsed = raw ? JSON.parse(raw) : null;
      } catch {
        parsed = null;
      }
      const err = new Error(parsed?.error?.message ?? `Delete failed with status ${response.status}.`);
      err.status = response.status;
      throw err;
    }
  }

  async function listAdrs({
    project = null,
    status = null,
    issueId = null,
    q = null,
    cursor = null,
    limit = null,
    implementationStatus = null,
    hasConflicts = null,
  } = {}, signal, onEarlyError = null) {
    const params = new URLSearchParams();
    if (typeof project === "string" && project.trim()) params.set("project", project.trim());
    if (typeof status === "string" && status.trim()) params.set("status", status.trim());
    if (typeof issueId === "string" && issueId.trim()) params.set("issue_id", issueId.trim());
    if (typeof q === "string" && q.trim()) params.set("q", q.trim());
    if (typeof cursor === "string" && cursor.trim()) params.set("cursor", cursor.trim());
    if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) params.set("limit", String(Math.floor(limit)));
    if (typeof implementationStatus === "string" && implementationStatus.trim()) {
      params.set("implementation_status", implementationStatus.trim());
    }
    if (hasConflicts === true) params.set("has_conflicts", "true");
    const qs = params.toString();
    const path = `/api/v1/adrs${qs ? `?${qs}` : ""}`;
    return sharedRead(path, signal, async (transport, notifyEarlyError) => {
      const response = await authedFetch(path, {
        method: "GET",
        signal: transport,
        onEarlyError: notifyEarlyError,
      });
      if (response.status === 404 || response.status === 501) {
        try { await response.body?.cancel?.(); } catch { /* ignore */ }
        return {
          adrs: [],
          next_cursor: null,
          counts_by_status: createEmptyAdrCounts(),
          unsupported: true,
        };
      }
      const data = await readJsonResponse(response, 200);
      const rawAdrs = Array.isArray(data?.adrs) ? data.adrs : (Array.isArray(data) ? data : []);
      const adrs = rawAdrs.map(normalizeAdrSummary).filter(Boolean);
      const rawCounts = data?.counts_by_status && typeof data.counts_by_status === "object"
        ? data.counts_by_status
        : null;
      const countsByStatus = createEmptyAdrCounts();
      if (rawCounts) {
        for (const key of ADR_STATUSES) {
          const val = rawCounts[key];
          countsByStatus[key] = typeof val === "number" && Number.isFinite(val) && val >= 0
            ? Math.floor(val)
            : 0;
        }
      } else {
        for (const adr of adrs) {
          if (adr.status in countsByStatus) countsByStatus[adr.status] += 1;
        }
      }
      return {
        adrs,
        next_cursor: typeof data?.next_cursor === "string" && data.next_cursor.trim() ? data.next_cursor.trim() : null,
        counts_by_status: countsByStatus,
        unsupported: false,
      };
    }, onEarlyError);
  }

  async function getAdr(id, signal) {
    const cleanId = typeof id === "string" ? id.trim() : "";
    if (!cleanId) {
      throw new Error("ADR ID is required.");
    }
    const data = await readJsonResponse(
      await authedFetch(`/api/v1/adrs/${encodeURIComponent(cleanId)}`, { method: "GET", signal }),
      200,
    );
    const normalized = normalizeAdrDetail(data);
    if (!normalized) {
      throw new Error("Invalid Momento ADR detail.");
    }
    return normalized;
  }

  async function decideAdr(id, body, { idempotencyKey = null, signal } = {}) {
    const cleanId = typeof id === "string" ? id.trim() : "";
    if (!cleanId) {
      throw new Error("ADR ID is required.");
    }
    const validation = validateAdrDecisionPayload(body);
    if (!validation.valid) {
      const err = new Error(validation.error);
      if (validation.code) err.code = validation.code;
      throw err;
    }
    const key = typeof idempotencyKey === "string" && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : buildAdrIdempotencyKey("adr-decision");
    const payload = { decision: String(body.decision).trim().toLowerCase() };
    if (typeof body.comment === "string" && body.comment.trim()) payload.comment = body.comment.trim();
    if (typeof body.edited_markdown === "string") payload.edited_markdown = body.edited_markdown;
    if (Array.isArray(body.inline_comments)) payload.inline_comments = body.inline_comments;
    if (Number.isInteger(body.expected_revision) && body.expected_revision >= 0) {
      payload.expected_revision = body.expected_revision;
    }
    if (typeof body.superseded_by === "string" && body.superseded_by.trim()) {
      payload.superseded_by = body.superseded_by.trim();
    }
    return authedJson(`/api/v1/adrs/${encodeURIComponent(cleanId)}/decision`, {
      method: "POST",
      body: payload,
      extraHeaders: { "Idempotency-Key": key },
      signal,
    });
  }

  async function patchAdr(id, body, { idempotencyKey = null, signal } = {}) {
    const cleanId = typeof id === "string" ? id.trim() : "";
    if (!cleanId) {
      throw new Error("ADR ID is required.");
    }
    if (!body || typeof body !== "object" || typeof body.body_markdown !== "string") {
      throw new Error("body_markdown string is required.");
    }
    const bytes = utf8ByteLength(body.body_markdown);
    if (bytes > MAX_ADR_CONTENT_BYTES) {
      const err = new Error(
        `Edited markdown exceeds the ${MAX_ADR_CONTENT_BYTES.toLocaleString("en-US")}-byte limit (${bytes.toLocaleString("en-US")} bytes).`,
      );
      err.code = "MARKDOWN_REVIEW_CONTENT_TOO_LARGE";
      throw err;
    }
    const key = typeof idempotencyKey === "string" && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : buildAdrIdempotencyKey("adr-patch");
    const payload = { body_markdown: body.body_markdown };
    if (Number.isInteger(body.expected_revision) && body.expected_revision >= 0) {
      payload.expected_revision = body.expected_revision;
    }
    return authedJson(`/api/v1/adrs/${encodeURIComponent(cleanId)}`, {
      method: "PATCH",
      body: payload,
      extraHeaders: { "Idempotency-Key": key },
      signal,
    });
  }

  async function listAdrComments(adrId, { limit = null, cursor = null } = {}, signal) {
    const cleanId = typeof adrId === "string" ? adrId.trim() : "";
    if (!cleanId) {
      throw new Error("ADR ID is required.");
    }
    const params = new URLSearchParams();
    if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) params.set("limit", String(Math.floor(limit)));
    if (typeof cursor === "string" && cursor.trim()) params.set("cursor", cursor.trim());
    const qs = params.toString();
    const path = `/api/v1/adrs/${encodeURIComponent(cleanId)}/comments${qs ? `?${qs}` : ""}`;
    const data = await readJsonResponse(
      await authedFetch(path, { method: "GET", signal }),
      200,
    );
    const rawComments = Array.isArray(data?.comments) ? data.comments : (Array.isArray(data) ? data : []);
    return {
      comments: rawComments.map(normalizeAdrComment).filter(Boolean),
      next_cursor: typeof data?.next_cursor === "string" && data.next_cursor.trim() ? data.next_cursor.trim() : null,
    };
  }

  async function addAdrComment(adrId, body, { idempotencyKey = null, signal } = {}) {
    const cleanId = typeof adrId === "string" ? adrId.trim() : "";
    if (!cleanId) {
      throw new Error("ADR ID is required.");
    }
    const cleanBody = typeof body?.body === "string" ? body.body.trim() : "";
    if (!cleanBody) {
      const err = new Error("Comment body is required.");
      err.code = "ADR_COMMENT_REQUIRED";
      throw err;
    }
    const payload = { body: cleanBody };
    const rawKind = typeof body?.kind === "string" ? body.kind.trim().toLowerCase() : "";
    if (rawKind === "question" || rawKind === "reply" || rawKind === "comment") {
      payload.kind = rawKind;
    }
    if (Number.isInteger(body?.reply_to) && body.reply_to > 0) {
      payload.reply_to = body.reply_to;
    }
    const key = typeof idempotencyKey === "string" && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : buildAdrIdempotencyKey(`adr-comment-${cleanId}`);
    const data = await readJsonResponse(
      await authedFetch(`/api/v1/adrs/${encodeURIComponent(cleanId)}/comments`, {
        method: "POST",
        body: payload,
        extraHeaders: { "Idempotency-Key": key },
        signal,
      }),
      201,
    );
    const rawComment = data?.comment && typeof data.comment === "object" ? data.comment : data;
    const normalized = normalizeAdrComment(rawComment);
    if (!normalized) {
      throw new Error("Invalid Momento ADR comment response.");
    }
    return { comment: normalized };
  }

  async function getOrchestratorStatus(project, query = undefined, signal = undefined, onEarlyError = null) {
    if (!isOwnerRepo(project) || (projectDirectory && !projectDirectory.keys.has(project.trim().toLowerCase()))) {
      return null;
    }
    const params = new URLSearchParams();
    if (query && typeof query === "object") {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
      }
    }
    const qs = params.toString();
    const path = `/api/v1/projects/${attachmentProjectPath(project.trim())}/orchestrator-status${qs ? `?${qs}` : ""}`;
    return sharedRead(path, signal, (transport, notify) => authedJson(path, {
      method: "GET",
      signal: transport,
      // A failed CORS preflight looks like a network TypeError. It says
      // nothing about the health of the questions or projects feeds.
      onEarlyError: (err) => { if (!isStatusFetchFailure(err)) notify(err); },
    }), onEarlyError);
  }

  async function listProjectLinks(project, signal = undefined, onEarlyError = null) {
    if (!isOwnerRepo(project)) return [];
    const trimmed = project.trim();
    const cacheKey = trimmed.toLowerCase();
    const cached = projectLinksCache.get(cacheKey);
    if (cached && now() - cached.at < PROJECT_LINKS_CACHE_TTL_MS) {
      return cached.items;
    }
    const path = `/api/v1/projects/${projectSegment(trimmed)}/links`;
    const items = await sharedRead(`links:${cacheKey}`, signal, async (transport, notify) => {
      const data = await authedJson(path, {
        method: "GET",
        signal: transport,
        onEarlyError: notify,
      });
      const list = Array.isArray(data?.items) ? data.items : (Array.isArray(data) ? data : []);
      if (!transport.aborted) {
        projectLinksCache.set(cacheKey, { at: now(), items: list });
      }
      return list;
    }, onEarlyError);
    return items;
  }

  const MAX_ICON_DATA_URI_ENTRIES = 512;
  const MAX_ICON_DATA_URI_TOTAL_BYTES = 32 * 1024 * 1024;
  const MAX_SINGLE_ICON_BYTES = 10 * 1024 * 1024;
  const ICON_DOWNSCALE_THRESHOLD_BYTES = 128 * 1024;
  const ICON_DOWNSCALE_MAX_DIM = 128;
  const iconDataUriCache = new Map();
  let iconDataUriCacheBytes = 0;
  const iconFetchInFlight = new Map();

  function iconCacheEntryBytes(value) {
    return typeof value === "string" ? value.length * 2 : 0;
  }

  function readIconDataUriCache(key) {
    if (!iconDataUriCache.has(key)) return undefined;
    const value = iconDataUriCache.get(key);
    // Refresh LRU order on cache hit.
    iconDataUriCache.delete(key);
    iconDataUriCache.set(key, value);
    return value;
  }

  function writeIconDataUriCache(key, value) {
    const entryBytes = iconCacheEntryBytes(value);
    if (entryBytes > MAX_ICON_DATA_URI_TOTAL_BYTES) {
      return;
    }
    if (iconDataUriCache.has(key)) {
      iconDataUriCacheBytes -= iconCacheEntryBytes(iconDataUriCache.get(key));
      iconDataUriCache.delete(key);
    }
    iconDataUriCache.set(key, value);
    iconDataUriCacheBytes += entryBytes;
    while (
      iconDataUriCache.size > MAX_ICON_DATA_URI_ENTRIES
      || (iconDataUriCacheBytes > MAX_ICON_DATA_URI_TOTAL_BYTES && iconDataUriCache.size > 1)
    ) {
      const oldestKey = iconDataUriCache.keys().next().value;
      if (oldestKey === undefined || oldestKey === key) break;
      iconDataUriCacheBytes -= iconCacheEntryBytes(iconDataUriCache.get(oldestKey));
      iconDataUriCache.delete(oldestKey);
    }
  }

  async function blobToIconDataUri(blob, fallbackMediaType) {
    if (typeof FileReader === "function") {
      let dataUri = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === "string") resolve(reader.result);
          else reject(new Error("Icon could not be read."));
        };
        reader.onerror = () => reject(reader.error ?? new Error("Icon could not be read."));
        reader.readAsDataURL(blob);
      });
      if (typeof dataUri === "string" && /^data:[^;,]*;base64,/i.test(dataUri)) {
        const uriMime = dataUri.slice(5, dataUri.indexOf(";")).trim().toLowerCase();
        if (!ALLOWED_ICON_MEDIA_TYPES.has(uriMime)) {
          dataUri = `data:${fallbackMediaType};base64,${dataUri.slice(dataUri.indexOf(",") + 1)}`;
        }
      }
      return dataUri;
    }
    if (typeof blob?.arrayBuffer === "function") {
      const buf = await blob.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let b64 = "";
      if (typeof Buffer !== "undefined") {
        b64 = Buffer.from(bytes).toString("base64");
      } else if (typeof btoa === "function") {
        let bin = "";
        for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
        b64 = btoa(bin);
      }
      if (b64) {
        const blobType = (blob.type || "").split(";")[0]?.trim().toLowerCase() ?? "";
        const mime = ALLOWED_ICON_MEDIA_TYPES.has(blobType) ? blobType : fallbackMediaType;
        return `data:${mime};base64,${b64}`;
      }
    }
    return null;
  }

  async function maybeDownscaleRasterIconBlob(sourceBlob, mediaType) {
    if (!DOWNSCALABLE_RASTER_ICON_MEDIA_TYPES.has(mediaType)) return null;
    const sourceSize = typeof sourceBlob?.size === "number" && Number.isFinite(sourceBlob.size)
      ? sourceBlob.size
      : 0;
    if (sourceSize <= ICON_DOWNSCALE_THRESHOLD_BYTES) return null;
    if (typeof globalThis.createImageBitmap !== "function") return null;
    const hasOffscreenCanvas = typeof globalThis.OffscreenCanvas === "function";
    const hasDocumentCanvas = typeof globalThis.document?.createElement === "function";
    if (!hasOffscreenCanvas && !hasDocumentCanvas) return null;

    let bitmap = null;
    try {
      bitmap = await globalThis.createImageBitmap(sourceBlob);
      const srcWidth = Number(bitmap?.width);
      const srcHeight = Number(bitmap?.height);
      if (!Number.isFinite(srcWidth) || !Number.isFinite(srcHeight) || srcWidth <= 0 || srcHeight <= 0) {
        return null;
      }
      const scale = Math.min(1, ICON_DOWNSCALE_MAX_DIM / Math.max(srcWidth, srcHeight));
      const targetWidth = Math.max(1, Math.round(srcWidth * scale));
      const targetHeight = Math.max(1, Math.round(srcHeight * scale));

      if (hasOffscreenCanvas) {
        try {
          const canvas = new globalThis.OffscreenCanvas(targetWidth, targetHeight);
          const ctx = canvas.getContext?.("2d");
          if (ctx && typeof ctx.drawImage === "function" && typeof canvas.convertToBlob === "function") {
            if (typeof ctx.clearRect === "function") ctx.clearRect(0, 0, targetWidth, targetHeight);
            if ("imageSmoothingEnabled" in ctx) ctx.imageSmoothingEnabled = true;
            if ("imageSmoothingQuality" in ctx) ctx.imageSmoothingQuality = "high";
            ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);

            let pngBlob = null;
            let webpBlob = null;
            try {
              const candidate = await canvas.convertToBlob({ type: "image/png" });
              if (candidate && candidate.size > 0) pngBlob = candidate;
            } catch { /* ignore */ }
            try {
              const candidate = await canvas.convertToBlob({ type: "image/webp", quality: 0.9 });
              const candidateType = (candidate?.type ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
              if (candidate && candidate.size > 0 && candidateType === "image/webp") {
                webpBlob = candidate;
              }
            } catch { /* ignore */ }

            const bestBlob = (webpBlob && (!pngBlob || webpBlob.size < pngBlob.size))
              ? webpBlob
              : pngBlob;
            if (bestBlob && bestBlob.size < sourceSize) {
              const bestType = (bestBlob.type || "image/png").split(";")[0]?.trim().toLowerCase() || "image/png";
              return {
                blob: bestBlob,
                mediaType: ALLOWED_ICON_MEDIA_TYPES.has(bestType) ? bestType : "image/png",
              };
            }
          }
        } catch { /* fall through to document canvas */ }
      }

      if (hasDocumentCanvas) {
        try {
          const canvas = globalThis.document.createElement("canvas");
          if (canvas) {
            canvas.width = targetWidth;
            canvas.height = targetHeight;
            const ctx = canvas.getContext?.("2d");
            if (ctx && typeof ctx.drawImage === "function" && typeof canvas.toDataURL === "function") {
              if (typeof ctx.clearRect === "function") ctx.clearRect(0, 0, targetWidth, targetHeight);
              if ("imageSmoothingEnabled" in ctx) ctx.imageSmoothingEnabled = true;
              if ("imageSmoothingQuality" in ctx) ctx.imageSmoothingQuality = "high";
              ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);

              let pngUri = null;
              let webpUri = null;
              try {
                const candidate = canvas.toDataURL("image/png");
                if (typeof candidate === "string" && /^data:image\/png;base64,/i.test(candidate)) {
                  pngUri = candidate;
                }
              } catch { /* ignore */ }
              try {
                const candidate = canvas.toDataURL("image/webp", 0.9);
                if (typeof candidate === "string" && /^data:image\/webp;base64,/i.test(candidate)) {
                  webpUri = candidate;
                }
              } catch { /* ignore */ }

              const bestUri = (webpUri && (!pngUri || webpUri.length < pngUri.length))
                ? webpUri
                : pngUri;
              if (bestUri) {
                return { dataUri: bestUri };
              }
            }
          }
        } catch { /* ignore */ }
      }

      return null;
    } catch {
      return null;
    } finally {
      try {
        bitmap?.close?.();
      } catch { /* ignore */ }
    }
  }

  async function fetchProjectIconDataUri(rawUrl, signal = undefined) {
    const safeUrl = sanitizeProjectIconUrl(rawUrl, validOrigin);
    if (!safeUrl) return null;
    if (safeUrl.toLowerCase().startsWith("data:")) return safeUrl;
    if (iconDataUriCache.has(safeUrl)) {
      return readIconDataUriCache(safeUrl);
    }
    let promise = iconFetchInFlight.get(safeUrl);
    if (!promise) {
      const fetchPath = safeUrl.startsWith("/") ? safeUrl : safeUrl;
      promise = (async () => {
        try {
          const response = await authedFetch(fetchPath, {
            method: "GET",
            accept: "image/png,image/webp,image/svg+xml,image/x-icon,image/*;q=0.8",
          });
          if (!response.ok) {
            if (response.status === 404) writeIconDataUriCache(safeUrl, null);
            return null;
          }
          const rawCt = response.headers?.get?.("content-type")
            ?? response.headers?.get?.("Content-Type")
            ?? "";
          const mediaType = rawCt.split(";")[0]?.trim().toLowerCase() ?? "";
          if (!ALLOWED_ICON_MEDIA_TYPES.has(mediaType)) {
            writeIconDataUriCache(safeUrl, null);
            return null;
          }
          let dataUri = null;
          let rawByteLength = 0;
          if (typeof FileReader === "function" && typeof response.blob === "function") {
            const blob = await response.blob();
            rawByteLength = typeof blob?.size === "number" && Number.isFinite(blob.size) ? blob.size : 0;
            if (rawByteLength > MAX_SINGLE_ICON_BYTES) {
              return null;
            }
            const downscaled = await maybeDownscaleRasterIconBlob(blob, mediaType);
            if (downscaled?.dataUri) {
              dataUri = downscaled.dataUri;
            } else {
              const targetBlob = downscaled?.blob ?? blob;
              const targetMediaType = downscaled?.mediaType ?? mediaType;
              dataUri = await blobToIconDataUri(targetBlob, targetMediaType);
            }
          } else if (typeof response.arrayBuffer === "function") {
            const buf = await response.arrayBuffer();
            const bytes = new Uint8Array(buf);
            rawByteLength = bytes.byteLength;
            if (rawByteLength > MAX_SINGLE_ICON_BYTES) {
              return null;
            }
            if (
              rawByteLength > ICON_DOWNSCALE_THRESHOLD_BYTES
              && DOWNSCALABLE_RASTER_ICON_MEDIA_TYPES.has(mediaType)
              && typeof Blob === "function"
            ) {
              const sourceBlob = new Blob([bytes], { type: mediaType });
              const downscaled = await maybeDownscaleRasterIconBlob(sourceBlob, mediaType);
              if (downscaled?.dataUri) {
                dataUri = downscaled.dataUri;
              } else if (downscaled?.blob) {
                dataUri = await blobToIconDataUri(downscaled.blob, downscaled.mediaType ?? mediaType);
              }
            }
            if (!dataUri) {
              let b64 = "";
              if (typeof Buffer !== "undefined") {
                b64 = Buffer.from(bytes).toString("base64");
              } else if (typeof btoa === "function") {
                let bin = "";
                for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
                b64 = btoa(bin);
              }
              if (b64) dataUri = `data:${mediaType};base64,${b64}`;
            }
          }
          writeIconDataUriCache(safeUrl, dataUri);
          return dataUri;
        } catch {
          return null;
        } finally {
          iconFetchInFlight.delete(safeUrl);
        }
      })();
      iconFetchInFlight.set(safeUrl, promise);
    }
    return raceWithSignal(promise, signal);
  }

  async function fetchAttachmentBlob(rawUrl, options = undefined) {
    const isSignalArg = options && typeof options === "object" && "aborted" in options;
    const kind = isSignalArg ? null : (options?.kind ?? null);
    const signal = isSignalArg ? options : (options?.signal ?? undefined);

    // Strictly validate same-origin Momento attachment path before calling authedFetch
    // so bearer tokens can never leak to cross-origin or unsafe URLs.
    const safeUrl = sanitizeMediaUrl(rawUrl, { allowedOrigin: validOrigin, allowDataImage: false });
    if (!safeUrl) return null;
    if (kind !== "image" && kind !== "video" && kind !== "audio") {
      throw new Error(`Invalid attachment media kind: ${String(kind)}`);
    }

    let response;
    try {
      response = await authedFetch(safeUrl, {
        method: "GET",
        accept: kind === "video"
          ? "video/mp4,video/webm"
          : kind === "audio"
            ? "audio/mpeg,audio/mp4,audio/m4a,audio/wav,audio/ogg,audio/webm,audio/aac,audio/flac"
            : "image/png,image/jpeg,image/webp,image/gif",
        signal,
      });
    } catch {
      return null;
    }
    if (!response.ok || typeof response.blob !== "function") {
      return null;
    }
    const headerType = normalizeMimeType(response.headers?.get?.("content-type") ?? "");
    if (!isAllowedAttachmentMimeType(headerType, kind)) {
      throw new Error(`Disallowed ${kind} attachment Content-Type: "${headerType || "(empty)"}"`);
    }
    let blob;
    try {
      blob = await response.blob();
    } catch {
      return null;
    }
    const blobType = normalizeMimeType(blob?.type ?? "");
    if (!isAllowedAttachmentMimeType(blobType, kind)) {
      throw new Error(`Disallowed ${kind} attachment blob MIME type: "${blobType || "(empty)"}"`);
    }
    return blob;
  }

  function sameProjectKeySet(a, b) {
    const keysA = new Set(a.map((p) => p?.key).filter(Boolean));
    const keysB = new Set(b.map((p) => p?.key).filter(Boolean));
    if (keysA.size !== keysB.size) return false;
    for (const k of keysA) {
      if (!keysB.has(k)) return false;
    }
    return true;
  }

  async function loadInbox(signal, onEarlyError = null, { preloadedProjects = null, allowProjectRefresh = true } = {}) {
    const projects = preloadedProjects ?? await listProjects(signal, onEarlyError);
    const visible = new Set(projects.map((project) => project.key));
    for (const key of lastTasks.keys()) if (!visible.has(key)) lastTasks.delete(key);
    const discoveredIcons = {};
    let unavailable = 0;
    for (const proj of projects) {
      if (proj?.key && proj?.icon_url) {
        discoveredIcons[proj.key] = proj.icon_url;
      }
    }
    if (projects.length === 0) {
      return {
        project: null,
        projectThreadLink: null,
        allItems: [],
        scopedItems: [],
        runningTasks: [],
        activeTasks: [],
        waitingTasks: [],
        projectIconUrls: discoveredIcons,
        treeIssueIds: undefined,
        activeTreeIssueIds: undefined,
        treeThreadKeys: [],
        hasCompleteCounts: false,
      };
    }
    const errors = [];
    const notFoundProjects = [];
    const notFoundErrors = [];
    let succeededCount = 0;
    const chunks = await mapWithConcurrency(projects, INBOX_PROJECT_CONCURRENCY, async (proj) => {
      try {
        const status = await getOrchestratorStatus(proj.key, undefined, signal, onEarlyError);
        if (!status) return [];
        succeededCount += 1;
        if (status?.icon_url) {
          discoveredIcons[status.project ?? proj.key] = status.icon_url;
        }
        const items = buildFeedItems(status?.issues, undefined, status?.workers, status?.project ?? proj.key);
        if (!signal.aborted) lastTasks.set(proj.key, items);
        return items;
      } catch (err) {
        if (signal.aborted) throw err;
        if (err?.name === "AbortError" || isStatusFetchFailure(err)) {
          unavailable++;
          return lastTasks.get(proj.key) ?? [];
        }
        if (err?.status === 404) {
          notFoundProjects.push(proj.key);
          notFoundErrors.push(err);
          return [];
        }
        errors.push(err);
        if (typeof onEarlyError === "function" && err && err?.name !== "AbortError") {
          onEarlyError(err);
        }
        unavailable++;
        if (isMomentoAuthError(err)) {
          lastTasks.delete(proj.key);
          inboxSnapshot = null;
          return [];
        }
        return lastTasks.get(proj.key) ?? [];
      }
    });
    const allProjects404 = projects.length > 0
      && succeededCount === 0
      && notFoundProjects.length === projects.length;
    if (allProjects404) {
      if (allowProjectRefresh) {
        const refreshedProjects = await listProjects(signal, onEarlyError);
        if (refreshedProjects.length === 0) {
          for (const key of notFoundProjects) lastTasks.delete(key);
          return {
            project: null,
            projectThreadLink: null,
            unavailable: 0,
            allItems: [],
            scopedItems: [],
            runningTasks: [],
            activeTasks: [],
            waitingTasks: [],
            projectIconUrls: {},
            treeIssueIds: undefined,
            activeTreeIssueIds: undefined,
            treeThreadKeys: [],
            hasCompleteCounts: false,
          };
        }
        if (!sameProjectKeySet(projects, refreshedProjects)) {
          return loadInbox(signal, onEarlyError, {
            preloadedProjects: refreshedProjects,
            allowProjectRefresh: false,
          });
        }
      }
      inboxSnapshot = null;
      throw notFoundErrors[0] ?? Object.assign(new Error("All Momento projects returned HTTP 404."), { status: 404 });
    }
    for (const key of notFoundProjects) {
      lastTasks.delete(key);
    }
    const prioritizedErr = pickHighestSeverityMomentoError(errors);
    if (prioritizedErr && (isMomentoAuthError(prioritizedErr) || !isTransientMomentoSyncError(prioritizedErr))) {
      if (isMomentoAuthError(prioritizedErr)) {
        lastTasks.clear();
        inboxSnapshot = null;
      }
      throw prioritizedErr;
    }
    if (succeededCount === 0 && prioritizedErr) {
      throw prioritizedErr;
    }
    const allItems = chunks.flat();
    const runningTasks = selectFeedTasks(allItems);
    const activeTasks = runningTasks.filter((i) => RUNNING_TASK_STATUSES.has(String(i.status ?? "").toLowerCase()));
    const waitingTasks = runningTasks.filter((i) => !RUNNING_TASK_STATUSES.has(String(i.status ?? "").toLowerCase()));
    return {
      project: null,
      projectThreadLink: null,
      unavailable,
      allItems,
      scopedItems: allItems,
      runningTasks,
      activeTasks,
      waitingTasks,
      projectIconUrls: discoveredIcons,
      treeIssueIds: undefined,
      activeTreeIssueIds: undefined,
      treeThreadKeys: [],
      hasCompleteCounts: false,
    };
  }

  async function loadPinnedFeedData({
    scope = "thread",
    projectKey = null,
    projectName = null,
    workspacePath = null,
    chatKey = null,
    threadId = null,
    environmentId = null,
    subtaskThreadKeys = [],
    orchestratorThreadLink = null,
    reuseInbox = false,
    onEarlyError = null,
  } = {}, signal = undefined) {
    const normScope = typeof scope === "string" ? scope.trim().toLowerCase() : "thread";
    const discoveredIcons = {};

    if (normScope === "inbox" || normScope === "all") {
      if (reuseInbox && inboxSnapshot && now() - inboxSnapshot.at < (pollIntervalMs || DEFAULT_POLL_INTERVAL_MS)) {
        return inboxSnapshot.data;
      }
      return sharedRead("inbox", signal, async (transport, notifyEarlyError) => {
        try {
          const data = await loadInbox(transport, notifyEarlyError);
          if (!transport.aborted) inboxSnapshot = data.unavailable ? null : { at: now(), data };
          return data;
        } catch (err) {
          if (!transport.aborted) {
            inboxSnapshot = null;
            if (isMomentoAuthError(err)) {
              lastTasks.clear();
              projectLinksCache.clear();
              scopedFeedCache.clear();
            }
          }
          throw err;
        }
      }, onEarlyError);
    }

    // Reuse fresh scoped feed snapshots when callers only need question/SSE updates.
    const feedTtlMs = pollIntervalMs || DEFAULT_POLL_INTERVAL_MS;
    const subKeysSig = Array.isArray(subtaskThreadKeys) && subtaskThreadKeys.length > 0
      ? [...subtaskThreadKeys].sort().join(",")
      : "";
    const scopedCacheKey = [
      normScope,
      String(projectKey ?? "").trim().toLowerCase(),
      String(projectName ?? "").trim().toLowerCase(),
      String(workspacePath ?? "").trim().toLowerCase(),
      String(chatKey ?? "").trim(),
      String(threadId ?? "").trim(),
      String(environmentId ?? "").trim(),
      subKeysSig,
      String(orchestratorThreadLink ?? "").trim(),
    ].join("\u001f");
    if (reuseInbox) {
      const cachedFeed = scopedFeedCache.get(scopedCacheKey);
      if (cachedFeed && now() - cachedFeed.at < feedTtlMs) {
        return cachedFeed.data;
      }
    }

    // A host title alone is not a project identity. Only look up aliases
    // when the host supplies an owner/repo or a recognised workspace path.
    const ctxObj = { projectKey, projectName, workspacePath };
    let resolvedProject = resolveProjectKey(ctxObj);
    if (resolvedProject) {
      let projects;
      try {
        projects = projectDirectory && now() - projectDirectory.at < (pollIntervalMs || DEFAULT_POLL_INTERVAL_MS)
          ? projectDirectory.projects
          : await listProjects(signal, onEarlyError);
      } catch (err) {
        if (isMomentoAuthError(err)) {
          projectLinksCache.clear();
          scopedFeedCache.clear();
        }
        throw err;
      }
      resolvedProject = resolveProjectKey(ctxObj, projects);
      for (const proj of projects) {
        if (proj.icon_url) discoveredIcons[proj.key] = proj.icon_url;
      }
    }

    const emptyFeed = () => ({
      project: null,
      projectThreadLink: null,
      allItems: [],
      scopedItems: [],
      runningTasks: [],
      activeTasks: [],
      waitingTasks: [],
      projectIconUrls: discoveredIcons,
      treeIssueIds: normScope === "thread" ? [] : undefined,
      activeTreeIssueIds: normScope === "thread" ? [] : undefined,
      treeThreadKeys: [],
      hasCompleteCounts: false,
    });
    if (!resolvedProject) return emptyFeed();

    let unavailable = 0;
    const readStatus = async (key) => {
      try {
        return await getOrchestratorStatus(key, undefined, signal, onEarlyError);
      } catch (err) {
        if (isMomentoAuthError(err)) {
          projectLinksCache.clear();
          scopedFeedCache.clear();
        }
        if (signal?.aborted || (err?.status !== 404 && !isStatusFetchFailure(err))) throw err;
        if (isStatusFetchFailure(err)) unavailable++;
        return undefined;
      }
    };
    let status = await readStatus(resolvedProject);
    if (status === undefined) {
      // Reconcile a rename or removal without probing any unlisted key.
      let retryProjects;
      try {
        retryProjects = await listProjects(signal, onEarlyError);
      } catch (err) {
        if (isMomentoAuthError(err)) {
          projectLinksCache.clear();
          scopedFeedCache.clear();
        }
        throw err;
      }
      const remapped = resolveProjectKey(ctxObj, retryProjects);
      if (!remapped) return emptyFeed();
      if (remapped !== resolvedProject) {
        resolvedProject = remapped;
        status = await readStatus(resolvedProject);
      }
    }
    if (status === null) return emptyFeed();
    // A status-only 404 or opaque fetch failure can still use the issues feed.
    const canonicalProject = resolvedProject;
    if (status?.icon_url) {
      discoveredIcons[canonicalProject] = status.icon_url;
    }

    let fullIssues;
    let hasCompleteCounts = false;
    let projectLinks;
    const [issuesResult, linksResult] = await Promise.allSettled([
      listIssues({ project: canonicalProject, limit: ISSUE_LIST_LIMIT, sort: "updated" }, signal, onEarlyError),
      listProjectLinks(canonicalProject, signal, onEarlyError),
    ]);
    if (issuesResult.status === "fulfilled") {
      fullIssues = issuesResult.value;
      hasCompleteCounts = fullIssues.length < ISSUE_LIST_LIMIT;
    } else {
      const err = issuesResult.reason;
      if (isMomentoAuthError(err)) {
        projectLinksCache.clear();
        scopedFeedCache.clear();
        throw err;
      }
      if (isTransientMomentoSyncError(err)) unavailable++;
    }
    if (linksResult.status === "fulfilled") {
      projectLinks = linksResult.value;
    } else {
      const err = linksResult.reason;
      if (isMomentoAuthError(err)) {
        projectLinksCache.clear();
        scopedFeedCache.clear();
        throw err;
      }
      if (isTransientMomentoSyncError(err)) unavailable++;
    }

    const allItems = buildFeedItems(status?.issues, fullIssues, status?.workers, canonicalProject);
    const projectThreadLink = resolveProjectThreadLink({
      projectLinks,
      workers: status?.workers,
      contextThreadLink: orchestratorThreadLink,
    });

    let scopedItems = allItems;
    let treeIssueIds;
    let activeTreeIssueIds;
    let treeThreadKeys = [];
    if (normScope === "thread") {
      const tree = scopeItemsToThreadTree(allItems, { threadId, chatKey, environmentId, subtaskThreadKeys });
      scopedItems = tree.items;
      treeIssueIds = tree.treeIssueIds;
      activeTreeIssueIds = tree.activeTreeIssueIds;
      treeThreadKeys = tree.treeThreadKeys;
    }

    const runningTasks = selectFeedTasks(scopedItems);
    const activeTasks = runningTasks.filter((i) => RUNNING_TASK_STATUSES.has(String(i.status ?? "").toLowerCase()));
    const waitingTasks = runningTasks.filter((i) => !RUNNING_TASK_STATUSES.has(String(i.status ?? "").toLowerCase()));

    const feedResult = {
      project: canonicalProject,
      projectThreadLink,
      ...(unavailable ? { unavailable } : {}),
      allItems,
      scopedItems,
      runningTasks,
      activeTasks,
      waitingTasks,
      projectIconUrls: discoveredIcons,
      treeIssueIds,
      activeTreeIssueIds,
      treeThreadKeys,
      hasCompleteCounts,
    };
    if (!signal?.aborted && !unavailable) {
      if (scopedFeedCache.has(scopedCacheKey)) scopedFeedCache.delete(scopedCacheKey);
      scopedFeedCache.set(scopedCacheKey, { at: now(), data: feedResult });
      while (scopedFeedCache.size > MAX_SCOPED_FEED_CACHE_ENTRIES) {
        const oldestKey = scopedFeedCache.keys().next().value;
        if (oldestKey === undefined) break;
        scopedFeedCache.delete(oldestKey);
      }
    }
    return feedResult;
  }

  // Panes with the same subscription share the stream and fallback poll.
  // Closing a pane removes only its callbacks, even during reconnect.
  const subscriptions = new Map();
  function canonicalizeLiveUpdateEventTypes(eventTypes) {
    if (Array.isArray(eventTypes)) {
      const clean = [...new Set(eventTypes.map((t) => String(t ?? "").trim()).filter(Boolean))].sort();
      return clean.length > 0 ? clean : null;
    }
    if (typeof eventTypes === "string") {
      const clean = [...new Set(eventTypes.split(",").map((t) => t.trim()).filter(Boolean))].sort();
      return clean.length > 0 ? clean : null;
    }
    return null;
  }

  function startLiveUpdates(options = {}) {
    const canonicalEventTypes = canonicalizeLiveUpdateEventTypes(options.eventTypes ?? null);
    const rawInterval = options.intervalMs;
    const normalizedIntervalMs =
      typeof rawInterval === "number" && Number.isFinite(rawInterval) && rawInterval >= 0
        ? rawInterval
        : pollIntervalMs;
    const key = JSON.stringify([canonicalEventTypes, normalizedIntervalMs]);
    let group = subscriptions.get(key);
    const listener = { ...options };
    if (!group) {
      const listeners = new Set();
      const notify = (name, ...args) => {
        let handled = true;
        for (const subscriber of [...listeners]) {
          try {
            if (subscriber[name]?.(...args) !== true) handled = false;
          } catch {
            // A failed pane must not prevent delivery to the next pane.
            handled = false;
          }
        }
        return handled;
      };
      const stop = connectLiveUpdates({
        eventTypes: canonicalEventTypes, intervalMs: normalizedIntervalMs,
        onEvent: (...args) => notify("onEvent", ...args),
        onOpen: (...args) => notify("onOpen", ...args),
        onRefresh: (...args) => notify("onRefresh", ...args),
        onError: (error) => notify("onError", error),
      });
      group = { listeners, stop };
      subscriptions.set(key, group);
    }
    group.listeners.add(listener);
    return () => {
      if (group.listeners.delete(listener) && !group.listeners.size) {
        subscriptions.delete(key);
        group.stop();
      }
    };
  }

  function connectLiveUpdates({
    onRefresh,
    onEvent,
    onOpen,
    onError,
    intervalMs = pollIntervalMs,
    eventTypes = null,
  } = {}) {
    let stopped = false;
    let sseStreamingUnsupported = false;
    let sseAbort = null;
    let sseFailures = 0;
    let reconnectTimer = null;
    let healthyTimer = null;
    let debounceTimer = null;
    let pollTimer = null;
    let lastEventId = null;
    let connectedOnce = false;
    const minHealthyMs = typeof sseMinHealthyMs === "number" && Number.isFinite(sseMinHealthyMs) && sseMinHealthyMs >= 0
      ? sseMinHealthyMs
      : SSE_MIN_HEALTHY_MS;

    const triggerDebouncedRefresh = () => {
      if (stopped || typeof onRefresh !== "function") return;
      if (debounceTimer) return; // A steady stream must not postpone updates indefinitely.
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (!stopped) onRefresh();
      }, sseDebounceMs);
      debounceTimer?.unref?.();
    };

    const streamPath = (() => {
      if (Array.isArray(eventTypes) && eventTypes.length > 0) {
        const clean = eventTypes.map((t) => String(t ?? "").trim()).filter(Boolean);
        if (clean.length > 0) {
          return `/api/v1/events/stream?types=${encodeURIComponent(clean.join(","))}`;
        }
      } else if (typeof eventTypes === "string" && eventTypes.trim()) {
        return `/api/v1/events/stream?types=${encodeURIComponent(eventTypes.trim())}`;
      }
      return "/api/v1/events/stream";
    })();

    const connectSse = async () => {
      if (stopped) return;
      sseAbort = new AbortController();
      let openedAt = null;
      let errored = false;
      let markedHealthy = false;
      const markHealthy = () => {
        if (markedHealthy || stopped) return;
        markedHealthy = true;
        sseFailures = 0;
      };
      try {
        const response = await authedFetch(streamPath, {
          method: "GET",
          accept: "text/event-stream",
          signal: sseAbort.signal,
          extraHeaders: lastEventId ? { "Last-Event-ID": lastEventId } : {},
        });
        if (!response.ok) {
          const err = new Error(`SSE HTTP ${response.status}`);
          err.status = response.status;
          throw err;
        }
        openedAt = now();
        if (minHealthyMs > 0) {
          if (healthyTimer) clearTimeout(healthyTimer);
          healthyTimer = setTimeout(() => {
            healthyTimer = null;
            markHealthy();
          }, minHealthyMs);
          healthyTimer?.unref?.();
        } else {
          markHealthy();
        }
        const wasReconnect = connectedOnce;
        connectedOnce = true;
        onOpen?.(lastEventId);
        if (wasReconnect) {
          triggerDebouncedRefresh();
        }
        const sseState = { buffer: "", frameId: null, frameEvent: null, dataLines: [], lastEventId };
        const handleEvent = (evt, id, eventName) => {
          sseFailures = 0; // A 200 followed by immediate EOF is still a failed stream.
          if (id) lastEventId = id;
          const kind = String(evt?.kind || evt?.type || eventName || "").toLowerCase();
          try {
            const handled = onEvent?.(evt, id ?? lastEventId, eventName ?? null);
            if (handled === true) return;
          } catch {
            // Do not break SSE stream consumption on consumer handler errors.
          }
          if (kind !== "lease.heartbeat") triggerDebouncedRefresh();
        };
        if (response.body && typeof response.body.getReader === "function") {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          while (!stopped) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) {
              parseSseChunk(decoder.decode(value, { stream: true }), sseState, handleEvent);
            }
          }
          if (!stopped) {
            const trailing = decoder.decode();
            if (trailing) parseSseChunk(trailing, sseState, handleEvent);
          }
        } else if (typeof response.text === "function") {
          const contentType = String(response.headers?.get?.("content-type") ?? "").toLowerCase();
          if (contentType.includes("text/event-stream")) {
            // Non-streaming fetch (such as React Native's default fetch) cannot
            // incrementally read an infinite SSE stream: awaiting response.text()
            // holds the HTTP socket open forever. Abort immediately and rely on
            // the periodic poll timer instead of spinning or pinning a socket.
            sseStreamingUnsupported = true;
            try {
              sseAbort?.abort();
            } catch {
              // Ignore abort errors.
            }
            return;
          }
          const text = await response.text();
          parseSseChunk(text, sseState, handleEvent);
        }
      } catch (err) {
        errored = true;
        if (stopped || sseAbort?.signal?.aborted) return;
        onError?.(err);
      } finally {
        if (healthyTimer) {
          clearTimeout(healthyTimer);
          healthyTimer = null;
        }
        if (!stopped && !errored && openedAt !== null && (now() - openedAt) >= minHealthyMs) {
          markHealthy();
        }
      }
      if (!stopped && !sseStreamingUnsupported) {
        const delay = sseRetryDelayMs(sseFailures, { random: sseReconnectRandom });
        sseFailures += 1;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          void connectSse();
        }, delay);
        reconnectTimer?.unref?.();
      }
    };

    void connectSse();
    if (typeof intervalMs === "number" && Number.isFinite(intervalMs) && intervalMs > 0) {
      pollTimer = setInterval(() => {
        if (!stopped) {
          onRefresh?.("poll");
        }
      }, intervalMs);
      pollTimer?.unref?.();
    }

    return () => {
      stopped = true;
      if (sseAbort) {
        try {
          sseAbort.abort();
        } catch {
          // Ignore abort errors.
        }
      }
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (healthyTimer) clearTimeout(healthyTimer);
      if (debounceTimer) clearTimeout(debounceTimer);
      if (pollTimer) clearInterval(pollTimer);
    };
  }

  return {
    origin: validOrigin,
    ensureToken,
    invalidateToken,
    resetAuthBackoff,
    getAuthState: () => ({
      hasToken: Boolean(cachedToken),
      refused: false,
      backingOff: nextTokenRetryAtMs > now(),
      nextRetryAtMs: nextTokenRetryAtMs,
      expiresAtMs,
      consecutiveFailures: consecutiveTokenFailures,
      lastError: lastTokenError,
    }),
    listQuestions,
    listQuestionsForThread,
    getQuestion,
    answerQuestion,
    dismissQuestion,
    saveQuestionDraft,
    uploadProjectAttachment,
    uploadQuestionAttachment,
    deleteQuestionAttachment,
    listAdrs,
    getAdr,
    decideAdr,
    patchAdr,
    listAdrComments,
    addAdrComment,
    listIssues,
    listActiveAndWaitingIssues,
    fetchWatchedIssues,
    watchIssue,
    unwatchIssue,
    getCachedWatchedIssues,
    listProjects,
    getOrchestratorStatus,
    listProjectLinks,
    fetchProjectIconDataUri,
    fetchAttachmentBlob,
    loadPinnedFeedData,
    startLiveUpdates,
  };
}

const hostQuestionSyncListeners = new Set();
let hostBroadcastChannel = null;
let momentoBroadcastChannel = null;

function normaliseQuestionSyncEvent(raw) {
  if (!raw || typeof raw !== "object") return null;
  const kind = typeof raw.kind === "string" ? raw.kind.trim() : "";
  if (
    kind !== "answered"
    && kind !== "dismissed"
    && kind !== "cancelled"
    && kind !== "expired"
    && kind !== "opened"
    && kind !== "refresh"
    && kind !== "state"
  ) {
    return null;
  }
  const questionId = typeof raw.questionId === "string" && raw.questionId.trim()
    ? raw.questionId.trim()
    : null;
  return {
    kind,
    questionId,
    decision: typeof raw.decision === "string" ? raw.decision : null,
    chatKey: typeof raw.chatKey === "string" && raw.chatKey.trim() ? raw.chatKey.trim() : null,
    threadId: typeof raw.threadId === "string" && raw.threadId.trim() ? raw.threadId.trim() : null,
    widgetId: typeof raw.widgetId === "string" && raw.widgetId.trim() ? raw.widgetId.trim() : null,
    source: typeof raw.source === "string" && raw.source.trim() ? raw.source.trim() : "unknown",
    senderId: typeof raw.senderId === "string" && raw.senderId.trim() ? raw.senderId.trim() : null,
    needsInputCount: typeof raw.needsInputCount === "number" && Number.isFinite(raw.needsInputCount)
      ? raw.needsInputCount
      : null,
    attentionData: raw.attentionData && typeof raw.attentionData === "object" ? raw.attentionData : null,
  };
}

function dispatchHostQuestionSync(event) {
  for (const listener of [...hostQuestionSyncListeners]) {
    try {
      listener(event);
    } catch {
      // Ignore individual listener errors.
    }
  }
}

function ensureQuestionSyncChannels() {
  if (typeof globalThis.BroadcastChannel !== "function") return;
  if (!hostBroadcastChannel) {
    try {
      hostBroadcastChannel = new globalThis.BroadcastChannel(HOST_QUESTION_SYNC_CHANNEL);
      hostBroadcastChannel.unref?.();
      hostBroadcastChannel.onmessage = (msgEvent) => {
        const parsed = normaliseQuestionSyncEvent(msgEvent?.data);
        if (parsed) dispatchHostQuestionSync(parsed);
      };
    } catch {
      hostBroadcastChannel = null;
    }
  }
  if (!momentoBroadcastChannel) {
    try {
      momentoBroadcastChannel = new globalThis.BroadcastChannel(MOMENTO_QUESTION_SYNC_CHANNEL);
      momentoBroadcastChannel.unref?.();
      momentoBroadcastChannel.onmessage = (msgEvent) => {
        const raw = msgEvent?.data;
        if (!raw || typeof raw !== "object") return;
        const parsed = normaliseQuestionSyncEvent({
          kind: raw.kind,
          questionId: raw.questionId,
          decision: raw.decision,
          source: "broadcast-channel",
        });
        if (parsed) dispatchHostQuestionSync(parsed);
      };
    } catch {
      momentoBroadcastChannel = null;
    }
  }
}

function teardownQuestionSyncChannelsIfIdle() {
  if (hostQuestionSyncListeners.size > 0) return;
  if (hostBroadcastChannel) {
    try {
      hostBroadcastChannel.close();
    } catch {
      // Ignore close errors.
    }
    hostBroadcastChannel = null;
  }
  if (momentoBroadcastChannel) {
    try {
      momentoBroadcastChannel.close();
    } catch {
      // Ignore close errors.
    }
    momentoBroadcastChannel = null;
  }
}

/**
 * Broadcast an immediate question lifecycle or cross-pill refresh event to all
 * mounted NativeBottomPill instances in this window and across same-origin tabs.
 */
export function publishHostQuestionSync(rawEvent) {
  const event = normaliseQuestionSyncEvent(rawEvent);
  if (!event) return false;
  dispatchHostQuestionSync(event);

  if (typeof globalThis.BroadcastChannel === "function") {
    try {
      const ch = hostBroadcastChannel ?? new globalThis.BroadcastChannel(HOST_QUESTION_SYNC_CHANNEL);
      ch.unref?.();
      ch.postMessage({
        kind: event.kind,
        questionId: event.questionId,
        decision: event.decision,
        chatKey: event.chatKey,
        threadId: event.threadId,
        widgetId: event.widgetId,
        source: event.source,
        senderId: event.senderId,
        needsInputCount: event.needsInputCount,
      });
      if (ch !== hostBroadcastChannel) ch.close();
    } catch {
      // BroadcastChannel unavailable in restricted runtimes.
    }
    if (
      event.questionId
      && (event.kind === "answered" || event.kind === "dismissed" || event.kind === "cancelled" || event.kind === "opened")
    ) {
      try {
        const ch = momentoBroadcastChannel ?? new globalThis.BroadcastChannel(MOMENTO_QUESTION_SYNC_CHANNEL);
        ch.unref?.();
        ch.postMessage({ kind: event.kind, questionId: event.questionId, decision: event.decision });
        if (ch !== momentoBroadcastChannel) ch.close();
      } catch {
        // Ignore cross-tab BroadcastChannel errors.
      }
    }
  }
  return true;
}

/**
 * Format an uploaded attachment as markdown (`![name](url)` for images, `[name](url)` otherwise).
 */
export function formatAttachmentMarkdown(attachment, project = null) {
  if (!attachment || typeof attachment !== "object") return "";
  const id = typeof attachment.id === "string" && attachment.id.trim()
    ? attachment.id.trim()
    : (typeof attachment.attachment_id === "string" && attachment.attachment_id.trim()
      ? attachment.attachment_id.trim()
      : (typeof attachment.attachmentId === "string" && attachment.attachmentId.trim()
        ? attachment.attachmentId.trim()
        : ""));
  let url = "";
  const rawUrl = typeof attachment.url === "string" ? attachment.url.trim() : "";
  if (rawUrl && !/[()<>\\\s]/.test(rawUrl) && isMomentoAttachmentUrl(rawUrl)) {
    url = rawUrl;
  } else if (id && typeof project === "string" && /^[^/\s]+\/[^/\s]+$/.test(project.trim())) {
    const [owner, repo] = project.trim().split("/");
    url = `/api/v1/projects/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/attachments/${encodeURIComponent(id)}`;
  }
  if (!url) return "";
  const rawName = String(attachment.filename ?? attachment.name ?? id ?? "attachment").trim() || "attachment";
  const safeName = rawName.replace(/[[\]()\\`<>|\r\n]/g, "_");
  const contentType = String(attachment.content_type ?? attachment.contentType ?? "").toLowerCase();
  const isImage = contentType.startsWith("image/") || /\.(?:png|jpe?g|gif|webp|avif|svg)$/i.test(rawName);
  return isImage ? `![${safeName}](${url})` : `[${safeName}](${url})`;
}

/**
 * Append formatted attachment markdown links to a text body if any ready attachments exist.
 */
export function appendAttachmentsMarkdown(body, attachments, project = null) {
  const base = typeof body === "string" ? body.trim() : "";
  const list = Array.isArray(attachments) ? attachments : [];
  const links = list.map((att) => formatAttachmentMarkdown(att, project)).filter(Boolean);
  if (links.length === 0) return base;
  return base ? `${base}\n\n${links.join("\n")}` : links.join("\n");
}

/**
 * Subscribe to instant question lifecycle and cross-pill sync events.
 */
export function subscribeHostQuestionSync(listener) {
  if (typeof listener !== "function") return () => {};
  hostQuestionSyncListeners.add(listener);
  ensureQuestionSyncChannels();
  return () => {
    hostQuestionSyncListeners.delete(listener);
    teardownQuestionSyncChannelsIfIdle();
  };
}

/**
 * Fast allocation-free structural equality check for JSON-like API payloads.
 * Avoids `JSON.stringify` allocations and exits on the first mismatch.
 */
export function deepEqualJson(a, b, depth = 0) {
  if (Object.is(a, b)) return true;
  if (depth > 32) return false;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return false;
  }
  const aIsArray = Array.isArray(a);
  if (aIsArray !== Array.isArray(b)) return false;
  if (aIsArray) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualJson(a[i], b[i], depth + 1)) return false;
    }
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!deepEqualJson(a[key], b[key], depth + 1)) return false;
  }
  return true;
}
