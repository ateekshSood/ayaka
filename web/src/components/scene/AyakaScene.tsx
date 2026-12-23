"use client";

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  type MutableRefObject,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ACESFilmicToneMapping,
  Color,
  type DirectionalLight,
  type HemisphereLight,
  MathUtils,
  Vector3,
} from "three";
import { mapHoldThenMove, readDevMotion, SMOOTH_PROGRESS_RATE } from "@/lib/motion";
import type { SkyStateSnapshot } from "@/lib/skyLightsGlsl";
import type { AvatarState, ExpressionTrigger } from "@/lib/types";
import { AvatarFallbackFigure } from "./AvatarFallbackFigure";
import { HeroType3D, type HeroWarmupState } from "./HeroType3D";
import { SceneErrorBoundary } from "./SceneErrorBoundary";
import { SkyBackdrop } from "./SkyBackdrop";
import { VrmAvatar } from "./VrmAvatar";
import type { AvatarMetrics, HeadScreenBounds, TapReaction } from "./avatarTypes";

export interface AyakaSceneProps {
  avatarState: AvatarState;
  calm: boolean;
  lowPower: boolean;
  reducedMotion: boolean;
  isDesktop: boolean;
  scrollProgressRef: MutableRefObject<number>;
  expressionTrigger: ExpressionTrigger | null;
  tapReaction?: TapReaction | null;
  wakeError?: string | null;
  mumble?: string | null;
  onHeadBounds?: (bounds: HeadScreenBounds) => void;
  onTapFallbackFace?: () => void;
  onFallbackChange?: (active: boolean) => void;
  /** Optional override URL used during avatar comparison testing. */
  avatarUrl?: string;
}

const CAMERA_FOV = 30;

/** Safe default measurements used only for the brief moment before the VRM finishes measuring. */
const DEFAULT_METRICS: AvatarMetrics = {
  feetY: 0,
  headTopY: 1.56,
  headY: 1.34,
  chinY: 1.29,
  neckY: 1.27,
  chestY: 1.04,
  waistY: 0.94,
  hipsY: 0.88,
  midThighY: 0.67,
  centerX: 0,
  minZ: -0.22,
  maxZ: 0.22,
  totalHeight: 1.56,
  bodySpan: 0.89,
  faceSpan: 0.27,
  waistSpan: 0.62,
};

interface BeatCameraPoses {
  b1Pos: Vector3;
  b1Tgt: Vector3;
  b2Pos: Vector3;
  b2Tgt: Vector3;
  b3Pos: Vector3;
  b3Tgt: Vector3;
}

/**
 * Derives all three beat camera positions mathematically from measured avatar bones
 * and bounding box so any future VRM export hits DESIGN.md framing targets:
 *  - Beat 1 (Meet her): mid-thigh up, centered, head & body >= 80% screen height
 *  - Beat 2 (Come closer): close-up, chin to top of hair >= 55% screen height
 *  - Beat 3 (Talk): waist-up on left (desktop) or cleanly above panel (phone)
 */
