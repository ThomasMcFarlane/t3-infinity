import { parseT3ThreadHref, getHostOpenThreadHandler } from "./t3-composer-bridge.mjs";
import { resolveProjectIconUrl } from "./t3-transcript-rail.mjs";
import { isSafeIconUrl } from "./transcript-rail-core.mjs";

const SAFE_WEB_SCHEMES = new Set(["http:", "https:"]);

function clean(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function own(source, key) {
  return source && typeof source === "object" ? source[key] : undefined;
}

function firstString(...values) {
  for (const value of values) {
    const result = clean(value);
    if (result) return result;
  }
  return null;
}

function safeWebUrl(value) {
  const candidate = clean(value);
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    return SAFE_WEB_SCHEMES.has(url.protocol) && url.hostname ? candidate : null;
  } catch {
    return null;
  }
}

function safeThreadHref(value) {
  const candidate = clean(value);
  if (!candidate) return null;
  return parseT3ThreadHref(candidate).ok ? candidate : null;
}

function threadHref(id, environmentId) {
  const threadId = clean(id);
  const environment = clean(environmentId);
  if (!threadId || !environment || /[/\\\u0000-\u001f\u007f]/.test(threadId)
    || /[/\\\u0000-\u001f\u007f:]/.test(environment)) return null;
  return `t3-thread://v2/${encodeURIComponent(environment)}/${encodeURIComponent(threadId)}`;
}

function projectFromMetadata(source) {
  const value = own(source, "project");
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  return null;
}

export function normaliseQuestionBlockMetadata(source, {
  projectLookup = null,
  faviconCache = null,
  resolvedFavicons = null,
} = {}) {
  const rawEnvelope = source?.envelope && typeof source.envelope === "object" ? source.envelope : source;
  if (!rawEnvelope || typeof rawEnvelope !== "object") return null;
  const envelope = {
    ...rawEnvelope,
    ...(rawEnvelope.fields && typeof rawEnvelope.fields === "object" ? rawEnvelope.fields : {}),
    ...(rawEnvelope.source && typeof rawEnvelope.source === "object" ? rawEnvelope.source : {}),
  };
  const project = projectFromMetadata(envelope);
  const environmentId = firstString(
    envelope.environmentId,
    envelope.environment_id,
    project?.environmentId,
  );
  const projectId = firstString(envelope.project_id, envelope.projectId, project?.id);
  const projectKey = firstString(
    envelope.project_key,
    envelope.projectKey,
    project?.key,
    project?.slug,
    project?.repositoryIdentity?.nameWithOwner,
  );
  const projectName = firstString(
    project?.name,
    project?.title,
    project?.displayName,
    envelope.project_name,
    envelope.projectName,
    projectKey,
  );
  const iconSource = {
    environmentId,
    projectId,
    projectKey,
    sourceId: projectId ?? projectKey,
    label: projectName,
    iconUrl: firstString(project?.iconUrl, project?.icon_url, envelope.project_icon_url, envelope.projectIconUrl),
  };
  let projectIconUrl = null;
  try {
    const effectiveLookup = projectLookup ?? (project ? { findAll: () => [project] } : null);
    projectIconUrl = resolveProjectIconUrl({
      source: iconSource,
      projectLookup: effectiveLookup,
      faviconCache,
      resolvedFavicons,
    });
  } catch {
    projectIconUrl = null;
  }
  if (!projectIconUrl && isSafeIconUrl(iconSource.iconUrl)) projectIconUrl = iconSource.iconUrl;

  const orchestratorEnvironmentId = firstString(
    envelope.orchestrator_environment_id,
    envelope.orchestratorEnvironmentId,
    envelope.parent_environment_id,
    envelope.parentEnvironmentId,
    environmentId,
  );
  const subthreadEnvironmentId = firstString(
    envelope.subthread_environment_id,
    envelope.subthreadEnvironmentId,
    envelope.thread_environment_id,
    envelope.threadEnvironmentId,
    environmentId,
  );
  const orchestratorId = firstString(envelope.orchestrator_thread_id, envelope.orchestratorThreadId,
    envelope.parent_thread_id, envelope.parentThreadId);
  const subthreadId = firstString(envelope.subthread_id, envelope.subthreadId, envelope.thread_id, envelope.threadId);
  const orchestratorHref = safeThreadHref(firstString(
    envelope.orchestrator_thread_url,
    envelope.orchestratorThreadUrl,
    envelope.parent_thread_url,
    envelope.parentThreadUrl,
  )) ?? threadHref(orchestratorId, orchestratorEnvironmentId);
  const subthreadHref = safeThreadHref(firstString(
    envelope.subthread_url,
    envelope.subthreadUrl,
    envelope.thread_url,
    envelope.threadUrl,
  )) ?? threadHref(subthreadId, subthreadEnvironmentId);
  const links = [];
  const seenThreads = new Set();
  const addThread = (label, href, id) => {
    if (!href || seenThreads.has(href)) return;
    seenThreads.add(href);
    links.push({ kind: "thread", label, href, id: clean(id) });
  };
  addThread("Orchestrator", orchestratorHref, orchestratorId);
  if (subthreadHref && subthreadHref !== orchestratorHref) addThread("Subthread", subthreadHref, subthreadId);
  const questionUrl = safeWebUrl(firstString(
    envelope.question_url,
    envelope.questionUrl,
    envelope.momento_url,
    envelope.momentoUrl,
    envelope.url,
  ));
  if (questionUrl) links.push({ kind: "momento", label: "Momento question", href: questionUrl });
  return {
    projectName,
    projectIconUrl,
    projectKey,
    links,
    questionUrl,
  };
}

