// Cincin denyut (sonar) di tengah frame — gerak non-teks di atas footage,
// berulang tiap 3 detik supaya segmen tetap terasa hidup walau judul sudah
// hilang. Frame dibaca di komponen ini sendiri (bukan dari parent).
import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";

export const PulseRing: React.FC<{ accent: string }> = ({ accent }) => {
  const frame = useCurrentFrame();
  const p = (frame % 90) / 90; // 0..1, satu denyut per 3 detik
  const size = interpolate(p, [0, 1], [120, 460]);
  const opacity = interpolate(p, [0, 0.7, 1], [0.4, 0.15, 0]);
  return (
    <AbsoluteFill style={{ display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
      <div style={{ width: size, height: size, borderRadius: "50%", border: `3px solid ${accent}`, opacity }} />
    </AbsoluteFill>
  );
};
