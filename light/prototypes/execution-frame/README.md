# Execution frame (prototype)

**The question.** Light will hold a session (cloud projects, GitHub), so
nothing that a pack or a program runs may execute on Light's origin. Can
every pack worker, not only the runners, move to a frame on another
registrable domain (`light.yukibana.run`) without changing Monaco, the LSP client,
the run pool or the packs, and at what cost?

**Answer: yes.** Light's JavaScript e2e (`app/tests/e2e.mjs javascript`)
passes unchanged with every pack worker in the frame: the language server,
Run, Test, and Mutate with its nested workers. A program runs on the run
site, reads stdin typed in Light's terminal, and cannot read Light's storage
or pages (`check.mjs`). It builds on E1's option B
(`../runner-isolation/`), which moved only the runner and relayed its
messages through the frame's main thread.

## Design

```text
light.yukibana.dev (session)            light.yukibana.run/frame/ (no cookie, no token)
  WorkerFrame ── control port ───────▶  main.ts: spawn, stdin lines, terminate
  RemoteWorker ─ direct port (1/worker) ──────────▶ bootstrap (blob) ─▶ the pack's module
                                                         └─ nested workers stay in the frame
```

* **`WorkerFrame.factory()` / `spawn()`** (`modules/runtime/remote-worker.ts`)
  return a `RemoteWorker`, which is a `Worker` as the app uses one:
  `postMessage` with a transfer list, `onmessage`, `onerror`,
  `onmessageerror`, listeners and `terminate`. It is created synchronously.
  Messages posted before the frame is ready wait in the port.
* **One direct `MessageChannel` per worker.** The page keeps one end. The
  frame passes the other to the worker's bootstrap, so the worker's traffic
  does not go through the frame's main thread.
* **One bootstrap** (`frame/bootstrap.ts`), built into `frame.js` and
  started as a blob, so a worker's start fetches only the worker's own
  module. Every worker starts from it. It points the
  global's `postMessage` at the port, dispatches the port's messages as
  `message` events on the global, holds the messages that arrive before the
  pack's module has loaded, and reports errors that nothing handled. It
  then `import()`s the pack's module, which runs unmodified.
* **Workers find their files from `import.meta.url`**, never from
  `self.location`, which is now the bootstrap's. The contract already said
  so (`packs/CONTRACT.md`, now explicit). The two packs that broke the rule
  are fixed (Python's stubs, Linux's base URL); there is no compatibility
  path.
* **Standard input stays in the frame.** A `SharedArrayBuffer` cannot cross
  into the page's agent cluster. The bootstrap gives each run message (one
  with `stdin: null`) a new buffer and tells the frame its run number. The
  page sends a line on the control port with that number, and the frame
  writes it with `writeStdin`. `frameTransport` in
  `modules/runtime/transport.ts` wires this in, beside `workerTransport`,
  which stays for hosts that hold no session.
* **Files travel by message.** Project files go to the worker as they did
  in the page, never in a URL. The URL-encoded project remains only for
  sharing a scratch project without the cloud.
* **The app has one mode** (`app/src/lib/workers.ts`): every pack worker
  is in the frame, and `VITE_RUN_SITE` names the run site at build time. It
  is never a page parameter, because whoever chooses it receives the
  project's files. In development it is `http://127.0.0.1:8103/`
  (`app/.env.development`).
* **The frame trusts only its embedder**: the origin list, also in the CSP
  `frame-ancestors`, and only the first host that connects. It starts only
  `.js` files under its own `packs/`, and treats a worker's replies as data.

## Measured in the app

`latency.mjs` measures what a person waits for, in the real app with the
JavaScript pack. It compares today's in-page build (`main`) with the frame
build, three rounds each, and reports medians in ms. Every request to
either site waits 15 ms (`--delay-ms 15` on both servers), which stands in
for a round trip to a nearby data centre: the measurement is meant to show
what a revalidation costs.
"frame, warm runner" is the frame build with `warmRunner` on for
JavaScript, which keeps a runner started ahead of each Run, as Haskell and
Kotlin already do.

| | in-page | frame | frame, warm runner |
|---|---|---|---|
| completion after `b.`, to the list shown | 105.5 | 105.6 | 105.3 |
| hover, to the server's text shown | 10.8 | 10.5 | 12.4 |
| edit to the error's marker | 209.7 | 210.7 | 210.5 |
| Run to its first output, first run | 53.9 | 58.3 | 16.0 |
| Run to its first output, later runs | 28.3 | 52.5 | 19.1 |
| choosing JavaScript to its server running, first visit | 1258 | 712 | 831 |
| reload to the server running | 893 | 767 | 745 |