function computeCameraPoses(
  m: AvatarMetrics,
  isDesktop: boolean,
  aspect: number,
): BeatCameraPoses {
  const halfTan = Math.tan(MathUtils.degToRad(CAMERA_FOV * 0.5));
  const distForSpan = (span: number, screenFrac: number) =>
    span / (screenFrac * 2 * halfTan);

  // Beat 1: Mid-thigh up, centered. Fill ~90% desktop, ~88% phone so >= 80% always holds.
  const b1Frac = isDesktop ? 0.9 : 0.88;
  const b1Dist = distForSpan(m.bodySpan, b1Frac);
  const b1CenterY = m.midThighY + m.bodySpan * 0.5;
  const b1Pos = new Vector3(m.centerX, b1CenterY + 0.04, b1Dist);
  const b1Tgt = new Vector3(m.centerX, b1CenterY, 0);

  // Beat 2: True close-up. Chin to top of hair fills ~59% desktop, ~56% phone (>= 55%!).
  const b2Frac = isDesktop ? 0.59 : 0.56;
  const b2Dist = distForSpan(m.faceSpan, b2Frac);
  const b2CenterY = m.chinY + m.faceSpan * 0.48;
  const b2OffsetX = isDesktop ? b2Dist * 0.14 : b2Dist * 0.08;
  const b2Pos = new Vector3(m.centerX + b2OffsetX, b2CenterY + 0.015, b2Dist);
  const b2Tgt = new Vector3(m.centerX, b2CenterY, 0);

  // Beat 3: Waist-up beside panel (desktop) or cleanly above panel (phone).
  if (isDesktop) {
    const b3Dist = distForSpan(m.waistSpan, 0.88);
    const visH = 2 * b3Dist * halfTan;
    const visW = visH * Math.max(1.0, aspect);
    const b3CenterY = m.waistY + m.waistSpan * 0.48;
    // Shift camera/target right so Ayaka sits comfortably on the LEFT side of the viewport.
    const shiftX = visW * 0.21;
    return {
      b1Pos,
      b1Tgt,
      b2Pos,
      b2Tgt,
      b3Pos: new Vector3(m.centerX + shiftX, b3CenterY + 0.04, b3Dist),
      b3Tgt: new Vector3(m.centerX + shiftX, b3CenterY, 0),
    };
  }

  // Phone Beat 3: show waist-up in the TOP ~54% of viewport, cleanly above the dark panel.
  const b3Dist = distForSpan(m.waistSpan, 0.54);
  const visH = 2 * b3Dist * halfTan;
  // Lower targetY so her head & torso move UP into the upper half of the screen.
  const b3CenterY = m.headTopY - visH * 0.43;
  return {
    b1Pos,
    b1Tgt,
    b2Pos,
    b2Tgt,
    b3Pos: new Vector3(m.centerX, b3CenterY + 0.04, b3Dist),
    b3Tgt: new Vector3(m.centerX, b3CenterY, 0),
  };
}

function detectWebGLSupport(): boolean {
  if (typeof document === "undefined") return true;
  try {
    const canvas = document.createElement("canvas");
    return Boolean(
      canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false }) ||
        canvas.getContext("webgl", { failIfMajorPerformanceCaveat: false }),
    );
  } catch {
    return false;
  }
}

function subscribeVisibility(callback: () => void): () => void {
  document.addEventListener("visibilitychange", callback);
  return () => document.removeEventListener("visibilitychange", callback);
}

interface StoryCameraRigProps {
  isDesktop: boolean;
  reducedMotion: boolean;
  scrollProgressRef: MutableRefObject<number>;
  smoothProgressRef: MutableRefObject<number>;
  pointerRef: MutableRefObject<{ x: number; y: number }>;
  clickNudgeRef: MutableRefObject<number>;
  calm: boolean;
  metrics: AvatarMetrics;
}

/**
 * Single continuous 3-beat hold-then-move camera rig:
 *  - Smooths target scroll progress via: current += (target - current) * min(1, dt * 10)
 *  - Each beat rests for the first 55% of its scroll range, then travels to the next
 *    in the last 45% with a smoothstep.
 *  - Also advances eased pointer depth and click-nudge decay in one place.
 */
