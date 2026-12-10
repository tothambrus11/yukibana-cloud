/**
 * The bootstrap of every worker in the execution frame: frame.js starts each
 * worker from it, as a blob of the run site's origin. It makes the direct
 * port from the page look like the worker's own port, then imports the
 * worker's module, which runs unchanged:
 *
 * - `postMessage(data, transfer)` goes to the page on the direct port, in a
 *   `[0, data]` envelope, with the same transfer list;
 * - what the page sends on the direct port is dispatched on the worker's
 *   global as a `message` event, so `onmessage` and listeners receive it;
 *   what arrives before the module has evaluated is held and dispatched
 *   after, in order, as a worker's own port holds it;
 * - an error nobody in the worker handled goes to the page as `[1, text]`,
 *   after the messages posted before it;
 * - for a runner, each run message (one whose `stdin` is null) gets a new
 *   stdin buffer, which the frame is told about so it can write lines.
 *
 * Everything the worker's module could replace afterwards (MessagePort's
 * and the global's postMessage, setTimeout) is taken here first.
 */
import type { BootstrapMessage, BootstrapReply, FromRemote } from '../modules/protocol/frame.ts';
import { STDIN_BUFFER_BYTES } from '../modules/protocol/stdin.ts';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const toFrame: (message: BootstrapReply) => void = scope.postMessage.bind(scope);
const portPost = MessagePort.prototype.postMessage;
const later = setTimeout.bind(globalThis);
const dispatch = EventTarget.prototype.dispatchEvent.bind(scope);

toFrame({ op: 'started' });

scope.addEventListener(
	'message',
	(event) => {
		const message = event.data as BootstrapMessage | null;
		const port = event.ports[0];
		if (message?.yukibana === 'bootstrap' && port !== undefined) start(message, port);
	},
	{ once: true },
);

/** A message from the page that starts a run: a plain object whose `stdin` is null (runner.ts's run message, sent by frameTransport). */
function isRun(data: unknown): data is Record<string, unknown> {
	return typeof data === 'object' && data !== null && !Array.isArray(data) && Object.hasOwn(data, 'stdin') && (data as Record<string, unknown>)['stdin'] === null;
}

function start(message: BootstrapMessage, port: MessagePort): void {
	const send = (envelope: FromRemote, transfer?: Transferable[] | StructuredSerializeOptions): void => {
		const options: StructuredSerializeOptions = Array.isArray(transfer) ? { transfer } : (transfer ?? {});
		portPost.call(port, envelope, options);
	};
	Object.defineProperty(scope, 'postMessage', {
		configurable: true,
		writable: true,
		value: (data: unknown, transfer?: Transferable[] | StructuredSerializeOptions) => send([0, data], transfer),
	});

	let run = 0;
	const deliver = (event: MessageEvent<unknown>): void => {
		let data = event.data;
		if (message.stdin && isRun(data)) {
			run += 1;
			const buffer = globalThis.crossOriginIsolated ? new SharedArrayBuffer(STDIN_BUFFER_BYTES) : null;
			if (buffer !== null) toFrame({ op: 'stdin', run, buffer });
			data = { ...data, stdin: buffer };
		}
		dispatch(new MessageEvent('message', { data, ports: [...event.ports] }));
	};
	let held: MessageEvent<unknown>[] | null = [];
	port.onmessage = (event) => {
		if (held !== null) held.push(event);
		else deliver(event);
	};
	port.onmessageerror = () => void dispatch(new MessageEvent('messageerror'));

	// Reported only if no listener, the module's own included, handled it,
	// which is known once the event's dispatch is over: a task later.
	scope.addEventListener('error', (event) => {
		later(() => {
			if (!event.defaultPrevented) send([1, event.message || 'the worker threw']);
		}, 0);
	});

	import(message.url).then(
		() => {
			const queue = held ?? [];
			held = null;
			for (const event of queue) deliver(event);
		},
		(error: unknown) => send([1, error instanceof Error ? error.message : String(error)]),
	);
}
