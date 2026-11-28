#!/usr/bin/env python3
"""Worker face-track klip-ai: video -> file sendcmd ffmpeg (crop x mengikuti wajah).
Port dari ClipFlow effects/crop.py auto_track_face_crop: Kalman filter 1D +
dead-zone + lerp (tanpa speaker/pipe-frame — crop tetap dikerjakan ffmpeg
via sendcmd). Detektor YuNet (cv2.FaceDetectorYN, bawaan OpenCV 5) + model
ONNX di samping script ini. Kalau cv2 / model / video tidak ada -> exit
non-zero (pemanggil fallback ke center crop, pipeline tetap jalan).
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
    ap.add_argument("--interval", type=float, default=0.1, help="detik antar sampel")
    a = ap.parse_args()

    try:
        import cv2
        import numpy as np
    except ImportError as e:
        print(f"[facetrack] opencv/numpy tidak tersedia: {e}", file=sys.stderr)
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
    # Tripod effect (ClipFlow): kamera diam sampai wajah bergeser >22% lebar
    # crop — dead-zone kecil (5% dulu) bikin kamera kejar noise deteksi.
    dead = max(4, int(crop_w * 0.22))
    # Kalman 1D untuk x wajah (ClipFlow): state (x, dx), ukur x; R=1.0 =
    # smoothing berat, Q=1e-4. Tanpa ini, lerp mengejar target yang berisik.
    kalman = cv2.KalmanFilter(2, 1, 0)
    kalman.transitionMatrix = np.array([[1., 1.], [0., 1.]], np.float32)
    kalman.measurementMatrix = np.array([[1., 0.]], np.float32)
    kalman.processNoiseCov = np.array([[1e-4, 0.], [0., 1e-4]], np.float32)
    kalman.measurementNoiseCov = np.array([[1.0]], np.float32)
    kalman.errorCovPost = np.array([[1., 0.], [0., 1.]], np.float32)
    kalman.statePre = np.array([[float(center_x)], [0.]], np.float32)
    kalman.statePost = np.array([[float(center_x)], [0.]], np.float32)
    cur = float(center_x)
    lines: list[str] = []
    faces = 0
    samples = 0
    t = 0.0
    while t <= dur:
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
        ok, frame = cap.read()
        if not ok:
            break
        samples += 1
        # deteksi di 480p (cepat); koordinat dikembalikan ke ukuran asli
        scale = 480 / h if h > 480 else 1.0
        small = cv2.resize(frame, (int(w * scale), int(h * scale))) if scale < 1 else frame
        detector.setInputSize((small.shape[1], small.shape[0]))
        _, res = detector.detect(small)  # OpenCV 5: (retval, faces)
        kalman.predict()
        if res is not None and len(res):
            # wajah terbesar = pembicara utama
            best = max(res, key=lambda r: r[2] * r[3])
            cx = (best[0] + best[2] / 2) / scale
            kalman.correct(np.array([[np.float32(cx)]]))
            faces += 1
        # estimasi halus (bukan hasil deteksi mentah yang berisik)
        predicted_x = float(kalman.predict()[0][0])
        target = even(int(min(max(predicted_x - crop_w / 2, 0), max_x)))
        if abs(target - cur) > dead:
            # lerp 0.15 per sampel 0.1 dtk ≈ lerp 0.05/frame ClipFlow (30fps)
            cur += (target - cur) * 0.15
        lines.append(f"{t:.2f} crop x {even(int(round(cur)))};")
        t += a.interval
    cap.release()

    with open(a.out, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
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
