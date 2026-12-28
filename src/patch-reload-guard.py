"""Block automatic frontend reloads during active voice input or unsent composer drafts."""

import re

IDENT = r"[A-Za-z_$][\w$]*"

PRELOAD_IMPORTS = (
    'import {guardedReload as trialGuardedReload,getSharedReloadGuard as trialGetSharedReloadGuard,'
    'allowChunkReload as trialAllowChunkReload}'
    ' from "./reload-guard.mjs";\n'
)

ROUTER_IMPORTS = (
    'import {guardedReload as trialGuardedReload,getSharedReloadGuard as trialGetSharedReloadGuard,'
    'retryTransientImport as trialRetryTransientImport}'
    ' from "./reload-guard.mjs";\n'
)

GUEST_IMPORTS = (
    'import {guardedReload as trialGuardedReload}'
    ' from "./reload-guard.mjs";\n'
)

# preload-helper-*.js:
# function d(){return t()?(i.reloadScheduled=!0,!0):!1}
# function f(){window.addEventListener(`vite:preloadError`,e=>{let t=e.payload;a>0&&typeof t==`object`&&t?setTimeout(()=>{(!o.has(t)||s.has(t))&&d()},0):d()&&e.preventDefault()})}
PRELOAD_RELOAD_RE = re.compile(
    rf"function ({IDENT})\(\)\{{return ({IDENT})\(\)\?\(({IDENT})\.reloadScheduled=!0,!0\):!1\}}"
    rf"function ({IDENT})\(\)\{{window\.addEventListener\(`vite:preloadError`,({IDENT})=>\{{"
    rf"let ({IDENT})=\5\.payload;"
    rf"({IDENT})>0&&typeof \6==`object`&&\6\?"
    rf"setTimeout\(\(\)=>\{{\(!({IDENT})\.has\(\6\)\|\|({IDENT})\.has\(\6\)\)&&\1\(\)\}},0\):"
    rf"\1\(\)&&\5\.preventDefault\(\)\}}\)\}}"
)

# preload-helper-*.js static version guard:
# var e=`t3code:chunk-load-reloaded`;function t(t=()=>window.sessionStorage,n=()=>window.location.reload(),r=`0.1.17-...`){let i;try{let n=t();i=n.getItem(e)===r,i||n.setItem(e,r)}catch{return!1}return!i&&(n(),!0)}
PRELOAD_VERSION_GUARD_RE = re.compile(
    rf"var ({IDENT})=`t3code:chunk-load-reloaded`;"
    rf"function ({IDENT})\(({IDENT})=\(\)=>window\.sessionStorage,({IDENT})=\(\)=>window\.location\.reload\(\),({IDENT})=`[^`]+`\)\{{"
    rf"let ({IDENT});try\{{let ({IDENT})=\3\(\);\6=\7\.getItem\(\1\)===\5,\6\|\|\7\.setItem\(\1,\5\)\}}catch\{{return!1\}}"
    rf"return!\6&&\(\4\(\),!0\)\}}"
)

# preload-helper-*.js vite:preloadError dispatch:
# function i(e){let t=new Event(`vite:preloadError`,{cancelable:!0});if(t.payload=e,window.dispatchEvent(t),!t.defaultPrevented)throw e}
PRELOAD_ERROR_DISPATCH_RE = re.compile(
    rf"function ({IDENT})\(({IDENT})\)\{{"
    rf"let ({IDENT})=new Event\(`vite:preloadError`,\{{cancelable:!0\}}\);"
    rf"if\(\3\.payload=\2,window\.dispatchEvent\(\3\),!\3\.defaultPrevented\)throw \2\}}"
)

# main-*.js (TanStack Router lazy route reload):
# function Q3(e,t){let n,r,i,a,o=()=>(n||=e().then(e=>{n=void 0,r=e[t??`default`]}).catch(e=>{if(i=e,Io(i)&&i instanceof Error&&typeof window<`u`&&typeof sessionStorage<`u`){let e=`tanstack_router_reload:${i.message}`;sessionStorage.getItem(e)||(sessionStorage.setItem(e,`1`),a=!0)}}),n),s=function(e){if(a)throw window.location.reload(),new Promise(()=>{});
ROUTER_RELOAD_RE = re.compile(
    rf"({IDENT})=\(\)=>\(({IDENT})\|\|=({IDENT})\(\)\.then\(({IDENT})=>\{{\2=void 0,({IDENT})=\4\[({IDENT})\?\?`default`\]\}}\)\.catch\(({IDENT})=>\{{"
    rf"if\(({IDENT})=\7,({IDENT})\(\8\)&&\8 instanceof Error&&typeof window<`u`&&typeof sessionStorage<`u`\)\{{"
    rf"let ({IDENT})=`tanstack_router_reload:\$\{{\8\.message\}}`;"
    rf"sessionStorage\.getItem\(\10\)\|\|\(sessionStorage\.setItem\(\10,`1`\),({IDENT})=!0\)\}}\}}\),\2\),"
    rf"({IDENT})=function\(({IDENT})\)\{{"
    rf"if\(\11\)throw window\.location\.reload\(\),new Promise\(\(\)=>\{{}}\);"
)

