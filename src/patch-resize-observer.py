"""Defer synchronous upstream ResizeObserver layout/flushSync callbacks via rAF.

In Firefox, synchronous React `flushSync` or virtual-list layout mutations
inside a `ResizeObserver` callback emit an uncaught page error:
`ResizeObserver loop completed with undelivered notifications.`
when the native bottom pill appears or resizes above the composer.

This patcher wraps the two upstream shared `ResizeObserver` dispatchers
(both 0.1.17 and 0.1.19 bundles) so delivery is deferred to
`requestAnimationFrame`, while preserving synchronous fallback when
`requestAnimationFrame` is unavailable.
"""

from __future__ import annotations

import re

OBSERVE_RESIZE_RE = re.compile(
    r"t\.size!==0&&\(0,([A-Za-z0-9_$]+)\.flushSync\)\(\(\)=>\{for\(let\[e,n\]of t\)if\(e\.active\)try\{e\.callback\(n\)\}catch\(e\)\{queueMicrotask\(\(\)=>\{throw e\}\)\}\}\)"
)

LEGEND_LIST_RO_RE = re.compile(
    r"new ResizeObserver\(e=>\{([A-Za-z0-9_$]+)\(\(\)=>\{for\(let t of e\)\{let e=([A-Za-z0-9_$]+)\.get\(t\.target\);if\(e\)for\(let n of e\)n\(t\)\}\}\)\}\)"
)


def patch_observe_resize_bundle(code: str) -> str:
    matches = list(OBSERVE_RESIZE_RE.finditer(code))
    if len(matches) != 1:
        raise ValueError(
            f"Expected exactly 1 observeResize flushSync pattern, found {len(matches)}"
        )
    mod_var = matches[0].group(1)
    old = matches[0].group(0)
    new = (
        f"t.size!==0&&((f)=>{{typeof requestAnimationFrame==`function`?"
        f"requestAnimationFrame(f):f()}})(()=>(0,{mod_var}.flushSync)(()=>"
        f"{{for(let[e,n]of t)if(e.active)try{{e.callback(n)}}catch(e)"
        f"{{queueMicrotask(()=>{{throw e}})}}}}))"
    )
    return code.replace(old, new, 1)


def patch_legend_list_ro_bundle(code: str) -> str:
    matches = list(LEGEND_LIST_RO_RE.finditer(code))
    if len(matches) != 1:
        raise ValueError(
            f"Expected exactly 1 LegendList ResizeObserver pattern, found {len(matches)}"
        )
    batch_fn = matches[0].group(1)
    map_var = matches[0].group(2)
    old = matches[0].group(0)
    new = (
        f"(()=>{{let q=new Map,f=null,run=()=>{{f=null;let cur=q;q=new Map;"
        f"{batch_fn}(()=>{{for(let t of cur.values()){{let e={map_var}.get(t.target);"
        f"if(e)for(let n of e)n(t)}}}})}};return new ResizeObserver(e=>{{"
        f"for(let t of e)q.set(t.target,t);"
        f"if(typeof requestAnimationFrame!=`function`){{run();return}}"
        f"if(f===null)f=requestAnimationFrame(run)}})}})()"
    )
    return code.replace(old, new, 1)


def patch_resize_observer(patch_bundle, _add_module):
    patch_bundle(
        "observeResize",
        [patch_observe_resize_bundle],
        matcher=lambda code: bool(OBSERVE_RESIZE_RE.search(code)),
    )
    patch_bundle(
        "legendListResizeObserver",
        [patch_legend_list_ro_bundle],
        matcher=lambda code: bool(LEGEND_LIST_RO_RE.search(code)),
    )
