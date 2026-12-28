// Frozen compatibility path for historical rows without UI envelopes.
import { normaliseTimelineMarker, compactText } from "../transcript-rail-core.mjs";
import { projectKeyForProject, extractRowText, formatRowTimestamp } from "../rail-source.mjs";

const THREAD_LINK_GLOBAL_RE = /t3-thread:\/\/v2\/([^/\s)\]]+)\/([^/\s)\]#?]+)/g;
const AGENT_THREAD_SENDER_RE = /\[T3 Code:\s+the agent in T3 thread\s+"([^"]+)"/i;
const ORG_REPO_SLUG_RE = /\b([A-Za-z0-9_.-]{2,64}\/[A-Za-z0-9_.-]{2,100})\b/g;

function parseEnvFromThreadKey(threadKey) {
  if (typeof threadKey !== "string") return null;
  const idx = threadKey.indexOf(":");
  if (idx <= 0 || idx >= threadKey.length - 1) return null;
  return threadKey.slice(0, idx);
}

function inferMarkerFromLinkedSender(row, activeThreadEnvironmentId, threadKey, threadLookup, projectLookup) {
  if (!row || row.kind !== "message" || !row.message || typeof row.message !== "object") {
    return null;
  }
  const msg = row.message;
  const linked = msg.linkedSender && typeof msg.linkedSender === "object" ? msg.linkedSender : null;
  const rawSenderThreadId =
    typeof linked?.threadId === "string" && linked.threadId.trim()
      ? linked.threadId.trim()
      : typeof msg.senderThreadId === "string" && msg.senderThreadId.trim()
        ? msg.senderThreadId.trim()
        : null;
  if (!rawSenderThreadId) return null;

  const senderEnvId =
    (typeof linked?.environmentId === "string" && linked.environmentId.trim()
      ? linked.environmentId.trim()
      : null) ??
    (typeof activeThreadEnvironmentId === "string" && activeThreadEnvironmentId.trim()
      ? activeThreadEnvironmentId.trim()
      : null) ??
    parseEnvFromThreadKey(threadKey);

  const senderThread =
    (senderEnvId ? threadLookup?.byKey?.get(`${senderEnvId}:${rawSenderThreadId}`) : null) ??
    threadLookup?.byKey?.get(rawSenderThreadId) ??
    threadLookup?.byId?.get(rawSenderThreadId) ??
    null;

  const projectId =
    senderThread?.projectId ??
    (typeof linked?.projectId === "string" && linked.projectId.trim() ? linked.projectId.trim() : null);
  const senderProject = projectId ? projectLookup?.byId?.get(String(projectId)) ?? null : null;

  const rawText = extractRowText(row);
  const bodyText = rawText.replace(/^\[T3 Code:[^\]]*\]\s*/i, "").trim() || rawText;

  if (senderProject) {
    const pKey = projectKeyForProject(senderProject);
    return normaliseTimelineMarker({
      sourceId: pKey || senderProject.id || rawSenderThreadId,
      label: senderProject.title || pKey || senderThread?.title || rawSenderThreadId,
      state: "seen",
      summary: compactText(bodyText, 240),
      timestamp: formatRowTimestamp(row.createdAt),
      projectId: senderProject.id ? String(senderProject.id) : null,
      projectKey: pKey,
    });
  }
  if (senderThread) {
    const resolvedId = senderThread.id ?? senderThread.threadId ?? rawSenderThreadId;
    return normaliseTimelineMarker({
      sourceId: senderThread.environmentId
        ? `${senderThread.environmentId}:${resolvedId}`
        : rawSenderThreadId,
      label: senderThread.title || rawSenderThreadId,
      state: "seen",
      summary: compactText(bodyText, 240),
      timestamp: formatRowTimestamp(row.createdAt),
    });
  }
  return null;
}

