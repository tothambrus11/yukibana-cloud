// What a person waits for, in the real app with the JavaScript pack, for a
// build with in-page workers against one with the execution frame:
//
// * server: from choosing JavaScript (first visit, empty caches) and from a
//   reload (second visit) until the language server is running;
// * run: from pressing Run to the first output and to the exit, the first
//   run of the page and the runs after it;
// * completion, hover: from asking to the widget showing the server's answer;
// * diagnostics: from an edit to the server's marker, and to its removal.
//
// Every time is taken in the page (performance.now, MutationObserver,
// Monaco's marker events), not by polling from Playwright.
//
//   node latency.mjs <label>=<app URL> ...      (each build served already)
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../../app/package.json', import.meta.url))('playwright-core');

const targets = process.argv.slice(2).map((a) => {
	const [label, url] = a.split('=');
	return { label, url };
});
const ROUNDS = Number(process.env.ROUNDS ?? 3);

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Resolves, in the page, with the ms from `start()` until `done()` holds, watching the DOM. */
const timeUntil = (page, start, done, timeoutMs = 60_000) =>
	page.evaluate(
		([start, done, timeoutMs]) =>
			new Promise((resolve, reject) => {
				const isDone = new Function(`return (${done})()`);
				const t0 = performance.now();
				const observer = new MutationObserver(() => {
					if (isDone()) finish();
				});
				const timer = setTimeout(() => {
					observer.disconnect();
					reject(new Error(`timed out: ${done}`));
				}, timeoutMs);
				const finish = () => {
					observer.disconnect();
					clearTimeout(timer);
					resolve(performance.now() - t0);
				};
				observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
				new Function(`return (${start})()`)();
				if (isDone()) finish();
			}),
		[start.toString(), done.toString(), timeoutMs],
	);

