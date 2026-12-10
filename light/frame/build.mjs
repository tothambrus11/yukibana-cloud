// Builds the execution frame into dist/: index.html and frame.js (main.ts),
// bundled with the protocol code it imports. The bootstrap (bootstrap.ts) is
// bundled too and built into frame.js as text, which the frame starts every
// worker from as a blob: a worker's start then fetches nothing but the
// worker's own module, one round trip fewer on every run.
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
const bootstrap = await build({ ...common, sourcemap: false, entryPoints: [join(here, 'bootstrap.ts')], write: false });
const source = bootstrap.outputFiles[0].text;
await build({ ...common, entryPoints: [join(here, 'main.ts')], outfile: join(out, 'frame.js'), define: { BOOTSTRAP_SOURCE: JSON.stringify(source) } });
copyFileSync(join(here, 'index.html'), join(out, 'index.html'));
