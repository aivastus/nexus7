#!/usr/bin/env python3
"""
Nexus 7 — Single-File Asset-First JavaScript Bundler

Builds a completely self-contained, zero-dependency, highly annotated single
JavaScript file (`work/nexus7-demo.js`) from the modular ES sources in `web/js/`
and the 56 extracted binary assets in `assets/`.

Design highlights:
  1. **Assets FIRST at the top of the file**: All 56 extracted binaries are
     concatenated, gzip-compressed (level 9), Base64-encoded, and assigned to
     `globalThis.__NEXUS7_ASSET_PAK__` at the very top of `work/nexus7-demo.js`
     so the browser fetches and caches the asset payload first and unpacks it
     via native `DecompressionStream('gzip')`.
  2. **Zero external libraries, zero minification**: Preserves all comments,
     JSDoc annotations, and clean formatting. Each source module is wrapped in
     a tidy lexical IIFE returning its exported symbols so per-part constants
     (`SRC_W`, `SRC_H`, etc.) stay cleanly isolated.
  3. **Standalone HTML launcher**: Also generates a minimal `work/nexus7-demo.html`
     that simply loads `<script src="nexus7-demo.js"></script>`.

Usage:
    python3 tools/build_web_bundle.py
"""

from __future__ import annotations

import base64
import gzip
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = ROOT / "assets"
WEB_JS_DIR = ROOT / "web" / "js"
OUT_JS = ROOT / "work" / "nexus7-demo.js"
OUT_HTML = ROOT / "work" / "nexus7-demo.html"

# Exact dependency-ordered list of modular ES files under `web/js/`
# (`engine/fixed.js` goes first so ES5 polyfills for iOS 7.1.2–9 install immediately!)
MODULE_ORDER = [
    "engine/fixed.js",
    "engine/wide_bg_wings.js",
    "assets.js",
    "engine/mod_player.js",
    "engine/part01_intro.js",
    "engine/part02_voxel.js",
    "engine/part03_title.js",
    "engine/part04_sphere.js",
    "engine/part05_gouraud.js",
    "engine/part06_crack.js",
    "engine/part07_beams.js",
    "engine/part08_void.js",
    "engine/part09_warper.js",
    "engine/part10_flash.js",
    "engine/part11_morph.js",
    "engine/part12_plasma.js",
    "engine/part13_scroller.js",
    "engine/part14_end.js",
    "engine/demo.js",
    "audio_driver.js",
    "main.js",
]

# Regex patterns for ES module syntax transformation
RE_IMPORT = re.compile(
    r"^\s*import\s+(?:[\s\S]*?\s+from\s+)?['\"][^'\"]+['\"]\s*;?\s*$",
    re.MULTILINE,
)
RE_REEXPORT_NAMED = re.compile(
    r"^\s*export\s*\{([^}]+)\}\s*(?:from\s*['\"][^'\"]+['\"])?\s*;?\s*$",
    re.MULTILINE,
)
RE_EXPORT_DECL = re.compile(
    r"^(\s*)export\s+(async\s+function|function|class|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)",
    re.MULTILINE,
)


def read_asset_manifest() -> list[str]:
    """Extracts exact ASSET_MANIFEST ordering directly from `web/js/assets.js`."""
    src = (WEB_JS_DIR / "assets.js").read_text(encoding="utf-8")
    m = re.search(r"export const ASSET_MANIFEST\s*=\s*\[([\s\S]*?)\];", src)
    if not m:
        raise RuntimeError("Could not find ASSET_MANIFEST in web/js/assets.js")
    names = re.findall(r"'([^']+)'", m.group(1))
    if len(names) != 56:
        raise RuntimeError(f"Expected 56 assets in ASSET_MANIFEST, found {len(names)}")
    return names


