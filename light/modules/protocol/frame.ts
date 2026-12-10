/**
 * The execution frame's messages: what a page says to the frame on the run
 * site (yukibana.run), what the frame says back, and what the frame and
 * each worker's bootstrap say to each other. The frame starts every worker
 * the page asks for (language servers, runners, explorers) as a worker of
 * its own origin, so a program never runs on a site that holds a session.
 *
 * Three channels, each a `MessagePort` or a worker's own port:
 *
 * - **control**: page ↔ frame main thread, one `MessageChannel` handed to
 *   the frame once. It carries spawns, stdin lines and terminations; never
 *   a worker's traffic.
 * - **direct**: page ↔ one worker, one `MessageChannel` per worker. The
 *   page keeps one end; the other goes to the frame in the spawn and on to
 *   the worker in its bootstrap message, so the worker's messages never pass
 *   through the frame's main thread. ArrayBuffers in a transfer list move
 *   without a structured-clone copy (a cross-process frame still copies
 *   the bytes once, in the browser's IPC).
 * - **bootstrap**: frame ↔ worker, the worker's own port. The frame sends
 *   one {@link BootstrapMessage}; the worker answers with
 *   {@link BootstrapReply}s, which a program in that worker can forge, so
 *   the frame reads them as data.
 *
 * Standard input stays inside the frame: a `SharedArrayBuffer` cannot cross
 * into the page's agent cluster (stdin.ts). The worker's bootstrap makes a
 * new buffer for every run message (one whose `stdin` is null), tells the
 * frame which run it is for, and hands it to the runner; the page sends
 * lines on the control port with the run's number, and the frame writes
 * them with `writeStdin`.
 */

/** The data attribute the page's first `postMessage` to the frame carries, so the frame ignores any other message. */
export const FRAME_HELLO = 'yukibana-frame';

/**
 * The bootstrap module, beside the frame's page on the run site. Every
 * worker starts from it, so its `self.location` is the bootstrap's: a pack
 * finds its files from `import.meta.url` (packs/CONTRACT.md).
 */
export const BOOTSTRAP_FILE = 'bootstrap.js';

/** Page to frame, on the control port. */
export type FrameRequest =
	/**
	 * Start the worker at `url` (absolute, on the frame's origin) with the
	 * direct port that comes in the message's transfer list. `stdin`: the
	 * worker is a runner, so its bootstrap gives each run message a buffer.
	 */
	| { op: 'spawn'; id: number; url: string; name: string; stdin: boolean }
	/** A line for run `run` of worker `id` (its 1-based count of run messages), or null for end of file. */
	| { op: 'input'; id: number; run: number; line: string | null }
	/** End worker `id` and every worker it started. */
	| { op: 'terminate'; id: number };

/** Frame to page, on the control port. */
export type FrameReply =
	/** The frame is listening. `isolated`: it is cross-origin isolated, so its runners can read stdin. */
	| { op: 'ready'; isolated: boolean }
	/**
	 * Worker `id` did not start: its URL was refused, or the bootstrap
	 * itself failed to load (a module that loaded and then threw is
	 * reported on the direct port instead, in order with its messages).
	 */
	| { op: 'failed'; id: number; message: string };

/** Frame to a worker's bootstrap, the first and only message on the worker's own port; the direct port is in its transfer list. */
export interface BootstrapMessage {
	yukibana: 'bootstrap';
	/** The worker module to import, absolute. */
	url: string;
	/** Whether to give run messages a stdin buffer (see the module comment). */
	stdin: boolean;
}

/**
 * A worker's bootstrap to the frame. `started`: the bootstrap module runs,
 * so from now on it reports the worker's errors itself, on the direct port,
 * and the frame stops reporting load failures. `stdin`: run `run`'s buffer.
 * A program in the worker can post these too: the frame trusts nothing in
 * them beyond the worker's own runs.
 */
export type BootstrapReply = { op: 'started' } | { op: 'stdin'; run: number; buffer: SharedArrayBuffer };

/**
 * What crosses the direct port from a worker to the page: an envelope, so
 * that an error report cannot be confused with a message the worker
 * posted (which is anything at all).
 *
 * - `[0, data]`: the worker posted `data`.
 * - `[1, message]`: an uncaught error the worker did not handle, or its
 *   module failed to load; the page fires `error` on the remote worker.
 */
export type FromRemote = readonly [0, unknown] | readonly [1, string];

/** Reads a {@link FrameRequest}; null for anything else. */
export function readFrameRequest(value: unknown): FrameRequest | null {
	if (typeof value !== 'object' || value === null) return null;
	const v = value as Record<string, unknown>;
	if (typeof v['id'] !== 'number' || !Number.isSafeInteger(v['id'])) return null;
	const id = v['id'];
	switch (v['op']) {
		case 'spawn':
			return typeof v['url'] === 'string' && typeof v['name'] === 'string' && typeof v['stdin'] === 'boolean' ? { op: 'spawn', id, url: v['url'], name: v['name'], stdin: v['stdin'] } : null;
		case 'input':
			return typeof v['run'] === 'number' && Number.isSafeInteger(v['run']) && (typeof v['line'] === 'string' || v['line'] === null) ? { op: 'input', id, run: v['run'], line: v['line'] } : null;
		case 'terminate':
			return { op: 'terminate', id };
		default:
			return null;
	}
}

/** Reads a {@link BootstrapReply}; null for anything else, a forged one with the wrong shape included. */
export function readBootstrapReply(value: unknown): BootstrapReply | null {
	if (typeof value !== 'object' || value === null) return null;
	const v = value as Record<string, unknown>;
	if (v['op'] === 'started') return { op: 'started' };
	return v['op'] === 'stdin' && typeof v['run'] === 'number' && Number.isSafeInteger(v['run']) && v['buffer'] instanceof SharedArrayBuffer ? { op: 'stdin', run: v['run'], buffer: v['buffer'] } : null;
}

/** Reads a {@link FromRemote} envelope; null for anything else. */
export function readFromRemote(value: unknown): FromRemote | null {
	if (!Array.isArray(value) || value.length !== 2) return null;
	if (value[0] === 0) return [0, value[1]];
	if (value[0] === 1 && typeof value[1] === 'string') return [1, value[1]];
	return null;
}
