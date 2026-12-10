// The host page's side of measure.mjs: the same three measurements against
// an in-page worker and a worker in the execution frame.
import { WorkerFrame } from '../../../modules/runtime/remote-worker.ts';

type Kind = 'in-page' | 'frame';

const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? NaN;

function next(worker: Worker): Promise<{ op: string; [k: string]: unknown }> {
	return new Promise((resolve) => worker.addEventListener('message', (e) => resolve(e.data), { once: true }));
}

let frame: WorkerFrame | null = null;

async function start(kind: Kind, runSite: string): Promise<Worker> {
	if (kind === 'in-page') return new Worker(new URL('packs/echo/echo.js', location.href), { type: 'module' });
	frame ??= WorkerFrame.open(new URL('frame/', runSite));
	await frame.ready;
	return frame.spawn(new URL('packs/echo/echo.js', runSite), { name: 'echo' });
}

async function measure(kind: Kind, runSite: string) {
	const t0 = performance.now();
	const worker = await start(kind, runSite);
	worker.postMessage({ op: 'ping', i: -1 });
	await next(worker);
	const firstReply = performance.now() - t0;
	const pings: number[] = [];
	for (let i = 0; i < 300; i++) {
		const t = performance.now();
		worker.postMessage({ op: 'ping', i });
		await next(worker);
		pings.push(performance.now() - t);
	}
	const burstOf = async (op: string): Promise<number[]> => {
		const times: number[] = [];
		for (let r = 0; r < 15; r++) {
			const t = performance.now();
			const done = new Promise<void>((resolve) => {
				const on = (e: MessageEvent) => {
					if (e.data.op === 'end') {
						worker.removeEventListener('message', on);
						resolve();
					}
				};
				worker.addEventListener('message', on);
			});
			worker.postMessage({ op, n: 1000 });
			await done;
			times.push(performance.now() - t);
		}
		return times;
	};
	const chunked = await burstOf('chunked');
	const bursts: number[] = [];
	for (let r = 0; r < 15; r++) {
		const t = performance.now();
		const done = new Promise<void>((resolve) => {
			const on = (e: MessageEvent) => {
				if (e.data.op === 'end') {
					worker.removeEventListener('message', on);
					resolve();
				}
			};
			worker.addEventListener('message', on);
		});
		worker.postMessage({ op: 'burst', n: 1000 });
		await done;
		bursts.push(performance.now() - t);
	}
	const bytes: number[] = [];
	let detached = true;
	let intact = true;
	for (let r = 0; r < 7; r++) {
		const buffer = new ArrayBuffer(32 * 1024 * 1024);
		new Uint8Array(buffer)[buffer.byteLength - 1] = 7;
		const t = performance.now();
		worker.postMessage({ op: 'bytes', buffer }, [buffer]);
		detached &&= buffer.byteLength === 0;
		const back = await next(worker);
		bytes.push(performance.now() - t);
		const returned = back['buffer'] as ArrayBuffer;
		intact &&= returned.byteLength === 32 * 1024 * 1024 && new Uint8Array(returned)[returned.byteLength - 1] === 7;
	}
	worker.terminate();
	return { kind, firstReply, ping: median(pings), pingP90: [...pings].sort((a, b) => a - b)[Math.floor(pings.length * 0.9)], burst: median(bursts), chunked: median(chunked), bytes32MB: median(bytes), detached, intact };
}

(globalThis as unknown as { bench: unknown }).bench = { measure, isolated: crossOriginIsolated };
document.title = 'ready';
