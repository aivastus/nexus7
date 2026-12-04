#!/usr/bin/env python3
"""
Local iPad / Smart TV LAN debug HTTP server for `work/` (port 80 by default).
- `/` and `/index.html`: serves `work/nexus7-demo.html` with `Cache-Control: no-store`.
- `/ios`, `/ios/<stage>`, `/lg`, `/lg/<stage>`, `/tv`, `/tv/<stage>`: serves launcher with
  early error/boot telemetry beacon (`GET /log?m=...`) and `window.__NEXUS7_DEBUG__ = true`
  so devices on the LAN need zero query params and beam errors/UA/milestones to stdout.
"""

from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse
import sys

WORK_DIR = Path(__file__).resolve().parent.parent / "work"

EARLY_BEACON_JS = (
    "<script>"
    "(function(){"
    "function showErr(s){"
    "var el=document.getElementById('n7-early-err');"
    "if(!el){el=document.createElement('pre');el.id='n7-early-err';"
    "el.style.cssText='position:fixed;left:8px;top:8px;right:8px;z-index:99999;background:#200;color:#f88;border:1px solid #f44;padding:8px;font:12px monospace;white-space:pre-wrap;margin:0;';"
    "(document.body||document.documentElement).appendChild(el);}"
    "el.textContent=(el.textContent?el.textContent+'\\n':'')+s;"
    "}"
    "function send(m){try{var i=new Image();i.src='/log?m='+encodeURIComponent(String(m).slice(0,500))+'&t='+(+new Date());}catch(e){}}"
    "window.__n7Log=function(m){send(m);};"
    "window.__n7Err=function(m){send('ERR: '+m);showErr('ERR: '+m);};"
    "window.onerror=function(msg,src,line,col){"
    "if(!src&&!(line|0)&&!(col|0)&&String(msg).indexOf('Script error')===0){send('EXT-ERR: '+msg+' @0:0');return;}"
    "window.__n7Err(msg+' @'+line+':'+col);};"
    "if(window.addEventListener){window.addEventListener('unhandledrejection',function(e){window.__n7Err('REJ: '+(e&&e.reason?(e.reason.message||e.reason):'unknown'));});}"
    "send('UA: '+(navigator&&navigator.userAgent||'unknown'));"
    "})();"
    "</script>"
)


class IosDebugHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WORK_DIR), **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("Pragma", "no-cache")
        super().end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/log":
            qs = parse_qs(parsed.query)
            msg = qs.get("m", [""])[0]
            print(f"[IPAD-LOG] {self.client_address[0]}: {msg}", flush=True)
            self.send_response(204)
            self.end_headers()
            return
        for prefix in ("/ios", "/lg", "/tv"):
            if path == prefix or path.startswith(prefix + "/"):
                sub = path[len(prefix):].strip("/")
                part_js = ""
                if sub.isdigit():
                    part_js = "window.__NEXUS7_PART__=" + str(int(sub)) + ";"
                html = (WORK_DIR / "nexus7-demo.html").read_text(encoding="utf-8")
                inject = (
                    "<script>window.__NEXUS7_DEBUG__=true;" + part_js + "</script>"
                    + EARLY_BEACON_JS
                )
                html = html.replace(
                    '<script src="nexus7-demo.js"></script>',
                    inject + '<script src="/nexus7-demo.js"></script>',
                )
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
    print(f"Serving Nexus 7 work/ on http://0.0.0.0:{port} (/ , /ios , /log)", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
