#!/usr/bin/env python3
"""Worker crop MoviePy klip-ai: video + trajektori face-track -> video 9:16 smooth.
Crop x dievaluasi PER FRAME via interpolasi kubik (CubicSpline) dari titik-titik
trajektori (0.1 dtk), jadi gerakannya kontinu — bukan lompat tiap 0.1 dtk kayak
ffmpeg sendcmd. Audio dipertahankan, output 540x960.
Argumen: <video> --traj <traj.json> --out <video.mp4>
Traj JSON: {"w": int, "h": int, "crop_w": int, "fps": float,
            "points": [[t, x], ...]} (dari worker/face_track.py --traj).
Kalau moviepy/scipy tidak ada -> exit non-zero (pemanggil fallback ke ffmpeg)."""
import argparse
import json
import sys

import numpy as np


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("--traj", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()

    try:
        from scipy.interpolate import CubicSpline
        from moviepy import VideoFileClip
    except ImportError as e:
        print(f"[moviepy-crop] dependensi tidak tersedia: {e}", file=sys.stderr)
        raise SystemExit(2)

    with open(a.traj, encoding="utf-8") as f:
        traj = json.load(f)
    points = np.array(traj["points"], dtype=float)
    if len(points) < 2:
        print("[moviepy-crop] trajektori terlalu pendek", file=sys.stderr)
        raise SystemExit(3)
    crop_w = int(traj["crop_w"])
    max_x = max(0, int(traj["w"]) - crop_w)
    cs = CubicSpline(points[:, 0], points[:, 1])

    clip = VideoFileClip(a.video)
    fps = clip.fps or traj.get("fps") or 30
    dur = clip.duration or points[-1, 0]

    def make_crop(get_frame, t):
        frame = get_frame(t)
        x = int(np.clip(cs(min(t, dur)), 0, max_x)) & ~1
        return frame[:, x:x + crop_w]

    out = clip.transform(make_crop).resized((540, 960))
    out.write_videofile(
        a.out, codec="libx264", audio_codec="aac",
        preset="veryfast", logger=None,
    )
    print(json.dumps({"ok": True, "dur": round(dur, 2)}))


if __name__ == "__main__":
    main()
