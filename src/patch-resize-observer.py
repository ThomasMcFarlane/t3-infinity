"""Defer synchronous upstream ResizeObserver layout/flushSync callbacks via rAF.

In Chromium and Firefox, synchronous React `flushSync`, style writes, or
virtual-list layout mutations inside a `ResizeObserver` callback emit an
uncaught page error:
`ResizeObserver loop completed with undelivered notifications.`
and can trigger continuous visible-only frame churn.

This patcher wraps all upstream synchronous `ResizeObserver` dispatchers
(both 0.1.17 and 0.1.19 bundles) so delivery is coalesced and deferred to
`requestAnimationFrame` with `cancelAnimationFrame` cleanup, while preserving
synchronous fallback when `requestAnimationFrame` is unavailable.
"""

from __future__ import annotations

import re

OBSERVE_RESIZE_RE = re.compile(
    r"t\.size!==0&&\(0,([A-Za-z0-9_$]+)\.flushSync\)\(\(\)=>\{for\(let\[e,n\]of t\)if\(e\.active\)try\{e\.callback\(n\)\}catch\(e\)\{queueMicrotask\(\(\)=>\{throw e\}\)\}\}\)"
)

LEGEND_LIST_RO_RE = re.compile(
    r"new ResizeObserver\(e=>\{([A-Za-z0-9_$]+)\(\(\)=>\{for\(let t of e\)\{let e=([A-Za-z0-9_$]+)\.get\(t\.target\);if\(e\)for\(let n of e\)n\(t\)\}\}\)\}\)"
)

LEGEND_LIST_LAYOUT_RO_RE = re.compile(
    r"(function [A-Za-z0-9_$]+\(e,t,n\)\{if\(t===null\)return;)let r=new ResizeObserver\(n\)(,i=t===void 0\?void 0:new MutationObserver\(a\);function a\(\)\{if\(r\.disconnect\(\),i\?\.disconnect\(\),r\.observe\(e\),t!==void 0\)for\(let n=e;n&&n!==t;n=n\.parentElement\)\{let e=n\.parentElement;e&&\(r\.observe\(e\),i\?\.observe\(e,\{childList:!0\}\)\);for\(let e=n\.previousElementSibling;e;e=e\.previousElementSibling\)r\.observe\(e\)\}n\(\)\}return a\(\),[A-Za-z0-9_$]+\(t\)&&t\.addEventListener\(`resize`,n\),\(\)=>\{)(r\.disconnect\(\),i\?\.disconnect\(\),[A-Za-z0-9_$]+\(t\)&&t\.removeEventListener\(`resize`,n\)\}\})"
)

SCROLL_AREA_VIEWPORT_RO_RE = re.compile(
    r"let t=!1,n=new ResizeObserver\(\(\)=>\{if\(!t\)\{t=!0;let n=M\.current;if\(n\[0\]===e\.clientHeight&&n\[1\]===e\.scrollHeight&&n\[2\]===e\.clientWidth&&n\[3\]===e\.scrollWidth\)return\}F\(\)\}\);(return n\.observe\(e\),P\.start\(0,\(\)=>\{let t=[A-Za-z0-9_$]+\(e,\{subtree:!0\}\);t\.length!==0&&Promise\.allSettled\(t\.map\(e=>e\.finished\.then\([A-Za-z0-9_$]+\)\)\)\.then\(F\)\.catch\(\(\)=>\{\}\)\}\),\(\)=>\{)(n\.disconnect\(\),P\.clear\(\)\})"
)

SCROLL_AREA_CONTENT_RO_RE = re.compile(
    r"let e=!1,t=new ResizeObserver\(\(\)=>\{!e&&\(e=!0,!u\.current\)\|\|o\(\)\}\);return l\.current&&t\.observe\(l\.current\),\(\)=>\{t\.disconnect\(\)\}"
)

