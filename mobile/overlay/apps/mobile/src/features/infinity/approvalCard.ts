import type { Question } from "./momento-api-client.mjs";

export type ApprovalDetailRow = { label: string; value: string };

export type ParsedApprovalCard = {
  approval: Record<string, unknown> | null;
  title: string;
  summary: string;
  reason: string;
  actionBadge: string;
  scopeBadge: string | null;
  expiresAt: string | number | null;
  threadTitle: string | null;
  threadLink: string | null;
  metadataRows: ApprovalDetailRow[];
  technicalRows: ApprovalDetailRow[];
  rawJson: string | null;
  promptText: string;
};

const ACTION_LABELS: Record<string, string> = {
  pod_raise: "Pod raise",
  host_raise: "Host raise",
  ssh_lease: "SSH lease",
  access_grant: "Access grant",
  secret_request: "Secret request",
  gws_token: "Google Workspace",
};

const GRANT_SCOPE_LABELS: Record<string, string> = {
  one_shot: "One-shot",
  same_thread: "Same thread",
  thread_tree: "Thread tree",
};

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

function formatBytes(value: unknown): string | null {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  if (num >= 1024 ** 3) return `${(num / 1024 ** 3).toFixed(num % 1024 ** 3 === 0 ? 0 : 1)} GiB`;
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

function formatFieldValue(key: string, value: unknown): string | null {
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
    return trimmed || null;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    const items = value
      .map((item) => (typeof item === "string" || typeof item === "number" ? String(item).trim() : ""))
      .filter(Boolean);
    return items.length ? items.join(", ") : null;
  }
  return null;
}

export function formatActionBadge(action: unknown): string {
  const key = asNonEmptyString(action);
  if (!key) return "Approval";
  if (ACTION_LABELS[key]) return ACTION_LABELS[key];
  const cleaned = key.replace(/[._-]+/g, " ");
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function formatGrantScope(scope: unknown): string | null {
  const key = asNonEmptyString(scope);
  if (!key) return null;
  if (GRANT_SCOPE_LABELS[key]) return GRANT_SCOPE_LABELS[key];
  const cleaned = key.replace(/[._-]+/g, " ");
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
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

export function parseApprovalCard(question: Question): ParsedApprovalCard {
  const firstPrompt = question.prompts?.[0]?.prompt;
  const parsedFromPrompt = tryParseApprovalJson(firstPrompt);
  const parsedFromContext = tryParseApprovalJson(question.context);
  const structured = isRecord(question.approval)
    ? { ...(parsedFromPrompt ?? {}), ...(parsedFromContext ?? {}), ...question.approval }
    : (parsedFromPrompt ?? parsedFromContext ?? null);

  const subject = isRecord(structured?.subject) ? structured.subject : null;
  const target = isRecord(structured?.target) ? structured.target : null;

  const title =
    asNonEmptyString(structured?.title) ??
    asNonEmptyString(question.title) ??
    "Approval required";

  const summary =
    asNonEmptyString(structured?.summary) ??
    (!parsedFromContext ? asNonEmptyString(question.context) : null) ??
    "";

  const reason = asNonEmptyString(structured?.reason) ?? "";

  const promptText =
    !parsedFromPrompt && !structured
      ? (asNonEmptyString(firstPrompt) ?? "")
      : (!parsedFromPrompt && asNonEmptyString(firstPrompt) && asNonEmptyString(firstPrompt) !== title && asNonEmptyString(firstPrompt) !== summary
        ? asNonEmptyString(firstPrompt)!
        : "");

  const threadTitle = asNonEmptyString(subject?.thread_title);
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
  const technicalRows: ApprovalDetailRow[] = [];
  const techSeen = new Set<string>();

  if (threadTitle) {
    pushUniqueRow(metadataRows, metaSeen, "Thread", threadTitle);
  }

  if (target) {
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
    const used = new Set<string>([...META_ONLY_KEYS, ...TECHNICAL_KEYS]);
    for (const [k, label] of priorityTargetKeys) {
      used.add(k);
      if (k === "resource" && isRecord(target.resource)) {
        for (const [rk, rv] of Object.entries(target.resource)) {
          if (META_ONLY_KEYS.has(rk) || TECHNICAL_KEYS.has(rk)) continue;
          pushUniqueRow(metadataRows, metaSeen, formatDetailKey(rk), formatFieldValue(rk, rv));
        }
        continue;
      }
      pushUniqueRow(metadataRows, metaSeen, label, formatFieldValue(k, target[k]));
    }
    for (const [k, v] of Object.entries(target)) {
      if (used.has(k)) continue;
      pushUniqueRow(metadataRows, metaSeen, formatDetailKey(k), formatFieldValue(k, v));
    }
  } else if (typeof structured?.target === "string") {
    pushUniqueRow(metadataRows, metaSeen, "Target", asNonEmptyString(structured.target));
  }

  if (subject) {
    const prioritySubjectKeys: Array<[string, string]> = [
      ["node", "Node"],
      ["host", "Host"],
      ["pod", "Pod"],
      ["namespace", "Namespace"],
      ["unit", "Unit"],
    ];
    const used = new Set<string>([...META_ONLY_KEYS, ...TECHNICAL_KEYS]);
    for (const [k, label] of prioritySubjectKeys) {
      used.add(k);
      pushUniqueRow(metadataRows, metaSeen, label, formatFieldValue(k, subject[k]));
    }
    for (const [k, v] of Object.entries(subject)) {
      if (used.has(k)) continue;
      pushUniqueRow(metadataRows, metaSeen, formatDetailKey(k), formatFieldValue(k, v));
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
    threadTitle,
    threadLink,
    metadataRows,
    technicalRows,
    rawJson: structured ? JSON.stringify(structured, null, 2) : null,
    promptText,
  };
}
