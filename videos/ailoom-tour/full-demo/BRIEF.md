---
workflow: general-video
flow: automation
storyboard: yes
message: 'AiLoom keeps grounded AI answers, human support, and operator control in one self-hosted support workflow.'
destination: README and public documentation
aspect: 1920x1080
language: en
length: 8 minutes
audience: support and engineering teams evaluating a self-hosted AI support platform
angle: follow one customer question from setup to resolution and ongoing improvement
---

## Intent

Create a comprehensive, calm, evidence-led product demonstration. Explain the visitor and agent journeys, deployment, bring-your-own-key model setup, knowledge, widget, operations, tools and MCP, CRM connection, analytics, privacy boundaries, maturity, limitations, and documented next steps. Use the same local Kokoro narrator as the existing tours.

## Assets

- `assets/showcase-*.mp4` — genuine recordings of widget and admin flows using synthetic workspace data.
- `../../../docs/assets/screenshot-showcase-*.png` — labeled product screenshots for longer explanations.
- `assets/system-overview.svg` — current single-host deployment topology.
- `assets/crm-contact-flow.svg` — current identified-contact delivery path.
- `assets/tool-calling-flow.svg` — bounded HTTP/MCP tool path and its failure handling.

## Customizations

- A single narrated 5–10 minute film, with chapter-level English captions and a poster.
- Treat provider setup and CRM as practical walkthroughs: show where keys are entered, how they are protected, how a verified identity reaches a CRM, and which operations are not supported.
- Use real product recordings for app flows. Label explanatory diagrams as architecture and setup flows rather than depicting them as captured admin screens.

## Notes

- Product state and claims are based on the current repository documentation and recorded verification as of December 1, 2026.
- Keep the public-beta status, single-API-instance limitation, five beta CRM connectors, and lack of live OAuth verification visible.
- Synthetic Northwind Outfitters data only; never include customer data or credentials.
- No stock footage, invented usage statistics, transcript-sharing claims, arbitrary AI actions, or claims of production certification.
