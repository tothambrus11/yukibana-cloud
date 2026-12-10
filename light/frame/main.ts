/**
 * The execution frame's page script, on the run site (yukibana.run). It
 * holds nothing of the page that embeds it (no cookie, no token, no project
 * but what a worker is sent), and does three things for the one host that
 * connected:
 *
 * - starts each worker the host asks for, as a module worker of this
 *   origin, through the bootstrap (a blob of this origin), and hands the
 *   bootstrap the direct port the host sent (protocol/frame.ts);
 * - keeps each runner's current stdin buffer, which the runner's bootstrap
 *   made, and writes the lines the host sends into it;
 * - ends workers.
 *
 * It trusts a host only by `event.origin`, against the list the server
 * wrote into the page (the same list as its `frame-ancestors`), and only
 * once: the first allowed host to connect owns the frame. It listens to
 * nothing but that host's control port and its own workers, never a
 * BroadcastChannel or storage, which every program on this origin can write.
 */
import { FRAME_HELLO, readBootstrapReply, readFrameRequest, type BootstrapMessage, type FrameReply, type FrameRequest } from '../modules/protocol/frame.ts';
import { writeStdin } from '../modules/protocol/stdin.ts';

/** One worker this frame started. */
interface Started {
	worker: Worker;
	/** The bootstrap said it runs: it reports errors itself from now on. */
	started: boolean;
	/** The newest run's buffer and number; older runs' lines are dropped. */
	run: number;
	buffer: SharedArrayBuffer | null;
	/** Lines for runs whose buffer has not arrived yet, by run. */
	waiting: Map<number, (string | null)[]>;
}

/** bootstrap.ts, bundled, as build.mjs writes it in. */
declare const BOOTSTRAP_SOURCE: string;

/** Every worker starts from this one blob, so a start fetches only the worker's own module. */
const bootstrapUrl = URL.createObjectURL(new Blob([BOOTSTRAP_SOURCE], { type: 'text/javascript' }));

const hosts: string[] = JSON.parse(document.querySelector('meta[name="yukibana-hosts"]')?.getAttribute('content') ?? '[]');
const workers = new Map<number, Started>();
let connected = false;

addEventListener('message', (event: MessageEvent<unknown>) => {
	const hello = event.data as { yukibana?: unknown } | null;
	if (connected || event.source !== parent || !hosts.includes(event.origin) || hello?.yukibana !== FRAME_HELLO) return;
	const control = event.ports[0];
	if (!control) return;
	connected = true;
	const reply = (message: FrameReply): void => control.postMessage(message);
	control.onmessage = (e: MessageEvent<unknown>) => {
		const request = readFrameRequest(e.data);
		if (request !== null) handle(request, e.ports[0], reply);
	};
	reply({ op: 'ready', isolated: globalThis.crossOriginIsolated });
});

function handle(request: FrameRequest, port: MessagePort | undefined, reply: (message: FrameReply) => void): void {
	if (request.op === 'spawn') {
		const why = refusal(request.url, port);
		if (why !== null || port === undefined) {
			reply({ op: 'failed', id: request.id, message: why ?? 'no port' });
			return;
		}
		spawn(request, port, reply);
		return;
	}
	const entry = workers.get(request.id);
	if (!entry) return;
	if (request.op === 'terminate') {
		entry.worker.terminate();
		workers.delete(request.id);
		return;
	}
	if (request.run === entry.run && entry.buffer !== null) {
		writeStdin(entry.buffer, request.line);
	} else if (request.run > entry.run) {
		const lines = entry.waiting.get(request.run) ?? [];
		lines.push(request.line);
		entry.waiting.set(request.run, lines);
	}
}

/** Why the frame will not start a worker from `url`, or null: it starts only modules of its own origin's `packs/`. */
function refusal(url: string, port: MessagePort | undefined): string | null {
	if (port === undefined) return 'the spawn came without its port';
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return `${url} is not a URL`;
	}
	const packs = new URL('../packs/', location.href);
	if (parsed.origin !== location.origin || !parsed.pathname.startsWith(packs.pathname) || !parsed.pathname.endsWith('.js')) return `${url} is not a worker of this site's packs`;
	return null;
}

function spawn(request: Extract<FrameRequest, { op: 'spawn' }>, port: MessagePort, reply: (message: FrameReply) => void): void {
	const worker = new Worker(bootstrapUrl, { type: 'module', name: request.name });
	const entry: Started = { worker, started: false, run: 0, buffer: null, waiting: new Map() };
	workers.set(request.id, entry);
	worker.onmessage = (e: MessageEvent<unknown>) => {
		const message = readBootstrapReply(e.data);
		if (message === null) return;
		if (message.op === 'started') {
			entry.started = true;
			return;
		}
		// A program can post a buffer of its own for a later run: then it
		// receives that run's lines itself, which it would have read anyway.
		if (message.run <= entry.run) return;
		entry.run = message.run;
		entry.buffer = message.buffer;
		for (const run of [...entry.waiting.keys()]) if (run < message.run) entry.waiting.delete(run);
		for (const line of entry.waiting.get(message.run) ?? []) writeStdin(message.buffer, line);
		entry.waiting.delete(message.run);
	};
	worker.onerror = (e: ErrorEvent) => {
		// Kept off this frame's console: once started, the bootstrap reported
		// it on the direct port, in order; before, it is a load failure.
		e.preventDefault();
		if (!entry.started) reply({ op: 'failed', id: request.id, message: e.message || 'the worker failed to load' });
	};
	const bootstrap: BootstrapMessage = { yukibana: 'bootstrap', url: request.url, stdin: request.stdin };
	worker.postMessage(bootstrap, [port]);
}
