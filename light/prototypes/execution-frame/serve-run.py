#!/usr/bin/env python3
"""The run site for the execution frame prototype: serves frame/dist at
/frame/ and the packs at /packs/, with the headers an embedded, isolated
frame needs. Standard library only; stands in for light.yukibana.run's
Worker.

    python3 serve-run.py [--port 8103] [--hosts http://localhost:5173] [--delay-ms 0]

* /frame/ (index.html): COEP require-corp, CORP cross-origin, and CSP
  frame-ancestors naming --hosts, which are also written into the page's
  meta tag for frame.js.
* every other file: COEP require-corp (a worker of an isolated frame must
  send it), CORP cross-origin and Access-Control-Allow-Origin: * (the host
  page reads a few pack files itself: tidy-checks.json, a HEAD probe).
* no cookies, ever.
* --delay-ms waits that long before every answer, as serve.py's does.
"""

import argparse
import email.utils
import http.server
import json
import os
import time
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
LIGHT = os.path.normpath(os.path.join(HERE, "..", ".."))
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json",
         ".wasm": "application/wasm", ".txt": "text/plain", ".map": "application/json", ".data": "application/octet-stream"}


def under(root, rest):
    path = os.path.normpath(os.path.join(root, rest))
    return path if path.startswith(os.path.abspath(root) + os.sep) and os.path.isfile(path) else None


def handler(frame_dist, packs, hosts, delay):
    class Run(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        disable_nagle_algorithm = True

        def log_message(self, *args):
            pass

        def send(self, body, path, extra):
            self.send_response(200)
            self.send_header("Content-Type", TYPES.get(os.path.splitext(path)[1], "application/octet-stream"))
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
            self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
            for k, v in extra.items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def do_GET(self):
            if delay:
                time.sleep(delay)
            path = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)
            if path in ("/frame/", "/frame/index.html"):
                with open(os.path.join(frame_dist, "index.html"), encoding="utf-8") as f:
                    body = f.read().replace("__HOSTS__", json.dumps(hosts)).encode()
                return self.send(body, "index.html", {"Content-Security-Policy": "frame-ancestors " + " ".join(hosts)})
            found = None
            if path.startswith("/frame/"):
                found = under(frame_dist, path[len("/frame/"):])
            elif path.startswith("/packs/"):
                found = under(packs, path[len("/packs/"):])
            if not found:
                return self.send_error(404)
            # Revalidation, as any real host offers it: with Cache-Control
            # no-cache and no validator, the browser would download every
            # pack file again in full on each worker start.
            modified = int(os.path.getmtime(found))
            since = self.headers.get("If-Modified-Since")
            if since:
                try:
                    if int(email.utils.parsedate_to_datetime(since).timestamp()) >= modified:
                        self.send_response(304)
                        self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return
                except (TypeError, ValueError):
                    pass
            with open(found, "rb") as f:
                self.send(f.read(), found, {"Access-Control-Allow-Origin": "*", "Last-Modified": email.utils.formatdate(modified, usegmt=True)})

        do_HEAD = do_GET

    return Run


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=8103)
    parser.add_argument("--hosts", default="http://localhost:5173,http://localhost:8000")
    parser.add_argument("--packs", default=os.path.join(LIGHT, "app", "static", "packs"))
    parser.add_argument("--frame", default=os.path.join(LIGHT, "frame", "dist"))
    parser.add_argument("--delay-ms", type=float, default=0)
    args = parser.parse_args()
    hosts = [h for h in args.hosts.split(",") if h]
    server = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), handler(os.path.abspath(args.frame), os.path.abspath(args.packs), hosts, args.delay_ms / 1000))
    print(f"run site http://127.0.0.1:{args.port}/frame/ for {', '.join(hosts)}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
