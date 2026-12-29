"""Classify HTTPS *.dynacom.dev routes as direct Tailscale uploads (mo-p8lb7q).

Upstream T3 server's ``isTailscalePeerRequest`` requires a direct Tailscale TCP
socket IP with no ``X-Forwarded-For`` / ``Forwarded`` headers. Behind Envoy
Gateway (which terminates TLS and enforces Tailscale-only access via
``emissary-authz``), upstream omits ``tailscalePeer: true``. The frontend's
``isDirectUploadConnection`` then classifies ``*.dynacom.dev`` as ``public``
and clamps file attachments from 2 GB down to 50 MB.

This patcher injects a strict hostname and protocol check into
``isDirectUploadConnection`` so only ``https:`` URLs whose normalized hostname
is exactly ``dynacom.dev`` or ends with ``.dynacom.dev`` are treated as
Tailscale/direct upload routes. ``http:``, lookalike domains, and non-direct
target tags (Relay/SSH) stay rejected.
"""

from __future__ import annotations

import re

# Matches minified upstream `isDirectUploadConnection(connection, tailscalePeer = false)`
# in packages/client-runtime/src/connection/routes.ts across 0.1.17/0.1.18/0.1.19+.
DIRECT_UPLOAD_CONNECTION_RE = re.compile(
    r"(?P<head>function\s+[A-Za-z0-9_$]+\((?P<conn>[A-Za-z0-9_$]+),(?P<ts>[A-Za-z0-9_$]+)=(?:!1|false)\)"
    r"\{let\s+(?P<tag>[A-Za-z0-9_$]+)=(?P=conn)\?\.target\._tag;"
    r"if\((?P=tag)!==[`'\"]PrimaryConnectionTarget[`'\"]&&(?P=tag)!==[`'\"]BearerConnectionTarget[`'\"]\)return\s*(?:!1|false);"
    r"try\{let\s+(?P<kind>[A-Za-z0-9_$]+)=[A-Za-z0-9_$]+\(new URL\((?P=conn)\.httpBaseUrl\)\.hostname,)"
    r"(?P=ts)"
    r"(?P<tail>\);return\s+(?P=kind)===[`'\"]loopback[`'\"]\|\|(?:(?P=kind)===[`'\"]lan[`'\"]\|\|)?(?P=kind)===[`'\"]tailnet[`'\"]\|\|(?P=kind)===[`'\"]vpn[`'\"]\}"
    r"catch\{return\s*(?:!1|false)\}\})"
)


def _dynacom_tailnet_expr(conn_var: str, ts_var: str) -> str:
    return (
        f"({ts_var}||(()=>{{try{{let u=new URL({conn_var}.httpBaseUrl);"
        f"if(u.protocol!==`https:`)return!1;"
        f"let h=u.hostname.toLowerCase();"
        f"if(h.endsWith(`..`))return!1;"
        f"if(h.endsWith(`.`))h=h.slice(0,-1);"
        f"return h===`dynacom.dev`||h.endsWith(`.dynacom.dev`)}}"
        f"catch{{return!1}}}})())"
    )


def patch_direct_upload_connection_bundle(code: str) -> str:
    matches = list(DIRECT_UPLOAD_CONNECTION_RE.finditer(code))
    if len(matches) != 1:
        raise ValueError(
            f"Expected exactly 1 isDirectUploadConnection pattern, found {len(matches)}"
        )
    match = matches[0]
    conn_var = match.group("conn")
    ts_var = match.group("ts")
    replacement = match.group("head") + _dynacom_tailnet_expr(conn_var, ts_var) + match.group("tail")
    return code[: match.start()] + replacement + code[match.end() :]


def patch_tailnet_hosts(patch_bundle, _add_module):
    patch_bundle(
        "isDirectUploadConnection",
        [patch_direct_upload_connection_bundle],
        matcher=lambda code: bool(DIRECT_UPLOAD_CONNECTION_RE.search(code)),
    )