function StoryCameraRig({
  isDesktop,
  reducedMotion,
  scrollProgressRef,
  smoothProgressRef,
  pointerRef,
  clickNudgeRef,
  calm,
  metrics,
}: StoryCameraRigProps) {
  const { camera, size } = useThree();
  const aspect = size.width / Math.max(1, size.height);
  const poses = useMemo(
    () => computeCameraPoses(metrics, isDesktop, aspect),
    [metrics, isDesktop, aspect],
  );

  const desiredPos = useRef(new Vector3());
  const desiredTgt = useRef(new Vector3());
  const rawPointerRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const isInsideChatPanel = (target: EventTarget | null): boolean =>
      target instanceof Element && Boolean(target.closest(".liquid-glass-panel"));

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" && isInsideChatPanel(e.target)) return;
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      rawPointerRef.current.x = Math.max(-1, Math.min(1, (e.clientX / w) * 2 - 1));
      rawPointerRef.current.y = Math.max(-1, Math.min(1, -((e.clientY / h) * 2 - 1)));
    };
    const onLeave = () => {
      rawPointerRef.current.x = 0;
      rawPointerRef.current.y = 0;
    };
    const onClick = (e: PointerEvent) => {
      if (isInsideChatPanel(e.target)) return;
      if (!calm && !reducedMotion) {
        clickNudgeRef.current = 1;
      }
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("mouseleave", onLeave);
    window.addEventListener("pointerdown", onClick, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("mouseleave", onLeave);
      window.removeEventListener("pointerdown", onClick);
    };
  }, [calm, reducedMotion, clickNudgeRef]);

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.08);
    let targetP = scrollProgressRef.current;

    if (process.env.NODE_ENV === "development") {
      const dm = readDevMotion();
      if (dm && typeof dm.scrollProgress === "number") {
        targetP = Math.max(0, Math.min(1, dm.scrollProgress));
        smoothProgressRef.current = targetP;
      }
    }

    if (reducedMotion) {
      smoothProgressRef.current = targetP;
      pointerRef.current.x = 0;
      pointerRef.current.y = 0;
      clickNudgeRef.current = 0;

      if (targetP < 0.34) {
        desiredPos.current.copy(poses.b1Pos);
        desiredTgt.current.copy(poses.b1Tgt);
      } else if (targetP < 0.72) {
        desiredPos.current.copy(poses.b2Pos);
        desiredTgt.current.copy(poses.b2Tgt);
      } else {
        desiredPos.current.copy(poses.b3Pos);
        desiredTgt.current.copy(poses.b3Tgt);
      }
      camera.position.copy(desiredPos.current);
      camera.lookAt(desiredTgt.current);
      return;
    }

    // Smooth scroll progress glide: current += (target - current) * min(1, dt * 10)
    const devOverrideActive =
      process.env.NODE_ENV === "development" &&
      typeof readDevMotion()?.scrollProgress === "number";
    if (!devOverrideActive) {
      smoothProgressRef.current +=
        (targetP - smoothProgressRef.current) *
        Math.min(1, dt * SMOOTH_PROGRESS_RATE);
    }

    // Eased pointer depth and click-nudge decay
    const pk = Math.min(1, dt * 5.0);
    pointerRef.current.x += (rawPointerRef.current.x - pointerRef.current.x) * pk;
    pointerRef.current.y += (rawPointerRef.current.y - pointerRef.current.y) * pk;
    if (calm) {
      clickNudgeRef.current = 0;
    } else {
      clickNudgeRef.current *= Math.max(0, 1 - Math.min(1, dt * 2.6));
      if (clickNudgeRef.current < 0.002) clickNudgeRef.current = 0;
    }

    // Hold, then move (same curve scrolling down or up!)
    const b = mapHoldThenMove(smoothProgressRef.current);

    if (b <= 0.5) {
      const t = b / 0.5;
      desiredPos.current.lerpVectors(poses.b1Pos, poses.b2Pos, t);
      desiredTgt.current.lerpVectors(poses.b1Tgt, poses.b2Tgt, t);
      desiredPos.current.x += Math.sin(t * Math.PI) * (isDesktop ? 0.14 : 0.06);
    } else {
      const t = (b - 0.5) / 0.5;
      desiredPos.current.lerpVectors(poses.b2Pos, poses.b3Pos, t);
      desiredTgt.current.lerpVectors(poses.b2Tgt, poses.b3Tgt, t);
      desiredPos.current.x += Math.sin(t * Math.PI) * (isDesktop ? 0.08 : 0.03);
    }

    camera.position.copy(desiredPos.current);
    camera.lookAt(desiredTgt.current);

    if (process.env.NODE_ENV === "development") {
      (window as unknown as Record<string, unknown>).__ayakaCamera = {
        rawProgress: Number(targetP.toFixed(4)),
        smoothProgress: Number(smoothProgressRef.current.toFixed(4)),
        beatProgress: Number(b.toFixed(4)),
        camX: Number(camera.position.x.toFixed(4)),
        camY: Number(camera.position.y.toFixed(4)),
        camZ: Number(camera.position.z.toFixed(4)),
        tgtX: Number(desiredTgt.current.x.toFixed(4)),
        tgtY: Number(desiredTgt.current.y.toFixed(4)),
        tgtZ: Number(desiredTgt.current.z.toFixed(4)),
      };
    }
  });

  return null;
}

// Midnight lighting palette from DESIGN.md
// Asleep uses a soft warm dimmed lamp (#FFE2D0) so her skin stays alive, never grey-blue.
const KEY_WARM = new Color("#FFE9DC");
const KEY_ASLEEP = new Color("#FFE2D0");
const KEY_CALM = new Color("#EFE4DF");

