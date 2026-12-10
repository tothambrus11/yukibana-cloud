// Checks what the app's e2e does not: that with a build whose VITE_RUN_SITE
// is another site, a program runs on the run site, reads stdin through the
// frame, cannot read the app's storage, and that every pack file comes from
// the run site.
//
//   (in light/app) VITE_RUN_SITE=http://localhost:8103/ pnpm run build
//   python3 serve-run.py --port 8103 --hosts http://127.0.0.1:8104 &
//   python3 ../../serve.py ../../app/build --port 8104 &
//   node check.mjs
import { createRequire } from 'node:module';

// The app's Playwright (light/app: pnpm install), as its tests use it.
const { chromium } = createRequire(new URL('../../app/package.json', import.meta.url))('playwright-core');

const APP = process.env.APP ?? 'http://127.0.0.1:8104';
const RUN = process.env.RUN ?? 'http://localhost:8103';
const PROGRAM = `
console.log('origin ' + self.location.origin);
console.log('isolated ' + self.crossOriginIsolated);
const name = prompt('name?');
console.log('hello ' + name);
let storage;
try { storage = typeof localStorage === 'undefined' ? 'none' : String(localStorage.getItem('yk-secret')); } catch (e) { storage = 'threw'; }
console.log('storage ' + storage);
const read = await fetch(${JSON.stringify(APP + '/')}, { credentials: 'include' }).then((r) => 'readable ' + r.status, (e) => 'unreadable');
console.log('app ' + read);
`;

const failures = [];
const check = (ok, what) => {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
	if (!ok) failures.push(what);
};

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium' });
try {
	const page = await browser.newPage({ viewport: { width: 1400, height: 850 } });
	const requests = [];
	page.context().on('request', (r) => requests.push(r.url()));
	await page.goto(`${APP}/?trace`);
	await page.evaluate(() => {
		localStorage.clear();
		localStorage.setItem('yk-secret', 'teacher-token');
	});
	await page.reload();
	check(await page.evaluate(() => crossOriginIsolated), 'the app is cross-origin isolated');
	// The language picker, as tests/ui.mjs drives it.
	const { choose, LANGUAGE_PICKER } = await import('../../app/tests/ui.mjs');
	await choose(page, LANGUAGE_PICKER, 'javascript');
	await page.locator('footer .state').filter({ hasNotText: /Starting|Loading|stopped/ }).waitFor({ timeout: 120_000 });
	await page.evaluate((text) => globalThis.monaco.editor.getModels().find((m) => m.uri.path === '/workspace/main.js')?.setValue(text), PROGRAM);
	await page.locator('header button.run').click();
	const field = page.locator('.terminal input');
	await field.waitFor();
	await page.waitForFunction(() => document.querySelector('.terminal input')?.getAttribute('placeholder')?.includes('waiting'), null, { timeout: 30_000 });
	await field.fill('Ada');
	await field.press('Enter');
	await page.locator('.terminal .status').filter({ hasText: /Exited|Stopped/ }).waitFor({ timeout: 60_000 });
	const shown = (await page.locator('.terminal pre').textContent()) ?? '';
	console.log(shown.trim().split('\n').map((l) => `     | ${l}`).join('\n'));
	check(shown.includes(`origin ${RUN}`), `the program runs on the run site (${RUN})`);
	check(shown.includes('isolated true'), 'the program is cross-origin isolated in the frame');
	check(shown.includes('hello Ada'), 'prompt() reads the line typed in the terminal (stdin through the frame)');
	check(shown.includes('storage none'), "the program has no localStorage, so none of the app's");
	check(shown.includes('app unreadable'), "the program cannot read the app's pages");
	const packs = requests.filter((u) => u.includes('/packs/'));
	const onApp = packs.filter((u) => u.startsWith(APP));
	check(packs.length > 0 && onApp.length === 0, `every pack file comes from the run site (${packs.length} requests, ${onApp.length} to the app: ${onApp.slice(0, 3).join(', ')})`);
	check(!requests.some((u) => u.endsWith('/bootstrap.js')), 'a worker start fetches no bootstrap: it is a blob built into frame.js');
} finally {
	await browser.close();
}
if (failures.length) {
	console.error(`\n${failures.length} check(s) failed`);
	process.exit(1);
}
console.log('\nall checks passed');
