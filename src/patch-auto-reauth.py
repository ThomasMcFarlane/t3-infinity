"""Patch upstream environment connection supervisor and DPoP auth for bounded auto-reauth."""

import re

AUTO_REAUTH_IMPORTS = (
    "import {"
    "computeAutoReauthDecision as trialComputeAutoReauthDecision,"
    "shouldRetryDirectDpopFailure as trialShouldRetryDirectDpopFailure,"
    "attemptBootstrapReauth as trialAttemptBootstrapReauth,"
    "recordAutoReauthEvent as trialRecordAutoReauthEvent"
    '} from "./trial-auto-reauth.mjs";\n'
)

IDENT = r"[A-Za-z_$][\w$]*"

# Effect.promise helper located from loadSecondaryConnectionRegistration:
# loadSecondaryConnectionRegistration`)(function*(e){let t=yield*<promiseFn>(()=>
PROMISE_FN_RE = re.compile(
    rf"loadSecondaryConnectionRegistration`\)\(function\*\({IDENT}\)\{{let {IDENT}=yield\*({IDENT})\(\(\)=>"
)

# 0.1.17 memoized desktop primary bearer token promise (removed upstream in 0.1.19):
# return e?(TW??=e.getLocalEnvironmentBearerToken().catch(e=>{throw TW=null,e}),TW):Promise.resolve(null)
CACHED_PRIMARY_BEARER_RE = re.compile(
    rf"return ({IDENT})\?\(({IDENT})\?\?=\1\.getLocalEnvironmentBearerToken\(\)\.catch\(({IDENT})=>\{{throw \2=null,\3\}}\),\2\):Promise\.resolve\(null\)"
)

# EnvironmentSupervisor waitBackoff helper ($e in 0.1.17, et in 0.1.19):
# $e=Y0(function*(e){return yield*Re,yield*c0(a0(e).pipe(V1(!1)),E1(function*(){for(;;){let e=yield*ax(p);
# switch(e._tag){case`Wakeup`:return FM(e.reason);case`ConnectRequested`:case`DisconnectRequested`:
# case`RetryRequested`:case`NetworkChanged`:return!1}}}))})
WAIT_BACKOFF_HELPER_RE = re.compile(
    rf"({IDENT})=({IDENT})\(function\*\(({IDENT})\)\{{return yield\*({IDENT}),yield\*({IDENT})\("
    rf"({IDENT})\(\3\)\.pipe\(({IDENT})\(!1\)\),({IDENT})\(function\*\(\)\{{for\(;;\)\{{"
    rf"let ({IDENT})=yield\*({IDENT})\(({IDENT})\);switch\(\9\._tag\)\{{"
    rf"case`Wakeup`:return {IDENT}\(\9\.reason\);"
    rf"case`ConnectRequested`:case`DisconnectRequested`:case`RetryRequested`:case`NetworkChanged`:return!1"
    rf"\}}\}}\}}\)\)\}}\)"
)

# EnvironmentSupervisor loop state, manual retry reset, and disconnect reset:
# let e=0,t=0,r=!1,i=0,a=null,o=Rd(),s=()=>{e=0,t=0,r=!1,i=0,o=Rd()},c=!1;for(;;){
#   let l=yield*dS(m,!1);l&&(s(),a=null);let u=yield*lS(f);
#   if(!u.desired){s(),a=null,yield*_e,yield*ye(D0t(u,Ze)),yield*et;continue}
SUPERVISOR_STATE_RE = re.compile(
    rf"let ({IDENT})=0,({IDENT})=0,({IDENT})=!1,({IDENT})=0,({IDENT})=null,({IDENT})=({IDENT})\(\),"
    rf"({IDENT})=\(\)=>\{{(\1=0,\2=0,\3=!1,\4=0,\6=\7\(\))\}},({IDENT})=!1;for\(;;\)\{{"
    rf"let ({IDENT})=yield\*({IDENT})\(({IDENT}),!1\);\11&&\(\8\(\),\5=null\);"
    rf"let ({IDENT})=yield\*({IDENT})\(({IDENT})\);"
    rf"if\(!\14\.desired\)\{{\8\(\),\5=null,"
)

# Stable connected state reset inside EnvironmentSupervisor loop:
# if(_.established&&(a=null,_.stable&&s()),_._tag===`Interrupted`)
STABLE_RESET_RE = re.compile(
    rf"if\(({IDENT})\.established&&\(({IDENT})=null,\1\.stable&&({IDENT})\(\)\),\1\._tag===`Interrupted`\)"
)

