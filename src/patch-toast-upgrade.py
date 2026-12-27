"""Patch top-right notification toast upgrade across 0.1.17 and 0.1.19 (mo-uat2wx)."""

MAIN_IMPORTS = (
    'import {'
    'getConfiguredToastDurationMs as trialGetConfiguredToastDurationMs'
    '} from "./toast-upgrade.mjs";\n'
)

OWNER_WINDOW_IMPORTS = (
    'import {'
    'ToastCountdownBar as trialToastCountdownBar,'
    'ToastSplitActionButton as trialToastSplitActionButton,'
    'getConfiguredToastDurationMs as trialGetConfiguredToastDurationMs,'
    'getToastEffectiveDurationMs as trialGetToastEffectiveDurationMs,'
    'setToastHoverPaused as trialSetToastHoverPaused,'
    'clearToastPauseState as trialClearToastPauseState'
    '} from "./toast-upgrade.mjs";\n'
)

SETTINGS_IMPORTS = (
    'import {'
    'ToastDurationSettingsRow as trialToastDurationSettingsRow'
    '} from "./toast-upgrade.mjs";\n'
)

# 0.1.17 main: mark notification toast with threadRef & t3NotificationToast, disable Base UI's own timeout so our pausable countdown controller owns dismissal.
V0117_MAIN_TOAST_OLD = (
    'r=q.add({onRemove:()=>f(e,r),type:a===`completion`?`success`:u===`failed`?`error`:`warning`,'
    'title:_,description:c.title,data:{hideCopyButton:!0,'
)
V0117_MAIN_TOAST_NEW = (
    'r=q.add({timeout:0,onRemove:()=>f(e,r),type:a===`completion`?`success`:u===`failed`?`error`:`warning`,'
    'title:_,description:c.title,data:{t3NotificationToast:!0,t3ThreadRef:{environmentId:n,threadId:c.id},'
    't3OpenThreadLabel:s(x(`Open thread`)),'
    't3OnOpenThread:()=>{q.close(r),Ct(v)||t.navigate({to:`/$environmentId/$threadId`,params:{environmentId:n,threadId:c.id}})},'
    'dismissAfterVisibleMs:trialGetConfiguredToastDurationMs(),hideCopyButton:!0,'
)

# 0.1.19 main
V0119_MAIN_TOAST_OLD = (
    't=J.add({onRemove:()=>_(e,t),type:a===`completion`?`success`:u===`failed`?`error`:`warning`,'
    'title:b,description:l.title,data:{hideCopyButton:!0,'
)
V0119_MAIN_TOAST_NEW = (
    't=J.add({timeout:0,onRemove:()=>_(e,t),type:a===`completion`?`success`:u===`failed`?`error`:`warning`,'
    'title:b,description:l.title,data:{t3NotificationToast:!0,t3ThreadRef:{environmentId:n,threadId:l.id},'
    't3OpenThreadLabel:s(q(`Open thread`)),'
    't3OnOpenThread:()=>{J.close(t),ms(x)||S()},'
    'dismissAfterVisibleMs:trialGetConfiguredToastDurationMs(),hideCopyButton:!0,'
)

