#!/usr/bin/env bash
set -euo pipefail

if ffmpeg -version >/dev/null 2>&1 && ffprobe -version >/dev/null 2>&1; then
  exit 0
fi

# Try the runner's package index first. Refresh it once on a miss or a
# stalled mirror. Only the download phases can be interrupted for retry.
apt=(apt-get -o Acquire::Retries=1 -o DPkg::Lock::Timeout=45)
packages=(install -y --no-install-recommends ffmpeg)
download() {
  sudo timeout 90s "${apt[@]}" --download-only "${packages[@]}"
}
if ! download; then
  if ! sudo timeout 90s "${apt[@]}" update; then
    echo "::warning::Package index refresh failed. Retrying FFmpeg with the available indexes."
  fi
  download
fi

sudo env DEBIAN_FRONTEND=noninteractive "${apt[@]}" --no-download "${packages[@]}"
ffmpeg -version
ffprobe -version
