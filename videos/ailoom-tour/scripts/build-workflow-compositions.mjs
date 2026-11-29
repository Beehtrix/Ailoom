import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = join(PROJECT_ROOT, 'workflows', 'manifest.json');
const DURATIONS_PATH = join(PROJECT_ROOT, 'workflows', 'durations.json');
const INDEX_PATH = join(PROJECT_ROOT, 'index.html');
const FRAME_WIDTH = 1920;
const FRAME_HEIGHT = 1080;
const TRANSITION_SECONDS = 0.42;
const OUTRO_SECONDS = 3.2;
const FIRST_WORKFLOW_START = 80;

const escapeHtml = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const seconds = (value) => Number(value.toFixed(3));
const wordCount = (value) => value.trim().split(/\s+/).length;

const splitSentences = (script) => {
  const sentences = script.match(/[^.!?]+[.!?]+/g) ?? [];
  return sentences.map((sentence) => sentence.trim());
};

const getBeatTiming = (beats, sentences, voiceDuration) => {
  const sentenceNumbers = sentences.map((_, index) => index + 1);
  const assignedSentences = beats.flatMap((beat) => beat.sentences).sort((a, b) => a - b);

  if (
    assignedSentences.length !== sentenceNumbers.length ||
    assignedSentences.some((value, index) => value !== sentenceNumbers[index])
  ) {
    throw new Error('Every narration sentence must be assigned to exactly one visual beat.');
  }

  const weights = beats.map((beat) =>
    beat.sentences.reduce((count, number) => count + wordCount(sentences[number - 1]), 0),
  );
  const totalWeight = weights.reduce((total, weight) => total + weight, 0);
  let cumulativeWeight = 0;

  return beats.map((beat, index) => {
    const rawStart = (cumulativeWeight / totalWeight) * voiceDuration;
    cumulativeWeight += weights[index];
    const rawEnd = (cumulativeWeight / totalWeight) * voiceDuration;
    const start = Math.max(0, rawStart - (index === 0 ? 0 : TRANSITION_SECONDS / 2));
    const end = Math.min(
      voiceDuration,
      rawEnd + (index === beats.length - 1 ? 0 : TRANSITION_SECONDS / 2),
    );

    return {
      ...beat,
      index,
      start: seconds(start),
      end: seconds(end),
      duration: seconds(end - start),
    };
  });
};

const renderCodeContent = (beat) => `
  <p class="code-title">${escapeHtml(beat.window)}</p>
  <pre><code>${beat.code.map((line) => escapeHtml(line)).join('\n')}</code></pre>`;

const renderScreen = (beat, sourceDuration) => {
  const baseAttributes = `id="screen-${beat.index}" class="clip screen-media" data-start="0" data-track-index="0"`;

  if (beat.kind === 'image' || beat.kind === 'diagram') {
    return `
  <img ${baseAttributes} src="assets/workflows/${beat.asset}" alt="" data-duration="${beat.duration}"${beat.kind === 'diagram' ? ' data-diagram="true"' : ''} />`;
  }

  if (beat.kind === 'video') {
    const mediaDuration = Math.min(beat.duration, sourceDuration);
    const fallbackStart = seconds(Math.max(0, mediaDuration - TRANSITION_SECONDS / 2));
    const fallbackDuration = seconds(Math.max(0.01, beat.duration - fallbackStart));
    const fallbackMarkup = `
  <img
    id="screen-hold-${beat.index}"
    class="clip screen-media screen-hold"
    src="assets/workflows/last-${beat.asset.replace(/\.mp4$/, '.png')}"
    alt=""
    data-start="${fallbackStart}"
    data-duration="${fallbackDuration}"
    data-track-index="1"
  />`;

    return `${fallbackMarkup}
  <video
    ${baseAttributes}
    src="assets/${escapeHtml(beat.asset)}"
    muted
    playsinline
    preload="auto"
    data-hf-media-start-basis="local"
    data-duration="${seconds(mediaDuration)}"
  ></video>`;
  }

  if (beat.kind === 'code') {
    return `
  <section ${baseAttributes.replace('screen-media', 'screen-code')} data-duration="${beat.duration}">
${renderCodeContent(beat)}
  </section>`;
  }

  throw new Error(`Unsupported visual type: ${beat.kind}`);
};

