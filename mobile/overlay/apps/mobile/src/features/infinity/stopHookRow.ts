import {
  formatStopHookLabel,
  formatStopHookSeverity,
  getStopHookCopy,
  isStopHookEvent,
  normalizeStopHookEvent,
  parseStopHookTextEnvelope,
  resolveStopHookLocale,
  type NormalizedStopHookEvent,
  type StopHookLocale,
} from "./stop-hook-event.mjs";

export interface StopHookMetaRow {
  readonly key: string;
  readonly label: string;
  readonly value: string;
}

export interface StopHookRowViewModel {
  readonly label: string;
  readonly preview: string;
  readonly reason: string;
  readonly severity: string;
  readonly gateId: string;
  readonly toggleLabel: string;
  readonly metaRows: readonly StopHookMetaRow[];
}

function ownRecord(source: unknown, key: string): unknown {
  if (!source || typeof source !== "object") return undefined;
  return Object.getOwnPropertyDescriptor(source, key)?.value;
}

function readCandidateEnvelope(source: unknown): Record<string, unknown> | null {
  if (!source || typeof source !== "object") return null;
  if (isStopHookEvent(source)) return source;
  const direct = ownRecord(source, "envelope");
  if (isStopHookEvent(direct)) return direct;
  const metadata = ownRecord(source, "metadata");
  const metaEnvelope = ownRecord(metadata, "envelope");
  if (isStopHookEvent(metaEnvelope)) return metaEnvelope;
  const item = ownRecord(source, "item");
  const itemEnvelope = ownRecord(item, "envelope");
  if (isStopHookEvent(itemEnvelope)) return itemEnvelope;
  const itemMetaEnvelope = ownRecord(ownRecord(item, "metadata"), "envelope");
  if (isStopHookEvent(itemMetaEnvelope)) return itemMetaEnvelope;
  const projectedItem = ownRecord(source, "projectedItem");
  const projectedEnvelope = ownRecord(projectedItem, "envelope");
  if (isStopHookEvent(projectedEnvelope)) return projectedEnvelope;
  const projectedMetaEnvelope = ownRecord(ownRecord(projectedItem, "metadata"), "envelope");
  if (isStopHookEvent(projectedMetaEnvelope)) return projectedMetaEnvelope;
  const projectedInner = ownRecord(projectedItem, "item");
  const projectedInnerEnvelope = ownRecord(projectedInner, "envelope");
  if (isStopHookEvent(projectedInnerEnvelope)) return projectedInnerEnvelope;
  const projectedInnerMetaEnvelope = ownRecord(ownRecord(projectedInner, "metadata"), "envelope");
  if (isStopHookEvent(projectedInnerMetaEnvelope)) return projectedInnerMetaEnvelope;
  return null;
}

function isUserAuthoredWebMessage(source: unknown): boolean {
  const creationSource = ownRecord(source, "creationSource");
  const createdBy = ownRecord(source, "createdBy");
  return creationSource === "web" || createdBy === "user";
}

/**
 * Resolve a stop_hook.blocked event from a timeline item or raw message text.
 * Structured envelope slots win over message text.
 */
export function resolveStopHookEvent(
  source: unknown,
  fallbackText?: unknown,
): NormalizedStopHookEvent | null {
  const envelope = readCandidateEnvelope(source);
  if (envelope) return normalizeStopHookEvent(envelope);
  if (isUserAuthoredWebMessage(source)) return null;
  const textCandidate = typeof fallbackText === "string"
    ? fallbackText
    : ownRecord(source, "text");
  const textEnvelope = parseStopHookTextEnvelope(textCandidate);
  if (textEnvelope) return normalizeStopHookEvent(textEnvelope);
  return null;
}

export function buildStopHookRowViewModel(
  event: NormalizedStopHookEvent,
  options: { readonly expanded: boolean; readonly locale?: StopHookLocale | string },
): StopHookRowViewModel {
  const locale = resolveStopHookLocale(options.locale);
  const copy = getStopHookCopy(locale);
  const label = formatStopHookLabel(event.gateId, locale);
  const metaRows: StopHookMetaRow[] = [];
  if (event.gateId) {
    metaRows.push({ key: "gate", label: copy.gateLabel, value: event.gateId });
  }
  metaRows.push({
    key: "severity",
    label: copy.severityLabel,
    value: formatStopHookSeverity(event.severity, locale),
  });
  if (event.runId) {
    metaRows.push({ key: "run", label: copy.runLabel, value: event.runId });
  }
  if (event.createdAt) {
    metaRows.push({ key: "time", label: copy.timeLabel, value: event.createdAt });
  }
  return {
    label,
    preview: event.reason,
    reason: event.reason || copy.noReason,
    severity: event.severity,
    gateId: event.gateId,
    toggleLabel: options.expanded ? copy.hideReason : copy.showReason,
    metaRows,
  };
}