TOAST_RO_RE = re.compile(
    r"let t=new ResizeObserver\(\(\)=>c\(!0\)\),n=new MutationObserver\(\(\)=>c\(!0\)\);return t\.observe\(e\),n\.observe\(e,\{childList:!0,subtree:!0,characterData:!0\}\),\(\)=>\{t\.disconnect\(\),n\.disconnect\(\)\}"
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


def patch_legend_list_layout_ro_bundle(code: str) -> str:
    matches = list(LEGEND_LIST_LAYOUT_RO_RE.finditer(code))
    if len(matches) != 1:
        raise ValueError(
            f"Expected exactly 1 LegendList layout ResizeObserver pattern, found {len(matches)}"
        )
    m = matches[0]
    old = m.group(0)
    new = (
        f"{m.group(1)}let _rf=null,_rn=()=>{{_rf=null;n()}},"
        f"_ro=()=>{{if(typeof requestAnimationFrame!=`function`){{n();return}}"
        f"if(_rf===null)_rf=requestAnimationFrame(_rn)}},"
        f"r=new ResizeObserver(_ro){m.group(2)}"
        f"if(_rf!==null){{cancelAnimationFrame(_rf);_rf=null}}{m.group(3)}"
    )
    return code.replace(old, new, 1)


def patch_scroll_area_ro_bundle(code: str) -> str:
    vp_matches = list(SCROLL_AREA_VIEWPORT_RO_RE.finditer(code))
    if len(vp_matches) != 1:
        raise ValueError(
            f"Expected exactly 1 ScrollArea viewport ResizeObserver pattern, found {len(vp_matches)}"
        )
    vp = vp_matches[0]
    vp_new = (
        f"let t=!1,_rf=null,_rn=()=>{{_rf=null;F()}},"
        f"n=new ResizeObserver(()=>{{if(!t){{t=!0;let n=M.current;"
        f"if(n[0]===e.clientHeight&&n[1]===e.scrollHeight&&n[2]===e.clientWidth&&n[3]===e.scrollWidth)return}}"
        f"if(typeof requestAnimationFrame!=`function`){{F();return}}"
        f"if(_rf===null)_rf=requestAnimationFrame(_rn)}});{vp.group(1)}"
        f"if(_rf!==null){{cancelAnimationFrame(_rf);_rf=null}}{vp.group(2)}"
    )
    code = code.replace(vp.group(0), vp_new, 1)

    ct_matches = list(SCROLL_AREA_CONTENT_RO_RE.finditer(code))
    if len(ct_matches) != 1:
        raise ValueError(
            f"Expected exactly 1 ScrollArea content ResizeObserver pattern, found {len(ct_matches)}"
        )
    ct = ct_matches[0]
    ct_new = (
        "let e=!1,_rf=null,_rn=()=>{_rf=null;o()},"
        "t=new ResizeObserver(()=>{if(!e&&(e=!0,!u.current))return;"
        "if(typeof requestAnimationFrame!=`function`){o();return}"
        "if(_rf===null)_rf=requestAnimationFrame(_rn)});"
        "return l.current&&t.observe(l.current),"
        "()=>{if(_rf!==null){cancelAnimationFrame(_rf);_rf=null}t.disconnect()}"
    )
    return code.replace(ct.group(0), ct_new, 1)


def patch_toast_ro_bundle(code: str) -> str:
    matches = list(TOAST_RO_RE.finditer(code))
    if len(matches) != 1:
        raise ValueError(
            f"Expected exactly 1 Toast ResizeObserver pattern, found {len(matches)}"
        )
    old = matches[0].group(0)
    new = (
        "let _rf=null,_rn=()=>{_rf=null;c(!0)},"
        "_ro=()=>{if(typeof requestAnimationFrame!=`function`){c(!0);return}"
        "if(_rf===null)_rf=requestAnimationFrame(_rn)},"
        "t=new ResizeObserver(_ro),n=new MutationObserver(_ro);"
        "return t.observe(e),n.observe(e,{childList:!0,subtree:!0,characterData:!0}),"
        "()=>{if(_rf!==null){cancelAnimationFrame(_rf);_rf=null}t.disconnect(),n.disconnect()}"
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
        [patch_legend_list_ro_bundle, patch_legend_list_layout_ro_bundle],
        matcher=lambda code: bool(LEGEND_LIST_RO_RE.search(code)),
    )
    patch_bundle(
        "scrollAreaResizeObserver",
        [patch_scroll_area_ro_bundle],
        matcher=lambda code: bool(SCROLL_AREA_VIEWPORT_RO_RE.search(code)),
    )
    patch_bundle(
        "toastResizeObserver",
        [patch_toast_ro_bundle],
        matcher=lambda code: bool(TOAST_RO_RE.search(code)),
    )
