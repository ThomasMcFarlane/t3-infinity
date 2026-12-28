"""Render MCP [momento-bridge] and [system-event] deliveries as compact system rows."""

import re

IMPORTS = (
    'import {renderSystemEventOrUserRow} '
    'from "./trial-system-event-rows.mjs";\n'
)

CHAT_IMPORTS = (
    'import {renderQueuedSystemEventOrBubble} '
    'from "./trial-system-event-rows.mjs";\n'
)

USER_MESSAGE_DISPATCH_RE = re.compile(
    r"(?P<attr_fn>[A-Za-z_$][\w$]*)\((?P<row_var>[A-Za-z_$][\w$]*)\.message\)\.attribution==="
    r"(?P<q>[`'\"])automation(?P=q)\?"
    r"\(0,(?P<jsx>[A-Za-z_$][\w$]*)\.jsx\)\((?P<auto_comp>[A-Za-z_$][\w$]*),"
    r"\{row:(?P=row_var),note:(?P<note_var>[A-Za-z_$][\w$]*)\}\):"
    r"\(0,(?P=jsx)\.jsx\)\((?P<user_comp>[A-Za-z_$][\w$]*),"
    r"\{row:(?P=row_var),note:(?P=note_var)\}\)"
)

QUEUED_MESSAGE_RETURN_RE = re.compile(
    r"return (?P<cache>[A-Za-z_$][\w$]*)\[(?P<i1>\d+)\]!==(?P<bubble>[A-Za-z_$][\w$]*)"
    r"\|\|(?P=cache)\[(?P<i2>\d+)\]!==(?P<actions>[A-Za-z_$][\w$]*)"
    r"\|\|(?P=cache)\[(?P<i3>\d+)\]!==(?P<lead1>[A-Za-z_$][\w$]*)"
    r"\|\|(?P=cache)\[(?P<i4>\d+)\]!==(?P<lead2>[A-Za-z_$][\w$]*)"
    r"\?\((?P<out>[A-Za-z_$][\w$]*)=\(0,(?P<jsx>[A-Za-z_$][\w$]*)\.jsxs\)\((?P=jsx)\.Fragment,"
    r"\{children:\[(?P=lead1),(?P=lead2),(?P=bubble),(?P=actions)\]\}\),"
    r"(?P=cache)\[(?P=i1)\]=(?P=bubble),(?P=cache)\[(?P=i2)\]=(?P=actions),"
    r"(?P=cache)\[(?P=i3)\]=(?P=lead1),(?P=cache)\[(?P=i4)\]=(?P=lead2),"
    r"(?P=cache)\[(?P<i5>\d+)\]=(?P=out)\):(?P=out)=(?P=cache)\[(?P=i5)\],(?P=out)"
)

REACT_USE_RE = re.compile(r"\(0,([A-Za-z_$][\w$]*)\.use\)\(")
REACT_USESTATE_RE = re.compile(r"\(0,([A-Za-z_$][\w$]*)\.useState\)\(")
ENCLOSING_FN_RE = re.compile(r"function [A-Za-z_$][\w$]*\(([A-Za-z_$][\w$]*)\)\{")


def transform_system_event_rows(code: str) -> str:
    """Wrap the user message automation/user dispatch in ReadOnlyThreadTimeline."""
    matches = list(USER_MESSAGE_DISPATCH_RE.finditer(code))
    if len(matches) != 1:
        raise ValueError(
            f"Expected one user message dispatch anchor in ReadOnlyThreadTimeline, found {len(matches)}"
        )
    match = matches[0]
    window_start = max(0, match.start() - 1200)
    use_matches = list(REACT_USE_RE.finditer(code, window_start, match.start()))
    if not use_matches:
        raise ValueError(
            "Could not locate React namespace via use() near user message dispatch anchor"
        )
    react_var = use_matches[-1].group(1)

    attr_fn = match.group("attr_fn")
    row_var = match.group("row_var")
    jsx_var = match.group("jsx")
    auto_comp = match.group("auto_comp")
    user_comp = match.group("user_comp")
    note_var = match.group("note_var")

    replacement = (
        f"renderSystemEventOrUserRow({{"
        f"React:{react_var},"
        f"jsx:{jsx_var},"
        f"row:{row_var},"
        f"note:{note_var},"
        f"parseMessage:()=>{attr_fn}({row_var}.message),"
        f"renderAutomation:()=>(0,{jsx_var}.jsx)({auto_comp},{{row:{row_var},note:{note_var}}}),"
        f"renderUser:()=>(0,{jsx_var}.jsx)({user_comp},{{row:{row_var},note:{note_var}}})"
        f"}})"
    )
    return code[: match.start()] + replacement + code[match.end() :]


def transform_queued_system_event_rows(code: str) -> str:
    """Wrap the queued/optimistic message bubble return in ChatView."""
    matches = list(QUEUED_MESSAGE_RETURN_RE.finditer(code))
    if len(matches) != 1:
        raise ValueError(
            f"Expected one queued message bubble return anchor in ChatView, found {len(matches)}"
        )
    match = matches[0]
    fn_matches = list(ENCLOSING_FN_RE.finditer(code, max(0, match.start() - 6000), match.start()))
    if not fn_matches:
        raise ValueError(
            "Could not locate enclosing queued message component function in ChatView"
        )
    fn_match = fn_matches[-1]
    props_var = fn_match.group(1)
    state_matches = list(REACT_USESTATE_RE.finditer(code, fn_match.start(), match.start()))
    if not state_matches:
        raise ValueError(
            "Could not locate React namespace via useState() inside queued message component"
        )
    react_var = state_matches[-1].group(1)

    jsx_var = match.group("jsx")
    actions_var = match.group("actions")
    original_expr = match.group(0)[len("return ") :]

    replacement = (
        f"return renderQueuedSystemEventOrBubble({{"
        f"React:{react_var},"
        f"jsx:{jsx_var},"
        f"message:{props_var}.message,"
        f"previewText:{props_var}.previewText,"
        f"thumbnails:{props_var}.thumbnails,"
        f"isEditing:{props_var}.isEditing,"
        f"renderBubble:()=>({original_expr}),"
        f"renderActions:()=>{actions_var}"
        f"}})"
    )
    return code[: match.start()] + replacement + code[match.end() :]


def preserve_message_envelopes(code: str) -> str:
    """Keep optional event data through T3's projected user-message decoder.

    Use the same optional JSON schema as dynamic tool output. The event
    renderer validates the envelope before it uses any field.
    """
    outputs = re.findall(
        r'type:\w+\(`dynamic_tool`\),toolName:[^{}]*?,input:([\w$]+),output:([\w$]+)\(\1\)',
        code,
    )
    anchor = '`user_message`),messageId:'
    if len(outputs) != 1 or code.count(anchor) != 1:
        raise ValueError("Expected one dynamic tool output and user message schema in ownerWindow")
    json_type, optional = outputs[0]
    field = f"{optional}({json_type})"
    return code.replace(anchor, f"`user_message`),envelope:{field},metadata:{field},messageId:")


def patch_system_event_rows(patch, add_module):
    patch("ownerWindow", [preserve_message_envelopes])
    add_module("system-event-rows.mjs", "trial-system-event-rows.mjs")
    add_module("system-event-rows.css", "system-event-rows.css")
    patch(
        "ReadOnlyThreadTimeline",
        [transform_system_event_rows],
        prefix=IMPORTS,
    )
    patch(
        "ChatView",
        [transform_queued_system_event_rows],
        prefix=CHAT_IMPORTS,
    )
