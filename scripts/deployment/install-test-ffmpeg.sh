#!/usr/bin/env bash
set -euo pipefail

if ffmpeg -version >/dev/null 2>&1 && ffprobe -version >/dev/null 2>&1; then
  exit 0
fi

# Leave 150 seconds of the seven-minute step for installation and verification.
deadline=$((SECONDS + 270))
apt=(apt-get -o Acquire::Retries=1 -o DPkg::Lock::Timeout=45)
packages=(install -y --no-install-recommends ffmpeg)
download() {
  local seconds=${1:-$((deadline - SECONDS))}
  # timeout 0 disables the limit.
  (( seconds > 0 )) || return 124
  sudo timeout "${seconds}s" "${apt[@]}" --download-only "${packages[@]}"
}
if ! download 90; then
  if ! sudo timeout 90s "${apt[@]}" update; then
    echo "::warning::Package index refresh failed. Retrying FFmpeg with the available indexes."
  fi
  # Both attempts share the remaining time, including after a fast mirror error.
  download || download || {
    status=$?
    if (( status == 124 )); then
      echo "::error::FFmpeg package downloads exceeded the time limit." >&2
    else
      echo "::error::FFmpeg package download failed (exit $status)." >&2
    fi
    exit "$status"
  }
fi

sudo env DEBIAN_FRONTEND=noninteractive "${apt[@]}" --no-download "${packages[@]}"
ffmpeg -version
ffprobe -version
