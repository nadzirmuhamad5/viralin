/** Root Remotion — registrasi semua komposisi untuk bundler server-side.
 *  Durasi komposisi dihitung dari props via calculateMetadata. */
import React from "react";
import type { CalculateMetadataFunction } from "remotion";
import { Composition } from "remotion";
import { MotionStudio } from "./MotionStudio";
import { KontenMix, type KontenMixProps } from "./KontenMix";
import { KineticHook, type KineticHookProps } from "./KineticHook";
import { OceanVector, type OceanVectorProps } from "./OceanVector";
import { StickmanHowTo, type StickmanHowToProps } from "./StickmanHowTo";
import { StickmanStory, type StickmanStoryProps } from "./StickmanStory";
import {
  MOTION_FPS,
  motionDefaultProps,
  motionDurationFrames,
  type MotionStudioProps,
} from "../lib/motion";

export const calculateMotionDuration: CalculateMetadataFunction<MotionStudioProps> = ({ props }) => ({
  durationInFrames: Math.max(motionDurationFrames(props), 30),
  fps: MOTION_FPS,
  width: 540,
  height: 960,
});

/** Durasi segmen campur konten-tempel = props.frames (30fps). */
export const calculateKontenMixDuration: CalculateMetadataFunction<KontenMixProps> = ({ props }) => ({
  durationInFrames: Math.max(Math.round(props.frames || 90), 30),
  fps: MOTION_FPS,
  width: 540,
  height: 960,
});

/** Durasi scene vector segmen 1 campur = props.frames (30fps). */
export const calculateOceanVectorDuration: CalculateMetadataFunction<OceanVectorProps> = ({ props }) => ({
  durationInFrames: Math.max(Math.round(props.frames || 90), 30),
  fps: MOTION_FPS,
  width: 540,
  height: 960,
});

/** Durasi intro kinetik segmen 1 campur = props.frames (30fps). */
export const calculateKineticHookDuration: CalculateMetadataFunction<KineticHookProps> = ({ props }) => ({
  durationInFrames: Math.max(Math.round(props.frames || 90), 30),
  fps: MOTION_FPS,
  width: 540,
  height: 960,
});

/** Durasi scene stickman how-to = props.frames (30fps). */
export const calculateStickmanHowToDuration: CalculateMetadataFunction<StickmanHowToProps> = ({ props }) => ({
  durationInFrames: Math.max(Math.round(props.frames || 90), 30),
  fps: MOTION_FPS,
  width: 540,
  height: 960,
});

/** Durasi scene stickman story = props.frames (30fps). */
export const calculateStickmanStoryDuration: CalculateMetadataFunction<StickmanStoryProps> = ({ props }) => ({
  durationInFrames: Math.max(Math.round(props.frames || 90), 30),
  fps: MOTION_FPS,
  width: 540,
  height: 960,
});

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="MotionStudio"
        component={MotionStudio}
        durationInFrames={195}
        fps={MOTION_FPS}
        width={540}
        height={960}
        defaultProps={motionDefaultProps()}
        calculateMetadata={calculateMotionDuration}
      />
      <Composition
        id="KontenMix"
        component={KontenMix}
        durationInFrames={180}
        fps={MOTION_FPS}
        width={540}
        height={960}
        defaultProps={{ text: "TEKS", frames: 180 }}
        calculateMetadata={calculateKontenMixDuration}
      />
      <Composition
        id="OceanVector"
        component={OceanVector}
        durationInFrames={180}
        fps={MOTION_FPS}
        width={540}
        height={960}
        defaultProps={{ text: "TEKS", hook: [], frames: 180 }}
        calculateMetadata={calculateOceanVectorDuration}
      />
      <Composition
        id="KineticHook"
        component={KineticHook}
        durationInFrames={180}
        fps={MOTION_FPS}
        width={540}
        height={960}
        defaultProps={{ hookWords: [], text: "TEKS", frames: 180 }}
        calculateMetadata={calculateKineticHookDuration}
      />
      <Composition
        id="StickmanHowTo"
        component={StickmanHowTo}
        durationInFrames={180}
        fps={MOTION_FPS}
        width={540}
        height={960}
        defaultProps={{ title: "JUDUL", sub: "", steps: [{ title: "LANGKAH 1", sub: "", labels: [], pose: "tenang" }], frames: 180 }}
        calculateMetadata={calculateStickmanHowToDuration}
      />
      <Composition
        id="StickmanStory"
        component={StickmanStory}
        durationInFrames={180}
        fps={MOTION_FPS}
        width={540}
        height={960}
        defaultProps={{ title: "JUDUL", sub: "", beats: [{ title: "BEAT 1", sub: "", pose: "tenang" }], frames: 180 }}
        calculateMetadata={calculateStickmanStoryDuration}
      />
    </>
  );
};
