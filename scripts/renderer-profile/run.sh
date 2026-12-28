#!/usr/bin/env bash
# Run on an isolated Linux test runner with a fresh Chrome profile.
set -euo pipefail
work="${RUNNER_TEMP:?}/renderer"
mkdir -p "$work" "$work/results" "$work/cache"
npm install --prefix "$work" --cache "$work/cache/npm" --ignore-scripts --no-fund --no-audit --no-save playwright-core@1.57.0
cp scripts/renderer-profile/{counters.js,replay.js,profile.mjs} "$work/"
google-chrome --version
node --version
failed=0
for version in "${1:?}"; do
  case "$version" in
    0.1.17-*) digest=4d12e95c1187e394977fe4f2b7ad28528623f7e92cfdb597de445e3bb6194ea6 ;;
    0.1.19-*) digest=da6d0bbd351447e892247d8a1afdb8f1ccf1874c3bb6b01fe105f2a072bc8d49 ;;
  esac
  name="t3-$version-linux-x64.tar.gz"
  archive="$work/cache/$name"
  if [[ ! -f "$archive" ]]; then
    curl --fail --silent --show-error --location --retry 3 -o "$archive" "https://github.com/pingdotgg/t3code/releases/download/v$version/$name"
  fi
  echo "$digest  $archive" | sha256sum -c -
  mkdir -p "$work/$version"
  tar xzf "$archive" -C "$work/$version" --strip-components=1 --wildcards '*/client/*'
  mkdir -p "$work/base"
  git archive HEAD^ src favicon.png | tar x -C "$work/base"
  for stage in before after; do
    source=.
    if [[ "$stage" = before ]]; then source="$work/base"; fi
    mkdir -p "$work/results/$stage"
    python3 -B "$source/src/build-assets.py" "$work/$version/client" "$work/$version/$stage"
    node "$work/profile.mjs" "$work/$version/$stage" "$version" "$work/results/$stage/${version%%-*}" "$stage" || failed=1
  done
done
exit "$failed"
