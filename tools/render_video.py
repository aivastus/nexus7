#!/usr/bin/env python3
"""Render the full Nexus 7 Zig demo to a lossless 1080p / 120fps video file.

Streams raw 50Hz PAL VBL XRGB8888 (`bgr0`) frames at 1440x1080 (exact 4:3 active
area inside 1920x1080) + synchronized 44.1 kHz stereo s16le PCM directly from
`./zig-out/bin/nexus7 --dump-raw` into FFmpeg (`libx264rgb -crf 0` + lossless
FLAC audio in Matroska `.mkv`, padded to 1920x1080 and held cleanly to 120 fps).

Also records the exact VBL/timestamp of every stage transition into a companion
`.stages.json` file for automated NVlabs FLIP reference verification.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BIN = ROOT / "zig-out" / "bin" / "nexus7"
DEFAULT_OUT = ROOT / "work" / "nexus7_1080p50_lossless.mkv"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("-o", "--output", type=Path, default=DEFAULT_OUT, help="Output lossless .mkv path")
    ap.add_argument("--bin", type=Path, default=DEFAULT_BIN, help="Path to nexus7 binary")
    ap.add_argument("--fps", type=int, default=50, help="Output frame rate (default: 50Hz PAL native; supports 120)")
    ap.add_argument("--width", type=int, default=1920, help="Output width (default: 1920)")
    ap.add_argument("--height", type=int, default=1080, help="Output height (default: 1080)")
    ap.add_argument("--frames", type=int, default=None, help="Optional max 50Hz PAL VBL count")
    ap.add_argument("--end-hold", type=int, default=500, help="50Hz VBLs to hold End Screen (default: 500 = 10s)")
    ap.add_argument("--codec", choices=["libx264rgb", "ffv1"], default="libx264rgb", help="Lossless RGB video codec")
    ap.add_argument("--preset", default="ultrafast", help="x264rgb preset (default: ultrafast)")
    ap.add_argument("--stages-out", type=Path, default=None, help="Optional JSON timeline output")
    args = ap.parse_args()

    if not args.bin.exists():
        print(f"ERROR: binary not found at {args.bin}. Run `zig build -Doptimize=ReleaseFast` first.", file=sys.stderr)
        return 1

    # Exact 4:3 active frame inside target resolution (e.g. 1440x1080 inside 1920x1080)
    active_h = args.height
    active_w = min(args.width, (active_h * 4) // 3)
    active_w -= active_w & 1
    pad_x = (args.width - active_w) // 2
    pad_y = (args.height - active_h) // 2

    args.output.parent.mkdir(parents=True, exist_ok=True)
    stages_path = args.stages_out or args.output.with_suffix(".stages.json")

    with tempfile.TemporaryDirectory(prefix="nexus7_render_", dir=str(args.output.parent)) as tmpdir:
        tmp = Path(tmpdir)
        pcm_path = tmp / "audio.s16le"
        vid_only_path = tmp / "video_only.mkv"

        zig_cmd = [
            str(args.bin),
            "--dump-raw",
            f"--width={active_w}",
            f"--height={active_h}",
            f"--audio-out={pcm_path}",
            f"--end-hold={args.end_hold}",
        ]
        if args.frames is not None:
            zig_cmd.append(f"--frames={args.frames}")

        vf = f"pad={args.width}:{args.height}:{pad_x}:{pad_y}:black"
        if args.fps != 50:
            vf += f",fps={args.fps}"
        ff_cmd = [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel", "warning",
            "-f", "rawvideo",
            "-pix_fmt", "bgr0",
            "-s", f"{active_w}x{active_h}",
            "-r", "50",
            "-i", "pipe:0",
            "-vf", vf,
        ]
        if args.codec == "libx264rgb":
            ff_cmd += [
                "-c:v", "libx264rgb",
                "-crf", "0",
                "-preset", args.preset,
                "-pix_fmt", "rgb24",
            ]
        else:
            ff_cmd += [
                "-c:v", "ffv1",
                "-level", "3",
                "-pix_fmt", "bgr0",
            ]
        ff_cmd.append(str(vid_only_path))

        print(f"Rendering Nexus 7 -> {args.output}")
        print(f"  Active 4:3 render : {active_w}x{active_h} @ 50Hz PAL VBL -> {args.width}x{args.height} @ {args.fps}fps ({args.codec} lossless)")
        t0 = time.monotonic()

        zig_proc = subprocess.Popen(zig_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=False)
        ff_proc = subprocess.Popen(ff_cmd, stdin=zig_proc.stdout)
        assert zig_proc.stdout is not None
        zig_proc.stdout.close()  # Allow zig_proc to receive SIGPIPE if ffmpeg exits

        stages: list[dict] = []
        total_vbls = 0

        def read_stderr() -> None:
            nonlocal total_vbls
            assert zig_proc.stderr is not None
            for raw_line in zig_proc.stderr:
                line = raw_line.decode("utf-8", errors="replace").strip()
                if line.startswith("STAGE "):
                    parts = line.split(" ", 3)
                    vbl = int(parts[1])
                    sync = parts[2]
                    label = parts[3] if len(parts) > 3 else ""
                    stages.append({"vbl": vbl, "time_s": round(vbl / 50.0, 3), "sync": sync, "label": label})
                    print(f"  [{vbl / 50.0:6.2f}s | vbl {vbl:5d} | {sync}] {label}", flush=True)
                elif line.startswith("DONE "):
                    total_vbls = int(line.split()[1])
                elif line:
                    print(f"  [nexus7] {line}", file=sys.stderr, flush=True)

        t_err = threading.Thread(target=read_stderr, daemon=True)
        t_err.start()

        ff_rc = ff_proc.wait()
        zig_rc = zig_proc.wait()
        t_err.join()

        if zig_rc != 0 or ff_rc != 0:
            print(f"ERROR: render failed (zig={zig_rc}, ffmpeg={ff_rc})", file=sys.stderr)
            return 1

        # Mux lossless video + lossless FLAC 44.1kHz stereo audio (stream copy, <1s)
        mux_cmd = [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel", "warning",
            "-i", str(vid_only_path),
            "-f", "s16le",
            "-ar", "44100",
            "-ac", "2",
            "-i", str(pcm_path),
            "-c:v", "copy",
            "-c:a", "flac",
            "-shortest",
            str(args.output),
        ]
        subprocess.run(mux_cmd, check=True)

        elapsed = time.monotonic() - t0
        size_mb = args.output.stat().st_size / (1024 * 1024)
        dur_s = total_vbls / 50.0 if total_vbls else 0.0
        stages_path.write_text(json.dumps({
            "video": str(args.output),
            "width": args.width,
            "height": args.height,
            "active_w": active_w,
            "active_h": active_h,
            "fps": args.fps,
            "codec": args.codec,
            "total_vbls": total_vbls,
            "duration_s": round(dur_s, 3),
            "stages": stages,
        }, indent=2) + "\n")

        print(f"Done in {elapsed:.1f}s: {args.output} ({size_mb:.1f} MiB, {dur_s:.2f}s @ {args.width}x{args.height}/{args.fps}fps lossless)")
        print(f"Stage timeline saved to {stages_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
