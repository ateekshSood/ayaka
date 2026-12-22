"use client";

import { useEffect, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRM, VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import type { ExpressionTrigger } from "@/lib/types";
import type {
  AvatarMetrics,
  HeadScreenBounds,
  TapReaction,
  VrmAvatarProps,
} from "./avatarTypes";

const DEFAULT_AVATAR_URL = "/avatar/ayaka.vrm";

/** Expressions this controller blends every frame. Note: VRM `happy` (VRoid "Joy")
 *  is deliberately excluded because it drops her mouth open with half-shut eyes. */
const CONTROLLED_EXPRESSIONS = [
  "neutral",
  "angry",
  "sad",
  "relaxed",
  "surprised",
  "blink",
  "blinkLeft",
  "blinkRight",
] as const;

type ControlledExpression = (typeof CONTROLLED_EXPRESSIONS)[number];
type ExpressionWeights = Partial<Record<ControlledExpression, number>>;

/** Expressions where eyes stay mostly closed or winking, suppressing auto-blink. */
const EYES_CLOSED_TRIGGERS = new Set<ExpressionTrigger["name"]>([
  "smileClosed",
  "laugh",
  "flustered",
  "sleepy",
  "wink",
  "uwu",
]);

/** Pointer look-at comfort limits (radians). */
const MAX_LOOK_YAW = 0.35;
const MAX_LOOK_PITCH = 0.18;

/** Wake welcome timing (seconds), synced with the light fade-up. */
const WAKE_DELAY_S = 1.1;
const WAKE_BLINK_DURATION_S = 0.18;
const WAKE_SMILE_DURATION_S = 1.5;

/** Emoticon expression lifecycle timing (seconds). */
const EXPR_EASE_IN_S = 0.18;
const EXPR_COOLDOWN_S = 0.22;
const EXPR_EXIT_BLINK_S = 0.14;

/** Closed-eyes smile / wink timing: ~1.0s total, then settles into a soft open-eyed smile. */
const SHORT_HOLD_EASE_IN_S = 0.14;
const SHORT_HOLD_S = 0.7;
const SHORT_HOLD_EASE_OUT_S = 0.16;
const SETTLE_SMILE_S = 2.6;

/** Midnight rim light color from DESIGN.md */
const RIM_TEAL = new THREE.Color("#5FD6D0");

interface MToonLike {
  isMToonMaterial?: boolean;
  toneMapped: boolean;
  emissiveIntensity?: number;
  name?: string;
  uniforms?: {
    parametricRimColorFactor?: { value: THREE.Color };
    parametricRimFresnelPowerFactor?: { value: number };
    parametricRimLiftFactor?: { value: number };
    rimLightingMixFactor?: { value: number };
    shadeColorFactor?: { value: THREE.Color };
    shadingToonyFactor?: { value: number };
    shadingShiftFactor?: { value: number };
    giEqualizationFactor?: { value: number };
  };
}

interface BoneTargets {
  hipsZ: number;
  hipsX: number;
  leftShoulderZ: number;
  rightShoulderZ: number;
  leftUpperArmX: number;
  leftUpperArmY: number;
  leftUpperArmZ: number;
  rightUpperArmX: number;
  rightUpperArmY: number;
  rightUpperArmZ: number;
  leftLowerArmX: number;
  leftLowerArmY: number;
  leftLowerArmZ: number;
  rightLowerArmX: number;
  rightLowerArmY: number;
  rightLowerArmZ: number;
  leftHandX: number;
  leftHandY: number;
  leftHandZ: number;
  rightHandX: number;
  rightHandY: number;
  rightHandZ: number;
  leftUpperLegZ: number;
  rightUpperLegZ: number;
  spineX: number;
  spineZ: number;
  chestX: number;
  chestZ: number;
  neckX: number;
  neckY: number;
  headX: number;
  headY: number;
  headZ: number;
  eyeX: number;
  eyeY: number;
}

interface ActiveTriggerState {
  trigger: ExpressionTrigger;
  elapsed: number;
  easeInS: number;
  holdS: number;
  easeOutS: number;
}

interface AnimationState {
  elapsed: number;
  prevAvatarState: VrmAvatarProps["avatarState"];
  wakeElapsed: number | null;
  lastTriggerAt: number | null;
  activeTrigger: ActiveTriggerState | null;
  winkSmileElapsed: number | null;
  lastTapSeq: number;
  tapElapsed: number | null;
  tapKind: TapReaction["kind"];
  tapVariant: number;
  nextBlinkAt: number;
  blinkElapsed: number | null;
  pointerX: number;
  pointerY: number;
  rimStrength: number;
  weights: Record<ControlledExpression, number>;
}

function createInitialWeights(): Record<ControlledExpression, number> {
  return {
    neutral: 0,
    angry: 0,
    sad: 0,
    relaxed: 0,
    surprised: 0,
    blink: 0,
    blinkLeft: 0,
    blinkRight: 0,
  };
}

function smoothstep(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

/** Triangle-like soft blink curve (0 -> 1 -> 0) over duration. */
function blinkCurve(elapsed: number, duration: number): number {
  if (elapsed < 0 || elapsed >= duration) return 0;
  const p = elapsed / duration;
  return p < 0.45 ? smoothstep(p / 0.45) : smoothstep((1 - p) / 0.55);
}

function randomBlinkInterval(): number {
  return 2.8 + Math.random() * 4.0;
}

/**
 * Maps an emoticon trigger onto VRM 1.0 preset expressions.
 * Every smile uses `relaxed` (VRoid "Fun") so her mouth stays closed and gentle.
 */
function buildTriggerWeights(
  trigger: ExpressionTrigger,
  available: Set<string>,
): ExpressionWeights {
  switch (trigger.name) {
    case "happy":
      return { relaxed: Math.min(0.65, trigger.weight) };
    case "smileClosed":
      return { relaxed: 0.6, blink: 1.0 };
    case "smug":
      return { relaxed: 0.5 };
    case "wink":
      if (available.has("blinkLeft")) {
        return { blinkLeft: 1.0, relaxed: 0.42 };
      }
      return { relaxed: 0.55 };
    case "laugh":
      return { relaxed: 0.85, blink: 0.95 };
    case "flustered":
      return { relaxed: 0.35, angry: 0.22, blink: 0.55 };
    case "surprised":
      return { surprised: trigger.weight };
    case "sad":
      return { sad: trigger.weight };
    case "sleepy":
      return { relaxed: 0.5, blink: 0.55 };
    case "thoughtful":
      return { neutral: 0.65, angry: 0.12 };
    case "uwu":
      return { relaxed: 0.6, blink: 0.42 };
    case "neutral":
    default:
      return { neutral: 0.85 };
  }
}

/** Sets a VRM expression weight only when that preset exists on the loaded model. */
function setExpr(
  vrm: VRM,
  available: Set<string>,
  name: ControlledExpression,
  value: number,
): void {
  const manager = vrm.expressionManager;
  if (!manager || !available.has(name)) return;
  manager.setValue(name, Math.max(0, Math.min(1, value)));
}

/** Updates MToon parametric Fresnel rim uniforms cleanly each frame. */
function applyRimUniforms(
  mats: MToonLike[],
  strength: number,
  power: number,
  lift: number,
): void {
  for (const mat of mats) {
    const mName = mat.name || "";
    // Razor-thin teal rim only on silhouette edges; minimal on face so skin stays warm,
    // restrained on hair crown so strands never show jagged cyan bands.
    const matScale =
      mName.includes("EYE") ||
      mName.includes("FaceBrow") ||
      mName.includes("FaceEyelash") ||
      mName.includes("FaceEyeline") ||
      mName.includes("FaceMouth")
        ? 0.0
        : mName.includes("Face_00_SKIN")
          ? 0.08
          : mName.includes("HAIR")
            ? 0.48
            : 0.28;
    const uniforms = mat.uniforms;
    if (!uniforms) continue;
    if (uniforms.parametricRimColorFactor) {
      uniforms.parametricRimColorFactor.value
        .copy(RIM_TEAL)
        .multiplyScalar(strength * matScale);
    }
    if (uniforms.parametricRimFresnelPowerFactor) {
      uniforms.parametricRimFresnelPowerFactor.value = power;
    }
    if (uniforms.parametricRimLiftFactor) {
      uniforms.parametricRimLiftFactor.value = lift;
    }
  }
}

/**
 * Asymmetric, calm, relaxed hoodie pose (never a mannequin, never jutting out):
 * - Weight shifted softly onto one leg; hips & shoulders counter-tilted.
 * - Both arms brought close to her body so hands never leave the frame in Beat 3:
 *   - Right arm (viewer's left) rests gently right at the outer opening of
 *     the hoodie pocket with relaxed softly curled fingers.
 *   - Left arm (viewer's right) hangs slightly looser down against the other
 *     edge of the pocket/hip for natural subtle asymmetry.
 */
function createBaseBoneTargets(isVrm0: boolean): BoneTargets {
  const s = isVrm0 ? -1 : 1;
  return {
    hipsZ: -0.044,
    hipsX: 0.008,
    leftShoulderZ: -0.05 * s,
    rightShoulderZ: 0.04 * s,

    // Left arm (viewer's right): close to torso, hand resting softly beside pocket edge
    leftUpperArmX: 0.14 * s,
    leftUpperArmY: -0.18 * s,
    leftUpperArmZ: -1.3 * s,
    leftLowerArmX: -0.04 * s,
    leftLowerArmY: -0.58 * s,
    leftLowerArmZ: -0.06 * s,
    leftHandX: 0.06 * s,
    leftHandY: 0.08 * s,
    leftHandZ: 0.12 * s,

    // Right arm (viewer's left): elbow close in, wrist tucked cleanly at hoodie pocket edge
    rightUpperArmX: 0.16 * s,
    rightUpperArmY: 0.25 * s,
    rightUpperArmZ: 1.28 * s,
    rightLowerArmX: 0.02 * s,
    rightLowerArmY: 0.85 * s,
    rightLowerArmZ: 0.1 * s,
    rightHandX: 0.05 * s,
    rightHandY: -0.1 * s,
    rightHandZ: -0.12 * s,

    // Gentle contrapposto leg stance
    leftUpperLegZ: 0.048,
    rightUpperLegZ: 0.01,

    // Opposite torso tilt & slight cool head angle
    spineX: -0.012,
    spineZ: 0.032,
    chestX: 0.01,
    chestZ: 0.018,
    neckX: 0.01,
    neckY: -0.015,
    headX: 0.015,
    headY: -0.025,
    headZ: -0.038,
    eyeX: 0,
    eyeY: 0,
  };
}

function applyBoneTargets(
  vrm: VRM,
  targets: BoneTargets,
  dt: number,
  immediate: boolean,
): void {
  const humanoid = vrm.humanoid;
  if (!humanoid) return;

  const dampOrSet = (current: number, target: number, lambda: number): number =>
    immediate ? target : THREE.MathUtils.damp(current, target, lambda, dt);

  const hips = humanoid.getNormalizedBoneNode("hips");
  if (hips) {
    hips.rotation.z = dampOrSet(hips.rotation.z, targets.hipsZ, 4);
    hips.rotation.x = dampOrSet(hips.rotation.x, targets.hipsX, 4);
  }
  const lLeg = humanoid.getNormalizedBoneNode("leftUpperLeg");
  if (lLeg) {
    lLeg.rotation.z = dampOrSet(lLeg.rotation.z, targets.leftUpperLegZ, 4);
  }
  const rLeg = humanoid.getNormalizedBoneNode("rightUpperLeg");
  if (rLeg) {
    rLeg.rotation.z = dampOrSet(rLeg.rotation.z, targets.rightUpperLegZ, 4);
  }

  const lShoulder = humanoid.getNormalizedBoneNode("leftShoulder");
  if (lShoulder) {
    lShoulder.rotation.z = dampOrSet(lShoulder.rotation.z, targets.leftShoulderZ, 6);
  }
  const rShoulder = humanoid.getNormalizedBoneNode("rightShoulder");
  if (rShoulder) {
    rShoulder.rotation.z = dampOrSet(rShoulder.rotation.z, targets.rightShoulderZ, 6);
  }

  const lUpper = humanoid.getNormalizedBoneNode("leftUpperArm");
  if (lUpper) {
    lUpper.rotation.x = dampOrSet(lUpper.rotation.x, targets.leftUpperArmX, 8);
    lUpper.rotation.y = dampOrSet(lUpper.rotation.y, targets.leftUpperArmY, 8);
    lUpper.rotation.z = dampOrSet(lUpper.rotation.z, targets.leftUpperArmZ, 8);
  }
  const rUpper = humanoid.getNormalizedBoneNode("rightUpperArm");
  if (rUpper) {
    rUpper.rotation.x = dampOrSet(rUpper.rotation.x, targets.rightUpperArmX, 8);
    rUpper.rotation.y = dampOrSet(rUpper.rotation.y, targets.rightUpperArmY, 8);
    rUpper.rotation.z = dampOrSet(rUpper.rotation.z, targets.rightUpperArmZ, 8);
  }

  const lLower = humanoid.getNormalizedBoneNode("leftLowerArm");
  if (lLower) {
    lLower.rotation.x = dampOrSet(lLower.rotation.x, targets.leftLowerArmX, 8);
    lLower.rotation.y = dampOrSet(lLower.rotation.y, targets.leftLowerArmY, 8);
    lLower.rotation.z = dampOrSet(lLower.rotation.z, targets.leftLowerArmZ, 8);
  }
  const rLower = humanoid.getNormalizedBoneNode("rightLowerArm");
  if (rLower) {
    rLower.rotation.x = dampOrSet(rLower.rotation.x, targets.rightLowerArmX, 8);
    rLower.rotation.y = dampOrSet(rLower.rotation.y, targets.rightLowerArmY, 8);
    rLower.rotation.z = dampOrSet(rLower.rotation.z, targets.rightLowerArmZ, 8);
  }

  const lHand = humanoid.getNormalizedBoneNode("leftHand");
  if (lHand) {
    lHand.rotation.x = dampOrSet(lHand.rotation.x, targets.leftHandX, 6);
    lHand.rotation.y = dampOrSet(lHand.rotation.y, targets.leftHandY, 6);
    lHand.rotation.z = dampOrSet(lHand.rotation.z, targets.leftHandZ, 6);
  }
  const rHand = humanoid.getNormalizedBoneNode("rightHand");
  if (rHand) {
    rHand.rotation.x = dampOrSet(rHand.rotation.x, targets.rightHandX, 6);
    rHand.rotation.y = dampOrSet(rHand.rotation.y, targets.rightHandY, 6);
    rHand.rotation.z = dampOrSet(rHand.rotation.z, targets.rightHandZ, 6);
  }

  const spine = humanoid.getNormalizedBoneNode("spine");
  if (spine) {
    spine.rotation.x = dampOrSet(spine.rotation.x, targets.spineX, 5);
    spine.rotation.z = dampOrSet(spine.rotation.z, targets.spineZ, 4);
  }
  const chest = humanoid.getNormalizedBoneNode("chest");
  if (chest) {
    chest.rotation.x = dampOrSet(chest.rotation.x, targets.chestX, 5);
    chest.rotation.z = dampOrSet(chest.rotation.z, targets.chestZ, 4);
  }
  const neck = humanoid.getNormalizedBoneNode("neck");
  if (neck) {
    neck.rotation.x = dampOrSet(neck.rotation.x, targets.neckX, 10.0);
    neck.rotation.y = dampOrSet(neck.rotation.y, targets.neckY, 10.0);
  }
  const head = humanoid.getNormalizedBoneNode("head");
  if (head) {
    head.rotation.x = dampOrSet(head.rotation.x, targets.headX, 10.0);
    head.rotation.y = dampOrSet(head.rotation.y, targets.headY, 10.0);
    head.rotation.z = dampOrSet(head.rotation.z, targets.headZ, 9.0);
  }
  // Eyes track noticeably faster than the head ("eyes first, then head").
  const lEye = humanoid.getNormalizedBoneNode("leftEye");
  if (lEye) {
    lEye.rotation.x = dampOrSet(lEye.rotation.x, targets.eyeX, 20.0);
    lEye.rotation.y = dampOrSet(lEye.rotation.y, targets.eyeY, 20.0);
  }
  const rEye = humanoid.getNormalizedBoneNode("rightEye");
  if (rEye) {
    rEye.rotation.x = dampOrSet(rEye.rotation.x, targets.eyeX, 20.0);
    rEye.rotation.y = dampOrSet(rEye.rotation.y, targets.eyeY, 20.0);
  }
}

/** Gently curls finger bones once on load so hands look relaxed rather than flat paddles. */
function relaxHands(vrm: VRM, isVrm0: boolean): void {
  const humanoid = vrm.humanoid;
  if (!humanoid) return;
  const s = isVrm0 ? -1 : 1;
  const fingerGroups: Array<[string, number, number]> = [
    ["Index", 0.22, 0.28],
    ["Middle", 0.3, 0.36],
    ["Ring", 0.38, 0.42],
    ["Little", 0.46, 0.48],
  ];
  for (const [finger, prox, inter] of fingerGroups) {
    const lProx = humanoid.getNormalizedBoneNode(
      `left${finger}Proximal` as Parameters<typeof humanoid.getNormalizedBoneNode>[0],
    );
    const lInt = humanoid.getNormalizedBoneNode(
      `left${finger}Intermediate` as Parameters<typeof humanoid.getNormalizedBoneNode>[0],
    );
    if (lProx) lProx.rotation.z = -prox * s;
    if (lInt) lInt.rotation.z = -inter * s;

    const rProx = humanoid.getNormalizedBoneNode(
      `right${finger}Proximal` as Parameters<typeof humanoid.getNormalizedBoneNode>[0],
    );
    const rInt = humanoid.getNormalizedBoneNode(
      `right${finger}Intermediate` as Parameters<typeof humanoid.getNormalizedBoneNode>[0],
    );
    if (rProx) rProx.rotation.z = prox * s;
    if (rInt) rInt.rotation.z = inter * s;
  }

  // Gently relax thumbs so they never stick straight up.
  const lThumbP = humanoid.getNormalizedBoneNode("leftThumbProximal");
  const lThumbD = humanoid.getNormalizedBoneNode("leftThumbDistal");
  if (lThumbP) lThumbP.rotation.y = 0.24 * s;
  if (lThumbD) lThumbD.rotation.y = 0.18 * s;

  const rThumbP = humanoid.getNormalizedBoneNode("rightThumbProximal");
  const rThumbD = humanoid.getNormalizedBoneNode("rightThumbDistal");
  if (rThumbP) rThumbP.rotation.y = -0.24 * s;
  if (rThumbD) rThumbD.rotation.y = -0.18 * s;
}

/** Measures real world-space bones & bounding box after grounding and pose application. */
function measureAvatar(vrm: VRM): AvatarMetrics {
  vrm.scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(vrm.scene);

  const worldY = (boneName: string, fallback: number): number => {
    const node = vrm.humanoid?.getNormalizedBoneNode(
      boneName as Parameters<NonNullable<VRM["humanoid"]>["getNormalizedBoneNode"]>[0],
    );
    if (!node) return fallback;
    const v = new THREE.Vector3();
    node.getWorldPosition(v);
    return v.y;
  };

  const feetY = Number.isFinite(box.min.y) ? box.min.y : 0;
  const totalHeight = Number.isFinite(box.max.y - feetY) ? box.max.y - feetY : 1.56;
  const headTopY = Number.isFinite(box.max.y) ? box.max.y : feetY + totalHeight;
  const hipsY = worldY("hips", feetY + totalHeight * 0.54);
  const spineY = worldY("spine", hipsY + 0.05);
  const chestY = worldY("chest", hipsY + 0.16);
  const neckY = worldY("neck", headTopY - 0.28);
  const headY = worldY("head", headTopY - 0.21);
  const lUpperLegY = worldY("leftUpperLeg", hipsY - 0.04);
  const lKneeY = worldY("leftLowerLeg", hipsY - 0.36);

  const midThighY = (lUpperLegY + lKneeY) * 0.5;
  const chinY = neckY + (headY - neckY) * 0.32;
  const waistY = spineY + (chestY - spineY) * 0.18;
  const centerX = Number.isFinite(box.min.x + box.max.x)
    ? (box.min.x + box.max.x) * 0.5
    : 0;

  return {
    feetY,
    headTopY,
    headY,
    chinY,
    neckY,
    chestY,
    waistY,
    hipsY,
    midThighY,
    centerX,
    minZ: Number.isFinite(box.min.z) ? box.min.z : -0.22,
    maxZ: Number.isFinite(box.max.z) ? box.max.z : 0.22,
    totalHeight,
    bodySpan: Math.max(0.4, headTopY - midThighY),
    faceSpan: Math.max(0.14, headTopY - chinY),
    waistSpan: Math.max(0.3, headTopY - waistY),
  };
}

function collectMeshStats(root: THREE.Object3D) {
  let meshes = 0;
  let verts = 0;
  let morphSlots = 0;
  const skins = new Set<THREE.Skeleton>();
  root.traverse((obj) => {
    const sm = obj as THREE.SkinnedMesh;
    if (sm.isMesh && sm.geometry) {
      meshes += 1;
      const pos = sm.geometry.getAttribute("position");
      if (pos) verts += pos.count;
      const morphPos = sm.geometry.morphAttributes?.position;
      if (morphPos) morphSlots += morphPos.length;
    }
    if (sm.isSkinnedMesh && sm.skeleton) {
      skins.add(sm.skeleton);
    }
  });
  return {
    meshes,
    verts,
    morphSlots,
    skeletons: skins.size,
    bones: [...skins].reduce((sum, sk) => sum + sk.bones.length, 0),
  };
}

export function VrmAvatar({
  url = DEFAULT_AVATAR_URL,
  avatarState,
  calm,
  lowPower,
  reducedMotion,
  expressionTrigger,
  tapReaction,
  onLoadStatus,
  onMeasured,
  onHeadBounds,
}: VrmAvatarProps) {
  const { gl, scene, camera, size } = useThree();
  const [loaded, setLoaded] = useState<{ url: string; vrm: VRM } | null>(null);
  const vrm = loaded?.url === url ? loaded.vrm : null;
  const vrmRef = useRef<VRM | null>(null);
  const availableExprRef = useRef<Set<string>>(new Set());
  const rimMatsRef = useRef<MToonLike[]>([]);
  const metricsRef = useRef<AvatarMetrics | null>(null);
  const projVecRef = useRef(new THREE.Vector3());

  // Store latest props in refs so useFrame never re-subscribes or stale-reads.
  const propsRef = useRef({
    avatarState,
    calm,
    lowPower,
    reducedMotion,
    expressionTrigger,
    tapReaction,
  });
  const onLoadStatusRef = useRef(onLoadStatus);
  const onMeasuredRef = useRef(onMeasured);
  const onHeadBoundsRef = useRef(onHeadBounds);

  useEffect(() => {
    propsRef.current = {
      avatarState,
      calm,
      lowPower,
      reducedMotion,
      expressionTrigger,
      tapReaction,
    };
  }, [avatarState, calm, lowPower, reducedMotion, expressionTrigger, tapReaction]);

  useEffect(() => {
    onLoadStatusRef.current = onLoadStatus;
  }, [onLoadStatus]);

  useEffect(() => {
    onMeasuredRef.current = onMeasured;
  }, [onMeasured]);

  useEffect(() => {
    onHeadBoundsRef.current = onHeadBounds;
  }, [onHeadBounds]);

  const animRef = useRef<AnimationState>({
    elapsed: 0,
    prevAvatarState: avatarState,
    wakeElapsed: null,
    lastTriggerAt: null,
    activeTrigger: null,
    winkSmileElapsed: null,
    lastTapSeq: 0,
    tapElapsed: null,
    tapKind: "stir",
    tapVariant: 0,
    nextBlinkAt: randomBlinkInterval(),
    blinkElapsed: null,
    pointerX: 0,
    pointerY: 0,
    rimStrength: avatarState === "asleep" ? 0.42 : 0.38,
    weights: createInitialWeights(),
  });

  // Track pointer position smoothly for subtle clamped look-at when awake.
  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      animRef.current.pointerX = Math.max(-1, Math.min(1, (event.clientX / w) * 2 - 1));
      animRef.current.pointerY = Math.max(-1, Math.min(1, -((event.clientY / h) * 2 - 1)));
    };
    const handlePointerLeave = () => {
      animRef.current.pointerX = 0;
      animRef.current.pointerY = 0;
    };

    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    document.addEventListener("mouseleave", handlePointerLeave);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      document.removeEventListener("mouseleave", handlePointerLeave);
    };
  }, []);

  // Load and cleanly dispose the VRM file.
  useEffect(() => {
    let cancelled = false;
    let instance: VRM | null = null;
    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));

    onLoadStatusRef.current?.("loading");

    loader.load(
      url,
      async (gltf) => {
        const nextVrm = gltf.userData.vrm as VRM | undefined;
        if (!nextVrm || cancelled) {
          VRMUtils.deepDispose(gltf.scene);
          if (!cancelled) {
            onLoadStatusRef.current?.("error");
          }
          return;
        }

        // Yield one frame so the midnight background paints before geometry optimization.
        await new Promise<void>((r) => window.requestAnimationFrame(() => r()));
        if (cancelled) {
          VRMUtils.deepDispose(gltf.scene);
          return;
        }

        // Measure before optimization, then strip duplicate unreferenced vertices
        // and collapse identical duplicate skeletons.
        const beforeStats = collectMeshStats(gltf.scene);
        try {
          VRMUtils.removeUnnecessaryVertices(gltf.scene);
          VRMUtils.combineSkeletons(gltf.scene);
        } catch {
          // Graceful fallback if a custom VRM export hits an unsupported geometry layout
        }
        const afterStats = collectMeshStats(gltf.scene);
        (window as unknown as Record<string, unknown>).__ayakaVrmStats = {
          before: beforeStats,
          after: afterStats,
        };

        // Only rotate legacy VRM 0.x files; VRM 1.0 already faces +Z.
        if (nextVrm.meta?.metaVersion === "0") {
          VRMUtils.rotateVRM0(nextVrm);
        }

        // Disable tone mapping on MToon materials, apply clothing fold sculpting,
        // and collect textures for async pre-upload so scrolling never hitches.
        const rimMats: MToonLike[] = [];
        const texturesToInit = new Set<THREE.Texture>();
        nextVrm.scene.traverse((obj) => {
          obj.castShadow = false;
          obj.receiveShadow = false;
          if ((obj as THREE.SkinnedMesh).isSkinnedMesh) {
            obj.frustumCulled = false;
          }
          const mesh = obj as THREE.Mesh;
          if (!mesh.material) return;
          const materials = Array.isArray(mesh.material)
            ? mesh.material
            : [mesh.material];
          for (const raw of materials) {
            const mat = raw as unknown as MToonLike & Record<string, unknown>;
            if (!mat) continue;
            mat.toneMapped = false;
            const matName = mat.name || "";
            if (matName.includes("HAIR") && typeof mat.emissiveIntensity === "number") {
              mat.emissiveIntensity = 0.18;
            }
            if (
              (matName.includes("Tops_") || matName.includes("Bottoms_")) &&
              mat.uniforms
            ) {
              if (mat.uniforms.shadingToonyFactor) {
                mat.uniforms.shadingToonyFactor.value = 0.32;
              }
              if (mat.uniforms.shadingShiftFactor) {
                mat.uniforms.shadingShiftFactor.value = 0.1;
              }
              if (mat.uniforms.giEqualizationFactor) {
                mat.uniforms.giEqualizationFactor.value = 0.22;
              }
              if (mat.uniforms.shadeColorFactor) {
                mat.uniforms.shadeColorFactor.value.setRGB(0.28, 0.31, 0.44);
              }
            }
            if (mat.uniforms?.parametricRimColorFactor && !rimMats.includes(mat)) {
              if (mat.uniforms.rimLightingMixFactor) {
                mat.uniforms.rimLightingMixFactor.value = 0.0;
              }
              if (mat.uniforms.parametricRimFresnelPowerFactor) {
                mat.uniforms.parametricRimFresnelPowerFactor.value = 10.5;
              }
              if (mat.uniforms.parametricRimLiftFactor) {
                mat.uniforms.parametricRimLiftFactor.value = -0.02;
              }
              rimMats.push(mat);
            }
            // Gather textures from both standard properties and uniforms
            for (const key of ["map", "normalMap", "emissiveMap", "shadeMultiplyTexture"]) {
              const t = mat[key] as THREE.Texture | undefined;
              if (t && t.isTexture) texturesToInit.add(t);
            }
            if (mat.uniforms) {
              for (const u of Object.values(mat.uniforms as Record<string, { value?: unknown }>)) {
                const v = u?.value as THREE.Texture | undefined;
                if (v && v.isTexture) texturesToInit.add(v);
              }
            }
          }
        });
        rimMatsRef.current = rimMats;

        // Ground the avatar's feet at y = 0 if a custom VRM has a vertical offset.
        nextVrm.scene.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(nextVrm.scene);
        if (Number.isFinite(bounds.min.y) && Math.abs(bounds.min.y) > 0.005) {
          nextVrm.scene.position.y -= bounds.min.y;
        }

        if (nextVrm.lookAt) {
          nextVrm.lookAt.autoUpdate = false;
        }

        const exprMap = nextVrm.expressionManager?.expressionMap;
        availableExprRef.current = new Set(exprMap ? Object.keys(exprMap) : []);
        // Ensure VRM "happy" (VRoid "Joy") stays strictly zeroed on every export.
        if (nextVrm.expressionManager && availableExprRef.current.has("happy")) {
          nextVrm.expressionManager.setValue("happy", 0);
        }

        const isVrm0 = nextVrm.meta?.metaVersion === "0";
        const initialPose = createBaseBoneTargets(isVrm0);
        const { avatarState: initState, calm: initCalm } = propsRef.current;
        if (initCalm) {
          initialPose.spineX = -0.02;
          setExpr(nextVrm, availableExprRef.current, "neutral", 0.85);
          setExpr(nextVrm, availableExprRef.current, "relaxed", 0.15);
        } else if (initState === "asleep") {
          const s0 = isVrm0 ? -1 : 1;
          initialPose.spineX = 0.03 * s0;
          initialPose.chestX = 0.02 * s0;
          initialPose.neckX = 0.12 * s0;
          initialPose.headX = 0.15 * s0;
          initialPose.headZ = -0.07 * s0;
          setExpr(nextVrm, availableExprRef.current, "blink", 1.0);
        } else if (initState === "stirring") {
          const s0 = isVrm0 ? -1 : 1;
          initialPose.spineX = 0.01 * s0;
          initialPose.neckX = 0.04 * s0;
          initialPose.headX = 0.05 * s0;
          setExpr(nextVrm, availableExprRef.current, "blink", 0.6);
        }

        applyBoneTargets(nextVrm, initialPose, 0, true);
        relaxHands(nextVrm, isVrm0);
        nextVrm.humanoid?.update();
        nextVrm.expressionManager?.update();
        nextVrm.springBoneManager?.reset();

        const measured = measureAvatar(nextVrm);
        metricsRef.current = measured;
        onMeasuredRef.current?.(measured);

        // Pre-upload textures in small batches across frames to avoid main-thread stalls.
        const texList = [...texturesToInit];
        for (let i = 0; i < texList.length; i += 4) {
          const slice = texList.slice(i, i + 4);
          for (const tex of slice) {
            try {
              gl.initTexture(tex);
            } catch {
              // ignore unsupported texture formats
            }
          }
          await new Promise<void>((r) => window.requestAnimationFrame(() => r()));
          if (cancelled) {
            VRMUtils.deepDispose(gltf.scene);
            return;
          }
        }

        // Asynchronously compile shaders before fading in so first scroll never stalls.
        try {
          if (typeof gl.compileAsync === "function") {
            await gl.compileAsync(nextVrm.scene, camera, scene);
          } else {
            gl.compile(nextVrm.scene, camera);
          }
        } catch {
          // Safe fallback: renderer compiles on demand
        }
        if (cancelled) {
          VRMUtils.deepDispose(gltf.scene);
          return;
        }

        animRef.current.prevAvatarState = initState;
        instance = nextVrm;
        vrmRef.current = nextVrm;
        setLoaded({ url, vrm: nextVrm });
        onLoadStatusRef.current?.("ready");
      },
      undefined,
      () => {
        if (!cancelled) {
          onLoadStatusRef.current?.("error");
        }
      },
    );

    return () => {
      cancelled = true;
      rimMatsRef.current = [];
      if (instance) {
        if (vrmRef.current === instance) {
          vrmRef.current = null;
        }
        VRMUtils.deepDispose(instance.scene);
        instance = null;
      }
      availableExprRef.current = new Set();
    };
  }, [url, gl, scene, camera]);

  useFrame((_, delta) => {
    const activeVrm = vrmRef.current;
    if (!activeVrm) return;

    const dt = Math.min(delta, 0.05);
    const {
      avatarState: state,
      calm: isCalm,
      lowPower: isLowPower,
      reducedMotion: isReduced,
      expressionTrigger: trigger,
      tapReaction: tap,
    } = propsRef.current;

    const anim = animRef.current;
    const available = availableExprRef.current;
    anim.elapsed += dt;

    // Pick up new face-tap reaction (scrunch/sway when stirring, playful blink/surprise/pout when awake)
    if (tap && tap.seq !== anim.lastTapSeq && !isCalm) {
      anim.lastTapSeq = tap.seq;
      anim.tapKind = tap.kind;
      anim.tapVariant = tap.variant;
      anim.tapElapsed = 0;
    }
    if (isCalm) {
      anim.tapElapsed = null;
    }

    // Detect transition into awake to schedule soft post-lamp welcome beat.
    if (
      state === "awake" &&
      (anim.prevAvatarState === "asleep" || anim.prevAvatarState === "stirring")
    ) {
      anim.wakeElapsed = isCalm ? null : 0;
      anim.nextBlinkAt = anim.elapsed + (isCalm ? 2.5 : 3.2);
    }
    if (state !== "awake") {
      anim.wakeElapsed = null;
      anim.activeTrigger = null;
      anim.winkSmileElapsed = null;
    }
    anim.prevAvatarState = state;

    // Calm mode cancels playful motion, welcome sequence, and emoticon triggers.
    if (isCalm) {
      anim.wakeElapsed = null;
      anim.activeTrigger = null;
      anim.winkSmileElapsed = null;
    } else if (
      state === "awake" &&
      trigger &&
      trigger.triggeredAt !== anim.lastTriggerAt
    ) {
      anim.lastTriggerAt = trigger.triggeredAt;
      if (trigger.name === "wink" || trigger.name === "smileClosed") {
        // Explicit ~1.0s lifecycle (0.14s in + 0.70s hold + 0.16s out),
        // then smoothly settles into a soft open-eyed closed-mouth smile.
        anim.winkSmileElapsed = null;
        anim.activeTrigger = {
          trigger,
          elapsed: 0,
          easeInS: SHORT_HOLD_EASE_IN_S,
          holdS: SHORT_HOLD_S,
          easeOutS: SHORT_HOLD_EASE_OUT_S,
        };
      } else {
        anim.activeTrigger = {
          trigger,
          elapsed: 0,
          easeInS: EXPR_EASE_IN_S,
          holdS: Math.max(0.5, trigger.holdMs / 1000),
          easeOutS: EXPR_COOLDOWN_S,
        };
      }
    }

    // Smoothly update thin midnight teal Fresnel rim across states.
    // Asleep: dimmer key, mostly teal rim. Awake: balanced crisp rim. Calm: softer rim.
    const targetRim = isCalm
      ? 0.24
      : state === "awake"
        ? 0.38
        : state === "stirring"
          ? 0.4
          : 0.42;
    anim.rimStrength = isReduced
      ? targetRim
      : THREE.MathUtils.damp(anim.rimStrength, targetRim, 2.2, dt);

    // Tight high Fresnel exponent + slight negative lift prevents jagged cyan bands on crown strands.
    const targetPower = isCalm ? 11.5 : 10.5;
    const targetLift = -0.02;
    applyRimUniforms(rimMatsRef.current, anim.rimStrength, targetPower, targetLift);

    // Build target pose (respecting VRM 0.x vs 1.0 arm rotation sign convention).
    const isVrm0 = activeVrm.meta?.metaVersion === "0";
    const s = isVrm0 ? -1 : 1;
    const bones = createBaseBoneTargets(isVrm0);

    // Subtle breathing (slower in calm mode, disabled in reducedMotion).
    const breathSpeed = isCalm ? 0.72 : state === "asleep" ? 0.9 : state === "stirring" ? 1.35 : 1.05;
    const breathAmp = isReduced ? 0 : isCalm ? 0.008 : state === "asleep" ? 0.015 : 0.01;
    const breath = isReduced ? 0 : Math.sin(anim.elapsed * breathSpeed);
    bones.spineX += breath * breathAmp;
    bones.chestX -= breath * breathAmp * 0.65;
    bones.leftShoulderZ -= breath * (isReduced ? 0 : 0.007) * s;
    bones.rightShoulderZ += breath * (isReduced ? 0 : 0.007) * s;

    if (isCalm) {
      bones.spineX += -0.012 * s;
      bones.neckX = 0;
      bones.neckY = 0;
      bones.headX = 0;
      bones.headY = 0;
      bones.headZ = -0.02 * s;
    } else if (state === "asleep") {
      bones.spineX += 0.03 * s;
      bones.chestX += 0.02 * s;
      bones.neckX = 0.12 * s;
      bones.headX = (0.15 + (isReduced ? 0 : breath * 0.012)) * s;
      bones.headZ = -0.07 * s;
    } else if (state === "stirring") {
      bones.spineX += 0.01 * s;
      bones.neckX = 0.04 * s;
      bones.headX = 0.05 * s;
      bones.headZ = isReduced ? 0 : (-0.04 + Math.sin(anim.elapsed * 0.8) * 0.018) * s;
    } else {
      // Awake: subtle alive posture shifts + clamped pointer look-at (30% neck, 70% head).
      if (!isReduced) {
        const shift = Math.sin(anim.elapsed * 0.3);
        bones.hipsZ += shift * 0.012;
        bones.spineZ -= shift * 0.01;
        bones.leftUpperArmZ -= shift * 0.012 * s;

        const targetYaw = anim.pointerX * MAX_LOOK_YAW * s;
        const targetPitch = -anim.pointerY * MAX_LOOK_PITCH * s;
        bones.eyeY = Math.max(-0.14, Math.min(0.14, targetYaw * 0.42));
        bones.eyeX = Math.max(-0.09, Math.min(0.09, targetPitch * 0.42));
        bones.neckY = targetYaw * 0.3;
        bones.headY = targetYaw * 0.7;
        bones.neckX = targetPitch * 0.3;
        bones.headX = targetPitch * 0.7;
        bones.headZ = (-0.042 + Math.sin(anim.elapsed * 0.38) * 0.022) * s;
      }

      if (anim.activeTrigger?.trigger.name === "thoughtful" && !isReduced) {
        bones.headZ += 0.08;
      }
    }

    // Apply temporary face-tap head sway / recoil
    let tapEnv = 0;
    if (anim.tapElapsed !== null) {
      anim.tapElapsed += dt;
      const dur = anim.tapKind === "stir" ? 0.85 : 0.95;
      if (anim.tapElapsed >= dur) {
        anim.tapElapsed = null;
      } else {
        const p = anim.tapElapsed / dur;
        tapEnv = p < 0.22 ? smoothstep(p / 0.22) : smoothstep((1 - p) / 0.78);
        if (!isReduced) {
          const dir = anim.tapVariant % 2 === 0 ? 1 : -1;
          if (anim.tapKind === "stir") {
            bones.headZ += dir * 0.1 * tapEnv * s;
            bones.headY += dir * 0.08 * tapEnv * s;
            bones.headX += 0.06 * tapEnv * s;
          } else if (anim.tapKind === "awake-surprised") {
            bones.headX += -0.07 * tapEnv * s;
            bones.neckX += -0.03 * tapEnv * s;
          } else if (anim.tapKind === "awake-pout") {
            bones.headZ += -dir * 0.08 * tapEnv * s;
            bones.headY += dir * 0.12 * tapEnv * s;
          } else {
            bones.headZ += dir * 0.06 * tapEnv * s;
          }
        }
      }
    }

    applyBoneTargets(activeVrm, bones, dt, isReduced);

    // Build target expression weights.
    const desired: ExpressionWeights = {};
    let suppressAutoBlink = isReduced || state !== "awake";

    if (isCalm) {
      desired.neutral = 0.85;
      desired.relaxed = 0.15;
    } else if (state === "asleep") {
      desired.blink = 1.0;
    } else if (state === "stirring") {
      desired.blink = isReduced ? 0.72 : 0.52 + Math.sin(anim.elapsed * 2.4) * 0.22;
      if (tapEnv > 0 && anim.tapKind === "stir") {
        // Immediate eye scrunch when tapped while waking
        desired.blink = Math.max(desired.blink, 0.96);
        desired.angry = Math.max(desired.angry ?? 0, 0.28 * tapEnv);
        desired.sad = Math.max(desired.sad ?? 0, 0.2 * tapEnv);
      }
    } else {
      // Baseline calm, slightly aloof presence when awake.
      desired.neutral = 0.25;

      // Playful awake face-tap reaction (never calls backend)
      if (tapEnv > 0) {
        if (anim.tapKind === "awake-blink") {
          desired.blink = Math.max(desired.blink ?? 0, tapEnv > 0.35 ? 1.0 : 0.0);
          desired.relaxed = Math.max(desired.relaxed ?? 0, 0.4 * tapEnv);
          suppressAutoBlink = true;
        } else if (anim.tapKind === "awake-surprised") {
          desired.surprised = Math.max(desired.surprised ?? 0, 0.82 * tapEnv);
        } else if (anim.tapKind === "awake-pout") {
          desired.angry = Math.max(desired.angry ?? 0, 0.42 * tapEnv);
          desired.sad = Math.max(desired.sad ?? 0, 0.22 * tapEnv);
        }
      }

      // Welcome beat after wake transition.
      if (anim.wakeElapsed !== null) {
        anim.wakeElapsed += dt;
        const afterDelay = anim.wakeElapsed - WAKE_DELAY_S;
        if (afterDelay >= 0) {
          if (afterDelay < WAKE_BLINK_DURATION_S) {
            desired.blink = Math.max(
              desired.blink ?? 0,
              blinkCurve(afterDelay, WAKE_BLINK_DURATION_S),
            );
            suppressAutoBlink = true;
          }
          if (afterDelay < WAKE_SMILE_DURATION_S) {
            const p = afterDelay / WAKE_SMILE_DURATION_S;
            const smile =
              p < 0.18
                ? smoothstep(p / 0.18)
                : p > 0.78
                  ? smoothstep((1 - p) / 0.22)
                  : 1;
            desired.relaxed = Math.max(desired.relaxed ?? 0, smile * 0.6);
          } else {
            anim.wakeElapsed = null;
          }
        }
      }

      // Active emoticon expression lifecycle.
      if (anim.activeTrigger) {
        anim.activeTrigger.elapsed += dt;
        const { trigger: active, elapsed, easeInS, holdS, easeOutS } =
          anim.activeTrigger;
        const totalIn = easeInS;
        const totalHold = totalIn + holdS;
        const totalEnd = totalHold + easeOutS;

        if (elapsed >= totalEnd) {
          const shouldSettleSmile =
            active.name === "wink" || active.name === "smileClosed";
          anim.activeTrigger = null;
          if (shouldSettleSmile) {
            anim.winkSmileElapsed = 0;
          }
        } else {
          let envelope = 1;
          if (elapsed < totalIn) {
            envelope = smoothstep(elapsed / easeInS);
          } else if (elapsed > totalHold) {
            envelope = smoothstep((totalEnd - elapsed) / easeOutS);
            // Soft blink on exit for non-wink/non-smileClosed expressions only.
            if (
              active.name !== "wink" &&
              active.name !== "smileClosed" &&
              !isReduced
            ) {
              const blinkT = elapsed - totalHold;
              if (blinkT < EXPR_EXIT_BLINK_S) {
                desired.blink = Math.max(
                  desired.blink ?? 0,
                  blinkCurve(blinkT, EXPR_EXIT_BLINK_S) * 0.9,
                );
                suppressAutoBlink = true;
              }
            }
          }

          if (EYES_CLOSED_TRIGGERS.has(active.name)) {
            suppressAutoBlink = true;
          }

          const mapped = buildTriggerWeights(active, available);
          for (const key of Object.keys(mapped) as ControlledExpression[]) {
            const val = (mapped[key] ?? 0) * envelope;
            desired[key] = Math.max(desired[key] ?? 0, val);
          }

          // Cross-fade into soft open-eyed smile as wink or ^_^ opens.
          if (
            (active.name === "wink" || active.name === "smileClosed") &&
            elapsed > totalHold
          ) {
            const outP = smoothstep((elapsed - totalHold) / easeOutS);
            desired.relaxed = Math.max(desired.relaxed ?? 0, 0.58 * outP);
          }
        }
      }

      // Soft open-eyed closed-mouth smile after a wink or ^_^ completes.
      if (anim.winkSmileElapsed !== null) {
        anim.winkSmileElapsed += dt;
        const p = anim.winkSmileElapsed / SETTLE_SMILE_S;
        if (p >= 1) {
          anim.winkSmileElapsed = null;
        } else {
          const fadeOut = p > 0.65 ? smoothstep((1 - p) / 0.35) : 1;
          desired.relaxed = Math.max(desired.relaxed ?? 0, 0.58 * fadeOut);
        }
      }
    }

    // Natural randomized blinking.
    if (!suppressAutoBlink) {
      if (anim.blinkElapsed === null && anim.elapsed >= anim.nextBlinkAt) {
        anim.blinkElapsed = 0;
      }
      if (anim.blinkElapsed !== null) {
        anim.blinkElapsed += dt;
        const blinkDuration = 0.16;
        if (anim.blinkElapsed >= blinkDuration) {
          anim.blinkElapsed = null;
          anim.nextBlinkAt = anim.elapsed + randomBlinkInterval();
        } else {
          desired.blink = Math.max(
            desired.blink ?? 0,
            blinkCurve(anim.blinkElapsed, blinkDuration),
          );
        }
      }
    } else {
      anim.blinkElapsed = null;
    }

    // Blend and push expression values cleanly.
    const blendRate = isReduced ? 28 : 14;
    for (const name of CONTROLLED_EXPRESSIONS) {
      const target = desired[name] ?? 0;
      const rate =
        name === "blink" || name === "blinkLeft" || name === "blinkRight"
          ? isReduced
            ? 28
            : 26
          : blendRate;
      const next = THREE.MathUtils.damp(anim.weights[name], target, rate, dt);
      anim.weights[name] = next < 0.002 ? 0 : next;
      setExpr(activeVrm, available, name, anim.weights[name]);
    }

    if (isLowPower) {
      activeVrm.humanoid?.update();
      activeVrm.lookAt?.update(dt);
      activeVrm.expressionManager?.update();
      activeVrm.nodeConstraintManager?.update();
    } else {
      activeVrm.update(dt);
    }

    // Publish live screen-space framing measurements AND head hitbox for waking her.
    const m = metricsRef.current;
    if (m) {
      const projPoint = (x: number, y: number, z: number) => {
        const v = projVecRef.current.set(x, y, z);
        v.project(camera);
        return {
          px: (v.x * 0.5 + 0.5) * size.width,
          py: (1 - v.y) * 0.5 * size.height,
          fracY: (1 - v.y) * 0.5,
        };
      };
      const topPt = projPoint(m.centerX, m.headTopY, 0);
      const chinPt = projPoint(m.centerX, m.chinY, 0);
      const chestPt = projPoint(m.centerX, m.chestY + 0.04, 0.12);
      const waistFrac = projPoint(m.centerX, m.waistY, 0).fracY;
      const thighFrac = projPoint(m.centerX, m.midThighY, 0).fracY;
      const headH = Math.max(56, chinPt.py - topPt.py);
      const headW = headH * 0.92;
      const bounds: HeadScreenBounds = {
        left: topPt.px - headW * 0.5,
        top: Math.max(0, topPt.py - headH * 0.04),
        width: headW,
        height: headH * 1.08,
        hoodieTop: chestPt.py,
        hoodieCenterX: topPt.px,
      };
      onHeadBoundsRef.current?.(bounds);

      const bodyTop = Math.max(0, topPt.fracY);
      const bodyBot = Math.min(1, thighFrac);

      (window as unknown as Record<string, unknown>).__ayakaMetrics = {
        headTopPct: Number((topPt.fracY * 100).toFixed(1)),
        chinPct: Number((chinPt.fracY * 100).toFixed(1)),
        waistPct: Number((waistFrac * 100).toFixed(1)),
        midThighPct: Number((thighFrac * 100).toFixed(1)),
        faceHeightPct: Number(((chinPt.fracY - topPt.fracY) * 100).toFixed(1)),
        bodyHeightPct: Number(((thighFrac - topPt.fracY) * 100).toFixed(1)),
        visibleBodyPct: Number(((bodyBot - bodyTop) * 100).toFixed(1)),
        headRect: {
          left: Math.round(bounds.left),
          top: Math.round(bounds.top),
          width: Math.round(bounds.width),
          height: Math.round(bounds.height),
        },
        blinkLeft: Number(anim.weights.blinkLeft.toFixed(3)),
        blink: Number(anim.weights.blink.toFixed(3)),
        relaxed: Number(anim.weights.relaxed.toFixed(3)),
        happy: 0,
        avatarMinZ: Number(m.minZ.toFixed(3)),
        avatarMaxZ: Number(m.maxZ.toFixed(3)),
        worldMetrics: m,
      };
    }
  });

  if (!vrm) return null;
  return <primitive object={vrm.scene} name="ayaka-avatar-root" />;
}

export default VrmAvatar;
