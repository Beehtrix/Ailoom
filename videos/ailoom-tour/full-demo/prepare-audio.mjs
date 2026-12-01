import { readFileSync, writeFileSync } from 'node:fs';

const project = new URL('.', import.meta.url);
const script = JSON.parse(readFileSync(new URL('script.json', project), 'utf8'));
const request = {
  provider: script.voice.provider,
  voice: script.voice.id,
  lang: script.voice.language,
  speed: script.voice.speed,
  lines: script.chapters.map(({ id, narration }) => ({ id, text: narration })),
  bgm: { mode: 'none' },
};

writeFileSync(new URL('audio_request.json', project), `${JSON.stringify(request, null, 2)}\n`);
writeFileSync(
  new URL('SCRIPT.md', project),
  `# AiLoom: the complete product walkthrough\n\n` +
    `Narrator: Kokoro \`${script.voice.id}\` · speed ${script.voice.speed}\n\n` +
    script.chapters
      .map(
        (chapter, index) =>
          `## ${String(index + 1).padStart(2, '0')} · ${chapter.heading}\n\n` +
          `**Visual:** ${chapter.eyebrow}.\n\n${chapter.narration}\n`,
      )
      .join('\n'),
);

process.stdout.write(`Prepared ${request.lines.length} narration chapters.\n`);
