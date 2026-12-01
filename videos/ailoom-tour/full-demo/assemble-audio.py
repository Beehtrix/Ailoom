import json
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent
metadata = json.loads((ROOT / "audio_meta.json").read_text())
gap_seconds = 0.38
output_path = ROOT / "assets/voice/full-narration.wav"
sample_rate = None
channels = None
gap = None

with sf.SoundFile(output_path, mode="w", samplerate=24000, channels=1, subtype="PCM_16") as output:
    for index, voice in enumerate(metadata["voices"]):
        source = ROOT / voice["path"]
        with sf.SoundFile(source) as audio:
            if sample_rate is None:
                sample_rate = audio.samplerate
                channels = audio.channels
                gap = np.zeros((round(sample_rate * gap_seconds), channels), dtype=np.float32)
                if sample_rate != 24000 or channels != 1:
                    raise ValueError(f"Expected mono 24 kHz narration, got {sample_rate} Hz / {channels} channels")
            elif audio.samplerate != sample_rate or audio.channels != channels:
                raise ValueError(f"Audio format mismatch in {source}")
            output.write(audio.read(dtype="float32", always_2d=True))
        if index < len(metadata["voices"]) - 1:
            output.write(gap)

print(f"Assembled {len(metadata['voices'])} voice clips with {gap_seconds:.2f}s chapter pauses: {output_path}")
