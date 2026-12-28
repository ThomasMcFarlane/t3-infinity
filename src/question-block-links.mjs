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

// Scoped links and keys carry their own environment. Only bare IDs need a fallback.
function threadTarget({ href, threadKey, threadId, environmentId }, environmentForId) {
  const parsed = parseThreadTarget({ href, threadKey }, { allowBareThreadId: true });
  if (parsed.ok && parsed.environmentId) return parsed;
  const resolvedThreadId = parsed.ok ? parsed.threadId : clean(threadId);
  if (!resolvedThreadId) return { ok: false };
  return parseThreadTarget({
    threadId: resolvedThreadId,
    environmentId: environmentId ?? environmentForId?.(resolvedThreadId),
  });
}

function originReference(record, hostEnvironmentId) {
  if (!record) return null;
  const environmentId = clean(record.thread_environment_id ?? record.threadEnvironmentId
    ?? record.environment_id ?? record.environmentId) ?? hostEnvironmentId ?? clean(record.project?.environmentId);
  const child = {
    href: record.subthread_url ?? record.subthreadUrl,
    threadKey: record.subthread_key,
    threadId: record.subthread_id ?? record.subthreadId,
    environmentId: record.subthread_environment_id ?? record.subthreadEnvironmentId ?? environmentId,
  };
  if (child.href || child.threadKey || child.threadId) return child;
  const href = record.thread_url ?? record.threadUrl ?? record.thread_link ?? record.threadLink;
  const threadKey = record.thread_key ?? record.threadKey ?? record.chat_key ?? record.chatKey;
  const threadId = record.thread_id ?? record.threadId;
  return href || threadKey || threadId ? { href, threadKey, threadId, environmentId } : null;
}

// A question's host can differ from the Inbox that received its answer.
// If host_context supplies just the environment, pair it with this record's
// bare key. A host with its own thread stays a separate route.
function originThreadFor(records, lookup) {
  let fallback = { ok: false };
  const uniqueEnvironment = id => lookup?.byId?.get(id)?.environmentId;
  for (const record of records) {
    if (!record) continue;
    const host = record.host_context;
    const hostReference = originReference(host);
    const hostEnvironmentId = hostReference ? null : clean(host?.environment_id ?? host?.environmentId);
    for (const candidate of [originReference(record, hostEnvironmentId), hostReference]) {
      if (!candidate) continue;
      const target = threadTarget(candidate);
      if (target.ok) return target;
      if (!fallback.ok && !candidate.environmentId) fallback = threadTarget(candidate, uniqueEnvironment);
    }
  }
  return fallback;
}

function threadShellFor(target, lookup) {
  if (!target?.ok || !lookup) return null;
  const shell = lookup.byKey?.get(target.chatKey) ?? lookup.byId?.get(target.threadId);
  // A unique bare ID can still belong to another environment.
  if (shell?.environmentId && shell.environmentId !== target.environmentId) return null;
  return shell ?? null;
}

function parentTargetsFromShell(shell, childEnvironmentId, immediateParent) {
  const lineages = [shell?.lineage, shell?.source?.lineage,
    shell?.metadata?.lineage, shell?.source?.metadata?.lineage];
  const parentEnvironment = value => immediateParent?.environmentId
    ?? value?.parentEnvironmentId ?? value?.parent_environment_id ?? childEnvironmentId;
  const parents = immediateParent?.ok ? [immediateParent] : [];
  const add = (threadKey, environmentId) => {
    if (!clean(threadKey)) return;
    const target = threadTarget({ threadKey, environmentId });
    if (target.ok) parents.push(target);
  };
  const addParent = (value, defaultEnvironmentId = childEnvironmentId) => {
    if (typeof value === "string") return add(value, defaultEnvironmentId);
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const environmentId = value.environmentId ?? value.environment_id
      ?? value.parentEnvironmentId ?? value.parent_environment_id ?? defaultEnvironmentId;
    add(value.threadKey ?? value.thread_key ?? value.chatKey ?? value.chat_key
      ?? value.threadLink ?? value.thread_link, environmentId);
    add(value.threadId ?? value.thread_id ?? value.parentThreadId ?? value.parent_thread_id
      ?? value.id, environmentId);
  };

  // Scope bare delegation IDs just like parentThreadId. Explicitly scoped
  // keys and objects keep their own environment.
  for (const owner of [shell, shell?.source, shell?.metadata, shell?.source?.metadata, ...lineages]) {
    addParent(owner?.delegatedFrom, parentEnvironment(owner));
  }
  for (const owner of [shell, shell?.source]) {
    addParent(owner?.delegatedBy, parentEnvironment(owner));
  }
  for (const owner of [shell, shell?.source]) {
    add(owner?.parentThreadId ?? owner?.parent_thread_id, parentEnvironment(owner));
  }
  for (const lineage of lineages) {
    if (typeof lineage === "object") addParent(lineage, parentEnvironment(lineage));
  }

  // Prefer a declared root even if an intermediate shell is missing. When
  // the root names a direct parent, reuse that parent's resolved environment.
  const roots = [];
  for (const value of [...lineages, shell, shell?.source]) {
    const rootId = clean(value?.rootThreadId ?? value?.root_thread_id);
    if (!rootId) continue;
    const environmentId = value.rootEnvironmentId ?? value.root_environment_id
      ?? parents.find(parent => parent.threadId === rootId)?.environmentId ?? childEnvironmentId;
    const root = threadTarget({ threadKey: rootId, environmentId });
    if (root.ok) roots.push(root);
  }
  for (const lineage of lineages) {
    const ancestors = Array.isArray(lineage) ? lineage : lineage?.ancestors;
    if (Array.isArray(ancestors)) {
      for (const ancestor of ancestors) addParent(ancestor);
    }
  }
  return [...roots, ...parents];
}