const renderBeatComposition = (video, beat, rootDuration, sourceDuration) => {
  const compositionId = `${video.slug}-beat-${String(beat.index + 1).padStart(2, '0')}`;
  const exitAt = seconds(Math.max(0, rootDuration - TRANSITION_SECONDS));
  const holdStart =
    beat.kind === 'video'
      ? seconds(Math.max(0, Math.min(beat.duration, sourceDuration) - TRANSITION_SECONDS / 2))
      : null;
  const entranceX = beat.index % 2 === 0 ? 34 : -34;
  const entranceY = beat.index % 3 === 2 ? 22 : 0;
  const copyEntranceDelay = beat.index === 0 ? 0 : 0.5;
  const entranceMask =
    beat.kind === 'code'
      ? 'inset(0 0 100% 0)'
      : beat.index % 2
        ? 'inset(0 100% 0 0)'
        : 'inset(0 0 0 100%)';

  return `<template>
  <style>
    #root { position: absolute; inset: 0; overflow: hidden; background: transparent; color: #202321; font-family: Inter, ui-sans-serif, sans-serif; }
    .screen-media, .screen-code { position: absolute; top: 116px; left: 460px; width: 1370px; height: 860px; overflow: hidden; border: 1px solid #d9ddda; border-radius: 14px; background: #fff; box-shadow: 0 22px 58px rgb(32 35 33 / 10%); opacity: 0; }
    .screen-media { display: block; object-fit: contain; }
    .screen-media[data-diagram="true"] { padding: 45px; }
    .screen-hold { z-index: 1; }
    .screen-code { padding: 52px; background: #171c19; color: #e3ebe4; }
    .code-title { margin: 0; color: #a9b5ab; font-size: 17px; }
    .screen-code pre { margin: 38px 0 0; font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 25px; line-height: 1.75; white-space: pre-wrap; overflow-wrap: anywhere; }
    .copy-block { position: absolute; top: 262px; left: 94px; width: 320px; }
    .copy-eyebrow { margin: 0 0 18px; color: #5c7a28; font-size: 14px; font-weight: 700; letter-spacing: 1.35px; line-height: 1.25; text-transform: uppercase; }
    .copy-heading { margin: 0; color: #202321; font-size: 55px; font-weight: 700; letter-spacing: -2px; line-height: 1.03; }
    .copy-description { margin: 24px 0 0; color: #515954; font-size: 27px; letter-spacing: -0.25px; line-height: 1.38; }
  </style>
  <div id="root" data-composition-id="${compositionId}" data-width="${FRAME_WIDTH}" data-height="${FRAME_HEIGHT}" data-duration="${rootDuration}">
${renderScreen(beat, sourceDuration)}
    <section id="copy-block" class="clip copy-block" data-start="0" data-duration="${rootDuration}" data-track-index="2">
      <p id="copy-eyebrow" class="copy-eyebrow">${escapeHtml(beat.eyebrow)}</p>
      <h1 id="copy-heading" class="copy-heading">${escapeHtml(beat.heading)}</h1>
      <p id="copy-description" class="copy-description">${escapeHtml(beat.copy)}</p>
    </section>
  </div>
  <script>
    const timeline = gsap.timeline({ paused: true });
    timeline.fromTo('#screen-${beat.index}', { x: ${entranceX}, y: ${entranceY}, opacity: 0, clipPath: '${entranceMask}' }, { x: 0, y: 0, opacity: 1, clipPath: 'inset(0 0 0 0)', duration: 0.62, ease: 'power3.out' }, 0.05);
    timeline.fromTo('#copy-eyebrow', { opacity: 0, y: 7 }, { opacity: 1, y: 0, duration: 0.25, ease: 'power3.out' }, ${seconds(0.12 + copyEntranceDelay)});
    timeline.fromTo('#copy-heading', { clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)', duration: 0.38, ease: 'power2.out' }, ${seconds(0.22 + copyEntranceDelay)});
    timeline.fromTo('#copy-description', { opacity: 0, x: ${beat.index % 2 ? 10 : -10} }, { opacity: 1, x: 0, duration: 0.34, ease: 'power2.out' }, ${seconds(0.48 + copyEntranceDelay)});
${holdStart === null ? '' : `    timeline.fromTo('#screen-hold-${beat.index}', { opacity: 0 }, { opacity: 1, duration: 0.3, ease: 'power2.out' }, ${holdStart});\n`}
    timeline.to('#screen-${beat.index}', { opacity: 0, duration: ${TRANSITION_SECONDS}, ease: 'power2.in' }, ${exitAt});
    timeline.to('#copy-block', { opacity: 0, x: -8, duration: ${TRANSITION_SECONDS}, ease: 'power2.in' }, ${exitAt});
    window.__timelines['${compositionId}'] = timeline;
  </script>
</template>
`;
};

