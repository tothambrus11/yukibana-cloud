// Builds the execution frame into dist/: index.html, frame.js (main.ts) and
// bootstrap.js (bootstrap.ts), each bundled with the protocol code it
// imports, so the run site serves three static files beside its packs.
//
//   node build.mjs            (pnpm install --filter . first)
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'dist');
mkdirSync(out, { recursive: true });
const common = { bundle: true, format: 'esm', target: 'es2022', sourcemap: true, logLevel: 'warning' };
await build({ ...common, entryPoints: [join(here, 'main.ts')], outfile: join(out, 'frame.js') });
await build({ ...common, entryPoints: [join(here, 'bootstrap.ts')], outfile: join(out, 'bootstrap.js') });
copyFileSync(join(here, 'index.html'), join(out, 'index.html'));
