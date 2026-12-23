"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { type MutableRefObject, useEffect, useMemo, useRef } from "react";
import { BackSide, Color, type ShaderMaterial, Vector2 } from "three";
import { mapHoldThenMove, readDevMotion } from "@/lib/motion";
import { SKY_LIGHTS_GLSL, type SkyStateSnapshot } from "@/lib/skyLightsGlsl";
import type { AvatarState } from "@/lib/types";

const ASLEEP_EDGE = new Color("#06080F");
const ASLEEP_CENTER = new Color("#121B30");
const AWAKE_EDGE = new Color("#070A12");
const AWAKE_CENTER = new Color("#192642");
const CALM_EDGE = new Color("#06090F");
const CALM_CENTER = new Color("#131D34");

const VERTEX = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FRAGMENT = /* glsl */ `
  uniform vec3 uEdgeColor;
  uniform vec3 uCenterColor;
  uniform float uCityIntensity;
  uniform float uBeat;
  uniform float uTime;
  uniform vec2 uPointer;
  uniform float uClickNudge;
  varying vec3 vWorldPos;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  ${SKY_LIGHTS_GLSL}

  void main() {
    vec3 dir = normalize(vWorldPos);
    vec2 uv = dir.xy - uPointer * vec2(0.024, 0.014);
    vec3 col = evalMidnightSky(
      uv,
      uEdgeColor,
      uCenterColor,
      uCityIntensity,
      uBeat,
      uTime,
      uClickNudge
    );
    float dither = (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
    gl_FragColor = vec4(max(col + dither, vec3(0.0)), 1.0);
  }
`;

export interface SkyBackdropProps {
  avatarState: AvatarState;
  calm: boolean;
  reducedMotion: boolean;
  smoothProgressRef: MutableRefObject<number>;
  pointerRef: MutableRefObject<{ x: number; y: number }>;
  clickNudgeRef: MutableRefObject<number>;
  skyStateRef: MutableRefObject<SkyStateSnapshot>;
}

/**
 * Midnight 3D dome with 8 large, soft, out-of-focus city lights rearranging
 * across the three beats. Shares exact light state via skyStateRef so HeroType3D
 * refracts them analytically without a second render pass.
 */
export function SkyBackdrop({
  avatarState,
  calm,
  reducedMotion,
  smoothProgressRef,
  pointerRef,
  clickNudgeRef,
  skyStateRef,
}: SkyBackdropProps) {
  const { gl } = useThree();
  const matRef = useRef<ShaderMaterial | null>(null);
  const edgeCur = useRef(ASLEEP_EDGE.clone());
  const centerCur = useRef(ASLEEP_CENTER.clone());
  const cityIntensityRef = useRef(0.78);
  const driftTimeRef = useRef(0);

  const uniforms = useMemo(
    () => ({
      uEdgeColor: { value: ASLEEP_EDGE.clone() },
      uCenterColor: { value: ASLEEP_CENTER.clone() },
      uCityIntensity: { value: 0.78 },
      uBeat: { value: 0 },
      uTime: { value: 0 },
      uPointer: { value: new Vector2(0, 0) },
      uClickNudge: { value: 0 },
    }),
    [],
  );

  useEffect(() => {
    const mat = matRef.current;
    return () => {
      mat?.dispose();
    };
  }, []);

  useFrame((_, rawDelta) => {
    const mat = matRef.current;
    if (!mat) return;

    const dt = Math.min(rawDelta, 0.08);
    const targetEdge = calm
      ? CALM_EDGE
      : avatarState === "awake"
        ? AWAKE_EDGE
        : ASLEEP_EDGE;
    const targetCenter = calm
      ? CALM_CENTER
      : avatarState === "awake"
        ? AWAKE_CENTER
        : avatarState === "stirring"
          ? ASLEEP_CENTER.clone().lerp(AWAKE_CENTER, 0.5)
          : ASLEEP_CENTER;
    const targetCity = calm
      ? 0.72
      : avatarState === "awake"
        ? 1.0
        : avatarState === "stirring"
          ? 0.88
          : 0.78;

    if (reducedMotion) {
      edgeCur.current.copy(targetEdge);
      centerCur.current.copy(targetCenter);
      cityIntensityRef.current = targetCity;
    } else {
      const k = 1 - Math.exp(-1.8 * dt);
      edgeCur.current.lerp(targetEdge, k);
      centerCur.current.lerp(targetCenter, k);
      cityIntensityRef.current += (targetCity - cityIntensityRef.current) * k;
    }

    let beat = mapHoldThenMove(smoothProgressRef.current);
    let px = pointerRef.current.x;
    let py = pointerRef.current.y;
    let nudge = calm || reducedMotion ? 0 : clickNudgeRef.current;

    if (process.env.NODE_ENV === "development") {
      const dm = readDevMotion();
      if (dm) {
        if (typeof dm.scrollProgress === "number") {
          beat = mapHoldThenMove(dm.scrollProgress);
        }
        if (typeof dm.pointerX === "number") px = dm.pointerX;
        if (typeof dm.pointerY === "number") py = dm.pointerY;
        if (typeof dm.clickNudge === "number" && !calm && !reducedMotion) {
          nudge = dm.clickNudge;
        }
      }
    }

    if (reducedMotion) {
      driftTimeRef.current = 0;
    } else {
      driftTimeRef.current += dt * (calm ? 0.35 : 1.0);
    }
    const effTime = reducedMotion ? 0 : driftTimeRef.current;
    const effPx = reducedMotion ? 0 : px;
    const effPy = reducedMotion ? 0 : py;

    mat.uniforms.uEdgeColor.value.copy(edgeCur.current);
    mat.uniforms.uCenterColor.value.copy(centerCur.current);
    mat.uniforms.uCityIntensity.value = cityIntensityRef.current;
    mat.uniforms.uBeat.value = beat;
    mat.uniforms.uPointer.value.set(effPx, effPy);
    mat.uniforms.uClickNudge.value = nudge;
    mat.uniforms.uTime.value = effTime;

    // Publish snapshot for analytical refraction in HeroType3D (no FBO pass!)
    const snap = skyStateRef.current;
    snap.edgeR = edgeCur.current.r;
    snap.edgeG = edgeCur.current.g;
    snap.edgeB = edgeCur.current.b;
    snap.centerR = centerCur.current.r;
    snap.centerG = centerCur.current.g;
    snap.centerB = centerCur.current.b;
    snap.cityIntensity = cityIntensityRef.current;
    snap.beat = beat;
    snap.time = effTime;
    snap.pointerX = effPx;
    snap.pointerY = effPy;
    snap.clickNudge = nudge;

    gl.setClearColor(edgeCur.current, 1);
  });

  return (
    <mesh position={[0, 1.25, 0]} renderOrder={-20}>
      <sphereGeometry args={[12, 32, 24]} />
      <shaderMaterial
        ref={matRef}
        vertexShader={VERTEX}
        fragmentShader={FRAGMENT}
        uniforms={uniforms}
        side={BackSide}
        depthWrite={false}
        toneMapped={false}
      />
    </mesh>
  );
}
