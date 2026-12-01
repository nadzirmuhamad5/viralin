/** Root Remotion — registrasi semua komposisi untuk bundler server-side.
 *  Durasi komposisi dihitung dari props via calculateMetadata. */
import React from "react";
import type { CalculateMetadataFunction } from "remotion";
import { Composition } from "remotion";
import { MotionStudio } from "./MotionStudio";
import { KontenMix, type KontenMixProps } from "./KontenMix";
import { OceanVector, type OceanVectorProps } from "./OceanVector";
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
    </>
  );
};
