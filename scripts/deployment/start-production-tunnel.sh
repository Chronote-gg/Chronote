#!/bin/bash

# Keep request data and credentials out of the shared log group. Report
# each broad hint at most once per connector process, even on retry loops.
report_connector_events() {
  unset TUNNEL_CRED_CONTENTS
  local line category
  local -A reported=()
  while IFS= read -r -n 8192 line || [[ -n "$line" ]]; do
    case "${line,,}" in
      *credential*|*unauthori*|*"authentication failed"*) category=authentication ;;
      *x509*|*certificate*|*"tls handshake"*) category=tls ;;
      *"failed to dial"*|*"network is unreachable"*|*"i/o timeout"*|*"no such host"*) category=connection ;;
      *) category=other ;;
    esac
    if [[ -z "${reported[$category]:-}" ]]; then
      printf 'connector %s\n' "$category"
      reported[$category]=1
    fi
  done
}

# Avoid a second Node process alongside the ECS probe in the 128 MiB sidecar.
# Bound both connect and read, including a full local listen queue.
connector_ready() {
  timeout 3 /bin/bash -ec '
    exec 3<>/dev/tcp/127.0.0.1/20241
    printf "GET /ready HTTP/1.1\r\nHost: 127.0.0.1:20241\r\nConnection: close\r\n\r\n" >&3
    read -r -n 32 protocol status _ <&3
    [[ "$protocol" == HTTP/1.[01] && "$status" == 200 ]]
  ' 2>/dev/null
}

watch_connector() {
  local misses=0 limit=20
  while sleep 15; do
    if connector_ready; then
      misses=0
      limit=5
    elif (( ++misses >= limit )); then
      return 1
    fi
  done
  return 1
}

# ECS restarts an exited container, not a hung nonessential one. Supervise
# only this child. A task stop still lets cloudflared drain for 15 seconds.
run_connector() {
  local child watcher first timer stopping=0 code=0
  trap 'stopping=1' TERM INT
  "$@" > >(report_connector_events) 2>&1 &
  child=$!
  unset TUNNEL_CRED_CONTENTS
  watch_connector &
  watcher=$!
  if (( !stopping )); then
    wait -n -p first "$child" "$watcher" || code=$?
  fi
  trap '' TERM INT
  kill "$watcher" 2>/dev/null || :
  if [[ ${first:-} == "$child" ]]; then
    return "$code"
  fi

  if (( !stopping )); then
    echo 'connector readiness lost'
  fi
  kill -TERM "$child" 2>/dev/null || :
  sleep 17 &
  timer=$!
  wait -n -p first "$child" "$timer" 2>/dev/null || :
  if [[ ${first:-} == "$timer" ]]; then
    kill -KILL "$child" 2>/dev/null || :
  else
    kill -KILL "$timer" 2>/dev/null || :
  fi
  wait "$child" "$timer" 2>/dev/null || :
  (( stopping ))
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -eu
  if ! TUNNEL_CRED_CONTENTS= node scripts/deployment/production-tunnel.cjs wait >/dev/null 2>&1; then
    echo 'connector worker startup failed'
    exit 1
  fi
  run_connector /usr/local/bin/cloudflared tunnel --no-autoupdate --metrics 127.0.0.1:20241 \
    --grace-period 15s --loglevel warn run --url http://127.0.0.1:3001 "$1"
fi
