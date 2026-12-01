/** Komposisi Remotion "OceanVector" — scene vector flat gaya referensi
 *  Prambanan (topik laut): background krem, matahari merah naik, ombak
 *  3 lapis parallax, burung, ekor paus, judul serif. Segmen 1 mode campur
 *  konten-tempel — narasi + caption karaoke tetap dari ffmpeg, komposisi
 *  ini murni visual. 9:16 540x960, 30fps, durasi dari props.frames.
 *  Kalau intro Issei aktif, hook tampil 0–3 dtk di scene (tanpa ASS hook
 *  dobel di atasnya); judul segmen ditunda ke frame 90 seperti KontenMix. */
import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";

const CREAM = "#F2EBDD";
const RED = "#C8402A";
const INK = "#26221C";
// pola gelombang berulang tiap 90px (demo HTML) — lebar 630 supaya geser
// -90px tidak membuka celah di kanan.
const WAVE_PATH = "M0 60 Q45 35 90 60 T180 60 T270 60 T360 60 T450 60 T540 60 T630 60 V120 H0 Z";

export type OceanVectorProps = {
  /** Judul segmen (sudah dipotong pendek). */
  text: string;
  /** Baris hook intro Issei (kosong kalau intro tidak aktif). */
  hook: string[];
  /** Durasi segmen dalam frame (30fps). */
  frames: number;
  /** Frame mulai judul tampil (intro 0–3 dtk punya hook sendiri). */
  titleFrom?: number;
  /** Frame judul berhenti tampil. */
  titleUntil?: number;
};

const Sun: React.FC = () => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  // naik 0–3 dtk, diam, fade-out di akhir segmen (transisi halus ke B-Roll)
  const rise = interpolate(frame, [0, 90], [79, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const opacity = interpolate(frame, [0, 21], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
    * interpolate(frame, [Math.max(durationInFrames * 0.93, 22), durationInFrames], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <div style={{
      position: "absolute", left: "50%", top: 302, width: 133, height: 133,
      marginLeft: -67, borderRadius: "50%", background: RED,
      boxShadow: "0 0 95px 29px rgba(200,64,42,.35)", opacity, transform: `translateY(${rise}px)`,
    }} />
  );
};

const Bird: React.FC<{ top: number; width: number; speed: number; phase: number }> = ({ top, width, speed, phase }) => {
  const frame = useCurrentFrame();
  // terbang kiri → kanan, bungkus saat keluar kanan (di luar layar, tidak kelihatan)
  const x = ((phase + frame * speed) % 668) - 64;
  const y = top + Math.sin(frame / 15 + phase) * 4;
  return (
    <svg width={width} height={width / 3} viewBox="0 0 24 8" style={{ position: "absolute", left: x, top: y }}>
      <path d="M1 6 Q6 1 12 6 Q18 1 23 6" fill="none" stroke={INK} strokeWidth={1.6} strokeLinecap="round" />
    </svg>
  );
};

const WaveLayer: React.FC<{ top: number; height: number; fill: string; cycleSec: number }> = ({ top, height, fill, cycleSec }) => {
  const frame = useCurrentFrame();
  // drift linear, satu siklus = geser 90px (satu pola gelombang)
  const offset = (frame * (90 / (cycleSec * 30))) % 90;
  return (
    <div style={{ position: "absolute", left: 0, top, width: 630, height, overflow: "hidden" }}>
      <svg width={630} height={height} viewBox="0 0 630 120" preserveAspectRatio="none" style={{ display: "block", transform: `translateX(${-offset}px)` }}>
        <path d={WAVE_PATH} fill={fill} />
      </svg>
    </div>
  );
};

const Whale: React.FC = () => {
  const frame = useCurrentFrame();
  const { durationInFrames: f } = useVideoConfig();
  // muncul di paruh kedua segmen (fraksi sama seperti demo 14 dtk),
  // pangkal ekor ketutup ombak depan
  const y = interpolate(frame, [f * 0.5, f * 0.57, f * 0.64, f * 0.79, f * 0.86], [95, 16, 0, 0, 95], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const opacity = interpolate(frame, [f * 0.5, f * 0.57, f * 0.79, f * 0.86], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <svg width={175} height={117} viewBox="0 0 120 80" style={{ position: "absolute", left: "50%", top: 675, marginLeft: -87, opacity, transform: `translateY(${y}px)` }}>
      {/* fluke lebar-pipih (108x32): dua lobe + lekuk tengah dalam, bukan hati */}
      <path d="M60 26 C55 12 38 6 24 10 C12 13 6 20 10 28 C16 36 34 38 48 36 C54 35 58 36 60 38 C62 36 66 35 72 36 C86 38 104 36 110 28 C114 20 108 13 96 10 C82 6 65 12 60 26 Z" fill={INK} />
      <path d="M54 38 L66 38 L63 64 L57 64 Z" fill={INK} />
    </svg>
  );
};

export const OceanVector: React.FC<OceanVectorProps> = ({ text, hook, titleFrom, titleUntil }) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const clean = (text || "").replace(/\s+/g, " ").trim().toUpperCase();
  const tf = titleFrom ?? 0;
  const tu = titleUntil ?? durationInFrames;
  const titleOpacity = interpolate(frame, [tf, tf + 15], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
    * interpolate(frame, [Math.max(tu - 15, tf), tu], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const hookOpacity = interpolate(frame, [0, 10], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
    * interpolate(frame, [75, 90], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const serif: React.CSSProperties = { fontFamily: "Georgia, 'Times New Roman', serif", fontWeight: 700, color: INK, textAlign: "center" };
  return (
    <AbsoluteFill style={{ backgroundColor: CREAM }}>
      <Sun />
      <Bird top={191} width={41} speed={1.5} phase={0} />
      <Bird top={254} width={32} speed={1.1} phase={220} />
      <Bird top={152} width={29} speed={1.9} phase={450} />
      <WaveLayer top={604} height={143} fill="#8FAFA8" cycleSec={22} />
      <WaveLayer top={683} height={159} fill="#4E8391" cycleSec={15} />
      <Whale />
      <WaveLayer top={763} height={270} fill="#224E5E" cycleSec={10} />
      {hook.length > 0 && frame < 90 && (
        <div style={{ position: "absolute", left: 0, right: 0, top: 450, padding: "0 30px", opacity: hookOpacity }}>
          {hook.map((l, i) => (
            <div key={i} style={{ ...serif, fontSize: 48, lineHeight: 1.15, letterSpacing: "0.06em" }}>{l}</div>
          ))}
        </div>
      )}
      {frame >= tf && frame < tu && (
        <div style={{ position: "absolute", left: 0, right: 0, top: 450, padding: "0 30px", opacity: titleOpacity }}>
          <div style={{ ...serif, fontSize: 40, lineHeight: 1.2, letterSpacing: "0.08em" }}>{clean}</div>
        </div>
      )}
    </AbsoluteFill>
  );
};
