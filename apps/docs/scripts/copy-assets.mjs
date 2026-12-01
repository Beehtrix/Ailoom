// SPDX-License-Identifier: AGPL-3.0-only
// Copies the architecture diagrams from the repository's docs/assets into the docs site,
// so docs/assets stays the single source of truth (run automatically before dev/build).
import { cpSync, copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const from = join(here, '../../../docs/assets');
const to = join(here, '../public/assets');
const tour = join(here, '../../../videos/ailoom-tour');
const fullDemo = join(tour, 'full-demo');
const workflowVideos = join(tour, 'renders/workflows');
const workflowSources = join(tour, 'workflows');
const workflowManifest = JSON.parse(readFileSync(join(workflowSources, 'manifest.json'), 'utf8'));

rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
const svgs = readdirSync(from).filter((f) => f.endsWith('.svg'));
for (const f of svgs) cpSync(join(from, f), join(to, f));
const showcaseFiles = readdirSync(from).filter((f) => /^screenshot-showcase-.*\.png$/.test(f));
for (const f of showcaseFiles) cpSync(join(from, f), join(to, f));
copyFileSync(join(tour, 'renders', 'ailoom-product-tour.mp4'), join(to, 'ailoom-product-tour.mp4'));
copyFileSync(join(from, 'ailoom-tour-poster.png'), join(to, 'ailoom-tour-poster.png'));
copyFileSync(join(fullDemo, 'renders', 'full-product-demo.mp4'), join(to, 'full-product-demo.mp4'));
copyFileSync(join(fullDemo, 'full-product-demo.en.vtt'), join(to, 'full-product-demo.en.vtt'));
copyFileSync(join(from, 'full-product-demo-poster.jpg'), join(to, 'full-product-demo-poster.jpg'));
for (const { slug } of workflowManifest.videos) {
  copyFileSync(join(workflowVideos, `${slug}.mp4`), join(to, `workflow-${slug}.mp4`));
  copyFileSync(join(workflowSources, `${slug}.en.vtt`), join(to, `workflow-${slug}.en.vtt`));
  copyFileSync(join(from, `workflow-${slug}-poster.jpg`), join(to, `workflow-${slug}-poster.jpg`));
}
// eslint-disable-next-line no-console
console.log(
  `copy-assets: ${svgs.length} diagrams, ${showcaseFiles.length} screenshots, and ${workflowManifest.videos.length + 2} narrated videos copied`,
);
