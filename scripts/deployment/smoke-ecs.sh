#!/usr/bin/env bash
set -euo pipefail

image=$1
platform=$2
[[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")" == "$platform" ]]
# Exercise the Sandbox limits on native runners. QEMU adds translation
# overhead to the detector deadlines, so avoid throttling its host CPU.
run=(docker run --rm --pull=never --network none --platform "$platform" --memory 1g)
if [[ "$platform" != linux/arm64 || "$(uname -m)" == aarch64 ]]; then
  run+=(--cpus 0.5)
fi
run+=("$image")
"${run[@]}" sh -ec '
  test -f dist/index.js
  /usr/local/bin/cloudflared --version
  ffmpeg -nostdin -v error -i test/fixtures/speech-detection/yes-normal.wav -c:a libmp3lame -f mp3 - >/dev/null
  node -e "require(\"@discordjs/opus\")"
  test -s node_modules/@snazzah/davey/chronote-native.node
'
"${run[@]}" /bin/bash -ec '
  source scripts/deployment/start-production-tunnel.sh
  got=$(printf "%s\n" "invalid credentials PRIVATE" "x509 PRIVATE" "failed to dial PRIVATE" "other PRIVATE" "credentials repeated" | report_connector_events)
  test "$got" = "$(printf "connector %s\n" authentication tls connection other)"
  # Accelerate just the watchdog clock. A success resets the failure count.
  sleep() { (( samples < 25 )); }
  samples=0
  connector_ready() {
    samples=$((samples+1))
    (( samples == 1 || samples == 6 ))
  }
  if watch_connector; then exit 1; fi
  test "$samples" = 11
  connector_ready() { samples=$((samples+1)); return 1; }
  samples=0
  if watch_connector; then exit 1; fi
  test "$samples" = 20
  # A stuck connector must exit the sidecar even if it ignores SIGTERM.
  sleep() { command sleep 0.01; }
  stuck() { trap "" TERM; exec /bin/sleep 60; }
  code=0
  (run_connector stuck) || code=$?
  test "$code" = 1
'
"${run[@]}" node node_modules/jest/bin/jest.js --coverage=false --runInBand --runTestsByPath test/audio/daveAuthenticatedActivation.test.js
"${run[@]}" node scripts/speech-detection/runtime-smoke.mjs --compiled
