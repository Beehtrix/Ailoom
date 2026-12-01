import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT = dirname(fileURLToPath(import.meta.url));
const WIDTH = 1920;
const HEIGHT = 1080;
const GAP = 0.38;
const END_HOLD = 4.2;
const script = JSON.parse(readFileSync(join(PROJECT, 'script.json'), 'utf8'));
const audioMeta = JSON.parse(readFileSync(join(PROJECT, 'audio_meta.json'), 'utf8'));
const voiceById = new Map(audioMeta.voices.map((voice) => [voice.id, voice]));
const seconds = (value) => Number(value.toFixed(3));
const h = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

let chapterStart = 0;
const chapters = script.chapters.map((chapter, index) => {
  const voice = voiceById.get(chapter.id);
  if (!voice?.duration_s) throw new Error(`Missing generated voice audio for ${chapter.id}`);
  const mediaDuration = chapter.visual.type === 'video' ? chapter.visual.sourceDuration : null;
  const start = seconds(chapterStart);
  const duration = seconds(
    voice.duration_s + (index === script.chapters.length - 1 ? END_HOLD : GAP),
  );
  const visualStart = start;
  const visualDuration = duration;
  chapterStart += duration;
  const hold =
    mediaDuration === null
      ? null
      : seconds(Math.min(chapter.visual.hold ?? mediaDuration, mediaDuration - 0.15));
  return {
    ...chapter,
    index,
    start,
    duration,
    visualStart,
    visualDuration,
    voiceDuration: voice.duration_s,
    hold,
  };
});
const totalDuration = seconds(chapters.at(-1).start + chapters.at(-1).duration);
const chapterCount = String(chapters.length).padStart(2, '0');

const pointsMarkup = (chapter) =>
  chapter.points
    .map((point, index) => {
      const start = seconds((chapter.voiceDuration * (index + 1)) / (chapter.points.length + 1));
      const duration = seconds(Math.max(0.1, chapter.visualDuration - start - 0.15));
      return `<li id="point-${chapter.index + 1}-${index + 1}" class="clip point" data-start="${start}" data-duration="${duration}" data-track-index="3"><span class="point-number">${String(index + 1).padStart(2, '0')}</span><span>${h(point)}</span></li>`;
    })
    .join('\n');

