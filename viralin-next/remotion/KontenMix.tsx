/** Komposisi Remotion "KontenMix" — segmen Remotion buat mode campur konten-tempel.
 *  Satu segmen = satu kalimat/ide: latar gradient animasi + teks kinetik besar
 *  di tengah. Narasi + caption karaoke tetap dari ffmpeg (bukan dari sini),
 *  jadi komposisi ini murni visual. 9:16 540x960, 30fps, durasi dari props.frames. */
import React from "react";
import { AbsoluteFill } from "remotion";
import { BackgroundMeshGradient } from "./scenes/BackgroundMeshGradient";
import { TextKinetic } from "./scenes/TextKinetic";
import { Grade, Grain, Vignette } from "./layers";

export type KontenMixProps = {
  /** Teks segmen (sudah dipotong pendek, uppercase di sini). */
  text: string;
  /** Durasi segmen dalam frame (30fps). */
  frames: number;
};

export const KontenMix: React.FC<KontenMixProps> = ({ text }) => {
  const clean = (text || "").replace(/\s+/g, " ").trim().toUpperCase();
  return (
    <AbsoluteFill style={{ backgroundColor: "#0a0a0a" }}>
      <BackgroundMeshGradient accent="#ec4899" bg="#0a0a0a" bg2="#1a0a12" />
      <AbsoluteFill
        style={{
          display: "flex", alignItems: "center", justifyContent: "center",
          padding: "0 36px",
        }}
      >
        <div style={{ fontFamily: '"Montserrat XB", "Montserrat ExtraBold", sans-serif', fontWeight: 800 }}>
          <TextKinetic text={clean} accent="#ec4899" size={52} underlineWidth={200} />
        </div>
      </AbsoluteFill>
      <Grade accent="#ec4899" />
      <Grain />
      <Vignette />
    </AbsoluteFill>
  );
};
