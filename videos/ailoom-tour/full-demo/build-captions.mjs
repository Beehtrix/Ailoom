import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = dirname(fileURLToPath(import.meta.url));
const script = JSON.parse(readFileSync(join(project, 'script.json'), 'utf8'));
const meta = JSON.parse(readFileSync(join(project, 'audio_meta.json'), 'utf8'));
const recognizedCaptions = join(project, 'assets/voice/full-narration.vtt');
const destination = join(project, 'full-product-demo.en.vtt');
const normalizeTranscript = (text) =>
  text
    .replace(/\bAI Loom\b/gi, 'AiLoom')
    .replace(/\bGrok\b/g, 'Groq')
    .replace(/\bAlama\b/gi, 'Ollama')
    .replace(/\briddies\b/gi, 'Redis')
    .replace(/\bPG Vector\b/gi, 'pgvector')
    .replace(/\bOpen AI\b/gi, 'OpenAI')
    .replace(/\bPNPM\b/g, 'pnpm')
    .replace(/\ba\s+ES256GCM\b/gi, 'AES-256-GCM')
    .replace(/\bA E S two hundred fifty six G C M\b/gi, 'AES-256-GCM')
    .replace(/\ba right action\b/gi, 'a write action')
    .replace(/\bFor private app\b/gi, 'For a private app')
    .replace(/\bcontact scoped\b/gi, 'contact-scoped')
    .replace(/\bprovider specific\b/gi, 'provider-specific')
    .replace(/\bcontact only\b/gi, 'contact-only')
    .replace(/\blive tested\b/gi, 'live-tested')
    .replace(/\brecord success\b/gi, 'records success')
    .replace(/\byou signed webhooks\b/gi, 'use signed webhooks')
    .replace(/\bWorkspace settings, integrations\b/gi, 'Workspace Settings, Integrations')
    .replace(
      /CRM Live and OAuth verification also remains incomplete\./g,
      'CRM live-delivery and OAuth verification remain incomplete.',
    )
    .replace(/\breal time fan out\b/gi, 'real-time fan-out')
    .replace(/\brate limit state\b/gi, 'rate-limit state');
const wrapCaption = (text) => {
  const lines = [''];
  for (const word of text.split(/\s+/)) {
    const current = lines.at(-1);
    if (current && `${current} ${word}`.length > 42 && lines.length < 2) lines.push(word);
    else lines[lines.length - 1] = current ? `${current} ${word}` : word;
  }
  return lines.join('\n');
};
if (existsSync(recognizedCaptions)) {
  const captions = readFileSync(recognizedCaptions, 'utf8');
  if (!/^WEBVTT(?:\r?\n)/.test(captions) || !/\d{2}:\d{2}:\d{2}\.\d{3} --> /.test(captions)) {
    throw new Error('Local speech recognizer did not produce valid WebVTT captions');
  }
  const blocks = captions.trim().split(/\r?\n\s*\r?\n/);
  const normalized = blocks.map((block, index) => {
    if (index === 0) return block;
    const lines = block.split(/\r?\n/);
    const timingIndex = lines.findIndex((line) => /^\d{2}:\d{2}:\d{2}\.\d{3} --> /.test(line));
    if (timingIndex < 0) return block;
    const text = normalizeTranscript(
      lines
        .slice(timingIndex + 1)
        .join(' ')
        .trim(),
    );
    return [...lines.slice(0, timingIndex + 1), wrapCaption(text)].join('\n');
  });
  writeFileSync(destination, `${normalized.join('\n\n')}\n`);
  process.stdout.write(`Copied locally transcribed narration captions to ${destination}\n`);
  process.exit(0);
}
const voices = new Map(meta.voices.map((voice) => [voice.id, voice]));
const gap = 0.38;
const timestamp = (value) => {
  const ms = Math.max(0, Math.round(value * 1000));
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
};
const wrap = (words) => {
  const lines = [''];
  for (const word of words) {
    const current = lines.at(-1);
    if (current && `${current} ${word.text}`.length > 42 && lines.length < 2) lines.push(word.text);
    else lines[lines.length - 1] = current ? `${current} ${word.text}` : word.text;
  }
  return lines.join('\n');
};

let offset = 0;
let cueNumber = 1;
const cues = [];
for (const chapter of script.chapters) {
  const voice = voices.get(chapter.id);
  if (!voice?.duration_s) throw new Error(`Missing voice timing for ${chapter.id}`);
  const sourceWords = Array.isArray(voice.words) ? voice.words : [];
  const words = sourceWords.length
    ? sourceWords
        .map((word) => ({
          text: String(word.text).trim(),
          start: Number(word.start),
          end: Number(word.end),
        }))
        .filter((word) => word.text && Number.isFinite(word.start) && Number.isFinite(word.end))
    : chapter.narration
        .trim()
        .split(/\s+/)
        .map((text, index, all) => {
          const share = voice.duration_s / all.length;
          return { text, start: index * share, end: (index + 1) * share };
        });

  let group = [];
  const flush = () => {
    if (!group.length) return;
    const start = offset + Math.max(0, group[0].start);
    const end = Math.min(
      offset + voice.duration_s,
      offset + Math.max(group.at(-1).end, group[0].start + 0.45),
    );
    cues.push(`${cueNumber++}\n${timestamp(start)} --> ${timestamp(end)}\n${wrap(group)}\n`);
    group = [];
  };
  for (const word of words) {
    const nextChars =
      group.reduce((total, item) => total + item.text.length + 1, 0) + word.text.length;
    if (
      group.length >= 7 ||
      (group.length >= 3 && nextChars > 66) ||
      (group.length && word.start - group[0].start > 3.8)
    )
      flush();
    group.push(word);
    if (/[.!?]$/.test(word.text)) flush();
  }
  flush();
  offset += voice.duration_s + gap;
}

const output = `WEBVTT\n\n${cues.join('\n')}`;
writeFileSync(destination, output);
process.stdout.write(
  `Wrote ${cueNumber - 1} caption cues (${meta.voices.length} narration segments).\n`,
);