# guest-*.js (hashchange auto-reload):
# function Et(){let e=Dt;return window.addEventListener(`hashchange`,e),()=>window.removeEventListener(`hashchange`,e)}function Dt(){window.location.hash!==``&&window.location.reload()}
GUEST_HASHCHANGE_RE = re.compile(
    rf"function ({IDENT})\(\)\{{let ({IDENT})=({IDENT});return window\.addEventListener\(`hashchange`,\2\),\(\)=>window\.removeEventListener\(`hashchange`,\2\)\}}"
    rf"function \3\(\)\{{window\.location\.hash!==``&&window\.location\.reload\(\)\}}"
)


def is_preload_helper_bundle(code: str) -> bool:
    """Identify the chunk containing the vite:preloadError auto-reload handler."""
    return bool(PRELOAD_RELOAD_RE.search(code))


def is_router_reload_bundle(code: str) -> bool:
    """Identify the main bundle containing the TanStack Router lazy-route reload."""
    return bool(ROUTER_RELOAD_RE.search(code))


def is_guest_hashchange_bundle(code: str) -> bool:
    """Identify the guest bundle containing the hashchange auto-reload listener."""
    return bool(GUEST_HASHCHANGE_RE.search(code))


def _match_once(pattern: re.Pattern[str], code: str, label: str) -> re.Match[str]:
    matches = list(pattern.finditer(code))
    if len(matches) != 1:
        raise ValueError(f"Expected one {label} anchor, found {len(matches)}")
    return matches[0]


def patch_preload_helper_reload(code: str) -> str:
    """Guard vite:preloadError auto-reloads, replace static version key with cooldown, and keep prevented errors pending."""
    ver_match = _match_once(PRELOAD_VERSION_GUARD_RE, code, "preload-helper static version reload guard")
    key_var, fn_name, storage_arg, reload_arg, ver_arg, _flag_var, _store_var = ver_match.groups()
    ver_replacement = (
        f"var {key_var}=`t3code:chunk-load-reloaded`;"
        f"function {fn_name}({storage_arg}=()=>window.sessionStorage,"
        f"{reload_arg}=()=>window.location.reload(),{ver_arg}=``){{"
        f"return trialAllowChunkReload({storage_arg},{reload_arg},{key_var},{{chunkKey:{ver_arg}}})}}"
    )
    code = code[: ver_match.start()] + ver_replacement + code[ver_match.end() :]

    match = _match_once(PRELOAD_RELOAD_RE, code, "preload-helper vite:preloadError reload")
    trigger_fn, reload_once_fn, state_var, install_fn, ev_var, payload_var, depth_var, ignored_set, forced_set = (
        match.groups()
    )
    replacement = (
        f"function {trigger_fn}(trialPayload){{"
        f"const trialRes=trialGuardedReload(()=>({reload_once_fn}(void 0,void 0,trialPayload)?({state_var}.reloadScheduled=!0,!0):!1),{{reason:`vite:preloadError`,autoReload:!1}});"
        f"return Boolean((trialRes.reloaded&&trialRes.result)||(trialRes.deferred&&!trialRes.dismissed))}}"
        f"function {install_fn}(){{"
        f"trialGetSharedReloadGuard();"
        f"window.addEventListener(`vite:preloadError`,{ev_var}=>{{"
        f"let {payload_var}={ev_var}.payload;"
        f"if({depth_var}>0&&typeof {payload_var}==`object`&&{payload_var}){{"
        f"setTimeout(()=>{{(!{ignored_set}.has({payload_var})||{forced_set}.has({payload_var}))&&{trigger_fn}({payload_var})}},0)}}"
        f"else{{{trigger_fn}({payload_var})&&{ev_var}.preventDefault()}}}})}}"
    )
    code = code[: match.start()] + replacement + code[match.end() :]

    err_match = _match_once(PRELOAD_ERROR_DISPATCH_RE, code, "preload-helper vite:preloadError dispatch")
    err_fn, err_arg, err_ev = err_match.groups()
    err_replacement = (
        f"function {err_fn}({err_arg}){{"
        f"let {err_ev}=new Event(`vite:preloadError`,{{cancelable:!0}});"
        f"if({err_ev}.payload={err_arg},window.dispatchEvent({err_ev}),!{err_ev}.defaultPrevented)throw {err_arg};"
        f"const trialGuard=trialGetSharedReloadGuard?.();"
        f"if(trialGuard?.createDeferredErrorPromise)return trialGuard.createDeferredErrorPromise({err_arg},`vite:preloadError`);"
        f"const trialFallback=Promise.reject({err_arg});trialFallback.catch(()=>{{}});return trialFallback}}"
    )
    return code[: err_match.start()] + err_replacement + code[err_match.end() :]


