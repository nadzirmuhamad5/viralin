#!/usr/bin/env python3
"""Worker edge-tts: teks → suara neural (mp3). Log ke stderr.
Teks panjang dipecah per kalimat (maks ~600 karakter per chunk) karena
layanan edge-tts menolak satu request yang terlalu panjang (NoAudioReceived).
Chunk digabung lagi dengan ffmpeg (concat demuxer — semua chunk dari encoder
yang sama, jadi aman, beda dengan klip YouTube beda timebase)."""
import argparse
import asyncio
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

import edge_tts

MAX_CHUNK = 600


def split_chunks(text: str, max_len: int = MAX_CHUNK) -> list[str]:
    # pecah per kalimat, pertahankan tanda baca akhir kalimat
    parts = re.split(r"(?<=[.!?])\s+", text.strip())
    chunks: list[str] = []
    cur = ""
    for p in parts:
        p = p.strip()
        if not p:
            continue
        if cur and len(cur) + 1 + len(p) > max_len:
            chunks.append(cur)
            cur = p
        else:
            cur = f"{cur} {p}".strip() if cur else p
    if cur:
        chunks.append(cur)
    # kalimat tunggal yang lebih panjang dari batas → potong paksa per kata
    out: list[str] = []
    for c in chunks:
        while len(c) > max_len:
            cut = c.rfind(" ", 0, max_len)
            cut = cut if cut > 0 else max_len
            out.append(c[:cut].strip())
            c = c[cut:].strip()
        if c:
            out.append(c)
    return out


async def synth_chunk(voice: str, chunk: str, out: str, rate: str, pitch: str) -> None:
    last: Exception | None = None
    for attempt in (1, 2):
        try:
            cm = edge_tts.Communicate(chunk, voice, rate=rate, pitch=pitch)
            await cm.save(out)
            return
        except Exception as e:  # noqa: BLE001 — retry sekali, lalu lempar
            last = e
            time.sleep(2)
    raise last  # type: ignore[misc]


async def synth(voice: str, text_file: str, out: str, rate: str, pitch: str) -> None:
    with open(text_file, encoding="utf-8") as f:
        text = f.read().strip()
    if not text:
        raise SystemExit("teks kosong")
    chunks = split_chunks(text)
    print(f"[tts] {voice} · {len(text)} karakter · {len(chunks)} chunk · rate {rate} · pitch {pitch}", file=sys.stderr)
    with tempfile.TemporaryDirectory() as tmp:
        parts = []
        for i, ch in enumerate(chunks):
            part = os.path.join(tmp, f"part-{i:03d}.mp3")
            await synth_chunk(voice, ch, part, rate, pitch)
            parts.append(part)
        if len(parts) == 1:
            # shutil.move, bukan os.replace: /tmp dan data/ beda device
            # (job 4619db19: os.replace gagal Errno 18 cross-device link)
            shutil.move(parts[0], out)
        else:
            lst = os.path.join(tmp, "parts.txt")
            with open(lst, "w", encoding="utf-8") as f:
                for p in parts:
                    f.write(f"file '{p}'\n")
            r = subprocess.run(
                ["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0",
                 "-i", lst, "-c", "copy", out],
                capture_output=True, text=True)
            if r.returncode != 0:
                raise SystemExit(f"ffmpeg gabung tts gagal: {r.stderr.strip()[-300:]}")
    print("[tts] selesai", file=sys.stderr)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--voice", default="id-ID-ArdiNeural")
    ap.add_argument("--text-file", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--rate", default="+0%")
    ap.add_argument("--pitch", default="+0Hz")
    a = ap.parse_args()
    asyncio.run(synth(a.voice, a.text_file, a.out, a.rate, a.pitch))


if __name__ == "__main__":
    main()