# EnvironmentSupervisor ConnectionBlockedError branch:
# if(_.established||(a=b),b._tag===`ConnectionBlockedError`){
#   let e=yield*lS(f);
#   yield*ye({desired:e.desired,network:e.network,phase:`blocked`,stage:null,attempt:p,generation:Ze,lastFailure:b,retryAt:null,refusedRouteIds:xA}),
#   (yield*et)&&s();
#   continue
# }
BLOCKED_BRANCH_RE = re.compile(
    rf"if\(({IDENT})\.established\|\|\(({IDENT})=({IDENT})\),\3\._tag===`ConnectionBlockedError`\)\{{"
    rf"let ({IDENT})=yield\*({IDENT})\(({IDENT})\);"
    rf"yield\*({IDENT})\(\{{desired:\4\.desired,network:\4\.network,phase:`blocked`,stage:null,"
    rf"attempt:({IDENT}),generation:({IDENT}),lastFailure:\3,retryAt:null,refusedRouteIds:({IDENT})\}}\),"
    rf"\(yield\*({IDENT})\)&&({IDENT})\(\);continue\}}"
)

# Backoff branch right after blocked branch, to capture nowMs (V_/s_)
BACKOFF_BRANCH_RE = re.compile(
    rf"phase:`backoff`,stage:null,attempt:{IDENT},generation:{IDENT},lastFailure:{IDENT},"
    rf"retryAt:\(yield\*({IDENT})\)\+{IDENT},refusedRouteIds:{IDENT}\}}\),"
    rf"\(yield\*({IDENT})\({IDENT}\)\)&&{IDENT}\(\)"
)

# authorizeDirectDpop retry on EnvironmentAuthInvalidError:
# if(sf(s)&&s.failure._tag===`EnvironmentAuthInvalidError`&&s.failure.reason===`invalid_credential`&&
#    s.failure.credentialFailureReason!==`session_revoked`&&s.failure.dpopFailureReason===void 0&&
#    (a=yield*E(r,a.accessToken),s=yield*i(a)),sf(s)){
AUTHORIZE_DIRECT_DPOP_RE = re.compile(
    rf"if\(({IDENT})\(({IDENT})\)&&\2\.failure\._tag===`EnvironmentAuthInvalidError`"
    rf"&&\2\.failure\.reason===`invalid_credential`"
    rf"&&\2\.failure\.credentialFailureReason!==`session_revoked`"
    rf"&&\2\.failure\.dpopFailureReason===void 0"
    rf"&&\(({IDENT})=yield\*({IDENT})\(({IDENT}),\3\.accessToken\),\2=yield\*({IDENT})\(\3\)\),\1\(\2\)\)\{{"
)


def is_owner_window_bundle(code: str) -> bool:
    """Identify the shared client-runtime bundle containing EnvironmentSupervisor and DPoP auth."""
    return (
        "EnvironmentSupervisor.make" in code
        and "clientRuntime.connection.remote.authorizeDirectDpop" in code
        and bool(BLOCKED_BRANCH_RE.search(code))
    )


def _match_once(pattern: re.Pattern[str], code: str, label: str) -> re.Match[str]:
    matches = list(pattern.finditer(code))
    if len(matches) != 1:
        raise ValueError(f"Expected 1 match for {label}, found {len(matches)}")
    return matches[0]


