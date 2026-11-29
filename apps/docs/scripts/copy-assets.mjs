// SPDX-License-Identifier: AGPL-3.0-only
// Copies the architecture diagrams from the repository's docs/assets into the docs site,
// so docs/assets stays the single source of truth (run automatically before dev/build).
import { cpSync, copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const from = join(here, '../../../docs/assets');
const to = join(here, '../public/assets');
const tour = join(here, '../../../videos/ailoom-tour');

rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
const svgs = readdirSync(from).filter((f) => f.endsWith('.svg'));
for (const f of svgs) cpSync(join(from, f), join(to, f));
const showcaseFiles = readdirSync(from).filter((f) => /^screenshot-showcase-.*\.png$/.test(f));
for (const f of showcaseFiles) cpSync(join(from, f), join(to, f));
const videos = readdirSync(join(tour, 'assets')).filter((f) => /^showcase-.*\.mp4$/.test(f));
for (const f of videos) copyFileSync(join(tour, 'assets', f), join(to, f));
copyFileSync(join(tour, 'renders', 'ailoom-product-tour.mp4'), join(to, 'ailoom-product-tour.mp4'));
copyFileSync(join(from, 'ailoom-tour-poster.png'), join(to, 'ailoom-tour-poster.png'));
// eslint-disable-next-line no-console
console.log(
  `copy-assets: ${svgs.length} diagrams, ${showcaseFiles.length} screenshots, and ${videos.length + 1} videos copied`,
);
