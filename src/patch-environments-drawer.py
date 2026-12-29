"""Patch sidebar footer, persistent environments panel, and overload consolidation (mo-cfarms)."""

MAIN_IMPORTS = (
    'import {'
    'createEnvironmentsDrawerComponents as trialCreateEnvironmentsDrawerComponents,'
    'readDrawerOpenPreference as trialReadDrawerOpenPreference,'
    'writeDrawerOpenPreference as trialWriteDrawerOpenPreference,'
    'STORAGE_KEY_POPOVER_OPEN as TRIAL_ENV_POPOVER_OPEN_KEY'
    '} from "./environments-drawer.mjs";\n'
)

# 0.1.17 anchors
V0117_POPOVER_DEF = (
    "function $le(e){let t=(0,$.c)(20),n=gf(),r=e.selectedCount===e.environments.length,"
    "[i,a]=(0,Z.useState)(!r),o=(0,Z.useId)(),s;"
    "t[0]===Symbol.for(`react.memo_cache_sentinel`)?(s=()=>a(tue),t[0]=s):s=t[0];"
)
V0117_POPOVER_NEW = (
    "const trialEnvDrawer=trialCreateEnvironmentsDrawerComponents({"
    "React:Z,jsx:Q.jsx,jsxs:Q.jsxs,"
    "useEnvironments:yu,usePrimaryEnvironmentId:Sc,"
    "useHostPressureMap:()=>vf(hi),"
    "useDismissals:()=>ur(ase,[],$oe),"
    "filterDismissed:tse,applyDismissal:ise,"
    "useRetryConnection:()=>Od(Ui.retryNow),formatConnectionError:bd,"
    "getPreparedConnection:Nu,"
    "HeaviestAgentsComp:$J,FooterButtonComp:vX"
    "});\n"
    "const TrialEnvironmentsFooterToggle=trialEnvDrawer.EnvironmentsFooterToggle;\n"
    "const TrialPersistentEnvironmentsPanel=trialEnvDrawer.PersistentEnvironmentsPanel;\n"
    "function $le(e){let t=(0,$.c)(20),n=gf(),r=e.selectedCount===e.environments.length,"
    "[i,a]=(0,Z.useState)(()=>trialReadDrawerOpenPreference(void 0,TRIAL_ENV_POPOVER_OPEN_KEY,!r)),"
    "o=(0,Z.useId)(),s;"
    "t[0]===Symbol.for(`react.memo_cache_sentinel`)?"
    "(s=()=>a(prev=>{let next=!prev;trialWriteDrawerOpenPreference(next,void 0,TRIAL_ENV_POPOVER_OPEN_KEY);return next}),t[0]=s):s=t[0];"
)
V0117_FOOTER_OLD = "T=(0,Q.jsx)(ose,{}),e[32]=T,e[33]=E,e[34]=D"
V0117_FOOTER_NEW = "T=(0,Q.jsx)(TrialEnvironmentsFooterToggle,{}),e[32]=T,e[33]=E,e[34]=D"
V0117_SIDEBAR_RETURN_OLD = (
    "let zs;return t[412]===Ls?zs=t[413]:(zs=(0,Q.jsxs)(Doe,{children:[xs,Ls,Rs]}),t[412]=Ls,t[413]=zs),zs}"
)
V0117_SIDEBAR_RETURN_NEW = (
    "let zs;return t[412]===Ls?zs=t[413]:"
    "(zs=(0,Q.jsxs)(Doe,{children:[xs,Ls,(0,Q.jsx)(TrialPersistentEnvironmentsPanel,{}),Rs]}),"
    "t[412]=Ls,t[413]=zs),zs}"
)

