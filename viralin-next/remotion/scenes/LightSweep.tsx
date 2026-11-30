// Sapuan cahaya diagonal sekali per segmen — gerak non-teks di atas footage.
// Mulai bareng judul tampil (from = titleFrom), selesai dalam 2 detik.
import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";

export const LightSweep: React.FC<{ from?: number }> = ({ from = 0 }) => {
  const frame = useCurrentFrame();
  const f = Math.max(from, 0);
  if (frame < f || frame > f + 60) return null;
  const x = interpolate(frame, [f, f + 60], [-400, 900], {
    extrapolateLeft: "clamp", extrapolateRight: "clamp",
  });
  const opacity = interpolate(frame, [f, f + 15, f + 45, f + 60], [0, 0.14, 0.14, 0], {
    extrapolateLeft: "clamp", extrapolateRight: "clamp",
  });
  return (
    <AbsoluteFill style={{ pointerEvents: "none", overflow: "hidden" }}>
      <div style={{
        position: "absolute", top: -200, left: x, width: 140, height: 1400,
        transform: "rotate(20deg)",
        background: "linear-gradient(90deg, transparent, rgba(255,255,255,0.9), transparent)",
        opacity,
      }} />
    </AbsoluteFill>
  );
};
