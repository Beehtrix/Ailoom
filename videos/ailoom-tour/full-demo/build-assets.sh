#!/usr/bin/env bash
set -euo pipefail

project_dir="$(cd "$(dirname "$0")" && pwd)"
whisper_cli="${HOME}/.cache/hyperframes/whisper/whisper.cpp/build/bin/whisper-cli"
whisper_model="${HOME}/.cache/hyperframes/whisper/models/ggml-small.en.bin"

python3 "${project_dir}/synthesize-kokoro.py"
"${project_dir}/extract-stills.sh"
python3 "${project_dir}/assemble-audio.py"
"${whisper_cli}" \
  --model "${whisper_model}" \
  --file "${project_dir}/assets/voice/full-narration.wav" \
  --language en \
  --max-len 70 \
  --output-vtt \
  --output-file "${project_dir}/assets/voice/full-narration" \
  --threads 4 \
  --no-prints
node "${project_dir}/build-captions.mjs"
node "${project_dir}/build-demo.mjs"
