import type { AvatarState, ExpressionTrigger } from "@/lib/types";

export interface AvatarMetrics {
  feetY: number;
  headTopY: number;
  headY: number;
  chinY: number;
  neckY: number;
  chestY: number;
  waistY: number;
  hipsY: number;
  midThighY: number;
  centerX: number;
  minZ: number;
  maxZ: number;
  totalHeight: number;
  bodySpan: number; // headTopY - midThighY
  faceSpan: number; // headTopY - chinY
  waistSpan: number; // headTopY - waistY
}

export interface HeadScreenBounds {
  left: number;
  top: number;
  width: number;
  height: number;
  hoodieTop: number; // Y coordinate just below chin/collar for "Talk to her"
  hoodieCenterX: number;
}

export interface TapReaction {
  seq: number;
  kind: "stir" | "awake-blink" | "awake-surprised" | "awake-pout";
  variant: number;
}

export interface VrmAvatarProps {
  /** URL path under /public, defaults to "/avatar/ayaka.vrm". */
  url?: string;
  avatarState: AvatarState;
  calm: boolean;
  lowPower: boolean;
  reducedMotion: boolean;
  expressionTrigger: ExpressionTrigger | null;
  tapReaction?: TapReaction | null;
  onLoadStatus?: (status: "loading" | "ready" | "error") => void;
  onMeasured?: (metrics: AvatarMetrics) => void;
  onHeadBounds?: (bounds: HeadScreenBounds) => void;
}

export interface AvatarFallbackFigureProps {
  avatarState: AvatarState;
  calm: boolean;
  reducedMotion: boolean;
  isDesktop: boolean;
  reason?: "no-webgl" | "avatar-error" | "context-lost";
  wakeError?: string | null;
  mumble?: string | null;
  onTapFace?: () => void;
}