const screenMarkup = (chapter) => {
  const visual = chapter.visual;
  if (visual.type === 'video') {
    const still = `stills/${visual.asset.replace(/\.mp4$/, '.jpg')}`;
    if (!existsSync(join(PROJECT, 'assets', still))) {
      throw new Error(`Missing ${still}; run ./extract-stills.sh before building the composition.`);
    }
    const frozenDuration = seconds(Math.max(0.1, chapter.visualDuration - chapter.hold));
    return `<video id="screen-video" class="clip screen-media" src="assets/${h(visual.asset)}" muted playsinline preload="auto" data-hf-media-start-basis="local" data-start="0" data-duration="${chapter.hold}" data-track-index="0"></video>
      <img id="screen-still" class="clip screen-media" src="assets/${still}" alt="" data-start="${chapter.hold}" data-duration="${frozenDuration}" data-track-index="0" />`;
  }
  if (visual.type === 'image') {
    return `<img id="screen-still" class="clip screen-media" src="assets/${h(visual.asset)}" alt="" data-start="0" data-duration="${chapter.visualDuration}" data-track-index="0" />`;
  }
  if (visual.type === 'diagram') {
    return `<img id="diagram" class="diagram" src="assets/${h(visual.asset)}" alt="" />`;
  }
  if (visual.type === 'setup') {
    return `<div class="setup-flow">
      <div class="setup-step"><div><span>01</span><strong>Get the source</strong></div><code>git clone https://github.com/li4nee/ailoom.git</code></div>
      <div class="setup-step"><div><span>02</span><strong>Configure the host</strong></div><code>cp .env.example .env<br />pnpm secrets:generate</code></div>
      <div class="setup-step setup-primary"><div><span>03</span><strong>Start the stack</strong></div><code>docker compose -f deploy/docker-compose.yml --env-file .env up -d --build --wait</code></div>
      <div class="setup-foot">First account → instance admin &nbsp;·&nbsp; Bot → Install tab → paste widget snippet</div>
    </div>`;
  }
  if (visual.type === 'byok') {
    return `<div class="byok-flow">
      <div class="provider-row"><span>OPENAI</span><span>ANTHROPIC</span><span>GEMINI</span><span>GROQ</span><span>MISTRAL</span><span>OLLAMA</span><span>COMPATIBLE</span></div>
      <div class="byok-steps">
        <div class="byok-step"><span class="step-id">01 · ADD</span><h3>Workspace credentials</h3><p>Admin → Credentials<br />Add key or model endpoint<br />Test before assigning</p></div>
        <div class="flow-arrow">→</div>
        <div class="byok-step"><span class="step-id">02 · ASSIGN</span><h3>Bot model roles</h3><p>Chat model + credential<br />Embedding model + credential<br />They can be different</p></div>
        <div class="flow-arrow">→</div>
        <div class="byok-step secure-step"><span class="step-id">03 · PROTECT</span><h3>Encrypted at rest</h3><p>AES-256-GCM<br />Host-managed encryption key<br />Secret hidden after save</p></div>
      </div>
      <div class="byok-footer"><strong>Browser widget:</strong> public bot key only <span>·</span> <strong>Never:</strong> provider credential in site code</div>
      <div class="local-embed">Local ONNX embeddings need no provider key · Ollama is optional</div>
    </div>`;
  }
  if (visual.type === 'tooling') {
    return `<div class="tool-flow">
      <figure class="tool-capture"><img src="assets/screenshot-tools.png" alt="" /><figcaption>Actual admin screen · tool configuration</figcaption></figure>
      <div class="tool-boundaries">
        <div class="tool-node"><span>01 · ADMIN FIXES</span><strong>Destination + schema</strong><small>HTTPS GET or one reviewed MCP tool</small></div>
        <div class="tool-connector">↓</div>
        <div class="tool-node"><span>02 · MODEL REQUESTS</span><strong>Allowed scalar inputs only</strong><small>Bounded fields · approved output allowlist</small></div>
        <div class="tool-connector">↓</div>
        <div class="tool-fallback"><span>IF UNAVAILABLE</span><strong>Return unavailable → fallback or handoff</strong></div>
      </div>
    </div>`;
  }
  if (visual.type === 'crm') {
    return `<div class="crm-flow"><img src="assets/crm-contact-flow.svg" alt="" /><div class="crm-status"><div><b>3 · LIVE DELIVERY CHECKED</b><span>HubSpot · Pipedrive · Intercom</span></div><div><b>5 · BETA</b><span>Salesforce · Dynamics · Zoho · Zendesk · Freshdesk</span></div><div><b>OAUTH</b><span>No live OAuth flow checked</span></div></div><div class="crm-footer"><span><b>Workspace → Settings → Integrations</b> · Test connection checks access only</span><small>OAuth callback: /v1/integrations/oauth/callback/{provider}</small></div></div>`;
  }
  if (visual.type === 'crm-context') {
    return `<div class="crm-context"><img src="assets/crm-context-flow.svg" alt="" /><div class="context-boundary"><span class="context-in">MAPPED FIELDS ONLY</span><span class="context-out">NO TRANSCRIPT · PRIVATE NOTES · PROMPTS · TRACES</span></div></div>`;
  }
  if (visual.type === 'maturity') {
    return `<div class="maturity-grid">
      <section class="maturity-shipped"><span>SHIPPED IN THIS BETA</span><h3>Grounded answers<br />Shared inbox<br />BYOK + CRM contacts<br />Admin-bounded tools</h3></section>
      <section class="maturity-limits"><span>SUPPORTED TODAY</span><h3>One API instance<br />Web widget channel<br />Some CRM connectors in beta<br />OAuth not live-tested</h3></section>
      <section class="maturity-next"><span>DOCUMENTED GAPS</span><h3>Shared rate limits<br />Realtime fan-out<br />Multi-instance test<br />Broader CRM validation<br />More channels later</h3></section>
      <p class="maturity-label">PUBLIC BETA · PRE-1.0 · NOT A MANAGED CLOUD SERVICE</p>
    </div>`;
  }
  if (visual.type === 'close') {
    return `<div class="close-card"><div class="close-mark"><span>A</span></div><h2>Grounded answers.<br />Human support.<br /><em>Your control.</em></h2><div class="close-rule"></div><p>Start with one bot, one knowledge source, and a staging workspace.</p><strong>AILOOM · SELF-HOSTED AI CUSTOMER SUPPORT</strong></div>`;
  }
  throw new Error(`Unsupported visual type: ${visual.type}`);
};

