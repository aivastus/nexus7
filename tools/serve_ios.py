#!/usr/bin/env python3
"""
Local iPad / Smart TV LAN debug & deep-telemetry HTTP server for `work/` (port 80 by default).
- `/` and `/index.html`: serves `work/nexus7-demo.html` with `Cache-Control: no-store`.
- `/ios`, `/ipad`, `/ipad5`, `/lg`, `/tv` (and `/<route>/<stage>`): serves debug launcher
  with early error/boot/stage/performance telemetry (`GET|POST /log`) streamed to stdout,
  `/tmp/nexus7_tv_logs/telemetry.jsonl`, and per-device `/tmp/nexus7_tv_logs/<ip>.jsonl`.
- `/logs`: live plain-text tail of recorded telemetry events (`?n=200` / `?ip=...`).
- `/devices`: live per-device summary of connected devices and their latest telemetry.
"""

from collections import deque
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse
import datetime
import json
import sys
import threading

WORK_DIR = Path(__file__).resolve().parent.parent / "work"
LOG_DIR = Path("/tmp/nexus7_tv_logs")
LOG_DIR.mkdir(parents=True, exist_ok=True)
LOG_FILE = LOG_DIR / "telemetry.jsonl"
LOG_LOCK = threading.Lock()
LOG_RING = deque(maxlen=800)
DEV_SUMMARY = {}


def record_log(ip, seq, client_ts, msg):
    now_iso = datetime.datetime.now().strftime("%H:%M:%S.%f")[:-3]
    seq_tag = f"#{seq}" if seq else ""
    line = f"[{now_iso} {ip}{seq_tag}] {msg}"
    rec = {"ts": now_iso, "ip": ip, "seq": seq, "ct": client_ts, "msg": msg}
    safe_ip = "".join(c if (c.isalnum() or c in ".-_") else "_" for c in str(ip))
    dev_file = LOG_DIR / f"{safe_ip}.jsonl"
    with LOG_LOCK:
        LOG_RING.append((ip, line))
        payload = json.dumps(rec) + "\n"
        with LOG_FILE.open("a", encoding="utf-8") as fh:
            fh.write(payload)
        with dev_file.open("a", encoding="utf-8") as dfh:
            dfh.write(payload)
        ds = DEV_SUMMARY.setdefault(ip, {"first": now_iso, "count": 0})
        ds["last"] = now_iso
        ds["count"] += 1
        ds["last_msg"] = msg
        if msg.startswith("UA: "):
            ds["ua"] = msg[4:]
        elif msg.startswith("CAPS "):
            ds["caps"] = msg[5:]
    print(f"[DEV-LOG] {line}", flush=True)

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
    "var seq=0;"
    "function send(m){"
    "try{"
    "seq++;"
    "var s=String(m).slice(0,1500);"
    "var url='/log?seq='+seq+'&m='+encodeURIComponent(s)+'&t='+(+new Date());"
    "var i=new Image();i.src=url;"
    "}catch(e){}"
    "}"
    "window.__n7Log=function(m){send(m);};"
    "window.__n7Err=function(m){send('ERR: '+m);showErr('ERR: '+m);};"
    "window.onerror=function(msg,src,line,col,err){"
    "if(!src&&!(line|0)&&!(col|0)&&String(msg).indexOf('Script error')===0){send('EXT-ERR: '+msg+' @0:0');return;}"
    "var st=(err&&err.stack)?(' | '+String(err.stack).replace(/\\s+/g,' ')):'';"
    "window.__n7Err(msg+' @'+(src||'')+':'+line+':'+col+st);"
    "};"
    "if(window.addEventListener){window.addEventListener('unhandledrejection',function(e){"
    "var r=e&&e.reason;"
    "window.__n7Err('REJ: '+(r?(r.stack||r.message||r):'unknown'));"
    "});}"
    "var scr=(typeof screen!=='undefined')?(screen.width+'x'+screen.height):'?';"
    "var dpr=(typeof devicePixelRatio!=='undefined')?devicePixelRatio:1;"
    "var cor=(navigator&&navigator.hardwareConcurrency)||'?';"
    "var mem=(navigator&&navigator.deviceMemory)||'?';"
    "send('UA: '+(navigator&&navigator.userAgent||'unknown')+' | scr='+scr+' dpr='+dpr+' cores='+cor+' ram='+mem);"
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

    def log_message(self, format, *args):
        # Suppress noisy `/log?...` HTTP access lines so telemetry stream stays readable
        path = getattr(self, "path", "")
        if path.startswith("/log?"):
            return
        super().log_message(format, *args)

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == "/log":
            n = int(self.headers.get("Content-Length", "0") or "0")
            raw = self.rfile.read(min(n, 65536)).decode("utf-8", "replace")
            msg = raw
            try:
                j = json.loads(raw)
                if isinstance(j, dict) and "m" in j:
                    msg = str(j["m"])
            except Exception:
                pass
            record_log(self.client_address[0], "", "", msg)
            self.send_response(204)
            self.end_headers()
            return
        self.send_error(404)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/log":
            qs = parse_qs(parsed.query)
            msg = qs.get("m", [""])[0]
            seq = qs.get("seq", [""])[0]
            ct = qs.get("t", [""])[0]
            record_log(self.client_address[0], seq, ct, msg)
            self.send_response(204)
            self.end_headers()
            return
        if path == "/logs":
            qs = parse_qs(parsed.query)
            n = max(1, min(400, int(qs.get("n", ["200"])[0])))
            want_ip = qs.get("ip", [""])[0]
            with LOG_LOCK:
                rows = [ln for (ip, ln) in LOG_RING if not want_ip or ip == want_ip]
            body = ("\n".join(rows[-n:]) + ("\n" if rows else "(no telemetry yet)\n")).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path == "/devices":
            with LOG_LOCK:
                out = []
                for ip, ds in DEV_SUMMARY.items():
                    out.append(
                        f"=== {ip} (msgs={ds['count']}, first={ds['first']}, last={ds['last']}) ===\n"
                        f"  UA:   {ds.get('ua', '?')}\n"
                        f"  CAPS: {ds.get('caps', '?')}\n"
                        f"  LAST: {ds.get('last_msg', '')}\n"
                        f"  LOG:  /logs?ip={ip}"
                    )
            body = ("\n\n".join(out) + ("\n" if out else "(no devices recorded yet)\n")).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        for prefix in ("/ios", "/ipad", "/ipad5", "/lg", "/tv", "/edge", "/egde", "/fw11", "/firefox"):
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
    print(
        f"Serving Nexus 7 work/ on http://0.0.0.0:{port} (/ , /ipad , /ipad5 , /ios , /lg , /tv , /edge , /fw11 , /logs , /devices) -> {LOG_DIR}",
        flush=True,
    )
    srv.serve_forever()


if __name__ == "__main__":
    main()
