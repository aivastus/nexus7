#!/usr/bin/env python3
"""
Local iPad / LAN debug HTTP server for `work/` (port 80 by default).
- `/` and `/index.html`: serves `work/nexus7-demo.html` with `Cache-Control: no-store`.
- `/ios` and `/ios/<stage>`: serves launcher with `window.__NEXUS7_DEBUG__ = true`
  (plus optional stage number `/ios/16`) so `http://m1.local/ios` needs zero query params.
"""

from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys

WORK_DIR = Path(__file__).resolve().parent.parent / "work"


class IosDebugHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WORK_DIR), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("Pragma", "no-cache")
        super().end_headers()

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/ios" or path.startswith("/ios/"):
            sub = path[4:].strip("/")
            part_js = ""
            if sub.isdigit():
                part_js = "window.__NEXUS7_PART__=" + str(int(sub)) + ";"
            html = (WORK_DIR / "nexus7-demo.html").read_text(encoding="utf-8")
            inject = "<script>window.__NEXUS7_DEBUG__=true;" + part_js + "</script>"
            html = html.replace('<script src="nexus7-demo.js"></script>', inject + '<script src="/nexus7-demo.js"></script>')
            body = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 80
    srv = ThreadingHTTPServer(("0.0.0.0", port), IosDebugHandler)
    print(f"Serving Nexus 7 work/ on http://0.0.0.0:{port} (/ and /ios)", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
