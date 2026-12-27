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

# EnvironmentSupervisor loop state and reset helper s():
# let e=0,t=0,r=!1,i=0,a=null,o=Rd(),s=()=>{e=0,t=0,r=!1,i=0,o=Rd()},c=!1;for(;;){
SUPERVISOR_STATE_RE = re.compile(
    rf"let ({IDENT})=0,({IDENT})=0,({IDENT})=!1,({IDENT})=0,({IDENT})=null,({IDENT})=({IDENT})\(\),"
    rf"({IDENT})=\(\)=>\{{(\1=0,\2=0,\3=!1,\4=0,\6=\7\(\))\}},({IDENT})=!1;for\(;;\)\{{"
)

# EnvironmentSupervisor ConnectionBlockedError branch + following backoff branch
# (capturing nowMs clock fn and waitBackoff fn from the backoff branch immediately below):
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

# Backoff branch right after blocked branch, to capture nowMs (V_/s_) and waitBackoff ($e/et)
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
    """Patch EnvironmentSupervisor and authorizeDirectDpop in ownerWindow-*.js."""
    promise_match = _match_once(PROMISE_FN_RE, code, "loadSecondaryConnectionRegistration promise fn")
    promise_fn = promise_match.group(1)

    backoff_match = _match_once(BACKOFF_BRANCH_RE, code, "EnvironmentSupervisor backoff branch")
    now_ms_fn = backoff_match.group(1)
    wait_backoff_fn = backoff_match.group(2)

    state_match = _match_once(SUPERVISOR_STATE_RE, code, "EnvironmentSupervisor loop state")
    e_var, t_var, r_var, i_var, a_var, o_var, rd_fn, s_fn, reset_body, c_var = state_match.groups()
    state_replacement = (
        f"let {e_var}=0,{t_var}=0,{r_var}=!1,{i_var}=0,{a_var}=null,{o_var}={rd_fn}(),"
        f"trialAuthRetries=0,"
        f"{s_fn}=()=>{{{reset_body},trialAuthRetries=0}},{c_var}=!1;for(;;){{"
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
        f"const trialBootstrap=yield*{promise_fn}(()=>trialAttemptBootstrapReauth(n,{err_var}));"
        f"if(trialBootstrap?.fatal){{"
        f"trialRecordAutoReauthEvent(n.environmentId,`fallback_blocked`,{{reason:`bootstrap_fatal`,attempts:trialAuthRetries,failureCause:{err_var}.failureCause??null}});"
        f"let {state_var}=yield*{read_ref_fn}({desired_ref});"
        f"yield*{set_state_fn}({{desired:{state_var}.desired,network:{state_var}.network,phase:`blocked`,stage:null,"
        f"attempt:{attempt_num},generation:{gen_var},lastFailure:{err_var},retryAt:null,refusedRouteIds:{empty_refused}}}),"
        f"(yield*{wait_blocked})&&{reset_fn}();continue}}"
        f"const trialAuthDelay=trialAuthDecision.delayMs;"
        f"trialRecordAutoReauthEvent(n.environmentId,`retry_scheduled`,{{attempt:trialAuthRetries,delayMs:trialAuthDelay,failureCause:{err_var}.failureCause??null}});"
        f"let {state_var}=yield*{read_ref_fn}({desired_ref});"
        f"yield*{set_state_fn}({{desired:{state_var}.desired,network:{state_var}.network,phase:`backoff`,stage:null,"
        f"attempt:{attempt_num},generation:{gen_var},lastFailure:{err_var},retryAt:(yield*{now_ms_fn})+trialAuthDelay,refusedRouteIds:{empty_refused}}}),"
        f"(yield*{wait_backoff_fn}(trialAuthDelay))&&{reset_fn}();continue}}"
        f"trialRecordAutoReauthEvent(n.environmentId,`fallback_blocked`,{{reason:trialAuthDecision.reason,attempts:trialAuthRetries,failureCause:{err_var}.failureCause??null}});"
        f"let {state_var}=yield*{read_ref_fn}({desired_ref});"
        f"yield*{set_state_fn}({{desired:{state_var}.desired,network:{state_var}.network,phase:`blocked`,stage:null,"
        f"attempt:{attempt_num},generation:{gen_var},lastFailure:{err_var},retryAt:null,refusedRouteIds:{empty_refused}}}),"
        f"(yield*{wait_blocked})&&{reset_fn}();continue}}"
    )

    dpop_match = _match_once(AUTHORIZE_DIRECT_DPOP_RE, code, "authorizeDirectDpop retry check")
    sf_fn, s_var, a_dpop, renew_fn, r_dpop, issue_fn = dpop_match.groups()
    dpop_replacement = (
        f"if({sf_fn}({s_var})){{const trialDpopAction=trialShouldRetryDirectDpopFailure({s_var}.failure);"
        f"if(trialDpopAction===`renew_token`){{{a_dpop}=yield*{renew_fn}({r_dpop},{a_dpop}.accessToken),{s_var}=yield*{issue_fn}({a_dpop})}}"
        f"else if(trialDpopAction===`retry_proof`){{{s_var}=yield*{issue_fn}({a_dpop})}}}}"
        f"if({sf_fn}({s_var})){{ "
    )

    # Apply replacements in reverse offset order to keep spans exact.
    replacements = sorted(
        [
            (state_match.start(), state_match.end(), state_replacement),
            (blocked_match.start(), blocked_match.end(), blocked_replacement),
            (dpop_match.start(), dpop_match.end(), dpop_replacement),
        ],
        key=lambda item: item[0],
        reverse=True,
    )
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
