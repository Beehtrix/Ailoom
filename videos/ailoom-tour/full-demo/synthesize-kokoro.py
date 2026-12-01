import json
import os
from pathlib import Path

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

ROOT = Path(__file__).resolve().parent
CACHE = Path.home() / ".cache/hyperframes/tts"
SCRIPT = json.loads((ROOT / "script.json").read_text())
VOICE = SCRIPT["voice"]
ENGINE = Kokoro(str(CACHE / "models/kokoro-v1.0.onnx"), str(CACHE / "voices/voices-v1.0.bin"))
OUTPUTS = []

(ROOT / "assets/voice").mkdir(parents=True, exist_ok=True)
for index, chapter in enumerate(SCRIPT["chapters"], start=1):
    audio, sample_rate = ENGINE.create(
        chapter["narration"],
        VOICE["id"],
        speed=VOICE["speed"],
        lang=VOICE["language"],
    )
    path = ROOT / "assets/voice" / f"{chapter['id']}.wav"
    sf.write(path, np.asarray(audio, dtype=np.float32), sample_rate, subtype="PCM_16")
    duration = len(audio) / sample_rate
    OUTPUTS.append(
        {
            "id": chapter["id"],
            "path": f"assets/voice/{chapter['id']}.wav",
            "duration_s": round(duration, 3),
            "words": [],
        }
    )
    print(f"{index:02}/{len(SCRIPT['chapters'])}: {chapter['id']} · {duration:.1f}s", flush=True)

metadata = {
    "tts_provider": "kokoro",
    "voice_id": VOICE["id"],
    "voice_credit": "Kokoro (open-source, run locally)",
    "bgm": None,
    "bgm_pending": False,
    "bgm_provider": None,
    "bgm_mode": "none",
    "voices": OUTPUTS,
    "sfx": [],
    "total_duration_s": round(sum(item["duration_s"] for item in OUTPUTS), 3),
}
(ROOT / "audio_meta.json").write_text(json.dumps(metadata, indent=2) + "\n")
print(f"Total voice: {metadata['total_duration_s']:.1f}s", flush=True)
