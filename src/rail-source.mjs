function deriveRepoSlugFromWorkspace(workspaceRoot) {
  if (typeof workspaceRoot !== "string" || !workspaceRoot.trim()) return null;
  const normalised = workspaceRoot.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const worktreeMatch = normalised.match(/\/\.worktrees\/([^/]+)\/[^/]+\/([^/]+)(?:\/|$)/);
  if (worktreeMatch) {
    return `${worktreeMatch[1]}/${worktreeMatch[2]}`;
  }
  const repoMatch = normalised.match(/\/repositories\/([^/.][^/]*)\/([^/]+?)(?:\.git)?(?:\/|$)/);
  if (repoMatch) {
    return `${repoMatch[1]}/${repoMatch[2]}`;
  }
  return null;
}

export function repoSlugsForProject(project) {
  if (!project || typeof project !== "object") return [];
  const repo = project.repositoryIdentity;
  const identityOwnerName =
    typeof repo?.owner === "string" &&
    repo.owner.trim() &&
    typeof repo?.name === "string" &&
    repo.name.trim()
      ? `${repo.owner.trim()}/${repo.name.trim()}`
      : null;
  const topLevelOwnerName =
    typeof project.owner === "string" &&
    project.owner.trim() &&
    typeof project.name === "string" &&
    project.name.trim()
      ? `${project.owner.trim()}/${project.name.trim()}`
      : null;
  const raw = [
    repo?.nameWithOwner,
    identityOwnerName,
    repo?.slug,
    topLevelOwnerName,
    deriveRepoSlugFromWorkspace(project.workspaceRoot),
  ];
  const out = [];
  const seen = new Set();
  for (const candidate of raw) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed);
  }
  return out;
}

export function projectKeyForProject(project) {
  if (!project || typeof project !== "object") return null;
  const slugs = repoSlugsForProject(project);
  if (slugs.length > 0) return slugs[0];
  if (typeof project.title === "string" && project.title.trim()) {
    return project.title.trim();
  }
  return project.id ?? null;
}

export function extractRowText(row) {
  if (!row || typeof row !== "object") return "";
  if (row.kind === "message") {
    const msg = row.message;
    if (!msg) return "";
    if (typeof msg.text === "string" && msg.text.trim()) return msg.text;
    if (typeof msg.content === "string" && msg.content.trim()) return msg.content;
    if (Array.isArray(msg.parts)) {
      const texts = msg.parts
        .map((p) => (typeof p === "string" ? p : typeof p?.text === "string" ? p.text : ""))
        .filter(Boolean);
      if (texts.length > 0) return texts.join(" ");
    }
    return "";
  }
  if (row.kind === "sent-message") {
    return typeof row.text === "string" ? row.text : "";
  }
  if (row.kind === "proposed-plan") {
    return typeof row.proposedPlan?.title === "string"
      ? row.proposedPlan.title
      : typeof row.proposedPlan?.markdown === "string"
        ? row.proposedPlan.markdown
        : "";
  }
  if (row.kind === "html-render") {
    return typeof row.htmlRender?.title === "string" ? row.htmlRender.title : "";
  }
  return "";
}

export function formatRowTimestamp(createdAt) {
  if (!createdAt) return "";
  const date = typeof createdAt === "number" ? new Date(createdAt) : new Date(String(createdAt));
  if (Number.isNaN(date.getTime())) return "";
  try {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  } catch {
    return "";
  }
}
