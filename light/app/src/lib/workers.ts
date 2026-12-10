/**
 * Where the app's pack workers run: always in the execution frame on the
 * run site (`VITE_RUN_SITE`, e.g. `https://yukibana.run/`), a different
 * registrable domain from the app, so that no pack's code and no program
 * runs on the origin that holds the session (H9). Every pack worker the app
 * starts (language servers, runners, the explorer, the preview's runner,
 * the debugger) goes through {@link startPackWorker} or
 * {@link runnerTransport}, and every pack URL through `appPacks()`, which
 * points at the run site's packs.
 *
 * The run site is a build setting, never a page parameter: whoever chooses
 * it receives the project's files.
 */
import { frameTransport, WorkerFrame, type RunnerTransport } from '@yukibana/runtime';

const RUN_SITE: string = import.meta.env.VITE_RUN_SITE ?? '';

let frame: WorkerFrame | null = null;

/** The run site's root URL. Throws when the build named none, which is a build mistake. */
export function runSite(): URL {
	if (RUN_SITE === '') throw new Error('VITE_RUN_SITE is not set: the build names no run site for the execution frame');
	return new URL(RUN_SITE);
}

/** The execution frame, opened on first use and kept for the page's life. */
export function executionFrame(): WorkerFrame {
	frame ??= WorkerFrame.open(new URL('frame/', runSite()));
	return frame;
}

/**
 * Starts the pack worker at `url` (from `appPacks()`) in the execution
 * frame, named `name` in the browser's tools. The result is used as a
 * `Worker`.
 */
export function startPackWorker(url: URL, name: string): Worker {
	return executionFrame().spawn(url, { name });
}

/** The transport the page's runners use: the execution frame's. */
export function runnerTransport(): RunnerTransport {
	return frameTransport(executionFrame());
}
