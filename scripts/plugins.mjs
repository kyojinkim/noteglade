// Puts the official plugins for formulas and the hand-drawn look, and what they import, in one file that a web view can run.
// The builds of both apps run it, so their versions are always those in package.json.
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
await build({
  stdin: { contents: "import { math } from '@mermaid-js/plugin-math'; import { handDrawn } from '@mermaid-js/plugin-hand-drawn'; globalThis.plugins = [math, handDrawn];", resolveDir: root },
  outfile: root + 'modules/reader/build/plugins.js',
  bundle: true, minify: true, format: 'iife', legalComments: 'none', logLevel: 'warning',
});
