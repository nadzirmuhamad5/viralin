/** Komposisi Remotion "StickmanHowTo" — scene vector flat gaya referensi
 *  how-to stickman: background navy, judul putih tebal, subjudul abu-abu,
 *  titik progress, stickman jointed (pose via props), pil label, garis air
 *  bergelombang. Narasi dibagi jadi N langkah (satu scene per langkah)
 *  ditutup satu scene recap berisi semua langkah. 9:16 540x960, 30fps,
 *  durasi dari props.frames. Narasi + caption karaoke tetap dari ffmpeg,
 *  komposisi ini murni visual. */
import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";

export const NAVY = "#0A1A30";
export const PANEL = "#12263F";
export const WHITE = "#FFFFFF";
export const GRAY = "#8FA3B8";
export const ORANGE = "#F5A623";
const DOT_OFF = "#33455C";
export const PILL_BLUE = "#1D5C8A";
const PILL_RED = "#D64545";
const WATER = "#7FD4F7";
const SKIN = "#EBC9A0";
const SHIRT = "#E8893A";
const SHORTS = "#1E3A5F";
const HAIR = "#2E2620";
export const FONT = '"Montserrat XB", "Montserrat ExtraBold", sans-serif';

export type StickmanPose = "panik" | "mengapung" | "tenang";
export type StickmanStep = {
  /** Teks langkah (judul scene, mis. "Mengapung Bintang Laut"). */
  title: string;
  /** Penjelas satu baris di bawah judul. */
  sub: string;
  /** Pil callout (maks 2, mis. "Kepala menengadah"). */
  labels: string[];
  pose: StickmanPose;
};
export type StickmanHowToProps = {
  /** Judul video — judul scene pertama (hook). */
  title: string;
  sub: string;
  steps: StickmanStep[];
  /** Durasi total dalam frame (30fps). */
  frames: number;
};

// garis air: dua gelombang tipis, drift pelan (pola WaveLayer OceanVector)
const WAVE_LINE =
  "M0 12 Q22 2 45 12 T90 12 T135 12 T180 12 T225 12 T270 12 T315 12 T360 12 T405 12 T450 12 T495 12 T540 12 T585 12 T630 12";

export const WaterLine: React.FC<{ top: number; cycleSec: number; opacity: number }> = ({ top, cycleSec, opacity }) => {
  const frame = useCurrentFrame();
  const offset = (frame * (90 / (cycleSec * 30))) % 90;
  return (
    <div style={{ position: "absolute", left: 0, top, width: 630, height: 24, overflow: "hidden", opacity }}>
      <svg width={630} height={24} viewBox="0 0 630 24" style={{ display: "block", transform: `translateX(${-offset}px)` }}>
        <path d={WAVE_LINE} fill="none" stroke={WATER} strokeWidth={2.5} strokeLinecap="round" />
      </svg>
    </div>
  );
};

// stickman dari bentuk dasar (SVG): kepala + badan + lengan + kaki jointed.
// "mengapung" = figur yang sama diputar 90° (bintang laut di atas air).
export const Stickman: React.FC<{ pose: StickmanPose; top: number; width: number; height: number }> = ({ pose, top, width, height }) => {
  const frame = useCurrentFrame();
  const bob = Math.sin(frame / (pose === "mengapung" ? 24 : 18)) * 3;
  const arms: Record<StickmanPose, [number, number, number, number]> = {
    panik: [56, 12, 144, 12],
    mengapung: [50, 66, 150, 66],
    tenang: [72, 112, 128, 112],
  };
  const legs: Record<StickmanPose, [number, number, number, number]> = {
    panik: [86, 206, 128, 190],
    mengapung: [56, 198, 144, 198],
    tenang: [84, 208, 116, 208],
  };
  const [ax1, ay1, ax2, ay2] = arms[pose];
  const [lx1, ly1, lx2, ly2] = legs[pose];
  const figure = (
    <svg width={200} height={260} viewBox="0 0 200 260" style={{ display: "block", transform: pose === "mengapung" ? "rotate(90deg)" : undefined, transformOrigin: "center" }}>
      <g>
        <circle cx={100} cy={28} r={22} fill={SKIN} />
        <path d="M78 26 A22 22 0 0 1 122 26 Z" fill={HAIR} />
        <rect x={88} y={52} width={24} height={68} rx={12} fill={SHIRT} />
        <rect x={88} y={118} width={24} height={28} rx={10} fill={SHORTS} />
        <line x1={100} y1={66} x2={ax1} y2={ay1} stroke={SKIN} strokeWidth={11} strokeLinecap="round" />
        <line x1={100} y1={66} x2={ax2} y2={ay2} stroke={SKIN} strokeWidth={11} strokeLinecap="round" />
        <line x1={100} y1={146} x2={lx1} y2={ly1} stroke={SKIN} strokeWidth={11} strokeLinecap="round" />
        <line x1={100} y1={146} x2={lx2} y2={ly2} stroke={SKIN} strokeWidth={11} strokeLinecap="round" />
      </g>
    </svg>
  );
  return (
    <div style={{
      position: "absolute", left: "50%", top: top + bob, width, height,
      marginLeft: -width / 2, display: "flex", alignItems: "center", justifyContent: "center",
    }}>
      {figure}
    </div>
  );
};