// Indigo fill reveals dark hoodie folds without washing out the night mood
const FILL_INDIGO = new Color("#435696");
const RIM_TEAL = new Color("#5FD6D0");

const HEMI_SKY_AWAKE = new Color("#6F86C8");
const HEMI_SKY_ASLEEP = new Color("#56608A");
const HEMI_SKY_CALM = new Color("#546AA0");
const HEMI_GND = new Color("#332E40");

interface MidnightLightingProps {
  avatarState: AvatarState;
  calm: boolean;
  reducedMotion: boolean;
}

/**
 * Midnight anime-film lighting rig calibrated for MToon's BRDF_Lambert (1 / PI):
 *  - Asleep: dimmer key (cool moonlight), rim dominates via MToon Fresnel
 *  - Awake: warm white key (#FFE9DC) fades up cleanly so skin is warm & white top is crisp white
 *  - Calm: softer key, quieter rim, gentle indigo fill
 */
function MidnightLighting({
  avatarState,
  calm,
  reducedMotion,
}: MidnightLightingProps) {
  const keyRef = useRef<DirectionalLight | null>(null);
  const fillRef = useRef<DirectionalLight | null>(null);
  const rimRef = useRef<DirectionalLight | null>(null);
  const hemiRef = useRef<HemisphereLight | null>(null);

  const curKey = useRef(
    (calm ? KEY_CALM : avatarState === "awake" ? KEY_WARM : KEY_ASLEEP).clone(),
  );
  const curSky = useRef(
    (calm
      ? HEMI_SKY_CALM
      : avatarState === "awake"
        ? HEMI_SKY_AWAKE
        : HEMI_SKY_ASLEEP
    ).clone(),
  );

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.08);
    const tKey = calm
      ? KEY_CALM
      : avatarState === "awake"
        ? KEY_WARM
        : avatarState === "stirring"
          ? KEY_ASLEEP.clone().lerp(KEY_WARM, 0.5)
          : KEY_ASLEEP;
    const tSky = calm
      ? HEMI_SKY_CALM
      : avatarState === "awake"
        ? HEMI_SKY_AWAKE
        : avatarState === "stirring"
          ? HEMI_SKY_ASLEEP.clone().lerp(HEMI_SKY_AWAKE, 0.5)
          : HEMI_SKY_ASLEEP;

    // Remember MToon divides irradiance by PI: balanced warm key + lifted indigo fill
    // keeps skin warm/healthy and reveals dark hoodie folds, pocket & drawstrings.
    const keyI = calm
      ? 2.45
      : avatarState === "awake"
        ? 3.05
        : avatarState === "stirring"
          ? 2.25
          : 1.55;
    const hemiI = calm
      ? 0.8
      : avatarState === "awake"
        ? 0.86
        : avatarState === "stirring"
          ? 0.72
          : 0.56;
    const fillI = calm ? 0.72 : avatarState === "awake" ? 0.78 : 0.62;
    // Keep back directional light low so rim stays crisp & thin instead of washing front cool blue.
    const rimI = calm ? 0.16 : avatarState === "awake" ? 0.22 : 0.22;

    if (reducedMotion) {
      curKey.current.copy(tKey);
      curSky.current.copy(tSky);
      if (keyRef.current) keyRef.current.intensity = keyI;
      if (hemiRef.current) hemiRef.current.intensity = hemiI;
      if (fillRef.current) fillRef.current.intensity = fillI;
      if (rimRef.current) rimRef.current.intensity = rimI;
    } else {
      const k = 1 - Math.exp(-1.9 * dt);
      curKey.current.lerp(tKey, k);
      curSky.current.lerp(tSky, k);
      if (keyRef.current) keyRef.current.intensity += (keyI - keyRef.current.intensity) * k;
      if (hemiRef.current) hemiRef.current.intensity += (hemiI - hemiRef.current.intensity) * k;
      if (fillRef.current) fillRef.current.intensity += (fillI - fillRef.current.intensity) * k;
      if (rimRef.current) rimRef.current.intensity += (rimI - rimRef.current.intensity) * k;
    }

    if (keyRef.current) keyRef.current.color.copy(curKey.current);
    if (hemiRef.current) hemiRef.current.color.copy(curSky.current);
  });

  return (
    <>
      <hemisphereLight
        ref={hemiRef}
        args={[
          calm ? HEMI_SKY_CALM : avatarState === "awake" ? HEMI_SKY_AWAKE : HEMI_SKY_ASLEEP,
          HEMI_GND,
          calm ? 0.72 : avatarState === "awake" ? 0.82 : 0.44,
        ]}
      />

      {/* Soft warm white key light (#FFE9DC) angled cleanly to bring out hoodie folds & pocket */}
      <directionalLight
        ref={keyRef}
        position={[-2.6, 2.7, 1.8]}
        color={calm ? KEY_CALM : avatarState === "awake" ? KEY_WARM : KEY_ASLEEP}
        intensity={calm ? 2.45 : avatarState === "awake" ? 3.05 : 1.25}
        castShadow={false}
      />

      {/* Lifted indigo side fill so dark hoodie shadow side retains detail */}
      <directionalLight
        ref={fillRef}
        position={[2.2, 1.3, 1.9]}
        color={FILL_INDIGO}
        intensity={calm ? 0.72 : avatarState === "awake" ? 0.78 : 0.6}
        castShadow={false}
      />

      {/* Gentle back teal accent (#5FD6D0); primary crisp silhouette rim is MToon Fresnel */}
      <directionalLight
        ref={rimRef}
        position={[1.4, 2.1, -2.4]}
        color={RIM_TEAL}
        intensity={calm ? 0.24 : avatarState === "awake" ? 0.34 : 0.42}
        castShadow={false}
      />
    </>
  );
}