const renderOutroComposition = () => `<template>
  <style>
    #root { position: absolute; inset: 0; overflow: hidden; background: #f4f5f4; color: #202321; font-family: Inter, ui-sans-serif, sans-serif; }
    #outro-card { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: center; padding: 0 160px; background: #f4f5f4; opacity: 0; }
    #outro-kicker { margin: 0 0 24px; color: #6d902f; font-size: 18px; font-weight: 700; letter-spacing: 1.7px; text-transform: uppercase; }
    #outro-title { max-width: 1240px; margin: 0; color: #202321; font-size: 76px; font-weight: 700; letter-spacing: -3px; line-height: 1.05; }
    #outro-url { margin: 30px 0 0; color: #515954; font-size: 28px; line-height: 1.4; }
  </style>
  <div id="root" data-composition-id="workflow-outro" data-width="${FRAME_WIDTH}" data-height="${FRAME_HEIGHT}" data-duration="${OUTRO_SECONDS}">
    <section id="outro-card" class="clip" data-start="0" data-duration="${OUTRO_SECONDS}">
      <p id="outro-kicker">AiLoom · Product walkthrough</p>
      <h1 id="outro-title">Grounded support, with your team in control.</h1>
      <p id="outro-url">li4nee.github.io/Ailoom/getting-started/</p>
    </section>
  </div>
  <script>
    const timeline = gsap.timeline({ paused: true });
    timeline.fromTo('#outro-card', { opacity: 0, y: 22 }, { opacity: 1, y: 0, duration: 0.58, ease: 'power3.out' }, 0.04);
    window.__timelines['workflow-outro'] = timeline;
  </script>
</template>
`;

const renderWorkflowComposition = (video, beats, voiceDuration) => {
  const rootDuration = seconds(voiceDuration + OUTRO_SECONDS);
  const outroStart = seconds(voiceDuration - TRANSITION_SECONDS / 2);
  const beatHosts = beats
    .map((beat) => {
      const sceneId = `${video.slug}-beat-${String(beat.index + 1).padStart(2, '0')}`;

      return `    <div id="${sceneId}" data-composition-id="${sceneId}" data-composition-src="compositions/workflow-scenes/${sceneId}.html" data-start="${beat.start}" data-duration="${beat.duration}" data-track-index="${beat.index % 2}" data-track-kind="graphics" data-width="${FRAME_WIDTH}" data-height="${FRAME_HEIGHT}"></div>`;
    })
    .join('\n');

  return `<template>
  <style>
    #root { position: absolute; inset: 0; overflow: hidden; background: #f4f5f4; }
    .brand { position: absolute; z-index: 20; top: 72px; left: 94px; display: flex; align-items: center; gap: 13px; font-family: Inter, ui-sans-serif, sans-serif; font-size: 18px; font-weight: 700; letter-spacing: -0.3px; }
    .brand-mark { display: grid; width: 34px; height: 34px; place-items: center; border-radius: 11px; background: #202321; color: #d6f48a; font-size: 12px; letter-spacing: -0.5px; }
    .brand-divider { width: 1px; height: 20px; margin: 0 5px; background: #cbd1cb; }
    .brand-caption { color: #657069; font-size: 12px; font-weight: 700; letter-spacing: 1.5px; text-transform: uppercase; }
  </style>
  <div id="root" data-composition-id="${video.slug}" data-width="${FRAME_WIDTH}" data-height="${FRAME_HEIGHT}" data-duration="${rootDuration}">
    <header id="workflow-brand" class="clip brand" data-start="0" data-duration="${outroStart}" data-track-index="10" aria-hidden="true"><span class="brand-mark">AL</span><span>AiLoom</span><span class="brand-divider"></span><span class="brand-caption">Product walkthrough</span></header>
${beatHosts}
    <audio id="narration-${video.slug}" class="clip" src="assets/voice/workflows/${video.slug}.wav" data-start="0" data-duration="${seconds(voiceDuration)}" data-track-index="8" data-volume="1" data-fade-in="0.35" data-fade-out="0.65"></audio>
    <div id="${video.slug}-outro" data-composition-id="workflow-outro" data-composition-src="compositions/workflow-scenes/outro.html" data-start="${outroStart}" data-duration="${OUTRO_SECONDS}" data-track-index="9" data-track-kind="graphics" data-width="${FRAME_WIDTH}" data-height="${FRAME_HEIGHT}"></div>
  </div>
  <script>
    const timeline = gsap.timeline({ paused: true });
    timeline.to('#workflow-brand', { opacity: 0, duration: ${TRANSITION_SECONDS}, ease: 'power2.in' }, ${seconds(Math.max(0, outroStart - TRANSITION_SECONDS))});
    window.__timelines = window.__timelines || {};
    window.__timelines['${video.slug}'] = timeline;
  </script>
</template>
`;
};

