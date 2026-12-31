export interface ParsedTurnFailedNotice {
  readonly reason: string;
  readonly rawText: string;
}

export function isGenericProviderErrorMessage(message: unknown): boolean;
export function parseTurnFailedNotice(text: unknown): ParsedTurnFailedNotice | null;
export function extractProviderErrorReason(
  item: Record<string, unknown> | null | undefined,
  workEntry?: Record<string, unknown> | null,
): string;
export function deduplicateProviderErrorEntries<T>(entries: readonly T[]): readonly T[];
