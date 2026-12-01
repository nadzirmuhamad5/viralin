/** Komposisi Remotion "StickmanStory" — mode cerita gaya channel Jagat
 *  Bertanya, versi NARASI murni (tanpa dialog): 1 narator, satu stickman
 *  ("Dimas") memerankan tiap beat cerita lewat pose, satu scene per beat.
 *  Mode campur: tiap beat bisa berlatar animasi (navy), B-Roll video, atau
 *  gambar AI (Ken Burns, sudah jadi video) — dipanggil sekali per beat
 *  lalu dijahit (pola campur), jadi `beats` biasanya berisi 1 beat.
 *  Reuse gambar stickman + scaffolding scene dari StickmanHowTo (Stickman,
 *  WaterLine, Dots, warna, font). 9:16 540x960, 30fps, durasi dari
 *  props.frames. Caption karaoke tetap dari ffmpeg, komposisi ini murni
 *  visual. */
import React from "react";
import { AbsoluteFill, OffthreadVideo, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { Dots, Stickman, WaterLine, FONT, GRAY, NAVY, WHITE, type StickmanPose } from "./StickmanHowTo";

export type StoryBeat = {
  /** Judul scene (klausa pertama beat). */
  title: string;
  /** Penjelas satu baris di bawah judul. */
  sub: string;
  /** Pose stickman memerankan beat ini. */
  pose: StickmanPose;
};
export type StickmanStoryProps = {
  title: string;
  sub: string;
  beats: StoryBeat[];
  frames: number;
  /** Nama file video latar beat di public/ (B-Roll / gambar Ken Burns) — tanpa ini, latar animasi navy. */
  bg?: string;
  /** Frame mulai judul tampil — intro 0–3 dtk punya hook sendiri, judul beat 1 ditunda ke frame 90 biar logo tidak menutupi. */
  titleFrom?: number;
  /** Jumlah dot progress + dot aktif (render per-beat: total 4, aktif = indeks beat). */
  dotCount?: number;
  dotActive?: number;
  /** Tampilkan stickman + garis air. Beat B-Roll/gambar (2-3) false — footage tampil full-screen tanpa stickman menutupi hewan. */
  showStickman?: boolean;
};

const TINT = "#0D2038"; // variasi latar beat ganjil

const FALLBACK_BEAT: StoryBeat = { title: "CERITA", sub: "", pose: "tenang" };

export const StickmanStory: React.FC<StickmanStoryProps> = ({ title, sub, beats, bg, titleFrom, dotCount, dotActive, showStickman }) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const n = Math.max(beats.length, 1);
  const sceneLen = durationInFrames / n;
  const scene = Math.min(Math.floor(frame / sceneLen), n - 1);
  const sceneFrame = frame - scene * sceneLen;
  const fade = interpolate(sceneFrame, [0, 10], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const tf = titleFrom ?? 0;
  const titleFade = interpolate(frame, [tf, tf + 10], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const beat = beats[scene] ?? FALLBACK_BEAT;
  const waterY = beat.pose === "mengapung" ? 570 : 480;
  const zoom = interpolate(frame, [0, Math.max(durationInFrames - 1, 1)], [1, 1.08], { extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ backgroundColor: scene % 2 === 1 ? TINT : NAVY }}>
      {bg ? (
        <AbsoluteFill style={{ transform: `scale(${zoom})` }}>
          <OffthreadVideo src={staticFile(bg)} muted style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        </AbsoluteFill>
      ) : null}
      {bg ? <AbsoluteFill style={{ backgroundColor: "rgba(0,0,0,0.45)" }} /> : null}
      <div style={{ position: "absolute", inset: 0, opacity: fade }}>
        <div style={{ position: "absolute", left: 0, right: 0, top: 48, padding: "0 28px", display: "flex", flexDirection: "column", alignItems: "center", gap: 12, opacity: titleFade }}>
          <div style={{ fontFamily: FONT, fontWeight: 800, fontSize: 40, lineHeight: 1.15, color: WHITE, textAlign: "center" }}>{(scene === 0 ? title : beat.title).toUpperCase()}</div>
          {(scene === 0 ? sub : beat.sub) && <div style={{ fontFamily: FONT, fontWeight: 600, fontSize: 21, lineHeight: 1.3, color: GRAY, textAlign: "center" }}>{scene === 0 ? sub : beat.sub}</div>}
          <Dots count={dotCount ?? n} active={dotActive ?? scene} />
        </div>
        {showStickman !== false ? (
          <>
            {beat.pose === "mengapung" ? (
              <Stickman pose="mengapung" top={470} width={260} height={200} />
            ) : (
              <Stickman pose={beat.pose} top={380} width={200} height={260} />
            )}
            <WaterLine top={waterY} cycleSec={14} opacity={0.9} />
            <WaterLine top={waterY + 10} cycleSec={22} opacity={0.45} />
          </>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};