# 0.1.17 ownerWindow
V0117_OW_ROOT_OLD = (
    '"data-position":n,onKeyDown:t.transitionStatus===`ending`?void 0:q9n,'
)
V0117_OW_ROOT_NEW = (
    '"data-position":n,"data-t3-toast-root":`true`,'
    'onPointerEnter:t.data?.t3NotificationToast?()=>trialSetToastHoverPaused(t.id,!0):void 0,'
    'onPointerLeave:t.data?.t3NotificationToast?()=>trialSetToastHoverPaused(t.id,!1):void 0,'
    'onKeyDown:t.transitionStatus===`ending`?void 0:q9n,'
)
V0117_OW_TIMER_OLD = (
    '(0,O.jsx)(K9n,{dismissAfterVisibleMs:t.data?.dismissAfterVisibleMs,toastId:t.id}),'
)
V0117_OW_TIMER_NEW = (
    '(t.data?.t3NotificationToast'
    '?(0,O.jsx)(trialToastCountdownBar,{React:k,jsx:O.jsx,toastId:t.id,toastType:t.type,'
    'durationMs:trialGetToastEffectiveDurationMs(t,trialGetConfiguredToastDurationMs()),'
    'followConfiguredDuration:!0,isPermanentToast:t.data?.t3Permanent===!0,'
    'onDismiss:id=>{trialClearToastPauseState(id),I9n(WQ,id,t.data?.onClose)}})'
    ':(0,O.jsx)(K9n,{dismissAfterVisibleMs:t.data?.dismissAfterVisibleMs,toastId:t.id})),'
)
V0117_OW_CLOSE_OLD = (
    '{"aria-label":s({$_hash:`d714369829c86fd6`,$_tree:`Dismiss notification`}),className:F9n,"data-slot":`toast-close`,'
)
V0117_OW_CLOSE_NEW = (
    '{"aria-label":`Close notification`,className:F9n,"data-slot":`toast-close`,'
)
V0117_OW_W9N_CALL_OLD = (
    'children:(0,O.jsx)(W9n,{...o,actionProps:t.actionProps,toastData:t.data,toastDescription:t.description,toastType:t.type})'
)
V0117_OW_W9N_CALL_NEW = (
    'children:(0,O.jsx)(W9n,{...o,toastId:t.id,onToastClose:()=>{trialClearToastPauseState(t.id),I9n(WQ,t.id,t.data?.onClose)},actionProps:t.actionProps,toastData:t.data,toastDescription:t.description,toastType:t.type})'
)
V0117_OW_W9N_SIG_OLD = (
    'function W9n(e){let t=(0,W6.c)(40),{stackedActionLayout:n,Icon:r,copyErrorText:i,actionProps:a,actionVariant:o,secondaryActionVariant:s,hasTrailingControls:c,toastData:l,toastDescription:u,toastType:d}=e,'
)
V0117_OW_W9N_SIG_NEW = (
    'function W9n(e){let t=(0,W6.c)(40),{stackedActionLayout:n,Icon:r,copyErrorText:i,actionProps:a,actionVariant:o,secondaryActionVariant:s,hasTrailingControls:c,toastData:l,toastDescription:u,toastType:d,toastId:trialToastId,onToastClose:trialOnToastClose}=e,'
)
V0117_OW_ACTION_OLD = (
    'F7n(a)?(0,O.jsx)(h7n,{className:EZ(Gdn({size:`xs`,variant:o}),`shrink-0`),"data-slot":`toast-action`,children:a?.children}):null'
)
V0117_OW_ACTION_NEW = (
    'F7n(a)?(l?.t3NotificationToast&&l?.t3ThreadRef'
    '?(0,O.jsx)(trialToastSplitActionButton,{React:k,jsx:O.jsx,jsxs:O.jsxs,toastId:trialToastId,'
    'label:l.t3OpenThreadLabel??a?.children??`Open thread`,'
    'threadRef:l.t3ThreadRef,'
    'onPrimaryClick:l.t3OnOpenThread??a?.onClick,'
    'onClose:()=>trialOnToastClose?.()})'
    ':(0,O.jsx)(h7n,{className:EZ(Gdn({size:`xs`,variant:o}),`shrink-0`),"data-slot":`toast-action`,children:a?.children})):null'
)

