"""Apply defence-in-depth timeline ordering to prevent Steer/user messages rendering below assistant replies."""

import re

IMPORTS = 'import {normalizeTimelineEntries} from "./timeline-order.mjs";\n'

# Matches the incremental timeline projection fast-path tail across 0.1.17 and 0.1.19:
#   return c===s.size?(r&&l.push(...WY({...e,visibleTurnItems:e.visibleTurnItems.slice(n.visibleTurnItems.length)})),l):null}
#   return c===s.size?(r&&l.push(...Nx({...e,visibleTurnItems:e.visibleTurnItems.slice(n.visibleTurnItems.length)})),l):null}
INCREMENTAL_TAIL_RE = re.compile(
    r"return\s+(?P<count>[A-Za-z_$][\w$]*)===(?P<map>[A-Za-z_$][\w$]*)\.size\?\("
    r"(?P<appended>[A-Za-z_$][\w$]*)&&(?P<out>[A-Za-z_$][\w$]*)\.push\(\.\.\."
    r"(?P<proj>[A-Za-z_$][\w$]*)\(\{\.\.\.(?P<input>[A-Za-z_$][\w$]*),"
    r"visibleTurnItems:(?P=input)\.visibleTurnItems\.slice\((?P<prev>[A-Za-z_$][\w$]*)\.visibleTurnItems\.length\)\}\)\),"
    r"(?P=out)\):null\}"
)

# Matches the timeline projection wrapper function across 0.1.17 (`eme`) and 0.1.19 (`Hne`):
#   0.1.17: function eme(e,t=null){let n=t===null?null:$pe(e,t);if(n!==null)return{input:e,entries:n};let r=WY(e);...return{input:e,entries:r.map(...)}}
#   0.1.19: function Hne(e,t=null){let n=t===null?null:Bne(e,t);if(n!==null)return{input:e,entries:n};let r=Nx(e,t===null?void 0:Vne(e,t));...return{input:e,entries:r.map(...)}}
WRAPPER_RE = re.compile(
    r"function\s+(?P<fn>[A-Za-z_$][\w$]*)\((?P<input>[A-Za-z_$][\w$]*),(?P<prev>[A-Za-z_$][\w$]*)=null\)\{"
    r"let\s+(?P<inc>[A-Za-z_$][\w$]*)=(?P=prev)===null\?null:(?P<inc_fn>[A-Za-z_$][\w$]*)\((?P=input),(?P=prev)\);"
    r"if\((?P=inc)!==null\)return\{input:(?P=input),entries:(?P=inc)\};"
    r"let\s+(?P<full>[A-Za-z_$][\w$]*)=(?P<proj_fn>[A-Za-z_$][\w$]*)\((?P=input)(?:,(?P=prev)===null\?void 0:(?P<work_map>[A-Za-z_$][\w$]*)\((?P=input),(?P=prev)\))?\);"
    r"if\((?P=prev)===null\|\|!(?P<eq>[A-Za-z_$][\w$]*)\((?P=input)\.attachmentUrlById,(?P=prev)\.input\.attachmentUrlById\)\)"
    r"return\{input:(?P=input),entries:(?P=full)\};"
    r"let\s+(?P<prev_msgs>[A-Za-z_$][\w$]*)=new Map\((?P=prev)\.entries\.flatMap\((?P<p1>[A-Za-z_$][\w$]*)=>(?P=p1)\.kind===(?P<q>[`'\"])message(?P=q)\?\[\[(?P=p1)\.id,(?P=p1)\]\]:\[\]\)\);"
    r"return\{input:(?P=input),entries:(?P=full)\.map\((?P<p2>[A-Za-z_$][\w$]*)=>\{if\((?P=p2)\.kind!==(?P=q)message(?P=q)\|\|(?P=p2)\.projectedItem===void 0\)return (?P=p2);let (?P<p3>[A-Za-z_$][\w$]*)=(?P=prev_msgs)\.get\((?P=p2)\.id\);return (?P=p3)\?\.projectedItem===(?P=p2)\.projectedItem\?(?P=p3)\.attempt===(?P=p2)\.attempt\?(?P=p3):\{\.\.\.(?P=p2),message:(?P=p3)\.message\}:(?P=p2)\}\)\}\}"
)


def is_timeline_projection_bundle(text: str) -> bool:
    return (
        "optimisticMessages" in text
        and "anchoredMessages" in text
        and "visibleTurnItems" in text
        and INCREMENTAL_TAIL_RE.search(text) is not None
        and WRAPPER_RE.search(text) is not None
    )


def transform_timeline_order(code: str) -> str:
    """Wrap timeline projection outputs with normalizeTimelineEntries."""
    inc_matches = list(INCREMENTAL_TAIL_RE.finditer(code))
    if len(inc_matches) != 1:
        raise ValueError(
            f"Expected one incremental timeline projection tail anchor, found {len(inc_matches)}"
        )
    im = inc_matches[0]
    out = im.group("out")
    inc_replacement = im.group(0).replace(
        f",{out}):null}}",
        f",normalizeTimelineEntries({out})):null}}",
        1,
    )
    code = code[: im.start()] + inc_replacement + code[im.end() :]

    wrap_matches = list(WRAPPER_RE.finditer(code))
    if len(wrap_matches) != 1:
        raise ValueError(
            f"Expected one timeline projection wrapper anchor, found {len(wrap_matches)}"
        )
    wm = wrap_matches[0]
    inc = wm.group("inc")
    full = wm.group("full")
    inp = wm.group("input")
    prev = wm.group("prev")
    inc_fn = wm.group("inc_fn")
    proj_fn = wm.group("proj_fn")
    work_map = wm.group("work_map")
    eq = wm.group("eq")
    prev_msgs = wm.group("prev_msgs")
    p1 = wm.group("p1")
    p2 = wm.group("p2")
    p3 = wm.group("p3")
    q = wm.group("q")
    proj_call = (
        f"{proj_fn}({inp},{prev}===null?void 0:{work_map}({inp},{prev}))"
        if work_map
        else f"{proj_fn}({inp})"
    )
    wrap_replacement = (
        f"function {wm.group('fn')}({inp},{prev}=null){{"
        f"let {inc}={prev}===null?null:{inc_fn}({inp},{prev});"
        f"if({inc}!==null)return{{input:{inp},entries:normalizeTimelineEntries({inc})}};"
        f"let {full}=normalizeTimelineEntries({proj_call});"
        f"if({prev}===null||!{eq}({inp}.attachmentUrlById,{prev}.input.attachmentUrlById))"
        f"return{{input:{inp},entries:{full}}};"
        f"let {prev_msgs}=new Map({prev}.entries.flatMap({p1}=>{p1}.kind==={q}message{q}?[[{p1}.id,{p1}]]:[]));"
        f"return{{input:{inp},entries:normalizeTimelineEntries({full}.map({p2}=>{{if({p2}.kind!=={q}message{q}||{p2}.projectedItem===void 0)return {p2};let {p3}={prev_msgs}.get({p2}.id);return {p3}?.projectedItem==={p2}.projectedItem&&{p3}?.__t3JevFoldedKey==={p2}.__t3JevFoldedKey?{p3}.attempt==={p2}.attempt?{p3}:{{...{p2},message:{p3}.message}}:{p2}}}))}}}}"
    )
    return code[: wm.start()] + wrap_replacement + code[wm.end() :]


def patch_timeline_order(patch, add_module):
    add_module("timeline-order.mjs", "timeline-order.mjs")
    patch(
        "timeline-projection",
        [transform_timeline_order],
        prefix=IMPORTS,
        matcher=is_timeline_projection_bundle,
    )
