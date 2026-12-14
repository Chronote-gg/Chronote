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

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -eu
  if ! TUNNEL_CRED_CONTENTS= node scripts/deployment/production-tunnel.cjs wait >/dev/null 2>&1; then
    echo 'connector worker startup failed'
    exit 1
  fi
  # Keep cloudflared as PID 1 so SIGTERM starts its own grace period.
  exec /usr/local/bin/cloudflared tunnel --no-autoupdate --metrics 127.0.0.1:20241 \
    --grace-period 15s --loglevel warn run --url http://127.0.0.1:3001 "$1" \
    > >(report_connector_events) 2>&1
fi