# 0.1.19 ownerWindow
V0119_OW_ROOT_OLD = (
    '"data-position":n,onKeyDown:t.transitionStatus===`ending`?void 0:vIn,'
)
V0119_OW_ROOT_NEW = (
    '"data-position":n,"data-t3-toast-root":`true`,'
    'onPointerEnter:t.data?.t3NotificationToast?()=>trialSetToastHoverPaused(t.id,!0):void 0,'
    'onPointerLeave:t.data?.t3NotificationToast?()=>trialSetToastHoverPaused(t.id,!1):void 0,'
    'onKeyDown:t.transitionStatus===`ending`?void 0:vIn,'
)
V0119_OW_TIMER_OLD = (
    '(0,k.jsx)(_In,{dismissAfterVisibleMs:t.data?.dismissAfterVisibleMs,toastId:t.id}),'
)
V0119_OW_TIMER_NEW = (
    '(t.data?.t3NotificationToast'
    '?(0,k.jsx)(trialToastCountdownBar,{React:A,jsx:k.jsx,toastId:t.id,toastType:t.type,'
    'durationMs:trialGetToastEffectiveDurationMs(t,trialGetConfiguredToastDurationMs()),'
    'followConfiguredDuration:!0,isPermanentToast:t.data?.t3Permanent===!0,'
    'onDismiss:id=>{trialClearToastPauseState(id),iIn(b$,id,t.data?.onClose)}})'
    ':(0,k.jsx)(_In,{dismissAfterVisibleMs:t.data?.dismissAfterVisibleMs,toastId:t.id})),'
)
V0119_OW_CLOSE_OLD = (
    '{"aria-label":s({$_hash:`d714369829c86fd6`,$_tree:`Dismiss notification`}),className:rIn,"data-slot":`toast-close`,'
)
V0119_OW_CLOSE_NEW = (
    '{"aria-label":`Close notification`,className:rIn,"data-slot":`toast-close`,'
)
V0119_OW_HIN_CALL_OLD = (
    'children:(0,k.jsx)(hIn,{...o,actionProps:t.actionProps,toastData:t.data,toastDescription:t.description,toastType:t.type})'
)
V0119_OW_HIN_CALL_NEW = (
    'children:(0,k.jsx)(hIn,{...o,toastId:t.id,onToastClose:()=>{trialClearToastPauseState(t.id),iIn(b$,t.id,t.data?.onClose)},actionProps:t.actionProps,toastData:t.data,toastDescription:t.description,toastType:t.type})'
)
V0119_OW_HIN_SIG_OLD = (
    'function hIn(e){let t=(0,f6.c)(40),{stackedActionLayout:n,Icon:r,copyErrorText:i,actionProps:a,actionVariant:o,secondaryActionVariant:s,hasTrailingControls:c,toastData:l,toastDescription:u,toastType:d}=e,'
)
V0119_OW_HIN_SIG_NEW = (
    'function hIn(e){let t=(0,f6.c)(40),{stackedActionLayout:n,Icon:r,copyErrorText:i,actionProps:a,actionVariant:o,secondaryActionVariant:s,hasTrailingControls:c,toastData:l,toastDescription:u,toastType:d,toastId:trialToastId,onToastClose:trialOnToastClose}=e,'
)
V0119_OW_ACTION_OLD = (
    'nFn(a)?(0,k.jsx)(NPn,{className:YZ($4n({size:`xs`,variant:o}),`shrink-0`),"data-slot":`toast-action`,children:a?.children}):null'
)
V0119_OW_ACTION_NEW = (
    'nFn(a)?(l?.t3NotificationToast&&l?.t3ThreadRef'
    '?(0,k.jsx)(trialToastSplitActionButton,{React:A,jsx:k.jsx,jsxs:k.jsxs,toastId:trialToastId,'
    'label:l.t3OpenThreadLabel??a?.children??`Open thread`,'
    'threadRef:l.t3ThreadRef,'
    'onPrimaryClick:l.t3OnOpenThread??a?.onClick,'
    'onClose:()=>trialOnToastClose?.()})'
    ':(0,k.jsx)(NPn,{className:YZ($4n({size:`xs`,variant:o}),`shrink-0`),"data-slot":`toast-action`,children:a?.children})):null'
)

# SettingsPanels
V0117_SP_OLD = 'jsxs)(Ft,{id:`notifications`,title:u,children:[d,y]})'
V0117_SP_NEW = 'jsxs)(Ft,{id:`notifications`,title:u,children:[d,y,(0,$.jsx)(trialToastDurationSettingsRow,{React:Vn,jsx:$.jsx,jsxs:$.jsxs})]})'

V0119_SP_OLD = 'jsxs)(It,{id:`notifications`,title:f,children:[p,x,O,k]})'
V0119_SP_NEW = 'jsxs)(It,{id:`notifications`,title:f,children:[p,x,O,k,(0,$.jsx)(trialToastDurationSettingsRow,{React:Zn,jsx:$.jsx,jsxs:$.jsxs})]})'