/**
 * Pre-renders every real render state (sharp Beat 1 letters, blurred/faded Beat 2 letters
 * at close-up distance, and Beat 3 waist-up with letters hidden) while the container is
 * still hidden at opacity 0, eliminating first-scroll shader/texture stalls on real GPUs.
 */
function SceneWarmup({
  isDesktop,
  metrics,
  readyToWarm,
  warmupRef,
  onDone,
}: {
  isDesktop: boolean;
  metrics: AvatarMetrics;
  readyToWarm: boolean;
  warmupRef: MutableRefObject<HeroWarmupState | null>;
  onDone: () => void;
}) {
  const { gl, scene, camera, size } = useThree();
  const startedRef = useRef(false);
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  useEffect(() => {
    if (!readyToWarm || startedRef.current) return;
    startedRef.current = true;
    let cancelled = false;

    const aspect = size.width / Math.max(1, size.height);
    const poses = computeCameraPoses(metrics, isDesktop, aspect);

    const runWarmup = async () => {
      const savedPos = camera.position.clone();
      const savedQuat = camera.quaternion.clone();
      const letters = scene.getObjectByName("ayaka-glass-letters");

      const setLettersState = (visible: boolean, opacity: number, blur: number) => {
        warmupRef.current = { active: true, visible, opacity, blur };
        if (!letters) return;
        letters.visible = visible;
        letters.traverse((obj) => {
          const mat = (obj as { material?: { uniforms?: Record<string, { value: number }> } }).material;
          if (!mat?.uniforms) return;
          if (mat.uniforms.uOpacity) mat.uniforms.uOpacity.value = opacity;
          if (mat.uniforms.uBlur) mat.uniforms.uBlur.value = blur;
        });
      };

      const renderPose = (pos: Vector3, tgt: Vector3) => {
        camera.position.copy(pos);
        camera.lookAt(tgt);
        camera.updateMatrixWorld();
        gl.render(scene, camera);
      };

      try {
        // Ensure all scene objects (including transparent materials & outlines) compile/upload
        if (typeof gl.compileAsync === "function") {
          await gl.compileAsync(scene, camera);
        } else {
          gl.compile(scene, camera);
        }
        if (cancelled) return;

        // Pass 1: Beat 1 — sharp glass letters + avatar + sky
        setLettersState(true, 0.86, 0);
        renderPose(poses.b1Pos, poses.b1Tgt);
        await new Promise<void>((r) => window.requestAnimationFrame(() => r()));
        if (cancelled) return;

        // Pass 2: Beat 2 — blurred/faded glass letters (exercises 5-tap blur branch) + close-up
        setLettersState(true, 0.35, 0.85);
        renderPose(poses.b2Pos, poses.b2Tgt);
        await new Promise<void>((r) => window.requestAnimationFrame(() => r()));
        if (cancelled) return;

        // Pass 3: Beat 3 — letters hidden, waist-up left framing
        setLettersState(false, 0, 0);
        renderPose(poses.b3Pos, poses.b3Tgt);
      } catch {
        // Ignore software/headless quirks and continue to fade-in
      } finally {
        warmupRef.current = null;
        camera.position.copy(savedPos);
        camera.quaternion.copy(savedQuat);
        camera.updateMatrixWorld();
        if (!cancelled) {
          onDoneRef.current();
        }
      }
    };

    void runWarmup();

    return () => {
      cancelled = true;
      warmupRef.current = null;
    };
  }, [readyToWarm, gl, scene, camera, size.width, size.height, metrics, isDesktop, warmupRef]);

  return null;
}