def transform_owner_window(code: str) -> str:
    """Patch EnvironmentSupervisor, primary bearer lookup, and authorizeDirectDpop in ownerWindow-*.js."""
    promise_match = _match_once(PROMISE_FN_RE, code, "loadSecondaryConnectionRegistration promise fn")
    promise_fn = promise_match.group(1)

    backoff_match = _match_once(BACKOFF_BRANCH_RE, code, "EnvironmentSupervisor backoff branch")
    now_ms_fn = backoff_match.group(1)

    wait_helper_match = _match_once(WAIT_BACKOFF_HELPER_RE, code, "EnvironmentSupervisor waitBackoff helper")
    (
        _wait_backoff_name,
        gen_fn,
        _delay_arg,
        cleanup_eff,
        race_fn,
        sleep_fn,
        as_fn,
        effect_gen_fn,
        _ev_var,
        take_fn,
        queue_var,
    ) = wait_helper_match.groups()

    # Inject auth-specific wait/bootstrap helpers right after upstream waitBackoff helper:
    # - trialWaitAuthBackoff: ignores Wakeup/NetworkChanged so wake events never interrupt backoff or reset retries
    # - trialWaitAuthBlocked: only exits on explicit manual RetryRequested or DisconnectRequested
    # - trialRunBootstrap: passes Effect AbortSignal to fetch and races against DisconnectRequested/RetryRequested
    wait_helpers_replacement = (
        f"{wait_helper_match.group(0)},"
        f"trialWaitAuthBackoff={gen_fn}(function*(e){{"
        f"return yield*{cleanup_eff},yield*{race_fn}({sleep_fn}(e).pipe({as_fn}(!1)),"
        f"{effect_gen_fn}(function*(){{for(;;){{let e=yield*{take_fn}({queue_var});"
        f"if(e._tag===`DisconnectRequested`||e._tag===`RetryRequested`)return!1}}}}))}}),"
        f"trialWaitAuthBlocked={gen_fn}(function*(){{"
        f"yield*{cleanup_eff};for(;;){{let e=yield*{take_fn}({queue_var});"
        f"if(e._tag===`DisconnectRequested`||e._tag===`RetryRequested`)return!1}}}}),"
        f"trialRunBootstrap={gen_fn}(function*(e,t){{"
        f"return yield*{race_fn}({promise_fn}(r=>trialAttemptBootstrapReauth(e,t,{{signal:r}})),"
        f"{effect_gen_fn}(function*(){{for(;;){{let e=yield*{take_fn}({queue_var});"
        f"if(e._tag===`DisconnectRequested`||e._tag===`RetryRequested`)"
        f"return{{attempted:!0,ok:!1,fatal:!1,aborted:!0,interruptedBy:e._tag}}}}}}))}})"
    )

    state_match = _match_once(SUPERVISOR_STATE_RE, code, "EnvironmentSupervisor loop state")
    (
        e_var,
        t_var,
        r_var,
        i_var,
        a_var,
        o_var,
        rd_fn,
        s_fn,
        reset_body,
        c_var,
        manual_retry_var,
        take_ref_fn,
        manual_retry_ref,
        desired_state_var,
        read_desired_fn,
        desired_ref_top,
    ) = state_match.groups()
    # Keep trialAuthRetries OUTSIDE s() so wake/network events calling s() never reset it.
    # Reset trialAuthRetries only on explicit manual retry, disconnect (!desired), or stable connection.
    state_replacement = (
        f"let {e_var}=0,{t_var}=0,{r_var}=!1,{i_var}=0,{a_var}=null,{o_var}={rd_fn}(),"
        f"trialAuthRetries=0,"
        f"{s_fn}=()=>{{{reset_body}}},{c_var}=!1;for(;;){{"
        f"let {manual_retry_var}=yield*{take_ref_fn}({manual_retry_ref},!1);"
        f"{manual_retry_var}&&({s_fn}(),trialAuthRetries=0,{a_var}=null);"
        f"let {desired_state_var}=yield*{read_desired_fn}({desired_ref_top});"
        f"if(!{desired_state_var}.desired){{{s_fn}(),trialAuthRetries=0,{a_var}=null,"
    )

    stable_match = _match_once(STABLE_RESET_RE, code, "EnvironmentSupervisor stable reset")
    st_res, st_last_fail, st_reset_fn = stable_match.groups()
    stable_replacement = (
        f"if({st_res}.established&&({st_last_fail}=null,{st_res}.stable&&({st_reset_fn}(),trialAuthRetries=0)),"
        f"{st_res}._tag===`Interrupted`)"
    )

    blocked_match = _match_once(BLOCKED_BRANCH_RE, code, "EnvironmentSupervisor blocked branch")
    (
        attempt_res,
        last_fail_var,
        err_var,
        state_var,
        read_ref_fn,
        desired_ref,
        set_state_fn,
        attempt_num,
        gen_var,
        empty_refused,
        wait_blocked,
        reset_fn,
    ) = blocked_match.groups()

    blocked_replacement = (
        f"if({attempt_res}.established||({last_fail_var}={err_var}),{err_var}._tag===`ConnectionBlockedError`){{"
        f"const trialAuthDecision=trialComputeAutoReauthDecision({err_var},trialAuthRetries);"
        f"if(trialAuthDecision.shouldRetry){{"
        f"trialAuthRetries=trialAuthDecision.nextAttemptCount;"
        f"const trialBootstrap=yield*trialRunBootstrap(n,{err_var});"
        f"if(trialBootstrap?.interruptedBy)continue;"
        f"if(trialBootstrap?.fatal){{"
        f"trialRecordAutoReauthEvent(n.environmentId,`fallback_blocked`,{{reason:`bootstrap_fatal`,attempts:trialAuthRetries,failureCause:{err_var}.failureCause??null}});"
        f"let {state_var}=yield*{read_ref_fn}({desired_ref});"
        f"yield*{set_state_fn}({{desired:{state_var}.desired,network:{state_var}.network,phase:`blocked`,stage:null,"
        f"attempt:{attempt_num},generation:{gen_var},lastFailure:{err_var},retryAt:null,refusedRouteIds:{empty_refused}}}),"
        f"yield*trialWaitAuthBlocked();continue}}"
        f"const trialAuthDelay=trialAuthDecision.delayMs;"
        f"trialRecordAutoReauthEvent(n.environmentId,`retry_scheduled`,{{attempt:trialAuthRetries,delayMs:trialAuthDelay,failureCause:{err_var}.failureCause??null}});"
        f"let {state_var}=yield*{read_ref_fn}({desired_ref});"
        f"yield*{set_state_fn}({{desired:{state_var}.desired,network:{state_var}.network,phase:`backoff`,stage:null,"
        f"attempt:{attempt_num},generation:{gen_var},lastFailure:{err_var},retryAt:(yield*{now_ms_fn})+trialAuthDelay,refusedRouteIds:{empty_refused}}}),"
        f"yield*trialWaitAuthBackoff(trialAuthDelay);continue}}"
        f"trialRecordAutoReauthEvent(n.environmentId,`fallback_blocked`,{{reason:trialAuthDecision.reason,attempts:trialAuthRetries,failureCause:{err_var}.failureCause??null}});"
        f"let {state_var}=yield*{read_ref_fn}({desired_ref});"
        f"yield*{set_state_fn}({{desired:{state_var}.desired,network:{state_var}.network,phase:`blocked`,stage:null,"
        f"attempt:{attempt_num},generation:{gen_var},lastFailure:{err_var},retryAt:null,refusedRouteIds:{empty_refused}}});"
        f"if({err_var}.reason===`authentication`){{yield*trialWaitAuthBlocked()}}"
        f"else{{(yield*{wait_blocked})&&{reset_fn}()}}continue}}"
    )

    dpop_match = _match_once(AUTHORIZE_DIRECT_DPOP_RE, code, "authorizeDirectDpop retry check")
    sf_fn, s_var, a_dpop, renew_fn, r_dpop, issue_fn = dpop_match.groups()
    dpop_replacement = (
        f"if({sf_fn}({s_var})){{const trialDpopAction=trialShouldRetryDirectDpopFailure({s_var}.failure);"
        f"if(trialDpopAction===`renew_token`){{{a_dpop}=yield*{renew_fn}({r_dpop},{a_dpop}.accessToken),{s_var}=yield*{issue_fn}({a_dpop})}}"
        f"else if(trialDpopAction===`retry_proof`){{{s_var}=yield*{issue_fn}({a_dpop})}}}}"
        f"if({sf_fn}({s_var})){{ "
    )

    replacements = [
        (wait_helper_match.start(), wait_helper_match.end(), wait_helpers_replacement),
        (state_match.start(), state_match.end(), state_replacement),
        (stable_match.start(), stable_match.end(), stable_replacement),
        (blocked_match.start(), blocked_match.end(), blocked_replacement),
        (dpop_match.start(), dpop_match.end(), dpop_replacement),
    ]

    # 0.1.17 memoized getLocalEnvironmentBearerToken() in a module-level promise variable.
    # Un-cache it so retries after bootstrap exchange read the updated bearer token (matching 0.1.19).
    bearer_matches = list(CACHED_PRIMARY_BEARER_RE.finditer(code))
    if len(bearer_matches) > 1:
        raise ValueError(f"Expected at most 1 match for cached primary bearer token, found {len(bearer_matches)}")
    if len(bearer_matches) == 1:
        bearer_match = bearer_matches[0]
        bridge_var = bearer_match.group(1)
        replacements.append(
            (
                bearer_match.start(),
                bearer_match.end(),
                f"return {bridge_var}?{bridge_var}.getLocalEnvironmentBearerToken():Promise.resolve(null)",
            )
        )

    # Apply replacements in reverse offset order to keep spans exact.
    replacements.sort(key=lambda item: item[0], reverse=True)
    updated = code
    for start, end, repl in replacements:
        updated = updated[:start] + repl + updated[end:]
    return updated


def patch_auto_reauth(patch_bundle, add_module):
    add_module("auto-reauth.mjs", "trial-auto-reauth.mjs")
    patch_bundle(
        "auto-reauth-runtime",
        [transform_owner_window],
        prefix=AUTO_REAUTH_IMPORTS,
        matcher=is_owner_window_bundle,
    )
