#!/usr/bin/env bash
set -euo pipefail

project_dir="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "${project_dir}/assets/stills"
for source in "${project_dir}"/assets/showcase-*.mp4; do
  name="$(basename "${source}" .mp4)"
  ffmpeg -hide_banner -loglevel error -sseof -0.18 -i "${source}" \
    -frames:v 1 -q:v 3 -y "${project_dir}/assets/stills/${name}.jpg"
done
