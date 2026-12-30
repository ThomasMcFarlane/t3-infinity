"""Patch Thread Details panel to render live Watched Tasks below Thread Info (mo-aenf56)."""

import re

CHAT_IMPORTS = (
    'import {createWatchedTasksComponent} from "./watched-tasks.mjs";\n'
)

RUNTIME_DEF_ANCHOR = (
    "const TrialRuntimeDetailsSection=createRuntimeDetailsComponent(Z,$.jsx,$.jsxs,null);\n"
)
PORTAL_EXPR_RE = re.compile(r"\b([A-Za-z_$][A-Za-z0-9_$]*)\.createPortal\b")

RUNTIME_RENDER_ANCHOR = (
    "!n.draftId&&n.threadId?(0,$.jsx)(TrialRuntimeDetailsSection,{threadId:n.threadId,environmentId:n.environmentId}):null"
)
RUNTIME_RENDER_REPLACEMENT = (
    RUNTIME_RENDER_ANCHOR
    + ",!n.draftId&&n.threadId?(0,$.jsx)(TrialWatchedTasksSection,{threadId:n.threadId,environmentId:n.environmentId}):null"
)


def transform_watched_tasks(code: str) -> str:
    """Inject TrialWatchedTasksSection directly below Thread Info / Runtime card in ChatView."""
    if code.count(RUNTIME_DEF_ANCHOR) != 1:
        raise ValueError(
            f"Expected one TrialRuntimeDetailsSection definition in ChatView bundle, found {code.count(RUNTIME_DEF_ANCHOR)}"
        )
    if code.count(RUNTIME_RENDER_ANCHOR) != 2:
        raise ValueError(
            f"Expected two TrialRuntimeDetailsSection renders (inline + popover) in ChatView bundle, found {code.count(RUNTIME_RENDER_ANCHOR)}"
        )
    portal_match = PORTAL_EXPR_RE.search(code)
    opts_expr = f"{{createPortal:{portal_match.group(1)}.createPortal}}" if portal_match else "null"
    runtime_def_replacement = (
        RUNTIME_DEF_ANCHOR
        + f"const TrialWatchedTasksSection=createWatchedTasksComponent(Z,$.jsx,$.jsxs,{opts_expr});\n"
    )
    code = code.replace(RUNTIME_DEF_ANCHOR, runtime_def_replacement, 1)
    code = code.replace(RUNTIME_RENDER_ANCHOR, RUNTIME_RENDER_REPLACEMENT)
    return code


def patch_watched_tasks(patch, add_module):
    add_module("watched-tasks.mjs", "watched-tasks.mjs")
    add_module("watched-tasks.css", "watched-tasks.css")
    patch(
        "ChatView",
        [transform_watched_tasks],
        prefix=CHAT_IMPORTS,
    )
