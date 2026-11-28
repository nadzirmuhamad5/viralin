#!/usr/bin/env python3
"""Worker Piper TTS offline: teks -> suara (mp3). Log ke stderr.
Piper menghasilkan WAV; ffmpeg mengubah ke mp3 agar cocok dengan alur
edge-tts (speech.mp3). rate/pitch edge-tts tidak dipakai Piper."""
import argparse
import os
import shutil
import subprocess
import sys
import tempfile


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--text-file", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    with open(a.text_file, encoding="utf-8") as f:
        text = f.read().strip()
    if not text:
        raise SystemExit("teks kosong")
    print(f"[piper] {os.path.basename(a.model)} · {len(text)} karakter", file=sys.stderr)
    with tempfile.TemporaryDirectory() as td:
        wav = os.path.join(td, "out.wav")
        with open(a.text_file, encoding="utf-8") as stdin:
            p = subprocess.run([sys.executable, "-m", "piper", "--model", a.model,
                                "--output_file", wav],
                               stdin=stdin, capture_output=True, text=True)
        if p.returncode != 0 or not os.path.exists(wav):
            raise SystemExit("piper gagal: " + (p.stderr or "")[-300:])
        if a.out.endswith(".wav"):
            shutil.copyfile(wav, a.out)
        else:
            c = subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", wav,
                                "-c:a", "libmp3lame", "-q:a", "4", a.out],
                               capture_output=True, text=True)
            if c.returncode != 0:
                raise SystemExit("ffmpeg mp3 gagal: " + (c.stderr or "")[-300:])
    print("[piper] selesai", file=sys.stderr)


if __name__ == "__main__":
    main()
