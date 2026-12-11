/**
 * Bundles the extension sources into plain IIFE files that Chrome can load.
 * Run with `npm run extension:build`; the output lives in extension/js/ and is
 * committed so “Load unpacked” works on a fresh clone without a build step.
 */
import { build } from 'esbuild';
import { rm, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (name) => path.join(root, 'extension', 'src', `${name}.ts`);
const outdir = path.join(root, 'extension', 'js');

await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });

await build({
  entryPoints: {
    background: src('background'),
    content: src('content'),
    popup: src('popup'),
    bridge: src('bridge'),
  },
  outdir,
  bundle: true,
  format: 'iife',
  target: ['chrome110'],
  logLevel: 'info',
  sourcemap: false,
  minify: false,
});

console.log('Extension bundles written to extension/js/');