def patch_router_lazy_reload(code: str) -> str:
    """Guard TanStack Router lazy-route chunk reload during voice input or unsent drafts."""
    match = _match_once(ROUTER_RELOAD_RE, code, "TanStack Router lazy-route reload")
    (
        load_fn,
        promise_var,
        importer_var,
        mod_var,
        comp_cache_var,
        export_name_var,
        catch_arg,
        err_var,
        is_chunk_err_fn,
        key_var,
        should_reload_var,
        comp_var,
        props_var,
    ) = match.groups()
    # Wrap the importer before .catch: both upstream versions name the
    # importer and the catch parameter "e". The catch scope hides the loader.
    retry_options = f"{{isChunkError:{is_chunk_err_fn}}}"
    replacement = (
        f"{load_fn}=()=>({promise_var}||=trialRetryTransientImport({importer_var},{retry_options})"
        f".then({mod_var}=>{{{promise_var}=void 0,{comp_cache_var}={mod_var}[{export_name_var}??`default`]}})"
        f".catch({catch_arg}=>{{"
        f"const trialGuard=trialGetSharedReloadGuard?.();"
        f"if(trialGuard?.consumeRollbackClearedError?.({catch_arg})){{{promise_var}=void 0,{err_var}=void 0,{should_reload_var}=!1;return {load_fn}()}}"
        f"if({err_var}={catch_arg},{is_chunk_err_fn}({err_var})&&{err_var} instanceof Error&&typeof window<`u`&&typeof sessionStorage<`u`){{"
        f"let {key_var}=`tanstack_router_reload:${{{err_var}.message}}`;"
        f"sessionStorage.getItem({key_var})||(sessionStorage.setItem({key_var},`1`),{should_reload_var}=!0)}}}}),{promise_var}),"
        f"{comp_var}=function({props_var}){{"
        f"if({should_reload_var}){{"
        f"const trialRes=trialGuardedReload(()=>{{window.location.reload();return!0}},{{reason:`tanstack-router-reload`,autoReload:!1}});"
        f"if(trialRes.reloaded)throw new Promise(()=>{{}});"
        f"{should_reload_var}=!1;"
        f"if(trialRes.deferred&&!trialRes.dismissed){{"
        f"const trialGuard=trialGetSharedReloadGuard?.();"
        f"if(trialGuard?.waitForBannerDismiss)throw trialGuard.waitForBannerDismiss(`tanstack-router-reload`);}}}}"
    )
    code = code[: match.start()] + replacement + code[match.end() :]

    # Vite defers a rejected module while its prompt is visible. Retry inside
    # its callback first, before vite:preloadError can suspend the router.
    # Restrict this to the inline and named lazy route factories.
    factory = re.search(rf"function ({IDENT})\({IDENT},{IDENT}\)\{{let [\w$,]+$", code[:match.start()])
    if not factory:
        raise ValueError("Missing TanStack lazy route factory")
    router = re.escape(factory[1])
    named = re.findall(rf"\b{router}\(({IDENT}),`component`\)", code)
    starts = [rf"\b{router}\("] + [rf"\b{re.escape(name)}=" for name in named]
    lazy_import = re.compile(
        rf"((?:{'|'.join(starts)})\(\)=>{IDENT}\(\(\)=>)import\((`\./[\w.$-]+\.js`)\)"
    )
    # Pass the real module back to Vite's deferred promise after recovery.
    # Retrying the enclosing factory would dispatch another preload error.
    return lazy_import.sub(
        lambda m: f"{m[1]}trialRetryTransientImport(trialSuffix=>import({m[2]}+trialSuffix),"
                  f"{{isChunkError:{is_chunk_err_fn},retryOnRecovery:!0}})",
        code,
    )


def patch_guest_hashchange_reload(code: str) -> str:
    """Guard guest hashchange reload so changing the URL fragment never auto-reloads."""
    match = _match_once(GUEST_HASHCHANGE_RE, code, "guest hashchange reload")
    setup_fn, local_var, handler_fn = match.groups()
    replacement = (
        f"function {setup_fn}(){{let {local_var}={handler_fn};"
        f"return window.addEventListener(`hashchange`,{local_var}),()=>window.removeEventListener(`hashchange`,{local_var})}}"
        f"function {handler_fn}(){{"
        f"window.location.hash!==``&&trialGuardedReload(()=>{{window.location.reload();return!0}},{{reason:`guest-hashchange`,autoReload:!1}})}}"
    )
    return code[: match.start()] + replacement + code[match.end() :]


def patch_reload_guard(patch, add_module):
    add_module("reload-guard.mjs", "reload-guard.mjs")
    add_module("reload-guard.css", "reload-guard.css")
    patch(
        "preload-helper-reload-guard",
        [patch_preload_helper_reload],
        prefix=PRELOAD_IMPORTS,
        matcher=is_preload_helper_bundle,
    )
    patch(
        "router-reload-guard",
        [patch_router_lazy_reload],
        prefix=ROUTER_IMPORTS,
        matcher=is_router_reload_bundle,
    )
    patch(
        "guest-hashchange-reload-guard",
        [patch_guest_hashchange_reload],
        prefix=GUEST_IMPORTS,
        matcher=is_guest_hashchange_bundle,
    )