* **The language server costs nothing measurable**: the frame's extra
  0.1 to 0.3 ms per message disappears in Monaco's and the server's own
  time.
* **Run pays for starting a worker.** Each Run starts a new JavaScript
  runner. In the frame that worker is in another process, and its
  `runner.js` is revalidated over the network, because the run site has
  no service worker yet. Light's in-page build serves it from its service
  worker. Building the bootstrap into `frame.js` already removed one
  revalidation per run (later runs were at 63 ms before that). **A warm
  runner removes the rest**: Run is then faster than in-page today.
  The run site's own service worker, needed for offline use anyway,
  removes the revalidation of a runner that is not warm.
* **The server starts sooner from the frame.** The run site serves packs
  straight from the HTTP cache. In-page, Light's service worker hashes
  every pack file it serves (`verified-cache.ts`), the 3.5 MB TypeScript
  included. The run site's service worker will have to do the same, so
  expect the two to end up about equal.

Without the delay, the order is the same and every difference is smaller:
later runs take 25.9 ms in-page and 31.1 ms in the frame, and completion
104.4 ms against 105.3 ms.

## Measured with a worker that only echoes

Chromium 141, headless, on a 4-core container. The host page is at
127.0.0.1 and the run site at localhost, two sites, so the frame is out of
process. `measure.mjs` runs three interleaved rounds; times are in ms.

| | in-page | frame |
|---|---|---|
| first reply, frame already loaded | 8.7 to 10.5 | 12.1 to 13.1 |
| first reply, including the frame's load | | 38.2 |
| ping round trip, median (one LSP request) | 0.05 | 0.11 to 0.13 |
| ping round trip, p90 | 0.05 to 0.08 | 0.17 to 0.44 |
| 1000 messages from the worker, unbatched | 3.9 to 5.4 | 11.1 to 15.0 |
| 32 MB `ArrayBuffer`, there and back by transfer | 0.3 to 0.4 | 93 to 101 |

* **Latency does not matter for an editor**: about 60 µs more per LSP
  round trip.
* **Output costs about 7 µs per message.** The bootstrap must not batch: a
  runner that prints and then blocks in `Atomics.wait` for input, or loops
  without yielding, would never flush a batch held for the end of the
  task. A runner that sends many small messages batches them itself.
* **Transfer detaches but still copies.** The sender's buffer is detached
  and the bytes arrive intact. Across processes, the browser's IPC copies
  them once each way, at about 0.7 GB/s. That only matters for large
  buffers crossing the frame. Downloads happen inside the frame; project
  files are text. The one large crossing is the debugger: the runner's
  program goes to the page and on to the debugger worker. It should go from
  runner to debugger inside the frame, over a port between them.

## Run it

```sh
(cd ../../frame && pnpm install --filter . && node build.mjs)
(cd ../../app && VITE_RUN_SITE=http://localhost:8103/ pnpm run build)
python3 serve-run.py --port 8103 --hosts http://127.0.0.1:8104 &
(cd ../../app && APP_PORT=8104 node tests/e2e.mjs javascript)   # serves the build on 8104 itself
python3 ../../serve.py ../../app/build --port 8104 & node check.mjs
node measure.mjs                                                  # starts its own servers
node latency.mjs in-page=<URL of a main build> frame=http://127.0.0.1:8104
```

For the latency table, serve both builds and the run site with
`--delay-ms 15` (`serve.py` and `serve-run.py`).

For `pnpm run dev`, run `serve-run.py` with its default ports.

## Not done yet

* **Offline.** The run site needs its own service worker. The frame
  registers it (in a frame it is partitioned under Light's site), and it
  serves `/frame/` and `/packs/` from Cache Storage. Programs can write that
  storage, so it needs `verified-cache.ts`'s check, with the file table
  inlined in that service worker. "Save offline" then asks the frame to
  cache a pack (a control request), because the page cannot write the run
  site's caches. Until then the e2e's integrity checks still pass only
  because the build also carries the packs on Light's own origin. Those
  copies, and Light's pack caching, go away with this step.
* **Light's deploy.** It needs a second site with headers: COEP
  `require-corp` on everything, CORP `cross-origin`, CSP `frame-ancestors`,
  and no cookies. A static host that cannot send headers cannot be the run
  site.
* **Everything on the run site's origin is shared** by programs, language
  servers and the frame: Cache Storage, IndexedDB and BroadcastChannel. The
  frame uses none of them. A pack that caches in IndexedDB there must treat
  what it reads as written by a program.
* Only the JavaScript pack was run here (the pack store needs GitHub
  access this session lacks). The Python and Linux changes are one line
  each and unbuilt.