async function measure({ label, url }) {
	const context = await browser.newContext({ viewport: { width: 1400, height: 850 } });
	const page = await context.newPage();
	const out = { label };
	await page.goto(`${url}/?trace`);
	await page.evaluate(() => localStorage.clear());
	await page.reload();
	await page.waitForFunction(() => globalThis.monaco !== undefined);

	// First visit: choose JavaScript, wait for its server.
	const { choose, LANGUAGE_PICKER } = await import('../../app/tests/ui.mjs');
	const picked = Date.now();
	await choose(page, LANGUAGE_PICKER, 'javascript');
	await page.locator('footer .state').filter({ hasText: /TypeScript/ }).waitFor({ timeout: 120_000 });
	out.serverFirst = Date.now() - picked;

	// Second visit: reload; the language is remembered. From the navigation's start, in the page.
	await page.reload({ waitUntil: 'commit' });
	out.serverReload = await page.evaluate(
		() =>
			new Promise((resolve) => {
				const ready = () => /TypeScript/.test(document.querySelector('footer .state')?.textContent ?? '');
				if (ready()) return resolve(performance.now());
				const observer = new MutationObserver(() => {
					if (ready()) {
						observer.disconnect();
						resolve(performance.now());
					}
				});
				observer.observe(document, { subtree: true, childList: true, characterData: true });
			}),
	);
	await page.waitForTimeout(1500);

	// Runs: the first of the page, then warm ones. Each prints its own token, so
	// the time is to this run's output, not to the last run's still shown.
	await page.evaluate(() => {
		globalThis.ykMain = globalThis.monaco.editor.getModels().find((m) => m.uri.path === '/workspace/main.js');
		globalThis.ykMainSample = globalThis.ykMain.getValue();
	});
	const runTimes = [];
	for (let i = 0; i < 1 + 2 * ROUNDS; i++) {
		await page.evaluate((i) => {
			globalThis.ykToken = `run-token-${i}`;
			globalThis.ykMain.setValue(`${globalThis.ykMainSample}\nconsole.log('run-token-${i}');\n`);
		}, i);
		await page.waitForTimeout(300);
		runTimes.push(
			await timeUntil(
				page,
				() => document.querySelector('header button.run').click(),
				() => (document.querySelector('.terminal pre')?.textContent ?? '').includes(globalThis.ykToken),
			),
		);
		await page.locator('.terminal .status').filter({ hasText: /Exited/ }).waitFor({ timeout: 60_000 });
		await page.waitForTimeout(300);
	}
	await page.evaluate(() => globalThis.ykMain.setValue(globalThis.ykMainSample));
	out.runFirst = runTimes[0];
	out.runWarm = median(runTimes.slice(1));

	const editor = 'globalThis.monaco.editor.getEditors().find((e) => e.getModel()?.uri.path === "/workspace/main.js")';
	await page.evaluate((editor) => {
		const ed = eval(editor);
		globalThis.ykEditor = ed;
		globalThis.ykSample = ed.getModel().getValue();
	}, editor);

	// Completion after `b.`, ROUNDS * 5 times.
	const completions = [];
	for (let i = 0; i < ROUNDS * 5; i++) {
		await page.evaluate(() => {
			const ed = globalThis.ykEditor;
			const model = ed.getModel();
			model.setValue(globalThis.ykSample + '\nb.');
			const line = model.getLineCount();
			ed.setPosition({ lineNumber: line, column: model.getLineMaxColumn(line) });
			ed.focus();
		});
		await page.waitForTimeout(400);
		completions.push(
			await timeUntil(
				page,
				() => globalThis.ykEditor.trigger('t', 'editor.action.triggerSuggest', {}),
				() => [...document.querySelectorAll('.suggest-widget.visible .monaco-list-row')].some((r) => r.textContent.includes('norm')),
			),
		);
		await page.keyboard.press('Escape');
	}
	out.completion = median(completions);

	// Hover on `Point` in the sample.
	const hovers = [];
	for (let i = 0; i < ROUNDS * 5; i++) {
		await page.evaluate(() => {
			const ed = globalThis.ykEditor;
			const model = ed.getModel();
			model.setValue(globalThis.ykSample);
			const match = model.findMatches('Point', false, false, true, null, false)[0];
			ed.setPosition({ lineNumber: match.range.startLineNumber, column: match.range.startColumn + 1 });
			ed.focus();
		});
		await page.waitForTimeout(400);
		hovers.push(
			await timeUntil(
				page,
				() => {
					// The last hover's text stays in the hidden widget: cleared, so only a new answer counts.
					for (const el of document.querySelectorAll('.monaco-hover-content')) el.textContent = '';
					globalThis.ykEditor.trigger('t', 'editor.action.showHover', {});
				},
				() => (document.querySelector('.monaco-hover-content')?.textContent ?? '').includes('class Point'),
			),
		);
		await page.keyboard.press('Escape');
	}
	out.hover = median(hovers);

	// Diagnostics: an error appears after an edit, and goes after its undo.
	const appear = [];
	const vanish = [];
	for (let i = 0; i < ROUNDS * 3; i++) {
		const [a, v] = await page.evaluate(
			() =>
				new Promise((resolve) => {
					const monaco = globalThis.monaco;
					const model = globalThis.ykEditor.getModel();
					const errors = () => monaco.editor.getModelMarkers({ resource: model.uri }).filter((m) => m.severity === monaco.MarkerSeverity.Error).length;
					let t0 = performance.now();
					let first = null;
					const sub = monaco.editor.onDidChangeMarkers(() => {
						if (first === null && errors() > 0) {
							first = performance.now() - t0;
							t0 = performance.now();
							model.setValue(globalThis.ykSample);
						} else if (first !== null && errors() === 0) {
							sub.dispose();
							resolve([first, performance.now() - t0]);
						}
					});
					model.setValue(globalThis.ykSample + '\na.nope();\n');
				}),
		);
		appear.push(a);
		vanish.push(v);
		await page.waitForTimeout(300);
	}
	out.diagnostics = median(appear);
	out.diagnosticsGone = median(vanish);
	await context.close();
	return out;
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium' });
const rows = [];
try {
	for (let round = 0; round < ROUNDS; round++) for (const target of targets) rows.push(await measure(target));
} finally {
	await browser.close();
}
const keys = ['serverFirst', 'serverReload', 'runFirst', 'runWarm', 'completion', 'hover', 'diagnostics', 'diagnosticsGone'];
console.log(['build'.padEnd(10), ...keys.map((k) => k.padStart(15))].join(''));
for (const target of targets) {
	const mine = rows.filter((r) => r.label === target.label);
	console.log([target.label.padEnd(10), ...keys.map((k) => median(mine.map((r) => r[k])).toFixed(1).padStart(15))].join(''));
}
for (const r of rows) console.log(JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 10) / 10 : v]))));
