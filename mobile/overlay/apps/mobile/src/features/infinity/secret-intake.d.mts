export type SecretIntakeFormat = "single_line" | "multiline" | "file";
export type SecretIntakeLocale = "en-GB" | "th";

export interface SecretIntakeCopy {
  readonly badge: string;
  readonly receiptLabel: string;
  readonly projectLabel: string;
  readonly destinationLabel: string;
  readonly retrySettlement: string;
  readonly fileTooLarge: string;
  readonly valueLabel: string;
  readonly singleLinePlaceholder: string;
  readonly multilinePlaceholder: string;
  readonly fileLabel: string;
  readonly fileSelected: (name: string) => string;
  readonly fileClear: string;
  readonly reveal: string;
  readonly hide: string;
  readonly directNotice: string;
  readonly required: string;
  readonly invalidUrl: string;
  readonly expired: string;
  readonly submitFailed: (status: number) => string;
  readonly invalidReceipt: string;
  readonly networkError: string;
  readonly fileReadError: string;
  readonly fileFallbackPlaceholder: string;
  readonly fileFallbackHint: string;
}

export interface SecretIntakeUrlValidationOk {
  readonly ok: true;
  readonly url: string;
  readonly host: string;
}

export interface SecretIntakeUrlValidationError {
  readonly ok: false;
  readonly reason: string;
}

export type SecretIntakeUrlValidation =
  | SecretIntakeUrlValidationOk
  | SecretIntakeUrlValidationError;

export interface NormalizedSecretIntakeControl {
  readonly id: string;
  readonly type: "secret_intake";
  readonly label: string;
  readonly secret_name: string;
  readonly project: string;
  readonly format: SecretIntakeFormat;
  readonly submit_url: string;
  readonly expires_at: string;
  readonly note?: string;
  readonly validUrl: boolean;
  readonly destinationHost: string | null;
  readonly urlInvalidReason: string | null;
}

export interface SubmitSecretToIntakeParams {
  readonly submitUrl: string;
  readonly format: SecretIntakeFormat;
  readonly value: string;
  readonly filename?: string | null;
  readonly fetchImpl?: typeof fetch;
}

export const MAX_SECRET_INTAKE_FILE_BYTES: 65536;
export const SECRET_INTAKE_FORMATS: readonly SecretIntakeFormat[];
export const SECRET_INTAKE_COPY: Readonly<Record<SecretIntakeLocale, SecretIntakeCopy>>;

export function resolveSecretIntakeLocale(rawLocale?: unknown): SecretIntakeLocale;
export function getSecretIntakeCopy(locale?: unknown): SecretIntakeCopy;
export function validateSecretIntakeUrl(rawUrl: unknown): SecretIntakeUrlValidation;
export function getSecretSubmitHost(rawUrl: unknown): string | null;
export function isValidSecretSubmitUrl(rawUrl: unknown): boolean;
export function validateSecretReceiptId(
  rawReceiptId: unknown,
  submittedSecrets?: string | readonly string[],
  format?: SecretIntakeFormat,
): string | null;
export function parseSecretReceiptId(
  payload: unknown,
  submittedSecret?: string,
  format?: SecretIntakeFormat,
): string | null;
export function bytesToBase64(bytes: Uint8Array): string;
export function estimateBase64ByteLength(rawBase64: unknown): number | null;
export function normalizeSecretIntakeControl(control: unknown): NormalizedSecretIntakeControl | null;
export function extractSecretIntakeControl(question: unknown): NormalizedSecretIntakeControl | null;
export function isSecretIntakeExpired(expiresAt: unknown, nowMs?: number): boolean;
export function getRecordedSecretReceiptId(question: unknown): string | null;
export function submitSecretToIntake(params: SubmitSecretToIntakeParams): Promise<string>;