def build_asset_pack_js(asset_names: list[str]) -> tuple[str, int, int]:
    """Packs all 56 binary assets into a deterministic gzip-compressed Base64 block."""
    chunks: list[bytes] = []
    entries: list[list[object]] = []
    for name in asset_names:
        path = ASSETS_DIR / name
        if not path.is_file():
            raise FileNotFoundError(
                f"Missing extracted asset: {path} (run extraction script first)"
            )
        data = path.read_bytes()
        chunks.append(data)
        entries.append([name, len(data)])

    raw_blob = b"".join(chunks)
    # mtime=0 ensures byte-for-byte reproducible gzip output
    gz_blob = gzip.compress(raw_blob, compresslevel=9, mtime=0)
    b64_str = base64.b64encode(gz_blob).decode("ascii")

    entry_lines = ",\n".join(
        f"    [{json.dumps(name)}, {size}]" for name, size in entries
    )
    js = f"""/* ============================================================================
 * PART 1: EMBEDDED BINARY ASSET PACK (PLACED FIRST FOR BROWSER CACHING)
 * ============================================================================
 * All {len(entries)} extracted Nexus 7 Amiga AGA assets ({len(raw_blob):,} bytes raw,
 * {len(gz_blob):,} bytes gzip-9, {len(b64_str):,} bytes Base64) are placed at the
 * top of this file so the browser downloads & caches them immediately before
 * parsing the engine, then unpacks them via native `DecompressionStream('gzip')`
 * (or the built-in pure-JS RFC 1951/1952 gunzip fallback on iOS 9–16.3 Safari).
 */
(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : self)).__NEXUS7_ASSET_PAK__ = {{
  version: 1,
  compression: 'gzip',
  totalRawBytes: {len(raw_blob)},
  entries: [
{entry_lines}
  ],
  gzipBase64: "{b64_str}",
}};
"""
    return js, len(raw_blob), len(gz_blob)


RE_TOKEN_SCAN = re.compile(
    r"/\*[\s\S]*?\*/"         # block comment (keep untouched)
    r"|//[^\n]*"              # line comment (keep untouched)
    r"|'(?:\\.|[^'\\])*'"     # single-quoted string (keep untouched)
    r'|"(?:\\.|[^"\\])*"'     # double-quoted string (keep untouched)
    r"|\b(?:let|const)\b"     # ES6 let/const keyword -> var for iOS 9.3.5 Safari!
)


def _skip_ws_and_comments(code: str, i: int) -> int:
    n = len(code)
    while i < n:
        ch = code[i]
        if ch in " \t\r\n":
            i += 1
        elif code[i : i + 2] == "//":
            nl = code.find("\n", i + 2)
            i = n if nl < 0 else nl + 1
        elif code[i : i + 2] == "/*":
            end = code.find("*/", i + 2)
            i = n if end < 0 else end + 2
        else:
            break
    return i


def _find_matching_delim(code: str, open_pos: int, open_ch: str, close_ch: str) -> int:
    """Finds matching `)` or `}` while skipping comments and string literals."""
    n = len(code)
    depth = 0
    i = open_pos
    while i < n:
        ch = code[i]
        if ch == "'" or ch == '"':
            q = ch
            i += 1
            while i < n:
                if code[i] == "\\":
                    i += 2
                elif code[i] == q:
                    i += 1
                    break
                else:
                    i += 1
            continue
        if code[i : i + 2] == "//":
            nl = code.find("\n", i + 2)
            i = n if nl < 0 else nl + 1
            continue
        if code[i : i + 2] == "/*":
            end = code.find("*/", i + 2)
            i = n if end < 0 else end + 2
            continue
        if ch == open_ch:
            depth += 1
        elif ch == close_ch:
            depth -= 1
            if depth == 0:
                return i
        i += 1
    raise RuntimeError(f"Unmatched {open_ch} at offset {open_pos}")