export const Dots: React.FC<{ count: number; active: number }> = ({ count, active }) => (
  <div style={{ display: "flex", gap: 14, justifyContent: "center" }}>
    {Array.from({ length: count }, (_, i) => (
      <div key={i} style={{ width: 12, height: 12, borderRadius: "50%", background: i === active ? ORANGE : DOT_OFF }} />
    ))}
  </div>
);

export const StickmanHowTo: React.FC<StickmanHowToProps> = ({ title, sub, steps }) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const n = steps.length + 1; // N langkah + 1 scene recap
  const sceneLen = durationInFrames / n;
  const scene = Math.min(Math.floor(frame / sceneLen), n - 1);
  const sceneFrame = frame - scene * sceneLen;
  const fade = interpolate(sceneFrame, [0, 10], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const isRecap = scene === n - 1;
  const step = isRecap ? null : steps[scene];
  const headTitle = isRecap ? `Recap: ${steps.length} Langkah` : scene === 0 ? title : `Langkah ${scene + 1}: ${step!.title}`;
  const headSub = isRecap ? sub : scene === 0 ? sub : step!.sub;
  const pillBg = step?.pose === "panik" ? PILL_RED : PILL_BLUE;
  const waterY = isRecap ? 700 : step?.pose === "mengapung" ? 570 : 480;
  return (
    <AbsoluteFill style={{ backgroundColor: NAVY }}>
      <div style={{ position: "absolute", inset: 0, opacity: fade }}>
        <div style={{ position: "absolute", left: 0, right: 0, top: 48, padding: "0 28px", display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
          <div style={{ fontFamily: FONT, fontWeight: 800, fontSize: 40, lineHeight: 1.15, color: WHITE, textAlign: "center" }}>{headTitle}</div>
          {headSub && <div style={{ fontFamily: FONT, fontWeight: 600, fontSize: 21, lineHeight: 1.3, color: GRAY, textAlign: "center" }}>{headSub}</div>}
          <Dots count={n} active={scene} />
        </div>
        {isRecap ? (
          <>
            <div style={{ position: "absolute", left: 36, right: 36, top: 280, display: "flex", flexDirection: "column", gap: 14 }}>
              {steps.map((s, i) => (
                <div key={i} style={{ display: "flex", alignItems: "center", gap: 16, background: PANEL, borderRadius: 18, padding: "18px 20px" }}>
                  <div style={{ width: 56, height: 56, borderRadius: "50%", background: ORANGE, color: NAVY, fontFamily: FONT, fontWeight: 800, fontSize: 28, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>{i + 1}</div>
                  <div>
                    <div style={{ fontFamily: FONT, fontWeight: 800, fontSize: 27, lineHeight: 1.15, color: WHITE }}>{s.title.toUpperCase()}</div>
                    {s.sub && <div style={{ fontFamily: FONT, fontWeight: 600, fontSize: 19, lineHeight: 1.3, color: GRAY }}>{s.sub}</div>}
                  </div>
                </div>
              ))}
            </div>
            <Stickman pose="mengapung" top={620} width={200} height={150} />
          </>
        ) : (
          <>
            {step!.labels.length > 0 && (
              <div style={{ position: "absolute", left: 0, right: 0, top: 268, display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
                {step!.labels.slice(0, 2).map((l, i) => (
                  <div key={i} style={{ background: pillBg, borderRadius: 999, padding: "10px 22px", fontFamily: FONT, fontWeight: 700, fontSize: 23, color: WHITE }}>{l}</div>
                ))}
              </div>
            )}
            {step!.pose === "mengapung" ? (
              <Stickman pose="mengapung" top={470} width={260} height={200} />
            ) : (
              <Stickman pose={step!.pose} top={380} width={200} height={260} />
            )}
          </>
        )}
        <WaterLine top={waterY} cycleSec={14} opacity={0.9} />
        <WaterLine top={waterY + 10} cycleSec={22} opacity={0.45} />
      </div>
    </AbsoluteFill>
  );
};
