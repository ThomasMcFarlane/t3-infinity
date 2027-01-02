#!/usr/bin/env bash
# Select PR changes independently of the synthetic merge used to test and build.
set -euo pipefail
mobile=true
react=false
if [[ "$GITHUB_REF_TYPE" != tag && -n "$BASE" && -n "$TIP" && ! "$BASE" =~ ^0+$ ]]; then
  range="$BASE..$TIP"
  if [[ "$GITHUB_EVENT_NAME" == pull_request ]]; then range="$BASE...$TIP"; fi
  # A missing merge base or an unreachable pre-force-push commit must never skip a build.
  if git diff --name-only --no-renames -z "$range" -- > "$RUNNER_TEMP/apk-paths"; then
    mobile=false
    while IFS= read -r -d '' path; do
      case "$path" in
        mobile/*.jsx|mobile/*.tsx|mobile/*.patch) mobile=true; react=true ;;
        mobile/*|.github/workflows/android-apk.yml|src/momento-api-client.mjs|src/momento-bridge.mjs|src/t3-composer-bridge.mjs|src/voice-draft-persistence.mjs|src/inbox-project-filter.mjs|src/mobile-sidebar-parity.mjs|src/stop-hook-event.mjs|src/lightbox-zoom.mjs|src/provider-error-dedup.mjs|src/secret-intake.mjs|src/host-approvals.mjs|src/thread-running-state.mjs|src/agent-orchestrator-core.mjs) mobile=true ;;
      esac
    done < "$RUNNER_TEMP/apk-paths"
  fi
fi
printf 'mobile=%s\nreact=%s\n' "$mobile" "$react"
