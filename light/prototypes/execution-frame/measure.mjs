// Measures what the execution frame costs against an in-page worker, with a
// worker that echoes (bench/packs/echo/echo.js): the first reply after
// start, a ping's round trip (what one LSP request pays), a burst of 1000
// messages from the worker (a program's output, unbatched), and a 32 MB
// ArrayBuffer sent and returned by transfer. Starts its own servers: the
// host page on 127.0.0.1:8105 (light/serve.py: COOP and COEP) and a run site
// on localhost:8106 (serve-run.py), two sites.
//
//   node measure.mjs        (light/app and light/frame installed, frame built)
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '../../frame/package.json'));
const { build } = require('esbuild');
const { chromium } = createRequire(join(here, '../../app/package.json'))('playwright-core');

const bench = join(here, 'bench');
await build({ entryPoints: [join(bench, 'bench.ts')], outfile: join(bench, 'bench.js'), bundle: true, format: 'esm', target: 'es2022', logLevel: 'warning' });

const HOST = 'http://127.0.0.1:8105';
// RUN_HOST=127.0.0.1 puts the run site on the host's site: the same-process control.
const RUN = `http://${process.env.RUN_HOST ?? 'localhost'}:8106/`;
const servers = [
	spawn('python3', [join(here, '../../serve.py'), bench, '--port', '8105'], { stdio: 'ignore' }),
	spawn('python3', [join(here, 'serve-run.py'), '--port', '8106', '--hosts', HOST, '--packs', join(bench, 'packs')], { stdio: 'ignore' }),
];
await new Promise((r) => setTimeout(r, 800));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium' });
try {
	const page = await browser.newPage();
	page.on('pageerror', (e) => console.error('page error:', e.message));
	await page.goto(`${HOST}/bench.html`);
	await page.waitForFunction(() => document.title === 'ready');
	console.log(`host isolated: ${await page.evaluate(() => globalThis.bench.isolated)}`);
	const rows = [];
	// Interleaved, three rounds each, so neither kind gets the warm-up.
	for (let round = 0; round < 3; round++) for (const kind of ['in-page', 'frame']) rows.push(await page.evaluate(([k, r]) => globalThis.bench.measure(k, r), [kind, RUN]));
	const f = (n) => n.toFixed(2).padStart(7);
	console.log('kind      first   ping  ping p90  burst1000 chunked  32MB  detached intact');
	for (const r of rows) console.log(`${r.kind.padEnd(8)} ${f(r.firstReply)} ${f(r.ping)} ${f(r.pingP90)} ${f(r.burst)} ${f(r.chunked)} ${f(r.bytes32MB)}  ${r.detached}     ${r.intact}`);
} finally {
	await browser.close();
	for (const s of servers) s.kill();
}
