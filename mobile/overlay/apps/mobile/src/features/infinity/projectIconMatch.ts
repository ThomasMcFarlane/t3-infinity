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
  // Check `/.worktrees/` before `/repositories/` so nested paths like
  // `.../repositories/.worktrees/<org>/<task>/<repo>` resolve to `<org>/<repo>`.
  const markers = ["/.worktrees/", "/repositories/", "/repos/"];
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

export function resolveProjectNameForAttention(
  project: ProjectIconCandidate | null | undefined,
): string | null {
  if (!project) return null;
  const canonicalKeys = extractCanonicalOwnerRepoKeys(project);
  if (canonicalKeys.length > 0 && canonicalKeys[0]) return canonicalKeys[0];
  return typeof project.title === "string" && project.title.trim() ? project.title.trim() : null;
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
      // When `origin` identity exists, index only `origin` so a fork cannot
      // supply the upstream repository's icon.
      if (keys.size > 0) return [...keys];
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

function projectCandidateIdentity(project: ProjectIconCandidate): string {
  return JSON.stringify([
    project.id ?? null,
    project.environmentId ?? null,
    project.workspaceRoot ?? null,
  ]);
}

/**
 * Build a Map keyed strictly by lowercase canonical `owner/repo` string,
 * preserving all distinct candidates (e.g. across multiple environments)
 * sorted by preference score descending so callers can pass `fallbackProjects`.
 */
export function buildCanonicalProjectIconGroupIndex<T extends ProjectIconCandidate>(
  projects: ReadonlyArray<T> | null | undefined,
): Map<string, T[]> {
  const index = new Map<string, T[]>();
  const seenByKey = new Map<string, Set<string>>();
  if (!Array.isArray(projects)) return index;
  for (const project of projects) {
    if (!project || typeof project !== "object") continue;
    const keys = extractCanonicalOwnerRepoKeys(project);
    const identity = projectCandidateIdentity(project);
    for (const key of keys) {
      let seen = seenByKey.get(key);
      if (!seen) {
        seen = new Set<string>();
        seenByKey.set(key, seen);
      }
      if (seen.has(identity)) continue;
      seen.add(identity);
      const list = index.get(key);
      if (list) {
        list.push(project);
      } else {
        index.set(key, [project]);
      }
    }
  }
  for (const list of index.values()) {
    if (list.length > 1) {
      list.sort((a, b) => projectPreferenceScore(b) - projectPreferenceScore(a));
    }
  }
  return index;
}

/**
 * Build a Map keyed strictly by lowercase canonical `owner/repo` string.
 */
export function buildCanonicalProjectIconIndex<T extends ProjectIconCandidate>(
  projects: ReadonlyArray<T> | null | undefined,
): Map<string, T> {
  const groups = buildCanonicalProjectIconGroupIndex(projects);
  const index = new Map<string, T>();
  for (const [key, list] of groups.entries()) {
    if (list[0]) index.set(key, list[0]);
  }
  return index;
}

/**
 * Strictly look up all matching `EnvironmentProject` candidates by canonical `owner/repo` key,
 * ordered best-first so callers can pass `rest` as `fallbackProjects` to `<ProjectFavicon>`.
 */
export function matchCanonicalEnvironmentProjects<T extends ProjectIconCandidate>(
  projectKey: string | null | undefined,
  index: ReadonlyMap<string, ReadonlyArray<T>> | null | undefined,
): T[] {
  if (!index || typeof projectKey !== "string") return [];
  const canonical = normalizeOwnerRepo(projectKey);
  if (!canonical) return [];
  const matches = index.get(canonical);
  return matches ? [...matches] : [];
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

// Desktop's exact 12-hue palette (`src/native-bottom-pill.mjs`).
export const DESKTOP_PROJECT_PALETTE_HUES: ReadonlyArray<number> = [
  280, 248, 215, 190, 160, 140, 88, 52, 28, 350, 318, 265,
];

function deterministicHue(seed: string): number {
  const normalized = String(seed ?? "").trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return DESKTOP_PROJECT_PALETTE_HUES[Math.abs(hash) % DESKTOP_PROJECT_PALETTE_HUES.length] ?? 280;
}

/**
 * Deterministic fallback monogram badge colours matching Desktop's 12-hue FNV-1a palette.
 */
export function deriveProjectBadgeColors(
  projectKey: string,
  dark: boolean,
): { bg: string; fg: string; hue: number } {
  const cleanKey = String(projectKey ?? "").trim();
  const hue = deterministicHue(`project:${cleanKey}`);
  return dark
    ? { bg: `hsl(${hue}, 42%, 22%)`, fg: `hsl(${hue}, 82%, 82%)`, hue }
    : { bg: `hsl(${hue}, 65%, 91%)`, fg: `hsl(${hue}, 65%, 30%)`, hue };
}