// Follow the same lineage for a named ancestor and for the outermost orchestrator.
function resolveAncestor(originThread, immediateParent, lookup, threadId = null) {
  let current = originThread.ok ? originThread : immediateParent;
  const seen = new Set();
  while (current.ok) {
    seen.add(current.chatKey);
    const shell = threadShellFor(current, lookup);
    const parent = current === originThread ? immediateParent : null;
    const targets = parentTargetsFromShell(shell, current.environmentId, parent);
    if (threadId) {
      const match = targets.find(target => target.threadId === threadId);
      if (match) return match;
    }
    const candidate = targets.find(target => !seen.has(target.chatKey));
    if (!candidate) break;
    current = candidate;
  }
  return threadId ? null : current;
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
  allowQuestionId = true, displayedQuestionId = null, liveQuestion = null,
} = {}) {
  const envelope = source?.envelope ?? source;
  if (!envelope) return null;
  const answerFields = envelope.fields && typeof envelope.fields === "object" ? envelope.fields : null;
  const fields = { ...liveQuestion, ...envelope, ...answerFields };
  const hostContext = fields.host_context && typeof fields.host_context === "object"
    ? fields.host_context : null;
  const origin = envelope.source ?? hostContext;
  const project = fields.project;
  const projectKey = clean(fields.project_key ?? fields.projectKey ?? project?.key ?? project?.slug ?? project);
  const projectId = clean(fields.project_id ?? fields.projectId ?? project?.id ?? origin?.projectId);
  const cardEnvironmentId = clean(fields.environment_id ?? fields.environmentId ?? project?.environmentId
    ?? hostContext?.environment_id ?? hostContext?.environmentId);
  const sourceEnvironmentId = clean(origin?.environment_id ?? origin?.environmentId);
  const name = clean(project?.name ?? project?.title ?? project?.displayName ?? fields.project_name ?? fields.projectName);
  const query = {
    environmentId: cardEnvironmentId ?? sourceEnvironmentId, projectId, projectKey, label: name,
    iconUrl: clean(project?.iconUrl ?? project?.icon_url ?? fields.project_icon_url ?? fields.projectIconUrl),
  };
  const known = catalogue.projectLookup?.find(query);
  const projectName = name ?? clean(known?.title ?? known?.name) ?? projectKey ?? projectId;
  const projectIconUrl = safeQuestionIconUrl(resolveProjectIconUrl({ ...catalogue, source: query }));

  const { threadLookup } = catalogue;
  const originThread = originThreadFor([answerFields, envelope, liveQuestion, envelope.source], threadLookup);
  // The receiving Inbox is only a fallback. A bare ancestor can name a
  // different environment in the question's own lineage.
  function ancestorEnvironment(threadId, parent) {
    if (!originThread.ok) return sourceEnvironmentId ?? threadLookup?.byId?.get(threadId)?.environmentId;
    const ancestor = resolveAncestor(originThread, parent, threadLookup, threadId);
    return ancestor?.environmentId ?? originThread.environmentId;
  }
  const parentEnvironmentId = clean(fields.parent_environment_id ?? fields.parentEnvironmentId);
  const parentTarget = threadTarget({
    href: fields.parent_thread_url ?? fields.parentThreadUrl ?? fields.parent_thread_link,
    threadKey: fields.parent_thread_key,
    threadId: fields.parent_thread_id ?? fields.parentThreadId,
    environmentId: parentEnvironmentId ?? cardEnvironmentId,
  }, ancestorEnvironment);
  // Keep an explicit parent environment for the first lineage step even
  // when only the catalogue knows the ID. Never infer this hint from the child.
  const immediateParent = parentTarget.ok ? parentTarget : { ok: false, environmentId: parentEnvironmentId };
  const explicitOrchestrator = threadTarget({
    href: fields.orchestrator_thread_url ?? fields.orchestratorThreadUrl ?? fields.orchestrator_thread_link,
    threadKey: fields.orchestrator_thread_key,
    threadId: fields.orchestrator_thread_id ?? fields.orchestratorThreadId,
    environmentId: fields.orchestrator_environment_id ?? fields.orchestratorEnvironmentId ?? cardEnvironmentId,
  }, id => ancestorEnvironment(id, immediateParent));
  const links = [];
  function addThread(label, { ok, environmentId, threadId }) {
    if (!ok || !environmentId?.isWellFormed() || !threadId?.isWellFormed()) return;
    const href = `t3-thread://v2/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
    links.push({ kind: "thread", label, href, target: { environmentId, threadId } });
  }
  const orchestrator = explicitOrchestrator.ok ? explicitOrchestrator
    : resolveAncestor(originThread, immediateParent, threadLookup);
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
