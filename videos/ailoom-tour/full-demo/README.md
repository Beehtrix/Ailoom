# Full product demo

One narrated, 8–9 minute walkthrough of AiLoom, with the script, generated scenes, captions, and verified product captures kept beside the composition source.

## Rebuild narration and captions

The approved narration voice is Kokoro `af_heart`, run locally. The script reads the local Kokoro model and voice files from `~/.cache/hyperframes/tts`; no external model provider is involved. The checked-in WebVTT is transcribed locally with Whisper `small.en` and normalized against the script for product and provider names. `build-assets.sh` can regenerate the narration, transcript, and captions from the cached local models.

```bash
./build-assets.sh
```

## Check and render

Use the locally installed HyperFrames CLI launcher to check the composition, preview it, and render the MP4. The launcher path depends on the authoring environment; avoid pinning a developer-specific installation path in this source project.

`renders/full-product-demo.mp4` is the 8:37, 1920×1080 export with narration and selectable English captions. `full-product-demo.en.vtt` is the matching browser caption track. `script.json` is the narration and scene source. `build-demo.mjs` creates the main composition and its scene templates from that source and measured audio duration. The media uses synthetic Northwind Outfitters data. Screen recordings, screenshots, and diagrams are copied into `assets/`, so the composition does not depend on external symlinks.
