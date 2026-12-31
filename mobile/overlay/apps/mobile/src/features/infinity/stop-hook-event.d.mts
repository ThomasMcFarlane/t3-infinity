export type StopHookLocale = "en-GB" | "th";

export interface StopHookCopy {
  readonly label: string;
  readonly showReason: string;
  readonly hideReason: string;
  readonly gateLabel: string;
  readonly severityLabel: string;
  readonly runLabel: string;
  readonly timeLabel: string;
  readonly noReason: string;
  readonly severity: Readonly<Record<string, string>>;
}

export interface NormalizedStopHookEvent {
  readonly gateId: string;
  readonly severity: string;
  readonly reason: string;
  readonly runId: string;
  readonly createdAt: string;
}

export const STOP_HOOK_EVENT_KIND: "stop_hook.blocked";
export const STOP_HOOK_SCHEMA: "t3.event.v1";
export const STOP_HOOK_COPY: Readonly<Record<StopHookLocale, StopHookCopy>>;

export function resolveStopHookLocale(rawLocale?: unknown): StopHookLocale;
export function getStopHookCopy(locale?: unknown): StopHookCopy;
export function isStopHookEvent(value: unknown): value is Record<string, unknown>;
export function normalizeStopHookEvent(envelope: unknown): NormalizedStopHookEvent;
export function formatStopHookLabel(gateId: string, locale?: unknown): string;
export function formatStopHookSeverity(severity: string, locale?: unknown): string;
export function parseStopHookTextEnvelope(text: unknown): Record<string, unknown> | null;
