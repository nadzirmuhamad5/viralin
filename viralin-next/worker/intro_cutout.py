#!/usr/bin/env python3
"""Worker intro cutout: potong orang dari frame (rembg u2net) + outline putih.
Dipakai intro Issei per-klip: orangnya dari frame klip itu sendiri.
Log ke stderr. Keluar 0 + tulis PNG kalau ada orang yang cukup besar,
keluar 2 kalau tidak ada orang (pemanggil fallback ke intro teks saja).
"""
import argparse
import sys

import numpy as np
from PIL import Image


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--in", dest="inp", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--outline", type=int, default=6, help="tebal outline putih (px)")
    ap.add_argument("--tight", action="store_true", help="potong canvas ke bbox subjek (buat overlay yang diposisikan dari bawah)")
    ap.add_argument("--min-frac", type=float, default=0.05, help="fraksi frame minimal untuk orang")
    a = ap.parse_args()

    from rembg import new_session, remove
    from scipy import ndimage

    img = Image.open(a.inp).convert("RGB")
    w, h = img.size
    print(f"[cutout] {a.inp} {w}x{h}", file=sys.stderr)

    session = new_session("u2net_human_seg")
    cut = remove(img, session=session)
    if cut.mode != "RGBA":
        cut = cut.convert("RGBA")
    alpha = np.array(cut.split()[3])
    mask = alpha > 20
    if not mask.any():
        print("[cutout] tidak ada orang", file=sys.stderr)
        raise SystemExit(2)
    # bersihkan ke komponen terhubung TERBESAR saja (buang spek kecil)
    lab, n = ndimage.label(mask)
    if n > 1:
        counts = np.bincount(lab.ravel())
        counts[0] = 0
        mask = lab == int(np.argmax(counts))
    mask = ndimage.binary_opening(mask, structure=np.ones((3, 3)))
    frac = float(mask.mean())
    print(f"[cutout] orang {frac * 100:.1f}% frame", file=sys.stderr)
    if frac < a.min_frac:
        print("[cutout] orang terlalu kecil", file=sys.stderr)
        raise SystemExit(2)
    # outline putih: dilasi mask, isi putih, lalu cutout di atasnya
    dil = ndimage.binary_dilation(mask, structure=np.ones((2 * a.outline + 1, 2 * a.outline + 1)))
    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    white = Image.new("RGBA", (w, h), (255, 255, 255, 255))
    out.paste(white, (0, 0), Image.fromarray((dil * 255).astype(np.uint8)))
    out.paste(cut, (0, 0), cut)
    if a.tight:
        # potong ke bbox outline — tanpa ini overlay H-h menempelkan canvas
        # penuh (subjek di atas, transparan di bawah), bukan subjeknya.
        ys, xs = np.where(dil)
        out = out.crop((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))
    out.save(a.out)
    print(f"[cutout] selesai -> {a.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
