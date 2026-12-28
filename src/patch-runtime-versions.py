"""Patch sidebar hover tooltip and Thread Details panel with runtime versions (mo-eqr79r)."""

MAIN_IMPORTS = (
    'import {createRuntimeTooltipComponent} from "./runtime-versions.mjs";\n'
)

CHAT_IMPORTS = (
    'import {createRuntimeDetailsComponent} from "./runtime-versions.mjs";\n'
)

# In main-*.js, lY renders the sidebar per-thread hover tooltip card.
# Anchor directly on the memoized JSX return inside lY where it builds the
# vertical list of metadata rows ([E,D,O,k,A,j,M,N,P,F]).
MAIN_TOOLTIP_CHILDREN_ANCHOR = (
    "(0,Q.jsxs)(w,{title:n.title,footer:T,children:[E,D,O,k,A,j,M,N,P,F]})"
)
MAIN_TOOLTIP_CHILDREN_REPLACEMENT = (
    "(0,Q.jsxs)(w,{title:n.title,footer:T,children:[E,D,O,k,A,j,M,N,P,F,"
    "(0,Q.jsx)(TrialRuntimeTooltipSummary,{threadId:n.id,environmentId:n.environmentId})]})"
)

# In ChatView-*.js, zF renders the Context section and iL renders the
# ordered Thread Details blocks. We render the Runtime section directly
# below the Context block (wrapping both in a fragment inside the same
# `context` slot so it always appears directly below `Context` regardless
# of upstream's saved block order).
CHAT_DETAILS_DEF_ANCHOR = "function zF(e){"
CHAT_DETAILS_DEF_REPLACEMENT = (
    "const TrialRuntimeDetailsSection=createRuntimeDetailsComponent(Z,$.jsx,$.jsxs,_F);\n"
    "function zF(e){"
)

CHAT_DETAILS_CONTEXT_ANCHOR = (
    "context:n.context&&e.usage.contextWindow?(0,$.jsx)(zF,{usage:e.usage.contextWindow}):null,"
)
CHAT_DETAILS_CONTEXT_REPLACEMENT = (
    "context:(0,$.jsxs)($.Fragment,{children:["
    "n.context&&e.usage.contextWindow?(0,$.jsx)(zF,{usage:e.usage.contextWindow}):null,"
    "!e.draftId&&e.threadId?(0,$.jsx)(TrialRuntimeDetailsSection,{threadId:e.threadId,environmentId:e.environmentId}):null"
    "]}),"
)


def transform_main_tooltip(code: str) -> str:
    """Inject runtime version summary into the sidebar thread hover tooltip (lY in 0.1.17, MG in 0.1.19)."""
    if code.count(MAIN_TOOLTIP_CHILDREN_ANCHOR) != 1:
        raise ValueError(
            f"Expected one tooltip children anchor in main bundle, found {code.count(MAIN_TOOLTIP_CHILDREN_ANCHOR)}"
        )
    # Both names exist in 0.1.19. Identify the function that owns the JSX.
    children = code.index(MAIN_TOOLTIP_CHILDREN_ANCHOR)
    start = code.rfind("function ", 0, children)
    if start < 0 or not code.startswith(("function lY(e){", "function MG(e){"), start):
        raise ValueError("Expected the tooltip JSX inside lY or MG")
    end = code.find("function ", children)
    if end == -1:
        end = len(code)
    tooltip = code[start:end]
    # Equal titles can refer to different threads or environments.
    if "t[49]!==n.title?" in tooltip:
        if "t[49]=n.title," not in tooltip:
            raise ValueError("Missing tooltip memo assignment")
        tooltip = tooltip.replace("t[49]!==n.title?", "t[49]!==n?", 1)
        tooltip = tooltip.replace("t[49]=n.title,", "t[49]=n,", 1)
    tooltip = tooltip.replace(MAIN_TOOLTIP_CHILDREN_ANCHOR, MAIN_TOOLTIP_CHILDREN_REPLACEMENT, 1)
    definition = "const TrialRuntimeTooltipSummary=createRuntimeTooltipComponent(Z,Q.jsx);\n"
    return code[:start] + definition + tooltip + code[end:]


def transform_chat_details(code: str) -> str:
    """Inject Runtime section directly below Context in Thread Details (ChatView)."""
    if code.count(CHAT_DETAILS_DEF_ANCHOR) == 1 and code.count(CHAT_DETAILS_CONTEXT_ANCHOR) == 1:
        code = code.replace(CHAT_DETAILS_DEF_ANCHOR, CHAT_DETAILS_DEF_REPLACEMENT, 1)
        code = code.replace(CHAT_DETAILS_CONTEXT_ANCHOR, CHAT_DETAILS_CONTEXT_REPLACEMENT, 1)
        return code

    # 0.1.19: zF -> yF, _F -> KP, context block uses e/t
    def_0119 = "function yF(e){"
    ctx_0119 = "context:e.context&&t.usage.contextWindow?(0,$.jsx)(yF,{usage:t.usage.contextWindow}):null,"
    if code.count(def_0119) != 1 or code.count(ctx_0119) != 1:
        raise ValueError(
            "Expected one Thread Details Context anchor (zF/yF) in ChatView bundle"
        )
    if code.count("function KP(e){") != 1:
        raise ValueError(
            "Expected one Thread Details section component anchor (KP) in ChatView bundle"
        )
    code = code.replace(
        def_0119,
        f"const TrialRuntimeDetailsSection=createRuntimeDetailsComponent(Z,$.jsx,$.jsxs,KP);\n{def_0119}",
        1,
    )
    code = code.replace(
        ctx_0119,
        "context:(0,$.jsxs)($.Fragment,{children:["
        "e.context&&t.usage.contextWindow?(0,$.jsx)(yF,{usage:t.usage.contextWindow}):null,"
        "!t.draftId&&t.threadId?(0,$.jsx)(TrialRuntimeDetailsSection,{threadId:t.threadId,environmentId:t.environmentId}):null"
        "]}),",
        1,
    )
    return code


def patch_runtime_versions(patch, add_module):
    add_module("runtime-versions.mjs", "runtime-versions.mjs")
    add_module("runtime-versions.css", "runtime-versions.css")
    patch(
        "main",
        [transform_main_tooltip],
        prefix=MAIN_IMPORTS,
    )
    patch(
        "ChatView",
        [transform_chat_details],
        prefix=CHAT_IMPORTS,
    )