def _lower_default_params(params: str, mbody: str) -> tuple[str, str]:
    """Converts ES6 `(a, b = expr)` into ES5 `(a, b) { if (b === undefined) b = expr;`."""
    inner = params[1:-1]
    if "=" not in inner:
        return params, mbody
    raw_items = [p.strip() for p in inner.split(",")]
    clean_params: list[str] = []
    init_stmts: list[str] = []
    for item in raw_items:
        if not item:
            continue
        if "=" in item:
            name, default_expr = item.split("=", 1)
            name = name.strip()
            default_expr = default_expr.strip()
            clean_params.append(name)
            init_stmts.append(f"if ({name} === undefined) {name} = {default_expr};")
        else:
            clean_params.append(item)
    if not init_stmts:
        return params, mbody
    new_params = "(" + ", ".join(clean_params) + ")"
    inject = " " + " ".join(init_stmts)
    new_body = "{" + inject + mbody[1:]
    return new_params, new_body


def lower_es6_classes_to_es5(code: str) -> str:
    """
    Lowers flat ES6 `class Name { constructor(...) {...} method(...) {...} }`
    declarations into pure ES5 `function Name(...) {...}` + `Name.prototype.method`
    assignments so even iOS 7.1.2 Safari (2014) parses and runs the bundle!
    """
    out: list[str] = []
    n = len(code)
    i = 0
    while i < n:
        ch = code[i]
        # Skip comments & strings verbatim
        if ch == "'" or ch == '"':
            q = ch
            start = i
            i += 1
            while i < n:
                if code[i] == "\\":
                    i += 2
                elif code[i] == q:
                    i += 1
                    break
                else:
                    i += 1
            out.append(code[start:i])
            continue
        if code[i : i + 2] == "//":
            nl = code.find("\n", i + 2)
            end = n if nl < 0 else nl + 1
            out.append(code[i:end])
            i = end
            continue
        if code[i : i + 2] == "/*":
            end = code.find("*/", i + 2)
            end = n if end < 0 else end + 2
            out.append(code[i:end])
            i = end
            continue

        # Match top-level `class Name {`
        m = re.match(r"class\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\{", code[i:])
        if m and (i == 0 or not (code[i - 1].isalnum() or code[i - 1] in "_$.")):
            cls_name = m.group(1)
            body_open = i + m.end() - 1
            body_close = _find_matching_delim(code, body_open, "{", "}")

            # Parse methods inside the class body
            parts: list[str] = []
            has_ctor = False
            j = body_open + 1
            while j < body_close:
                next_j = _skip_ws_and_comments(code, j)
                leading = code[j:next_j]
                j = next_j
                if j >= body_close:
                    if leading.strip():
                        parts.append(leading)
                    break
                if code[j] == ";":
                    j += 1
                    continue
                mm = re.match(r"([A-Za-z_$][A-Za-z0-9_$]*)\s*\(", code[j:body_close])
                if not mm:
                    raise RuntimeError(
                        f"Unexpected token in class {cls_name}: {code[j:j+40]!r}"
                    )
                mname = mm.group(1)
                p_open = j + mm.end() - 1
                p_close = _find_matching_delim(code, p_open, "(", ")")
                params = code[p_open : p_close + 1]
                b_open = _skip_ws_and_comments(code, p_close + 1)
                if code[b_open] != "{":
                    raise RuntimeError(f"Expected '{{' for method {cls_name}.{mname}")
                b_close = _find_matching_delim(code, b_open, "{", "}")
                mbody = code[b_open : b_close + 1]
                params, mbody = _lower_default_params(params, mbody)

                # Strip 2-space class indentation from leading comments
                lead_clean = re.sub(r"\n  ", "\n", leading)
                if mname == "constructor":
                    has_ctor = True
                    parts.append(f"{lead_clean}function {cls_name}{params} {mbody}")
                else:
                    parts.append(
                        f"{lead_clean}{cls_name}.prototype.{mname} = function {params} {mbody};"
                    )
                j = b_close + 1

            if not has_ctor:
                parts.insert(0, f"function {cls_name}() {{}}")
            out.append("\n".join(parts))
            i = body_close + 1
            continue

        out.append(ch)
        i += 1
    return "".join(out)


