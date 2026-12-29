export type WidgetScope = "inbox" | "project" | "thread";
export function deriveWidgetScope(context?: {
  scope?: string | null;
  threadTitle?: string | null;
  isInbox?: boolean;
  isOrchestrator?: boolean;
}): WidgetScope;
export function parseT3ThreadHref(
  href: string,
): { ok: true; environmentId: string; threadId: string } | { ok: false; error: string };
