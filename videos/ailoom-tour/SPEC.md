# AiLoom product tour

**GOAL:** A support operator understands that AiLoom connects a grounded customer answer to an
inspectable team handoff, with controls for configuring the workflow.

**OUTPUT:** HyperFrames, 1920 × 1080, 30 fps, 80 seconds.

**TIME:** 80 seconds × 30 fps = 2400 frames. Product-flow narration uses the locally generated
Kokoro `af_heart` voice, approved by the user; see `VOICEOVER.md` and `audio_meta.json`.

**LOOK:** A #f4f5f4 silver field, #202321 charcoal ink, and #b7e96b lime accent used only for one
focus or transition at a time. Inter 700, 58 px titles with -1.7 px tracking; Inter 400, 32 px
supporting line. Real screen recordings remain unaltered except for scale and framing. Put the
screen recording on the right at 1370 × 862 px, aligned to a 90 px outer margin; put one title and
one supporting line on the left within a 306 px column. Keep title copy to 6 words, support copy to
10, and maintain at least 60 px between the text column and the product window. No shadows on UI,
filters, or fake product controls.

**OBJECTS:** The customer message bubble is the carrier; it appears in the real widget, returns as
context in the handoff, and leads to the agent's actual reply. The real navigation bars remain
visible in recordings so each screen is identifiable. A thin lime connector appears only during
scene changes and stops before any text.

**MOTION:** Screen window enters from x=36 px with opacity 0 over 15 frames using `power3.out`,
then holds still while the recorded UI acts. Title cuts use a 12-frame left-to-right clip reveal;
supporting copy follows 6 frames later with no travel. Scene changes use three mechanisms in
rotation: the message bubble clips to the next shot, a source panel wipe, and a calm hard cut. No
perpetual motion, scaling screenshots, or repeated fade-and-rise transitions.

**SHOTS:**

| Time    | Screen recording                                              | On-screen line                                                                     | Cause into next shot                                           |
| ------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 0–8 s   | `showcase-answer.mp4`                                         | “A return question arrives” / “A visitor asks in the storefront widget”            | The question points into the help content.                     |
| 8–16 s  | `showcase-knowledge.mp4`                                      | “Check the help content” / “Review matching passages before relying on an answer”  | The matched content leads to answer evidence.                  |
| 16–23 s | `showcase-answer-trace.mp4`                                   | “Keep answers inspectable” / “Review retrieved sources and model details”          | The evidence view yields to the support thread.                |
| 23–37 s | `showcase-handoff.mp4`                                        | “Offer a human handoff” / “The visitor confirms and stays in the same chat”        | The request arrives in the team inbox.                         |
| 37–44 s | `showcase-agent-reply.mp4`                                    | “Give agents the context” / “The agent replies in that conversation”               | The completed exchange reveals configurable behavior.          |
| 44–52 s | `showcase-widget-interactions.mp4`                            | “Shape the welcome” / “Choose links, quick replies, and bounded form fields”       | Admin configuration leads to operator controls.                |
| 52–59 s | `showcase-controls.mp4`                                       | “Set boundaries for AI” / “Review privacy and read-only tool controls”             | Defined rules make handoffs predictable.                       |
| 59–67 s | `showcase-agent-operations.mp4`                               | “Configure team handoffs” / “Choose availability, assignment, and service targets” | Team work generates operational signals.                       |
| 67–75 s | `showcase-insights.mp4`                                       | “Improve the knowledge base” / “Find repeat questions that need coverage”          | The support loop closes on the next customer.                  |
| 75–80 s | Silver field; the product window clears before the final line | “Grounded answers. Human replies. Operator control.”                               | Hold the sentence for 2.5 s; end without a separate logo card. |

**BANNED:** Invented dashboard data; text over a dimmed screen; 3-card feature list; generic dark
void, neon, gradients, particles, glass cards, decorative corner labels, logo watermark, tiny UI
window centered in empty space, every title fading and sliding up, stock footage, voiceover that
repeats the visible copy.

**QA:** Check the opening at frame 0 (real question, no blank or logo-only frame); the first source
search; the source trace; both sides of the handoff; privacy/tool settings; mobile-size title
legibility; each transition at -0.2 s and +0.2 s; final sentence hold. Confirm no screen or text
falls outside the 90% action-safe area. Inspect the final render on a 360 px wide review sheet.