def lower_let_const_to_var(code: str) -> str:
    """
    Replaces `let`/`const` declarations in code tokens (never inside comments
    or string literals) with `var` so iOS 7.1.2–9.3.5 Safari parses cleanly.
    """
    return RE_TOKEN_SCAN.sub(
        lambda m: "var" if m.group(0) in ("let", "const") else m.group(0),
        code,
    )


def transform_es_module(
    mod_index: int, rel_path: str, src: str, already_bound: set[str]
) -> tuple[str, list[str]]:
    """
    Converts a clean ES module into a lexically scoped iOS 9–compatible IIFE
    returning its exports while preserving every comment, JSDoc, and blank line intact.
    """
    # 1. Strip ES `import ... from '...'` statements, preserving any `orig as alias` bindings
    alias_lines: list[str] = []

    def _strip_import(match: re.Match[str]) -> str:
        stmt = match.group(0)
        braces = re.search(r"\{([\s\S]*?)\}", stmt)
        if braces:
            for item in braces.group(1).split(","):
                m_as = re.match(
                    r"^\s*([A-Za-z_$][A-Za-z0-9_$]*)\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*$",
                    item,
                )
                if m_as:
                    alias_lines.append(f"var {m_as.group(2)} = {m_as.group(1)};")
        return ""

    body = RE_IMPORT.sub(_strip_import, src)

    # 2. Strip re-export statements like `export { PAL_VBL_HZ };`
    body = RE_REEXPORT_NAMED.sub("", body)

    # 3. Collect all `export const/let/function/class Name` declarations
    exported: list[str] = []

    def _replace_export(match: re.Match[str]) -> str:
        indent, kw, name = match.group(1), match.group(2), match.group(3)
        if name not in exported:
            exported.append(name)
        return f"{indent}{kw} {name}"

    body = RE_EXPORT_DECL.sub(_replace_export, body).strip()
    body = lower_es6_classes_to_es5(body)
    body = lower_let_const_to_var(body)
    if alias_lines:
        body = "\n".join(alias_lines) + "\n\n" + body

    # Avoid re-binding names already bound in the outer bundle scope
    outer_exports = [name for name in exported if name not in already_bound]
    already_bound.update(outer_exports)

    indented = "\n".join(("  " + line if line else "") for line in body.splitlines())
    header = (
        f"  /* {'=' * 74}\n"
        f"   * MODULE: web/js/{rel_path}\n"
        f"   * {'=' * 74} */\n"
    )

    if outer_exports:
        mod_var = f"__mod{mod_index}"
        ret_pairs = ", ".join(f"{name}: {name}" for name in outer_exports)
        var_decls = ", ".join(f"{name} = {mod_var}.{name}" for name in outer_exports)
        wrapped = (
            f"{header}"
            f"  var {mod_var} = (function () {{\n"
            f"{indented}\n"
            f"    return {{ {ret_pairs} }};\n"
            f"  }})();\n"
            f"  var {var_decls};\n"
        )
    else:
        wrapped = (
            f"{header}"
            f"  (function () {{\n"
            f"{indented}\n"
            f"  }})();\n"
        )

    return wrapped, outer_exports


