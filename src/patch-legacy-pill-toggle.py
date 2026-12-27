"""Add persistent 'Show legacy top Momento pill' toggle to T3 Settings -> Labs (mo-6qitfr)."""

import re

LABS_IMPORTS = (
    'import {'
    'createLegacyMomentoPillSettingRow as trialCreateLegacyMomentoPillSettingRow,'
    'getLegacyMomentoPillStore as trialGetLegacyMomentoPillStore'
    '} from "./legacy-pill-toggle.mjs";\n'
)

# 0.1.17 anchors in _chat.settings.labs-*.js
V0117_BETA_DEF = "function Z(){"
V0117_BETA_CHILDREN_OLD = "children:[r,u,d,f,p,m,h,g,_,i,o,s,l]"
V0117_BETA_CHILDREN_NEW = (
    "children:[r,u,d,f,p,m,h,g,_,i,o,s,l,"
    "(0,K.jsx)(TrialLegacyMomentoPillSetting,{})]"
)
V0117_ROW_DECL = (
    "const TrialLegacyMomentoPillSetting=trialCreateLegacyMomentoPillSettingRow({"
    "React:G,jsx:K.jsx,SettingsRow:B,Switch:y,store:trialGetLegacyMomentoPillStore()"
    "});\n"
)

# 0.1.19 anchors in _chat.settings.labs-*.js
V0119_BETA_DEF = "function K(){"
V0119_BETA_CHILDREN_OLD = "children:[d,f,h,g,_,v,y,b,a,o,c,l]"
V0119_BETA_CHILDREN_NEW = (
    "children:[d,f,h,g,_,v,y,b,a,o,c,l,"
    "(0,G.jsx)(TrialLegacyMomentoPillSetting,{})]"
)
V0119_ROW_DECL = (
    "const TrialLegacyMomentoPillSetting=trialCreateLegacyMomentoPillSettingRow({"
    "React:e(TrialReactMod(),1),jsx:G.jsx,SettingsRow:I,Switch:D,store:trialGetLegacyMomentoPillStore()"
    "});\n"
)

_OWNER_WINDOW_IMPORT_RE = re.compile(r'(import\{)([^}]*)(\}from"\./ownerWindow-[^"]+";)')


def _inject_owner_window_react(code: str) -> str:
    match = _OWNER_WINDOW_IMPORT_RE.search(code)
    if not match:
        raise ValueError("Could not locate ownerWindow import in _chat.settings.labs bundle")
    specifiers = match.group(2)
    if "Hq as TrialReactMod" in specifiers:
        return code
    replacement = f"{match.group(1)}{specifiers},Hq as TrialReactMod{match.group(3)}"
    return code[:match.start()] + replacement + code[match.end():]


def transform_labs(code: str) -> str:
    """Inject the legacy Momento pill toggle row into Settings -> Labs Beta section."""
    if code.count(V0117_BETA_CHILDREN_OLD) == 1 and code.count(V0117_BETA_DEF) == 1:
        code = code.replace(V0117_BETA_DEF, V0117_ROW_DECL + V0117_BETA_DEF, 1)
        code = code.replace(V0117_BETA_CHILDREN_OLD, V0117_BETA_CHILDREN_NEW, 1)
        return code

    if code.count(V0119_BETA_CHILDREN_OLD) == 1 and code.count(V0119_BETA_DEF) == 1:
        code = _inject_owner_window_react(code)
        code = code.replace(V0119_BETA_DEF, V0119_ROW_DECL + V0119_BETA_DEF, 1)
        code = code.replace(V0119_BETA_CHILDREN_OLD, V0119_BETA_CHILDREN_NEW, 1)
        return code

    raise ValueError(
        "Could not locate Beta section anchor in _chat.settings.labs (expected 0.1.17 Z or 0.1.19 K)"
    )


def patch_legacy_pill_toggle(patch_bundle, add_module):
    add_module("legacy-pill-toggle.mjs", "legacy-pill-toggle.mjs")
    patch_bundle("_chat.settings.labs", [transform_labs], prefix=LABS_IMPORTS)
