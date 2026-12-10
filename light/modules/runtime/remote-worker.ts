/**
 * Workers that live in the execution frame, a hidden frame on the run site
 * (another registrable domain, yukibana.run), behind objects shaped like
 * `Worker`: a host that holds a session passes {@link WorkerFrame.factory}
 * wherever it would start a worker, and the LSP client, the run pool and
 * Monaco's features work as they do with in-page workers. Nothing a pack
 * runs, and no program, executes on the host's origin (H9).
 *
 * How the messages travel (protocol/frame.ts has the wire format):
 *
 * - One control port to the frame, for spawns, stdin lines and
 *   terminations.
 * - One direct port per worker. {@link RemoteWorker.postMessage} writes to
 *   it, and the worker's bootstrap reads from it, so traffic does not wait
 *   on the frame's main thread. Transferables in the transfer list are
 *   transferred, ArrayBuffers included. A `SharedArrayBuffer` or a
 *   `WebAssembly.Module` cannot cross into another agent cluster: posting
 *   one fires `messageerror` on the far side, as it would for a worker of
 *   another cluster.
 * - Standard input is the frame's: see {@link RemoteWorker.input}.
 *
 * A remote worker is created synchronously, as a `Worker` is: messages
 * posted before the frame is ready wait in the port and are delivered in
 * order once the worker has loaded.
 */
import { FRAME_HELLO, readFromRemote, type FrameReply, type FrameRequest } from '../protocol/frame.ts';
import type { WorkerFactory } from './packs.ts';

/** How long the frame may take to load and answer before every worker of it fails, with a reason naming the likely cause. */
export const FRAME_READY_MS = 15_000;

/** What {@link WorkerFrame.open} takes. */
export interface WorkerFrameOptions {
	/** Where the hidden iframe goes. Default: `document.body`. */
	parent?: Node;
	/** Default: {@link FRAME_READY_MS}. */
	readyMs?: number;
}

/** What {@link WorkerFrame.spawn} takes. */
export interface SpawnOptions {
	/** The worker's name, as the browser's tools show it. */
	name: string;
	/** The worker is a runner: its bootstrap makes a stdin buffer for each run message (protocol/frame.ts). Default false. */
	stdin?: boolean;
}

/**
 * The execution frame: one hidden iframe on the run site and the workers it
 * started for this page. Open one per page and keep it; a new frame costs
 * a document load (about 20 ms in E1) and its own HTTP cache partition is
 * the same either way.
 */
export class WorkerFrame {
	/** The frame's origin, where its workers run; a pack's URL must be on it. */
	readonly origin: string;
	/** Resolves when the frame answered; rejects, saying why, when it did not within the timeout. */
	readonly ready: Promise<void>;
	#iframe: HTMLIFrameElement;
	#control: MessagePort;
	#isolated: boolean | null = null;
	#failure: string | null = null;
	#workers = new Map<number, RemoteWorker>();
	#next = 1;