/**
 * Adaptive pixel-ratio controller with hysteresis, cooldown, and scroll-stillness guard.
 * Never resizes the canvas during a scroll (buffer reallocation causes hitches).
 * Lowers DPR in 0.1 steps when frames stay slow (>14ms); never below 0.8 on desktop.
 */
function AdaptiveDpr({
  isDesktop,
  lowPower,
  ready,
  scrollProgressRef,
}: {
  isDesktop: boolean;
  lowPower: boolean;
  ready: boolean;
  scrollProgressRef: MutableRefObject<number>;
}) {
  const { gl } = useThree();
  const lastScrollAtRef = useRef(0);
  const prevScrollValRef = useRef(0);
  const stateRef = useRef({
    dpr: 1,
    maxDpr: 1,
    slowStreak: 0,
    fastStreak: 0,
    lastChangeAt: 0,
    lastFrameAt: 0,
    initialized: false,
  });

  useEffect(() => {
    const markScroll = () => {
      lastScrollAtRef.current = performance.now();
    };
    window.addEventListener("scroll", markScroll, { passive: true });
    window.addEventListener("wheel", markScroll, { passive: true });
    window.addEventListener("touchmove", markScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", markScroll);
      window.removeEventListener("wheel", markScroll);
      window.removeEventListener("touchmove", markScroll);
    };
  }, []);

  useFrame(() => {
    if (!ready || lowPower) return;
    const now = performance.now();
    const s = stateRef.current;

    if (!s.initialized) {
      s.maxDpr = Math.min(window.devicePixelRatio || 1, 1.5);
      s.dpr = s.maxDpr;
      s.lastFrameAt = now;
      s.lastChangeAt = now;
      prevScrollValRef.current = scrollProgressRef.current;
      s.initialized = true;
      return;
    }

    const dt = now - s.lastFrameAt;
    s.lastFrameAt = now;
    if (dt <= 0 || dt > 200) return;

    // Never resize the canvas while scrolling or for 1.2s after scroll stops
    const curScroll = scrollProgressRef.current;
    if (Math.abs(curScroll - prevScrollValRef.current) > 0.0005) {
      prevScrollValRef.current = curScroll;
      lastScrollAtRef.current = now;
    }
    if (now - lastScrollAtRef.current < 1200) {
      s.slowStreak = 0;
      s.fastStreak = 0;
      return;
    }

    const minDpr = isDesktop ? 0.8 : 0.75;
    if (now - s.lastChangeAt < 2500) return;

    if (dt > 14.0) {
      s.slowStreak += 1;
      s.fastStreak = 0;
      if (s.slowStreak >= 24 && s.dpr > minDpr + 0.01) {
        s.dpr = Math.max(minDpr, Number((s.dpr - 0.1).toFixed(2)));
        gl.setPixelRatio(s.dpr);
        s.slowStreak = 0;
        s.lastChangeAt = now;
      }
    } else if (dt < 9.5) {
      s.fastStreak += 1;
      s.slowStreak = 0;
      if (s.fastStreak >= 90 && s.dpr < s.maxDpr - 0.01) {
        s.dpr = Math.min(s.maxDpr, Number((s.dpr + 0.1).toFixed(2)));
        gl.setPixelRatio(s.dpr);
        s.fastStreak = 0;
        s.lastChangeAt = now;
      }
    } else {
      s.slowStreak = Math.max(0, s.slowStreak - 1);
      s.fastStreak = Math.max(0, s.fastStreak - 1);
    }

    (window as unknown as Record<string, unknown>).__ayakaDpr = s.dpr;
  });

  return null;
}