# 0.1.19 anchors
V0119_POPOVER_DEF = (
    "function mZ(e){let t=(0,$.c)(20),n=ur(),r=e.selectedCount===e.environments.length,"
    "[i,a]=(0,Z.useState)(!r),o=(0,Z.useId)(),s;"
    "t[0]===Symbol.for(`react.memo_cache_sentinel`)?(s=_Z(a),t[0]=s):s=t[0];"
)
V0119_POPOVER_NEW = (
    "const trialEnvDrawer=trialCreateEnvironmentsDrawerComponents({"
    "React:Z,jsx:Q.jsx,jsxs:Q.jsxs,"
    "useEnvironments:rf,usePrimaryEnvironmentId:bf,"
    "useHostPressureMap:()=>oi(ke),"
    "useDismissals:()=>W(YW,[],HW),"
    "filterDismissed:GW,applyDismissal:JW,"
    "useRetryConnection:()=>Xs(we.retryNow),formatConnectionError:mn,"
    "getPreparedConnection:Vi,"
    "HeaviestAgentsComp:tG,FooterButtonComp:UX"
    "});\n"
    "const TrialEnvironmentsFooterToggle=trialEnvDrawer.EnvironmentsFooterToggle;\n"
    "const TrialPersistentEnvironmentsPanel=trialEnvDrawer.PersistentEnvironmentsPanel;\n"
    "function mZ(e){let t=(0,$.c)(20),n=ur(),r=e.selectedCount===e.environments.length,"
    "[i,a]=(0,Z.useState)(()=>trialReadDrawerOpenPreference(void 0,TRIAL_ENV_POPOVER_OPEN_KEY,!r)),"
    "o=(0,Z.useId)(),s;"
    "t[0]===Symbol.for(`react.memo_cache_sentinel`)?"
    "(s=()=>a(prev=>{let next=!prev;trialWriteDrawerOpenPreference(next,void 0,TRIAL_ENV_POPOVER_OPEN_KEY);return next}),t[0]=s):s=t[0];"
)
V0119_FOOTER_OLD = "O=(0,Q.jsx)(XW,{}),k=(0,Q.jsx)(CX,{}),e[37]=O,e[38]=k,e[39]=A"
V0119_FOOTER_NEW = "O=(0,Q.jsx)(TrialEnvironmentsFooterToggle,{}),k=(0,Q.jsx)(CX,{}),e[37]=O,e[38]=k,e[39]=A"
V0119_SIDEBAR_RETURN_OLD = "children:Vs}),Hs]})}function $"
V0119_SIDEBAR_RETURN_NEW = "children:Vs}),(0,Q.jsx)(TrialPersistentEnvironmentsPanel,{}),Hs]})}function $"


def transform_main(code: str) -> str:
    """Mount Environments footer toggle (consolidating Overloaded badge) and bottom-left panel."""
    if code.count(V0117_POPOVER_DEF) == 1:
        for label, old in (
            ("0.1.17 footer overload button", V0117_FOOTER_OLD),
            ("0.1.17 sidebar return", V0117_SIDEBAR_RETURN_OLD),
        ):
            if code.count(old) != 1:
                raise ValueError(f"Expected one {label} anchor, found {code.count(old)}")
        code = code.replace(V0117_POPOVER_DEF, V0117_POPOVER_NEW, 1)
        code = code.replace(V0117_FOOTER_OLD, V0117_FOOTER_NEW, 1)
        code = code.replace(V0117_SIDEBAR_RETURN_OLD, V0117_SIDEBAR_RETURN_NEW, 1)
        return code

    if code.count(V0119_POPOVER_DEF) == 1:
        for label, old in (
            ("0.1.19 footer overload button", V0119_FOOTER_OLD),
            ("0.1.19 sidebar return", V0119_SIDEBAR_RETURN_OLD),
        ):
            if code.count(old) != 1:
                raise ValueError(f"Expected one {label} anchor, found {code.count(old)}")
        code = code.replace(V0119_POPOVER_DEF, V0119_POPOVER_NEW, 1)
        code = code.replace(V0119_FOOTER_OLD, V0119_FOOTER_NEW, 1)
        code = code.replace(V0119_SIDEBAR_RETURN_OLD, V0119_SIDEBAR_RETURN_NEW, 1)
        return code

    raise ValueError("Could not locate environments popover anchor ($le in 0.1.17 or mZ in 0.1.19)")


def patch_environments_drawer(patch_bundle, add_module):
    patch_bundle("main", [transform_main], prefix=MAIN_IMPORTS)
    add_module("environments-drawer.mjs", "environments-drawer.mjs")
    add_module("environments-drawer.css", "environments-drawer.css")