function createLinkIcon(doc, kind) {
  const svg = doc.createElementNS?.("http://www.w3.org/2000/svg", "svg") ?? doc.createElement("span");
  svg.setAttribute?.("class", `t3-question-block-link-icon t3-question-block-link-icon--${kind}`);
  svg.setAttribute?.("viewBox", "0 0 16 16");
  svg.setAttribute?.("width", "14");
  svg.setAttribute?.("height", "14");
  svg.setAttribute?.("aria-hidden", "true");
  if (svg.tagName?.toLowerCase() === "svg") {
    const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", kind === "momento" ? "M3 3h10v8H8l-3 2v-2H3z" : "M6 4h7v7M10 13H3V6m4-1 6 6");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.4");
    path.setAttribute("stroke-linejoin", "round");
    svg.appendChild(path);
  }
  return svg;
}

function openThreadInApp(event, href) {
  const handler = getHostOpenThreadHandler();
  const parsed = parseT3ThreadHref(href);
  if (!handler || !parsed.ok) return;
  event?.preventDefault?.();
  event?.stopPropagation?.();
  try {
    handler({ environmentId: parsed.environmentId, threadId: parsed.threadId });
  } catch {
    // Keep a failed host router from breaking transcript interaction.
  }
}

export function appendQuestionBlockLinks(doc, parent, metadata, { stopPropagation = true } = {}) {
  if (!doc || !parent || !metadata) return null;
  const wrap = doc.createElement("span");
  wrap.className = "t3-question-block-links";
  if (metadata.projectName || metadata.projectIconUrl) {
    const project = doc.createElement("span");
    project.className = "t3-question-block-project";
    if (metadata.projectIconUrl) {
      const image = doc.createElement("img");
      image.className = "t3-question-block-project-icon";
      image.src = metadata.projectIconUrl;
      image.alt = "";
      image.setAttribute("aria-hidden", "true");
      image.addEventListener?.("error", () => image.remove());
      project.appendChild(image);
    } else {
      const fallback = doc.createElement("span");
      fallback.className = "t3-question-block-project-fallback";
      fallback.setAttribute("aria-hidden", "true");
      fallback.textContent = (metadata.projectName ?? "?").slice(0, 1).toUpperCase();
      project.appendChild(fallback);
    }
    const name = doc.createElement("span");
    name.className = "t3-question-block-project-name";
    name.textContent = metadata.projectName ?? "Project";
    project.appendChild(name);
    wrap.appendChild(project);
  }
  for (const link of metadata.links ?? []) {
    const anchor = doc.createElement("a");
    anchor.className = `t3-question-block-link t3-question-block-link--${link.kind}`;
    anchor.href = link.href;
    anchor.setAttribute("href", link.href);
    anchor.setAttribute("aria-label", link.label);
    anchor.setAttribute("title", link.label);
    if (link.kind === "momento") anchor.setAttribute("target", "_blank");
    if (link.kind === "momento") anchor.setAttribute("rel", "noopener noreferrer");
    anchor.appendChild(createLinkIcon(doc, link.kind));
    const label = doc.createElement("span");
    label.textContent = link.label;
    anchor.appendChild(label);
    anchor.addEventListener?.("click", (event) => {
      if (link.kind === "thread") openThreadInApp(event, link.href);
      else if (stopPropagation) event.stopPropagation?.();
    });
    wrap.appendChild(anchor);
  }
  if (!wrap.children?.length) return null;
  parent.appendChild(wrap);
  return wrap;
}

export function questionBlockLinksJsx(jsx, metadata) {
  if (!jsx || !metadata) return null;
  const el = jsx.jsx;
  const group = jsx.jsxs ?? jsx.jsx;
  const project = metadata.projectName || metadata.projectIconUrl
    ? group("span", {
      className: "t3-question-block-project",
      children: [
        metadata.projectIconUrl
          ? el("img", { className: "t3-question-block-project-icon", src: metadata.projectIconUrl, alt: "" })
          : el("span", { className: "t3-question-block-project-fallback", "aria-hidden": true,
            children: (metadata.projectName ?? "?").slice(0, 1).toUpperCase() }),
        el("span", { className: "t3-question-block-project-name", children: metadata.projectName ?? "Project" }),
      ],
    }) : null;
  const links = (metadata.links ?? []).map((link) => el("a", {
    className: `t3-question-block-link t3-question-block-link--${link.kind}`,
    href: link.href,
    target: link.kind === "momento" ? "_blank" : undefined,
    rel: link.kind === "momento" ? "noopener noreferrer" : undefined,
    "aria-label": link.label,
    title: link.label,
    onClick: link.kind === "thread" ? (event) => openThreadInApp(event, link.href) : undefined,
    children: [el("span", { className: `t3-question-block-link-icon t3-question-block-link-icon--${link.kind}`, "aria-hidden": true,
      children: link.kind === "momento" ? "◌" : "↗" }), el("span", { children: link.label })],
  }));
  if (!project && links.length === 0) return null;
  return group("span", { className: "t3-question-block-links", children: [project, ...links].filter(Boolean) });
}