const sceneHtml = (chapter) => {
  const chapterNumber = String(chapter.index + 1).padStart(2, '0');
  const id = `scene-${chapterNumber}`;
  const innerId = `scene-inner-${chapterNumber}`;
  const isClose = chapter.visual.type === 'close';
  const windowTitle =
    chapter.visual.type === 'video' || chapter.visual.type === 'image'
      ? 'NORTHWIND OUTFITTERS · SYNTHETIC WORKSPACE'
      : chapter.visual.type === 'diagram'
        ? 'SYSTEM ARCHITECTURE · CURRENT DEPLOYMENT'
        : chapter.visual.type === 'crm' || chapter.visual.type === 'crm-context'
          ? 'CRM INTEGRATION · EXPLANATORY FLOW'
          : chapter.visual.type === 'setup'
            ? 'SOURCE INSTALL · DEPLOYMENT STEPS'
            : chapter.visual.type === 'byok'
              ? 'BRING YOUR OWN KEY · CONFIGURATION FLOW'
              : chapter.visual.type === 'tooling'
                ? 'TOOL CALLING · CONFIGURATION AND FAILURE PATH'
                : 'PRODUCT STATUS · PUBLIC BETA';
  const panel = isClose
    ? ''
    : `<section id="product-window" class="product-window">
      <header class="window-bar"><span class="window-mark">AL</span><strong>AiLoom</strong><i></i><span>${windowTitle}</span><small>${chapter.visual.type === 'video' || chapter.visual.type === 'image' ? 'REAL CAPTURE' : 'EXPLANATION'}</small></header>
      <div class="window-content ${h(chapter.visual.type)}">${screenMarkup(chapter)}</div>
    </section>`;
  const branding = isClose
    ? ''
    : `<header class="brand"><span class="brand-mark">AL</span><span>AiLoom</span><span class="brand-divider"></span><span class="brand-caption">Complete product demo</span></header>`;
  const chapterNum = String(chapter.index + 1).padStart(2, '0');
  return `<template>
  <style>
    #root { position:absolute; inset:0; width:${WIDTH}px; height:${HEIGHT}px; overflow:hidden; background:transparent; color:#202321; font-family:Montserrat,Arial,sans-serif; }
    .scene-clip { position:absolute; inset:0; overflow:hidden; }
    .scene-inner { position:absolute; inset:0; }
    .brand { position:absolute; z-index:10; top:64px; left:78px; display:flex; align-items:center; gap:12px; font-size:19px; font-weight:700; letter-spacing:-.3px; }
    .brand-mark,.window-mark { display:grid; place-items:center; background:#202321; color:#d5f087; font-family:'JetBrains Mono',monospace; font-size:13px; font-weight:700; }
    .brand-mark { width:34px; height:34px; border-radius:9px; }
    .brand-divider { width:1px; height:20px; margin:0 5px; background:#cbd1cb; }
    .brand-caption { color:#68716a; font-family:'JetBrains Mono',monospace; font-size:13px; font-weight:600; letter-spacing:1px; text-transform:uppercase; }
    .rail { position:absolute; top:154px; left:78px; width:344px; }
    .eyebrow { margin:0 0 24px; color:#5c7a28; font-family:'JetBrains Mono',monospace; font-size:16px; font-weight:700; letter-spacing:1.25px; line-height:1.35; text-transform:uppercase; }
    .heading { margin:0; max-width:355px; color:#202321; font-size:58px; font-weight:700; letter-spacing:-2.65px; line-height:1.02; }
    .chapter { display:flex; align-items:center; gap:12px; margin:0 0 28px; color:#616a63; font-family:'JetBrains Mono',monospace; font-size:15px; font-weight:600; letter-spacing:.9px; text-transform:uppercase; }
    .chapter::before { content:''; display:block; width:28px; height:3px; background:#b7e96b; }
    .points { display:grid; gap:11px; margin:34px 0 0; padding:0; list-style:none; }
    .point { display:flex; align-items:flex-start; gap:12px; color:#46504a; font-size:20px; font-weight:500; line-height:1.32; }
    .point-number { flex:none; color:#778a50; font-family:'JetBrains Mono',monospace; font-size:15px; font-weight:700; padding-top:3px; }
    .product-window { position:absolute; top:108px; left:469px; width:1374px; height:862px; overflow:hidden; border:1px solid #d8ddd9; border-radius:15px; background:#fff; box-shadow:0 24px 66px rgb(32 35 33 / 10%); }
    .window-bar { display:flex; align-items:center; height:46px; padding:0 17px; gap:10px; border-bottom:1px solid #e7ebe7; color:#46504a; font-size:14px; }
    .window-mark { width:24px; height:24px; border-radius:6px; font-size:10px; }
    .window-bar i { width:1px; height:19px; margin:0 7px; background:#cbd1cb; }
    .window-bar span:nth-of-type(2) { color:#68716a; font-family:'JetBrains Mono',monospace; font-size:13px; letter-spacing:.4px; }
    .window-bar small { margin-left:auto; color:#71806d; font-family:'JetBrains Mono',monospace; font-size:12px; font-weight:700; letter-spacing:.75px; }
    .window-content { position:relative; width:100%; height:calc(100% - 46px); overflow:hidden; background:#fff; }
    .screen-media { position:absolute; inset:0; display:block; width:100%; height:100%; object-fit:contain; background:#fff; }
    .diagram { display:block; width:100%; height:100%; object-fit:contain; padding:30px; background:#fff; }
    .setup-flow,.byok-flow,.tool-flow,.crm-flow,.crm-context,.maturity-grid { width:100%; height:100%; padding:42px 48px; }
    .setup-flow { display:flex; flex-direction:column; justify-content:center; gap:23px; }
    .setup-step { display:grid; grid-template-columns:300px 1fr; align-items:center; min-height:132px; padding:20px 24px; border:1px solid #e1e6e1; border-radius:12px; background:#fbfcfb; }
    .setup-step>div { display:flex; align-items:center; gap:18px; }
    .setup-step>div span { color:#6d8540; font-family:'JetBrains Mono',monospace; font-size:20px; font-weight:700; }
    .setup-step strong { color:#29312b; font-size:24px; }
    .setup-step code { color:#37423a; font-family:'JetBrains Mono',monospace; font-size:18px; line-height:1.6; white-space:normal; overflow-wrap:anywhere; }
    .setup-primary { border-color:#b3d66b; background:#f6f9ed; }
    .setup-foot { margin-top:2px; color:#55614f; font-family:'JetBrains Mono',monospace; font-size:16px; }
    .byok-flow { display:flex; flex-direction:column; justify-content:center; gap:48px; }
    .provider-row { display:flex; flex-wrap:wrap; justify-content:center; gap:10px; }
    .provider-row span { padding:12px 16px; border:1px solid #dfe4df; border-radius:999px; background:#fafcf8; color:#465347; font-family:'JetBrains Mono',monospace; font-size:14px; font-weight:700; letter-spacing:.4px; }
    .byok-steps { display:grid; grid-template-columns:1fr 40px 1fr 40px 1fr; align-items:center; gap:9px; }
    .byok-step { min-height:258px; padding:26px 24px; border:1px solid #dfe4df; border-radius:13px; background:#fff; }
    .step-id { color:#718444; font-family:'JetBrains Mono',monospace; font-size:15px; font-weight:700; letter-spacing:.8px; }
    .byok-step h3 { margin:23px 0 13px; color:#29312b; font-size:25px; letter-spacing:-.6px; }
    .byok-step p { margin:0; color:#535d56; font-size:19px; line-height:1.7; }
    .secure-step { border-color:#b3d66b; background:#f5f8eb; }
    .flow-arrow { color:#8da45f; font-size:30px; text-align:center; }
    .byok-footer { padding:17px 19px; border-radius:9px; background:#202722; color:#edf0ea; font-size:17px; text-align:center; }
    .byok-footer span { padding:0 12px; color:#b7e96b; }
    .local-embed { margin-top:-29px; color:#626e64; font-size:16px; text-align:center; }
    .tool-flow { display:grid; grid-template-columns:.95fr 1.05fr; align-items:center; gap:30px; padding:40px; }
    .tool-capture { margin:0; padding:10px; border:1px solid #dfe4df; border-radius:10px; background:#f8faf8; }
    .tool-capture img { display:block; width:100%; border-radius:5px; }
    .tool-capture figcaption { padding:9px 6px 1px; color:#667067; font-family:'JetBrains Mono',monospace; font-size:13px; }
    .tool-boundaries { display:grid; gap:13px; }
    .tool-node,.tool-fallback { padding:17px 20px; border:1px solid #dfe4df; border-radius:10px; background:#fff; }
    .tool-node span,.tool-fallback span { display:block; margin-bottom:8px; color:#6f8542; font-family:'JetBrains Mono',monospace; font-size:13px; font-weight:700; letter-spacing:.7px; }
    .tool-node strong,.tool-fallback strong { display:block; color:#29312b; font-size:19px; line-height:1.35; }
    .tool-node small { display:block; margin-top:7px; color:#5c665f; font-size:15px; line-height:1.45; }
    .tool-connector { height:14px; color:#8da45f; font-size:22px; line-height:14px; text-align:center; }
    .tool-fallback { border-color:#e0c49a; background:#fbf8f2; }
    .tool-fallback span { color:#a07334; }
    .crm-flow,.crm-context { display:flex; flex-direction:column; justify-content:center; gap:20px; padding:34px 44px; }
    .crm-flow>img,.crm-context>img { display:block; width:100%; height:565px; object-fit:contain; }
    .crm-status { display:grid; grid-template-columns:1fr 1.4fr 1fr; gap:12px; }
    .crm-status>div { display:flex; flex-direction:column; gap:7px; padding:13px 16px; border-left:3px solid #b7e96b; background:#f7f9f5; }
    .crm-status b,.context-boundary { color:#526447; font-family:'JetBrains Mono',monospace; font-size:13px; letter-spacing:.45px; }
    .crm-status span { color:#3e4941; font-size:15px; }
    .crm-footer { display:flex; justify-content:space-between; gap:18px; align-items:center; color:#4f5c50; font-size:14px; }
    .crm-footer small { color:#637056; font-family:'JetBrains Mono',monospace; font-size:12px; }
    .crm-context>img { height:588px; }
    .context-boundary { display:flex; justify-content:space-between; gap:20px; padding:16px 19px; border-radius:8px; background:#202722; color:#e8eee5; font-size:14px; }
    .context-in { color:#d5f087; }
    .context-out { color:#f0c98e; }
    .maturity-grid { display:grid; grid-template-columns:1fr 1fr 1fr; align-content:center; gap:17px; padding:60px 44px 118px; }
    .maturity-grid section { min-height:355px; padding:27px 24px; border:1px solid #dfe4df; border-radius:12px; background:#fff; }
    .maturity-grid section>span { color:#63794a; font-family:'JetBrains Mono',monospace; font-size:14px; font-weight:700; letter-spacing:.6px; }
    .maturity-grid h3 { margin:27px 0 0; color:#29312b; font-size:24px; line-height:1.82; }
    .maturity-limits { border-color:#bfd48f !important; background:#f7f9f1 !important; }
    .maturity-next { border-color:#e1e5db !important; background:#fbfcfa !important; }
    .maturity-label { position:absolute; right:48px; bottom:37px; margin:0; color:#64715e; font-family:'JetBrains Mono',monospace; font-size:14px; font-weight:700; letter-spacing:.75px; }
    .close-card { position:absolute; top:120px; left:116px; width:1670px; height:820px; display:flex; flex-direction:column; justify-content:center; padding:90px 130px; border-radius:18px; background:#202722; color:#f4f5f4; }
    .close-mark { display:grid; width:48px; height:48px; place-items:center; margin-bottom:31px; border:1px solid #b7e96b; border-radius:12px; color:#d5f087; font-family:'JetBrains Mono',monospace; font-size:22px; font-weight:700; }
    .close-card h2 { margin:0; font-size:68px; font-weight:700; letter-spacing:-2.5px; line-height:1.04; }
    .close-card h2 em { color:#d5f087; font-style:normal; }
    .close-rule { width:180px; height:3px; margin:30px 0 22px; background:#b7e96b; }
    .close-card p { max-width:800px; margin:0 0 65px; color:#d0d8d0; font-size:26px; line-height:1.45; }
    .close-card strong { color:#b6c0b6; font-family:'JetBrains Mono',monospace; font-size:16px; letter-spacing:1px; }
  </style>
  <div id="root" data-composition-id="${id}" data-width="${WIDTH}" data-height="${HEIGHT}" data-duration="${chapter.visualDuration}">
    <div class="scene-clip">
      <div id="${innerId}" class="scene-inner">
        ${branding}
        ${isClose ? '' : `<div class="rail"><p class="chapter">CHAPTER ${chapterNum} / ${chapterCount}</p><p class="eyebrow">${h(chapter.eyebrow)}</p><h1 class="heading">${h(chapter.heading)}</h1><ol class="points">${pointsMarkup(chapter)}</ol></div>`}
        ${panel}
        ${isClose ? `<div class="close-card"><div class="close-mark"><span>A</span></div><h2>Grounded answers.<br />Human support.<br /><em>Your control.</em></h2><div class="close-rule"></div><p>Start with one bot, one knowledge source, and a staging workspace.</p><strong>AILOOM · SELF-HOSTED AI CUSTOMER SUPPORT</strong></div>` : ''}
      </div>
    </div>
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    tl.fromTo('#${innerId}', { x: -42, opacity: 1 }, { x: 0, opacity: 1, duration: 0.62, ease: 'power3.out' }, 0.02);
    if (!${isClose}) tl.to('#${innerId}', { x: -42, opacity: 1, duration: 0.32, ease: 'power3.in' }, ${seconds(Math.max(0.7, chapter.visualDuration - 0.34))});
    window.__timelines = window.__timelines || {};
    window.__timelines['${id}'] = tl;
  </script>
</template>`;
};

