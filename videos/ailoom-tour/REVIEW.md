# Product tour review

## Visual review

- Checked all nine product flows at scene holds and the scene changes around each cut.
- Reviewed the widget carousel, quick reply, form, answer trace, team settings, knowledge gaps,
  and the closing frame at full composition size.
- The answer trace drawer is wide enough for its metadata and evidence table. Its in-screen
  caption was removed because the tour title already explains this scene and the old caption
  covered part of the evidence table.
- Fixed the end card so the product window clears immediately as the closing sentence begins;
  there is no blank product frame between the last screen and the close.
- HyperFrames runtime, layout, and contrast checks pass. Its remaining composition warning is
  the timeline-size advisory for 19 timed elements.

## Capture and data

All app captures use the synthetic Northwind Outfitters demo workspace. The answer trace uses a
seeded conversation and deterministic mock provider. No live customer data or model credentials
are part of the tour.

## Audio and release status

The product-flow narration uses the user's approved local Kokoro voice (`af_heart`). It runs for
77.321 seconds, fades at both ends, and names each visible flow without repeating the screen copy.
No background music is included. The voiceover is local and documented in `VOICEOVER.md` and
`audio_meta.json`.