def _replace_required(code: str, old: str, new: str, label: str) -> str:
    count = code.count(old)
    if count != 1:
        raise ValueError(f"Expected one {label} anchor, found {count}")
    return code.replace(old, new, 1)


def transform_main(code: str) -> str:
    if code.count(V0117_MAIN_TOAST_OLD) == 1:
        return code.replace(V0117_MAIN_TOAST_OLD, V0117_MAIN_TOAST_NEW, 1)
    if code.count(V0119_MAIN_TOAST_OLD) == 1:
        return code.replace(V0119_MAIN_TOAST_OLD, V0119_MAIN_TOAST_NEW, 1)
    raise ValueError("Could not locate notification toast anchor in main bundle (0.1.17 or 0.1.19)")


def transform_owner_window(code: str) -> str:
    if code.count(V0117_OW_ROOT_OLD) == 1:
        code = _replace_required(code, V0117_OW_ROOT_OLD, V0117_OW_ROOT_NEW, "0.1.17 ownerWindow toast root")
        code = _replace_required(code, V0117_OW_TIMER_OLD, V0117_OW_TIMER_NEW, "0.1.17 ownerWindow toast timer")
        code = _replace_required(code, V0117_OW_CLOSE_OLD, V0117_OW_CLOSE_NEW, "0.1.17 ownerWindow toast close")
        code = _replace_required(code, V0117_OW_W9N_CALL_OLD, V0117_OW_W9N_CALL_NEW, "0.1.17 ownerWindow W9n call")
        code = _replace_required(code, V0117_OW_W9N_SIG_OLD, V0117_OW_W9N_SIG_NEW, "0.1.17 ownerWindow W9n signature")
        code = _replace_required(code, V0117_OW_ACTION_OLD, V0117_OW_ACTION_NEW, "0.1.17 ownerWindow toast action")
        return code
    if code.count(V0119_OW_ROOT_OLD) == 1:
        code = _replace_required(code, V0119_OW_ROOT_OLD, V0119_OW_ROOT_NEW, "0.1.19 ownerWindow toast root")
        code = _replace_required(code, V0119_OW_TIMER_OLD, V0119_OW_TIMER_NEW, "0.1.19 ownerWindow toast timer")
        code = _replace_required(code, V0119_OW_CLOSE_OLD, V0119_OW_CLOSE_NEW, "0.1.19 ownerWindow toast close")
        code = _replace_required(code, V0119_OW_HIN_CALL_OLD, V0119_OW_HIN_CALL_NEW, "0.1.19 ownerWindow hIn call")
        code = _replace_required(code, V0119_OW_HIN_SIG_OLD, V0119_OW_HIN_SIG_NEW, "0.1.19 ownerWindow hIn signature")
        code = _replace_required(code, V0119_OW_ACTION_OLD, V0119_OW_ACTION_NEW, "0.1.19 ownerWindow toast action")
        return code
    raise ValueError("Could not locate toast root anchor in ownerWindow bundle (0.1.17 or 0.1.19)")


def transform_settings_panels(code: str) -> str:
    if code.count(V0117_SP_OLD) == 1:
        return code.replace(V0117_SP_OLD, V0117_SP_NEW, 1)
    if code.count(V0119_SP_OLD) == 1:
        return code.replace(V0119_SP_OLD, V0119_SP_NEW, 1)
    raise ValueError("Could not locate notifications section anchor in SettingsPanels bundle (0.1.17 or 0.1.19)")


def patch_toast_upgrade(patch_bundle, add_module):
    patch_bundle("main", [transform_main], prefix=MAIN_IMPORTS)
    patch_bundle("ownerWindow", [transform_owner_window], prefix=OWNER_WINDOW_IMPORTS)
    patch_bundle("SettingsPanels", [transform_settings_panels], prefix=SETTINGS_IMPORTS)
    add_module("toast-upgrade.mjs", "toast-upgrade.mjs")
    add_module("toast-upgrade.css", "toast-upgrade.css")