def build_bundle() -> None:
    asset_names = read_asset_manifest()
    asset_pack_js, raw_bytes, gz_bytes = build_asset_pack_js(asset_names)

    already_bound: set[str] = set()
    module_blocks: list[str] = []
    for idx, rel in enumerate(MODULE_ORDER):
        path = WEB_JS_DIR / rel
        if not path.is_file():
            raise FileNotFoundError(f"Missing JS module: {path}")
        src = path.read_text(encoding="utf-8")
        wrapped, _ = transform_es_module(idx, rel, src, already_bound)
        module_blocks.append(wrapped)

    bundle = f"""/**
 * ============================================================================
 * NEXUS 7 — Andromeda (1994, Amiga AGA)
 * Single-File Pure JavaScript Browser Port (Zero External Dependencies)
 * ============================================================================
 *
 * Generated by `tools/build_web_bundle.py` from `web/js/` + `assets/`.
 *
 * Layout:
 *   1. Top of file: Embedded gzip-9 Base64 pack of all 56 extracted AGA assets
 *      (`__NEXUS7_ASSET_PAK__`) so the browser caches assets first.
 *   2. Engine & UI: Complete 4-channel Paula ProTracker player (`ModPlayer`),
 *      inline-Blob `AudioWorkletProcessor` (with `ScriptProcessorNode` fallback
 *      back to iOS 9 Safari), pure-JS RFC 1951/1952 `gunzip` fallback, all 14
 *      reverse-engineered AGA demo parts (18 stages), and 4:3 pixel-crisp
 *      Canvas2D player.
 *
 * Usage:
 *   Drop `<script src="nexus7-demo.js"></script>` into any HTML page (or open
 *   `work/nexus7-demo.html`) — zero server or build step required.
 */

{asset_pack_js}
/* ============================================================================
 * PART 2: PURE JAVASCRIPT ENGINE, MOD PLAYER, AUDIO DRIVER, & BROWSER RUNTIME
 * ============================================================================ */
(function () {{
  'use strict';
  var __root = typeof globalThis !== 'undefined'
    ? globalThis
    : (typeof window !== 'undefined' ? window : self);

{chr(10).join(module_blocks)}
  // Expose clean programmatic API for host pages and headless verification
  __root.Nexus7Demo = Object.freeze({{
    ASSET_MANIFEST: ASSET_MANIFEST,
    ActiveStage: ActiveStage,
    STAGE_MENU: STAGE_MENU,
    ModPlayer: ModPlayer,
    DemoEngine: DemoEngine,
    WebAudioDriver: WebAudioDriver,
    gunzipBytesSync: gunzipBytesSync,
    loadAllAssets: loadAllAssets,
    unpackEmbeddedAssets: unpackEmbeddedAssets,
    bootNexus7Demo: bootNexus7Demo,
  }});
}})();
"""

    OUT_JS.parent.mkdir(parents=True, exist_ok=True)
    OUT_JS.write_text(bundle, encoding="utf-8")

    launcher_html = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#000000" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <title>Nexus 7</title>
</head>
<body style="margin:0;background:#000">
  <script src="nexus7-demo.js"></script>
</body>
</html>
"""
    OUT_HTML.write_text(launcher_html, encoding="utf-8")
    (OUT_HTML.parent / "index.html").write_text(launcher_html, encoding="utf-8")

    wake_src = ROOT / "web" / "wake.mp4"
    if wake_src.exists():
        shutil.copy2(wake_src, OUT_JS.parent / "wake.mp4")

    out_size = OUT_JS.stat().st_size
    print(f"Built {OUT_JS.relative_to(ROOT)} ({out_size:,} bytes / {out_size / 1024:.1f} KB)")
    print(f"  Assets: {len(asset_names)} files, {raw_bytes:,} B raw -> {gz_bytes:,} B gzip-9")
    print(f"  Code:   {len(MODULE_ORDER)} modular ES files bundled with comments intact")
    print(f"Built {OUT_HTML.relative_to(ROOT)} ({OUT_HTML.stat().st_size} bytes)")

    # Syntax-check the generated bundle with Node.js if available
    node = shutil.which("node")
    if node:
        res = subprocess.run([node, "--check", str(OUT_JS)], capture_output=True, text=True)
        if res.returncode != 0:
            print("ERROR: node --check failed on generated bundle!", file=sys.stderr)
            print(res.stderr, file=sys.stderr)
            sys.exit(1)
        print("Verified JS syntax via `node --check`: OK")


if __name__ == "__main__":
    build_bundle()
