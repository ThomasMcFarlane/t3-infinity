import { DEFAULT_MOMENTO_BASE_URL } from "./momento-bridge.mjs";
import { parseThreadTarget, getHostOpenThreadHandler } from "./t3-composer-bridge.mjs";
import { getInboxCatalogue, resolveProjectIconUrl } from "./t3-transcript-rail.mjs";
import { isSafeIconUrl } from "./transcript-rail-core.mjs";
import { renderMomentoIcon, renderT3Icon } from "./question-link-icons.mjs";
import { normaliseKeyPart as clean } from "./transcript-card-common.mjs";

function configuredMomentoOrigin(value) {
  try {
    const parsed = new URL(value ?? DEFAULT_MOMENTO_BASE_URL);
    if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function validQuestionId(id) {
  return id && id !== "." && id !== ".." && id.isWellFormed() && !id.includes("/");
}

function questionHref(fields, { allowId, displayedQuestionId }) {
  const url = fields.question_url ?? fields.questionUrl ?? fields.momento_url ?? fields.momentoUrl ?? fields.url;
  const configuredOrigin = configuredMomentoOrigin(fields.momentoOrigin);
  if (!configuredOrigin) return null;
  const displayedId = clean(displayedQuestionId);
  // Open cards display their required id. An exact live record also carries
  // that id, while answers use the question fields selected by the renderer.
  const cardId = clean(fields.id);
  const id = fields.schema === "t3.card.v1" || (displayedId && displayedId === cardId)
    ? cardId : clean(fields.question_id ?? fields.questionId ?? fields.id);
  // Legacy answer text may contribute the visible ID, but cannot authorise a link.
  if (displayedId && id && displayedId !== id) return null;
  if (url != null) {
    try {
      const parsed = new URL(clean(url));
      const pathParts = parsed.pathname.split("/");
      const path = pathParts.length === 3 && pathParts[1] === "questions" && pathParts[2]
        ? pathParts[2] : null;
      if (parsed.origin !== configuredOrigin || !["https:", "http:"].includes(parsed.protocol)
        || parsed.username || parsed.password || !path || path.includes("/") || parsed.search || parsed.hash) return null;
      let questionId;
      try {
        questionId = decodeURIComponent(path);
      } catch {
        return null;
      }
      if (!validQuestionId(questionId)) return null;
      const expectedId = displayedId ?? id;
      if (!expectedId || questionId === expectedId) return parsed.href;
      // A valid same-origin URL may refer to an older question. Use the
      // structured ID below, subject to the same checks as an ID-only card.
    } catch {
      return null;
    }
  }
  return allowId && validQuestionId(id)
    ? `${configuredOrigin}/questions/${encodeURIComponent(id)}` : null;
}

// Use T3's parser for both stored links and ID pairs. A bare ID can only
// select a shell when the thread lookup has a unique environment for it.
function threadTarget({ href, threadKey, threadId, environmentId }, lookup) {
  const explicit = parseThreadTarget({ href, threadKey });
  if (explicit.ok) return explicit;
  // Structured Momento records often carry a bare thread_key alongside an
  // explicit environment. Parse the key as a bare ID, then pair it with that
  // environment before consulting the catalogue. This keeps a same-ID shell
  // in another environment from being selected by accident.
  const bareKey = parseThreadTarget({ threadKey }, { allowBareThreadId: true });
  const resolvedEnvironmentId = environmentId ?? lookup?.byId?.get(threadId)?.environmentId;
  if (bareKey.ok && bareKey.threadId && !bareKey.environmentId && resolvedEnvironmentId) {
    return parseThreadTarget({ threadId: bareKey.threadId, environmentId: resolvedEnvironmentId });
  }
  const resolvedThreadId = threadId ?? (bareKey.ok ? bareKey.threadId : null);
  return parseThreadTarget({
    threadId: resolvedThreadId,
    environmentId: environmentId ?? lookup?.byId?.get(resolvedThreadId)?.environmentId,
  });
}

function threadShellFor(target, lookup) {
  if (!target?.ok || !lookup) return null;
  const shell = lookup.byKey?.get(target.chatKey) ?? lookup.byId?.get(target.threadId);
  // A unique bare ID can still belong to another environment.
  if (shell?.environmentId && shell.environmentId !== target.environmentId) return null;
  return shell ?? null;
}

function parentTargetsFromShell(shell, childEnvironmentId, immediateParent) {
  const out = [];
  const add = (value, environmentId = childEnvironmentId) => {
    if (typeof value === "string" && value.trim()) {
      const trimmed = value.trim();
      const bareThread = !trimmed.includes(":")
        || (["mcp:", "thread:", "draft:"].some(prefix => trimmed.toLowerCase().startsWith(prefix))
          && !trimmed.startsWith("t3-thread:"));
      out.push(bareThread ? { threadId: trimmed, environmentId } : { threadKey: trimmed, environmentId });
    }
  };
  // An intermediate parent may not be in the catalogue. Use the declared
  // root before attempting to walk the chain of direct parents.
  const lineages = [shell?.lineage, shell?.source?.lineage,
    shell?.metadata?.lineage, shell?.source?.metadata?.lineage];
  for (const value of [...lineages, shell, shell?.source]) {
    const rootId = value?.rootThreadId ?? value?.root_thread_id;
    const parentId = value?.parentThreadId ?? value?.parent_thread_id;
    const parentEnvironmentId = value?.parentEnvironmentId ?? value?.parent_environment_id
      ?? immediateParent?.environmentId;
    add(rootId, value?.rootEnvironmentId ?? value?.root_environment_id
      // When the declared root is the named parent, the parent's explicit
      // environment is authoritative. Do not resolve that ID in the child
      // environment first.
      ?? (rootId && immediateParent?.threadId === rootId ? parentEnvironmentId : null)
      ?? (rootId === parentId ? parentEnvironmentId : null) ?? childEnvironmentId);
  }
  // A card can name a direct parent even if the child shell is unavailable.
  // Follow that parent only when the child has no usable root.
  if (immediateParent?.ok) out.push(immediateParent);
  const addObject = (value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    add(value.threadKey ?? value.thread_key ?? value.chatKey ?? value.chat_key
      ?? value.threadLink ?? value.thread_link, value.environmentId ?? value.parentEnvironmentId ?? childEnvironmentId);
    add(value.threadId ?? value.thread_id ?? value.parentThreadId ?? value.parent_thread_id
      ?? value.id, value.environmentId ?? value.parentEnvironmentId ?? childEnvironmentId);
  };
  for (const value of [
    shell?.delegatedFrom, shell?.source?.delegatedFrom,
    shell?.metadata?.delegatedFrom, shell?.source?.metadata?.delegatedFrom,
    shell?.lineage?.delegatedFrom, shell?.source?.lineage?.delegatedFrom,
    shell?.delegatedBy, shell?.source?.delegatedBy,
  ]) {
    if (typeof value === "string") add(value);
    else addObject(value);
  }
  for (const value of [shell?.parentThreadId, shell?.parent_thread_id,
    shell?.source?.parentThreadId, shell?.source?.parent_thread_id]) add(value);
  for (const lineage of lineages) {
    if (Array.isArray(lineage)) {
      for (const value of lineage) {
        if (typeof value === "string") add(value);
        else addObject(value);
      }
    } else if (lineage && typeof lineage === "object") {
      addObject(lineage);
      for (const value of Array.isArray(lineage.ancestors) ? lineage.ancestors : []) {
        if (typeof value === "string") add(value);
        else addObject(value);
      }
    }
  }
  return out;
}

function resolveOrchestrator(originThread, immediateParent, lookup) {
  let current = originThread.ok ? originThread : immediateParent;
  const seen = new Set();
  while (current.ok) {
    seen.add(current.chatKey);
    const shell = threadShellFor(current, lookup);
    const parent = current === originThread ? immediateParent : null;
    const candidate = parentTargetsFromShell(shell, current.environmentId, parent).map((value) =>
      threadTarget(value, lookup)).find((target) => target.ok && !seen.has(target.chatKey));
    if (!candidate) break;
    current = candidate;
  }
  return current;
}

function safeQuestionIconUrl(value) {
  const url = clean(value);
  if (!url) return null;
  if (url.toLowerCase().startsWith("blob:")) {
    try {
      const source = new URL(url.slice(5));
      if (!["https:", "http:"].includes(source.protocol) || source.username || source.password) return null;
    } catch {
      return null;
    }
  }
  return isSafeIconUrl(url) ? url : null;
}

export function normaliseQuestionBlockMetadata(source, catalogue = getInboxCatalogue(), {
  allowQuestionId = true, displayedQuestionId = null,
} = {}) {
  const envelope = source?.envelope ?? source;
  if (!envelope) return null;
  const fields = envelope.fields && typeof envelope.fields === "object"
    ? { ...envelope, ...envelope.fields }
    : envelope;
  const hostContext = fields.host_context && typeof fields.host_context === "object"
    ? fields.host_context : null;
  const origin = envelope.source ?? hostContext;
  const project = fields.project;
  const projectKey = clean(fields.project_key ?? fields.projectKey ?? project?.key ?? project?.slug ?? project);
  const projectId = clean(fields.project_id ?? fields.projectId ?? project?.id ?? origin?.projectId);
  const environmentId = clean(fields.environment_id ?? fields.environmentId ?? project?.environmentId
    ?? hostContext?.environment_id ?? hostContext?.environmentId
    ?? origin?.environment_id ?? origin?.environmentId);
  const name = clean(project?.name ?? project?.title ?? project?.displayName ?? fields.project_name ?? fields.projectName);
  const query = {
    environmentId, projectId, projectKey, label: name,
    iconUrl: clean(project?.iconUrl ?? project?.icon_url ?? fields.project_icon_url ?? fields.projectIconUrl),
  };
  const known = catalogue.projectLookup?.find(query);
  const projectName = name ?? clean(known?.title ?? known?.name) ?? projectKey ?? projectId;
  const projectIconUrl = safeQuestionIconUrl(resolveProjectIconUrl({ ...catalogue, source: query }));

  const childId = fields.subthread_id ?? fields.subthreadId;
  const originThread = threadTarget({
    href: fields.subthread_url ?? fields.subthreadUrl ?? (childId ? null :
      fields.thread_url ?? fields.threadUrl ?? fields.thread_link ?? fields.threadLink ?? origin?.thread_link),
    threadKey: fields.subthread_key ?? (childId ? null :
      fields.thread_key ?? fields.threadKey ?? fields.chat_key ?? origin?.chat_key),
    threadId: childId ?? fields.thread_id ?? fields.threadId ?? origin?.threadId ?? origin?.thread_id,
    environmentId: fields.subthread_environment_id ?? fields.subthreadEnvironmentId
      ?? fields.thread_environment_id ?? fields.threadEnvironmentId ?? environmentId,
  }, catalogue.threadLookup);
  const explicitOrchestrator = threadTarget({
    href: fields.orchestrator_thread_url ?? fields.orchestratorThreadUrl ?? fields.orchestrator_thread_link,
    threadKey: fields.orchestrator_thread_key,
    threadId: fields.orchestrator_thread_id ?? fields.orchestratorThreadId,
    environmentId: fields.orchestrator_environment_id ?? fields.orchestratorEnvironmentId
      ?? environmentId ?? originThread.environmentId,
  }, catalogue.threadLookup);
  const immediateParent = threadTarget({
    href: fields.parent_thread_url ?? fields.parentThreadUrl ?? fields.parent_thread_link,
    threadKey: fields.parent_thread_key,
    threadId: fields.parent_thread_id ?? fields.parentThreadId,
    environmentId: fields.parent_environment_id ?? fields.parentEnvironmentId ?? environmentId ?? originThread.environmentId,
  }, catalogue.threadLookup);
  const links = [];
  function addThread(label, { ok, environmentId, threadId }) {
    if (!ok || !environmentId?.isWellFormed() || !threadId?.isWellFormed()) return;
    const href = `t3-thread://v2/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
    links.push({ kind: "thread", label, href, target: { environmentId, threadId } });
  }
  const orchestrator = explicitOrchestrator.ok ? explicitOrchestrator
    : resolveOrchestrator(originThread, immediateParent, catalogue.threadLookup);
  addThread("Orchestrator", orchestrator);
  if (orchestrator.ok && originThread.ok && originThread.chatKey !== orchestrator.chatKey) {
    addThread("Subthread", originThread);
  }
  const questionUrl = questionHref({ ...fields, momentoOrigin: catalogue?.momentoOrigin }, {
    allowId: allowQuestionId, displayedQuestionId,
  });
  if (questionUrl) links.push({ kind: "momento", label: "Momento question", href: questionUrl });
  return { projectName, projectIconUrl, links, questionUrl };
}

function handleLinkClick(event, link) {
  event.stopPropagation();
  if (link.kind === "thread") {
    event.preventDefault();
    getHostOpenThreadHandler()?.(link.target);
  }
}

// Both renderers use the same link text, SVGs and click behaviour.
export function questionBlockLinksJsx({ jsx: el, jsxs = el }, metadata) {
  if (!metadata) return null;
  const { projectName, projectIconUrl, links } = metadata;
  const children = [];
  if (projectName) {
    children.push(jsxs("span", {
      className: "t3-question-block-project", title: projectName,
      children: [
        el("span", {
          className: "t3-question-block-project-fallback", "aria-hidden": "true",
          children: Array.from(projectName)[0].toUpperCase(),
        }),
        projectIconUrl && el("img", {
          className: "t3-question-block-project-icon", alt: "", src: projectIconUrl,
          onError: event => { event.currentTarget.hidden = true; },
        }, projectIconUrl),
        el("span", { className: "t3-question-block-project-name", children: projectName }),
      ],
    }, "project"));
  }
  for (const link of links) {
    const external = link.kind === "momento";
    children.push(jsxs("a", {
      className: `t3-question-block-link t3-question-block-link--${link.kind}`,
      href: link.href, title: link.label,
      ...(external ? { target: "_blank", rel: "noopener noreferrer" } : {}),
      onClick: event => handleLinkClick(event, link),
      children: [external ? renderMomentoIcon(el) : renderT3Icon(el), el("span", { children: link.label })],
    }, link.href));
  }
  return children.length ? el("span", { className: "t3-question-block-links", children }, "links") : null;
}

// The transcript observer mounts plain DOM nodes outside React. Only this
// module's fixed tag and attribute names reach the adapter.
export function buildQuestionBlockLinks(doc, metadata) {
  function create(tag, { children, className, onClick, onError, ...attrs }) {
    const svg = !["span", "img", "a"].includes(tag);
    const node = svg ? doc.createElementNS("http://www.w3.org/2000/svg", tag) : doc.createElement(tag);
    if (className && !svg) node.className = className;
    if (className && svg) node.setAttribute("class", className);
    if (onClick) node.addEventListener("click", onClick);
    if (onError) node.addEventListener("error", onError);
    for (const [name, value] of Object.entries(attrs)) {
      const attributeName = name.startsWith("stroke") && name.length > 6
        ? `stroke-${name.slice(6).toLowerCase()}` : name;
      node.setAttribute(attributeName, value);
    }
    if (typeof children === "string") node.textContent = children;
    else for (const child of [children].flat()) if (child) node.appendChild(child);
    return node;
  }
  return questionBlockLinksJsx({ jsx: create }, metadata);
}
