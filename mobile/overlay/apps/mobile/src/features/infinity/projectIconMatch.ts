/*
 * Strict canonical `owner/repo` matcher mapping Momento project keys to native T3
 * `EnvironmentProject` entries so Android renders real project favicons via T3's
 * `<ProjectFavicon>` (`projectFaviconUrlAtom` + `expo-image`, supporting PNG/ICO/WebP/SVG).
 *
 * Security & correctness invariants:
 * - Never matches bare repo names without `/` against `owner/repo` keys, so
 *   `orgA/app` can never collide with `orgB/app`.
 * - Only parses explicit `owner/repo` repository identities or standard workspace paths.
 */

export type ProjectIconCandidate = {
  readonly id?: string;
  readonly environmentId?: string;
  readonly title?: string | null;
  readonly workspaceRoot?: string | null;
  readonly faviconPath?: string | null;
  readonly projectIcon?: unknown;
  readonly isScratch?: boolean;
  readonly repositoryIdentity?: {
    readonly canonicalKey?: string | null;
    readonly displayName?: string | null;
    readonly owner?: string | null;
    readonly name?: string | null;
    readonly origin?: {
      readonly canonicalKey?: string | null;
      readonly displayName?: string | null;
      readonly owner?: string | null;
      readonly name?: string | null;
    } | null;
  } | null;
};

const OWNER_REPO_RE = /^[^/\s]+\/[^/\s]+$/;

function normalizeOwnerRepo(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed || !OWNER_REPO_RE.test(trimmed)) return null;
  const slash = trimmed.indexOf("/");
  const owner = trimmed.slice(0, slash);
  const repo = trimmed.slice(slash + 1);
  if (!owner || !repo || owner === "." || owner === ".." || repo === "." || repo === "..") {
    return null;
  }
  return `${owner}/${repo}`.toLowerCase();
}

function ownerRepoFromCanonicalKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const direct = normalizeOwnerRepo(trimmed);
  if (direct) return direct;
  // Handle git canonical keys such as `github.com/owner/repo` or `https://github.com/owner/repo.git`.
  const cleaned = trimmed
    .replace(/^[a-z]+:\/\//i, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length === 3 && parts[0]!.includes(".")) {
    return normalizeOwnerRepo(`${parts[1]}/${parts[2]}`);
  }
  return null;
}

function ownerRepoFromWorkspacePath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().replace(/\\/g, "/").replace(/\/+$/g, "");
  if (!normalized) return null;
  const markers = ["/repositories/", "/repos/", "/.worktrees/"];
  for (const marker of markers) {
    const idx = normalized.indexOf(marker);
    if (idx < 0) continue;
    const rest = normalized.slice(idx + marker.length).split("/").filter(Boolean);
    if (marker === "/.worktrees/" && rest.length >= 3) {
      // `.worktrees/<org>/<task>/<repo>` -> `<org>/<repo>`
      const candidate = normalizeOwnerRepo(`${rest[0]}/${rest[2]}`);
      if (candidate) return candidate;
    } else if (rest.length >= 2) {
      const candidate = normalizeOwnerRepo(`${rest[0]}/${rest[1]}`);
      if (candidate) return candidate;
    }
  }
  return null;
}

export function extractCanonicalOwnerRepoKeys(project: ProjectIconCandidate | null | undefined): string[] {
  if (!project || typeof project !== "object") return [];
  const keys = new Set<string>();
  const add = (value: string | null) => {
    if (value) keys.add(value);
  };
  const repo = project.repositoryIdentity;
  if (repo && typeof repo === "object") {
    const origin = repo.origin;
    if (origin && typeof origin === "object") {
      add(normalizeOwnerRepo(origin.displayName));
      if (origin.owner && origin.name) {
        add(normalizeOwnerRepo(`${origin.owner}/${origin.name}`));
      }
      add(ownerRepoFromCanonicalKey(origin.canonicalKey));
    }
    add(normalizeOwnerRepo(repo.displayName));
    if (repo.owner && repo.name) {
      add(normalizeOwnerRepo(`${repo.owner}/${repo.name}`));
    }
    add(ownerRepoFromCanonicalKey(repo.canonicalKey));
  }
  add(ownerRepoFromWorkspacePath(project.workspaceRoot));
  return [...keys];
}

function projectPreferenceScore(project: ProjectIconCandidate): number {
  let score = 0;
  if (!project.isScratch) score += 8;
  if (project.faviconPath) score += 4;
  if (project.projectIcon) score += 2;
  if (project.workspaceRoot) score += 1;
  return score;
}

/**
 * Build a Map keyed strictly by lowercase canonical `owner/repo` string.
 */
export function buildCanonicalProjectIconIndex<T extends ProjectIconCandidate>(
  projects: ReadonlyArray<T> | null | undefined,
): Map<string, T> {
  const index = new Map<string, T>();
  if (!Array.isArray(projects)) return index;
  for (const project of projects) {
    if (!project || typeof project !== "object") continue;
    const keys = extractCanonicalOwnerRepoKeys(project);
    for (const key of keys) {
      const existing = index.get(key);
      if (!existing || projectPreferenceScore(project) > projectPreferenceScore(existing)) {
        index.set(key, project);
      }
    }
  }
  return index;
}

/**
 * Strictly look up an `EnvironmentProject` by canonical `owner/repo` key.
 * Returns null for empty, non-canonical, or unmatched keys (never guesses bare names).
 */
export function matchCanonicalEnvironmentProject<T extends ProjectIconCandidate>(
  projectKey: string | null | undefined,
  index: ReadonlyMap<string, T> | null | undefined,
): T | null {
  if (!index || typeof projectKey !== "string") return null;
  const canonical = normalizeOwnerRepo(projectKey);
  if (!canonical) return null;
  return index.get(canonical) ?? null;
}

const BADGE_PALETTE_DARK: ReadonlyArray<{ bg: string; fg: string }> = [
  { bg: "#2e2a4a", fg: "#c4b5fd" },
  { bg: "#1f3347", fg: "#93c5fd" },
  { bg: "#1e3a34", fg: "#86efac" },
  { bg: "#3b2f1e", fg: "#fcd34d" },
  { bg: "#3f2634", fg: "#f9a8d4" },
  { bg: "#2b303c", fg: "#cbd5e1" },
];

const BADGE_PALETTE_LIGHT: ReadonlyArray<{ bg: string; fg: string }> = [
  { bg: "#ede9fe", fg: "#5b21b6" },
  { bg: "#dbeafe", fg: "#1e40af" },
  { bg: "#d1fae5", fg: "#065f46" },
  { bg: "#fef3c7", fg: "#92400e" },
  { bg: "#fce7f3", fg: "#9d174d" },
  { bg: "#e4e4e7", fg: "#3f3f46" },
];

/**
 * Deterministic fallback monogram badge colours matching Desktop's FNV-1a hue hash.
 */
export function deriveProjectBadgeColors(
  projectKey: string,
  dark: boolean,
): { bg: string; fg: string } {
  const normalized = String(projectKey ?? "").trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const palette = dark ? BADGE_PALETTE_DARK : BADGE_PALETTE_LIGHT;
  return palette[Math.abs(hash) % palette.length] ?? palette[0]!;
}