const renderStandaloneWorkflow = (composition) => {
  const content = composition.replace(/^<template>\s*/, '').replace(/\s*<\/template>\s*$/, '');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1920, height=1080" />
    <script src="assets/workflows/gsap.min.js"></script>
    <style>
      * { box-sizing: border-box; }
      html, body { width: ${FRAME_WIDTH}px; height: ${FRAME_HEIGHT}px; margin: 0; overflow: hidden; background: #f4f5f4; }
    </style>
  </head>
  <body>
${content}
  </body>
</html>
`;
};

const writeStandaloneRenderInput = (video, composition) => {
  const renderDir = join(PROJECT_ROOT, '.hyperframes', 'render-projects', video.slug);
  mkdirSync(renderDir, { recursive: true });
  cpSync(join(PROJECT_ROOT, 'assets'), join(renderDir, 'assets'), { recursive: true });
  cpSync(
    join(PROJECT_ROOT, 'compositions', 'workflow-scenes'),
    join(renderDir, 'compositions', 'workflow-scenes'),
    { recursive: true },
  );
  writeFileSync(join(renderDir, 'index.html'), renderStandaloneWorkflow(composition));
};

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
const durations = JSON.parse(readFileSync(DURATIONS_PATH, 'utf8'));
const compositionsDir = join(PROJECT_ROOT, 'compositions', 'workflows');
const scenesDir = join(PROJECT_ROOT, 'compositions', 'workflow-scenes');
const renderProjectsDir = join(PROJECT_ROOT, '.hyperframes', 'render-projects');
rmSync(renderProjectsDir, { recursive: true, force: true });
mkdirSync(compositionsDir, { recursive: true });
mkdirSync(scenesDir, { recursive: true });

let workflowStart = FIRST_WORKFLOW_START;
const indexHosts = [];
const renderEntries = [];

for (const video of manifest.videos) {
  const script = readFileSync(join(PROJECT_ROOT, 'workflows', `${video.slug}.txt`), 'utf8').trim();
  const sentences = splitSentences(script);
  const voiceDuration = durations.voice[video.slug];
  if (!voiceDuration) throw new Error(`Missing narration duration for ${video.slug}.`);

  const beats = getBeatTiming(video.beats, sentences, voiceDuration);
  for (const beat of beats) {
    const sourceDuration = beat.kind === 'video' ? durations.video[beat.asset] : undefined;
    if (beat.kind === 'video' && !sourceDuration)
      throw new Error(`Missing video duration for ${beat.asset}.`);
    writeFileSync(
      join(scenesDir, `${video.slug}-beat-${String(beat.index + 1).padStart(2, '0')}.html`),
      renderBeatComposition(video, beat, beat.duration, sourceDuration),
    );
  }

  const rootDuration = seconds(voiceDuration + OUTRO_SECONDS);
  const workflowComposition = renderWorkflowComposition(video, beats, voiceDuration);
  writeFileSync(join(compositionsDir, `${video.slug}.html`), workflowComposition);
  renderEntries.push({ video, composition: workflowComposition });
  indexHosts.push(
    `      <div id="${video.slug}" data-composition-id="${video.slug}" data-composition-src="compositions/workflows/${video.slug}.html" data-start="${seconds(workflowStart)}" data-duration="${rootDuration}" data-track-index="0" data-track-kind="graphics" data-width="${FRAME_WIDTH}" data-height="${FRAME_HEIGHT}"></div>`,
  );
  process.stdout.write(
    `${video.slug}: ${seconds(voiceDuration)}s narration, ${beats.length} visual beats\n`,
  );
  workflowStart += rootDuration;
}

writeFileSync(join(scenesDir, 'outro.html'), renderOutroComposition());
for (const { video, composition } of renderEntries) {
  writeStandaloneRenderInput(video, composition);
}

const currentIndex = readFileSync(INDEX_PATH, 'utf8');
const marker = '      <!-- WORKFLOW SHOWCASES -->';
if (!currentIndex.includes(marker))
  throw new Error(`Add the workflow host marker to ${INDEX_PATH} before building.`);
const totalDuration = seconds(workflowStart);
const workflowIds = manifest.videos.map(({ slug }) => slug).join('|');
const hostsRemoved = currentIndex.replace(
  new RegExp(`^\\s*<div id="(?:${workflowIds})"[^>]*><\\/div>\\r?\\n?`, 'gm'),
  '',
);
const updatedIndex = hostsRemoved
  .replace(
    /(id="root"\s+data-composition-id="main"\s+data-start="0"\s+data-duration=")[0-9.]+"/,
    `$1${totalDuration}"`,
  )
  .replace(marker, `${indexHosts.join('\n')}\n${marker}`);
if (!updatedIndex.includes(`data-duration="${totalDuration}"`) || !updatedIndex.includes(marker)) {
  throw new Error(`Could not update the root duration or workflow host marker in ${INDEX_PATH}.`);
}
writeFileSync(INDEX_PATH, updatedIndex);
process.stdout.write(`index: ${totalDuration}s total series duration\n`);
