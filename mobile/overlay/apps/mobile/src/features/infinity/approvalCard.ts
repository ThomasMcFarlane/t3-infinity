import type {
  ApprovalThreadLineageNode,
  ApprovalThreadLookup,
  Question,
} from "./momento-api-client.mjs";
import { getPillCopy } from "./pillI18n.ts";

export type ApprovalDetailRow = { label: string; value: string };

export type ParsedApprovalCard = {
  approval: Record<string, unknown> | null;
  title: string;
  summary: string;
  reason: string;
  actionBadge: string;
  scopeBadge: string | null;
  expiresAt: string | number | null;
  projectLabel: string | null;
  threadTitle: string | null;
  threadLink: string | null;
  lineageNodes: ApprovalThreadLineageNode[];
  metadataRows: ApprovalDetailRow[];
  readOnlyControlRows: ApprovalDetailRow[];
  technicalRows: ApprovalDetailRow[];
  rawJson: string | null;
  promptText: string;
};

export function stripRedundantThreadLineageLines(
  text: string,
  options?: { hasStructuredAncestors?: boolean },
): string {
  if (!text) return text;
  const hasStructuredAncestors = options?.hasStructuredAncestors ?? true;
  const lines = text.split(/\r?\n/);
  const kept = lines.filter((line) => {
    const match = line.match(/^\s*(?:[-*]\s+)?(?:\*\*)?thread\s+lineage(?:\*\*)?\s*:\s*(.*)$/i);
    if (!match) return true;
    if (hasStructuredAncestors) return false;
    const value = (match[1] ?? "").trim();
    const isMultiHop = /\s(?:>|→|›|»|\/)\s|->/.test(value);
    return isMultiHop;
  });
  if (kept.length === lines.length) return text;
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const ACTION_LABELS = new Map<string, string>([
  ["pod_raise", "Pod raise"],
  ["host_raise", "Host raise"],
  ["resource_raise", "Resource raise"],
  ["ssh", "SSH"],
  ["host_ssh", "Host SSH"],
  ["host_ssh_approval", "Host SSH approval"],
  ["ssh_approval", "SSH approval"],
  ["ssh_lease", "SSH lease"],
  ["ssh_extend", "SSH extend"],
  ["ssh_request", "SSH request"],
  ["pod_exec", "Pod exec"],
  ["lan_egress", "LAN egress"],
  ["db_read", "DB read"],
  ["command_approval", "Command approval"],
  ["access_approval", "Access approval"],
  ["access_grant", "Access grant"],
  ["secret_request", "Secret request"],
  ["keywarden_approval", "Keywarden approval"],
  ["gws_token", "Google Workspace"],
]);

const GRANT_SCOPE_LABELS = new Map<string, string>([
  ["one_shot", "One-shot"],
  ["same_thread", "Same thread"],
  ["thread_tree", "This thread & children"],
  ["thread_and_children", "This thread & children"],
  ["this_thread_and_children", "This thread & children"],
  ["thread_lineage", "This thread & children"],
  ["permanent", "Permanent"],
]);

const APPROVAL_EXPLICIT_TARGET_PROJECT_KEYS = [
  "target_project_key",
  "targetProjectKey",
  "target_project",
  "targetProject",
  "target_project_name",
  "targetProjectName",
  "target_project_title",
  "targetProjectTitle",
];

const APPROVAL_PROJECT_IDENTITY_KEYS = [
  "project_key",
  "projectKey",
  "project",
  "project_name",
  "projectName",
  "project_title",
  "projectTitle",
];

const APPROVAL_TARGET_PROJECT_KEYS = [
  ...APPROVAL_PROJECT_IDENTITY_KEYS,
  ...APPROVAL_EXPLICIT_TARGET_PROJECT_KEYS,
];

const APPROVAL_TARGET_PROJECT_KEY_SET = new Set(APPROVAL_TARGET_PROJECT_KEYS);

type PairedResourceSpec = {
  label: string;
  currentKeys: string[];
  requestedKeys: string[];
  singleKeys: string[];
  format: (value: unknown) => string | null;
};

const PAIRED_RESOURCE_SPECS: PairedResourceSpec[] = [
  {
    label: "Memory",
    currentKeys: ["current_memory_bytes", "memory_current_bytes"],
    requestedKeys: ["requested_memory_bytes", "memory_requested_bytes"],
    singleKeys: ["memory_bytes"],
    format: formatBytes,
  },
  {
    label: "CPU",
    currentKeys: ["current_cpu_milli", "cpu_current_milli"],
    requestedKeys: ["requested_cpu_milli", "cpu_requested_milli"],
    singleKeys: ["cpu_milli"],
    format: formatCpuMilli,
  },
  {
    label: "Disk",
    currentKeys: ["current_disk_bytes", "disk_current_bytes"],
    requestedKeys: ["requested_disk_bytes", "disk_requested_bytes"],
    singleKeys: ["disk_bytes"],
    format: formatBytes,
  },
  {
    label: "Storage",
    currentKeys: ["current_storage_bytes", "storage_current_bytes"],
    requestedKeys: ["requested_storage_bytes", "storage_requested_bytes"],
    singleKeys: ["storage_bytes"],
    format: formatBytes,
  },
];

const ALL_PAIRED_RESOURCE_KEYS = new Set(
  PAIRED_RESOURCE_SPECS.flatMap((spec) => [
    ...spec.currentKeys,
    ...spec.requestedKeys,
    ...spec.singleKeys,
  ]),
);

const META_ONLY_KEYS = new Set([
  "kind",
  "project",
  "project_key",
  "project_name",
  "project_title",
  "thread_title",
  "thread_link",
  "lineage_titles",
  "lineage_links",
  "lineage_entries",
]);

const TECHNICAL_KEYS = new Set([
  "schema_version",
  "approval_id",
  "request_hash",
  "request_id",
  "pod_uid",
  "uid",
  "session_id",
  "session",
  "thread",
  "thread_id",
  "thread_key",
  "chat_key",
  "lineage",
  "lease_id",
  "run_id",
  "environment_id",
  "pod_ip",
  "container_id",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function formatDetailKey(key: string): string {
  const cleaned = key.replace(/[_-]+/g, " ").trim();
  if (!cleaned) return key;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function formatBytes(value: unknown): string | null {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  if (num >= 1024 ** 3) return `${(num / 1024 ** 3).toFixed(3).replace(/\.?0+$/, "")} GiB`;
  if (num >= 1024 ** 2) return `${Math.round(num / 1024 ** 2)} MiB`;
  if (num >= 1024) return `${Math.round(num / 1024)} KiB`;
  return `${Math.round(num)} B`;
}

function formatCpuMilli(value: unknown): string | null {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  if (num >= 1000) return `${(num / 1000).toFixed(2).replace(/\.?0+$/, "")} cores`;
  return `${Math.round(num)}m`;
}

const MAX_FORMAT_DEPTH = 4;
const MAX_FORMAT_ENTRIES = 20;
const MAX_FORMAT_LENGTH = 512;

function clampFormatted(text: string): string {
  return text.length > MAX_FORMAT_LENGTH ? `${text.slice(0, MAX_FORMAT_LENGTH - 1)}…` : text;
}

function formatFieldValue(
  key: string,
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): string | null {
  if (value === null || value === undefined) return null;
  const lower = key.toLowerCase();
  if (lower.endsWith("_bytes")) {
    const formatted = formatBytes(value);
    if (formatted) return formatted;
  }
  if (lower.endsWith("_milli") || lower.endsWith("_millis")) {
    const formatted = formatCpuMilli(value);
    if (formatted) return formatted;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? clampFormatted(trimmed) : null;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (typeof value !== "object") return null;
  if (seen.has(value)) return null;
  if (depth >= MAX_FORMAT_DEPTH) {
    if (Array.isArray(value)) return value.length > 0 ? "…" : null;
    return Object.keys(value as Record<string, unknown>).length > 0 ? "…" : null;
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const items: string[] = [];
      let truncated = false;
      for (const item of value) {
        const formatted = formatFieldValue("", item, depth + 1, seen);
        if (!formatted) continue;
        if (items.length >= MAX_FORMAT_ENTRIES) {
          truncated = true;
          break;
        }
        items.push(formatted);
      }
      if (truncated) {
        items.push("…");
      }
      return items.length ? clampFormatted(items.join(", ")) : null;
    }
    const entries = Object.entries(value as Record<string, unknown>);
    const parts: string[] = [];
    let truncated = false;
    for (const [k, v] of entries) {
      if (!Object.hasOwn(value, k)) continue;
      const formatted = formatFieldValue(k, v, depth + 1, seen);
      if (!formatted) continue;
      if (parts.length >= MAX_FORMAT_ENTRIES) {
        truncated = true;
        break;
      }
      parts.push(`${k}: ${formatted}`);
    }
    if (truncated) {
      parts.push("…");
    }
    return parts.length ? clampFormatted(parts.join(" · ")) : null;
  } finally {
    seen.delete(value);
  }
}

export function formatActionBadge(action: unknown): string {
  const key = asNonEmptyString(action);
  if (!key) return "Approval";
  const mapped = ACTION_LABELS.get(key);
  if (mapped) return mapped;
  const cleaned = key.replace(/[._-]+/g, " ");
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function formatGrantScope(scope: unknown): string | null {
  const key = asNonEmptyString(scope);
  if (!key) return null;
  const mapped = GRANT_SCOPE_LABELS.get(key);
  if (mapped) return mapped;
  const cleaned = key.replace(/[._-]+/g, " ");
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function normalizeProjectValue(value: unknown): string | null {
  if (typeof value === "string") return asNonEmptyString(value);
  if (isRecord(value)) {
    return (
      asNonEmptyString(value.key) ??
      asNonEmptyString(value.name) ??
      asNonEmptyString(value.title)
    );
  }
  return null;
}

function extractTargetProjectValue(
  source: Record<string, unknown> | null | undefined,
  { explicitOnly = false } = {},
): string | null {
  if (!source || !isRecord(source)) return null;
  const keys = explicitOnly ? APPROVAL_EXPLICIT_TARGET_PROJECT_KEYS : APPROVAL_TARGET_PROJECT_KEYS;
  for (const key of keys) {
    if (!Object.hasOwn(source, key)) continue;
    const normalized = normalizeProjectValue(source[key]);
    if (normalized) return normalized;
  }
  if (isRecord(source.resource)) {
    for (const key of keys) {
      if (!Object.hasOwn(source.resource, key)) continue;
      const normalized = normalizeProjectValue(source.resource[key]);
      if (normalized) return normalized;
    }
  }
  return null;
}

function pickFirstResourceValue(
  sources: Array<Record<string, unknown>>,
  keys: string[],
): unknown {
  for (const source of sources) {
    for (const key of keys) {
      if (!Object.hasOwn(source, key)) continue;
      const val = source[key];
      if (val !== undefined && val !== null && val !== "") return val;
    }
  }
  return null;
}

function parseNumericValue(value: unknown): number | null {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : null;
}

function areSameResourceValues(
  aRaw: unknown,
  bRaw: unknown,
  aFmt: string | null,
  bFmt: string | null,
): boolean {
  if (aRaw === null || bRaw === null) return false;
  const aNum = parseNumericValue(aRaw);
  const bNum = parseNumericValue(bRaw);
  if (aNum !== null && bNum !== null) return aNum === bNum;
  return Boolean(aFmt && bFmt && aFmt === bFmt);
}

function formatSpecSubLabel(prefix: string, label: string): string {
  return /^[A-Z0-9]+$/.test(label) ? `${prefix} ${label}` : `${prefix} ${label.toLowerCase()}`;
}

export function resolveEffectiveApprovalQuestion(
  question: Question,
  _parsedApproval: ParsedApprovalCard | null,
): Question {
  // Never synthesize q.approval or q.approval.controls from prompt/context JSON.
  // Momento rejects approval_decision when q.approval is absent and rejects
  // approval_decision.granted when q.approval.controls is absent.
  return question;
}

function formatReadOnlyControlRow(control: unknown): ApprovalDetailRow | null {
  if (!isRecord(control)) return null;
  const type = asNonEmptyString(control.type);
  const label = asNonEmptyString(control.label);
  if (type === "duration_select") {
    const req = parseNumericValue(control.requested_seconds ?? control.requested_secs);
    const min = parseNumericValue(control.min_seconds ?? control.min_secs);
    const max = parseNumericValue(control.max_seconds ?? control.max_secs);
    const parts: string[] = [];
    if (req !== null && req > 0) parts.push(`${Math.round(req)}s`);
    if (min !== null && max !== null) parts.push(`range ${Math.round(min)}s-${Math.round(max)}s`);
    return parts.length ? { label: label ?? "Duration", value: parts.join(" · ") } : null;
  }
  if (type === "memory_slider") {
    const req = formatBytes(control.requested_bytes);
    const min = formatBytes(control.min_bytes);
    const max = formatBytes(control.max_bytes);
    const parts: string[] = [];
    if (req) parts.push(req);
    if (min && max) parts.push(`range ${min}-${max}`);
    return parts.length ? { label: label ?? "Memory", value: parts.join(" · ") } : null;
  }
  if (type === "cpu_slider") {
    const req = formatCpuMilli(control.requested_milli);
    const min = formatCpuMilli(control.min_milli);
    const max = formatCpuMilli(control.max_milli);
    const parts: string[] = [];
    if (req) parts.push(req);
    if (min && max) parts.push(`range ${min}-${max}`);
    return parts.length ? { label: label ?? "CPU", value: parts.join(" · ") } : null;
  }
  if (type === "grant_scope_select") {
    const options = Array.isArray(control.options)
      ? control.options.map((v) => formatGrantScope(v)).filter((v): v is string => Boolean(v))
      : [];
    const defaultScope = formatGrantScope(control.default_scope);
    const parts: string[] = [];
    if (defaultScope) parts.push(`default ${defaultScope}`);
    if (options.length > 0) parts.push(options.join(" / "));
    return parts.length ? { label: label ?? "Grant scope", value: parts.join(" · ") } : null;
  }
  if (type === "secret_intake") {
    const secretName = asNonEmptyString(control.secret_name);
    const project = asNonEmptyString(control.project);
    const format = asNonEmptyString(control.format);
    const parts: string[] = [];
    if (secretName) parts.push(secretName);
    if (project) parts.push(project);
    if (format) parts.push(format);
    return parts.length ? { label: label ?? "Secret intake", value: parts.join(" · ") } : null;
  }
  return null;
}

export function tryParseApprovalJson(raw: unknown): Record<string, unknown> | null {
  const text = asNonEmptyString(raw);
  if (!text || !text.startsWith("{") || !text.endsWith("}")) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) return null;
    if (
      "schema_version" in parsed ||
      "approval_id" in parsed ||
      "request_hash" in parsed ||
      "grant_scope" in parsed ||
      ("action" in parsed && ("target" in parsed || "subject" in parsed || "summary" in parsed))
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function formatExpiryCountdown(
  expiresAt: string | number | null | undefined,
  nowMs = Date.now(),
): { label: string; expired: boolean; urgent: boolean } | null {
  if (expiresAt === null || expiresAt === undefined || expiresAt === "") return null;
  const expiresMs = typeof expiresAt === "number" ? expiresAt : Date.parse(String(expiresAt));
  if (!Number.isFinite(expiresMs)) return null;
  const remainingMs = expiresMs - nowMs;
  if (remainingMs <= 0) return { label: "Expired", expired: true, urgent: false };
  const totalSecs = Math.ceil(remainingMs / 1000);
  const urgent = remainingMs <= 120_000;
  if (totalSecs < 60) return { label: `Expires in ${totalSecs}s`, expired: false, urgent };
  if (totalSecs < 3600) {
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return {
      label: secs > 0 ? `Expires in ${mins}m ${secs}s` : `Expires in ${mins}m`,
      expired: false,
      urgent,
    };
  }
  const hours = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  return {
    label: mins > 0 ? `Expires in ${hours}h ${mins}m` : `Expires in ${hours}h`,
    expired: false,
    urgent,
  };
}

function pushUniqueRow(rows: ApprovalDetailRow[], seen: Set<string>, label: string, value: string | null) {
  if (!value) return;
  const key = `${label.toLowerCase()}\0${value}`;
  if (seen.has(key)) return;
  seen.add(key);
  rows.push({ label, value });
}

export type ApprovalLineageResolver = (
  question: Question,
  threadLookup?: ApprovalThreadLookup | null,
) => ApprovalThreadLineageNode[];

export function parseApprovalCard(
  question: Question,
  threadLookup?: ApprovalThreadLookup | null,
  resolveLineage?: ApprovalLineageResolver,
): ParsedApprovalCard {
  const firstPrompt = question.prompts?.[0]?.prompt;
  const parsedFromPrompt = tryParseApprovalJson(firstPrompt);
  const parsedFromContext = tryParseApprovalJson(question.context);
  const structured = isRecord(question.approval)
    ? { ...(parsedFromPrompt ?? {}), ...(parsedFromContext ?? {}), ...question.approval }
    : (parsedFromPrompt ?? parsedFromContext ?? null);

  const subject = isRecord(structured?.subject) ? structured.subject : null;
  const target = isRecord(structured?.target) ? structured.target : null;

  const lineageNodes = resolveLineage
    ? resolveLineage(question, threadLookup ?? null)
    : [];

  const title =
    asNonEmptyString(structured?.title) ??
    asNonEmptyString(question.title) ??
    "Approval required";

  const rawSummary =
    asNonEmptyString(structured?.summary) ??
    (!parsedFromContext ? asNonEmptyString(question.context) : null) ??
    "";

  const threadTitle = asNonEmptyString(subject?.thread_title);
  const hasStructuredAncestors = lineageNodes.length > 1;
  const summary =
    lineageNodes.length > 0 || threadTitle
      ? stripRedundantThreadLineageLines(rawSummary, { hasStructuredAncestors })
      : rawSummary;

  const reason = asNonEmptyString(structured?.reason) ?? "";

  const promptText =
    !parsedFromPrompt && !structured
      ? (asNonEmptyString(firstPrompt) ?? "")
      : (!parsedFromPrompt && asNonEmptyString(firstPrompt) && asNonEmptyString(firstPrompt) !== title && asNonEmptyString(firstPrompt) !== rawSummary
        ? asNonEmptyString(firstPrompt)!
        : "");

  const threadLink =
    asNonEmptyString(subject?.thread_link) ??
    asNonEmptyString(question.thread_link);

  const expiresRaw =
    structured?.expires_at ??
    structured?.expiry ??
    question.expires_at ??
    question.expiresAt ??
    question.expiry ??
    null;
  const expiresAt =
    typeof expiresRaw === "string" || typeof expiresRaw === "number" ? expiresRaw : null;

  const metadataRows: ApprovalDetailRow[] = [];
  const metaSeen = new Set<string>();
  const metaLabels = new Set<string>();
  const technicalRows: ApprovalDetailRow[] = [];
  const techSeen = new Set<string>();

  const pushMetaRow = (
    label: string,
    value: string | null,
    { disambiguatePrefix = null }: { disambiguatePrefix?: string | null } = {},
  ) => {
    const cleanLabel = label.trim();
    if (!cleanLabel || !value) return;
    const baseLabelKey = cleanLabel.toLowerCase();
    const basePairKey = `${baseLabelKey}\0${value}`;
    if (metaSeen.has(basePairKey)) return;
    let finalLabel = cleanLabel;
    if (
      disambiguatePrefix &&
      metaLabels.has(baseLabelKey) &&
      !baseLabelKey.startsWith(`${disambiguatePrefix.toLowerCase()} `)
    ) {
      finalLabel = `${disambiguatePrefix} ${baseLabelKey}`;
    }
    const finalLabelKey = finalLabel.toLowerCase();
    const finalPairKey = `${finalLabelKey}\0${value}`;
    if (metaSeen.has(finalPairKey)) return;
    metaSeen.add(finalPairKey);
    metaLabels.add(finalLabelKey);
    metadataRows.push({ label: finalLabel, value });
  };

  const requesterProject =
    normalizeProjectValue(subject?.project_key) ??
    normalizeProjectValue(subject?.project) ??
    normalizeProjectValue(structured?.project_key) ??
    normalizeProjectValue(structured?.project) ??
    null;

  if (threadTitle && lineageNodes.length === 0) {
    pushMetaRow("Thread", threadTitle);
  }

  if (subject) {
    const prioritySubjectKeys: Array<[string, string]> = [
      ["node", "Node"],
      ["host", "Host"],
      ["pod", "Pod"],
      ["namespace", "Namespace"],
      ["unit", "Unit"],
    ];
    const used = new Set<string>([
      ...META_ONLY_KEYS,
      ...TECHNICAL_KEYS,
      ...ALL_PAIRED_RESOURCE_KEYS,
      ...APPROVAL_TARGET_PROJECT_KEY_SET,
    ]);
    for (const [k, label] of prioritySubjectKeys) {
      used.add(k);
      if (Object.hasOwn(subject, k)) {
        pushMetaRow(label, formatFieldValue(k, subject[k]));
      }
    }
    if (isRecord(subject.resource)) {
      used.add("resource");
      for (const [rk, rv] of Object.entries(subject.resource)) {
        if (
          META_ONLY_KEYS.has(rk) ||
          TECHNICAL_KEYS.has(rk) ||
          ALL_PAIRED_RESOURCE_KEYS.has(rk) ||
          APPROVAL_TARGET_PROJECT_KEY_SET.has(rk)
        ) {
          continue;
        }
        pushMetaRow(formatDetailKey(rk), formatFieldValue(rk, rv));
      }
    }
    for (const [k, v] of Object.entries(subject)) {
      if (used.has(k)) continue;
      pushMetaRow(formatDetailKey(k), formatFieldValue(k, v));
    }
  } else if (typeof structured?.subject === "string") {
    pushMetaRow("Subject", asNonEmptyString(structured.subject));
  } else if (Array.isArray(structured?.subject)) {
    pushMetaRow("Subject", formatFieldValue("subject", structured.subject));
  }

  if (target) {
    const targetProject = extractTargetProjectValue(target);
    if (
      targetProject &&
      (!requesterProject || targetProject.toLowerCase() !== requesterProject.toLowerCase())
    ) {
      pushMetaRow("Target project", targetProject);
    }
    const priorityTargetKeys: Array<[string, string]> = [
      ["account", "Account"],
      ["mode", "Mode"],
      ["host", "Host"],
      ["hosts", "Hosts"],
      ["node", "Node"],
      ["service", "Service"],
      ["secret_name", "Secret"],
      ["secret", "Secret"],
      ["scope", "Scope"],
      ["resource", "Resource"],
    ];
    const used = new Set<string>([
      ...META_ONLY_KEYS,
      ...TECHNICAL_KEYS,
      ...ALL_PAIRED_RESOURCE_KEYS,
      ...APPROVAL_TARGET_PROJECT_KEY_SET,
    ]);
    for (const [k, label] of priorityTargetKeys) {
      used.add(k);
      if (k === "resource" && isRecord(target.resource)) {
        for (const [rk, rv] of Object.entries(target.resource)) {
          if (
            META_ONLY_KEYS.has(rk) ||
            TECHNICAL_KEYS.has(rk) ||
            ALL_PAIRED_RESOURCE_KEYS.has(rk) ||
            APPROVAL_TARGET_PROJECT_KEY_SET.has(rk)
          ) {
            continue;
          }
          pushMetaRow(formatDetailKey(rk), formatFieldValue(rk, rv), { disambiguatePrefix: "Target" });
        }
        continue;
      }
      if (Object.hasOwn(target, k)) {
        pushMetaRow(label, formatFieldValue(k, target[k]), { disambiguatePrefix: "Target" });
      }
    }
    for (const [k, v] of Object.entries(target)) {
      if (used.has(k)) continue;
      pushMetaRow(formatDetailKey(k), formatFieldValue(k, v), { disambiguatePrefix: "Target" });
    }
  } else if (typeof structured?.target === "string") {
    pushMetaRow("Target", asNonEmptyString(structured.target));
  } else if (Array.isArray(structured?.target)) {
    pushMetaRow("Target", formatFieldValue("target", structured.target));
  }

  if (!metaLabels.has("target project")) {
    const fallbackTargetProject =
      extractTargetProjectValue(subject, { explicitOnly: true }) ??
      extractTargetProjectValue(structured, { explicitOnly: true }) ??
      (isRecord(structured?.resource) ? extractTargetProjectValue(structured.resource) : null);
    if (
      fallbackTargetProject &&
      (!requesterProject || fallbackTargetProject.toLowerCase() !== requesterProject.toLowerCase())
    ) {
      pushMetaRow("Target project", fallbackTargetProject);
    }
  }

  if (isRecord(structured?.resource)) {
    for (const [rk, rv] of Object.entries(structured.resource)) {
      if (
        META_ONLY_KEYS.has(rk) ||
        TECHNICAL_KEYS.has(rk) ||
        ALL_PAIRED_RESOURCE_KEYS.has(rk) ||
        APPROVAL_TARGET_PROJECT_KEY_SET.has(rk)
      ) {
        continue;
      }
      pushMetaRow(formatDetailKey(rk), formatFieldValue(rk, rv));
    }
  }

  const resourceSources: Array<Record<string, unknown>> = [
    ...(target ? [target] : []),
    ...(isRecord(target?.resource) ? [target.resource] : []),
    ...(subject ? [subject] : []),
    ...(isRecord(subject?.resource) ? [subject.resource] : []),
    ...(isRecord(structured?.resource) ? [structured.resource] : []),
    ...(structured ? [structured] : []),
  ];
  const representedResourceValues = new Map<string, Set<string>>();
  const toResourceToken = (rawValue: unknown): string | null => {
    const num = parseNumericValue(rawValue);
    if (num !== null) return `num:${num}`;
    const formatted = formatFieldValue("", rawValue);
    return formatted ? `str:${formatted}` : null;
  };
  const recordRepresentedResource = (label: string, rawValue: unknown) => {
    if (!label || rawValue == null) return;
    const token = toResourceToken(rawValue);
    if (!token) return;
    const key = label.toLowerCase();
    let set = representedResourceValues.get(key);
    if (!set) {
      set = new Set();
      representedResourceValues.set(key, set);
    }
    set.add(token);
  };
  const hasRepresentedResource = (label: string, rawValue: unknown): boolean => {
    if (!label || rawValue == null) return false;
    const token = toResourceToken(rawValue);
    if (!token) return false;
    return Boolean(representedResourceValues.get(label.toLowerCase())?.has(token));
  };

  for (const spec of PAIRED_RESOURCE_SPECS) {
    const currentRaw = pickFirstResourceValue(resourceSources, spec.currentKeys);
    const requestedRaw = pickFirstResourceValue(resourceSources, spec.requestedKeys);
    const singleRaw = pickFirstResourceValue(resourceSources, spec.singleKeys);
    const targetRaw = requestedRaw !== null ? requestedRaw : singleRaw;
    const currentFmt = currentRaw !== null ? spec.format(currentRaw) : null;
    const requestedFmt = requestedRaw !== null ? spec.format(requestedRaw) : null;
    const singleFmt = singleRaw !== null ? spec.format(singleRaw) : null;
    const targetFmt = targetRaw !== null ? spec.format(targetRaw) : null;
    const hasDistinctSingleAndRequested = Boolean(
      requestedFmt &&
        singleFmt &&
        !areSameResourceValues(requestedRaw, singleRaw, requestedFmt, singleFmt),
    );
    if (currentFmt && targetFmt) {
      if (requestedRaw !== null || !areSameResourceValues(currentRaw, targetRaw, currentFmt, targetFmt)) {
        pushMetaRow(spec.label, `${currentFmt} -> ${targetFmt}`);
        recordRepresentedResource(spec.label, targetRaw);
        if (hasDistinctSingleAndRequested && !areSameResourceValues(currentRaw, singleRaw, currentFmt, singleFmt)) {
          pushMetaRow(formatSpecSubLabel("Target", spec.label), singleFmt);
          recordRepresentedResource(spec.label, singleRaw);
        }
      } else {
        pushMetaRow(formatSpecSubLabel("Current", spec.label), currentFmt);
        recordRepresentedResource(spec.label, currentRaw);
      }
    } else if (hasDistinctSingleAndRequested) {
      pushMetaRow(spec.label, singleFmt);
      recordRepresentedResource(spec.label, singleRaw);
      pushMetaRow(formatSpecSubLabel("Requested", spec.label), requestedFmt);
      recordRepresentedResource(spec.label, requestedRaw);
    } else if (targetFmt) {
      pushMetaRow(spec.label, targetFmt);
      recordRepresentedResource(spec.label, targetRaw);
    } else if (currentFmt) {
      pushMetaRow(formatSpecSubLabel("Current", spec.label), currentFmt);
    }
  }

  const serverControls = isRecord(question.approval) && Array.isArray(question.approval.controls)
    ? question.approval.controls
    : [];
  for (const control of serverControls) {
    if (!isRecord(control)) continue;
    if (control.type === "memory_slider" && control.requested_bytes != null) {
      const memLabel = formatBytes(control.requested_bytes);
      if (memLabel && !hasRepresentedResource("Memory", control.requested_bytes)) {
        pushMetaRow(metaLabels.has("memory") ? "Requested memory" : "Memory", memLabel);
        recordRepresentedResource("Memory", control.requested_bytes);
      }
    } else if (control.type === "cpu_slider" && control.requested_milli != null) {
      const cpuLabel = formatCpuMilli(control.requested_milli);
      if (cpuLabel && !hasRepresentedResource("CPU", control.requested_milli)) {
        pushMetaRow(metaLabels.has("cpu") ? "Requested CPU" : "CPU", cpuLabel);
        recordRepresentedResource("CPU", control.requested_milli);
      }
    }
  }

  // Controls found only in prompt/context JSON (absent from q.approval.controls)
  // must be displayed read-only and never submitted as approval_decision.granted.
  const readOnlyControlRows: ApprovalDetailRow[] = [];
  if (serverControls.length === 0 && Array.isArray(structured?.controls)) {
    for (const control of structured.controls) {
      const row = formatReadOnlyControlRow(control);
      if (row) readOnlyControlRows.push(row);
    }
  }

  // Extract technical details for collapsed-by-default disclosure
  const techSources: Array<Record<string, unknown>> = [
    ...(structured ? [structured] : []),
    ...(subject ? [subject] : []),
    ...(target ? [target] : []),
  ];
  for (const src of techSources) {
    for (const [k, v] of Object.entries(src)) {
      if (!TECHNICAL_KEYS.has(k)) continue;
      if (lineageNodes.length > 0 && k === "lineage") continue;
      pushUniqueRow(technicalRows, techSeen, formatDetailKey(k), formatFieldValue(k, v));
    }
  }
  if (question.id) {
    pushUniqueRow(technicalRows, techSeen, "Question ID", question.id);
  }

  return {
    approval: structured,
    title,
    summary,
    reason,
    actionBadge: formatActionBadge(structured?.action),
    scopeBadge: formatGrantScope(structured?.grant_scope ?? structured?.scope),
    expiresAt,
    projectLabel: requesterProject,
    threadTitle,
    threadLink,
    lineageNodes,
    metadataRows,
    readOnlyControlRows,
    technicalRows,
    rawJson: structured ? JSON.stringify(structured, null, 2) : null,
    promptText,
  };
}

export function formatDurationShort(secs: number): string {
  if (!Number.isFinite(secs) || secs <= 0) return "";
  const rounded = Math.round(secs);
  if (rounded >= 86400 && rounded % 86400 === 0) return `${rounded / 86400}d`;
  if (rounded >= 3600 && rounded % 3600 === 0) return `${rounded / 3600}h`;
  if (rounded >= 60 && rounded % 60 === 0) return `${rounded / 60}m`;
  return `${rounded}s`;
}

const DURATION_BARE_NUM_RE = /^(\d+(?:\.\d+)?)$/;
const DURATION_COMPOUND_RE = /^(?:\d+(?:\.\d+)?\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)\s*)+$/i;
const DURATION_TOKEN_RE = /(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)/gi;

function durationUnitSeconds(unit: string): number {
  if (unit === "s" || unit.startsWith("sec")) return 1;
  if (unit === "m" || unit.startsWith("min")) return 60;
  if (unit === "h" || unit.startsWith("hr") || unit.startsWith("hour")) return 3600;
  if (unit === "d" || unit.startsWith("day")) return 86400;
  return 60;
}

/**
 * Parse a single inline duration string (e.g. `30s`, `15m`, `2h`, `1h30m`, `1d`)
 * into whole seconds and validate against optional min/max/allowed bounds.
 */
export function parseDurationString(
  raw: string,
  options: {
    minSecs?: number | null;
    maxSecs?: number | null;
    allowCustom?: boolean;
    allowedSecs?: number[] | null;
    locale?: string | null;
  } = {},
): { ok: true; secs: number } | { ok: false; error: string } {
  const copy = getPillCopy(options.locale);
  const str = typeof raw === "string" ? raw.trim() : "";
  if (!str) return { ok: false, error: copy.durationEmpty };

  let totalRawSecs = 0;
  const bareMatch = str.match(DURATION_BARE_NUM_RE);
  if (bareMatch && bareMatch[1] !== undefined) {
    const value = Number.parseFloat(bareMatch[1]);
    if (!Number.isFinite(value) || value <= 0) {
      return { ok: false, error: copy.durationPositive };
    }
    totalRawSecs = value * 60;
  } else if (DURATION_COMPOUND_RE.test(str)) {
    let sawToken = false;
    let sawPositive = false;
    DURATION_TOKEN_RE.lastIndex = 0;
    let token: RegExpExecArray | null;
    while ((token = DURATION_TOKEN_RE.exec(str)) !== null) {
      const rawVal = token[1];
      const rawUnit = token[2];
      if (rawVal === undefined || rawUnit === undefined) continue;
      sawToken = true;
      const value = Number.parseFloat(rawVal);
      if (!Number.isFinite(value) || value < 0) {
        return { ok: false, error: copy.durationPositive };
      }
      if (value > 0) sawPositive = true;
      totalRawSecs += value * durationUnitSeconds(rawUnit.toLowerCase());
      if (!Number.isFinite(totalRawSecs)) return { ok: false, error: copy.durationOutOfRange };
    }
    if (!sawToken || !sawPositive) {
      return { ok: false, error: copy.durationPositive };
    }
  } else {
    return { ok: false, error: copy.durationInvalid };
  }

  const secs = Math.round(totalRawSecs);
  if (!Number.isSafeInteger(secs) || secs <= 0) {
    return { ok: false, error: copy.durationOutOfRange };
  }
  const { minSecs = null, maxSecs = null, allowCustom = true, allowedSecs = null } = options;
  if (typeof minSecs === "number" && Number.isFinite(minSecs) && minSecs > 0 && secs < minSecs) {
    return { ok: false, error: copy.durationMinError(formatDurationShort(minSecs)) };
  }
  if (typeof maxSecs === "number" && Number.isFinite(maxSecs) && maxSecs > 0 && secs > maxSecs) {
    return { ok: false, error: copy.durationMaxError(formatDurationShort(maxSecs)) };
  }
  if (allowCustom === false && Array.isArray(allowedSecs) && allowedSecs.length > 0 && !allowedSecs.includes(secs)) {
    return { ok: false, error: copy.durationAllowedError };
  }
  return { ok: true, secs };
}