/** Records simple rolling frame times on window.__ayakaPerf for verification. */
function FrameTimeProbe() {
  const samples = useRef<number[]>([]);
  const lastRef = useRef<number>(0);

  useFrame(() => {
    const now = performance.now();
    if (lastRef.current > 0) {
      const dt = now - lastRef.current;
      samples.current.push(dt);
      if (samples.current.length > 120) samples.current.shift();
      const arr = samples.current;
      const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
      const sorted = [...arr].sort((a, b) => a - b);
      const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? avg;
      (window as unknown as Record<string, unknown>).__ayakaPerf = {
        frames: arr.length,
        avgMs: Number(avg.toFixed(2)),
        p95Ms: Number(p95.toFixed(2)),
        fps: Number((1000 / Math.max(avg, 0.1)).toFixed(1)),
      };
    }
    lastRef.current = now;
  });

  return null;
}

export function AyakaScene({
  avatarState,
  calm,
  lowPower,
  reducedMotion,
  isDesktop,
  scrollProgressRef,
  expressionTrigger,
  tapReaction,
  wakeError,
  mumble,
  onHeadBounds,
  onTapFallbackFace,
  onFallbackChange,
  avatarUrl,
}: AyakaSceneProps) {
  const [hasWebGL] = useState<boolean>(() => detectWebGLSupport());
  const [contextLost, setContextLost] = useState(false);
  const [avatarStatus, setAvatarStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [lettersReady, setLettersReady] = useState(false);
  const [warmedUp, setWarmedUp] = useState(false);
  const [metrics, setMetrics] = useState<AvatarMetrics>(DEFAULT_METRICS);

  const tabHidden = useSyncExternalStore(
    subscribeVisibility,
    () => document.visibilityState === "hidden",
    () => false,
  );
  const canvasElRef = useRef<HTMLCanvasElement | null>(null);
  const smoothProgressRef = useRef(0);
  const pointerRef = useRef({ x: 0, y: 0 });
  const clickNudgeRef = useRef(0);
  const warmupRef = useRef<HeroWarmupState | null>(null);
  const skyStateRef = useRef<SkyStateSnapshot>({
    edgeR: 0.023,
    edgeG: 0.031,
    edgeB: 0.059,
    centerR: 0.071,
    centerG: 0.106,
    centerB: 0.188,
    cityIntensity: 0.78,
    beat: 0,
    time: 0,
    pointerX: 0,
    pointerY: 0,
    clickNudge: 0,
  });

  const handleLoadStatus = useCallback(
    (status: "loading" | "ready" | "error") => {
      setAvatarStatus(status);
    },
    [],
  );

  const handleLettersReady = useCallback(() => {
    setLettersReady(true);
  }, []);

  const handleWarmupDone = useCallback(() => {
    setWarmedUp(true);
  }, []);

  const handleMeasured = useCallback((next: AvatarMetrics) => {
    setMetrics(next);
  }, []);

  const handleContextLost = useCallback((event: Event) => {
    event.preventDefault();
    setContextLost(true);
  }, []);
  const handleContextRestored = useCallback(() => setContextLost(false), []);

  useEffect(() => {
    return () => {
      const el = canvasElRef.current;
      if (el) {
        el.removeEventListener("webglcontextlost", handleContextLost);
        el.removeEventListener("webglcontextrestored", handleContextRestored);
      }
    };
  }, [handleContextLost, handleContextRestored]);

  const fallbackReason: "no-webgl" | "context-lost" | "avatar-error" | null =
    !hasWebGL
      ? "no-webgl"
      : contextLost
        ? "context-lost"
        : avatarStatus === "error"
          ? "avatar-error"
          : null;

  useEffect(() => {
    onFallbackChange?.(fallbackReason !== null);
  }, [fallbackReason, onFallbackChange]);

  if (fallbackReason) {
    return (
      <AvatarFallbackFigure
        avatarState={avatarState}
        calm={calm}
        reducedMotion={reducedMotion}
        isDesktop={isDesktop}
        reason={fallbackReason}
        wakeError={wakeError}
        mumble={mumble}
        onTapFace={onTapFallbackFace}
      />
    );
  }

  const initialAspect = isDesktop ? 1440 / 900 : 390 / 844;
  const initPos = computeCameraPoses(DEFAULT_METRICS, isDesktop, initialAspect).b1Pos;
  const sceneReady = avatarStatus === "ready" && warmedUp;

  return (
    <div
      className="fixed inset-0 z-0 overflow-hidden bg-[#07090f]"
      style={{
        opacity: sceneReady ? 1 : 0,
        transition: reducedMotion
          ? "opacity 0.25s linear"
          : "opacity 0.6s cubic-bezier(0.16, 1, 0.3, 1)",
      }}
    >
      <SceneErrorBoundary
        fallback={
          <AvatarFallbackFigure
            avatarState={avatarState}
            calm={calm}
            reducedMotion={reducedMotion}
            isDesktop={isDesktop}
            reason="context-lost"
            wakeError={wakeError}
            mumble={mumble}
            onTapFace={onTapFallbackFace}
          />
        }
      >
        <Canvas
          frameloop={tabHidden ? "never" : "always"}
          dpr={lowPower ? 1 : [1, 1.5]}
          shadows={false}
          camera={{
            fov: CAMERA_FOV,
            near: 0.1,
            far: 24,
            position: [initPos.x, initPos.y, initPos.z],
          }}
          gl={{
            antialias: !lowPower,
            powerPreference: lowPower ? "low-power" : "default",
            toneMapping: ACESFilmicToneMapping,
            toneMappingExposure: 1.0,
          }}
          onCreated={({ gl }) => {
            const el = gl.domElement;
            if (canvasElRef.current && canvasElRef.current !== el) {
              canvasElRef.current.removeEventListener(
                "webglcontextlost",
                handleContextLost,
              );
              canvasElRef.current.removeEventListener(
                "webglcontextrestored",
                handleContextRestored,
              );
            }
            canvasElRef.current = el;
            el.addEventListener("webglcontextlost", handleContextLost, false);
            el.addEventListener(
              "webglcontextrestored",
              handleContextRestored,
              false,
            );
          }}
        >
          <SkyBackdrop
            avatarState={avatarState}
            calm={calm}
            reducedMotion={reducedMotion}
            smoothProgressRef={smoothProgressRef}
            pointerRef={pointerRef}
            clickNudgeRef={clickNudgeRef}
            skyStateRef={skyStateRef}
          />

          <HeroType3D
            avatarState={avatarState}
            calm={calm}
            isDesktop={isDesktop}
            lowPower={lowPower}
            reducedMotion={reducedMotion}
            smoothProgressRef={smoothProgressRef}
            pointerRef={pointerRef}
            skyStateRef={skyStateRef}
            metrics={metrics}
            warmupRef={warmupRef}
            onReady={handleLettersReady}
          />

          <StoryCameraRig
            isDesktop={isDesktop}
            reducedMotion={reducedMotion}
            scrollProgressRef={scrollProgressRef}
            smoothProgressRef={smoothProgressRef}
            pointerRef={pointerRef}
            clickNudgeRef={clickNudgeRef}
            calm={calm}
            metrics={metrics}
          />

          <MidnightLighting
            avatarState={avatarState}
            calm={calm}
            reducedMotion={reducedMotion}
          />

          <Suspense fallback={null}>
            <VrmAvatar
              url={avatarUrl}
              avatarState={avatarState}
              calm={calm}
              lowPower={lowPower}
              reducedMotion={reducedMotion}
              expressionTrigger={expressionTrigger}
              tapReaction={tapReaction}
              onLoadStatus={handleLoadStatus}
              onMeasured={handleMeasured}
              onHeadBounds={onHeadBounds}
            />
          </Suspense>

          <SceneWarmup
            isDesktop={isDesktop}
            metrics={metrics}
            readyToWarm={avatarStatus === "ready" && lettersReady}
            warmupRef={warmupRef}
            onDone={handleWarmupDone}
          />

          <AdaptiveDpr
            isDesktop={isDesktop}
            lowPower={lowPower}
            ready={sceneReady}
            scrollProgressRef={scrollProgressRef}
          />

          <FrameTimeProbe />
        </Canvas>
      </SceneErrorBoundary>
    </div>
  );
}

export default AyakaScene;