	private constructor(url: URL, options: WorkerFrameOptions) {
		this.origin = url.origin;
		const iframe = document.createElement('iframe');
		// Passes the page's isolation on to the frame, without which the frame
		// has no SharedArrayBuffer and runners no stdin.
		iframe.allow = 'cross-origin-isolated';
		iframe.hidden = true;
		iframe.src = url.href;
		this.#iframe = iframe;
		const channel = new MessageChannel();
		this.#control = channel.port1;
		const readyMs = options.readyMs ?? FRAME_READY_MS;
		this.ready = new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				const why = `The execution frame at ${url.href} did not answer within ${readyMs} ms: it was not served, or it was blocked (its Cross-Origin-Resource-Policy, Cross-Origin-Embedder-Policy or frame-ancestors).`;
				this.#fail(why);
				reject(new Error(why));
			}, readyMs);
			this.#control.onmessage = (event: MessageEvent<FrameReply>) => {
				const reply = event.data;
				if (reply.op === 'ready') {
					clearTimeout(timer);
					this.#isolated = reply.isolated;
					resolve();
				} else if (reply.op === 'failed') {
					this.#workers.get(reply.id)?.fail(reply.message);
				}
			};
		});
		// The port is handed over once: a frame that navigated (it does not)
		// would get nothing more, and its workers time out with the frame.
		iframe.addEventListener(
			'load',
			() => {
				iframe.contentWindow?.postMessage({ yukibana: FRAME_HELLO }, this.origin, [channel.port2]);
			},
			{ once: true },
		);
		(options.parent ?? document.body).appendChild(iframe);
	}

	/**
	 * Opens the frame at `url` (the run site's frame page, e.g.
	 * `https://yukibana.run/frame/`). Returns at once; workers may be
	 * spawned before {@link ready}.
	 */
	static open(url: URL, options: WorkerFrameOptions = {}): WorkerFrame {
		return new WorkerFrame(url, options);
	}

	/**
	 * Whether the frame's workers are cross-origin isolated (can block on
	 * stdin): the frame's own answer once it is ready, the page's isolation
	 * until then, which the frame inherits through its `allow` attribute
	 * when the run site sends its headers.
	 */
	get isolated(): boolean {
		return this.#isolated ?? globalThis.crossOriginIsolated;
	}

	/**
	 * Starts the worker module at `url` in the frame and returns its stand-in.
	 * `url` must be on the frame's origin; one that is not, or that the frame
	 * refuses, fails the worker (an `error` event), as a worker whose script
	 * does not load does.
	 */
	spawn(url: URL, options: SpawnOptions): RemoteWorker {
		const id = this.#next++;
		const channel = new MessageChannel();
		const worker = new RemoteWorker(channel.port1, (request) => this.#control.postMessage(request), id, () => this.#workers.delete(id));
		this.#workers.set(id, worker);
		if (this.#failure !== null) {
			const failure = this.#failure;
			queueMicrotask(() => worker.fail(failure));
		} else if (url.origin !== this.origin) {
			queueMicrotask(() => worker.fail(`${url.href} is not on the execution frame's origin, ${this.origin}`));
		} else {
			const request: FrameRequest = { op: 'spawn', id, url: url.href, name: options.name, stdin: options.stdin ?? false };
			this.#control.postMessage(request, [channel.port2]);
		}
		return worker;
	}

	/** A {@link WorkerFactory} that starts each worker in this frame: what a host passes where it would start one in the page. */
	factory(options: { stdin?: boolean } = {}): WorkerFactory {
		return (url, { name }) => this.spawn(url, { name, stdin: options.stdin ?? false });
	}

	/** Ends every worker and removes the frame. */
	close(): void {
		for (const worker of [...this.#workers.values()]) worker.terminate();
		this.#control.close();
		this.#iframe.remove();
	}

	#fail(why: string): void {
		this.#failure = why;
		for (const worker of this.#workers.values()) worker.fail(why);
	}
}

/**
 * A worker in the execution frame, as the page sees it: a `Worker` in
 * every way the app uses one (`postMessage` with a transfer list,
 * `onmessage`, `onerror`, `onmessageerror`, listeners, `terminate`), plus
 * {@link input} for a runner's stdin. Errors the worker does not handle
 * itself arrive as an `error` event after every message it posted before
 * them.
 */
export class RemoteWorker extends EventTarget implements Worker {
	#port: MessagePort;
	#control: (request: FrameRequest) => void;
	#id: number;
	#gone: () => void;
	#ended = false;
	#handlers: { message: ((this: Worker, ev: MessageEvent) => unknown) | null; messageerror: ((this: Worker, ev: MessageEvent) => unknown) | null; error: ((this: AbstractWorker, ev: ErrorEvent) => unknown) | null } = {
		message: null,
		messageerror: null,
		error: null,
	};

	/** Made by {@link WorkerFrame.spawn} only. */
	constructor(port: MessagePort, control: (request: FrameRequest) => void, id: number, gone: () => void) {
		super();
		this.#port = port;
		this.#control = control;
		this.#id = id;
		this.#gone = gone;
		// The handler attributes run first, before any listener: a simplification
		// of the platform's order (where they run in the order they were set),
		// which no caller here depends on.
		this.addEventListener('message', (e) => void this.#handlers.message?.call(this, e as MessageEvent));
		this.addEventListener('messageerror', (e) => void this.#handlers.messageerror?.call(this, e as MessageEvent));
		this.addEventListener('error', (e) => void this.#handlers.error?.call(this, e as ErrorEvent));
		port.onmessage = (event) => {
			if (this.#ended) return;
			const envelope = readFromRemote(event.data);
			if (envelope === null) {
				this.dispatchEvent(new MessageEvent('messageerror'));
			} else if (envelope[0] === 0) {
				this.dispatchEvent(new MessageEvent('message', { data: envelope[1], ports: [...event.ports] }));
			} else {
				this.fail(envelope[1]);
			}
		};
		port.onmessageerror = () => {
			if (!this.#ended) this.dispatchEvent(new MessageEvent('messageerror'));
		};
	}

	get onmessage(): ((this: Worker, ev: MessageEvent) => unknown) | null {
		return this.#handlers.message;
	}
	set onmessage(handler: ((this: Worker, ev: MessageEvent) => unknown) | null) {
		this.#handlers.message = handler;
	}
	get onmessageerror(): ((this: Worker, ev: MessageEvent) => unknown) | null {
		return this.#handlers.messageerror;
	}
	set onmessageerror(handler: ((this: Worker, ev: MessageEvent) => unknown) | null) {
		this.#handlers.messageerror = handler;
	}
	get onerror(): ((this: AbstractWorker, ev: ErrorEvent) => unknown) | null {
		return this.#handlers.error;
	}
	set onerror(handler: ((this: AbstractWorker, ev: ErrorEvent) => unknown) | null) {
		this.#handlers.error = handler;
	}

	/**
	 * Sends `message` to the worker over its direct port, transferring what
	 * `transfer` lists (an array, or `{ transfer }`). Nothing after
	 * {@link terminate}.
	 */
	postMessage(message: unknown, transfer: Transferable[]): void;
	postMessage(message: unknown, options?: StructuredSerializeOptions): void;
	postMessage(message: unknown, transfer?: Transferable[] | StructuredSerializeOptions): void {
		if (this.#ended) return;
		if (Array.isArray(transfer)) this.#port.postMessage(message, transfer);
		else this.#port.postMessage(message, transfer);
	}

	/**
	 * Answers run `run` of this runner (its count of run messages, from 1)
	 * with a line, or null for end of file; the frame writes it into the
	 * run's stdin buffer once the worker has made it. Only for a worker
	 * spawned with `stdin`.
	 */
	input(run: number, line: string | null): void {
		if (!this.#ended) this.#control({ op: 'input', id: this.#id, run, line });
	}

	/** Ends the worker, and every worker it started, in the frame. Idempotent. */
	terminate(): void {
		if (this.#ended) return;
		this.#ended = true;
		this.#control({ op: 'terminate', id: this.#id });
		this.#port.close();
		this.#gone();
	}

	/**
	 * Fires `error` with `message`, as the platform does for a worker that
	 * failed to load or threw: logged when no handler prevents it. Called by
	 * the frame; not for the app.
	 */
	fail(message: string): void {
		if (this.#ended) return;
		const event = new ErrorEvent('error', { message, cancelable: true });
		if (this.dispatchEvent(event)) console.error(`Uncaught in a worker of the execution frame: ${message}`);
	}
}
