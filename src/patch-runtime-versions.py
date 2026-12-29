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

# In ChatView-*.js, PP renders the Thread Details panel in inline (<aside>)
# and popover (<div>) modes. Render TrialRuntimeDetailsSection as its own
# separate rounded glass card directly below the native Thread Info card
# with a small gap (mo-kaj2gq), instead of inside the native card's Context slot.
CHAT_DETAILS_DEF_ANCHOR_0117 = "function zF(e){"
CHAT_DETAILS_DEF_REPLACEMENT_0117 = (
    "const TrialRuntimeDetailsSection=createRuntimeDetailsComponent(Z,$.jsx,$.jsxs,null);\n"
    "function zF(e){"
)

CHAT_DETAILS_INLINE_ANCHOR_0117 = (
    '(0,$.jsx)(`aside`,{...d,"data-workspace-focus-key":`details:${n.environmentId}:${n.threadId}`,'
    'className:G(`absolute z-20`,g>0&&`transition-[top] duration-150 ease-out motion-reduce:transition-none`),'
    'style:{right:m.right,top:m.y,width:m.width,maxHeight:O},"data-density":k,'
    '"data-thread-details-panel":`inline`,children:K})'
)
CHAT_DETAILS_INLINE_REPLACEMENT_0117 = (
    '(0,$.jsxs)(`aside`,{...d,"data-workspace-focus-key":`details:${n.environmentId}:${n.threadId}`,'
    'className:G(`t3-rt-panel-stack absolute z-20 flex flex-col gap-2`,g>0&&`transition-[top] duration-150 ease-out motion-reduce:transition-none`),'
    'style:{right:m.right,top:m.y,width:m.width,maxHeight:O},"data-density":k,'
    '"data-thread-details-panel":`inline`,children:[K,'
    '!n.draftId&&n.threadId?(0,$.jsx)(TrialRuntimeDetailsSection,{threadId:n.threadId,environmentId:n.environmentId}):null]})'
)

CHAT_DETAILS_POPOVER_ANCHOR_0117 = (
    '(0,$.jsx)(`div`,{"data-density":k,"data-thread-details-panel":`popover`,children:K})'
)
CHAT_DETAILS_POPOVER_REPLACEMENT_0117 = (
    '(0,$.jsxs)(`div`,{className:`t3-rt-panel-stack flex flex-col gap-2`,"data-density":k,"data-thread-details-panel":`popover`,children:[K,'
    '!n.draftId&&n.threadId?(0,$.jsx)(TrialRuntimeDetailsSection,{threadId:n.threadId,environmentId:n.environmentId}):null]})'
)

CHAT_DETAILS_DEF_ANCHOR_0119 = "function yF(e){"
CHAT_DETAILS_DEF_REPLACEMENT_0119 = (
    "const TrialRuntimeDetailsSection=createRuntimeDetailsComponent(Z,$.jsx,$.jsxs,null);\n"
    "function yF(e){"
)

CHAT_DETAILS_INLINE_ANCHOR_0119 = (
    '(0,$.jsx)(`aside`,{...d,"data-workspace-focus-key":`details:${n.environmentId}:${n.threadId}`,'
    'className:Ds(`absolute z-20`,g>0&&`transition-[top] duration-150 ease-out motion-reduce:transition-none`),'
    'style:{right:m.right,top:m.y,width:m.width,maxHeight:O},"data-density":k,'
    '"data-thread-details-panel":`inline`,children:G})'
)
CHAT_DETAILS_INLINE_REPLACEMENT_0119 = (
    '(0,$.jsxs)(`aside`,{...d,"data-workspace-focus-key":`details:${n.environmentId}:${n.threadId}`,'
    'className:Ds(`t3-rt-panel-stack absolute z-20 flex flex-col gap-2`,g>0&&`transition-[top] duration-150 ease-out motion-reduce:transition-none`),'
    'style:{right:m.right,top:m.y,width:m.width,maxHeight:O},"data-density":k,'
    '"data-thread-details-panel":`inline`,children:[G,'
    '!n.draftId&&n.threadId?(0,$.jsx)(TrialRuntimeDetailsSection,{threadId:n.threadId,environmentId:n.environmentId}):null]})'
)

CHAT_DETAILS_POPOVER_ANCHOR_0119 = (
    '(0,$.jsx)(`div`,{"data-density":k,"data-thread-details-panel":`popover`,children:G})'
)
CHAT_DETAILS_POPOVER_REPLACEMENT_0119 = (
    '(0,$.jsxs)(`div`,{className:`t3-rt-panel-stack flex flex-col gap-2`,"data-density":k,"data-thread-details-panel":`popover`,children:[G,'
    '!n.draftId&&n.threadId?(0,$.jsx)(TrialRuntimeDetailsSection,{threadId:n.threadId,environmentId:n.environmentId}):null]})'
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
    """Inject separate rounded Runtime/Resources card directly below Thread Info in ChatView."""
    if (
        code.count(CHAT_DETAILS_DEF_ANCHOR_0117) == 1
        and code.count(CHAT_DETAILS_INLINE_ANCHOR_0117) == 1
        and code.count(CHAT_DETAILS_POPOVER_ANCHOR_0117) == 1
    ):
        code = code.replace(CHAT_DETAILS_DEF_ANCHOR_0117, CHAT_DETAILS_DEF_REPLACEMENT_0117, 1)
        code = code.replace(CHAT_DETAILS_INLINE_ANCHOR_0117, CHAT_DETAILS_INLINE_REPLACEMENT_0117, 1)
        code = code.replace(CHAT_DETAILS_POPOVER_ANCHOR_0117, CHAT_DETAILS_POPOVER_REPLACEMENT_0117, 1)
        return code

    if (
        code.count(CHAT_DETAILS_DEF_ANCHOR_0119) == 1
        and code.count(CHAT_DETAILS_INLINE_ANCHOR_0119) == 1
        and code.count(CHAT_DETAILS_POPOVER_ANCHOR_0119) == 1
    ):
        code = code.replace(CHAT_DETAILS_DEF_ANCHOR_0119, CHAT_DETAILS_DEF_REPLACEMENT_0119, 1)
        code = code.replace(CHAT_DETAILS_INLINE_ANCHOR_0119, CHAT_DETAILS_INLINE_REPLACEMENT_0119, 1)
        code = code.replace(CHAT_DETAILS_POPOVER_ANCHOR_0119, CHAT_DETAILS_POPOVER_REPLACEMENT_0119, 1)
        return code

    raise ValueError(
        "Expected one Thread Details panel anchor (0.1.17 zF/inline/popover or 0.1.19 yF/inline/popover) in ChatView bundle"
    )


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
