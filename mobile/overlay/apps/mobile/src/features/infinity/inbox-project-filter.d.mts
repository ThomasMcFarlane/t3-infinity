export type InboxFilterLocale = "en-GB" | "th";

export interface InboxFilterLocaleOption {
  readonly code: InboxFilterLocale;
  readonly flag: string;
  readonly label: string;
  readonly nativeLabel: string;
}

export const INBOX_FILTER_LOCALE_OPTIONS: ReadonlyArray<InboxFilterLocaleOption>;

export const INBOX_PROJECT_FILTER_STORAGE_KEY: string;
export const INBOX_PROJECT_FILTER_LOCALE_STORAGE_KEY: string;

export interface InboxProjectFilterStrings {
  readonly projectsButton: string;
  readonly projectsButtonCount: (count: number) => string;
  readonly popoverTitle: string;
  readonly searchPlaceholder: string;
  readonly searchAriaLabel: string;
  readonly clearButton: string;
  readonly clearButtonCount: (count: number) => string;
  readonly noMatches: string;
  readonly noProjects: string;
  readonly emptyFiltered: string;
  readonly emptyQuestions: string;
  readonly emptyReadyForTest: string;
  readonly emptyApprovals: string;
  readonly emptyQuestionsFiltered: string;
  readonly emptyReadyForTestFiltered: string;
  readonly emptyApprovalsFiltered: string;
  readonly emptyAdrsFiltered: string;
  readonly clearProjectFilterButton: string;
  readonly closeLabel: string;
  readonly languageToggle: string;
  readonly languageToggleAria: string;
  readonly languageSelectAria: string;
  readonly promptsLabel: string;
  readonly questionsLabel: string;
  readonly readyForTestLabel: string;
  readonly approvalsLabel: string;
}

export const INBOX_PROJECT_FILTER_STRINGS: Readonly<
  Record<InboxFilterLocale, InboxProjectFilterStrings>
>;

export interface InboxProjectCatalogItem {
  canonicalKey: string;
  displayKey: string;
  shortLabel: string;
  projectName: string | null;
  iconUrl: string | null;
  count: number;
  promptsCount: number;
  readyForTestCount: number;
  approvalsCount: number;
  selected: boolean;
}

export interface InboxProjectFilterItemInput {
  projectKey?: string | null;
  projectName?: string | null;
  iconUrl?: string | null;
  tab?: string | null;
  category?: string | null;
}

export interface InboxProjectFilterStorage {
  getItem?: (key: string) => string | null | undefined | Promise<string | null | undefined>;
  setItem?: (key: string, value: string) => void | Promise<void>;
  removeItem?: (key: string) => void | Promise<void>;
  getItemSync?: (key: string) => string | null | undefined;
  setItemSync?: (key: string, value: string) => void;
  removeItemSync?: (key: string) => void;
}

export function resolveInboxFilterLocale(locale?: string | null): InboxFilterLocale;
export function getInboxFilterStrings(locale?: string | null): InboxProjectFilterStrings;
export function isInboxFilterScope(scope?: string | null): boolean;
export function normalizeInboxProjectDisplay(value?: string | null): string | null;
export function canonicalizeProjectKey(value?: string | null): string | null;
export function isCanonicalOwnerRepo(value?: string | null): boolean;
export function formatShortProjectLabel(projectKey?: string | null): string | null;
export function buildProjectMonogram(projectKey?: string | null): string;
export function sanitizeInboxIconUrl(
  rawUrl: unknown,
  allowedOrigins?: ReadonlyArray<string> | ReadonlySet<string> | null,
): string | null;
export function resolveStrictCanonicalProjectIconUrl(
  projectKey?: string | null,
  iconSources?: ReadonlyArray<Record<string, unknown> | null | undefined> | Record<string, unknown> | null,
  sanitizeFn?: ((url: unknown) => string | null) | null,
): string | null;
export function normalizeSelectedProjectKeys(raw: unknown): string[];
export function toggleSelectedProjectKey(currentKeys: ReadonlyArray<string>, projectKey: string): string[];
export function matchesSelectedProjects(
  projectKey: string | null | undefined,
  selectedKeys: ReadonlyArray<string> | ReadonlySet<string>,
): boolean;
export function buildInboxProjectCatalog(
  items: ReadonlyArray<InboxProjectFilterItemInput>,
  options?: {
    selectedKeys?: ReadonlyArray<string> | ReadonlySet<string>;
    iconSources?: ReadonlyArray<Record<string, unknown> | null | undefined>;
    resolveIconUrl?: (key: string) => string | null;
    sanitizeIconUrl?: (url: unknown) => string | null;
    projectNames?: Record<string, string> | null;
  },
): InboxProjectCatalogItem[];
export function filterInboxProjectsByQuery(
  catalog: ReadonlyArray<InboxProjectCatalogItem>,
  query?: string | null,
): InboxProjectCatalogItem[];
export function readPersistedInboxProjectFilter(
  storage: InboxProjectFilterStorage | null | undefined,
  key?: string,
): string[];
export function writePersistedInboxProjectFilter(
  storage: InboxProjectFilterStorage | null | undefined,
  keys: ReadonlyArray<string>,
  key?: string,
): boolean;
export function readPersistedInboxFilterLocale(
  storage: InboxProjectFilterStorage | null | undefined,
  fallbackLocale?: string | null,
  key?: string,
): InboxFilterLocale;
export function writePersistedInboxFilterLocale(
  storage: InboxProjectFilterStorage | null | undefined,
  locale: string,
  key?: string,
): boolean;
