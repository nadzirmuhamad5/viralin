/** Komposisi Remotion "KontenMix" — lapisan animasi di atas footage buat mode
 *  campur konten-tempel. Footage (B-Roll / gambar Ken Burns) jadi latar utama,
 *  Remotion menambah gerakan di atasnya: zoom pelan di footage + gelembung
 *  naik + cincin denyut + sapuan cahaya + bar aksen + teks kinetik. Tanpa
 *  prop bg, jatuh ke gradient lama (komposisi tetap bisa dipakai sendiri).
 *  9:16 540x960, 30fps, durasi dari props.frames. Narasi + caption karaoke
 *  tetap dari ffmpeg, jadi komposisi ini murni visual. */
import React from "react";
import { AbsoluteFill, OffthreadVideo, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { BackgroundMeshGradient } from "./scenes/BackgroundMeshGradient";
import { ParticleBubbles } from "./scenes/ParticleBubbles";
import { PulseRing } from "./scenes/PulseRing";
import { LightSweep } from "./scenes/LightSweep";
import { TextKinetic } from "./scenes/TextKinetic";
import { Grade, Grain, Vignette } from "./layers";

export type KontenMixProps = {
  /** Teks segmen (sudah dipotong pendek, uppercase di sini). */
  text: string;
  /** Durasi segmen dalam frame (30fps). */
  frames: number;
  /** Nama file video latar segmen di public/ (dipakai via staticFile —
   *  OffthreadVideo tidak bisa membaca path absolut langsung: Remotion
   *  mencarinya relatif ke bundle dan 404). */
  bg?: string;
  /** Frame mulai judul tampil — intro Issei/kata 0–3 dtk punya hook
   *  sendiri, judul segmen 1 ditunda sampai frame 90 biar tidak tabrakan. */
  titleFrom?: number;
  /** Frame judul berhenti tampil — judul cuma 3-4 detik awal segmen,
   *  sisanya footage bersih (gelembung + zoom saja). */
  titleUntil?: number;
};

export const KontenMix: React.FC<KontenMixProps> = ({ text, bg, titleFrom, titleUntil }) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const clean = (text || "").replace(/\s+/g, " ").trim().toUpperCase();
  const tf = titleFrom ?? 0;
  const tu = titleUntil ?? durationInFrames;
  // judul + bar: muncul di tf, hilang pelan 0,5 dtk sebelum tu
  const titleOpacity = interpolate(frame, [Math.max(tu - 15, tf), tu], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  // zoom pelan di footage selama segmen (gerak di foto/video, bukan cuma teks)
  const zoom = interpolate(frame, [0, Math.max(durationInFrames - 1, 1)], [1, 1.08], {
    extrapolateRight: "clamp",
  });
  // bar aksen atas: geser masuk di awal judul tampil
  const barW = interpolate(frame, [tf, tf + 30], [0, 540], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return (
    <AbsoluteFill style={{ backgroundColor: "#0a0a0a" }}>
      {bg ? (
        <AbsoluteFill style={{ transform: `scale(${zoom})` }}>
          <OffthreadVideo src={staticFile(bg)} muted style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        </AbsoluteFill>
      ) : (
        <BackgroundMeshGradient accent="#ec4899" bg="#0a0a0a" bg2="#1a0a12" />
      )}
      <ParticleBubbles accent="#ec4899" />
      <PulseRing accent="#ec4899" />
      <LightSweep from={tf} />
      <div style={{
        position: "absolute", top: 0, left: 0, height: 6, width: barW,
        background: "linear-gradient(90deg,#ec4899,#a855f7)",
        opacity: titleOpacity,
      }} />
      {frame >= tf && frame < tu && (
      <AbsoluteFill
        style={{
          display: "flex", alignItems: "center", justifyContent: "center",
          padding: "0 36px", opacity: titleOpacity,
        }}
      >
        <div style={{ fontFamily: '"Montserrat XB", "Montserrat ExtraBold", sans-serif', fontWeight: 800 }}>
          <TextKinetic text={clean} accent="#ec4899" size={52} underlineWidth={200} />
        </div>
      </AbsoluteFill>
      )}
      <Grade accent="#ec4899" />
      <Grain />
      <Vignette />
    </AbsoluteFill>
  );
};