function inferMarkerFromText(text, row, threadLookup, projectLookup) {
  if (!text) return null;

  // 3a: Cross-thread T3 agent delivery header:
  // `[T3 Code: the agent in T3 thread "<threadId>" sent this message, not the user.]`
  const senderMatch = AGENT_THREAD_SENDER_RE.exec(text);
  if (senderMatch) {
    const senderThreadId = senderMatch[1].trim();
    const senderThread =
      threadLookup?.byKey?.get(senderThreadId) ??
      threadLookup?.byId?.get(senderThreadId) ??
      null;
    const senderProject = senderThread?.projectId
      ? projectLookup?.byId?.get(String(senderThread.projectId)) ?? null
      : null;
    const bodyText = text.replace(/^\[T3 Code:[^\]]*\]\s*/i, "").trim() || text;
    if (senderProject) {
      const pKey = projectKeyForProject(senderProject);
      return normaliseTimelineMarker({
        sourceId: pKey || senderProject.id || senderThreadId,
        label: senderProject.title || pKey || senderThread?.title || senderThreadId,
        state: "seen",
        summary: compactText(bodyText, 240),
        timestamp: formatRowTimestamp(row.createdAt),
        projectId: senderProject.id ? String(senderProject.id) : null,
        projectKey: pKey,
      });
    }
    if (senderThread) {
      const resolvedId = senderThread.id ?? senderThread.threadId ?? senderThreadId;
      return normaliseTimelineMarker({
        sourceId: senderThread.environmentId
          ? `${senderThread.environmentId}:${resolvedId}`
          : senderThreadId,
        label: senderThread.title || senderThreadId,
        state: "seen",
        summary: compactText(bodyText, 240),
        timestamp: formatRowTimestamp(row.createdAt),
      });
    }
  }

  // 3b: t3-thread://v2/<env>/<threadId> links matched against threadShellsAtom + projectsAtom.
  THREAD_LINK_GLOBAL_RE.lastIndex = 0;
  let match;
  while ((match = THREAD_LINK_GLOBAL_RE.exec(text)) !== null) {
    let envId;
    let threadId;
    try {
      envId = decodeURIComponent(match[1]);
      threadId = decodeURIComponent(match[2].replace(/[.,;:!?'"`>]+$/, ""));
    } catch {
      continue;
    }
    const thread =
      threadLookup?.byKey?.get(`${envId}:${threadId}`) ??
      threadLookup?.byId?.get(threadId) ??
      null;
    const project = thread?.projectId
      ? projectLookup?.byId?.get(String(thread.projectId)) ?? null
      : null;
    if (project) {
      const pKey = projectKeyForProject(project);
      return normaliseTimelineMarker({
        sourceId: pKey || project.id || threadId,
        label: project.title || pKey || thread?.title || threadId,
        state: "seen",
        summary: compactText(text, 240),
        timestamp: formatRowTimestamp(row.createdAt),
        projectId: project.id ? String(project.id) : null,
        projectKey: pKey,
      });
    }
    if (thread) {
      return normaliseTimelineMarker({
        sourceId: `${envId}:${threadId}`,
        label: thread.title || threadId,
        state: "seen",
        summary: compactText(text, 240),
        timestamp: formatRowTimestamp(row.createdAt),
      });
    }
  }

  // 3b: org/repo slug matched against projectsAtom.
  ORG_REPO_SLUG_RE.lastIndex = 0;
  while ((match = ORG_REPO_SLUG_RE.exec(text)) !== null) {
    const slug = match[1];
    const project = projectLookup?.byRepoLower?.get(slug.toLowerCase()) ?? null;
    if (project) {
      const pKey = projectKeyForProject(project) || slug;
      return normaliseTimelineMarker({
        sourceId: pKey,
        label: project.title || pKey,
        state: "seen",
        summary: compactText(text, 240),
        timestamp: formatRowTimestamp(row.createdAt),
        projectId: project.id ? String(project.id) : null,
        projectKey: pKey,
      });
    }
  }

  return null;
}

function inferMarkerFromHtmlRenderMetadata(row, projectLookup) {
  const hr = row?.htmlRender;
  if (!hr || typeof hr !== "object") return null;
  const title = compactText(hr.title ?? "", 120);
  if (!title) return null;

  // Match explicit project title or org/repo slug in generic htmlRender.title.
  const matchedProject = projectLookup?.find({ label: title, projectKey: title }) ?? null;
  if (matchedProject) {
    const pKey = projectKeyForProject(matchedProject);
    return normaliseTimelineMarker({
      sourceId: pKey || matchedProject.id,
      label: matchedProject.title || pKey,
      state: "seen",
      summary: title,
      timestamp: formatRowTimestamp(row.createdAt),
      projectId: matchedProject.id ? String(matchedProject.id) : null,
      projectKey: pKey,
    });
  }

  // Fallback to org/repo slug inside the title if present.
  ORG_REPO_SLUG_RE.lastIndex = 0;
  const slugMatch = ORG_REPO_SLUG_RE.exec(title);
  if (slugMatch) {
    const slug = slugMatch[1];
    const bySlug = projectLookup?.byRepoLower?.get(slug.toLowerCase()) ?? null;
    const pKey = bySlug ? projectKeyForProject(bySlug) : slug;
    return normaliseTimelineMarker({
      sourceId: pKey || slug,
      label: bySlug?.title || slug,
      state: "seen",
      summary: title,
      timestamp: formatRowTimestamp(row.createdAt),
      projectId: bySlug?.id ? String(bySlug.id) : null,
      projectKey: pKey || slug,
    });
  }

  return null;
}

export function inferLegacyMarker(row, activeThreadEnvironmentId, threadKey, threadLookup, projectLookup) {
  let marker = null;

  // Priority 2: Generic htmlRender.title / metadata fallback.
  if (!marker && row.kind === "html-render") {
    marker = inferMarkerFromHtmlRenderMetadata(row, projectLookup);
  }

  // Priority 2.5: Live T3 cross-thread sender metadata (`linkedSender` / `senderThreadId`).
  // In live ReadOnlyThreadTimeline, cross-thread agent deliveries store sender identity
  // on `row.message.linkedSender` and/or `row.message.senderThreadId` rather than in text.
  if (!marker && row.kind === "message") {
    marker = inferMarkerFromLinkedSender(
      row,
      activeThreadEnvironmentId,
      threadKey,
      threadLookup,
      projectLookup,
    );
  }

  // Priority 3: Cross-thread agent headers, thread-links, and org/repo slug inference.
  // Cross-thread messages sent by project orchestrators arrive as role="user" with
  // `[T3 Code: the agent in T3 thread "<id>" sent this message, not the user.]`.
  if (!marker) {
    const isAssistantOrSent =
      row.kind === "sent-message" ||
      (row.kind === "message" && row.message?.role === "assistant");
    const isUser = row.kind === "message" && row.message?.role === "user";
    if (isAssistantOrSent) {
      marker = inferMarkerFromText(extractRowText(row), row, threadLookup, projectLookup);
    } else if (isUser) {
      const userText = extractRowText(row);
      if (
        AGENT_THREAD_SENDER_RE.test(userText) ||
        Boolean(row.message?.linkedSender || row.message?.senderThreadId)
      ) {
        marker = inferMarkerFromText(userText, row, threadLookup, projectLookup);
      }
    }
  }
  return marker;
}