const rootScenes = chapters
  .map((chapter) => {
    const id = `scene-${String(chapter.index + 1).padStart(2, '0')}`;
    return `<div id="${id}" class="clip" data-composition-id="${id}" data-composition-src="compositions/${id}.html" data-start="${chapter.visualStart}" data-duration="${chapter.visualDuration}" data-track-index="0" data-track-kind="graphics" data-width="${WIDTH}" data-height="${HEIGHT}"></div>`;
  })
  .join('\n');
const voiceClips = chapters
  .map(
    (chapter) =>
      `<audio id="voice-${chapter.index + 1}" class="clip" src="assets/voice/${chapter.id}.wav" data-start="${chapter.start}" data-duration="${chapter.voiceDuration}" data-track-index="1" data-volume="1" data-fade-in="0.08" data-fade-out="0.14"></audio>`,
  )
  .join('\n');
const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=${WIDTH}, height=${HEIGHT}" />
  <script src="assets/gsap.min.js"></script>
  <style>*{box-sizing:border-box}html,body{width:${WIDTH}px;height:${HEIGHT}px;margin:0;overflow:hidden;background:#f4f5f4}#root{position:relative;width:100%;height:100%;overflow:hidden;background:#f4f5f4;color:#202321;font-family:Montserrat,Arial,sans-serif}.top-progress{position:absolute;z-index:30;top:0;left:76px;width:1768px;height:3px;background:#dde2dc}.top-progress-fill{width:100%;height:100%;transform:scaleX(0);transform-origin:left;background:#b7e96b}</style>
</head>
<body>
  <div id="root" data-composition-id="main" data-start="0" data-duration="${totalDuration}" data-width="${WIDTH}" data-height="${HEIGHT}">
    ${rootScenes}
    <div class="top-progress"><div id="progress-fill" class="clip top-progress-fill" data-start="0" data-duration="${totalDuration}" data-track-index="2"></div></div>
    ${voiceClips}
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    tl.fromTo('#progress-fill', { scaleX: 0 }, { scaleX: 1, duration: ${totalDuration}, ease: 'none' }, 0);
    window.__timelines = window.__timelines || {};
    window.__timelines['main'] = tl;
  </script>
</body>
</html>
`;

for (const chapter of chapters) {
  writeFileSync(
    join(PROJECT, 'compositions', `scene-${String(chapter.index + 1).padStart(2, '0')}.html`),
    `${sceneHtml(chapter)}\n`,
  );
}
writeFileSync(join(PROJECT, 'index.html'), indexHtml);
writeFileSync(
  join(PROJECT, 'timeline.json'),
  `${JSON.stringify({ duration: totalDuration, chapters: chapters.map(({ id, heading, start, voiceDuration, duration, visualStart, visualDuration }) => ({ id, heading, start, voiceDuration, duration, visualStart, visualDuration })) }, null, 2)}\n`,
);
process.stdout.write(
  `Built ${chapters.length} scenes · ${totalDuration}s · voice ${audioMeta.total_duration_s}s\n`,
);
