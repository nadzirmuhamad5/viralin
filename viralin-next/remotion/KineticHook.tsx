/** Komposisi Remotion "KineticHook" — intro konten-tempel mode campur,
 *  pengganti OceanVector yang statis (background krem + matahari merah +
 *  ombak, sama tiap video). Latar = gambar AI subjek video (mix-2.png,
 *  sudah digenerate per video) + overlay gelap, hook muncul PER KATA
 *  mengikuti timing TTS (punch-in spring), baris terakhir kuning.
 *  Setelah 3 detik, judul segmen tampil seperti OceanVector.
 *  9:16 540x960, 30fps, durasi dari props.frames. Narasi + caption
 *  karaoke tetap dari ffmpeg, komposisi ini murni visual. */
import React from "react";
import { AbsoluteFill, Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { TextKinetic } from "./scenes/TextKinetic";
import { Vignette } from "./layers";
import { MOTION_THEME } from "./theme";

const { colors, fonts, spring: SPRING } = MOTION_THEME;
const YELLOW = "#FFD400";

export type HookWord = { word: string; start: number; end: number };

export type KineticHookProps = {
  /** Kata hook + timing TTS (detik, relatif awal segmen). */
  hookWords: HookWord[];
  /** Nama file gambar AI latar di public/ (via staticFile). */
  bg?: string;
  /** Judul segmen (sudah dipotong pendek). */
  text: string;
  /** Durasi segmen dalam frame (30fps). */
  frames: number;
  /** Frame mulai judul tampil (default 90 = setelah hook 3 dtk). */
  titleFrom?: number;
  /** Frame judul berhenti tampil. */
  titleUntil?: number;
};

/** Bagi kata hook jadi baris (max 13 karakter/baris, max 4 baris) —
 *  ukuran huruf 52px di lebar 540px muat ~13 karakter kapital tebal. */
function toLines(words: HookWord[], maxChars = 13, maxLines = 4): HookWord[][] {
  const lines: HookWord[][] = [];
  let cur: HookWord[] = [];
  let len = 0;
  for (const w of words) {
    const add = (cur.length ? 1 : 0) + w.word.length;
    if (cur.length && len + add > maxChars) {
      lines.push(cur);
      if (lines.length >= maxLines) break;
      cur = [w];
      len = w.word.length;
    } else {
      cur.push(w);
      len += add;
    }
  }
  if (cur.length && lines.length < maxLines) lines.push(cur);
  return lines;
}

export const KineticHook: React.FC<KineticHookProps> = ({ hookWords, bg, text, titleFrom, titleUntil }) => {
  const frame = useCurrentFrame();
  const { durationInFrames, fps } = useVideoConfig();
  const tf = titleFrom ?? 90;
  const tu = titleUntil ?? durationInFrames;
  const lines = toLines(hookWords);
  // hook: muncul 0–3 dtk (frame < 90), fade-out 75–90
  const hookOpacity = interpolate(frame, [0, 8], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
    * interpolate(frame, [75, 90], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  // judul segmen: muncul di tf, hilang pelan 0,5 dtk sebelum tu
  const titleOpacity = interpolate(frame, [Math.max(tu - 15, tf), tu], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  // zoom pelan di latar selama segmen (gerak di foto, bukan cuma teks)
  const zoom = interpolate(frame, [0, Math.max(durationInFrames - 1, 1)], [1, 1.06], {
    extrapolateRight: "clamp",
  });
  const clean = (text || "").replace(/\s+/g, " ").trim().toUpperCase();
  return (
    <AbsoluteFill style={{ backgroundColor: "#05080c" }}>
      {bg && (
        <AbsoluteFill style={{ transform: `scale(${zoom})` }}>
          <Img src={staticFile(bg)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        </AbsoluteFill>
      )}
      {/* overlay gelap supaya teks hook terbaca di atas gambar apa pun */}
      <AbsoluteFill style={{ background: "linear-gradient(180deg, rgba(5,8,12,0.72) 0%, rgba(5,8,12,0.55) 45%, rgba(5,8,12,0.78) 100%)" }} />
      {lines.length > 0 && frame < 90 && (
        <AbsoluteFill style={{ display: "flex", alignItems: "center", justifyContent: "center", padding: "0 30px", opacity: hookOpacity }}>
          <div style={{ fontFamily: fonts.display, fontWeight: 800, fontSize: 52, lineHeight: 1.18, letterSpacing: -0.5, textAlign: "center", textShadow: "0 4px 24px rgba(0,0,0,.55)" }}>
            {lines.map((line, li) => (
              <div key={li} style={{ whiteSpace: "nowrap" }}>
                {line.map((w, wi) => {
                  const startFrame = Math.round(w.start * fps);
                  const p = spring({ frame: frame - startFrame, fps, config: SPRING.snappy });
                  const lastLine = li === lines.length - 1;
                  return (
                    <span key={wi} style={{
                      display: "inline-block",
                      color: lastLine ? YELLOW : colors.white,
                      transform: `translateY(${interpolate(p, [0, 1], [26, 0])}px) scale(${interpolate(p, [0, 1], [1.35, 1])})`,
                      opacity: p,
                      marginRight: wi === line.length - 1 ? 0 : 12,
                    }}>{w.word}</span>
                  );
                })}
              </div>
            ))}
          </div>
        </AbsoluteFill>
      )}
      {frame >= tf && frame < tu && (
        <AbsoluteFill style={{ display: "flex", alignItems: "center", justifyContent: "center", padding: "0 36px", opacity: titleOpacity }}>
          <div style={{ fontFamily: fonts.display, fontWeight: 800 }}>
            <TextKinetic text={clean} accent={YELLOW} size={52} underlineWidth={200} />
          </div>
        </AbsoluteFill>
      )}
      <Vignette />
    </AbsoluteFill>
  );
};
