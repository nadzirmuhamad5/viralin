#!/usr/bin/env python3
"""Worker face-track klip-ai: video -> file sendcmd ffmpeg (crop x mengikuti wajah).
Deteksi YuNet sekali di awal, lalu TrackerMIL OpenCV mengikuti kotak wajah
tiap sampel (tanpa Kalman — Kalman velocity bikin crop ngesot terus).
Kalau tracker kehilangan wajah -> deteksi ulang YuNet dan init ulang.
Dead-zone + lerp ala ClipFlow (tripod: kamera diam sampai wajah bergeser
jauh). Kalau cv2 / model / video tidak ada -> exit non-zero (pemanggil
fallback ke center crop, pipeline tetap jalan).
Output: file sendcmd ("<t> crop x <n>" per baris) + JSON ringkas ke stdout
{"samples": N, "faces": M, "x0": int|None}; log ke stderr."""
import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL = os.path.join(HERE, "face_detection_yunet_2023mar.onnx")


def even(n: int) -> int:
    return n & ~1


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("--out", required=True, help="file sendcmd ffmpeg")
    ap.add_argument("--traj", help="file trajektori JSON buat MoviePy (opsional)")
    ap.add_argument("--interval", type=float, default=0.2, help="detik antar sampel")
    a = ap.parse_args()

    try:
        import cv2
    except ImportError as e:
        print(f"[facetrack] opencv tidak tersedia: {e}", file=sys.stderr)
        raise SystemExit(2)
    if not os.path.exists(MODEL):
        print("[facetrack] model YuNet tidak ditemukan", file=sys.stderr)
        raise SystemExit(2)

    cap = cv2.VideoCapture(a.video)
    if not cap.isOpened():
        print("[facetrack] video tidak bisa dibuka", file=sys.stderr)
        raise SystemExit(3)
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    dur = cap.get(cv2.CAP_PROP_FRAME_COUNT) / fps if fps else 0
    if w == 0 or h == 0 or dur <= 0:
        print("[facetrack] properti video tidak valid", file=sys.stderr)
        raise SystemExit(3)

    detector = cv2.FaceDetectorYN_create(
        MODEL, "", (320, 320), 0.6, 0.3, 5,
        cv2.dnn.DNN_BACKEND_DEFAULT, cv2.dnn.DNN_TARGET_CPU,
    )
    crop_w = int(min(w, h * 9 / 16) // 2 * 2)
    max_x = max(0, w - crop_w)
    center_x = even(max_x // 2)
    # Tripod effect (ClipFlow): kamera diam sampai wajah bergeser >22% lebar crop.
    dead = max(4, int(crop_w * 0.22))

    def detect_box(frame):
        """Kotak wajah terbesar (x, y, w, h) skala penuh, atau None."""
        scale = 480 / h if h > 480 else 1.0
        small = cv2.resize(frame, (int(w * scale), int(h * scale))) if scale < 1 else frame
        detector.setInputSize((small.shape[1], small.shape[0]))
        _, res = detector.detect(small)  # OpenCV 5: (retval, faces)
        if res is None or not len(res):
            return None
        best = max(res, key=lambda r: r[2] * r[3])
        return (int(best[0] / scale), int(best[1] / scale),
                int(best[2] / scale), int(best[3] / scale))

    def box_cx(box):
        return box[0] + box[2] / 2

    # deteksi awal -> init tracker
    cap.set(cv2.CAP_PROP_POS_MSEC, 0)
    ok, frame = cap.read()
    if not ok:
        print("[facetrack] frame pertama tidak bisa dibaca", file=sys.stderr)
        raise SystemExit(3)
    box0 = detect_box(frame)
    if box0 is None:
        print("[facetrack] tidak ada wajah di frame awal", file=sys.stderr)
        raise SystemExit(4)
    # Tracker jalan di frame downscale 480px (konsisten dgn update loop).
    track_w = 480
    tscale = track_w / w if w > track_w else 1.0
    th = max(2, int(h * tscale))
    first_small = cv2.resize(frame, (track_w, th)) if tscale < 1 else frame
    box0s = (int(box0[0] * tscale), int(box0[1] * tscale),
             int(box0[2] * tscale), int(box0[3] * tscale)) if tscale < 1 else box0
    tracker = cv2.TrackerMIL_create()
    tracker.init(first_small, box0s)

    cur = float(center_x)
    lines: list[str] = []
    faces = 0
    samples = 0
    points = []
    # CEPAT: baca sequential (tanpa seek — seek per sampel decode ulang dari
    # keyframe, itu biang lambatnya) + tracking di frame downscale 480px.
    # Koordinat dikali balik ke resolusi asli. Sampel tiap a.interval.
    # frame pertama sudah dibaca di atas -> frame_idx mulai dari 1.
    frame_idx = 1
    next_t = 0.0
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        t = frame_idx / fps if fps else 0.0
        frame_idx += 1
        if t < next_t - 1e-9:
            continue
        next_t += a.interval
        samples += 1
        small = cv2.resize(frame, (track_w, th)) if tscale < 1 else frame
        ok2, box = tracker.update(small)
        if not ok2:
            # tracker kehilangan wajah -> deteksi ulang, init ulang
            box = detect_box(frame)
            if box is not None:
                tracker = cv2.TrackerMIL_create()
                tracker.init(small, (int(box[0] * tscale), int(box[1] * tscale),
                                     int(box[2] * tscale), int(box[3] * tscale)))
                ok2 = True
        if ok2 and box is not None:
            faces += 1
            # box dari tracker ada di koordinat downscale -> kali balik
            bcx = (box[0] + box[2] / 2) / tscale if tscale < 1 else box_cx(box)
            target = even(int(min(max(bcx - crop_w / 2, 0), max_x)))
            if abs(target - cur) > dead:
                cur += (target - cur) * 0.15
        lines.append(f"{t:.2f} crop x {even(int(round(cur)))};")
        points.append([round(t, 2), even(int(round(cur)))])
    cap.release()

    with open(a.out, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    if a.traj:
        with open(a.traj, "w", encoding="utf-8") as f:
            json.dump({"w": w, "h": h, "crop_w": crop_w, "fps": fps,
                       "points": points}, f)
    x0 = None
    if lines:
        try:
            x0 = int(lines[0].rsplit(" ", 1)[-1].rstrip(";"))
        except ValueError:
            pass
    print(json.dumps({"samples": samples, "faces": faces, "x0": x0}))
    print(f"[facetrack] {faces}/{samples} sampel ada wajah -> {a.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
