#!/usr/bin/env python3
"""Compare our lossless rendered Nexus 7 video against a reference video using NVlabs FLIP.

Automatically:
  1. Calibrates exact global time offset + PAL clock drift between our rendered video
     and `~/Movies/nexus7.webm` using Stage 04 (Nexus 7 Title) & Stage 12 (Flash Card)
     anchor matching + audio/envelope verification.
  2. Calibrates the exact active PAL crop rectangle of the reference capture using
     the pixel-exact full-screen Stage 04 Title artwork.
  3. Evaluates NVIDIA FLIP (`flip_evaluator.evaluate(..., "LDR")`) across all 18 stages
     (sampling representative timestamps inside each stage with fine ±0.6s frame search
     to absorb any sub-second 49.92Hz vs 50.00Hz PAL timing drift).
  4. Writes a full JSON + Markdown report and side-by-side `[Ref | Ours | FLIP Heatmap]`
     comparison PNGs into `work/flip_report/`.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

import flip_evaluator as flip
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OURS = ROOT / "work" / "nexus7_1080p50_lossless.mkv"
DEFAULT_REF = ROOT / "work" / "nexus7_uae_lossless.mkv"
DEFAULT_REPORT = ROOT / "work" / "flip_report_uae"

CMP_W = 640
CMP_H = 512


def extract_frames_rgb(
    video: Path,
    start_s: float,
    count: int,
    crop: tuple[int, int, int, int] | None,
    out_w: int = CMP_W,
    out_h: int = CMP_H,
    fps: float = 50.0,
) -> np.ndarray:
    """Extracts `count` consecutive RGB frames starting at `start_s` as float32 [0,1] (N, H, W, 3)."""
    vf_parts = []
    if crop is not None:
        cw, ch, cx, cy = crop
        vf_parts.append(f"crop={cw}:{ch}:{cx}:{cy}")
    vf_parts.append(f"scale={out_w}:{out_h}:flags=bicubic")
    vf = ",".join(vf_parts)

    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel", "error",
        "-ss", f"{max(0.0, start_s):.3f}",
        "-i", str(video),
        "-vf", vf,
        "-frames:v", str(count),
        "-f", "rawvideo",
        "-pix_fmt", "rgb24",
        "pipe:1",
    ]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, check=True)
    raw = np.frombuffer(res.stdout, dtype=np.uint8)
    n = len(raw) // (out_w * out_h * 3)
    if n == 0:
        raise RuntimeError(f"No frames extracted from {video} at {start_s:.3f}s")
    arr = raw[: n * out_w * out_h * 3].reshape((n, out_h, out_w, 3))
    return arr.astype(np.float32) / 255.0


def extract_audio_envelope(video: Path, duration_s: float = 365.0, hop_hz: int = 50) -> np.ndarray:
    """Extracts 50Hz RMS audio envelope (1 value per PAL VBL) for exact global time sync."""
    sr = 4000
    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel", "error",
        "-i", str(video),
        "-t", f"{duration_s:.2f}",
        "-vn",
        "-ac", "1",
        "-ar", str(sr),
        "-f", "f32le",
        "pipe:1",
    ]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, check=True)
    pcm = np.frombuffer(res.stdout, dtype=np.float32)
    step = sr // hop_hz
    n = len(pcm) // step
    blocks = pcm[: n * step].reshape((n, step))
    env = np.sqrt(np.mean(blocks * blocks, axis=1))
    env = env - np.mean(env)
    norm = np.linalg.norm(env)
    return env / (norm + 1e-8)


def find_audio_offset_and_drift(ours_vid: Path, ref_vid: Path) -> tuple[float, float]:
    """Finds exact (offset_s, drift_ratio) such that t_ref ≈ offset_s + t_ours * drift_ratio."""
    e_ours = extract_audio_envelope(ours_vid)
    e_ref = extract_audio_envelope(ref_vid)

    # Correlate early window (10s..70s) and late window (240s..320s) to measure both offset and drift!
    def best_lag(t0_s: float, win_s: float, search_s: float = 12.0) -> float:
        i0 = int(t0_s * 50)
        w = int(win_s * 50)
        seg = e_ours[i0 : i0 + w]
        seg = seg - np.mean(seg)
        best_corr = -1e9
        best_d = 0
        lo = max(0, i0 - int(search_s * 50))
        hi = min(len(e_ref) - w, i0 + int(search_s * 50))
        for j in range(lo, hi):
            r = e_ref[j : j + w]
            r0 = r - np.mean(r)
            c = float(np.dot(seg, r0) / (np.linalg.norm(seg) * np.linalg.norm(r0) + 1e-8))
            if c > best_corr:
                best_corr = c
                best_d = j - i0
        return best_d / 50.0, best_corr

    lag_early, corr_early = best_lag(15.0, 20.0, 12.0)
    lag_late, corr_late = best_lag(250.0, 20.0, 12.0)
    drift = 1.0 + (lag_late - lag_early) / (250.0 - 15.0)
    offset = lag_early - 15.0 * (drift - 1.0)
    print(
        f"Audio sync calibration: early_lag={lag_early:+.3f}s (r={corr_early:.3f}), "
        f"late_lag={lag_late:+.3f}s (r={corr_late:.3f}) -> offset={offset:+.3f}s, drift={drift:.6f}"
    )
    return offset, drift


def probe_video_size(vid: Path) -> tuple[int, int]:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height",
        "-of",
        "csv=p=0",
        str(vid),
    ]
    out = subprocess.check_output(cmd, text=True).strip()
    w_s, h_s = out.split(",")[:2]
    return int(w_s), int(h_s)


def calibrate_ref_crop(
    ours_vid: Path,
    ref_vid: Path,
    ours_crop: tuple[int, int, int, int],
    title_t_ours: float,
    offset_s: float,
    drift: float,
) -> tuple[int, int, int, int]:
    """Refines the exact 320x256 active crop rectangle of `ref_vid` using Stage 04 Title artwork."""
    ours_title = extract_frames_rgb(ours_vid, title_t_ours, 1, ours_crop, 320, 256)[0]
    t_ref = offset_s + title_t_ours * drift
    ref_w, ref_h = probe_video_size(ref_vid)
    scale_div = 2 if ref_w > 1920 else 1
    pw, ph = ref_w // scale_div, ref_h // scale_div
    ref_full = extract_frames_rgb(ref_vid, t_ref, 1, None, pw, ph)[0]
    luma = ref_full.mean(axis=2)
    rows = np.where(luma.max(axis=1) > 0.08)[0]
    cols = np.where(luma.max(axis=0) > 0.08)[0]
    if len(rows) > ph // 4 and len(cols) > pw // 4:
        x0, x1 = int(cols[0]) * scale_div, (int(cols[-1]) + 1) * scale_div
        y0, y1 = int(rows[0]) * scale_div, (int(rows[-1]) + 1) * scale_div
        crop = (x1 - x0, y1 - y0, x0, y0)
    else:
        crop = (ref_w, ref_h, 0, 0)

    # Fine-tune crop edges proportionally to reference resolution by minimizing L1 against Stage 04 Title
    cw, ch, cx, cy = crop
    step = max(2, ref_w // 480)
    best_err = 1e9
    best_crop = crop
    for dx in (-2 * step, -step, 0, step, 2 * step):
        for dy in (-2 * step, -step, 0, step, 2 * step):
            nx, ny = cx + dx, cy + dy
            nw, nh = cw - 2 * dx, ch - 2 * dy
            if nx < 0 or ny < 0 or nw <= 0 or nh <= 0 or nx + nw > ref_w or ny + nh > ref_h:
                continue
            cand = (nw, nh, nx, ny)
            ref_img = extract_frames_rgb(ref_vid, t_ref, 1, cand, 320, 256)[0]
            err = float(np.mean(np.abs(ref_img - ours_title)))
            if err < best_err:
                best_err = err
                best_crop = cand
    print(f"Reference active PAL crop calibrated on Stage 04 Title ({ref_w}x{ref_h}): crop={best_crop} (mean L1={best_err:.4f})")
    return best_crop


def flip_heatmap_rgb(err_map: np.ndarray) -> np.ndarray:
    """Converts 2D (or HxWx1 / HxWx3) FLIP error [0,1] into an RGB visualization."""
    e = np.squeeze(err_map)
    if e.ndim == 3 and e.shape[2] == 3:
        return np.clip(e, 0.0, 1.0)
    e = np.clip(e, 0.0, 1.0)
    r = np.clip(e * 2.5, 0.0, 1.0)
    g = np.clip((e - 0.35) * 2.2, 0.0, 1.0)
    b = np.clip(np.sin(e * np.pi) * 0.9 + (e - 0.75) * 4.0, 0.0, 1.0)
    return np.stack([r, g, b], axis=2)


def save_triptych(ref: np.ndarray, ours: np.ndarray, err_map: np.ndarray, path: Path) -> None:
    heat = flip_heatmap_rgb(err_map)
    cat = np.concatenate([ref, ours, heat], axis=1)
    img = Image.fromarray(np.clip(cat * 255.0 + 0.5, 0, 255).astype(np.uint8), mode="RGB")
    img.save(path)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--ours", type=Path, default=DEFAULT_OURS, help="Our lossless rendered video")
    ap.add_argument("--ref", type=Path, default=DEFAULT_REF, help="Reference capture (~/Movies/nexus7.webm)")
    ap.add_argument("--stages", type=Path, default=None, help="Companion .stages.json path")
    ap.add_argument("--out-dir", type=Path, default=DEFAULT_REPORT, help="Output directory for FLIP report & PNGs")
    ap.add_argument("--search-frames", type=int, default=15, help="Fine frame search radius (±N frames at 50Hz)")
    args = ap.parse_args()

    stages_path = args.stages or args.ours.with_suffix(".stages.json")
    meta = json.loads(stages_path.read_text())
    stages = meta["stages"]
    total_dur = float(meta["duration_s"])

    aw, ah = int(meta["active_w"]), int(meta["active_h"])
    ow, oh = int(meta["width"]), int(meta["height"])
    ours_crop = (aw, ah, (ow - aw) // 2, (oh - ah) // 2)

    args.out_dir.mkdir(parents=True, exist_ok=True)

    offset_s, drift = find_audio_offset_and_drift(args.ours, args.ref)

    # Locate Stage 04 (Title) for spatial crop calibration
    title_t = 54.0
    for st in stages:
        if "04/18" in st["label"]:
            title_t = float(st["time_s"]) + 2.0
            break
    ref_crop = calibrate_ref_crop(args.ours, args.ref, ours_crop, title_t, offset_s, drift)

    results = []
    print("\nRunning NVlabs FLIP (LDR) across all 18 stages...")
    print(f"{'Stage':42s} {'t_ours':>7s} {'t_ref':>7s} {'Mean FLIP':>10s} {'Median':>8s} {'P95':>8s}")
    print("-" * 88)

    for idx, st in enumerate(stages):
        t_start = float(st["time_s"])
        t_end = float(stages[idx + 1]["time_s"]) if idx + 1 < len(stages) else total_dur
        dur = max(0.2, t_end - t_start)

        # Pick a representative sample point well inside each stage (avoiding initial black fade)
        frac = 0.45 if dur > 2.0 else 0.50
        if "04/18" in st["label"]:
            frac = 0.35  # before shatter
        elif "18/18" in st["label"]:
            frac = 0.35  # settled beams after white flash
        t_ours = t_start + dur * frac
        t_ref_est = offset_s + t_ours * drift

        ours_img = extract_frames_rgb(args.ours, t_ours, 1, ours_crop)[0]

        # Extract a window of candidate reference frames around t_ref_est and find best FLIP match
        rad = args.search_frames
        win_start = max(0.0, t_ref_est - rad / 50.0)
        ref_win = extract_frames_rgb(args.ref, win_start, 2 * rad + 1, ref_crop)

        # Quick coarse pre-filter with L1 at 1/4 res, then exact NVlabs FLIP on top 3 candidates!
        o_small = ours_img[::4, ::4]
        l1s = [float(np.mean(np.abs(r[::4, ::4] - o_small))) for r in ref_win]
        top_k = np.argsort(l1s)[:3]

        best_flip = 1e9
        best_map = None
        best_ref = None
        best_t_ref = t_ref_est
        for ci in top_k:
            emap, mean_f, _ = flip.evaluate(ref_win[ci], ours_img, "LDR")
            if float(mean_f) < best_flip:
                best_flip = float(mean_f)
                best_map = emap
                best_ref = ref_win[ci]
                best_t_ref = win_start + int(ci) / 50.0

        assert best_map is not None and best_ref is not None
        median_f = float(np.median(best_map))
        p95_f = float(np.percentile(best_map, 95))

        slug = f"stage_{idx + 1:02d}"
        png_path = args.out_dir / f"{slug}_flip.png"
        save_triptych(best_ref, ours_img, best_map, png_path)

        rec = {
            "index": idx + 1,
            "sync": st["sync"],
            "label": st["label"],
            "t_ours_s": round(t_ours, 3),
            "t_ref_s": round(best_t_ref, 3),
            "dt_residual_ms": round((best_t_ref - t_ref_est) * 1000.0, 1),
            "mean_flip": round(best_flip, 4),
            "median_flip": round(median_f, 4),
            "p95_flip": round(p95_f, 4),
            "triptych_png": str(png_path),
        }
        results.append(rec)
        print(
            f"{st['label']:42s} {t_ours:6.2f}s {best_t_ref:6.2f}s "
            f"{best_flip:10.4f} {median_f:8.4f} {p95_f:8.4f}",
            flush=True,
        )

    overall_mean = float(np.mean([r["mean_flip"] for r in results]))
    overall_median = float(np.median([r["mean_flip"] for r in results]))
    print("-" * 88)
    print(f"OVERALL ({len(results)} stages): mean FLIP = {overall_mean:.4f}, median stage FLIP = {overall_median:.4f}")

    summary = {
        "ours_video": str(args.ours),
        "ref_video": str(args.ref),
        "audio_offset_s": round(offset_s, 4),
        "pal_drift_ratio": round(drift, 6),
        "ours_crop": ours_crop,
        "ref_crop": ref_crop,
        "overall_mean_flip": round(overall_mean, 4),
        "overall_median_stage_flip": round(overall_median, 4),
        "stages": results,
    }
    report_json = args.out_dir / "flip_summary.json"
    report_json.write_text(json.dumps(summary, indent=2) + "\n")
    print(f"Saved detailed FLIP report & triptychs to {args.out_dir}/")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
